-- =============================================================================
-- M1-T1  인증 핵심 스키마: departments, profiles, is_admin(), is_active_user(),
--        handle_new_user() 가입 트리거, RLS·컬럼 권한
-- 근거: PRD v2.2 §5.1(AUTH-01,02,04,05), §5.5(ADM-02), §9, §12(SEC-02)
-- 적용: npx supabase db push, 또는 Supabase SQL Editor에 파일 전체를 붙여넣어 1회 실행.
--       이 파일은 적용 후 수정하지 않는다. 변경은 새 마이그레이션 파일로 한다.
-- 규칙: security definer 함수는 search_path = '' 이고 모든 객체를 스키마로 한정한다.
--       Supabase는 public 스키마의 새 테이블·함수에 anon/authenticated 권한을 기본으로
--       주므로, 각 객체마다 권한을 먼저 모두 회수한 뒤 필요한 것만 다시 준다.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. 공통: updated_at 갱신 트리거 함수 (invoker 권한)
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.set_updated_at() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1. departments (부서 마스터, ADM-02)
-- -----------------------------------------------------------------------------
create table public.departments (
  id          uuid        primary key default gen_random_uuid(),
  name        text        not null,
  active      boolean     not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint departments_name_not_blank check (char_length(btrim(name)) between 1 and 100),
  constraint departments_name_key unique (name)
);

comment on table public.departments is '부서 마스터. 가입 화면 드롭다운은 active=true 행만 노출.';

create trigger departments_set_updated_at
  before update on public.departments
  for each row execute function public.set_updated_at();

alter table public.departments enable row level security;

-- -----------------------------------------------------------------------------
-- 2. profiles (auth.users 1:1, 가입 트리거가 생성)
-- -----------------------------------------------------------------------------
create table public.profiles (
  user_id        uuid        primary key references auth.users (id) on delete cascade,
  name           text        not null,
  email          text        not null,
  department_id  uuid        not null references public.departments (id),
  role           text        not null default 'user',
  status         text        not null default 'pending',
  consent_at     timestamptz not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint profiles_name_not_blank check (char_length(btrim(name)) between 1 and 100),
  constraint profiles_role_check   check (role in ('user', 'admin')),
  constraint profiles_status_check check (status in ('pending', 'active', 'suspended'))
);

comment on table public.profiles is
  '사용자 프로필. role/status 는 admin_update_profile() RPC 또는 SQL Editor(서비스 권한)로만 변경.';

create index profiles_department_id_idx on public.profiles (department_id);
create index profiles_status_idx on public.profiles (status);

alter table public.profiles enable row level security;

-- 본인 수정 시: updated_at 갱신, 부서를 바꾸면 활성 부서인지 확인 (invoker 권한)
create or replace function public.profiles_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.department_id is distinct from old.department_id
     and not exists (
       select 1 from public.departments d
       where d.id = new.department_id and d.active
     ) then
    raise exception 'invalid_department' using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.profiles_before_update() from public, anon, authenticated;

create trigger profiles_before_update
  before update on public.profiles
  for each row execute function public.profiles_before_update();

-- -----------------------------------------------------------------------------
-- 3. 권한 판정 함수 (정책에서 재사용). security definer 로 profiles 를 RLS 없이 읽는다.
-- -----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.user_id = auth.uid()
      and p.role = 'admin'
      and p.status = 'active'
  );
$$;

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.user_id = auth.uid()
      and p.status = 'active'
  );
$$;

revoke execute on function public.is_admin()       from public, anon, authenticated;
revoke execute on function public.is_active_user() from public, anon, authenticated;
grant  execute on function public.is_admin()       to authenticated, service_role;
grant  execute on function public.is_active_user() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. 가입 트리거: auth.users insert -> profiles 생성 (AUTH-01, AUTH-02, AUTH-05, AC-01)
--    metadata 에서 name, department_id, consent 만 읽는다. role/status 는 절대 읽지 않는다.
--    검증 실패 시 예외 -> auth.users insert 롤백 -> 가입 자체가 실패한다.
-- -----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_meta      jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name      text  := btrim(coalesce(v_meta ->> 'name', ''));
  v_dept_text text  := btrim(coalesce(v_meta ->> 'department_id', ''));
  v_dept      uuid;
begin
  if new.email is null or btrim(new.email) = '' then
    raise exception 'invalid_signup: email' using errcode = '22023';
  end if;

  if v_name = '' or char_length(v_name) > 100 then
    raise exception 'invalid_signup: name' using errcode = '22023';
  end if;

  if v_dept_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'invalid_signup: department' using errcode = '22023';
  end if;
  v_dept := v_dept_text::uuid;

  if not exists (
    select 1 from public.departments d
    where d.id = v_dept and d.active
  ) then
    raise exception 'invalid_signup: department' using errcode = '22023';
  end if;

  -- consent 는 JSON boolean true 만 인정 ("true" 문자열, 1 등은 거부)
  if coalesce(v_meta -> 'consent', 'null'::jsonb) <> 'true'::jsonb then
    raise exception 'invalid_signup: consent' using errcode = '22023';
  end if;

  insert into public.profiles (user_id, name, email, department_id, role, status, consent_at)
  values (new.id, v_name, new.email, v_dept, 'user', 'pending', now());

  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 이메일 변경 시 profiles.email 동기화 (ADM-01 목록 표시용)
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null and new.email is distinct from old.email then
    update public.profiles set email = new.email where user_id = new.id;
  end if;
  return new;
end;
$$;

revoke execute on function public.handle_user_email_change() from public, anon, authenticated;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.handle_user_email_change();

-- -----------------------------------------------------------------------------
-- 5. 테이블 권한 (컬럼 권한 포함). RLS 와 별개로 먼저 적용되는 1차 관문.
-- -----------------------------------------------------------------------------
revoke all on table public.departments from anon, authenticated;
grant select on table public.departments to anon, authenticated;
grant insert (name, active) on table public.departments to authenticated;
grant update (name, active) on table public.departments to authenticated;
-- delete 권한 없음: 부서는 비활성(active=false)으로만 정리한다 (ADM-02).

revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
-- 본인 수정 가능 컬럼은 name, department_id 뿐. role/status/email 등을 포함한 update 는 42501.
grant update (name, department_id) on table public.profiles to authenticated;
-- insert/delete 권한 없음: 생성은 가입 트리거, 삭제는 auth.users 삭제(cascade)로만.

-- -----------------------------------------------------------------------------
-- 6. RLS 정책
-- -----------------------------------------------------------------------------
-- departments: 비로그인(가입 화면)은 활성 부서만
create policy departments_select_anon
  on public.departments for select
  to anon
  using (active);

-- departments: 로그인 사용자는 활성 부서 + 본인 소속 부서(비활성이어도), admin 은 전체
create policy departments_select_authenticated
  on public.departments for select
  to authenticated
  using (
    active
    or (select public.is_admin())
    or id = (
      select p.department_id from public.profiles p
      where p.user_id = (select auth.uid())
    )
  );

create policy departments_insert_admin
  on public.departments for insert
  to authenticated
  with check ((select public.is_admin()));

create policy departments_update_admin
  on public.departments for update
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- profiles: 본인 또는 admin 조회
create policy profiles_select_own_or_admin
  on public.profiles for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or (select public.is_admin())
  );

-- profiles: 본인만 수정(정지 사용자 제외). 수정 가능한 컬럼은 위 컬럼 권한으로 제한.
-- admin 의 role/status 변경은 admin_update_profile() RPC(감사 로그 기록)로만 한다.
create policy profiles_update_own
  on public.profiles for update
  to authenticated
  using (user_id = (select auth.uid()) and status <> 'suspended')
  with check (user_id = (select auth.uid()));
