-- =============================================================================
-- pgTAP: 20261214001600_admin_views.sql
--   정책: 5개 테이블 select 정책에 is_admin 없음, 관리자 직접 select 0행(관리자 본인 작업은 보임), 소유자 동작 불변(회귀),
--         관리자 project_step_states(타인) not_found
--   RPC #57~#60: 권한(anon·service_role 없음), 비관리자·pending·정지 관리자 42501 forbidden, 감사 1건씩(detail 키),
--         문서는 메타데이터만(본문·findings 없음), 입력 검증 22023 invalid_filter, 감사 실패 시 RPC 실패, 운영 집계에 업무 내용 없음
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback.
--   실제 데이터가 있는 DB 에서 돌므로 목록 단정은 시험 소유자(owner 필터)로 좁힌다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select set_config('request.jwt.claims', '', true);

create temp table t_mark (k text primary key, v bigint);
create temp table t_res (k text primary key, v jsonb);
grant all on t_mark, t_res to authenticated, anon, service_role;

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000005d1', 'pgtap-m4v-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-0000000005a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4v-a@example.test', '{"name":"열람A","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-0000000005b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4v-b@example.test', '{"name":"열람B","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-0000000005ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4v-admin@example.test', '{"name":"열람관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-0000000005ae', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4v-admin2@example.test', '{"name":"정지관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('c3c3c3c3-0000-4000-8000-0000000005c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4v-pending@example.test', '{"name":"열람대기","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now());
update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-0000000005a1', 'b2b2b2b2-0000-4000-8000-0000000005b2');
update public.profiles set role = 'admin', status = 'active' where user_id = 'adadadad-0000-4000-8000-0000000005ad';
update public.profiles set role = 'admin', status = 'suspended' where user_id = 'adadadad-0000-4000-8000-0000000005ae';

-- PB1: B 작업(입력·분석·문서 2(1 삭제)·실행 2) / PB2: B 삭제 작업 / PA1: A 작업 / PADM: 관리자 본인 작업
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-0000000005b2', 'pgtap B 비밀 업무명'),
  ('22222222-0000-4000-8000-0000000005b2', 'b2b2b2b2-0000-4000-8000-0000000005b2', 'pgtap B 삭제 작업'),
  ('33333333-0000-4000-8000-0000000005a1', 'a1a1a1a1-0000-4000-8000-0000000005a1', 'pgtap A 작업'),
  ('44444444-0000-4000-8000-0000000005ad', 'adadadad-0000-4000-8000-0000000005ad', 'pgtap 관리자 본인 작업');
update public.projects set deleted_at = now() where id = '22222222-0000-4000-8000-0000000005b2';

insert into public.artifacts (project_id, stage, version, payload) values
  ('11111111-0000-4000-8000-0000000005b1', 'input',    1, '{"problem":"B 문제 본문","goal":null,"doc_ids":[]}'),
  ('11111111-0000-4000-8000-0000000005b1', 'analysis', 1, '{"as_is":["B 분석"],"problems":[],"goals":[],"tags":{},"questions":[]}');

insert into public.documents (id, project_id, owner_id, filename, source, type_tag, byte_size, chars, masked_text, findings, deleted_at) values
  ('d0c00000-0000-4000-8000-0000000005d1', '11111111-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-0000000005b2',
   'B 참고 [전화번호].txt', 'txt', 'sop', 30, 14, 'B 문서 본문 마스킹본 [전화번호]', '[{"type":"phone","count":1}]', null),
  ('d0c00000-0000-4000-8000-0000000005d2', '11111111-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-0000000005b2',
   'B 삭제 문서.txt', 'txt', 'other', 10, 5, '', '[]', now());

insert into public.runs (id, project_id, owner_id, stage, status, provider, model, prompt_version)
values ('e0e00000-0000-4000-8000-0000000005e1', '11111111-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-0000000005b2',
        'analyze', 'running', 'gemini', 'gemini-2.5-flash', 'plan.v1+analyze.v1');
insert into public.run_logs (run_id, type, tool, summary, payload) values
  ('e0e00000-0000-4000-8000-0000000005e1', 'plan', null, '계획', '{"tool":"mask_pii"}'),
  ('e0e00000-0000-4000-8000-0000000005e1', 'tool_call', 'mask_pii', '마스킹', '{"findings":[]}');
update public.runs set status = 'awaiting_approval', tokens_in = 10, tokens_out = 5
 where id = 'e0e00000-0000-4000-8000-0000000005e1';
insert into public.runs (id, project_id, owner_id, stage, status, provider, model, error_code, ended_at)
values ('e0e00000-0000-4000-8000-0000000005e2', '11111111-0000-4000-8000-0000000005b1', 'b2b2b2b2-0000-4000-8000-0000000005b2',
        'analyze', 'failed', 'gemini', 'gemini-2.5-flash-lite', 'invalid_key', clock_timestamp());

-- ---------------------------------------------------------------------------
-- 정책 구성
-- ---------------------------------------------------------------------------
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public' and cmd = 'SELECT'
      and tablename in ('projects', 'artifacts', 'runs', 'run_logs', 'documents')
      and qual like '%is_admin%'),
  0, '5개 테이블 select 정책에 is_admin 분기 없음 (SEC-F-13)');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public'
      and policyname in ('projects_select_owner', 'artifacts_select_owner', 'runs_select_owner', 'run_logs_select_owner', 'documents_select_owner')),
  5, '새 소유자 정책 5개');
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'public'
      and policyname in ('projects_select_owner_or_admin', 'artifacts_select_owner_or_admin', 'runs_select_owner_or_admin',
                         'run_logs_select_owner_or_admin', 'documents_select_owner_or_admin')),
  0, '옛 정책 이름 없음');
-- 테이블 권한은 바뀌지 않음(회귀)
select is(has_table_privilege('authenticated', 'public.projects', 'select'), true, 'authenticated projects select 유지');
select is(has_table_privilege('service_role', 'public.documents', 'select'), false, 'service_role documents select 없음(변화 없음)');

-- ---------------------------------------------------------------------------
-- RPC 권한 (evolve 2차: service_role 명시)
-- ---------------------------------------------------------------------------
select is(has_function_privilege('authenticated', 'public.admin_list_projects(text,text,text,text,boolean,text,integer,integer,text)', 'execute'), true,  '#57 authenticated EXECUTE');
select is(has_function_privilege('anon',          'public.admin_list_projects(text,text,text,text,boolean,text,integer,integer,text)', 'execute'), false, '#57 anon 없음');
select is(has_function_privilege('service_role',  'public.admin_list_projects(text,text,text,text,boolean,text,integer,integer,text)', 'execute'), false, '#57 service_role 없음');
select is(has_function_privilege('authenticated', 'public.admin_view_project(uuid)', 'execute'), true,  '#58 authenticated EXECUTE');
select is(has_function_privilege('anon',          'public.admin_view_project(uuid)', 'execute'), false, '#58 anon 없음');
select is(has_function_privilege('service_role',  'public.admin_view_project(uuid)', 'execute'), false, '#58 service_role 없음');
select is(has_function_privilege('authenticated', 'public.admin_view_run(uuid)', 'execute'), true,  '#59 authenticated EXECUTE');
select is(has_function_privilege('anon',          'public.admin_view_run(uuid)', 'execute'), false, '#59 anon 없음');
select is(has_function_privilege('service_role',  'public.admin_view_run(uuid)', 'execute'), false, '#59 service_role 없음');
select is(has_function_privilege('authenticated', 'public.admin_ops_summary(integer)', 'execute'), true,  '#60 authenticated EXECUTE');
select is(has_function_privilege('anon',          'public.admin_ops_summary(integer)', 'execute'), false, '#60 anon 없음');
select is(has_function_privilege('service_role',  'public.admin_ops_summary(integer)', 'execute'), false, '#60 service_role 없음');
select is(has_function_privilege('authenticated', 'private.admin_project_json(public.projects)', 'execute'), false, '내부 도우미 authenticated 없음');
select is(has_function_privilege('service_role',  'private.admin_project_json(public.projects)', 'execute'), false, '내부 도우미 service_role 없음');
select ok((select bool_and(p.prosecdef and 'search_path=""' = any (p.proconfig)) from pg_proc p
            where p.oid in ('public.admin_list_projects(text,text,text,text,boolean,text,integer,integer,text)'::regprocedure,
                            'public.admin_view_project(uuid)'::regprocedure, 'public.admin_view_run(uuid)'::regprocedure,
                            'public.admin_ops_summary(integer)'::regprocedure)),
  '관리자 RPC 4개: security definer + search_path 빈 값');

-- ---------------------------------------------------------------------------
-- 관리자 직접 select: 타인 0행, 본인 작업은 보임
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
select is((select count(*)::int from public.projects where id in ('11111111-0000-4000-8000-0000000005b1', '22222222-0000-4000-8000-0000000005b2', '33333333-0000-4000-8000-0000000005a1')),
  0, '[거부] 관리자 타인 projects 직접 조회 0행(삭제 작업 포함)');
select is((select count(*)::int from public.artifacts where project_id = '11111111-0000-4000-8000-0000000005b1'), 0, '[거부] 관리자 타인 artifacts 0행');
select is((select count(*)::int from public.runs where project_id = '11111111-0000-4000-8000-0000000005b1'), 0, '[거부] 관리자 타인 runs 0행');
select is((select count(*)::int from public.run_logs where run_id = 'e0e00000-0000-4000-8000-0000000005e1'), 0, '[거부] 관리자 타인 run_logs 0행');
select is((select count(*)::int from public.documents where project_id = '11111111-0000-4000-8000-0000000005b1'), 0, '[거부] 관리자 타인 documents 0행(삭제 문서 포함)');
select is((select count(*)::int from public.projects where id = '44444444-0000-4000-8000-0000000005ad'), 1, '[허용] 관리자 본인 작업은 소유자 분기로 보임');
select throws_ok($$select * from public.project_step_states('11111111-0000-4000-8000-0000000005b1')$$,
  'P0002', 'not_found', '[거부] 관리자 타인 작업 project_step_states -> not_found');
reset role;

-- 소유자 B 회귀 (M2~M3b 계약 #19·#49·#54 불변)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-0000000005b2","role":"authenticated"}', true);
select is((select count(*)::int from public.projects where owner_id = 'b2b2b2b2-0000-4000-8000-0000000005b2'), 2, '[허용] B 본인 작업 2건(삭제 행 포함, 0300 과 같음)');
select is((select count(*)::int from public.artifacts where project_id = '11111111-0000-4000-8000-0000000005b1'), 2, '[허용] B artifacts 2행');
select is((select count(*)::int from public.runs where project_id = '11111111-0000-4000-8000-0000000005b1'), 2, '[허용] B runs 2행');
select is((select count(*)::int from public.run_logs where run_id = 'e0e00000-0000-4000-8000-0000000005e1'), 2, '[허용] B run_logs 2행');
select is((select count(*)::int from public.documents where project_id = '11111111-0000-4000-8000-0000000005b1'), 1, '[허용] B documents 살아 있는 1행(삭제 문서 숨김)');
select is((select count(*)::int from public.project_step_states('11111111-0000-4000-8000-0000000005b1')), 5, '[허용] B project_step_states 5행');
-- A 는 B 행 0
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);
select is((select count(*)::int from public.runs where project_id = '11111111-0000-4000-8000-0000000005b1'), 0, '[거부] A 가 B runs 0행(회귀)');

-- ---------------------------------------------------------------------------
-- 비관리자 RPC 거부: A(active)·pending·정지 관리자 -> 42501 forbidden, anon -> 42501(EXECUTE 없음)
-- ---------------------------------------------------------------------------
insert into t_mark values ('m0', (select coalesce(max(id), 0) from public.audit_logs));
select throws_ok($$select public.admin_list_projects()$$, '42501', 'forbidden', '[거부] A admin_list_projects');
select throws_ok($$select public.admin_view_project('11111111-0000-4000-8000-0000000005b1')$$, '42501', 'forbidden', '[거부] A admin_view_project');
select throws_ok($$select public.admin_view_run('e0e00000-0000-4000-8000-0000000005e1')$$, '42501', 'forbidden', '[거부] A admin_view_run');
select throws_ok($$select public.admin_ops_summary(7)$$, '42501', 'forbidden', '[거부] A admin_ops_summary');
select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-0000000005c3","role":"authenticated"}', true);
select throws_ok($$select public.admin_view_project('11111111-0000-4000-8000-0000000005b1')$$, '42501', 'forbidden', '[거부] pending admin_view_project');
select throws_ok($$select public.admin_list_projects()$$, '42501', 'forbidden', '[거부] pending admin_list_projects');
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ae","role":"authenticated"}', true);
select throws_ok($$select public.admin_view_project('11111111-0000-4000-8000-0000000005b1')$$, '42501', 'forbidden', '[거부] 정지된 관리자 admin_view_project');
select throws_ok($$select public.admin_ops_summary(7)$$, '42501', 'forbidden', '[거부] 정지된 관리자 admin_ops_summary');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.admin_view_project('11111111-0000-4000-8000-0000000005b1')$$, '42501', null, '[거부] anon admin_view_project');
select throws_ok($$select public.admin_list_projects()$$, '42501', null, '[거부] anon admin_list_projects');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm0')), 0, '[확인] 거부된 호출은 감사 기록 없음');

-- ---------------------------------------------------------------------------
-- #58 admin_view_project
-- ---------------------------------------------------------------------------
insert into t_mark values ('m1', (select coalesce(max(id), 0) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
insert into t_res values ('view', public.admin_view_project('11111111-0000-4000-8000-0000000005b1'));
select throws_ok($$select public.admin_view_project('99999999-9999-4999-8999-999999999999')$$, 'P0002', 'not_found', '[거부] 없는 작업 not_found');
select throws_ok($$select public.admin_view_project(null)$$, 'P0002', 'not_found', '[거부] null not_found');
insert into t_res values ('view_deleted', public.admin_view_project('22222222-0000-4000-8000-0000000005b2'));
reset role;
select set_config('request.jwt.claims', '', true);

select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v) k where t_res.k = 'view'),
  array['artifacts', 'documents', 'project', 'runs'], '[허용] 응답 키 project·artifacts·documents·runs');
select is((select v -> 'project' ->> 'owner_id' from t_res where k = 'view'), 'b2b2b2b2-0000-4000-8000-0000000005b2', '[허용] project.owner_id = B');
select is((select v -> 'project' ->> 'department_name' from t_res where k = 'view'), 'pgtap-m4v-부서', '[허용] project.department_name');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'project') k where t_res.k = 'view'),
  array['created_at', 'deleted_at', 'department_id', 'department_name', 'grade', 'id', 'owner_email', 'owner_id', 'owner_name', 'status', 'task_name', 'updated_at'],
  '[허용] project 키 = #57 행');
select is((select array_agg(e ->> 'stage' order by ord) from t_res, jsonb_array_elements(v -> 'artifacts') with ordinality as x(e, ord) where t_res.k = 'view'),
  array['input', 'analysis'], '[허용] artifacts 단계 순서(현재 버전)');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'artifacts' -> 0) k where t_res.k = 'view'),
  array['approved_at', 'approved_by_name', 'created_at', 'payload', 'stage', 'version'], '[허용] artifacts 항목 키');
select is((select jsonb_array_length(v -> 'documents') from t_res where k = 'view'), 2, '[허용] 문서 2개(삭제 문서 포함, 메타데이터)');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'documents' -> 0) k where t_res.k = 'view'),
  array['chars', 'created_at', 'deleted_at', 'filename', 'id', 'type_tag'], '[허용] 문서 키 = 메타데이터만(C6)');
select ok((select v::text not like '%B 문서 본문 마스킹본%' and v::text not like '%masked_text%' and v::text not like '%findings%' from t_res where k = 'view'),
  '[확인] 응답에 문서 본문·masked_text·findings 없음');
select is((select jsonb_array_length(v -> 'runs') from t_res where k = 'view'), 2, '[허용] 실행 2건');
select ok((select bool_or(e ->> 'error_code' = 'invalid_key' and e ->> 'model' = 'gemini-2.5-flash-lite') from t_res, jsonb_array_elements(v -> 'runs') e where t_res.k = 'view'),
  '[허용] 실행 목록에 model·error_code');
select ok((select v -> 'project' ->> 'deleted_at' is not null from t_res where k = 'view_deleted'), '[허용] 삭제된 작업도 상세 열람');

select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm1') and action = 'admin.view_project'
      and target = '11111111-0000-4000-8000-0000000005b1' and actor_id = 'adadadad-0000-4000-8000-0000000005ad'),
  1, '[허용] admin.view_project 감사 정확히 1건(AC-09)');
select is(
  (select detail from public.audit_logs
    where id > (select v from t_mark where k = 'm1') and action = 'admin.view_project' and target = '11111111-0000-4000-8000-0000000005b1'),
  '{"owner_id":"b2b2b2b2-0000-4000-8000-0000000005b2"}'::jsonb, '[허용] detail = {owner_id} 만');
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm1')), 2,
  '[허용] 감사 2건(정상 열람 2회, not_found 는 기록 없음)');

-- ---------------------------------------------------------------------------
-- #59 admin_view_run
-- ---------------------------------------------------------------------------
insert into t_mark values ('m2', (select coalesce(max(id), 0) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
insert into t_res values ('run', public.admin_view_run('e0e00000-0000-4000-8000-0000000005e1'));
select throws_ok($$select public.admin_view_run('99999999-9999-4999-8999-999999999999')$$, 'P0002', 'not_found', '[거부] 없는 실행 not_found');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select v -> 'run' ->> 'project_id' from t_res where k = 'run'), '11111111-0000-4000-8000-0000000005b1', '[허용] run.project_id');
select is((select v -> 'run' ->> 'status' from t_res where k = 'run'), 'awaiting_approval', '[허용] run.status');
select is((select array_agg((e ->> 'seq')::int order by ord) from t_res, jsonb_array_elements(v -> 'logs') with ordinality as x(e, ord) where t_res.k = 'run'),
  array[1, 2], '[허용] logs seq 순');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'logs' -> 0) k where t_res.k = 'run'),
  array['created_at', 'latency_ms', 'payload', 'seq', 'summary', 'tokens_in', 'tokens_out', 'tool', 'type'], '[허용] logs 항목 키');
select is(
  (select detail from public.audit_logs
    where id > (select v from t_mark where k = 'm2') and action = 'admin.view_run'
      and target = 'e0e00000-0000-4000-8000-0000000005e1' and actor_id = 'adadadad-0000-4000-8000-0000000005ad'),
  '{"project_id":"11111111-0000-4000-8000-0000000005b1","owner_id":"b2b2b2b2-0000-4000-8000-0000000005b2"}'::jsonb,
  '[허용] admin.view_run 감사 detail = {project_id, owner_id}');
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm2')), 1, '[허용] 감사 1건');

-- ---------------------------------------------------------------------------
-- #57 admin_list_projects
-- ---------------------------------------------------------------------------
insert into t_mark values ('m3', (select coalesce(max(id), 0) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
insert into t_res values ('l_owner',   public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2'));
insert into t_res values ('l_deleted', public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2', p_include_deleted => true));
insert into t_res values ('l_page',    public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2', p_include_deleted => true, p_limit => 1));
insert into t_res values ('l_query',   public.admin_list_projects(p_department_id => 'f0f0f0f0-0000-4000-8000-0000000005d1', p_query => '  PGTAP B 비밀  '));
insert into t_res values ('l_email',   public.admin_list_projects(p_query => 'pgtap-m4v-a@'));
insert into t_res values ('l_grade',   public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2', p_grade => 'A'));
insert into t_res values ('l_status',  public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2', p_status => 'draft'));
insert into t_res values ('l_csv',     public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2', p_purpose => 'csv'));
select throws_ok($$select public.admin_list_projects(p_grade => 'Z')$$,                     '22023', 'invalid_filter', '[거부] 등급 허용 외');
select throws_ok($$select public.admin_list_projects(p_status => 'deleted')$$,              '22023', 'invalid_filter', '[거부] 상태 허용 외');
select throws_ok($$select public.admin_list_projects(p_department_id => 'not-a-uuid')$$,    '22023', 'invalid_filter', '[거부] 부서 id 형식');
select throws_ok($$select public.admin_list_projects(p_owner_id => '../x')$$,               '22023', 'invalid_filter', '[거부] 소유자 id 형식');
select throws_ok($$select public.admin_list_projects(p_query => '   ')$$,                   '22023', 'invalid_filter', '[거부] 검색어 공백(0자)');
select throws_ok($$select public.admin_list_projects(p_query => repeat('가', 101))$$,       '22023', 'invalid_filter', '[거부] 검색어 101자');
select throws_ok($$select public.admin_list_projects(p_query => E'a\nb')$$,                  '22023', 'invalid_filter', '[거부] 검색어 제어문자');
select throws_ok($$select public.admin_list_projects(p_limit => 0)$$,                       '22023', 'invalid_filter', '[거부] limit 0');
select throws_ok($$select public.admin_list_projects(p_limit => 201)$$,                     '22023', 'invalid_filter', '[거부] limit 201(list)');
select throws_ok($$select public.admin_list_projects(p_limit => 2001, p_purpose => 'csv')$$, '22023', 'invalid_filter', '[거부] limit 2001(csv)');
select throws_ok($$select public.admin_list_projects(p_limit => 2000, p_purpose => 'list')$$, '22023', 'invalid_filter', '[거부] limit 2000 은 csv 에서만');
select throws_ok($$select public.admin_list_projects(p_offset => -1)$$,                     '22023', 'invalid_filter', '[거부] offset 음수');
select throws_ok($$select public.admin_list_projects(p_purpose => 'pdf')$$,                 '22023', 'invalid_filter', '[거부] purpose 허용 외');
select lives_ok($$select public.admin_list_projects(p_query => repeat('가', 100))$$,       '[허용] 검색어 100자');
select lives_ok($$select public.admin_list_projects(p_owner_id => 'b2b2b2b2-0000-4000-8000-0000000005b2', p_limit => 2000, p_purpose => 'csv')$$, '[허용] csv limit 2000');
reset role;
select set_config('request.jwt.claims', '', true);

select is((select (v ->> 'total')::int from t_res where k = 'l_owner'), 1, '[허용] 소유자 필터: 삭제 제외 1건');
select is((select (v ->> 'total')::int from t_res where k = 'l_deleted'), 2, '[허용] 삭제 포함 2건');
select is((select (v ->> 'total')::int || '/' || jsonb_array_length(v -> 'rows') from t_res where k = 'l_page'), '2/1', '[허용] limit 1: total 2, rows 1');
select ok((select (v ->> 'total')::int >= 1 and bool_and(e ->> 'task_name' = 'pgtap B 비밀 업무명')
             from t_res, jsonb_array_elements(v -> 'rows') e where t_res.k = 'l_query' group by v),
  '[허용] 부서+검색어(대소문자·앞뒤 공백 무시) 일치');
select ok((select bool_and(e ->> 'owner_email' = 'pgtap-m4v-a@example.test') and count(*) = 1
             from t_res, jsonb_array_elements(v -> 'rows') e where t_res.k = 'l_email'),
  '[허용] 검색어가 소유자 이메일에도 걸림');
select is((select (v ->> 'total')::int from t_res where k = 'l_grade'), 0, '[허용] 등급 A 필터 0건');
select is((select (v ->> 'total')::int from t_res where k = 'l_status'), 1, '[허용] 상태 draft 필터 1건');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'rows' -> 0) k where t_res.k = 'l_owner'),
  array['created_at', 'deleted_at', 'department_id', 'department_name', 'grade', 'id', 'owner_email', 'owner_id', 'owner_name', 'status', 'task_name', 'updated_at'],
  '[허용] 목록 행 키 = 메타데이터만');
select ok((select v::text not like '%B 문제 본문%' from t_res where k = 'l_owner'), '[확인] 목록에 입력 본문 없음');

select is((select count(*)::int from public.audit_logs
            where id > (select v from t_mark where k = 'm3') and action = 'admin.list_projects'
              and actor_id = 'adadadad-0000-4000-8000-0000000005ad'),
  10, '[허용] 목록 성공 10회(t_res 8 + lives_ok 2) -> 감사 10건(거부 13회는 기록 없음)');
select is(
  (select array_agg(k order by k) from public.audit_logs a, jsonb_object_keys(a.detail) k
    where a.id = (select min(id) from public.audit_logs where action = 'admin.list_projects' and detail ->> 'purpose' = 'csv'
                    and id > (select v from t_mark where k = 'm3'))),
  array['count', 'filters', 'purpose', 'total'], '[허용] 감사 detail 키 {filters, count, total, purpose}');
select ok(
  (select detail -> 'filters' ->> 'owner_id' = 'b2b2b2b2-0000-4000-8000-0000000005b2' and (detail ->> 'count')::int = 1
     from public.audit_logs where action = 'admin.list_projects' and detail ->> 'purpose' = 'csv' and id > (select v from t_mark where k = 'm3')
     order by id limit 1),
  '[허용] purpose csv 감사에 필터·건수');

-- ---------------------------------------------------------------------------
-- #60 admin_ops_summary (감사 없음, 업무 내용 없음)
-- ---------------------------------------------------------------------------
insert into t_mark values ('m4', (select coalesce(max(id), 0) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
insert into t_res values ('ops', public.admin_ops_summary(30));
select throws_ok($$select public.admin_ops_summary(0)$$,    '22023', 'invalid_filter', '[거부] days 0');
select throws_ok($$select public.admin_ops_summary(31)$$,   '22023', 'invalid_filter', '[거부] days 31');
select throws_ok($$select public.admin_ops_summary(null)$$, '22023', 'invalid_filter', '[거부] days null');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v) k where t_res.k = 'ops'),
  array['days', 'error_top', 'runs', 'stage_avg_ms', 'today', 'tokens'], '[허용] 응답 키');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'runs' -> 'by_status') k where t_res.k = 'ops'),
  array['awaiting_approval', 'cancelled', 'completed', 'failed', 'running'], '[허용] by_status 5개');
select is((select array_agg(k order by k) from t_res, jsonb_object_keys(v -> 'today') k where t_res.k = 'ops'),
  array['active_model', 'daily_limit', 'used'], '[허용] today 키');
select ok((select (v -> 'runs' ->> 'total')::int >= 2 from t_res where k = 'ops'), '[허용] 시험 실행이 집계에 포함');
select ok((select v::text not like '%pgtap B 비밀 업무명%' and v::text not like '%B 문제 본문%' and v::text not like '%B 분석%' from t_res where k = 'ops'),
  '[확인] 운영 집계에 작업명·업무 내용 없음');
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm4')), 0, '[허용] 운영 집계는 감사 없음');

-- ---------------------------------------------------------------------------
-- 감사 insert 가 실패하면 RPC 도 실패(결과 미반환, Q5)
-- ---------------------------------------------------------------------------
create function public.pgtap_m4_block_admin_audit()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'pgtap_blocked' using errcode = 'P0001';
end;
$$;
create trigger pgtap_m4_block_admin_audit
  before insert on public.audit_logs
  for each row when (new.action like 'admin.%')
  execute function public.pgtap_m4_block_admin_audit();
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
select throws_ok($$select public.admin_view_project('11111111-0000-4000-8000-0000000005b1')$$, 'P0001', 'pgtap_blocked', '[확인] 감사 실패 -> admin_view_project 실패');
select throws_ok($$select public.admin_view_run('e0e00000-0000-4000-8000-0000000005e1')$$,     'P0001', 'pgtap_blocked', '[확인] 감사 실패 -> admin_view_run 실패');
select throws_ok($$select public.admin_list_projects()$$,                                     'P0001', 'pgtap_blocked', '[확인] 감사 실패 -> admin_list_projects 실패');
reset role;
select set_config('request.jwt.claims', '', true);
drop trigger pgtap_m4_block_admin_audit on public.audit_logs;
drop function public.pgtap_m4_block_admin_audit();

select * from finish();
rollback;
