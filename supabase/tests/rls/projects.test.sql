-- =============================================================================
-- pgTAP: 20261214000300_projects.sql  (AC-08, AC-02 서버 강제)
-- 실행: supabase test db (로컬, Docker 필요)  또는  SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터가 남지 않는다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000000d1', 'pgtap-부서-활성', true);

-- A, B: active / P: pending / S: suspended / ADMIN: admin active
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
  ('c3c3c3c3-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-pending@example.test',
   '{"name":"테스트대기","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}', '{}', now(), now()),
  ('d4d4d4d4-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-suspended@example.test',
   '{"name":"테스트정지","department_id":"f0f0f0f0-0000-4000-8000-0000000000d1","consent":true}', '{}', now(), now());

update public.profiles set status = 'active'
where user_id in ('a1a1a1a1-0000-4000-8000-000000000001', 'b2b2b2b2-0000-4000-8000-000000000002');
update public.profiles set role = 'admin', status = 'active'
where user_id = 'adadadad-0000-4000-8000-000000000003';
update public.profiles set status = 'suspended'
where user_id = 'd4d4d4d4-0000-4000-8000-000000000005';

-- 고정 프로젝트 (서비스 권한으로 생성)
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-00000000000a', 'a1a1a1a1-0000-4000-8000-000000000001', 'A의 작업'),
  ('22222222-0000-4000-8000-00000000000b', 'b2b2b2b2-0000-4000-8000-000000000002', 'B의 작업'),
  ('33333333-0000-4000-8000-00000000000c', 'c3c3c3c3-0000-4000-8000-000000000004', 'P의 작업'),
  ('44444444-0000-4000-8000-00000000000d', 'd4d4d4d4-0000-4000-8000-000000000005', 'S의 작업');

-- ---------------------------------------------------------------------------
-- 제약 (서비스 권한)
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into public.projects (owner_id, task_name, status) values ('a1a1a1a1-0000-4000-8000-000000000001', 'x', 'bogus')$$,
  '23514', null, '[거부] status 허용 값 외 (WS-04)');
select throws_ok(
  $$insert into public.projects (owner_id, task_name, grade) values ('a1a1a1a1-0000-4000-8000-000000000001', 'x', 'E')$$,
  '23514', null, '[거부] grade 허용 값 외');
select throws_ok(
  $$insert into public.projects (owner_id, task_name) values ('a1a1a1a1-0000-4000-8000-000000000001', '   ')$$,
  '23514', null, '[거부] task_name 공백');

-- ---------------------------------------------------------------------------
-- anon
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select count(*) from public.projects$$, '42501', null, '[거부] anon projects 조회');
reset role;

-- ---------------------------------------------------------------------------
-- 사용자 A (active)  — AC-08
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a1a1a1a1-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is(
  (select count(*) from public.projects where id = '22222222-0000-4000-8000-00000000000b'),
  0::bigint, '[거부] A 가 B 작업 조회 -> 0건 (AC-08)');
select is(
  (select count(*) from public.projects where owner_id <> 'a1a1a1a1-0000-4000-8000-000000000001'),
  0::bigint, '[거부] A 에게 타인 작업이 하나도 보이지 않음');
select is(
  (select count(*) from public.projects where id = '11111111-0000-4000-8000-00000000000a'),
  1::bigint, '[허용] A 본인 작업 조회');

select lives_ok(
  $$insert into public.projects (task_name) values ('A 새 작업')$$,
  '[허용] A 본인 작업 생성 (owner_id 기본값 auth.uid())');
select is(
  (select count(*) from public.projects where task_name = 'A 새 작업'
     and owner_id = 'a1a1a1a1-0000-4000-8000-000000000001' and status = 'draft'),
  1::bigint, '[허용] 생성 행 owner_id = A, status = draft');

select throws_ok(
  $$insert into public.projects (owner_id, task_name) values ('b2b2b2b2-0000-4000-8000-000000000002', 'B 명의 위조')$$,
  '42501', null, '[거부] A 가 B owner_id 로 생성 (AC-08)');
select throws_ok(
  $$insert into public.projects (task_name, grade) values ('등급 직접 지정', 'A')$$,
  '42501', null, '[거부] grade 직접 지정 생성 (컬럼 권한)');

select lives_ok(
  $$update public.projects set task_name = 'A 작업 수정' where id = '11111111-0000-4000-8000-00000000000a'$$,
  '[허용] A 본인 작업 이름 수정');
select throws_ok(
  $$update public.projects set grade = 'A' where id = '11111111-0000-4000-8000-00000000000a'$$,
  '42501', null, '[거부] 본인 작업 grade 직접 수정 (컬럼 권한)');
select throws_ok(
  $$update public.projects set status = 'prd_final' where id = '11111111-0000-4000-8000-00000000000a'$$,
  '42501', null, '[거부] 본인 작업 status 직접 수정 (컬럼 권한)');
select throws_ok(
  $$update public.projects set owner_id = 'b2b2b2b2-0000-4000-8000-000000000002' where id = '11111111-0000-4000-8000-00000000000a'$$,
  '42501', null, '[거부] 본인 작업 owner_id 변경 (컬럼 권한)');

-- 타인 작업 수정·삭제 시도: 오류 없이 0행 (아래에서 값 불변 확인)
update public.projects set task_name = 'A가 바꿈' where id = '22222222-0000-4000-8000-00000000000b';
delete from public.projects where id = '22222222-0000-4000-8000-00000000000b';
-- 본인 작업도 하드 삭제 불가 (정책 없음)
delete from public.projects where id = '11111111-0000-4000-8000-00000000000a';

select lives_ok(
  $$update public.projects set deleted_at = now() where id = '11111111-0000-4000-8000-00000000000a'$$,
  '[허용] 본인 작업 소프트 삭제');

reset role;

select is(
  (select task_name from public.projects where id = '22222222-0000-4000-8000-00000000000b'),
  'B의 작업', '[거부] A 가 B 작업 수정 -> 0행 (AC-08)');
select is(
  (select count(*) from public.projects where id in (
     '11111111-0000-4000-8000-00000000000a', '22222222-0000-4000-8000-00000000000b')),
  2::bigint, '[거부] delete 는 정책 없음 -> 본인·타인 작업 모두 남아 있음');
select isnt(
  (select deleted_at from public.projects where id = '11111111-0000-4000-8000-00000000000a'),
  null, '[허용] 소프트 삭제 deleted_at 기록');

-- ---------------------------------------------------------------------------
-- pending 사용자 P — AC-02 서버 강제
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"c3c3c3c3-0000-4000-8000-000000000004","role":"authenticated"}', true);

select is(
  (select count(*) from public.projects where id = '33333333-0000-4000-8000-00000000000c'),
  0::bigint, '[거부] pending 사용자는 본인 작업도 조회 불가 (AC-02)');
select throws_ok(
  $$insert into public.projects (task_name) values ('대기 중 생성')$$,
  '42501', null, '[거부] pending 사용자 작업 생성 (AC-02)');
update public.projects set task_name = 'P가 바꿈' where id = '33333333-0000-4000-8000-00000000000c';

reset role;

select is(
  (select task_name from public.projects where id = '33333333-0000-4000-8000-00000000000c'),
  'P의 작업', '[거부] pending 사용자 본인 작업 수정 -> 0행');

-- ---------------------------------------------------------------------------
-- suspended 사용자 S
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"d4d4d4d4-0000-4000-8000-000000000005","role":"authenticated"}', true);

select is(
  (select count(*) from public.projects where id = '44444444-0000-4000-8000-00000000000d'),
  0::bigint, '[거부] 정지 사용자 본인 작업 조회 불가');
select throws_ok(
  $$insert into public.projects (task_name) values ('정지 중 생성')$$,
  '42501', null, '[거부] 정지 사용자 작업 생성');

reset role;

-- ---------------------------------------------------------------------------
-- 관리자: 읽기만
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"adadadad-0000-4000-8000-000000000003","role":"authenticated"}', true);

select is(
  (select count(*) from public.projects where id in (
     '11111111-0000-4000-8000-00000000000a', '22222222-0000-4000-8000-00000000000b',
     '33333333-0000-4000-8000-00000000000c', '44444444-0000-4000-8000-00000000000d')),
  0::bigint, '[거부] 관리자도 타인 작업 직접 조회 0건 (M4 C1·P12·SEC-F-13: 열람은 admin_view_project 로만)');
select throws_ok(
  $$insert into public.projects (owner_id, task_name) values ('b2b2b2b2-0000-4000-8000-000000000002', '관리자가 B 명의로')$$,
  '42501', null, '[거부] 관리자가 타인 명의 작업 생성');
update public.projects set task_name = '관리자가 바꿈' where id = '22222222-0000-4000-8000-00000000000b';

reset role;

select is(
  (select task_name from public.projects where id = '22222222-0000-4000-8000-00000000000b'),
  'B의 작업', '[거부] 관리자 작업 수정 -> 0행 (읽기 전용)');

select * from finish();
rollback;
