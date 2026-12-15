-- =============================================================================
-- pgTAP: 20261214000400_artifacts.sql
--   artifacts 권한·RLS(계약 #20·#23), project_step_states(계약 #19), 재계산 트리거(status·grade 표),
--   updated_at 규칙(승인만 바뀌면 그대로), 식별 컬럼 변경 금지
-- 실행: supabase test db (로컬, Docker 필요) 또는 SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터가 남지 않는다.
-- created_at/updated_at 은 clock_timestamp 기본값이라 같은 트랜잭션 안에서도 문장 순서대로 증가한다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- M3b-T3(20261214001000) 이후: 승인 컬럼 직접 쓰기는 승인 RPC 가 켠 app.approving = 'on' 일 때만 허용된다.
-- 이 파일은 승인된 fixture 를 postgres(SQL Editor 와 같은 의도적 운영 행위)로 직접 넣으므로 트랜잭션 전체에서 켠다.
-- (트랜잭션 로컬 설정이라 rollback 과 함께 사라진다. 가드 자체의 거부 단정은 artifact_guard.test.sql 이 한다.)
select set_config('app.approving', 'on', true);

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000002d1', 'pgtap-m2-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-0000000002a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2-a@example.test',
   '{"name":"M2A","department_id":"f0f0f0f0-0000-4000-8000-0000000002d1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-0000000002b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2-b@example.test',
   '{"name":"M2B","department_id":"f0f0f0f0-0000-4000-8000-0000000002d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-0000000002ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2-admin@example.test',
   '{"name":"M2관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000002d1","consent":true}', '{}', now(), now()),
  ('c3c3c3c3-0000-4000-8000-0000000002c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2-pending@example.test',
   '{"name":"M2대기","department_id":"f0f0f0f0-0000-4000-8000-0000000002d1","consent":true}', '{}', now(), now());

update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-0000000002a1', 'b2b2b2b2-0000-4000-8000-0000000002b2');
update public.profiles set role = 'admin', status = 'active'
 where user_id = 'adadadad-0000-4000-8000-0000000002ad';

-- PA: A 의 작업(분석까지), PB: B 의 작업, PC: A 의 작업(판정 HOLD -> closed), PD: A 의 삭제된 작업
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-0000000002aa', 'a1a1a1a1-0000-4000-8000-0000000002a1', 'M2 A 작업'),
  ('22222222-0000-4000-8000-0000000002bb', 'b2b2b2b2-0000-4000-8000-0000000002b2', 'M2 B 작업'),
  ('33333333-0000-4000-8000-0000000002cc', 'a1a1a1a1-0000-4000-8000-0000000002a1', 'M2 A 판정 작업'),
  ('44444444-0000-4000-8000-0000000002dd', 'a1a1a1a1-0000-4000-8000-0000000002a1', 'M2 A 삭제 작업');

-- ---------------------------------------------------------------------------
-- 서비스 권한: 제약
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into public.artifacts (project_id, stage, payload) values ('11111111-0000-4000-8000-0000000002aa', 'bogus', '{}')$$,
  '23514', null, '[거부] stage 허용 값 외');
select throws_ok(
  $$insert into public.artifacts (project_id, stage, payload) values ('11111111-0000-4000-8000-0000000002aa', 'input', '[]')$$,
  '23514', null, '[거부] payload 가 객체가 아님');
select throws_ok(
  $$insert into public.artifacts (project_id, stage, version, payload) values ('11111111-0000-4000-8000-0000000002aa', 'input', 0, '{}')$$,
  '23514', null, '[거부] version 0');
select throws_ok(
  $$insert into public.artifacts (project_id, stage, payload, approved_at) values ('11111111-0000-4000-8000-0000000002aa', 'input', '{}', now())$$,
  '23514', null, '[거부] input 은 승인 불가');

insert into public.artifacts (id, project_id, stage, version, payload) values
  ('aaaa0001-0000-4000-8000-000000000001', '11111111-0000-4000-8000-0000000002aa', 'input', 1,
   '{"problem":"수기 집계","goal":null,"doc_ids":[]}');
select throws_ok(
  $$insert into public.artifacts (project_id, stage, version, payload) values ('11111111-0000-4000-8000-0000000002aa', 'input', 1, '{}')$$,
  '23505', null, '[거부] (project_id, stage, version) 중복');

select is((select status from public.projects where id = '11111111-0000-4000-8000-0000000002aa'),
  'draft', '[재계산] 입력만 있으면 draft');

insert into public.artifacts (id, project_id, stage, version, payload) values
  ('aaaa0002-0000-4000-8000-000000000002', '11111111-0000-4000-8000-0000000002aa', 'analysis', 1,
   '{"fixture":true,"as_is":["a"],"problems":["b"],"goals":["c"],"questions":[]}');
select is((select status from public.projects where id = '11111111-0000-4000-8000-0000000002aa'),
  'draft', '[재계산] 미승인 분석 -> draft');

-- B 작업 입력, 삭제 작업 입력
insert into public.artifacts (project_id, stage, version, payload) values
  ('22222222-0000-4000-8000-0000000002bb', 'input', 1, '{"problem":"B 문제","goal":null,"doc_ids":[]}'),
  ('44444444-0000-4000-8000-0000000002dd', 'input', 1, '{"problem":"삭제될 작업","goal":null,"doc_ids":[]}');
update public.projects set deleted_at = now() where id = '44444444-0000-4000-8000-0000000002dd';

-- 식별 컬럼 변경 금지
select throws_ok(
  $$update public.artifacts set stage = 'prd' where id = 'aaaa0002-0000-4000-8000-000000000002'$$,
  '55000', 'artifact_immutable_column', '[거부] stage 변경 (서비스 권한 포함)');
select throws_ok(
  $$update public.artifacts set version = 9 where id = 'aaaa0002-0000-4000-8000-000000000002'$$,
  '55000', 'artifact_immutable_column', '[거부] version 변경');

-- ---------------------------------------------------------------------------
-- anon
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select count(*) from public.artifacts$$, '42501', null, '[거부] anon artifacts 조회');
select throws_ok($$select * from public.project_step_states('11111111-0000-4000-8000-0000000002aa')$$,
  '42501', null, '[거부] anon project_step_states 실행');
reset role;

-- ---------------------------------------------------------------------------
-- 사용자 A (active)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000002a1","role":"authenticated"}', true);

select is((select count(*) from public.artifacts where project_id = '11111111-0000-4000-8000-0000000002aa'),
  2::bigint, '[허용] A 본인 작업 artifacts 조회 (#20)');
select is((select count(*) from public.artifacts where project_id = '22222222-0000-4000-8000-0000000002bb'),
  0::bigint, '[거부] A 가 B 작업 artifacts 조회 -> 0건 (AC-08)');
select is((select count(*) from public.artifacts where project_id = '44444444-0000-4000-8000-0000000002dd'),
  0::bigint, '[거부] 삭제된 본인 작업 artifacts 는 보이지 않음');

select throws_ok(
  $$insert into public.artifacts (project_id, stage, version, payload) values ('11111111-0000-4000-8000-0000000002aa', 'analysis', 2, '{}')$$,
  '42501', null, '[거부] A 가 analysis 직접 insert (#23)');
select throws_ok(
  $$update public.artifacts set approved_at = now() where id = 'aaaa0002-0000-4000-8000-000000000002'$$,
  '42501', null, '[거부] A 가 approved_at 직접 update (#23)');
select throws_ok(
  $$delete from public.artifacts where id = 'aaaa0001-0000-4000-8000-000000000001'$$,
  '42501', null, '[거부] A 가 artifacts 직접 delete (#23)');
select throws_ok($$select public.recompute_project_status('11111111-0000-4000-8000-0000000002aa')$$,
  '42501', null, '[거부] recompute_project_status 는 API 역할이 실행할 수 없음');

select is((select count(*) from public.project_step_states('11111111-0000-4000-8000-0000000002aa')),
  5::bigint, '[허용] project_step_states 는 항상 5행');
select results_eq(
  $$select step, state, lock_reason from public.project_step_states('11111111-0000-4000-8000-0000000002aa') order by step$$,
  $$values (1, 'done', null::text), (2, 'current', null), (3, 'locked', 'need_approval_1'),
           (4, 'locked', 'need_approval_2'), (5, 'locked', 'need_approval_3')$$,
  '[AC-04] 분석 미승인: STEP 2 current, STEP 3 locked(need_approval_1)');
select is(
  (select artifact_id from public.project_step_states('11111111-0000-4000-8000-0000000002aa') where step = 2),
  'aaaa0002-0000-4000-8000-000000000002'::uuid, 'STEP 2 artifact_id = 최신 analysis');

select throws_ok($$select * from public.project_step_states('22222222-0000-4000-8000-0000000002bb')$$,
  'P0002', 'not_found', '[거부] A 가 B 작업 단계 상태 -> not_found (AC-08)');
select throws_ok($$select * from public.project_step_states('44444444-0000-4000-8000-0000000002dd')$$,
  'P0002', 'not_found', '[거부] 삭제된 작업 단계 상태 -> not_found');
select throws_ok($$select * from public.project_step_states('99999999-0000-4000-8000-000000000099')$$,
  'P0002', 'not_found', '[거부] 없는 작업 -> not_found');
-- 내부 계산 함수(private 스키마, PostgREST 미노출)를 authenticated 가 실행해도
-- invoker 라서 RLS 로 B 작업 결과가 보이지 않아야 한다.
select is(
  (select count(*) from private.step_states('22222222-0000-4000-8000-0000000002bb') where o_artifact_id is not null),
  0::bigint, '[거부] 내부 계산 함수도 invoker 라 B 작업 artifacts 를 읽지 못함');
reset role;

-- ---------------------------------------------------------------------------
-- pending 사용자
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-0000000002c3","role":"authenticated"}', true);
select throws_ok($$select * from public.project_step_states('11111111-0000-4000-8000-0000000002aa')$$,
  '42501', 'forbidden', '[거부] pending 사용자 project_step_states -> forbidden');
select is((select count(*) from public.artifacts), 0::bigint, '[거부] pending 사용자 artifacts 조회 0건');
reset role;

-- ---------------------------------------------------------------------------
-- 관리자: 직접 읽기 없음 (M4 C1·P12·SEC-F-13 — 열람은 감사 RPC admin_view_project 로만)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000002ad","role":"authenticated"}', true);
select is((select count(*) from public.artifacts where project_id = '22222222-0000-4000-8000-0000000002bb'),
  0::bigint, '[거부] 관리자 타인 작업 artifacts 직접 조회 0건 (M4)');
select throws_ok($$select * from public.project_step_states('22222222-0000-4000-8000-0000000002bb')$$,
  'P0002', 'not_found', '[거부] 관리자 타인 작업 단계 상태 -> not_found (M4, invoker + RLS)');
select throws_ok(
  $$insert into public.artifacts (project_id, stage, payload) values ('22222222-0000-4000-8000-0000000002bb', 'analysis', '{}')$$,
  '42501', null, '[거부] 관리자 artifacts 직접 insert (#23)');
reset role;

-- ---------------------------------------------------------------------------
-- 재계산·updated_at 규칙 (서비스 권한)
-- ---------------------------------------------------------------------------
create temp table _m2_before on commit drop as
  select updated_at from public.artifacts where id = 'aaaa0002-0000-4000-8000-000000000002';
select pg_sleep(0.01);
update public.artifacts set approved_at = now(), approved_by = 'a1a1a1a1-0000-4000-8000-0000000002a1'
 where id = 'aaaa0002-0000-4000-8000-000000000002';
select is((select status from public.projects where id = '11111111-0000-4000-8000-0000000002aa'),
  'analyzed', '[재계산] 분석 승인 -> analyzed');
select is((select a.updated_at = b.updated_at from public.artifacts a, _m2_before b
            where a.id = 'aaaa0002-0000-4000-8000-000000000002'),
  true, 'updated_at 은 승인만 바뀌면 그대로');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000002a1","role":"authenticated"}', true);
select results_eq(
  $$select step, state, lock_reason from public.project_step_states('11111111-0000-4000-8000-0000000002aa') where step in (2, 3) order by step$$,
  $$values (2, 'done', null::text), (3, 'current', null)$$,
  '[AC-04] 승인 ① 후 STEP 2 done, STEP 3 current');
reset role;

-- 판정·PRD
select pg_sleep(0.01);
insert into public.artifacts (id, project_id, stage, version, payload, approved_at) values
  ('aaaa0003-0000-4000-8000-000000000003', '11111111-0000-4000-8000-0000000002aa', 'assessment', 1, '{"grade":"B"}', now());
select is((select status || '/' || coalesce(grade, '-') from public.projects where id = '11111111-0000-4000-8000-0000000002aa'),
  'judged/B', '[재계산] 판정 승인 -> judged, grade B');
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload, approved_at) values
  ('11111111-0000-4000-8000-0000000002aa', 'prd', 1, '{"markdown":"# PRD"}', now());
select is((select status || '/' || coalesce(grade, '-') from public.projects where id = '11111111-0000-4000-8000-0000000002aa'),
  'prd_final/B', '[재계산] PRD 승인 -> prd_final');
select is((select o_state from private.step_states('11111111-0000-4000-8000-0000000002aa') where o_step = 5),
  'current', 'STEP 5 는 승인 ③ 후 current');

-- 입력을 그 자리에서 고침 -> 분석 stale -> 뒤 단계 잠김, 상태 draft
select pg_sleep(0.01);
update public.artifacts set payload = '{"problem":"수기 집계 (수정)","goal":null,"doc_ids":[]}'
 where id = 'aaaa0001-0000-4000-8000-000000000001';
select results_eq(
  $$select o_step, o_state, o_lock_reason from private.step_states('11111111-0000-4000-8000-0000000002aa') order by o_step$$,
  $$values (1, 'done', null::text), (2, 'stale', null), (3, 'locked', 'need_approval_1'),
           (4, 'locked', 'need_approval_2'), (5, 'locked', 'need_approval_3')$$,
  '[stale] 앞 단계 수정 -> STEP 2 stale, STEP 3~5 locked');
select is((select status || '/' || coalesce(grade, '-') from public.projects where id = '11111111-0000-4000-8000-0000000002aa'),
  'draft/-', '[재계산] stale 이면 draft, grade null');

-- 문제점이 빈 입력 -> STEP 2 need_input
update public.artifacts set payload = '{"problem":"   ","goal":null,"doc_ids":[]}'
 where id = 'aaaa0001-0000-4000-8000-000000000001';
select is((select o_lock_reason from private.step_states('11111111-0000-4000-8000-0000000002aa') where o_step = 2),
  'need_input', '[잠금] 문제점 공백 -> STEP 2 locked(need_input)');

-- PC: 판정 HOLD -> closed, STEP 4 grade_not_eligible
insert into public.artifacts (project_id, stage, version, payload) values
  ('33333333-0000-4000-8000-0000000002cc', 'input', 1, '{"problem":"판정 테스트","goal":null,"doc_ids":[]}');
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload, approved_at) values
  ('33333333-0000-4000-8000-0000000002cc', 'analysis', 1, '{}', now());
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload, approved_at) values
  ('33333333-0000-4000-8000-0000000002cc', 'assessment', 1, '{"grade":"HOLD"}', now());
select is((select status || '/' || coalesce(grade, '-') from public.projects where id = '33333333-0000-4000-8000-0000000002cc'),
  'closed/HOLD', '[재계산] 판정 HOLD 승인 -> closed');
select is((select o_lock_reason from private.step_states('33333333-0000-4000-8000-0000000002cc') where o_step = 4),
  'grade_not_eligible', '[잠금] grade HOLD -> STEP 4 grade_not_eligible');

-- 삭제된 작업은 재계산이 건드리지 않음 (가드 트리거와 충돌 없음)
select lives_ok(
  $$insert into public.artifacts (project_id, stage, version, payload, approved_at) values ('44444444-0000-4000-8000-0000000002dd', 'analysis', 1, '{}', now())$$,
  '[허용] 삭제된 작업에 서비스 역할 쓰기 -> 오류 없음(상태 재계산은 건너뜀)');
select is((select status from public.projects where id = '44444444-0000-4000-8000-0000000002dd'),
  'draft', '삭제된 작업 status 는 그대로');

-- 권한 메타데이터
select is(has_table_privilege('authenticated', 'public.artifacts', 'insert'), false, 'authenticated artifacts insert 권한 없음');
select is(has_table_privilege('authenticated', 'public.artifacts', 'update'), false, 'authenticated artifacts update 권한 없음');
select is(has_table_privilege('authenticated', 'public.artifacts', 'delete'), false, 'authenticated artifacts delete 권한 없음');
select is(has_table_privilege('anon', 'public.artifacts', 'select'), false, 'anon artifacts select 권한 없음');
select is((select relrowsecurity from pg_class where oid = 'public.artifacts'::regclass), true, 'artifacts RLS 켜짐');
select is(has_function_privilege('authenticated', 'public.recompute_project_status(uuid)', 'execute'), false,
  'recompute_project_status EXECUTE: authenticated 없음');
select is(has_function_privilege('anon', 'public.project_step_states(uuid)', 'execute'), false,
  'project_step_states EXECUTE: anon 없음');
select is((select prosecdef from pg_proc where oid = 'public.project_step_states(uuid)'::regprocedure), false,
  'project_step_states 는 security invoker');
select ok((select array_to_string(proconfig, ',') like '%search_path=""%' from pg_proc
            where oid = 'public.recompute_project_status(uuid)'::regprocedure),
  'recompute_project_status search_path 고정');

select * from finish();
rollback;
