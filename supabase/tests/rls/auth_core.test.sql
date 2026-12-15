-- =============================================================================
-- pgTAP: 20261214000100_auth_core.sql  (departments, profiles, handle_new_user)
-- 실행: supabase test db (로컬, Docker 필요)  또는  SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터가 남지 않는다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- ---------------------------------------------------------------------------
-- 고정 값
--   부서: 활성 f0f0f0f0-...-0000000000d1, 비활성 f0f0f0f0-...-0000000000d2
--   사용자: A a1a1a1a1-..., B b2b2b2b2-..., ADMIN adadadad-..., X(권한 상승 시도) e5e5e5e5-...
-- ---------------------------------------------------------------------------
insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000000d1', 'pgtap-부서-활성', true),
  ('f0f0f0f0-0000-4000-8000-0000000000d2', 'pgtap-부서-비활성', false);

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
   '{"name":"테스트관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}', '{}', now(), now()),
  -- metadata 로 role/status 상승 시도
  ('e5e5e5e5-0000-4000-8000-000000000006', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-x@example.test',
   '{"name":"상승시도","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true,"role":"admin","status":"active"}', '{}', now(), now());

-- 관리자 승격은 서비스 권한(postgres)으로 직접 (bootstrap_admin.sql 과 동일한 방식)
update public.profiles set role = 'admin', status = 'active'
where user_id = 'adadadad-0000-4000-8000-000000000003';

-- ---------------------------------------------------------------------------
-- [가입 트리거] 허용
-- ---------------------------------------------------------------------------
select is(
  (select status from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  'pending', '[허용] 정상 가입 -> profiles 생성, status=pending (AUTH-02)');
select is(
  (select role from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  'user', '[허용] 정상 가입 -> role=user');
select isnt(
  (select consent_at from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  null, '[허용] 정상 가입 -> consent_at 기록 (AUTH-05)');
select is(
  (select email from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  'pgtap-a@example.test', '[허용] 정상 가입 -> email 복사');

-- [가입 트리거] metadata 권한 상승 무시
select is(
  (select role || '/' || status from public.profiles where user_id = 'e5e5e5e5-0000-4000-8000-000000000006'),
  'user/pending', '[거부] metadata 의 role=admin, status=active 는 무시된다');

-- ---------------------------------------------------------------------------
-- [가입 트리거] 거부 (AC-01 서버 측)
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'pgtap-nodept@example.test',
            '{"name":"부서없음","consent":true}')$$,
  '22023', 'invalid_signup: department', '[거부] 부서 없이 가입 (AC-01)');

select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'pgtap-inactive@example.test',
            '{"name":"비활성부서","department_id":"f0f0f0f0-0000-4000-8000-0000000000d2","consent":true}')$$,
  '22023', 'invalid_signup: department', '[거부] 비활성 부서로 가입');

select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'pgtap-unknown@example.test',
            '{"name":"없는부서","department_id":"99999999-9999-4999-8999-999999999999","consent":true}')$$,
  '22023', 'invalid_signup: department', '[거부] 존재하지 않는 부서 id');

select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'pgtap-baduuid@example.test',
            '{"name":"형식오류","department_id":"not-a-uuid","consent":true}')$$,
  '22023', 'invalid_signup: department', '[거부] 부서 id 형식 오류');

select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'pgtap-noname@example.test',
            '{"name":"   ","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}')$$,
  '22023', 'invalid_signup: name', '[거부] 이름 공백');

select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000006', 'authenticated', 'authenticated', 'pgtap-noconsent@example.test',
            '{"name":"동의안함","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":false}')$$,
  '22023', 'invalid_signup: consent', '[거부] 동의 false (AUTH-05)');

select throws_ok(
  $$insert into auth.users (id, aud, role, email, raw_user_meta_data)
    values ('99999999-0000-4000-8000-000000000007', 'authenticated', 'authenticated', 'pgtap-strconsent@example.test',
            '{"name":"문자열동의","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":"true"}')$$,
  '22023', 'invalid_signup: consent', '[거부] 동의 값이 boolean true 가 아님');

-- ---------------------------------------------------------------------------
-- anon (가입 화면)
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is(
  (select count(*) from public.departments
   where id in ('f0f0f0f0-0000-4000-8000-0000000000d1', 'f0f0f0f0-0000-4000-8000-0000000000d2')),
  1::bigint, '[허용] anon 은 활성 부서만 조회 (비활성 숨김)');

select throws_ok(
  $$select count(*) from public.profiles$$,
  '42501', null, '[거부] anon profiles 조회');

select throws_ok(
  $$insert into public.departments (name) values ('pgtap-anon-부서')$$,
  '42501', null, '[거부] anon 부서 추가');

select throws_ok(
  $$select public.is_admin()$$,
  '42501', null, '[거부] anon 은 is_admin() 실행 권한 없음');

reset role;

-- ---------------------------------------------------------------------------
-- 일반 사용자 A (pending)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1a1a1a1-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is(
  (select count(*) from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  1::bigint, '[허용] 본인 프로필 조회');

select is(
  (select count(*) from public.profiles where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
  0::bigint, '[거부] 타인 프로필 조회 -> 0건');

select is(public.is_admin(), false, '[허용] 일반 사용자 is_admin() = false');
select is(public.is_active_user(), false, '[허용] pending 사용자 is_active_user() = false');

select lives_ok(
  $$update public.profiles set name = 'A새이름' where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '[허용] 본인 name 수정');

select throws_ok(
  $$update public.profiles set role = 'admin' where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '42501', null, '[거부] 본인 role 수정 (컬럼 권한)');

select throws_ok(
  $$update public.profiles set status = 'active' where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '42501', null, '[거부] 본인 status 수정 (컬럼 권한)');

select throws_ok(
  $$update public.profiles set email = 'x@example.test' where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '42501', null, '[거부] 본인 email 수정 (컬럼 권한)');

select throws_ok(
  $$update public.profiles set department_id = 'f0f0f0f0-0000-4000-8000-0000000000d2'
    where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '22023', 'invalid_department', '[거부] 비활성 부서로 변경');

-- 타인 행 수정 시도: 오류 없이 0행 (아래에서 postgres 로 값 불변 확인)
update public.profiles set name = 'A가바꿈' where user_id = 'b2b2b2b2-0000-4000-8000-000000000002';

select throws_ok(
  $$insert into public.profiles (user_id, name, email, department_id, consent_at)
    values ('a1a1a1a1-0000-4000-8000-000000000001', 'x', 'x@example.test', 'f0f0f0f0-0000-4000-8000-0000000000d1', now())$$,
  '42501', null, '[거부] profiles 직접 insert');

select throws_ok(
  $$delete from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '42501', null, '[거부] profiles 직접 delete');

select is(
  (select count(*) from public.departments
   where id in ('f0f0f0f0-0000-4000-8000-0000000000d1', 'f0f0f0f0-0000-4000-8000-0000000000d2')),
  1::bigint, '[허용] 일반 사용자는 활성 부서만 조회');

select throws_ok(
  $$insert into public.departments (name) values ('pgtap-user-부서')$$,
  '42501', null, '[거부] 일반 사용자 부서 추가 (RLS)');

update public.departments set name = 'pgtap-바뀜' where id = 'f0f0f0f0-0000-4000-8000-0000000000d1';

reset role;

select is(
  (select name from public.profiles where user_id = 'b2b2b2b2-0000-4000-8000-000000000002'),
  '테스트B', '[거부] A 가 B 프로필 수정 -> 변경 0행');
select is(
  (select name from public.profiles where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'),
  'A새이름', '[허용] A 본인 name 수정 반영');
select is(
  (select name from public.departments where id = 'f0f0f0f0-0000-4000-8000-0000000000d1'),
  'pgtap-부서-활성', '[거부] 일반 사용자 부서 수정 -> 변경 0행');

-- ---------------------------------------------------------------------------
-- 관리자
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"adadadad-0000-4000-8000-000000000003","role":"authenticated"}', true);

select is(public.is_admin(), true, '[허용] 관리자 is_admin() = true');

select is(
  (select count(*) from public.profiles where user_id in (
    'a1a1a1a1-0000-4000-8000-000000000001', 'b2b2b2b2-0000-4000-8000-000000000002')),
  2::bigint, '[허용] 관리자는 타인 프로필 조회');

select is(
  (select count(*) from public.departments
   where id in ('f0f0f0f0-0000-4000-8000-0000000000d1', 'f0f0f0f0-0000-4000-8000-0000000000d2')),
  2::bigint, '[허용] 관리자는 비활성 부서도 조회');

select lives_ok(
  $$insert into public.departments (name) values ('pgtap-admin-부서')$$,
  '[허용] 관리자 부서 추가');

select lives_ok(
  $$update public.departments set active = true where id = 'f0f0f0f0-0000-4000-8000-0000000000d2'$$,
  '[허용] 관리자 부서 활성화');

select throws_ok(
  $$update public.profiles set role = 'admin' where user_id = 'a1a1a1a1-0000-4000-8000-000000000001'$$,
  '42501', null, '[거부] 관리자도 profiles.role 직접 수정 불가 (RPC 로만)');

select throws_ok(
  $$delete from public.departments where id = 'f0f0f0f0-0000-4000-8000-0000000000d2'$$,
  '42501', null, '[거부] 부서 삭제 (비활성화만 허용)');

reset role;

select * from finish();
rollback;
