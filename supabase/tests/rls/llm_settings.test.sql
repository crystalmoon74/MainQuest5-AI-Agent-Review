-- =============================================================================
-- pgTAP: 20261214000600_llm_settings.sql
--   AC-13 (llm_settings 직접 접근 거부: anon·일반·관리자), 관리자 RPC #26~#31 허용·거부,
--   공개 RPC #32, 서비스 전용 RPC #34 (권한·10초 간격), 활성 1개, 활성 삭제 거부,
--   감사 #36 (detail 에 키·끝 4자리·key_secret_id 없음), 응답에 키 원문 없음
-- 실행: supabase test db (로컬, Docker 필요) 또는 SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터(Vault 비밀 포함)가 남지 않는다.
-- 가짜 키는 'MQ5FAKEKEY-' 접두어만 쓴다. 실제 키를 이 파일에 넣지 않는다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000006d1', 'pgtap-llm-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-0000000006a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-llm-a@example.test',
   '{"name":"LLM A","department_id":"f0f0f0f0-0000-4000-8000-0000000006d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-0000000006ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-llm-admin@example.test',
   '{"name":"LLM 관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000006d1","consent":true}', '{}', now(), now()),
  ('aeaeaeae-0000-4000-8000-0000000006ae', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-llm-suspended-admin@example.test',
   '{"name":"LLM 정지 관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000006d1","consent":true}', '{}', now(), now()),
  ('c3c3c3c3-0000-4000-8000-0000000006c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-llm-pending@example.test',
   '{"name":"LLM 대기","department_id":"f0f0f0f0-0000-4000-8000-0000000006d1","consent":true}', '{}', now(), now());

update public.profiles set status = 'active' where user_id = 'a1a1a1a1-0000-4000-8000-0000000006a1';
update public.profiles set role = 'admin', status = 'active' where user_id = 'adadadad-0000-4000-8000-0000000006ad';
update public.profiles set role = 'admin', status = 'suspended' where user_id = 'aeaeaeae-0000-4000-8000-0000000006ae';

-- 테스트 중 결과 보관 (postgres 소유 임시 테이블. 역할 전환 뒤에도 쓰도록 권한 부여)
create temp table t_llm (k text primary key, v jsonb);
grant all on t_llm to authenticated, anon, service_role;

-- 기존 활성 설정이 있으면 이 트랜잭션 안에서만 해제(테스트가 활성 전환을 다루므로). rollback 으로 복구된다.
update public.llm_settings set is_active = false where is_active;

-- ---------------------------------------------------------------------------
-- 객체 권한·설정
-- ---------------------------------------------------------------------------
select ok((select c.relrowsecurity from pg_class c where c.oid = 'public.llm_settings'::regclass), 'llm_settings RLS 켜짐');
select is((select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'llm_settings'), 0,
  'llm_settings 정책 없음(의도: 테이블 권한 자체가 없음)');
select is(has_table_privilege('anon', 'public.llm_settings', 'select'), false, 'anon: llm_settings select 권한 없음');
select is(has_table_privilege('authenticated', 'public.llm_settings', 'select'), false, 'authenticated: llm_settings select 권한 없음');
select is(has_table_privilege('authenticated', 'public.llm_settings', 'insert'), false, 'authenticated: llm_settings insert 권한 없음');
select is(has_table_privilege('authenticated', 'public.llm_settings', 'update'), false, 'authenticated: llm_settings update 권한 없음');
select is(has_table_privilege('authenticated', 'public.llm_settings', 'delete'), false, 'authenticated: llm_settings delete 권한 없음');
select is(has_table_privilege('service_role', 'public.llm_settings', 'select'), true, 'service_role: llm_settings select');

select is(has_function_privilege('anon', 'public.admin_list_llm_settings()', 'execute'), false, 'admin_list: anon EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.admin_list_llm_settings()', 'execute'), true, 'admin_list: authenticated EXECUTE');
select is(has_function_privilege('anon', 'public.admin_create_llm_setting(text,text,text,text,jsonb,text,integer,integer,integer)', 'execute'), false, 'admin_create: anon EXECUTE 없음');
select is(has_function_privilege('anon', 'public.get_llm_notice()', 'execute'), true, 'get_llm_notice: anon EXECUTE');
select is(has_function_privilege('authenticated', 'public.get_llm_notice()', 'execute'), true, 'get_llm_notice: authenticated EXECUTE');
select is(has_function_privilege('authenticated', 'public.llm_claim_test(uuid,uuid)', 'execute'), false, 'llm_claim_test: authenticated EXECUTE 없음');
select is(has_function_privilege('anon', 'public.llm_claim_test(uuid,uuid)', 'execute'), false, 'llm_claim_test: anon EXECUTE 없음');
select is(has_function_privilege('service_role', 'public.llm_claim_test(uuid,uuid)', 'execute'), true, 'llm_claim_test: service_role EXECUTE');
select is(has_function_privilege('authenticated', 'public.llm_record_test(uuid,boolean,integer,text)', 'execute'), false, 'llm_record_test: authenticated EXECUTE 없음');
select is(has_function_privilege('service_role', 'public.llm_record_test(uuid,boolean,integer,text)', 'execute'), true, 'llm_record_test: service_role EXECUTE');
select is(has_function_privilege('authenticated', 'private.llm_setting_json(public.llm_settings)', 'execute'), false, 'private.llm_setting_json: authenticated EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.llm_settings_audit()', 'execute'), false, '감사 트리거 함수: authenticated EXECUTE 없음');

select ok((select bool_and(p.prosecdef and array_to_string(p.proconfig, ',') like '%search_path=""%')
             from pg_proc p
            where p.oid in ('public.admin_list_llm_settings()'::regprocedure,
                            'public.admin_create_llm_setting(text,text,text,text,jsonb,text,integer,integer,integer)'::regprocedure,
                            'public.admin_update_llm_setting(uuid,text,text,jsonb,text,integer,integer,integer,text)'::regprocedure,
                            'public.admin_rotate_llm_key(uuid,text)'::regprocedure,
                            'public.admin_activate_llm_setting(uuid)'::regprocedure,
                            'public.admin_delete_llm_setting(uuid)'::regprocedure,
                            'public.get_llm_notice()'::regprocedure,
                            'public.llm_claim_test(uuid,uuid)'::regprocedure,
                            'public.llm_record_test(uuid,boolean,integer,text)'::regprocedure,
                            'public.llm_settings_audit()'::regprocedure)),
  'definer 함수 10개 모두 security definer + search_path 고정');

select is((select count(*)::int from information_schema.columns
            where table_schema = 'public' and table_name = 'llm_settings'
              and column_name ~* '(api_key|secret|key)' and column_name not in ('key_secret_id', 'key_hint')), 0,
  'llm_settings 에 키 원문 컬럼 없음 (key_secret_id, key_hint 외 key 계열 컬럼 0개)');

-- 키 길이 경계 (재작업 1, 20261214000800): 512자 허용, 513자 거부. 정규식 반복 상한(255) 오류가 다시 나지 않는지 확인.
select is(private.llm_clean_api_key(repeat('A', 512)), repeat('A', 512), '[검증] 키 512자 허용 (llm_clean_api_key)');
select is(private.llm_clean_api_key(repeat('A', 513)), null, '[검증] 키 513자 거부 (llm_clean_api_key)');

-- ---------------------------------------------------------------------------
-- AC-13: 테이블 직접 접근 거부 (anon / 일반 / 관리자)
-- ---------------------------------------------------------------------------
set local role anon;
select throws_ok($$select count(*) from public.llm_settings$$, '42501', null, '[거부] anon llm_settings 조회 (AC13-02)');
select lives_ok($$select public.get_llm_notice()$$, '[허용] anon get_llm_notice');
select throws_ok($$select public.admin_list_llm_settings()$$, '42501', null, '[거부] anon admin_list (EXECUTE 없음)');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000006a1","role":"authenticated"}', true);
select throws_ok($$select count(*) from public.llm_settings$$, '42501', null, '[거부] 일반 사용자 llm_settings 조회 (AC13-01)');
select throws_ok($$insert into public.llm_settings (name, provider, model) values ('x', 'gemini', 'gemini-2.5-flash')$$,
  '42501', null, '[거부] 일반 사용자 llm_settings insert (AC13-06)');
select throws_ok($$select public.admin_list_llm_settings()$$, '42501', 'forbidden', '[거부] 일반 사용자 admin_list (AC13-04)');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] A', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '42501', 'forbidden', '[거부] 일반 사용자 admin_create (AC13-04)');
select throws_ok($$select public.admin_activate_llm_setting('99999999-0000-4000-8000-000000000099')$$,
  '42501', 'forbidden', '[거부] 일반 사용자 admin_activate (AC13-04)');
select throws_ok($$select public.admin_delete_llm_setting('99999999-0000-4000-8000-000000000099')$$,
  '42501', 'forbidden', '[거부] 일반 사용자 admin_delete (AC13-04)');
select throws_ok($$select public.llm_claim_test('99999999-0000-4000-8000-000000000099')$$,
  '42501', null, '[거부] 일반 사용자 llm_claim_test (AC13-05)');
select throws_ok($$select public.llm_record_test('99999999-0000-4000-8000-000000000099', true, 1, null)$$,
  '42501', null, '[거부] 일반 사용자 llm_record_test (AC13-05)');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-0000000006c3","role":"authenticated"}', true);
select throws_ok($$select public.admin_list_llm_settings()$$, '42501', 'forbidden', '[거부] pending admin_list (AC13-04)');
select throws_ok($$select public.admin_rotate_llm_key('99999999-0000-4000-8000-000000000099', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '42501', 'forbidden', '[거부] pending admin_rotate (AC13-04)');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aeaeaeae-0000-4000-8000-0000000006ae","role":"authenticated"}', true);
select throws_ok($$select public.admin_list_llm_settings()$$, '42501', 'forbidden', '[거부] 정지된 관리자 admin_list');
reset role;

-- 관리자도 테이블 직접 접근 불가 (RPC 로만)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000006ad","role":"authenticated"}', true);
select throws_ok($$select count(*) from public.llm_settings$$, '42501', null, '[거부] 관리자 llm_settings 직접 조회 (AC13-03)');
select throws_ok($$update public.llm_settings set tier = 'paid'$$, '42501', null, '[거부] 관리자 llm_settings 직접 update (AC13-06)');
select throws_ok($$select public.llm_claim_test('99999999-0000-4000-8000-000000000099')$$,
  '42501', null, '[거부] 관리자 llm_claim_test (AC13-05, 관리자도 원문 조회 불가)');

-- ---------------------------------------------------------------------------
-- 관리자 RPC: 입력 검증 (#27)
-- ---------------------------------------------------------------------------
select throws_ok($$select public.admin_create_llm_setting('   ', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '22023', 'invalid_name', '[검증] 이름 공백 -> invalid_name');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'mistral', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '22023', 'invalid_provider', '[검증] provider 허용 외 -> invalid_provider');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', '../x', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '22023', 'invalid_model', '[검증] 모델 ../x -> invalid_model (SSRF·경로 조작 방지)');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'https://evil.example/m', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '22023', 'invalid_model', '[검증] 모델에 URL -> invalid_model');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA', '{"other":"m"}')$$,
  '22023', 'invalid_stage_models', '[검증] 단계별 모델 허용 외 키 -> invalid_stage_models');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA', '{"prd":"a/b"}')$$,
  '22023', 'invalid_stage_models', '[검증] 단계별 모델 형식 오류 -> invalid_stage_models');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA', '{}', 'gold')$$,
  '22023', 'invalid_tier', '[검증] tier 허용 외 -> invalid_tier');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA', '{}', 'free', 10, 100, 101)$$,
  '22023', 'invalid_limit', '[검증] 사용자별 일일 > 일일 -> invalid_limit');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA', '{}', 'free', 0)$$,
  '22023', 'invalid_limit', '[검증] rpm 0 -> invalid_limit');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-short')$$,
  '22023', 'invalid_api_key_format', '[검증] 짧은 키 -> invalid_api_key_format');
select throws_ok($$select public.admin_create_llm_setting('[pgtap] x', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAA AAAAAAAAAAAAAAAAAAAA')$$,
  '22023', 'invalid_api_key_format', '[검증] 키 안에 공백 -> invalid_api_key_format');

-- ---------------------------------------------------------------------------
-- 생성 (#27): 응답에 키 원문·key_secret_id·key_hint 없음, key_masked 만
-- ---------------------------------------------------------------------------
insert into t_llm values ('s1', public.admin_create_llm_setting(
  '[pgtap] free', 'gemini', 'gemini-2.5-flash', E'  MQ5FAKEKEY-pgtapKEY0001aaaaaaaaaaaaWxYz\n',
  '{"analyze":"gemini-2.5-flash-lite","prd":""}', 'free', 10, 250, 20));
select is((select v ->> 'key_masked' from t_llm where k = 's1'), '••••WxYz', '[생성] key_masked = •••• + 끝 4자리 (앞뒤 공백 제거 후)');
select ok((select not (v ? 'key_secret_id') and not (v ? 'key_hint') from t_llm where k = 's1'), '[생성] 응답에 key_secret_id·key_hint 없음');
select ok((select v::text not like '%MQ5FAKEKEY%' and v::text not like '%pgtapKEY0001%' from t_llm where k = 's1'), '[생성] 응답에 키 원문 없음');
select is((select (v ->> 'is_active')::boolean from t_llm where k = 's1'), false, '[생성] 비활성으로 생성');
select is((select v -> 'stage_models' from t_llm where k = 's1'), '{"analyze":"gemini-2.5-flash-lite"}'::jsonb, '[생성] 빈 단계 모델 값은 빠짐');
select is((select v ->> 'updated_by_name' from t_llm where k = 's1'), 'LLM 관리자', '[생성] updated_by_name');

select throws_ok($$select public.admin_create_llm_setting('[PGTAP] FREE', 'gemini', 'gemini-2.5-flash', 'MQ5FAKEKEY-AAAAAAAAAAAAAAAAAAAAAAAA')$$,
  '23505', 'duplicate_name', '[검증] 이름 중복(대소문자 무시) -> duplicate_name');

insert into t_llm values ('s2', public.admin_create_llm_setting(
  '[pgtap] paid', 'gemini', 'gemini-2.5-pro', 'MQ5FAKEKEY-pgtapKEY0002bbbbbbbbbbbbQrSt', null, 'paid', null, null, null));
select is((select v ->> 'rpm' || '/' || (v ->> 'daily_limit') || '/' || (v ->> 'per_user_daily_limit') from t_llm where k = 's2'),
  '10/250/20', '[생성] 한도 null -> 기본값 10/250/20');

select is(jsonb_array_length(public.admin_list_llm_settings()) >= 2, true, '[목록] 관리자 admin_list 2개 이상');
select ok(public.admin_list_llm_settings()::text not like '%MQ5FAKEKEY%', '[목록] 목록 전체에 키 원문 없음');
select ok(not exists (select 1 from jsonb_array_elements(public.admin_list_llm_settings()) e where e ? 'key_secret_id' or e ? 'key_hint'),
  '[목록] 어떤 행에도 key_secret_id·key_hint 없음');

-- ---------------------------------------------------------------------------
-- 수정 (#28)
-- ---------------------------------------------------------------------------
select throws_ok(format($$select public.admin_update_llm_setting(%L::uuid, p_provider => 'openai')$$, (select v ->> 'id' from t_llm where k = 's1')),
  '22023', 'invalid_provider', '[수정] provider 변경 시도 -> invalid_provider');
select throws_ok(format($$select public.admin_update_llm_setting(%L::uuid, p_name => '[pgtap] paid')$$, (select v ->> 'id' from t_llm where k = 's1')),
  '23505', 'duplicate_name', '[수정] 다른 설정 이름으로 -> duplicate_name');
select throws_ok($$select public.admin_update_llm_setting('99999999-0000-4000-8000-000000000099', p_rpm => 5)$$,
  'P0002', 'not_found', '[수정] 없는 id -> not_found');
select is((select public.admin_update_llm_setting((select (v ->> 'id')::uuid from t_llm where k = 's1'), p_rpm => 5, p_model => 'gemini-2.5-flash-lite') ->> 'rpm'),
  '5', '[수정] rpm 5 반영');

-- ---------------------------------------------------------------------------
-- 활성 지정 (#30), 공개 RPC (#32), 활성 1개, 활성 삭제 거부 (#31)
-- ---------------------------------------------------------------------------
select is(public.get_llm_notice(), '{"active":false,"tier":null}'::jsonb, '[공지] 활성 없음 -> {active:false, tier:null}');
select is((public.admin_activate_llm_setting((select (v ->> 'id')::uuid from t_llm where k = 's1')) ->> 'is_active'), 'true', '[활성] s1 활성');
select is(public.get_llm_notice(), '{"active":true,"tier":"free"}'::jsonb, '[공지] free 활성');
select is((public.admin_activate_llm_setting((select (v ->> 'id')::uuid from t_llm where k = 's1')) ->> 'is_active'), 'true', '[활성] 이미 활성 -> 멱등');
select is((public.admin_activate_llm_setting((select (v ->> 'id')::uuid from t_llm where k = 's2')) ->> 'is_active'), 'true', '[활성] s2 활성 (s1 자동 해제)');
select is(public.get_llm_notice(), '{"active":true,"tier":"paid"}'::jsonb, '[공지] paid 활성');
select is((select count(*)::int from jsonb_array_elements(public.admin_list_llm_settings()) e where (e ->> 'is_active')::boolean), 1, '[활성] 활성 행 정확히 1개 (LLM06-01)');
select is((public.admin_list_llm_settings() -> 0 ->> 'id'), (select v ->> 'id' from t_llm where k = 's2'), '[목록] 활성 설정이 맨 앞');
select throws_ok(format($$select public.admin_delete_llm_setting(%L::uuid)$$, (select v ->> 'id' from t_llm where k = 's2')),
  '55000', 'setting_active', '[삭제] 활성 설정 삭제 -> setting_active (LLM06-02)');
select throws_ok($$select public.admin_activate_llm_setting('99999999-0000-4000-8000-000000000099')$$,
  'P0002', 'not_found', '[활성] 없는 id -> not_found');
reset role;

-- anon·일반 사용자도 같은 공지 (AC16-01)
set local role anon;
select is(public.get_llm_notice(), '{"active":true,"tier":"paid"}'::jsonb, '[공지] anon 도 같은 값, 키 2개만');
reset role;

-- 활성 2개는 DB 가 거부 (SQL Editor 직접 update 도)
select throws_ok(format($$update public.llm_settings set is_active = true where id = %L::uuid$$, (select v ->> 'id' from t_llm where k = 's1')),
  '23505', null, '[제약] 활성 2개 불가 (부분 유일 인덱스)');
select throws_ok(format($$update public.llm_settings set provider = 'openai' where id = %L::uuid$$, (select v ->> 'id' from t_llm where k = 's1')),
  '22023', 'invalid_provider', '[제약] SQL 로도 provider 변경 불가');

-- ---------------------------------------------------------------------------
-- 서비스 전용 RPC (#34): 복호화·10초 간격·결과 기록
-- ---------------------------------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- M3b-T5(20261214001200): 시그니처 (p_setting_id, p_admin_id). llm-proxy 는 관리자 id 를 넘긴다.
select is((public.llm_claim_test((select (v ->> 'id')::uuid from t_llm where k = 's1'), 'adadadad-0000-4000-8000-0000000006ad'::uuid) ->> 'api_key'),
  'MQ5FAKEKEY-pgtapKEY0001aaaaaaaaaaaaWxYz', '[서비스] llm_claim_test 가 Vault 에서 복호화한 키 반환 (앞뒤 공백 제거된 값)');
select throws_ok(format($$select public.llm_claim_test(%L::uuid, 'adadadad-0000-4000-8000-0000000006ad'::uuid)$$, (select v ->> 'id' from t_llm where k = 's1')),
  '55000', 'test_throttled', '[서비스] 10초 안 재요청 -> test_throttled');
select throws_ok($$select public.llm_claim_test('99999999-0000-4000-8000-000000000099')$$,
  'P0002', 'not_found', '[서비스] 없는 id -> not_found');
select lives_ok(format($$select public.llm_record_test(%L::uuid, false, 321, 'invalid_key')$$, (select v ->> 'id' from t_llm where k = 's1')),
  '[서비스] llm_record_test 기록');
select lives_ok(format($$select public.llm_record_test(%L::uuid, false, 5, 'some provider text')$$, (select v ->> 'id' from t_llm where k = 's2')),
  '[서비스] 허용 외 오류 문자열 -> provider_error 로 저장');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000006ad","role":"authenticated"}', true);
insert into t_llm values ('s1_tested',
  (select e from jsonb_array_elements(public.admin_list_llm_settings()) e where e ->> 'id' = (select v ->> 'id' from t_llm where k = 's1')));
select is((select (v ->> 'last_test_ok')::boolean from t_llm where k = 's1_tested'), false, '[시험] last_test_ok 기록');
select is((select v ->> 'last_test_error' from t_llm where k = 's1_tested'), 'invalid_key', '[시험] last_test_error 기록');
select is((select (v ->> 'last_test_latency_ms')::int from t_llm where k = 's1_tested'), 321, '[시험] last_test_latency_ms 기록');
select is((select e ->> 'last_test_error' from jsonb_array_elements(public.admin_list_llm_settings()) e
            where e ->> 'id' = (select v ->> 'id' from t_llm where k = 's2')), 'provider_error', '[시험] 허용 외 오류 -> provider_error');

-- ---------------------------------------------------------------------------
-- 키 교체 (#29): key_masked 변경, last_test_* 초기화, 옛 Vault 비밀 삭제
-- ---------------------------------------------------------------------------
reset role;
insert into t_llm values ('s1_old_secret',
  (select to_jsonb(s.key_secret_id) from public.llm_settings s where s.id = (select (v ->> 'id')::uuid from t_llm where k = 's1')));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000006ad","role":"authenticated"}', true);
select throws_ok(format($$select public.admin_rotate_llm_key(%L::uuid, 'bad key')$$, (select v ->> 'id' from t_llm where k = 's1')),
  '22023', 'invalid_api_key_format', '[교체] 형식 오류 키 -> invalid_api_key_format');
insert into t_llm values ('s1_rot', public.admin_rotate_llm_key((select (v ->> 'id')::uuid from t_llm where k = 's1'), 'MQ5FAKEKEY-pgtapKEY0003ccccccccccccHjKl'));
select is((select v ->> 'key_masked' from t_llm where k = 's1_rot'), '••••HjKl', '[교체] key_masked 변경');
select ok((select v ->> 'last_test_at' is null and v ->> 'last_test_ok' is null and v ->> 'last_test_error' is null
             and v ->> 'last_test_latency_ms' is null from t_llm where k = 's1_rot'), '[교체] last_test_* 초기화');
select ok((select v::text not like '%MQ5FAKEKEY%' from t_llm where k = 's1_rot'), '[교체] 응답에 새·옛 키 없음');
reset role;
select is((select count(*)::int from vault.secrets vs where vs.id = (select (v #>> '{}')::uuid from t_llm where k = 's1_old_secret')), 0,
  '[교체] 옛 Vault 비밀 삭제됨');
select is((select ds.decrypted_secret from vault.decrypted_secrets ds
            where ds.id = (select s.key_secret_id from public.llm_settings s where s.id = (select (v ->> 'id')::uuid from t_llm where k = 's1'))),
  'MQ5FAKEKEY-pgtapKEY0003ccccccccccccHjKl', '[교체] 새 키가 Vault 에 암호화 저장(복호화 일치)');
select is((select count(*)::int from vault.secrets vs
            where vs.id = (select s.key_secret_id from public.llm_settings s where s.id = (select (v ->> 'id')::uuid from t_llm where k = 's1'))
              and vs.secret like '%MQ5FAKEKEY%'), 0, '[Vault] 암호문 칸에 키 원문 없음');

-- SEC-F-17(20261214001200): 간격 검사는 키 교체로 지워지지 않는 last_claim_at 으로 한다.
-- (M3a 때는 "교체 뒤 바로 시험 가능"이었으나 F-17 로 의도가 뒤집혔다 — 교체 직후에도 test_throttled.)
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select throws_ok(format($$select public.llm_claim_test(%L::uuid, 'adadadad-0000-4000-8000-0000000006ad'::uuid)$$, (select v ->> 'id' from t_llm where k = 's1')),
  '55000', 'test_throttled', '[교체] F-17: 교체 직후에도 10초 간격 유지 -> test_throttled');
reset role;

-- ---------------------------------------------------------------------------
-- 삭제 (#31): 비활성 설정 삭제 + Vault 비밀 삭제
-- ---------------------------------------------------------------------------
insert into t_llm values ('s1_secret',
  (select to_jsonb(s.key_secret_id) from public.llm_settings s where s.id = (select (v ->> 'id')::uuid from t_llm where k = 's1')));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000006ad","role":"authenticated"}', true);
select is((public.admin_delete_llm_setting((select (v ->> 'id')::uuid from t_llm where k = 's1')) ->> 'id'),
  (select v ->> 'id' from t_llm where k = 's1'), '[삭제] 비활성 설정 삭제 -> {id}');
select throws_ok(format($$select public.admin_delete_llm_setting(%L::uuid)$$, (select v ->> 'id' from t_llm where k = 's1')),
  'P0002', 'not_found', '[삭제] 다시 삭제 -> not_found');
reset role;
select is((select count(*)::int from vault.secrets vs where vs.id = (select (v #>> '{}')::uuid from t_llm where k = 's1_secret')), 0,
  '[삭제] Vault 비밀도 삭제됨');

-- ---------------------------------------------------------------------------
-- 감사 (#36): 행위별 기록, detail 에 키·끝 4자리·key_secret_id 없음
-- ---------------------------------------------------------------------------
select is((select array_agg(distinct a.action order by a.action) from public.audit_logs a
            where a.target = (select v ->> 'id' from t_llm where k = 's1')),
  array['llm_setting.activate', 'llm_setting.create', 'llm_setting.deactivate', 'llm_setting.delete',
        'llm_setting.key_rotate', 'llm_setting.update'],
  '[감사] s1: create/update/activate/deactivate/key_rotate/delete 기록');
select is((select count(*)::int from public.audit_logs a
            where a.target = (select v ->> 'id' from t_llm where k = 's1') and a.action = 'llm_setting.update'), 1,
  '[감사] 연결 테스트 기록(last_test_*)은 감사하지 않음 — update 는 rpm·model 변경 1건뿐');
select is((select a.detail from public.audit_logs a
            where a.target = (select v ->> 'id' from t_llm where k = 's1') and a.action = 'llm_setting.key_rotate'),
  '{"key_changed":true}'::jsonb, '[감사] key_rotate detail = {key_changed:true}');
select is((select a.detail ->> 'previous_active_id' from public.audit_logs a
            where a.target = (select v ->> 'id' from t_llm where k = 's2') and a.action = 'llm_setting.activate'),
  (select v ->> 'id' from t_llm where k = 's1'), '[감사] s2 activate detail.previous_active_id = s1');
select is((select a.actor_id from public.audit_logs a
            where a.target = (select v ->> 'id' from t_llm where k = 's1') and a.action = 'llm_setting.create'),
  'adadadad-0000-4000-8000-0000000006ad'::uuid, '[감사] actor_id = 관리자');
select is((select count(*)::int from public.audit_logs a
            where a.action like 'llm_setting.%'
              and a.target in ((select v ->> 'id' from t_llm where k = 's1'), (select v ->> 'id' from t_llm where k = 's2'))
              and (a.detail::text like '%MQ5FAKEKEY%' or a.detail::text like '%pgtapKEY%'
                   or a.detail::text like '%WxYz%' or a.detail::text like '%QrSt%' or a.detail::text like '%HjKl%'
                   or a.detail ? 'key_secret_id' or a.detail ? 'key_hint' or a.detail ? 'api_key'
                   or a.detail::text like '%' || (select v #>> '{}' from t_llm where k = 's1_old_secret') || '%')), 0,
  '[감사] detail 에 키·끝 4자리·key_secret_id 0건');

-- 일반 사용자는 llm 감사 로그 0건 (#36)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000006a1","role":"authenticated"}', true);
select is((select count(*)::int from public.audit_logs a where a.action like 'llm_setting.%'), 0, '[감사] 일반 사용자 llm 감사 조회 0건');
reset role;

-- 재작업 3 (20261214000900): llm-proxy requireAdmin 이 서비스 역할로 profiles(user_id, role, status) 를 읽을 수 있어야 한다.
-- email 불가 단정은 넣지 않는다: 로컬 supabase start 는 public 새 테이블에 service_role 기본 권한(테이블 전체)을
-- 줄 수 있어 환경마다 결과가 달라진다. 허용 단정만 둔다.
select ok(
  has_column_privilege('service_role', 'public.profiles', 'user_id', 'select')
  and has_column_privilege('service_role', 'public.profiles', 'role', 'select')
  and has_column_privilege('service_role', 'public.profiles', 'status', 'select'),
  '[재작업3] service_role 은 profiles(user_id, role, status) 조회 가능');

select * from finish();
rollback;
