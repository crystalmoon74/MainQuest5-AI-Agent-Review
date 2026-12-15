-- =============================================================================
-- M4-T2  관리자 열람: 업무 테이블 select 정책에서 관리자 분기 제거 + 감사되는 관리자 RPC 4개
--   정책    projects·artifacts·runs·run_logs·documents select = 소유자 분기만 (이름을 *_select_owner 로 바꿔 drop/create)
--           관리자도 본인 작업은 소유자 분기로 그대로 보인다. 타인 작업은 테이블 직접 읽기 []. (SEC-F-13, C1, P12)
--           profiles·departments·audit_logs 의 관리자 직접 읽기는 그대로(사용자 관리 메타데이터, C11).
--   RPC     #57 admin_list_projects(...)   목록(메타데이터만) + 감사 admin.list_projects {filters, count, total, purpose}
--           #58 admin_view_project(id)     작업 상세(단계별 현재 버전·문서 메타데이터·실행 목록) + 감사 admin.view_project {owner_id}
--           #59 admin_view_run(id)         실행 1건 + 실행 로그(마스킹본) + 감사 admin.view_run {project_id, owner_id}
--           #60 admin_ops_summary(days)    운영 집계(업무 내용 없음, 감사 없음)
--   내부    private.admin_project_json(projects)  목록·상세 공용 행 모양
-- 근거: PRD v2.5 §5.5 ADM-03·04·05, §9, §12 SEC-02·08, §14 AC-09, _workspace/M4/01_planner_tasks.md 판단 1·4·5, 계약 #57~#60,
--       _workspace/M2/04·M3b/04 SEC-F-13(관리자 직접 읽기·mask_preview 열람 감사 없음)
-- 선행: 0100 ~ 1500.
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행(1500 다음). 한 트랜잭션이라 정책 교체 중간 상태가 남지 않는다.
--       이 파일은 적용 후 수정하지 않는다.
-- 규칙: 함수는 모두 security definer·search_path = '' 이고 객체를 스키마로 한정한다. EXECUTE 는 먼저 모두 회수한 뒤 authenticated 만.
--       정규식 수량자는 255 이하, 길이는 char_length 로 검사한다(evolve 3차).
--
-- 공통 규칙 (관리자 RPC)
--   - 맨 먼저 is_admin()(role admin & status active) 확인, 아니면 42501 forbidden. anon 은 EXECUTE 가 없다(PostgREST 401 42501).
--   - 감사 insert 는 결과를 돌려주기 전에 같은 트랜잭션에서 한다. 감사 insert 가 실패하면 RPC 전체가 실패한다(결과 없음).
--   - 응답·감사 detail 에 비밀값 없음. 문서는 메타데이터만(본문 masked_text·findings 없음, C6).
--     문서 파일명은 저장값을 그대로 돌려준다 — SEC-F-24 수정 뒤 Edge(mask.ts)가 마스킹한 이름만 저장한다.
--     수정 전 테스트 행([SEC] M3b-2)은 cleanup_test_data.sql 21)·22)로 지운다(SQL 에서 다시 마스킹하지 않음: 규칙은 mask.ts 한 곳).
--
-- 권한 요약 (evolve 2차 규칙)
--   이 파일은 테이블 권한을 바꾸지 않는다(정책만 교체).
--   관리자 RPC 4개: anon·service_role EXECUTE 없음(service_role 접근 없음 — Edge Function 이 쓰지 않는다), authenticated 만.
--   private.admin_project_json: API 역할·service_role 모두 EXECUTE 없음(definer RPC 의 소유자만 호출).
--
-- 영향 (기존 계약 변경, 작업표 "API 계약" 머리말)
--   #49 runs·run_logs, #54 documents, projects·artifacts 직접 조회: 관리자에게도 소유자 분기만(관리자 본인 작업 외 []).
--   48-P mask_preview(Edge, 사용자 토큰 읽기): 관리자 토큰으로 타인 작업이면 404 not_found(Edge 코드 변경 없음).
--   project_step_states(invoker): 관리자 토큰으로 타인 작업이면 P0002 not_found.
-- =============================================================================

do $$
begin
  if to_regprocedure('public.profiles_audit_after_update()') is null then
    raise exception '20261214001500_audit_triggers.sql 을 먼저 적용하세요.';
  end if;
end;
$$;

create schema if not exists private;

-- -----------------------------------------------------------------------------
-- 1. select 정책 교체 (관리자 분기 제거)
-- -----------------------------------------------------------------------------
drop policy if exists projects_select_owner_or_admin on public.projects;
drop policy if exists projects_select_owner on public.projects;
create policy projects_select_owner
  on public.projects for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    and (select public.is_active_user())
  );

drop policy if exists artifacts_select_owner_or_admin on public.artifacts;
drop policy if exists artifacts_select_owner on public.artifacts;
create policy artifacts_select_owner
  on public.artifacts for select
  to authenticated
  using (
    (select public.is_active_user())
    and exists (
      select 1 from public.projects p
       where p.id = project_id
         and p.owner_id = (select auth.uid())
         and p.deleted_at is null
    )
  );

drop policy if exists runs_select_owner_or_admin on public.runs;
drop policy if exists runs_select_owner on public.runs;
create policy runs_select_owner
  on public.runs for select
  to authenticated
  using (
    (select public.is_active_user())
    and owner_id = (select auth.uid())
    and exists (
      select 1 from public.projects p
       where p.id = project_id
         and p.owner_id = (select auth.uid())
         and p.deleted_at is null
    )
  );

drop policy if exists run_logs_select_owner_or_admin on public.run_logs;
drop policy if exists run_logs_select_owner on public.run_logs;
create policy run_logs_select_owner
  on public.run_logs for select
  to authenticated
  using (
    (select public.is_active_user())
    and exists (
      select 1
        from public.runs r
        join public.projects p on p.id = r.project_id
       where r.id = run_id
         and r.owner_id = (select auth.uid())
         and p.owner_id = (select auth.uid())
         and p.deleted_at is null
    )
  );

drop policy if exists documents_select_owner_or_admin on public.documents;
drop policy if exists documents_select_owner on public.documents;
create policy documents_select_owner
  on public.documents for select
  to authenticated
  using (
    (select public.is_active_user())
    and owner_id = (select auth.uid())
    and deleted_at is null
    and exists (
      select 1 from public.projects p
       where p.id = project_id
         and p.owner_id = (select auth.uid())
         and p.deleted_at is null
    )
  );

-- -----------------------------------------------------------------------------
-- 2. 내부 도우미: 작업 1행 -> 목록·상세 공용 모양 (#57 행)
--    소유자 이름·이메일·부서는 현재 profiles 값(작업 생성 당시가 아님).
-- -----------------------------------------------------------------------------
create or replace function private.admin_project_json(p public.projects)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id',              p.id,
    'task_name',       p.task_name,
    'status',          p.status,
    'grade',           p.grade,
    'created_at',      p.created_at,
    'updated_at',      p.updated_at,
    'deleted_at',      p.deleted_at,
    'owner_id',        p.owner_id,
    'owner_name',      pr.name,
    'owner_email',     pr.email,
    'department_id',   pr.department_id,
    'department_name', d.name)
    from (select 1) as one
    left join public.profiles pr on pr.user_id = p.owner_id
    left join public.departments d on d.id = pr.department_id;
$$;

revoke execute on function private.admin_project_json(public.projects) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. #57 admin_list_projects(...) -> {total, rows:[#57 행]}  updated_at desc, id
--    인자(모두 선택):
--      p_department_id  uuid 문자열 | null   소유자의 현재 부서
--      p_owner_id       uuid 문자열 | null
--      p_grade          'A'|'B'|'C'|'D'|'HOLD' | null
--      p_status         'draft'|'analyzed'|'judged'|'prd_final'|'closed' | null
--      p_include_deleted boolean (null = false)
--      p_query          앞뒤 공백 제거 후 1~100자, 제어문자 없음 | null — 작업명·소유자 이름·이메일 부분 일치(대소문자 무시)
--      p_limit 1~200 (기본 100; p_purpose 'csv' 이면 1~2000), p_offset 0~100000 (기본 0), p_purpose 'list'|'csv' (기본 'list')
--      CSV 내보내기는 한 번 호출(limit 2000)로 받아 감사 1건이 되게 한다(M4 frontend 계약 확인 2). 2000 초과분은 화면이 total 로 알린다.
--    uuid 인자를 text 로 받는 이유: 형식 오류를 22023 invalid_filter 로 돌려주기 위해(uuid 타입이면 PostgREST 가 22P02).
--    오류: 42501 forbidden -> 22023 invalid_filter
--    감사: admin.list_projects target null, detail {filters:{department_id, owner_id, grade, status, include_deleted, query, limit, offset},
--          count(돌려준 행 수), total(조건에 맞는 전체 수), purpose}
-- -----------------------------------------------------------------------------
create or replace function public.admin_list_projects(
  p_department_id   text    default null,
  p_owner_id        text    default null,
  p_grade           text    default null,
  p_status          text    default null,
  p_include_deleted boolean default false,
  p_query           text    default null,
  p_limit           integer default 100,
  p_offset          integer default 0,
  p_purpose         text    default 'list'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_uuid    constant text := '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$';
  v_actor   uuid := auth.uid();
  v_dept    uuid;
  v_owner   uuid;
  v_q       text;
  v_lq      text;
  v_incl    boolean := coalesce(p_include_deleted, false);
  v_limit   integer := coalesce(p_limit, 100);
  v_offset  integer := coalesce(p_offset, 0);
  v_purpose text := coalesce(p_purpose, 'list');
  v_total   bigint;
  v_rows    jsonb;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_department_id is not null then
    if p_department_id !~ c_uuid then
      raise exception 'invalid_filter' using errcode = '22023', detail = 'department_id';
    end if;
    v_dept := p_department_id::uuid;
  end if;
  if p_owner_id is not null then
    if p_owner_id !~ c_uuid then
      raise exception 'invalid_filter' using errcode = '22023', detail = 'owner_id';
    end if;
    v_owner := p_owner_id::uuid;
  end if;
  if p_grade is not null and p_grade not in ('A', 'B', 'C', 'D', 'HOLD') then
    raise exception 'invalid_filter' using errcode = '22023', detail = 'grade';
  end if;
  if p_status is not null and p_status not in ('draft', 'analyzed', 'judged', 'prd_final', 'closed') then
    raise exception 'invalid_filter' using errcode = '22023', detail = 'status';
  end if;
  if p_query is not null then
    v_q := btrim(p_query);
    if char_length(v_q) < 1 or char_length(v_q) > 100 or v_q ~ '[[:cntrl:]]' then
      raise exception 'invalid_filter' using errcode = '22023', detail = 'query';
    end if;
    v_lq := lower(v_q);
  end if;
  if v_purpose not in ('list', 'csv') then
    raise exception 'invalid_filter' using errcode = '22023', detail = 'purpose';
  end if;
  if v_limit < 1 or v_limit > (case when v_purpose = 'csv' then 2000 else 200 end)
     or v_offset < 0 or v_offset > 100000 then
    raise exception 'invalid_filter' using errcode = '22023', detail = 'limit';
  end if;

  with f as (
    select p.id, p.updated_at
      from public.projects p
      left join public.profiles pr on pr.user_id = p.owner_id
     where (v_incl or p.deleted_at is null)
       and (v_dept is null or pr.department_id = v_dept)
       and (v_owner is null or p.owner_id = v_owner)
       and (p_grade is null or p.grade = p_grade)
       and (p_status is null or p.status = p_status)
       and (v_lq is null
            or strpos(lower(p.task_name), v_lq) > 0
            or strpos(lower(coalesce(pr.name, '')), v_lq) > 0
            or strpos(lower(coalesce(pr.email, '')), v_lq) > 0)
  ),
  page as (
    select f.id, f.updated_at
      from f
     order by f.updated_at desc, f.id
     limit v_limit offset v_offset
  )
  select (select count(*) from f),
         coalesce((select jsonb_agg(private.admin_project_json(p) order by pg.updated_at desc, pg.id)
                     from page pg
                     join public.projects p on p.id = pg.id), '[]'::jsonb)
    into v_total, v_rows;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_actor, 'admin.list_projects', null,
          jsonb_build_object(
            'filters', jsonb_build_object(
              'department_id',   v_dept,
              'owner_id',        v_owner,
              'grade',           p_grade,
              'status',          p_status,
              'include_deleted', v_incl,
              'query',           v_q,
              'limit',           v_limit,
              'offset',          v_offset),
            'count',   jsonb_array_length(v_rows),
            'total',   v_total,
            'purpose', v_purpose));

  return jsonb_build_object('total', v_total, 'rows', v_rows);
end;
$$;

revoke execute on function public.admin_list_projects(text, text, text, text, boolean, text, integer, integer, text)
  from public, anon, authenticated, service_role;
grant  execute on function public.admin_list_projects(text, text, text, text, boolean, text, integer, integer, text)
  to authenticated;

-- -----------------------------------------------------------------------------
-- 4. #58 admin_view_project(p_project_id) -> {project, artifacts, documents, runs}
--    삭제된 작업도 볼 수 있다(목록의 "삭제 포함"과 짝).
--    artifacts: 단계별 현재(최대) version 1행씩, input -> analysis -> assessment -> prd 순
--               {stage, version, payload, approved_at, approved_by_name, created_at}
--    documents: 메타데이터만 {id, filename, type_tag, chars, created_at, deleted_at}, created_at 순 (삭제 문서 포함)
--    runs:      최근 100건 started_at desc {id, stage, status, provider, model, prompt_version, iteration,
--               tokens_in, tokens_out, error_code, started_at, ended_at}
--    오류: 42501 forbidden -> P0002 not_found
--    감사: admin.view_project target = project_id, detail {owner_id}
-- -----------------------------------------------------------------------------
create or replace function public.admin_view_project(p_project_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_p     public.projects%rowtype;
  v_arts  jsonb;
  v_docs  jsonb;
  v_runs  jsonb;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_project_id is not null then
    select * into v_p from public.projects p where p.id = p_project_id;
  end if;
  if v_p.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'stage',            a.stage,
           'version',          a.version,
           'payload',          a.payload,
           'approved_at',      a.approved_at,
           'approved_by_name', (select pr.name from public.profiles pr where pr.user_id = a.approved_by),
           'created_at',       a.created_at)
         order by array_position(array['input', 'analysis', 'assessment', 'prd']::text[], a.stage)), '[]'::jsonb)
    into v_arts
    from (select distinct on (x.stage) x.*
            from public.artifacts x
           where x.project_id = v_p.id
           order by x.stage, x.version desc) a;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',         d.id,
           'filename',   d.filename,
           'type_tag',   d.type_tag,
           'chars',      d.chars,
           'created_at', d.created_at,
           'deleted_at', d.deleted_at)
         order by d.created_at, d.id), '[]'::jsonb)
    into v_docs
    from public.documents d
   where d.project_id = v_p.id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',             r.id,
           'stage',          r.stage,
           'status',         r.status,
           'provider',       r.provider,
           'model',          r.model,
           'prompt_version', r.prompt_version,
           'iteration',      r.iteration,
           'tokens_in',      r.tokens_in,
           'tokens_out',     r.tokens_out,
           'error_code',     r.error_code,
           'started_at',     r.started_at,
           'ended_at',       r.ended_at)
         order by r.started_at desc, r.id), '[]'::jsonb)
    into v_runs
    from (select * from public.runs x
           where x.project_id = v_p.id
           order by x.started_at desc, x.id
           limit 100) r;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_actor, 'admin.view_project', v_p.id::text, jsonb_build_object('owner_id', v_p.owner_id));

  return jsonb_build_object(
    'project',   private.admin_project_json(v_p),
    'artifacts', v_arts,
    'documents', v_docs,
    'runs',      v_runs);
end;
$$;

revoke execute on function public.admin_view_project(uuid) from public, anon, authenticated, service_role;
grant  execute on function public.admin_view_project(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. #59 admin_view_run(p_run_id) -> {run:{#58 runs 행 + project_id}, logs:[...]}
--    logs: seq 순 최대 500행 {seq, type, tool, summary, payload, latency_ms, tokens_in, tokens_out, created_at}
--          (payload·summary 는 저장 시점에 이미 마스킹된 값 — run_logs 규칙)
--    오류: 42501 forbidden -> P0002 not_found
--    감사: admin.view_run target = run_id, detail {project_id, owner_id}
-- -----------------------------------------------------------------------------
create or replace function public.admin_view_run(p_run_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_r     public.runs%rowtype;
  v_logs  jsonb;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_run_id is not null then
    select * into v_r from public.runs r where r.id = p_run_id;
  end if;
  if v_r.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'seq',        l.seq,
           'type',       l.type,
           'tool',       l.tool,
           'summary',    l.summary,
           'payload',    l.payload,
           'latency_ms', l.latency_ms,
           'tokens_in',  l.tokens_in,
           'tokens_out', l.tokens_out,
           'created_at', l.created_at)
         order by l.seq), '[]'::jsonb)
    into v_logs
    from (select * from public.run_logs x
           where x.run_id = v_r.id
           order by x.seq
           limit 500) l;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_actor, 'admin.view_run', v_r.id::text,
          jsonb_build_object('project_id', v_r.project_id, 'owner_id', v_r.owner_id));

  return jsonb_build_object(
    'run', jsonb_build_object(
      'id',             v_r.id,
      'project_id',     v_r.project_id,
      'stage',          v_r.stage,
      'status',         v_r.status,
      'provider',       v_r.provider,
      'model',          v_r.model,
      'prompt_version', v_r.prompt_version,
      'iteration',      v_r.iteration,
      'tokens_in',      v_r.tokens_in,
      'tokens_out',     v_r.tokens_out,
      'error_code',     v_r.error_code,
      'started_at',     v_r.started_at,
      'ended_at',       v_r.ended_at),
    'logs', v_logs);
end;
$$;

revoke execute on function public.admin_view_run(uuid) from public, anon, authenticated, service_role;
grant  execute on function public.admin_view_run(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. #60 admin_ops_summary(p_days) -> 운영 집계 (업무 내용 없음, 감사 없음 — 판단 5)
--    p_days: 1~30 정수 (화면은 1·7·30). 기간 = now() - p_days 일 이후 시작한 실행.
--    {days,
--     runs:{total, by_status:{running, awaiting_approval, completed, failed, cancelled}, success_rate},
--       success_rate = (awaiting_approval + completed) / (running 이 아닌 실행 수), 소수 4자리, 끝난 실행이 없으면 null
--     error_top:[{error_code, count}] 최대 5, 많은 순
--     stage_avg_ms:{analyze, assess, prd}  끝난 실행의 (ended_at - started_at) 평균 ms, 없으면 null
--     tokens:[{day(서울 날짜 YYYY-MM-DD), model, tokens_in, tokens_out}] 날짜·모델 순
--     today:{used, daily_limit, active_model}  오늘(서울) 활성 설정의 전체 호출 수(llm_usage global, generate+test) / daily_limit.
--            활성 설정이 없으면 세 값 모두 null}
--    오류: 42501 forbidden -> 22023 invalid_filter
-- -----------------------------------------------------------------------------
create or replace function public.admin_ops_summary(p_days integer default 7)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since   timestamptz;
  v_total   bigint;
  v_running bigint;
  v_await   bigint;
  v_done    bigint;
  v_failed  bigint;
  v_cancel  bigint;
  v_ended   bigint;
  v_errors  jsonb;
  v_avg     jsonb;
  v_tokens  jsonb;
  v_set     public.llm_settings%rowtype;
  v_today   jsonb;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 30 then
    raise exception 'invalid_filter' using errcode = '22023', detail = 'days';
  end if;

  v_since := now() - make_interval(days => p_days);

  select count(*),
         count(*) filter (where r.status = 'running'),
         count(*) filter (where r.status = 'awaiting_approval'),
         count(*) filter (where r.status = 'completed'),
         count(*) filter (where r.status = 'failed'),
         count(*) filter (where r.status = 'cancelled')
    into v_total, v_running, v_await, v_done, v_failed, v_cancel
    from public.runs r
   where r.started_at >= v_since;
  v_ended := v_total - v_running;

  select coalesce(jsonb_agg(jsonb_build_object('error_code', e.error_code, 'count', e.n)
                            order by e.n desc, e.error_code), '[]'::jsonb)
    into v_errors
    from (select r.error_code, count(*) as n
            from public.runs r
           where r.started_at >= v_since and r.error_code is not null
           group by r.error_code
           order by count(*) desc, r.error_code
           limit 5) e;

  select jsonb_build_object(
           'analyze', round(avg(extract(epoch from (r.ended_at - r.started_at)) * 1000) filter (where r.stage = 'analyze'))::bigint,
           'assess',  round(avg(extract(epoch from (r.ended_at - r.started_at)) * 1000) filter (where r.stage = 'assess'))::bigint,
           'prd',     round(avg(extract(epoch from (r.ended_at - r.started_at)) * 1000) filter (where r.stage = 'prd'))::bigint)
    into v_avg
    from public.runs r
   where r.started_at >= v_since and r.ended_at is not null;

  select coalesce(jsonb_agg(jsonb_build_object('day', t.day, 'model', t.model, 'tokens_in', t.tin, 'tokens_out', t.tout)
                            order by t.day, t.model), '[]'::jsonb)
    into v_tokens
    from (select to_char((r.started_at at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as day,
                 r.model,
                 sum(r.tokens_in)  as tin,
                 sum(r.tokens_out) as tout
            from public.runs r
           where r.started_at >= v_since
           group by 1, 2) t;

  select * into v_set from public.llm_settings s where s.is_active limit 1;
  if v_set.id is null then
    v_today := jsonb_build_object('used', null, 'daily_limit', null, 'active_model', null);
  else
    v_today := jsonb_build_object(
      'used',         private.llm_usage_get(private.llm_seoul_day(clock_timestamp()), 'global', v_set.id, null,
                                            array['generate', 'test']),
      'daily_limit',  v_set.daily_limit,
      'active_model', v_set.model);
  end if;

  return jsonb_build_object(
    'days', p_days,
    'runs', jsonb_build_object(
      'total', v_total,
      'by_status', jsonb_build_object(
        'running',           v_running,
        'awaiting_approval', v_await,
        'completed',         v_done,
        'failed',            v_failed,
        'cancelled',         v_cancel),
      'success_rate', case when v_ended > 0 then round((v_await + v_done)::numeric / v_ended, 4) end),
    'error_top',    v_errors,
    'stage_avg_ms', v_avg,
    'tokens',       v_tokens,
    'today',        v_today);
end;
$$;

revoke execute on function public.admin_ops_summary(integer) from public, anon, authenticated, service_role;
grant  execute on function public.admin_ops_summary(integer) to authenticated;

notify pgrst, 'reload schema';

-- 적용 확인 (SQL Editor, 읽기만 — U2). 기대값은 주석 오른쪽.
--   select (select count(*) from pg_policies
--            where schemaname = 'public' and cmd = 'SELECT'
--              and tablename in ('projects', 'artifacts', 'runs', 'run_logs', 'documents')
--              and qual like '%is_admin%')                                                          as admin_branches,   -- 0
--          (select count(*) from pg_policies
--            where schemaname = 'public'
--              and policyname in ('projects_select_owner', 'artifacts_select_owner', 'runs_select_owner',
--                                 'run_logs_select_owner', 'documents_select_owner'))                as owner_policies,   -- 5
--          has_function_privilege('authenticated', 'public.admin_view_project(uuid)', 'execute')     as auth_view,        -- true
--          has_function_privilege('anon',          'public.admin_view_project(uuid)', 'execute')     as anon_view,        -- false
--          has_function_privilege('service_role',  'public.admin_view_project(uuid)', 'execute')     as svc_view,         -- false
--          has_function_privilege('service_role',  'public.admin_list_projects(text,text,text,text,boolean,text,integer,integer,text)', 'execute') as svc_list, -- false
--          has_function_privilege('service_role',  'public.admin_view_run(uuid)', 'execute')         as svc_run,          -- false
--          has_function_privilege('service_role',  'public.admin_ops_summary(integer)', 'execute')   as svc_ops;          -- false
