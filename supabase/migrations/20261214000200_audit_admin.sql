-- =============================================================================
-- M1-T2  감사 로그와 관리자 RPC: audit_logs, admin_update_profile(), record_login()
-- 근거: PRD v2.2 §5.1(AUTH-02,04), §5.5(ADM-01), §9, §12(SEC-08)
-- 선행: 20261214000100_auth_core.sql
-- 적용: npx supabase db push, 또는 SQL Editor에 파일 전체를 붙여넣어 1회 실행.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. audit_logs
--    actor_id 는 FK 를 두지 않는다: 사용자가 삭제되어도 기록은 남아야 하고,
--    FK 의 on delete set null 은 UPDATE 가 되어 아래 변경 금지 트리거에 막힌다.
--    detail 에는 변경 전후 값만 넣고 비밀값(키·토큰·비밀번호)은 넣지 않는다.
-- -----------------------------------------------------------------------------
create table public.audit_logs (
  id        bigint      generated always as identity primary key,
  actor_id  uuid,
  action    text        not null,
  target    text,
  detail    jsonb       not null default '{}'::jsonb,
  at        timestamptz not null default now(),
  constraint audit_logs_action_not_blank check (char_length(btrim(action)) between 1 and 100)
);

comment on table public.audit_logs is
  '감사 로그(SEC-08). 쓰기는 security definer 함수/SQL Editor 로만. 수정·삭제 불가.';

create index audit_logs_at_idx on public.audit_logs (at desc);
create index audit_logs_actor_action_at_idx on public.audit_logs (actor_id, action, at desc);

alter table public.audit_logs enable row level security;

-- API 역할은 select 만. insert/update/delete 권한이 없으므로 직접 호출은 42501.
revoke all on table public.audit_logs from anon, authenticated;
grant select on table public.audit_logs to authenticated;

create policy audit_logs_select_admin
  on public.audit_logs for select
  to authenticated
  using ((select public.is_admin()));

-- 수정·삭제·truncate 금지 (service_role·postgres 포함). 정리가 꼭 필요하면
-- SQL Editor 에서 트리거를 일시 비활성화해야 하며, 그 자체가 의도적인 운영 행위가 된다.
create or replace function public.audit_logs_block_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_logs_immutable' using errcode = '55000';
end;
$$;

revoke execute on function public.audit_logs_block_mutation() from public, anon, authenticated;

create trigger audit_logs_no_update_delete
  before update or delete on public.audit_logs
  for each row execute function public.audit_logs_block_mutation();

create trigger audit_logs_no_truncate
  before truncate on public.audit_logs
  for each statement execute function public.audit_logs_block_mutation();

-- -----------------------------------------------------------------------------
-- 2. admin_update_profile(p_user_id, p_status, p_role)  (ADM-01 RPC, SEC-08)
--    오류: 비관리자 42501 'forbidden' / 자기 role 변경 42501 'cannot_change_own_role'
--          자기 status 변경 42501 'cannot_change_own_status'
--          잘못된 값·변경 항목 없음 22023 'invalid_value' / 대상 없음 P0002 'not_found'
--    성공: 갱신된 profiles 행 1개 반환, audit_logs 에 profile.update 기록
-- -----------------------------------------------------------------------------
create or replace function public.admin_update_profile(
  p_user_id uuid,
  p_status  text default null,
  p_role    text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_before public.profiles%rowtype;
  v_after  public.profiles%rowtype;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_user_id is null or (p_status is null and p_role is null) then
    raise exception 'invalid_value' using errcode = '22023';
  end if;
  if p_status is not null and p_status not in ('pending', 'active', 'suspended') then
    raise exception 'invalid_value' using errcode = '22023';
  end if;
  if p_role is not null and p_role not in ('user', 'admin') then
    raise exception 'invalid_value' using errcode = '22023';
  end if;

  if p_user_id = v_actor and p_role is not null then
    raise exception 'cannot_change_own_role' using errcode = '42501';
  end if;
  if p_user_id = v_actor and p_status is not null then
    raise exception 'cannot_change_own_status' using errcode = '42501';
  end if;

  select * into v_before
  from public.profiles
  where user_id = p_user_id
  for update;

  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  update public.profiles
     set status = coalesce(p_status, status),
         role   = coalesce(p_role, role)
   where user_id = p_user_id
  returning * into v_after;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (
    v_actor,
    'profile.update',
    p_user_id::text,
    jsonb_build_object(
      'before', jsonb_build_object('role', v_before.role, 'status', v_before.status),
      'after',  jsonb_build_object('role', v_after.role,  'status', v_after.status)
    )
  );

  return v_after;
end;
$$;

revoke execute on function public.admin_update_profile(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.admin_update_profile(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. record_login()  (SEC-08 로그인 기록)
--    로그인한 본인 1건 기록. 같은 사용자의 60초 이내 반복 호출은 기록하지 않는다
--    (API 직접 반복 호출로 감사 로그를 채우는 것을 막기 위함).
-- -----------------------------------------------------------------------------
create or replace function public.record_login()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_status text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.audit_logs a
    where a.actor_id = v_uid
      and a.action = 'auth.login'
      and a.at > now() - interval '60 seconds'
  ) then
    return;
  end if;

  select p.status into v_status
  from public.profiles p
  where p.user_id = v_uid;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_uid, 'auth.login', v_uid::text, jsonb_build_object('status', v_status));
end;
$$;

revoke execute on function public.record_login() from public, anon, authenticated;
grant  execute on function public.record_login() to authenticated;
