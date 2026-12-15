-- =============================================================================
-- pgTAP: 20261214001500_audit_triggers.sql
--   #64 profiles 감사(profile.update·profile.self_update, via rpc·self·sql_editor, reason), #65 departments 감사,
--   #66 auth.sessions 로그인 감사(감사 실패가 로그인을 막지 않음, 토큰 갱신은 기록 안 함), #62 admin_update_profile(중복 기록 없음),
--   #67 record_login(no-op), 권한(트리거 함수 EXECUTE 없음·service_role 포함), 일반 사용자 role 직접 수정 42501
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback.
--   auth.sessions 에 시험 세션 행을 넣는다(rollback 으로 사라짐). 감사 실패 시험용 임시 트리거도 rollback 으로 사라진다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- SQL Editor 처럼 JWT 없음으로 시작
select set_config('request.jwt.claims', '', true);
select set_config('app.audit_reason', '', true);

create temp table t_mark (k text primary key, v bigint);
grant all on t_mark to authenticated, anon, service_role;
create temp table t_dep (k text primary key, v uuid);
grant all on t_dep to authenticated, anon, service_role;
insert into t_mark values ('m0', (select coalesce(max(id), 0) from public.audit_logs));

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000004d1', 'pgtap-m4a-부서1', true),
  ('f0f0f0f0-0000-4000-8000-0000000004d2', 'pgtap-m4a-부서2', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-0000000004a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4a-a@example.test', '{"name":"감사A","department_id":"f0f0f0f0-0000-4000-8000-0000000004d1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-0000000004b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4a-b@example.test', '{"name":"감사B","department_id":"f0f0f0f0-0000-4000-8000-0000000004d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-0000000004ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m4a-admin@example.test', '{"name":"감사관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000004d1","consent":true}', '{}', now(), now());

-- 준비(JWT 없음 = SQL Editor 경로): B active, ADM admin/active. 이 변경도 트리거가 via sql_editor 로 기록한다.
update public.profiles set status = 'active' where user_id = 'b2b2b2b2-0000-4000-8000-0000000004b2';
update public.profiles set role = 'admin', status = 'active' where user_id = 'adadadad-0000-4000-8000-0000000004ad';

-- ---------------------------------------------------------------------------
-- 권한·구성 단정
-- ---------------------------------------------------------------------------
select is(has_function_privilege('authenticated', 'public.profiles_audit_after_update()', 'execute'), false, '트리거 함수 profiles_audit: authenticated EXECUTE 없음');
select is(has_function_privilege('anon',          'public.profiles_audit_after_update()', 'execute'), false, '트리거 함수 profiles_audit: anon EXECUTE 없음');
select is(has_function_privilege('service_role',  'public.profiles_audit_after_update()', 'execute'), false, '트리거 함수 profiles_audit: service_role EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.departments_audit()', 'execute'), false, '트리거 함수 departments_audit: authenticated EXECUTE 없음');
select is(has_function_privilege('service_role',  'public.departments_audit()', 'execute'), false, '트리거 함수 departments_audit: service_role EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.audit_auth_session_created()', 'execute'), false, '트리거 함수 login: authenticated EXECUTE 없음');
select is(has_function_privilege('anon',          'public.audit_auth_session_created()', 'execute'), false, '트리거 함수 login: anon EXECUTE 없음');
select is(has_function_privilege('service_role',  'public.audit_auth_session_created()', 'execute'), false, '트리거 함수 login: service_role EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.record_login()', 'execute'), true,  'record_login: authenticated EXECUTE 유지');
select is(has_function_privilege('anon',          'public.record_login()', 'execute'), false, 'record_login: anon EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.admin_update_profile(uuid,text,text)', 'execute'), true,  'admin_update_profile: authenticated EXECUTE 유지');
select is(has_function_privilege('anon',          'public.admin_update_profile(uuid,text,text)', 'execute'), false, 'admin_update_profile: anon EXECUTE 없음');
-- 테이블 권한은 바뀌지 않음(회귀)
select is(has_table_privilege('authenticated', 'public.audit_logs', 'insert'), false, 'authenticated audit_logs insert 없음(회귀)');
select is(has_column_privilege('authenticated', 'public.profiles', 'role', 'update'), false, 'authenticated profiles.role update 없음(회귀)');
select is(has_column_privilege('authenticated', 'public.profiles', 'status', 'update'), false, 'authenticated profiles.status update 없음(회귀)');

select is((select count(*)::int from pg_trigger where not tgisinternal and tgrelid = 'public.profiles'::regclass and tgname = 'profiles_audit_after_update'), 1, 'profiles 감사 트리거 있음');
select is((select count(*)::int from pg_trigger where not tgisinternal and tgrelid = 'public.departments'::regclass and tgname = 'departments_audit'), 1, 'departments 감사 트리거 있음');
select is((select count(*)::int from pg_trigger where not tgisinternal and tgrelid = 'auth.sessions'::regclass and tgname = 'mq5_audit_login_on_session'), 1, 'auth.sessions 로그인 트리거 있음');

select ok((select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = 'public.audit_auth_session_created()'::regprocedure),
  'login 트리거 함수: security definer + search_path 빈 값');
select ok((select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = 'public.profiles_audit_after_update()'::regprocedure),
  'profiles 트리거 함수: security definer + search_path 빈 값');
select ok((select p.prosecdef and 'search_path=""' = any (p.proconfig) from pg_proc p where p.oid = 'public.departments_audit()'::regprocedure),
  'departments 트리거 함수: security definer + search_path 빈 값');

-- 준비 단계의 SQL Editor 변경도 기록됨 (actor null, via sql_editor)
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm0') and action = 'profile.update'
      and target = 'adadadad-0000-4000-8000-0000000004ad' and actor_id is null
      and detail ->> 'via' = 'sql_editor'
      and detail -> 'after' = '{"role":"admin","status":"active"}'::jsonb
      and detail -> 'before' = '{"role":"user","status":"pending"}'::jsonb),
  1, '[SQL Editor] 관리자 지정 -> profile.update 1건(actor null, via sql_editor, 바뀐 칸 role·status)');

-- ---------------------------------------------------------------------------
-- #62 admin_update_profile -> 트리거가 1건만 기록 (via rpc)
-- ---------------------------------------------------------------------------
insert into t_mark values ('m1', (select max(id) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000004ad","role":"authenticated"}', true);
select is((select status from public.admin_update_profile('a1a1a1a1-0000-4000-8000-0000000004a1', 'active', null)),
  'active', '[허용] 관리자 승인 -> 갱신 행 반환(동작 동일)');
reset role;
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm1')), 1,
  '[허용] 승인 1회 -> 감사 정확히 1건(RPC 수동 기록과 중복 없음)');
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm1') and action = 'profile.update'
      and actor_id = 'adadadad-0000-4000-8000-0000000004ad' and target = 'a1a1a1a1-0000-4000-8000-0000000004a1'
      and detail = '{"before":{"status":"pending"},"after":{"status":"active"},"via":"rpc"}'::jsonb),
  1, '[허용] profile.update detail = {before:{status}, after:{status}, via:rpc} (바뀐 칸만)');

insert into t_mark values ('m2', (select max(id) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000004ad","role":"authenticated"}', true);
select is((select role from public.admin_update_profile('b2b2b2b2-0000-4000-8000-0000000004b2', null, 'admin')), 'admin', '[허용] 관리자 B 승격');
select is((select role from public.admin_update_profile('b2b2b2b2-0000-4000-8000-0000000004b2', null, 'user')),  'user',  '[허용] 관리자 B 강등');
-- 값이 같은 갱신 -> 바뀐 칸 없음 -> 기록 없음
select is((select status from public.admin_update_profile('a1a1a1a1-0000-4000-8000-0000000004a1', 'active', null)), 'active', '[허용] 같은 값 갱신');
select throws_ok($$select public.admin_update_profile('adadadad-0000-4000-8000-0000000004ad', null, 'user')$$,
  '42501', 'cannot_change_own_role', '[거부] 자기 role 변경(오류 토큰 동일)');
select throws_ok($$select public.admin_update_profile('adadadad-0000-4000-8000-0000000004ad', 'suspended', null)$$,
  '42501', 'cannot_change_own_status', '[거부] 자기 status 변경');
select throws_ok($$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-0000000004a1', 'bogus', null)$$,
  '22023', 'invalid_value', '[거부] 잘못된 값');
select throws_ok($$select public.admin_update_profile('99999999-9999-4999-8999-999999999999', 'active', null)$$,
  'P0002', 'not_found', '[거부] 대상 없음');
reset role;
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm2')), 2,
  '[허용] 승격·강등 2건만 기록(같은 값 갱신·거부된 호출은 기록 없음)');
select is(
  (select array_agg(detail -> 'after' ->> 'role' order by id) from public.audit_logs
    where id > (select v from t_mark where k = 'm2') and action = 'profile.update' and target = 'b2b2b2b2-0000-4000-8000-0000000004b2'),
  array['admin', 'user'], '[허용] 승격·강등 after.role 순서');

-- ---------------------------------------------------------------------------
-- 일반 사용자: role·status 직접 수정 여전히 42501 / 본인 이름·부서 변경 -> profile.self_update (SEC-F-10)
-- ---------------------------------------------------------------------------
insert into t_mark values ('m3', (select max(id) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000004a1","role":"authenticated"}', true);
select throws_ok($$update public.profiles set role = 'admin' where user_id = 'a1a1a1a1-0000-4000-8000-0000000004a1'$$,
  '42501', null, '[거부] 일반 사용자 본인 role 직접 수정(컬럼 권한)');
select throws_ok($$update public.profiles set status = 'active' where user_id = 'a1a1a1a1-0000-4000-8000-0000000004a1'$$,
  '42501', null, '[거부] 일반 사용자 본인 status 직접 수정(컬럼 권한)');
update public.profiles set name = '감사A 새이름' where user_id = 'a1a1a1a1-0000-4000-8000-0000000004a1';
update public.profiles set department_id = 'f0f0f0f0-0000-4000-8000-0000000004d2' where user_id = 'a1a1a1a1-0000-4000-8000-0000000004a1';
-- 타인 행은 RLS 로 0행 -> 기록 없음
update public.profiles set name = 'A 가 바꾼 B' where user_id = 'b2b2b2b2-0000-4000-8000-0000000004b2';
-- 같은 값 -> 기록 없음
update public.profiles set name = '감사A 새이름' where user_id = 'a1a1a1a1-0000-4000-8000-0000000004a1';
reset role;
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm3')), 2,
  '[허용] 본인 이름·부서 변경 2건만 기록(타인 0행·같은 값은 기록 없음)');
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm3') and action = 'profile.self_update'
      and actor_id = 'a1a1a1a1-0000-4000-8000-0000000004a1' and target = 'a1a1a1a1-0000-4000-8000-0000000004a1'
      and detail = '{"before":{"name":"감사A"},"after":{"name":"감사A 새이름"},"via":"self"}'::jsonb),
  1, '[허용] 본인 이름 변경 -> profile.self_update {before:{name}, after:{name}, via:self}');
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm3') and action = 'profile.self_update'
      and detail = '{"before":{"department_id":"f0f0f0f0-0000-4000-8000-0000000004d1"},"after":{"department_id":"f0f0f0f0-0000-4000-8000-0000000004d2"},"via":"self"}'::jsonb),
  1, '[허용] 본인 부서 변경 -> profile.self_update {before:{department_id}, after:{department_id}} (SEC-F-10)');
select is((select name from public.profiles where user_id = 'b2b2b2b2-0000-4000-8000-0000000004b2'), '감사B', '[거부] A 가 B 이름 수정 -> 0행(불변)');

-- ---------------------------------------------------------------------------
-- SQL Editor + app.audit_reason (운영 스크립트 경로)
-- ---------------------------------------------------------------------------
insert into t_mark values ('m4', (select max(id) from public.audit_logs));
select set_config('request.jwt.claims', '', true);
select set_config('app.audit_reason', E'pgtap 사유\n줄바꿈', true);
update public.profiles set status = 'suspended' where user_id = 'a1a1a1a1-0000-4000-8000-0000000004a1';
select set_config('app.audit_reason', '', true);
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm4') and action = 'profile.update' and actor_id is null
      and target = 'a1a1a1a1-0000-4000-8000-0000000004a1'
      and detail = '{"before":{"status":"active"},"after":{"status":"suspended"},"via":"sql_editor","reason":"pgtap 사유 줄바꿈"}'::jsonb),
  1, '[허용] SQL Editor 정지 -> actor null, via sql_editor, reason(제어문자는 공백)');

-- ---------------------------------------------------------------------------
-- #65 departments
-- ---------------------------------------------------------------------------
insert into t_mark values ('m5', (select max(id) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000004ad","role":"authenticated"}', true);
-- authenticated 는 insert (name, active) 컬럼 권한만 있으므로 id 는 서버 기본값, 만든 id 는 임시 표에 둔다
with d as (insert into public.departments (name) values ('pgtap-m4a-부서3') returning id)
insert into t_dep select 'd3', d.id from d;
update public.departments set name = 'pgtap-m4a-부서3-수정' where id = (select v from t_dep where k = 'd3');
update public.departments set active = false where id = (select v from t_dep where k = 'd3');
update public.departments set name = 'pgtap-m4a-부서3-수정' where id = (select v from t_dep where k = 'd3');  -- 같은 값
-- 일반 사용자(B, active) 쓰기 거부
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-0000000004b2","role":"authenticated"}', true);
select throws_ok($$insert into public.departments (name) values ('pgtap-m4a-B가만듦')$$, '42501', null, '[거부] 일반 사용자 부서 추가(RLS)');
reset role;
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm5')), 3,
  '[허용] 부서 추가·이름 수정·비활성 3건(같은 값·거부는 기록 없음)');
select is(
  (select detail from public.audit_logs
    where id > (select v from t_mark where k = 'm5') and action = 'department.create' and target = (select v::text from t_dep where k = 'd3')
      and actor_id = 'adadadad-0000-4000-8000-0000000004ad'),
  '{"before":null,"after":{"name":"pgtap-m4a-부서3","active":true}}'::jsonb, '[허용] department.create detail {before:null, after:{name, active}}');
select is(
  (select array_agg(detail order by id) from public.audit_logs
    where id > (select v from t_mark where k = 'm5') and action = 'department.update' and target = (select v::text from t_dep where k = 'd3')),
  array['{"before":{"name":"pgtap-m4a-부서3"},"after":{"name":"pgtap-m4a-부서3-수정"}}'::jsonb,
        '{"before":{"active":true},"after":{"active":false}}'::jsonb],
  '[허용] department.update 이름·비활성 각 {before, after} 바뀐 칸만');

-- ---------------------------------------------------------------------------
-- #66 auth.sessions 로그인 감사
-- ---------------------------------------------------------------------------
insert into t_mark values ('m6', (select max(id) from public.audit_logs));
select set_config('request.jwt.claims', '', true);
insert into auth.sessions (id, user_id, created_at, updated_at, aal)
values ('5e550000-0000-4000-8000-0000000004e1', 'b2b2b2b2-0000-4000-8000-0000000004b2', now(), now(), 'aal1');
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm6')), 1, '[허용] 새 세션 1건 -> 감사 1건');
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm6') and action = 'auth.login'
      and actor_id = 'b2b2b2b2-0000-4000-8000-0000000004b2' and target = 'b2b2b2b2-0000-4000-8000-0000000004b2'
      and detail = '{"status":"active","aal":"aal1","via":"session"}'::jsonb),
  1, '[허용] auth.login detail = {status, aal, via:session} 만(IP·User-Agent 없음)');

-- 토큰 갱신(세션 update)은 기록하지 않음
update auth.sessions set refreshed_at = now(), updated_at = now() where id = '5e550000-0000-4000-8000-0000000004e1';
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm6')), 1, '[허용] 세션 갱신(update) -> 추가 기록 없음');

-- 감사 쓰기가 실패해도 로그인(세션 insert)은 성공해야 한다: 임시 트리거로 auth.login 감사 insert 를 막는다
create function public.pgtap_m4_block_login_audit()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'pgtap_blocked' using errcode = 'P0001';
end;
$$;
create trigger pgtap_m4_block_login_audit
  before insert on public.audit_logs
  for each row when (new.action = 'auth.login')
  execute function public.pgtap_m4_block_login_audit();

insert into t_mark values ('m7', (select max(id) from public.audit_logs));
select lives_ok(
  $$insert into auth.sessions (id, user_id, created_at, updated_at, aal)
    values ('5e550000-0000-4000-8000-0000000004e2', 'b2b2b2b2-0000-4000-8000-0000000004b2', now(), now(), 'aal1')$$,
  '[허용] 감사 insert 가 실패해도 세션 insert 성공(로그인 차단 없음)');
select is((select count(*)::int from auth.sessions where id = '5e550000-0000-4000-8000-0000000004e2'), 1, '[허용] 세션 행이 남아 있음');
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm7')), 0, '[확인] 막힌 감사는 기록되지 않음(경고 로그만)');
drop trigger pgtap_m4_block_login_audit on public.audit_logs;
drop function public.pgtap_m4_block_login_audit();

-- ---------------------------------------------------------------------------
-- #67 record_login: 기록 없음
-- ---------------------------------------------------------------------------
insert into t_mark values ('m8', (select max(id) from public.audit_logs));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-0000000004b2","role":"authenticated"}', true);
select lives_ok($$select public.record_login()$$, '[허용] record_login 호출 호환(오류 없음)');
select lives_ok($$select public.record_login()$$, '[허용] record_login 반복 호출');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.record_login()$$, '42501', null, '[거부] anon record_login');
reset role;
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.audit_logs where id > (select v from t_mark where k = 'm8')), 0, '[허용] record_login 은 감사 기록 0건');

-- ---------------------------------------------------------------------------
-- 비밀값·개인정보 키 없음 (이 시험이 만든 모든 감사 행)
-- ---------------------------------------------------------------------------
select is(
  (select count(*)::int from public.audit_logs
    where id > (select v from t_mark where k = 'm0')
      and (detail::text like '%"ip"%' or detail::text like '%"user_agent"%' or detail::text like '%"password"%'
           or detail::text like '%"refresh_token"%' or detail::text like '%"api_key"%' or detail::text like '%MQ5FAKEKEY%')),
  0, '[확인] 감사 detail 에 ip·user_agent·password·refresh_token·api_key 없음');

select * from finish();
rollback;
