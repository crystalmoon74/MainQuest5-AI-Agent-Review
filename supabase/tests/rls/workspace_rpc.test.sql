-- =============================================================================
-- pgTAP: 20261214000500_workspace_rpc.sql
--   save_input(#21) 검증·버전 규칙, approve_artifact(#22) 검사 순서·멱등, duplicate_project(#18),
--   소프트 삭제 가드(#17: now() 강제·되살리기 금지·삭제 감사), 함수 권한·search_path
-- 실행: supabase test db (로컬, Docker 필요) 또는 SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터가 남지 않는다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000005d1', 'pgtap-m2rpc-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-0000000005a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2rpc-a@example.test',
   '{"name":"RPC A","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-0000000005b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2rpc-b@example.test',
   '{"name":"RPC B","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-0000000005ad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2rpc-admin@example.test',
   '{"name":"RPC 관리자","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now()),
  ('c3c3c3c3-0000-4000-8000-0000000005c3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-m2rpc-pending@example.test',
   '{"name":"RPC 대기","department_id":"f0f0f0f0-0000-4000-8000-0000000005d1","consent":true}', '{}', now(), now());

update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-0000000005a1', 'b2b2b2b2-0000-4000-8000-0000000005b2');
update public.profiles set role = 'admin', status = 'active'
 where user_id = 'adadadad-0000-4000-8000-0000000005ad';

-- P1: A 의 저장 테스트 작업, P2: A 의 승인 테스트 작업(fixture 와 같은 형태), P3: B 의 작업
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-0000000005aa', 'a1a1a1a1-0000-4000-8000-0000000005a1', 'RPC 저장 작업'),
  ('22222222-0000-4000-8000-0000000005aa', 'a1a1a1a1-0000-4000-8000-0000000005a1', 'RPC 승인 작업'),
  ('33333333-0000-4000-8000-0000000005bb', 'b2b2b2b2-0000-4000-8000-0000000005b2', 'RPC B 작업');

insert into public.artifacts (id, project_id, stage, version, payload) values
  ('bbbb0001-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000005aa', 'input', 1,
   '{"problem":"승인 테스트 문제","goal":null,"doc_ids":[]}');
select pg_sleep(0.01);
insert into public.artifacts (id, project_id, stage, version, payload) values
  ('bbbb0002-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000005aa', 'analysis', 1,
   '{"fixture":true,"as_is":[],"problems":[],"goals":[],"questions":[]}');

-- ---------------------------------------------------------------------------
-- 함수 권한·설정
-- ---------------------------------------------------------------------------
select is(has_function_privilege('anon', 'public.save_input(uuid,text,jsonb)', 'execute'), false, 'save_input: anon EXECUTE 없음');
select is(has_function_privilege('anon', 'public.approve_artifact(uuid)', 'execute'), false, 'approve_artifact: anon EXECUTE 없음');
select is(has_function_privilege('anon', 'public.duplicate_project(uuid)', 'execute'), false, 'duplicate_project: anon EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.save_input(uuid,text,jsonb)', 'execute'), true, 'save_input: authenticated EXECUTE');
select is(has_function_privilege('authenticated', 'public.projects_guard_update()', 'execute'), false, '가드 트리거 함수: authenticated EXECUTE 없음');
select ok((select bool_and(p.prosecdef and array_to_string(p.proconfig, ',') like '%search_path=""%')
             from pg_proc p
            where p.oid in ('public.save_input(uuid,text,jsonb)'::regprocedure,
                            'public.approve_artifact(uuid)'::regprocedure,
                            'public.duplicate_project(uuid)'::regprocedure,
                            'public.projects_guard_update()'::regprocedure)),
  'definer 함수 4개 모두 security definer + search_path 고정');

-- ---------------------------------------------------------------------------
-- pending: 모든 RPC forbidden
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-0000000005c3","role":"authenticated"}', true);
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"x"}')$$,
  '42501', 'forbidden', '[거부] pending save_input');
select throws_ok($$select public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')$$,
  '42501', 'forbidden', '[거부] pending approve_artifact (AC04-05)');
select throws_ok($$select public.duplicate_project('11111111-0000-4000-8000-0000000005aa')$$,
  '42501', 'forbidden', '[거부] pending duplicate_project');
reset role;

-- ---------------------------------------------------------------------------
-- B: A 작업에 대한 모든 RPC not_found (AC-08)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-0000000005b2","role":"authenticated"}', true);
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"B가 씀"}')$$,
  'P0002', 'not_found', '[거부] B 가 A 작업 save_input');
select throws_ok($$select public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')$$,
  'P0002', 'not_found', '[거부] B 가 A 분석 승인 (AC04-03)');
select throws_ok($$select public.duplicate_project('22222222-0000-4000-8000-0000000005aa')$$,
  'P0002', 'not_found', '[거부] B 가 A 작업 복제');
reset role;

-- 관리자도 타인 작업에 쓰기 불가
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-0000000005ad","role":"authenticated"}', true);
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"관리자"}')$$,
  'P0002', 'not_found', '[거부] 관리자 타인 작업 save_input');
select throws_ok($$select public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')$$,
  'P0002', 'not_found', '[거부] 관리자 타인 작업 승인');
reset role;

select is((select approved_at from public.artifacts where id = 'bbbb0002-0000-4000-8000-000000000002'),
  null, '거부된 승인 시도 후에도 미승인');

-- ---------------------------------------------------------------------------
-- A: save_input 검증
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);

select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"x","extra":1}')$$,
  '22023', 'invalid_payload', '[거부] 허용 외 키');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"goal":"x"}')$$,
  '22023', 'invalid_payload', '[거부] problem 없음');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":1}')$$,
  '22023', 'invalid_payload', '[거부] problem 타입');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"x","goal":[1]}')$$,
  '22023', 'invalid_payload', '[거부] goal 타입');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"x","doc_ids":["d1"]}')$$,
  '22023', 'invalid_payload', '[거부] doc_ids 비어 있지 않음 (M2 업로드 없음)');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '[]')$$,
  '22023', 'invalid_payload', '[거부] payload 배열');
select throws_ok(
  format($f$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, %L::jsonb)$f$,
         jsonb_build_object('problem', repeat('가', 20001))::text),
  '22023', 'payload_too_long', '[거부] problem 20,001자');
select throws_ok(
  format($f$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, %L::jsonb)$f$,
         jsonb_build_object('problem', 'x', 'goal', repeat('a', 5001))::text),
  '22023', 'payload_too_long', '[거부] goal 5,001자');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', '   ', '{"problem":"x"}')$$,
  '22023', 'invalid_task_name', '[거부] 업무명 공백');
select throws_ok(
  format($f$select public.save_input('11111111-0000-4000-8000-0000000005aa', %L, '{"problem":"x"}')$f$, repeat('a', 201)),
  '22023', 'invalid_task_name', '[거부] 업무명 201자');
select throws_ok($$select public.save_input('99999999-0000-4000-8000-000000000099', null, '{"problem":"x"}')$$,
  'P0002', 'not_found', '[거부] 없는 작업');
select lives_ok(
  format($f$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, %L::jsonb)$f$,
         jsonb_build_object('problem', repeat('가', 20000), 'goal', repeat('a', 5000))::text),
  '[허용] 경계값 problem 20,000자 / goal 5,000자');

-- 버전 규칙
select is((select (public.save_input('11111111-0000-4000-8000-0000000005aa', '  RPC 저장 작업(수정)  ',
                    '{"problem":"첫 문제","goal":null,"doc_ids":[]}')).version),
  1, '[허용] 하위 결과 없음 -> version 1 유지');
select is((select (public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":"두 번째 문제"}')).version),
  1, '[AC07-02] 연속 저장 -> version 1 유지');
select is((select count(*) from public.artifacts where project_id = '11111111-0000-4000-8000-0000000005aa'),
  1::bigint, '[AC07-02] input 행 1개');
select is((select payload from public.artifacts where project_id = '11111111-0000-4000-8000-0000000005aa'),
  '{"problem":"두 번째 문제","goal":null,"doc_ids":[]}'::jsonb, 'payload 정규화 (goal null, doc_ids [])');
select is((select task_name from public.projects where id = '11111111-0000-4000-8000-0000000005aa'),
  'RPC 저장 작업(수정)', 'p_task_name 으로 업무명 갱신(앞뒤 공백 제거)');
select is((select o_state from private.step_states('11111111-0000-4000-8000-0000000005aa') where o_step = 1),
  'done', 'STEP 1 done (문제점 입력)');

-- 빈 문제점도 저장 가능(작성 중), done 아님
select lives_ok($$select public.save_input('11111111-0000-4000-8000-0000000005aa', null, '{"problem":""}')$$,
  '[허용] 빈 문제점 저장');
select is((select o_state || '/' || coalesce((select o_lock_reason from private.step_states('11111111-0000-4000-8000-0000000005aa') where o_step = 2), '-')
             from private.step_states('11111111-0000-4000-8000-0000000005aa') where o_step = 1),
  'current/need_input', '빈 문제점 -> STEP 1 current, STEP 2 need_input');

-- ---------------------------------------------------------------------------
-- A: approve_artifact (P2, fixture 형태)
-- ---------------------------------------------------------------------------
select results_eq(
  $$select step, state, lock_reason from public.project_step_states('22222222-0000-4000-8000-0000000005aa') where step in (2, 3) order by step$$,
  $$values (2, 'current', null::text), (3, 'locked', 'need_approval_1')$$,
  '[AC04-01] 승인 전: STEP 2 current, STEP 3 locked');
select throws_ok($$select public.approve_artifact('bbbb0001-0000-4000-8000-000000000001')$$,
  '22023', 'invalid_stage', '[AC04-02] input 승인 -> invalid_stage');
select throws_ok($$select public.approve_artifact('99999999-0000-4000-8000-000000000099')$$,
  'P0002', 'not_found', '[거부] 없는 artifact 승인');
select throws_ok($$update public.artifacts set approved_at = now() where id = 'bbbb0002-0000-4000-8000-000000000002'$$,
  '42501', null, '[AC04-04] approved_at 직접 update');

select is((select (public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')).approved_by),
  'a1a1a1a1-0000-4000-8000-0000000005a1'::uuid, '[AC04-06] 승인 ① 성공, approved_by = A');
select results_eq(
  $$select step, state from public.project_step_states('22222222-0000-4000-8000-0000000005aa') where step in (2, 3) order by step$$,
  $$values (2, 'done'), (3, 'current')$$,
  '[AC04-06] 승인 후 STEP 2 done, STEP 3 current');
select is((select status from public.projects where id = '22222222-0000-4000-8000-0000000005aa'),
  'analyzed', '[AC04-06] projects.status analyzed');
select is((select (public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')).approved_at),
  (select approved_at from public.artifacts where id = 'bbbb0002-0000-4000-8000-000000000002'),
  '[멱등] 다시 승인 -> 같은 행 그대로');

-- 승인 후 같은 내용 저장 -> 새 버전 안 만듦
select is((select (public.save_input('22222222-0000-4000-8000-0000000005aa', null, '{"problem":"승인 테스트 문제"}')).version),
  1, '같은 내용 저장은 분석이 있어도 새 버전을 만들지 않음');
select is((select state from public.project_step_states('22222222-0000-4000-8000-0000000005aa') where step = 2),
  'done', '같은 내용 저장 후 STEP 2 그대로 done');

-- 문제점 수정 -> version 2, STEP 2 stale, STEP 3 locked, status draft
select pg_sleep(0.01);
select is((select (public.save_input('22222222-0000-4000-8000-0000000005aa', null, '{"problem":"승인 테스트 문제 (수정)"}')).version),
  2, '[AC04-07] 분석 뒤 입력 수정 -> input version 2');
select results_eq(
  $$select step, state, lock_reason from public.project_step_states('22222222-0000-4000-8000-0000000005aa') where step in (2, 3) order by step$$,
  $$values (2, 'stale', null::text), (3, 'locked', 'need_approval_1')$$,
  '[AC04-07] STEP 2 stale, STEP 3 locked');
select is((select status from public.projects where id = '22222222-0000-4000-8000-0000000005aa'),
  'draft', '[AC04-07] status draft');
select is((select (public.save_input('22222222-0000-4000-8000-0000000005aa', null, '{"problem":"승인 테스트 문제 (수정2)"}')).version),
  2, '새 분석이 없으면 version 2 를 그 자리에서 고침(버전 폭증 없음)');
select throws_ok($$select public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')$$,
  '55000', 'stale', '[AC04-08] 이전 분석 다시 승인 -> stale');
reset role;

-- 서비스 역할이 새 분석(v2)을 만든 상황: v1 승인 시도 -> not_latest, v2 승인 -> 성공
select pg_sleep(0.01);
insert into public.artifacts (id, project_id, stage, version, payload) values
  ('bbbb0003-0000-4000-8000-000000000003', '22222222-0000-4000-8000-0000000005aa', 'analysis', 2, '{"fixture":true}');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);
select throws_ok($$select public.approve_artifact('bbbb0002-0000-4000-8000-000000000002')$$,
  '55000', 'not_latest', '[거부] 최신이 아닌 분석 승인 -> not_latest');
select lives_ok($$select public.approve_artifact('bbbb0003-0000-4000-8000-000000000003')$$,
  '[허용] 새 분석 v2 승인');
select is((select status from public.projects where id = '22222222-0000-4000-8000-0000000005aa'),
  'analyzed', 'v2 승인 후 analyzed');
reset role;

-- 판정 결과가 있지만 STEP 3 이 잠긴 경우 -> stage_locked
insert into public.projects (id, owner_id, task_name) values
  ('44444444-0000-4000-8000-0000000005aa', 'a1a1a1a1-0000-4000-8000-0000000005a1', 'RPC 잠금 작업');
insert into public.artifacts (project_id, stage, version, payload) values
  ('44444444-0000-4000-8000-0000000005aa', 'input', 1, '{"problem":"잠금","goal":null,"doc_ids":[]}');
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload) values
  ('44444444-0000-4000-8000-0000000005aa', 'analysis', 1, '{}');
select pg_sleep(0.01);
insert into public.artifacts (id, project_id, stage, version, payload) values
  ('bbbb0004-0000-4000-8000-000000000004', '44444444-0000-4000-8000-0000000005aa', 'assessment', 1, '{"grade":"A"}');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);
select throws_ok($$select public.approve_artifact('bbbb0004-0000-4000-8000-000000000004')$$,
  '55000', 'stage_locked', '[AC-04] 승인 ① 전 판정 승인 -> stage_locked');

reset role;

-- ---------------------------------------------------------------------------
-- A: duplicate_project
--   임시 테이블은 소유자 권한으로 만들고 authenticated 에 select 를 준다
--   (request.jwt.claims 는 트랜잭션 설정이라 reset role 뒤에도 auth.uid() = A).
-- ---------------------------------------------------------------------------
create temp table _m2_dup on commit drop as
  select * from public.duplicate_project('22222222-0000-4000-8000-0000000005aa');
create temp table _m2_dup_art on commit drop as
  select a.id from public.artifacts a where a.project_id = (select id from _m2_dup);
grant select on _m2_dup, _m2_dup_art to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);
select is((select task_name from _m2_dup), 'RPC 승인 작업 (복사본)', '[WS-01] 복제 업무명');
select is((select status || '/' || coalesce(grade, '-') from _m2_dup), 'draft/-', '[WS-01] 복제본 draft, grade 없음');
select is((select owner_id from _m2_dup), 'a1a1a1a1-0000-4000-8000-0000000005a1'::uuid, '[WS-01] 복제본 소유자 A');
select results_eq(
  $$select stage, version, payload, approved_at from public.artifacts where project_id = (select id from _m2_dup)$$,
  $$values ('input'::text, 1, '{"problem":"승인 테스트 문제 (수정2)","goal":null,"doc_ids":[]}'::jsonb, null::timestamptz)$$,
  '[WS-01] 최신 input 만 version 1 로 복사, 분석·승인은 복사 안 함');
select is(
  (select char_length(task_name) from public.duplicate_project(
     (select id from public.projects where id = '11111111-0000-4000-8000-0000000005aa'))),
  char_length('RPC 저장 작업(수정) (복사본)'), '복제 업무명 길이');
reset role;

-- 업무명 200자 원본 복제 -> 200자로 자름, 접미사 유지
insert into public.projects (id, owner_id, task_name) values
  ('55555555-0000-4000-8000-0000000005aa', 'a1a1a1a1-0000-4000-8000-0000000005a1', repeat('가', 200));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);
select is((select char_length(task_name) || '/' || right(task_name, 6)
             from public.duplicate_project('55555555-0000-4000-8000-0000000005aa')),
  '200/ (복사본)', '200자 원본 복제 -> 200자, 접미사 유지');

-- ---------------------------------------------------------------------------
-- A: 소프트 삭제 가드 (#17)
-- ---------------------------------------------------------------------------
update public.projects set deleted_at = '2000-01-01T00:00:00Z'
 where id = (select id from _m2_dup) and deleted_at is null;
reset role;

select is((select deleted_at from public.projects where id = (select id from _m2_dup)),
  now(), '[#17] 과거 시각을 보내도 deleted_at = now()');
select results_eq(
  $$select actor_id, detail from public.audit_logs where action = 'project.delete' and target = (select id::text from _m2_dup)$$,
  $$values ('a1a1a1a1-0000-4000-8000-0000000005a1'::uuid, '{"owner_id":"a1a1a1a1-0000-4000-8000-0000000005a1"}'::jsonb)$$,
  '[SEC-08] project.delete 감사 1건 (detail 은 owner_id 만)');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000005a1","role":"authenticated"}', true);
select throws_ok(
  format('update public.projects set deleted_at = null where id = %L', (select id from _m2_dup)),
  '55000', 'project_deleted', '[거부] 되살리기');
select throws_ok(
  format('update public.projects set task_name = %L where id = %L', '삭제 후 수정', (select id from _m2_dup)),
  '55000', 'project_deleted', '[거부] 삭제된 작업 수정');
select throws_ok(
  format($f$select public.save_input(%L, null, '{"problem":"x"}')$f$, (select id from _m2_dup)),
  '55000', 'project_deleted', '[거부] 삭제된 작업 save_input');
select throws_ok(
  format('select public.approve_artifact(%L)', (select id from _m2_dup_art)),
  '55000', 'project_deleted', '[거부] 삭제된 작업 승인 (input 이라도 project_deleted 먼저)');
select throws_ok(
  format('select * from public.project_step_states(%L)', (select id from _m2_dup)),
  'P0002', 'not_found', '[거부] 삭제된 작업 단계 상태 -> not_found');
select throws_ok(
  format('select public.duplicate_project(%L)', (select id from _m2_dup)),
  'P0002', 'not_found', '[거부] 삭제된 작업 복제 -> not_found');
select throws_ok(
  $$update public.projects set status = 'prd_final' where id = '11111111-0000-4000-8000-0000000005aa'$$,
  '42501', null, '[회귀] status 직접 수정 거부 (컬럼 권한)');
reset role;

-- 서비스 역할도 되살리기 불가
select throws_ok(
  format('update public.projects set deleted_at = null where id = %L', (select id from _m2_dup)),
  '55000', 'project_deleted', '[거부] 서비스 권한 되살리기도 거부');
select is((select count(*) from public.audit_logs where action = 'project.delete' and target = (select id::text from _m2_dup)),
  1::bigint, '거부된 수정은 감사 로그를 추가하지 않음');

select * from finish();
rollback;
