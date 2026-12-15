-- =============================================================================
-- pgTAP: 20261214001200_llm_usage.sql
--   llm_usage 권한(service_role 포함 없음), llm_consume 한도(사용자 일일·분당·전체 일일·관리자 시험 30회, 직전 허용·초과 거부),
--   agent_start_run 시작 전 user_daily_limit(54000 + DETAIL reset_at), get_my_llm_usage(본인 값·anon 거부),
--   F-17(last_claim_at 간격이 키 교체 뒤에도 유지, test_daily_limit), F-20(행 삭제 시 Vault 비밀 삭제)
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback.
-- 주의: 분 단위 카운터는 clock_timestamp 기준이라 실행이 분 경계를 넘으면 rate_limited 단정이 어긋날 수 있다(다시 실행).
--       "동시 증가 경합"은 한 세션인 pgTAP 으로 재현할 수 없다 -> advisory lock 코드 확인 + REST 동시 요청(T9)으로 확인.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-000000000cd1', 'pgtap-usage-부서', true);
insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000ca1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-usage-a@example.test', '{"name":"U A","department_id":"f0f0f0f0-0000-4000-8000-000000000cd1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-000000000cb2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-usage-b@example.test', '{"name":"U B","department_id":"f0f0f0f0-0000-4000-8000-000000000cd1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-000000000cad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-usage-admin@example.test', '{"name":"U 관리자","department_id":"f0f0f0f0-0000-4000-8000-000000000cd1","consent":true}', '{}', now(), now());
update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-000000000ca1', 'b2b2b2b2-0000-4000-8000-000000000cb2');
update public.profiles set role = 'admin', status = 'active' where user_id = 'adadadad-0000-4000-8000-000000000cad';

insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-000000000c11', 'a1a1a1a1-0000-4000-8000-000000000ca1', 'Usage A'),
  ('22222222-0000-4000-8000-000000000c22', 'b2b2b2b2-0000-4000-8000-000000000cb2', 'Usage B');
insert into public.artifacts (project_id, stage, version, payload) values
  ('11111111-0000-4000-8000-000000000c11', 'input', 1, '{"problem":"A","goal":null,"doc_ids":[]}'),
  ('22222222-0000-4000-8000-000000000c22', 'input', 1, '{"problem":"B","goal":null,"doc_ids":[]}');

-- S1: 활성, 사용자 일일 2 / 전체 일일 5 / 분당 3.  S2: 비활성(연결 테스트용)
update public.llm_settings set is_active = false where is_active;
insert into public.llm_settings (id, name, provider, model, tier, key_secret_id, key_hint, rpm, daily_limit, per_user_daily_limit, is_active)
values
  ('5e5e5e5e-0000-4000-8000-000000000c51', 'pgtap-usage S1', 'gemini', 'gemini-2.5-flash', 'free',
   vault.create_secret('MQ5FAKEKEY-pgtapUSAGE01aaaaaaaaaaaa', 'pgtap_usage_s1', 'pgtap'), 'aaaa', 3, 5, 2, true),
  ('5e5e5e5e-0000-4000-8000-000000000c52', 'pgtap-usage S2', 'gemini', 'gemini-2.5-flash', 'free',
   vault.create_secret('MQ5FAKEKEY-pgtapUSAGE02bbbbbbbbbbbb', 'pgtap_usage_s2', 'pgtap'), 'bbbb', 10, 100, 2, false);

create temp table t_u (k text primary key, v jsonb);
grant all on t_u to authenticated, anon, service_role;

-- ---------------------------------------------------------------------------
-- 권한 단정
-- ---------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.llm_usage'::regclass), 'llm_usage RLS 켜짐');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'llm_usage'), 0, 'llm_usage 정책 없음(의도)');
select is(has_table_privilege('anon', 'public.llm_usage', 'select'), false, 'anon llm_usage select 없음');
select is(has_table_privilege('authenticated', 'public.llm_usage', 'select'), false, 'authenticated llm_usage select 없음');
select is(has_table_privilege('authenticated', 'public.llm_usage', 'insert'), false, 'authenticated llm_usage insert 없음');
select is(has_table_privilege('service_role', 'public.llm_usage', 'select'), false, 'service_role llm_usage select 없음(접근 없음)');
select is(has_table_privilege('service_role', 'public.llm_usage', 'insert'), false, 'service_role llm_usage insert 없음');
select is(has_table_privilege('service_role', 'public.llm_usage', 'update'), false, 'service_role llm_usage update 없음');
select is(has_table_privilege('service_role', 'public.llm_usage', 'delete'), false, 'service_role llm_usage delete 없음');
select is(has_function_privilege('service_role', 'public.llm_consume(uuid,uuid,uuid,text)', 'execute'), true, 'llm_consume: service_role');
select is(has_function_privilege('authenticated', 'public.llm_consume(uuid,uuid,uuid,text)', 'execute'), false, 'llm_consume: authenticated 없음');
select is(has_function_privilege('anon', 'public.llm_consume(uuid,uuid,uuid,text)', 'execute'), false, 'llm_consume: anon 없음');
select is(has_function_privilege('authenticated', 'public.get_my_llm_usage()', 'execute'), true, 'get_my_llm_usage: authenticated');
select is(has_function_privilege('anon', 'public.get_my_llm_usage()', 'execute'), false, 'get_my_llm_usage: anon 없음');
select is(has_function_privilege('service_role', 'public.llm_claim_test(uuid,uuid)', 'execute'), true, 'llm_claim_test(uuid,uuid): service_role');
select is(has_function_privilege('authenticated', 'public.llm_claim_test(uuid,uuid)', 'execute'), false, 'llm_claim_test(uuid,uuid): authenticated 없음');
select ok(to_regprocedure('public.llm_claim_test(uuid)') is null, '옛 llm_claim_test(uuid) 제거(오버로드 없음)');
select is(has_function_privilege('service_role', 'private.llm_check_start_quota(uuid,public.llm_settings)', 'execute'), false,
  'llm_check_start_quota: service_role 직접 실행 없음');
select ok(exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'llm_settings' and column_name = 'last_claim_at'),
  'llm_settings.last_claim_at 존재');

-- ---------------------------------------------------------------------------
-- llm_consume (generate)
-- ---------------------------------------------------------------------------
set local role service_role;
insert into t_u values ('ra', to_jsonb((public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ca1',
  '11111111-0000-4000-8000-000000000c11', 'analyze', null)).id));
insert into t_u values ('rb', to_jsonb((public.agent_start_run('b2b2b2b2-0000-4000-8000-000000000cb2',
  '22222222-0000-4000-8000-000000000c22', 'analyze', null)).id));

select is((public.llm_consume('a1a1a1a1-0000-4000-8000-000000000ca1', (select (v #>> '{}')::uuid from t_u where k = 'ra'),
           '5e5e5e5e-0000-4000-8000-000000000c51', 'generate') ->> 'used'), '1', '[허용] A 1회째');
select is((public.llm_consume('a1a1a1a1-0000-4000-8000-000000000ca1', (select (v #>> '{}')::uuid from t_u where k = 'ra'),
           '5e5e5e5e-0000-4000-8000-000000000c51', 'generate') ->> 'ok'), 'true', '[허용] A 2회째(한도 직전)');
insert into t_u values ('a3', public.llm_consume('a1a1a1a1-0000-4000-8000-000000000ca1', (select (v #>> '{}')::uuid from t_u where k = 'ra'),
           '5e5e5e5e-0000-4000-8000-000000000c51', 'generate'));
select is((select v ->> 'reason' from t_u where k = 'a3'), 'user_daily_limit', '[AC-15] A 3회째 -> user_daily_limit');
select ok((select (v ->> 'ok') = 'false' and v ->> 'reset_at' like '%T00:00:00+09:00' and (v ->> 'limit') = '2' and (v ->> 'used') = '2'
             from t_u where k = 'a3'), 'user_daily_limit 응답에 reset_at(서울 자정)·limit·used');

-- 분당 3: A 2회 + B 1회 = 3 -> B 2회째 rate_limited
select is((public.llm_consume('b2b2b2b2-0000-4000-8000-000000000cb2', (select (v #>> '{}')::uuid from t_u where k = 'rb'),
           '5e5e5e5e-0000-4000-8000-000000000c51', 'generate') ->> 'ok'), 'true', '[허용] B 1회째(분당 3번째)');
insert into t_u values ('b2', public.llm_consume('b2b2b2b2-0000-4000-8000-000000000cb2', (select (v #>> '{}')::uuid from t_u where k = 'rb'),
           '5e5e5e5e-0000-4000-8000-000000000c51', 'generate'));
select is((select v ->> 'reason' from t_u where k = 'b2'), 'rate_limited', '[LLM-07] 분당 한도 초과 -> rate_limited');
select ok((select (v ->> 'retry_after')::int between 1 and 60 from t_u where k = 'b2'), 'retry_after 1~60초');

-- 인자 검증
select throws_ok($$select public.llm_consume('b2b2b2b2-0000-4000-8000-000000000cb2', null, '5e5e5e5e-0000-4000-8000-000000000c51', 'generate')$$,
  '22023', 'invalid_value', '[거부] generate 에 run 없음');
select throws_ok(format($$select public.llm_consume('a1a1a1a1-0000-4000-8000-000000000ca1', %L, '5e5e5e5e-0000-4000-8000-000000000c51', 'generate')$$,
  (select v #>> '{}' from t_u where k = 'rb')), '22023', 'invalid_value', '[거부] 다른 사용자의 run 으로 소비');
select throws_ok($$select public.llm_consume(null, null, '5e5e5e5e-0000-4000-8000-000000000c51', 'bogus')$$,
  '22023', 'invalid_kind', '[거부] kind 허용 외');
select throws_ok($$select public.llm_consume(null, null, '99999999-0000-4000-8000-000000000099', 'test')$$,
  '55000', 'setting_missing', '[거부] 없는 설정');
reset role;

-- 전체 일일 한도(설정 단위): 카운터를 직접 채운 뒤 확인
insert into public.llm_usage (day, scope, subject, bucket, kind, count)
values ((now() at time zone 'Asia/Seoul')::date, 'global', '5e5e5e5e-0000-4000-8000-000000000c52', null, 'generate', 100);
set local role service_role;
select is((public.llm_consume('adadadad-0000-4000-8000-000000000cad', null, '5e5e5e5e-0000-4000-8000-000000000c52', 'test') ->> 'reason'),
  'daily_limit', '[LLM-07] 설정의 전체 일일 한도 -> daily_limit');
reset role;
delete from public.llm_usage where scope = 'global' and subject = '5e5e5e5e-0000-4000-8000-000000000c52';

-- 실행 중인 run 을 끝내면 소비 불가
set local role service_role;
select lives_ok(format($$select public.agent_finish_run(%L, 'failed', 'user_daily_limit', null, null)$$, (select v #>> '{}' from t_u where k = 'ra')),
  'A run 종료');
select throws_ok(format($$select public.llm_consume('a1a1a1a1-0000-4000-8000-000000000ca1', %L, '5e5e5e5e-0000-4000-8000-000000000c51', 'generate')$$,
  (select v #>> '{}' from t_u where k = 'ra')), '55000', 'run_not_running', '[거부] 종료된 run 으로 소비');

-- [AC-15] 사용자 일일 한도를 다 쓴 A 는 실행 자체를 만들 수 없다
select throws_like($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ca1', '11111111-0000-4000-8000-000000000c11', 'analyze', null)$$,
  'user_daily_limit', '[AC-15] 한도 소진 뒤 agent_start_run -> user_daily_limit');
reset role;
-- SQLSTATE·DETAIL 확인 (postgres 로 호출 — 같은 함수 본문)
do $$
declare
  v_state  text;
  v_detail text;
begin
  perform public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ca1', '11111111-0000-4000-8000-000000000c11', 'analyze', null);
  insert into t_u values ('start_err', '"none"');
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_detail = pg_exception_detail;
  insert into t_u values ('start_err', jsonb_build_object('state', v_state, 'detail', v_detail));
end;
$$;
select ok((select v ->> 'state' = '54000' and v ->> 'detail' like 'reset_at=%;limit=2;used=2' from t_u where k = 'start_err'),
  '[AC-15] 54000 + DETAIL reset_at=..;limit=2;used=2');

-- ---------------------------------------------------------------------------
-- #50 get_my_llm_usage
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ca1","role":"authenticated"}', true);
select ok((select (u ->> 'used') = '2' and (u ->> 'limit') = '2' and (u ->> 'active') = 'true' and u ? 'reset_at'
             from (select public.get_my_llm_usage() u) x), '[AC15-02] A 본인 사용량 2/2');
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-000000000cb2","role":"authenticated"}', true);
select is((public.get_my_llm_usage() ->> 'used'), '1', '[AC15-02] B 는 자기 값만(1)');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.get_my_llm_usage()$$, '42501', null, '[AC15-02] anon 거부');
reset role;

-- ---------------------------------------------------------------------------
-- F-17: 연결 테스트 (S2, 비활성 설정)
-- ---------------------------------------------------------------------------
set local role service_role;
select is((public.llm_claim_test('5e5e5e5e-0000-4000-8000-000000000c52', 'adadadad-0000-4000-8000-000000000cad') ->> 'api_key'),
  'MQ5FAKEKEY-pgtapUSAGE02bbbbbbbbbbbb', '[허용] 관리자 연결 테스트 claim');
select throws_ok($$select public.llm_claim_test('5e5e5e5e-0000-4000-8000-000000000c52', 'adadadad-0000-4000-8000-000000000cad')$$,
  '55000', 'test_throttled', '10초 안 재요청 -> test_throttled');
select throws_ok($$select public.llm_claim_test('5e5e5e5e-0000-4000-8000-000000000c52', 'a1a1a1a1-0000-4000-8000-000000000ca1')$$,
  '42501', 'forbidden', '[거부] p_admin_id 가 관리자 아님');
reset role;
select ok((select last_claim_at is not null from public.llm_settings where id = '5e5e5e5e-0000-4000-8000-000000000c52'), 'last_claim_at 기록');

-- 키 교체(관리자 RPC) 뒤에도 간격 유지 (F17-01)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-000000000cad","role":"authenticated"}', true);
select lives_ok($$select public.admin_rotate_llm_key('5e5e5e5e-0000-4000-8000-000000000c52', 'MQ5FAKEKEY-pgtapUSAGE03cccccccccccc')$$, '키 교체');
reset role;
select ok((select last_test_at is null and last_claim_at is not null from public.llm_settings where id = '5e5e5e5e-0000-4000-8000-000000000c52'),
  '교체 뒤 last_test_at 은 null, last_claim_at 은 유지');
set local role service_role;
select throws_ok($$select public.llm_claim_test('5e5e5e5e-0000-4000-8000-000000000c52', 'adadadad-0000-4000-8000-000000000cad')$$,
  '55000', 'test_throttled', '[F17-01] 키 교체 직후 재시험 -> 여전히 test_throttled');
reset role;

-- 관리자별 일일 30회: 카운터를 29로 채우면 1회 허용(S1 은 간격 기록 없음), 그다음 설정은 test_daily_limit
delete from public.llm_usage where scope = 'admin_test' and subject = 'adadadad-0000-4000-8000-000000000cad';
insert into public.llm_usage (day, scope, subject, bucket, kind, count)
values ((now() at time zone 'Asia/Seoul')::date, 'admin_test', 'adadadad-0000-4000-8000-000000000cad', null, 'test', 29);
-- 분당 한도 영향 제거(S1 은 위에서 분당 3을 다 씀)
delete from public.llm_usage where scope = 'minute';
update public.llm_settings set last_claim_at = null, last_test_at = null where id = '5e5e5e5e-0000-4000-8000-000000000c51';
set local role service_role;
select lives_ok($$select public.llm_claim_test('5e5e5e5e-0000-4000-8000-000000000c51', 'adadadad-0000-4000-8000-000000000cad')$$,
  '[허용] 관리자 30번째 연결 테스트');
reset role;
update public.llm_settings set last_claim_at = null, last_test_at = null where id = '5e5e5e5e-0000-4000-8000-000000000c51';
set local role service_role;
select throws_ok($$select public.llm_claim_test('5e5e5e5e-0000-4000-8000-000000000c51', 'adadadad-0000-4000-8000-000000000cad')$$,
  '54000', 'test_daily_limit', '[F-17] 관리자 31번째 -> test_daily_limit');
reset role;
select is((select count from public.llm_usage where scope = 'admin_test' and subject = 'adadadad-0000-4000-8000-000000000cad'),
  30, '거부된 시도는 카운터를 늘리지 않음(30)');

-- updated_at 은 연결 테스트로 바뀌지 않음 (last_claim_at 무시 목록)
create temp table t_upd as select updated_at from public.llm_settings where id = '5e5e5e5e-0000-4000-8000-000000000c51';
select pg_sleep(0.01);
update public.llm_settings set last_claim_at = clock_timestamp() where id = '5e5e5e5e-0000-4000-8000-000000000c51';
select is((select s.updated_at from public.llm_settings s where s.id = '5e5e5e5e-0000-4000-8000-000000000c51'),
  (select updated_at from t_upd), 'last_claim_at 만 바뀌면 updated_at 유지');

-- ---------------------------------------------------------------------------
-- F-20: 행 직접 삭제 시 Vault 비밀 삭제
-- ---------------------------------------------------------------------------
create temp table t_sec as select key_secret_id as id from public.llm_settings where id = '5e5e5e5e-0000-4000-8000-000000000c52';
delete from public.llm_settings where id = '5e5e5e5e-0000-4000-8000-000000000c52';
select is((select count(*)::int from vault.secrets vs where vs.id = (select id from t_sec)), 0,
  '[F-20] SQL 로 행 삭제 -> Vault 비밀도 삭제');

select * from finish();
rollback;
