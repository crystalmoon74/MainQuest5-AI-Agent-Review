-- =============================================================================
-- pgTAP: 20261214000200_audit_admin.sql  (audit_logs, admin_update_profile, record_login)
-- 실행: supabase test db (로컬, Docker 필요)  또는  SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터가 남지 않는다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000000d1', 'pgtap-부서-활성', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-a@example.test',
   '{"name":"테스트A","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-b@example.test',
   '{"name":"테스트B","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-admin@example.test',
   '{"name":"테스트관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}', '{}', now(), now());

update public.profiles set role = 'admin', status = 'active'
where user_id = 'adadadad-0000-4000-8000-000000000003';
update public.profiles set status = 'active'
where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';

-- ---------------------------------------------------------------------------
-- anon
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', 'active', null)$$,
  '42501', null, '[거부] anon admin_update_profile 실행');
select throws_ok(
  $$select public.record_login()$$,
  '42501', null, '[거부] anon record_login 실행');
select throws_ok(
  $$select count(*) from public.audit_logs$$,
  '42501', null, '[거부] anon audit_logs 조회');

reset role;

-- ---------------------------------------------------------------------------
-- 일반 사용자 A (pending)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1a1a1a1-0000-4000-8000-000000000001","role":"authenticated"}', true);

select throws_ok(
  $$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', 'active', null)$$,
  '42501', 'forbidden', '[거부] 비관리자가 자기 승인 시도');
select throws_ok(
  $$select public.admin_update_profile('b2b2b2b2-0000-4000-8000-000000000002', null, 'admin')$$,
  '42501', 'forbidden', '[거부] 비관리자가 타인 role 변경');

-- M4(20261214001500, C2·#67): record_login 은 no-op. 로그인 감사는 auth.sessions 트리거(audit_triggers.test.sql)
select lives_ok($$select public.record_login()$$, '[허용] record_login 호출 성공 (pending 도 가능, M4 no-op)');
select lives_ok($$select public.record_login()$$, '[허용] 재호출도 오류 없음');

select is((select count(*) from public.audit_logs), 0::bigint, '[거부] 일반 사용자 audit_logs 조회 -> 0건');

select throws_ok(
  $$insert into public.audit_logs (actor_id, action) values ('a1a1a1a1-0000-4000-8000-000000000001', 'fake')$$,
  '42501', null, '[거부] audit_logs 직접 insert');
select throws_ok(
  $$update public.audit_logs set action = 'x'$$,
  '42501', null, '[거부] audit_logs 직접 update');
select throws_ok(
  $$delete from public.audit_logs$$,
  '42501', null, '[거부] audit_logs 직접 delete');

reset role;

select is(
  (select count(*) from public.audit_logs
   where actor_id = 'a1a1a1a1-0000-4000-8000-000000000001' and action = 'auth.login'),
  0::bigint, '[확인] record_login 은 기록하지 않음 (M4 #67 no-op, C2 — 로그인 감사는 세션 트리거)');
select is(
  (select status from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  'pending', '[거부] 비관리자 승인 시도 후에도 pending 유지');

-- ---------------------------------------------------------------------------
-- 관리자
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"adadadad-0000-4000-8000-000000000003","role":"authenticated"}', true);

select is(
  (select status from public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', 'active', null)),
  'active', '[허용] 관리자 승인 -> 갱신 행 반환 (ADM-01)');

select is(
  (select count(*) from public.audit_logs
   where action = 'profile.update'
     and target = 'a1a1a1a1-0000-4000-8000-000000000001'
     and actor_id = 'adadadad-0000-4000-8000-000000000003'
     and detail -> 'before' ->> 'status' = 'pending'
     and detail -> 'after'  ->> 'status' = 'active'),
  1::bigint, '[허용] 승인 감사 로그 before/after 기록, 관리자 조회 가능 (SEC-08)');

select is(
  (select role from public.admin_update_profile('b2b2b2b2-0000-4000-8000-000000000002', null, 'admin')),
  'admin', '[허용] 관리자 타인 role 변경');

select throws_ok(
  $$select public.admin_update_profile('adadadad-0000-4000-8000-000000000003', null, 'user')$$,
  '42501', 'cannot_change_own_role', '[거부] 관리자 자기 role 변경');
select throws_ok(
  $$select public.admin_update_profile('adadadad-0000-4000-8000-000000000003', 'suspended', null)$$,
  '42501', 'cannot_change_own_status', '[거부] 관리자 자기 status 변경');
select throws_ok(
  $$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', 'deleted', null)$$,
  '22023', 'invalid_value', '[거부] 잘못된 status 값');
select throws_ok(
  $$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', null, 'superuser')$$,
  '22023', 'invalid_value', '[거부] 잘못된 role 값');
select throws_ok(
  $$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', null, null)$$,
  '22023', 'invalid_value', '[거부] 변경 항목 없음');
select throws_ok(
  $$select public.admin_update_profile('99999999-9999-4999-8999-999999999999', 'active', null)$$,
  'P0002', 'not_found', '[거부] 대상 없음');

select throws_ok(
  $$insert into public.audit_logs (actor_id, action) values ('adadadad-0000-4000-8000-000000000003', 'fake')$$,
  '42501', null, '[거부] 관리자도 audit_logs 직접 insert 불가');
select throws_ok(
  $$delete from public.audit_logs$$,
  '42501', null, '[거부] 관리자도 audit_logs 직접 delete 불가');

reset role;

-- ---------------------------------------------------------------------------
-- 서비스 권한(postgres)도 audit_logs 수정·삭제 불가 (변경 금지 트리거)
-- ---------------------------------------------------------------------------
select throws_ok(
  $$update public.audit_logs set action = 'tampered'$$,
  '55000', 'audit_logs_immutable', '[거부] 서비스 권한 audit_logs update');
select throws_ok(
  $$delete from public.audit_logs$$,
  '55000', 'audit_logs_immutable', '[거부] 서비스 권한 audit_logs delete');

-- 정지된 관리자는 관리자 권한을 잃는다
update public.profiles set status = 'suspended'
where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"b2b2b2b2-0000-4000-8000-000000000002","role":"authenticated"}', true);

select throws_ok(
  $$select public.admin_update_profile('a1a1a1a1-0000-4000-8000-000000000001', 'suspended', null)$$,
  '42501', 'forbidden', '[거부] 정지된 admin 은 RPC 사용 불가');

reset role;

select * from finish();
rollback;
