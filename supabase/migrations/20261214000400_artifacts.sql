-- =============================================================================
-- M2-T1  artifacts(단계 결과·버전·승인) + RLS + 단계 상태 계산 + projects.status·grade 재계산
-- 근거: PRD v2.3 §5.2(WS-02, WS-04), §5.3(AGT-03 잠금), §9(artifacts), §12(SEC-02)
--       작업표 _workspace/M2/01_planner_tasks.md 계약 #19·#20·#23 과 "단계 상태 계산"·"재계산" 표
-- 선행: 20261214000100_auth_core.sql, 20261214000200_audit_admin.sql, 20261214000300_projects.sql
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행 (또는 npx supabase db push).
--       이 파일은 적용 후 수정하지 않는다. 변경은 새 마이그레이션 파일로 한다.
-- 규칙: 함수는 모두 search_path = '' 이고 객체를 스키마로 한정한다.
--       Supabase 기본 권한(anon/authenticated 에 자동 grant)을 무력화하기 위해 객체마다 권한을 먼저 회수한다.
--
-- 시각 규칙 (재실행 필요 판단에 쓰임):
--   created_at  = 행을 만든 시각 (clock_timestamp: 같은 트랜잭션 안에서도 문장 순서대로 증가)
--   updated_at  = payload(내용)가 마지막으로 바뀐 시각. 승인(approved_*)만 바뀌면 그대로 둔다.
--                 승인 때문에 뒤 단계가 "재실행 필요"로 바뀌면 안 되기 때문이다.
--   stale       = 어떤 stage 최신 행의 created_at < 바로 앞 stage 최신 행의 updated_at
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. 내부 스키마 (PostgREST 에 노출되지 않음). 단계 상태 계산 본체를 둔다.
--    project_step_states()(invoker, RLS 적용)와 approve_artifact()·recompute_project_status()
--    (definer) 가 같은 계산을 쓰기 위함. 본체는 invoker 라서 호출한 역할의 RLS 범위만 읽는다.
-- -----------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1. artifacts
--    created_by / approved_by 에 FK 를 두지 않는다: 사용자 삭제 시 on delete set null 이
--    UPDATE 가 되어 재계산 트리거가 삭제 도중의 projects 를 건드리게 되고, 기록은 사용자보다
--    오래 남아야 하기 때문이다(audit_logs.actor_id 와 같은 이유).
-- -----------------------------------------------------------------------------
create table public.artifacts (
  id           uuid        primary key default gen_random_uuid(),
  project_id   uuid        not null references public.projects (id) on delete cascade,
  stage        text        not null,
  version      integer     not null default 1,
  payload      jsonb       not null default '{}'::jsonb,
  created_by   uuid        default auth.uid(),
  created_at   timestamptz not null default clock_timestamp(),
  updated_at   timestamptz not null default clock_timestamp(),
  approved_by  uuid,
  approved_at  timestamptz,
  constraint artifacts_stage_check   check (stage in ('input', 'analysis', 'assessment', 'prd')),
  constraint artifacts_version_check check (version >= 1),
  constraint artifacts_payload_object check (jsonb_typeof(payload) = 'object'),
  -- input 은 승인 대상이 아니다
  constraint artifacts_input_not_approved check (stage <> 'input' or (approved_at is null and approved_by is null)),
  constraint artifacts_project_stage_version_key unique (project_id, stage, version)
);

comment on table public.artifacts is
  '단계 결과(input/analysis/assessment/prd)와 버전·승인. 사용자 직접 쓰기 불가 — RPC(save_input, approve_artifact, duplicate_project) 또는 서비스 역할만.';
comment on column public.artifacts.updated_at is
  'payload 가 마지막으로 바뀐 시각(승인만 바뀌면 그대로). 재실행 필요(stale) 판단 기준.';

-- 최신 행 조회(order by version desc limit 1)는 위 unique 인덱스(project_id, stage, version)를 쓴다.

alter table public.artifacts enable row level security;

-- -----------------------------------------------------------------------------
-- 2. artifacts before update: 식별 컬럼 변경 금지, updated_at 은 payload 가 바뀔 때만 갱신
-- -----------------------------------------------------------------------------
create or replace function public.artifacts_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id         is distinct from old.id
     or new.project_id is distinct from old.project_id
     or new.stage      is distinct from old.stage
     or new.version    is distinct from old.version
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by then
    raise exception 'artifact_immutable_column' using errcode = '55000';
  end if;

  if new.payload is distinct from old.payload then
    new.updated_at := clock_timestamp();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

revoke execute on function public.artifacts_before_update() from public, anon, authenticated;

create trigger artifacts_before_update
  before update on public.artifacts
  for each row execute function public.artifacts_before_update();

-- -----------------------------------------------------------------------------
-- 3. 단계 상태 계산 본체 (invoker, 내부 전용)
--    계약 #19 표:
--      STEP 1 input       locked 없음                         done: 최신 input.payload.problem 공백 아님
--      STEP 2 analysis    STEP 1 done 아님 -> need_input        done: 최신 analysis 승인 & stale 아님
--      STEP 3 assessment  STEP 2 done 아님 -> need_approval_1   done: 최신 assessment 승인 & stale 아님
--      STEP 4 prd         STEP 3 done 아님 -> need_approval_2,
--                         승인 grade D/HOLD -> grade_not_eligible done: 최신 prd 승인 & stale 아님
--      STEP 5 (없음)      STEP 4 done 아님 -> need_approval_3   (열리면 current)
--    우선순위 locked > stale > done > current.
--    o_grade: STEP 3 이 done 일 때 승인된 최신 assessment 의 payload.grade(허용 값만), 나머지 행은 null.
-- -----------------------------------------------------------------------------
create or replace function private.step_states(p_project_id uuid)
returns table (
  o_step         integer,
  o_stage        text,
  o_state        text,
  o_lock_reason  text,
  o_artifact_id  uuid,
  o_version      integer,
  o_approved_at  timestamptz,
  o_grade        text
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_in public.artifacts%rowtype;
  v_an public.artifacts%rowtype;
  v_as public.artifacts%rowtype;
  v_pr public.artifacts%rowtype;
  s1 text; s2 text; s3 text; s4 text; s5 text;
  r2 text; r3 text; r4 text; r5 text;
  v_grade text;
begin
  select a.* into v_in from public.artifacts a
   where a.project_id = p_project_id and a.stage = 'input'      order by a.version desc limit 1;
  select a.* into v_an from public.artifacts a
   where a.project_id = p_project_id and a.stage = 'analysis'   order by a.version desc limit 1;
  select a.* into v_as from public.artifacts a
   where a.project_id = p_project_id and a.stage = 'assessment' order by a.version desc limit 1;
  select a.* into v_pr from public.artifacts a
   where a.project_id = p_project_id and a.stage = 'prd'        order by a.version desc limit 1;

  -- STEP 1
  if v_in.id is not null
     and jsonb_typeof(v_in.payload -> 'problem') = 'string'
     and btrim(v_in.payload ->> 'problem') <> '' then
    s1 := 'done';
  else
    s1 := 'current';
  end if;

  -- STEP 2
  if s1 <> 'done' then
    s2 := 'locked'; r2 := 'need_input';
  elsif v_an.id is not null and v_an.created_at < v_in.updated_at then
    s2 := 'stale';
  elsif v_an.id is not null and v_an.approved_at is not null then
    s2 := 'done';
  else
    s2 := 'current';
  end if;

  -- STEP 3
  if s2 <> 'done' then
    s3 := 'locked'; r3 := 'need_approval_1';
  elsif v_as.id is not null and v_as.created_at < v_an.updated_at then
    s3 := 'stale';
  elsif v_as.id is not null and v_as.approved_at is not null then
    s3 := 'done';
  else
    s3 := 'current';
  end if;

  if s3 = 'done' then
    v_grade := v_as.payload ->> 'grade';
    if v_grade is null or v_grade not in ('A', 'B', 'C', 'D', 'HOLD') then
      v_grade := null;
    end if;
  end if;

  -- STEP 4
  if s3 <> 'done' then
    s4 := 'locked'; r4 := 'need_approval_2';
  elsif v_grade in ('D', 'HOLD') then
    s4 := 'locked'; r4 := 'grade_not_eligible';
  elsif v_pr.id is not null and v_pr.created_at < v_as.updated_at then
    s4 := 'stale';
  elsif v_pr.id is not null and v_pr.approved_at is not null then
    s4 := 'done';
  else
    s4 := 'current';
  end if;

  -- STEP 5
  if s4 <> 'done' then
    s5 := 'locked'; r5 := 'need_approval_3';
  else
    s5 := 'current';
  end if;

  o_step := 1; o_stage := 'input'; o_state := s1; o_lock_reason := null;
  o_artifact_id := v_in.id; o_version := v_in.version; o_approved_at := v_in.approved_at; o_grade := null;
  return next;

  o_step := 2; o_stage := 'analysis'; o_state := s2; o_lock_reason := r2;
  o_artifact_id := v_an.id; o_version := v_an.version; o_approved_at := v_an.approved_at; o_grade := null;
  return next;

  o_step := 3; o_stage := 'assessment'; o_state := s3; o_lock_reason := r3;
  o_artifact_id := v_as.id; o_version := v_as.version; o_approved_at := v_as.approved_at; o_grade := v_grade;
  return next;

  o_step := 4; o_stage := 'prd'; o_state := s4; o_lock_reason := r4;
  o_artifact_id := v_pr.id; o_version := v_pr.version; o_approved_at := v_pr.approved_at; o_grade := null;
  return next;

  o_step := 5; o_stage := null; o_state := s5; o_lock_reason := r5;
  o_artifact_id := null; o_version := null; o_approved_at := null; o_grade := null;
  return next;
end;
$$;

revoke execute on function private.step_states(uuid) from public, anon, authenticated;
-- invoker 함수라 호출한 역할의 RLS 범위만 읽는다. project_step_states()(invoker)가 authenticated 로 부르므로 필요.
grant  execute on function private.step_states(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. RPC project_step_states(p_project_id)  — 계약 #19 (security invoker)
--    오류: 비활성·비로그인 42501 'forbidden' / 타인·삭제·없음 P0002 'not_found' (RLS 로 안 보임)
-- -----------------------------------------------------------------------------
create or replace function public.project_step_states(p_project_id uuid)
returns table (
  step         integer,
  stage        text,
  state        text,
  lock_reason  text,
  artifact_id  uuid,
  version      integer,
  approved_at  timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_project_id is null or not exists (
    select 1 from public.projects p
     where p.id = p_project_id and p.deleted_at is null
  ) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  return query
    select s.o_step, s.o_stage, s.o_state, s.o_lock_reason, s.o_artifact_id, s.o_version, s.o_approved_at
      from private.step_states(p_project_id) s
     order by s.o_step;
end;
$$;

revoke execute on function public.project_step_states(uuid) from public, anon, authenticated;
grant  execute on function public.project_step_states(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. recompute_project_status(p_project_id)  (security definer, API 역할 EXECUTE 없음)
--    계약 "projects.status·grade 재계산" 표 (위에서부터 첫 번째):
--      STEP 3 done & grade ∈ {D, HOLD} -> closed,    grade
--      STEP 4 done                     -> prd_final, grade
--      STEP 3 done                     -> judged,    grade
--      STEP 2 done                     -> analyzed,  null
--      그 밖                           -> draft,     null
--    삭제된 작업(deleted_at not null)은 건드리지 않는다(soft delete 가드 트리거와 충돌 방지).
-- -----------------------------------------------------------------------------
create or replace function public.recompute_project_status(p_project_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s2 text; v_s3 text; v_s4 text;
  v_grade  text;
  v_status text;
begin
  if p_project_id is null then
    return;
  end if;

  select max(s.o_state) filter (where s.o_step = 2),
         max(s.o_state) filter (where s.o_step = 3),
         max(s.o_state) filter (where s.o_step = 4),
         max(s.o_grade) filter (where s.o_step = 3)
    into v_s2, v_s3, v_s4, v_grade
    from private.step_states(p_project_id) s;

  if v_s3 = 'done' and v_grade in ('D', 'HOLD') then
    v_status := 'closed';
  elsif v_s4 = 'done' then
    v_status := 'prd_final';
  elsif v_s3 = 'done' then
    v_status := 'judged';
  elsif v_s2 = 'done' then
    v_status := 'analyzed';  v_grade := null;
  else
    v_status := 'draft';     v_grade := null;
  end if;

  update public.projects p
     set status = v_status,
         grade  = v_grade
   where p.id = p_project_id
     and p.deleted_at is null
     and (p.status is distinct from v_status or p.grade is distinct from v_grade);
end;
$$;

revoke execute on function public.recompute_project_status(uuid) from public, anon, authenticated;
grant  execute on function public.recompute_project_status(uuid) to service_role;

-- artifacts 변경 -> 상태 재계산 (호출하는 쪽의 협조에 기대지 않는다: M3 서비스 역할 쓰기도 포함)
create or replace function public.artifacts_after_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.recompute_project_status(old.project_id);
  else
    perform public.recompute_project_status(new.project_id);
  end if;
  return null;
end;
$$;

revoke execute on function public.artifacts_after_change() from public, anon, authenticated;

create trigger artifacts_after_change
  after insert or update or delete on public.artifacts
  for each row execute function public.artifacts_after_change();

-- -----------------------------------------------------------------------------
-- 6. 테이블 권한: 사용자(관리자 포함)는 select 만. 쓰기는 RPC(definer)·서비스 역할만 (계약 #23).
-- -----------------------------------------------------------------------------
revoke all on table public.artifacts from anon, authenticated;
grant select on table public.artifacts to authenticated;
grant select, insert, update, delete on table public.artifacts to service_role;

-- -----------------------------------------------------------------------------
-- 7. RLS: 소유자(active) & 삭제되지 않은 작업, 또는 관리자(읽기)
--    insert/update/delete 정책 없음 (권한도 없으므로 42501).
-- -----------------------------------------------------------------------------
create policy artifacts_select_owner_or_admin
  on public.artifacts for select
  to authenticated
  using (
    (
      (select public.is_active_user())
      and exists (
        select 1 from public.projects p
         where p.id = project_id
           and p.owner_id = (select auth.uid())
           and p.deleted_at is null
      )
    )
    or (select public.is_admin())
  );

notify pgrst, 'reload schema';
