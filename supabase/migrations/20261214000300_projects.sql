-- =============================================================================
-- M1-T3  projects 최소 테이블 + RLS (AC-08 검증 기반, 화면은 M2)
-- 근거: PRD v2.2 §5.1(AUTH-02,04), §5.2(WS-01, WS-04), §9, §12(SEC-02)
-- 선행: 20261214000100_auth_core.sql
-- 적용: npx supabase db push, 또는 SQL Editor에 파일 전체를 붙여넣어 1회 실행.
-- =============================================================================

create table public.projects (
  id          uuid        primary key default gen_random_uuid(),
  owner_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  task_name   text        not null,
  status      text        not null default 'draft',
  grade       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  constraint projects_task_name_len check (char_length(btrim(task_name)) between 1 and 200),
  -- WS-04: 작성중 / 분석완료 / 판정완료 / PRD확정 / 종료(부적합)
  constraint projects_status_check check (status in ('draft', 'analyzed', 'judged', 'prd_final', 'closed')),
  constraint projects_grade_check  check (grade is null or grade in ('A', 'B', 'C', 'D', 'HOLD'))
);

comment on table public.projects is
  '작업(업무 1건). 소유자(active)만 읽기/쓰기, admin 은 읽기만. 삭제는 deleted_at 소프트 삭제.';
comment on column public.projects.grade is
  '등급은 서버 코드(규칙 엔진)가 계산해 서비스 역할로 기록한다. 사용자 직접 수정 불가.';

create index projects_owner_updated_idx on public.projects (owner_id, updated_at desc);

create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

alter table public.projects enable row level security;

-- -----------------------------------------------------------------------------
-- 권한: anon 없음. authenticated 는 select/delete(정책 없음 -> 0행) +
--       insert(owner_id, task_name), update(task_name, deleted_at) 컬럼만.
--       status/grade 는 이후 마일스톤에서 서버(서비스 역할·RPC)가 갱신한다.
--       사용자가 grade 를 직접 쓰면 규칙 엔진 판정을 우회할 수 있기 때문이다 (PRD §6.2).
-- -----------------------------------------------------------------------------
revoke all on table public.projects from anon, authenticated;
grant select on table public.projects to authenticated;
grant insert (owner_id, task_name) on table public.projects to authenticated;
grant update (task_name, deleted_at) on table public.projects to authenticated;
-- delete 는 권한은 두되 정책을 만들지 않는다 -> API 계약 #12 대로 "0행" 응답 (소프트 삭제만 허용)
grant delete on table public.projects to authenticated;

-- -----------------------------------------------------------------------------
-- RLS: pending/suspended 사용자는 본인 행이라도 전부 거부 (AUTH-02 서버 강제)
-- -----------------------------------------------------------------------------
create policy projects_select_owner_or_admin
  on public.projects for select
  to authenticated
  using (
    (owner_id = (select auth.uid()) and (select public.is_active_user()))
    or (select public.is_admin())
  );

create policy projects_insert_owner_active
  on public.projects for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and (select public.is_active_user())
  );

create policy projects_update_owner_active
  on public.projects for update
  to authenticated
  using (
    owner_id = (select auth.uid())
    and (select public.is_active_user())
  )
  with check (
    owner_id = (select auth.uid())
    and (select public.is_active_user())
  );

-- delete 정책 없음 (의도적). admin 도 insert/update/delete 불가 (읽기 전용).
