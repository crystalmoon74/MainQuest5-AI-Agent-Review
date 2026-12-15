-- =============================================================================
-- pgTAP: 20261214001100_runs.sql (+ 1000 가드, 1200 한도가 적용된 상태 기준)
--   권한 단정(has_table/column/function_privilege), RLS(타인 0건·admin 읽기), 서비스 전용 RPC #44~#47 허용·거부,
--   cancel_run #43, 상태 전이 트리거, run_logs 가드(running·approval 위조·seq 자동·크기), abandoned 정리, LLM-06 스냅샷
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback(Vault 비밀 포함).
-- 기존 활성 설정은 이 트랜잭션 안에서만 해제했다가 rollback 으로 되돌린다. 가짜 키는 'MQ5FAKEKEY-' 접두어.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-000000000bd1', 'pgtap-runs-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000ba1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-runs-a@example.test', '{"name":"R A","department_id":"f0f0f0f0-0000-4000-8000-000000000bd1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-000000000bb2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-runs-b@example.test', '{"name":"R B","department_id":"f0f0f0f0-0000-4000-8000-000000000bd1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-000000000bad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-runs-admin@example.test', '{"name":"R 관리자","department_id":"f0f0f0f0-0000-4000-8000-000000000bd1","consent":true}', '{}', now(), now()),
  ('c3c3c3c3-0000-4000-8000-000000000bc3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-runs-pending@example.test', '{"name":"R 대기","department_id":"f0f0f0f0-0000-4000-8000-000000000bd1","consent":true}', '{}', now(), now());
update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-000000000ba1', 'b2b2b2b2-0000-4000-8000-000000000bb2');
update public.profiles set role = 'admin', status = 'active' where user_id = 'adadadad-0000-4000-8000-000000000bad';

-- PA: A(입력 있음) / PB: B(입력 있음) / PC: A(stale 시험) / PD: A(입력 없음)
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-000000000b11', 'a1a1a1a1-0000-4000-8000-000000000ba1', 'Runs A'),
  ('22222222-0000-4000-8000-000000000b22', 'b2b2b2b2-0000-4000-8000-000000000bb2', 'Runs B'),
  ('33333333-0000-4000-8000-000000000b33', 'a1a1a1a1-0000-4000-8000-000000000ba1', 'Runs A stale'),
  ('44444444-0000-4000-8000-000000000b44', 'a1a1a1a1-0000-4000-8000-000000000ba1', 'Runs A 입력 없음');
insert into public.artifacts (project_id, stage, version, payload) values
  ('11111111-0000-4000-8000-000000000b11', 'input', 1, '{"problem":"A 문제","goal":null,"doc_ids":[]}'),
  ('22222222-0000-4000-8000-000000000b22', 'input', 1, '{"problem":"B 문제","goal":null,"doc_ids":[]}'),
  ('33333333-0000-4000-8000-000000000b33', 'input', 1, '{"problem":"C 문제","goal":null,"doc_ids":[]}');

-- 시험용 활성 설정(가짜 키)
update public.llm_settings set is_active = false where is_active;
insert into public.llm_settings (id, name, provider, model, stage_models, tier, key_secret_id, key_hint, is_active)
values ('5e5e5e5e-0000-4000-8000-000000000b5e', 'pgtap-runs 설정', 'gemini', 'gemini-2.5-flash',
        '{"analyze":"gemini-2.5-flash-lite"}', 'free',
        vault.create_secret('MQ5FAKEKEY-pgtapRUNS0001aaaaaaaaaaaa', 'pgtap_runs_secret', 'pgtap'), 'aaaa', true);

create temp table t_runs (k text primary key, v uuid);
grant all on t_runs to authenticated, anon, service_role;

-- ---------------------------------------------------------------------------
-- 권한 단정 (evolve 2차 규칙)
-- ---------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.runs'::regclass), 'runs RLS 켜짐');
select ok((select relrowsecurity from pg_class where oid = 'public.run_logs'::regclass), 'run_logs RLS 켜짐');
select is(has_table_privilege('anon', 'public.runs', 'select'), false, 'anon runs select 없음');
select is(has_table_privilege('authenticated', 'public.runs', 'select'), true, 'authenticated runs select');
select is(has_table_privilege('authenticated', 'public.runs', 'insert'), false, 'authenticated runs insert 없음');
select is(has_table_privilege('authenticated', 'public.runs', 'update'), false, 'authenticated runs update 없음');
select is(has_table_privilege('authenticated', 'public.runs', 'delete'), false, 'authenticated runs delete 없음');
select is(has_table_privilege('service_role', 'public.runs', 'select'), true, 'service_role runs select');
select is(has_table_privilege('service_role', 'public.runs', 'insert'), false, 'service_role runs insert 없음(agent_start_run 만)');
select is(has_table_privilege('service_role', 'public.runs', 'delete'), false, 'service_role runs delete 없음');
select is(has_column_privilege('service_role', 'public.runs', 'status', 'update'), true, 'service_role runs.status update');
select is(has_column_privilege('service_role', 'public.runs', 'state', 'update'), true, 'service_role runs.state update');
select is(has_column_privilege('service_role', 'public.runs', 'heartbeat_at', 'update'), true, 'service_role runs.heartbeat_at update');
select is(has_column_privilege('service_role', 'public.runs', 'cancel_requested', 'update'), false, 'service_role runs.cancel_requested update 없음');
select is(has_column_privilege('service_role', 'public.runs', 'model', 'update'), false, 'service_role runs.model update 없음');
select is(has_column_privilege('service_role', 'public.runs', 'owner_id', 'update'), false, 'service_role runs.owner_id update 없음');
select is(has_table_privilege('anon', 'public.run_logs', 'select'), false, 'anon run_logs select 없음');
select is(has_table_privilege('authenticated', 'public.run_logs', 'select'), true, 'authenticated run_logs select');
select is(has_table_privilege('authenticated', 'public.run_logs', 'insert'), false, 'authenticated run_logs insert 없음');
select is(has_table_privilege('service_role', 'public.run_logs', 'select'), true, 'service_role run_logs select');
select is(has_column_privilege('service_role', 'public.run_logs', 'payload', 'insert'), true, 'service_role run_logs.payload insert');
select is(has_column_privilege('service_role', 'public.run_logs', 'created_at', 'insert'), false, 'service_role run_logs.created_at insert 없음');
select is(has_table_privilege('service_role', 'public.run_logs', 'update'), false, 'service_role run_logs update 없음');
select is(has_table_privilege('service_role', 'public.run_logs', 'delete'), false, 'service_role run_logs delete 없음');

select is(has_function_privilege('authenticated', 'public.agent_start_run(uuid,uuid,text,text)', 'execute'), false, 'agent_start_run: authenticated 없음');
select is(has_function_privilege('anon', 'public.agent_start_run(uuid,uuid,text,text)', 'execute'), false, 'agent_start_run: anon 없음');
select is(has_function_privilege('service_role', 'public.agent_start_run(uuid,uuid,text,text)', 'execute'), true, 'agent_start_run: service_role');
select is(has_function_privilege('authenticated', 'public.agent_save_artifact(uuid,text,jsonb)', 'execute'), false, 'agent_save_artifact: authenticated 없음');
select is(has_function_privilege('service_role', 'public.agent_save_artifact(uuid,text,jsonb)', 'execute'), true, 'agent_save_artifact: service_role');
select is(has_function_privilege('authenticated', 'public.agent_finish_run(uuid,text,text,text,text)', 'execute'), false, 'agent_finish_run: authenticated 없음');
select is(has_function_privilege('service_role', 'public.agent_finish_run(uuid,text,text,text,text)', 'execute'), true, 'agent_finish_run: service_role');
select is(has_function_privilege('authenticated', 'public.llm_claim_for_run(uuid)', 'execute'), false, 'llm_claim_for_run: authenticated 없음');
select is(has_function_privilege('service_role', 'public.llm_claim_for_run(uuid)', 'execute'), true, 'llm_claim_for_run: service_role');
select is(has_function_privilege('authenticated', 'public.cancel_run(uuid)', 'execute'), true, 'cancel_run: authenticated');
select is(has_function_privilege('anon', 'public.cancel_run(uuid)', 'execute'), false, 'cancel_run: anon 없음');
select ok((select bool_and(array_to_string(proconfig, ',') like '%search_path=""%') from pg_proc
            where oid in ('public.agent_start_run(uuid,uuid,text,text)'::regprocedure,
                          'public.agent_save_artifact(uuid,text,jsonb)'::regprocedure,
                          'public.agent_finish_run(uuid,text,text,text,text)'::regprocedure,
                          'public.llm_claim_for_run(uuid)'::regprocedure,
                          'public.cancel_run(uuid)'::regprocedure,
                          'public.run_logs_before_insert()'::regprocedure)),
  'definer 함수 search_path 고정');

-- ---------------------------------------------------------------------------
-- #44 agent_start_run (service_role)
-- ---------------------------------------------------------------------------
set local role service_role;
insert into t_runs values ('r1', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1',
  '11111111-0000-4000-8000-000000000b11', 'analyze', 'plan.v1+analyze.v1')).id);
select is((select status || '/' || provider || '/' || model || '/' || setting_id::text from public.runs where id = (select v from t_runs where k = 'r1')),
  'running/gemini/gemini-2.5-flash-lite/5e5e5e5e-0000-4000-8000-000000000b5e',
  '[RUN-01] 시작: running, 단계별 모델 스냅샷(LLM-06·10)');
select is((select state #>> '{llm,model}' from public.runs where id = (select v from t_runs where k = 'r1')),
  'gemini-2.5-flash-lite', 'state.llm 에 모델 고정');
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1', '11111111-0000-4000-8000-000000000b11', 'analyze', null)$$,
  '55000', 'run_in_progress', '[RUN-04] 같은 작업 두 번째 시작 -> run_in_progress');
select throws_ok($$select public.agent_start_run('b2b2b2b2-0000-4000-8000-000000000bb2', '11111111-0000-4000-8000-000000000b11', 'analyze', null)$$,
  'P0002', 'not_found', '[RUN-02] B 명의로 A 작업 시작 -> not_found');
select throws_ok($$select public.agent_start_run('c3c3c3c3-0000-4000-8000-000000000bc3', '11111111-0000-4000-8000-000000000b11', 'analyze', null)$$,
  '42501', 'forbidden', '[거부] pending 사용자 -> forbidden');
select throws_ok($$select public.agent_start_run('b2b2b2b2-0000-4000-8000-000000000bb2', '22222222-0000-4000-8000-000000000b22', 'assess', null)$$,
  '55000', 'stage_locked', '[RUN-05] 승인 ① 전 assess -> stage_locked');
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1', '44444444-0000-4000-8000-000000000b44', 'analyze', null)$$,
  '55000', 'stage_locked', '[거부] 입력 없는 작업 analyze -> stage_locked(need_input)');
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1', '44444444-0000-4000-8000-000000000b44', 'bogus', null)$$,
  '22023', 'invalid_stage', '[거부] 허용 외 stage');
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1', '44444444-0000-4000-8000-000000000b44', 'analyze', 'bad version!')$$,
  '22023', 'invalid_prompt_version', '[거부] prompt_version 형식');

-- service_role 직접 쓰기 범위
select throws_ok($$insert into public.runs (project_id, owner_id, stage, provider, model) values ('22222222-0000-4000-8000-000000000b22', 'b2b2b2b2-0000-4000-8000-000000000bb2', 'analyze', 'gemini', 'x')$$,
  '42501', null, '[거부] service_role runs 직접 insert');
select throws_ok(format($$update public.runs set cancel_requested = true where id = %L$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[거부] service_role cancel_requested update');
select lives_ok(format($$update public.runs set heartbeat_at = now(), iteration = 1, state = state || '{"iteration":1}' where id = %L$$, (select v from t_runs where k = 'r1')),
  '[허용] service_role 진행 상태 update');
select throws_ok(format($$update public.runs set iteration = 0 where id = %L$$, (select v from t_runs where k = 'r1')),
  '22023', 'invalid_run_update', '[거부] iteration 감소');

-- run_logs
select lives_ok(format($$insert into public.run_logs (run_id, type, tool, summary, payload) values (%L, 'plan', null, '계획', '{"actions":1}')$$, (select v from t_runs where k = 'r1')),
  '[허용] service_role run_logs insert (seq 자동)');
select lives_ok(format($$insert into public.run_logs (run_id, type, tool, summary) values (%L, 'tool_call', 'mask_pii', '마스킹')$$, (select v from t_runs where k = 'r1')),
  '[허용] 두 번째 로그');
select results_eq(format($$select seq from public.run_logs where run_id = %L order by seq$$, (select v from t_runs where k = 'r1')),
  $$values (1), (2)$$, 'seq 자동 1, 2');
select throws_ok(format($$insert into public.run_logs (run_id, seq, type) values (%L, 2, 'observe')$$, (select v from t_runs where k = 'r1')),
  '23505', null, '[거부] 같은 seq 중복');
select throws_ok(format($$insert into public.run_logs (run_id, type) values (%L, 'bogus')$$, (select v from t_runs where k = 'r1')),
  '23514', null, '[거부] type 허용 외');
select throws_ok(format($$insert into public.run_logs (run_id, type, summary) values (%L, 'observe', repeat('가', 301))$$, (select v from t_runs where k = 'r1')),
  '23514', null, '[거부] summary 301자');
select throws_ok(format($$insert into public.run_logs (run_id, type, payload) values (%L, 'observe', jsonb_build_object('t', repeat('x', 17000)))$$, (select v from t_runs where k = 'r1')),
  '23514', null, '[거부] payload 16KB 초과');
select throws_ok(format($$insert into public.run_logs (run_id, type, summary) values (%L, 'approval', '위조')$$, (select v from t_runs where k = 'r1')),
  '55000', 'approval_locked', '[거부] service_role approval 로그 위조');
select throws_ok(format($$update public.run_logs set summary = 'x' where run_id = %L$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[거부] service_role run_logs update');

-- #47 llm_claim_for_run
select is((public.llm_claim_for_run((select v from t_runs where k = 'r1')) ->> 'api_key'),
  'MQ5FAKEKEY-pgtapRUNS0001aaaaaaaaaaaa', '[서비스] llm_claim_for_run 이 run 설정의 키 반환');
select is((public.llm_claim_for_run((select v from t_runs where k = 'r1')) ->> 'model'),
  'gemini-2.5-flash-lite', 'llm_claim_for_run model = run 스냅샷');

-- #45 agent_save_artifact
select is((public.agent_save_artifact((select v from t_runs where k = 'r1'), 'analysis', '{"as_is":["x"]}') ->> 'version'),
  '1', '[허용] 분석 저장 -> version 1 (새 행)');
select is((public.agent_save_artifact((select v from t_runs where k = 'r1'), 'analyze', '{"as_is":["y"]}') ->> 'version'),
  '2', '[허용] run 단계 이름으로도 저장 -> version 2');
select throws_ok(format($$select public.agent_save_artifact(%L, 'assessment', '{}')$$, (select v from t_runs where k = 'r1')),
  '55000', 'stage_mismatch', '[거부] 다른 단계 저장');
select throws_ok(format($$select public.agent_save_artifact(%L, 'analysis', '[]')$$, (select v from t_runs where k = 'r1')),
  '22023', 'invalid_payload', '[거부] payload 객체 아님');
select is((select count(*)::int from public.artifacts where project_id = '11111111-0000-4000-8000-000000000b11' and stage = 'analysis' and approved_at is null and created_by is null),
  2, '저장된 분석 2건 모두 미승인·created_by null');
reset role;

-- ---------------------------------------------------------------------------
-- RLS (authenticated)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ba1","role":"authenticated"}', true);
select is((select count(*)::int from public.runs where project_id = '11111111-0000-4000-8000-000000000b11'), 1, '[허용] A 본인 run 조회');
select is((select count(*)::int from public.run_logs where run_id = (select v from t_runs where k = 'r1')), 2, '[허용] A 본인 run_logs 조회');
select throws_ok(format($$insert into public.run_logs (run_id, type) values (%L, 'plan')$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[RUN-03] A run_logs insert -> 42501');
select throws_ok(format($$update public.runs set status = 'failed' where id = %L$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[RUN-03] A runs update -> 42501');
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1', '11111111-0000-4000-8000-000000000b11', 'analyze', null)$$,
  '42501', null, '[RUN-03] A agent_start_run -> 42501');
select throws_ok(format($$select public.llm_claim_for_run(%L)$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[RUN-03] A llm_claim_for_run -> 42501');
select throws_ok(format($$select public.agent_save_artifact(%L, 'analysis', '{}')$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[RUN-03] A agent_save_artifact -> 42501');
select throws_ok(format($$select public.agent_finish_run(%L, 'failed', null, null, null)$$, (select v from t_runs where k = 'r1')),
  '42501', null, '[RUN-03] A agent_finish_run -> 42501');

select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-000000000bb2","role":"authenticated"}', true);
select is((select count(*)::int from public.runs where id = (select v from t_runs where k = 'r1')), 0, '[RUN-02] B 가 A run 조회 -> 0건');
select is((select count(*)::int from public.run_logs where run_id = (select v from t_runs where k = 'r1')), 0, '[RUN-02] B 가 A run_logs 조회 -> 0건');
select throws_ok(format($$select public.cancel_run(%L)$$, (select v from t_runs where k = 'r1')),
  'P0002', 'not_found', '[RUN-02] B 가 A run 취소 -> not_found');

select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-000000000bad","role":"authenticated"}', true);
select is((select count(*)::int from public.runs where id = (select v from t_runs where k = 'r1')), 0, '[거부] admin 도 타인 run 직접 조회 0건 (M4 C1·P12·SEC-F-13: admin_view_run 으로만)');

select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-000000000bc3","role":"authenticated"}', true);
select throws_ok(format($$select public.cancel_run(%L)$$, (select v from t_runs where k = 'r1')),
  '42501', 'forbidden', '[거부] pending 사용자 cancel_run');

-- #43 cancel_run (A)
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ba1","role":"authenticated"}', true);
select is((public.cancel_run((select v from t_runs where k = 'r1'))).cancel_requested, true, '[RUN-06] A 취소 요청 -> cancel_requested');
select is((public.cancel_run((select v from t_runs where k = 'r1'))).status, 'running', '취소 요청 재호출 -> 그대로(멱등), 아직 running');
reset role;

-- 취소 요청 뒤 저장 거부, 루프가 cancelled 로 종료
set local role service_role;
select throws_ok(format($$select public.agent_save_artifact(%L, 'analysis', '{}')$$, (select v from t_runs where k = 'r1')),
  '55000', 'run_not_running', '[거부] 취소 요청된 run 에 저장');
select is((public.agent_finish_run((select v from t_runs where k = 'r1'), 'cancelled', 'cancelled', E'사용자\n취소', null)).status,
  'cancelled', '[#46] cancelled 로 종료');
select ok((select ended_at is not null and error_message = '사용자 취소' and state ->> 'status' = 'cancelled'
             from public.runs where id = (select v from t_runs where k = 'r1')),
  'ended_at 설정·제어문자 제거·state.status 반영');
select throws_ok(format($$select public.agent_finish_run(%L, 'failed', null, null, null)$$, (select v from t_runs where k = 'r1')),
  '55000', 'run_not_running', '[#46] 종료 상태 재설정 -> run_not_running');
select throws_ok(format($$update public.runs set heartbeat_at = now() where id = %L$$, (select v from t_runs where k = 'r1')),
  '55000', 'run_not_running', '[거부] 종료된 run update');
select throws_ok(format($$insert into public.run_logs (run_id, type) values (%L, 'plan')$$, (select v from t_runs where k = 'r1')),
  '55000', 'run_not_running', '[RUN-06] 종료 뒤 로그 증가 없음');
select throws_ok(format($$select public.llm_claim_for_run(%L)$$, (select v from t_runs where k = 'r1')),
  '55000', 'run_not_running', '[거부] 종료된 run 의 키 요청');

-- 다음 실행: 오류 코드 정리·감사
insert into t_runs values ('r2', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1',
  '11111111-0000-4000-8000-000000000b11', 'analyze', null)).id);
select is((public.agent_finish_run((select v from t_runs where k = 'r2'), 'failed', 'Bad Code!', null, 'run.permission_denied')).error_code,
  'internal', '[#46] 형식 밖 error_code -> internal');
reset role;
select is((select count(*)::int from public.audit_logs where action = 'run.permission_denied' and target = (select v::text from t_runs where k = 'r2')),
  1, '[#46] p_audit_action -> audit_logs 1건');
set local role service_role;
select throws_ok($$select public.agent_finish_run(gen_random_uuid(), 'failed', null, null, 'drop table')$$,
  '22023', 'invalid_value', '[거부] audit_action 형식');
select throws_ok($$select public.agent_finish_run(gen_random_uuid(), 'running', null, null, null)$$,
  '22023', 'invalid_status', '[거부] 종료 상태가 아닌 값');

-- abandoned 정리: heartbeat 180초 초과 running -> 다음 시작 때 failed(abandoned)
insert into t_runs values ('r3', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1',
  '11111111-0000-4000-8000-000000000b11', 'analyze', null)).id);
reset role;
update public.runs set heartbeat_at = now() - interval '200 seconds' where id = (select v from t_runs where k = 'r3');
set local role service_role;
insert into t_runs values ('r4', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1',
  '11111111-0000-4000-8000-000000000b11', 'analyze', null)).id);
select is((select status || '/' || error_code from public.runs where id = (select v from t_runs where k = 'r3')),
  'failed/abandoned', '[C4] heartbeat 180초 초과 run -> failed(abandoned) 정리 후 새 run');
select is((select count(*)::int from public.run_logs where run_id = (select v from t_runs where k = 'r3') and type = 'error'),
  1, 'abandoned 정리 시 error 로그 1건');

-- stale_input: 실행 시작 뒤 입력이 바뀌면 저장 거부
insert into t_runs values ('r5', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1',
  '33333333-0000-4000-8000-000000000b33', 'analyze', null)).id);
reset role;
select pg_sleep(0.01);
update public.artifacts set payload = '{"problem":"C 문제 수정","goal":null,"doc_ids":[]}'
 where project_id = '33333333-0000-4000-8000-000000000b33' and stage = 'input';
set local role service_role;
select throws_ok(format($$select public.agent_save_artifact(%L, 'analysis', '{}')$$, (select v from t_runs where k = 'r5')),
  '55000', 'stale_input', '[거부] 실행 시작 뒤 입력 변경 -> stale_input');
reset role;

-- 승인 ①(approve_artifact) 은 에이전트가 저장한 최신 분석에도 동작 (M2 + 가드 통합)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ba1","role":"authenticated"}', true);
select ok((public.approve_artifact((select id from public.artifacts where project_id = '11111111-0000-4000-8000-000000000b11'
                                     and stage = 'analysis' order by version desc limit 1))).approved_at is not null,
  '[통합] 에이전트 저장 분석을 승인 ① -> 성공');
-- r4 가 running 인 동안 assess 시작은 run_in_progress (프로젝트당 1개)
reset role;
set local role service_role;
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ba1', '11111111-0000-4000-8000-000000000b11', 'assess', null)$$,
  '55000', 'run_in_progress', '[RUN-04] 다른 단계라도 같은 작업에 running 이 있으면 run_in_progress');
-- no_active_setting
reset role;
update public.llm_settings set is_active = false where id = '5e5e5e5e-0000-4000-8000-000000000b5e';
set local role service_role;
select throws_ok($$select public.agent_start_run('b2b2b2b2-0000-4000-8000-000000000bb2', '22222222-0000-4000-8000-000000000b22', 'analyze', null)$$,
  '55000', 'no_active_setting', '[거부] 활성 설정 없음 -> no_active_setting');
-- LLM-06: 진행 중 run 은 설정이 비활성이어도 자기 설정의 키를 받는다
select is((public.llm_claim_for_run((select v from t_runs where k = 'r4')) ->> 'provider'),
  'gemini', '[LLM-06] 활성 해제 뒤에도 진행 중 run 은 고정 설정 사용');
reset role;

select * from finish();
rollback;
