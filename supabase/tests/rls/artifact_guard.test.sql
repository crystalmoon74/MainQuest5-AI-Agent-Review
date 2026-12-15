-- =============================================================================
-- pgTAP: 20261214001000_artifact_guard.sql
--   SEC-F-11 (F11-01~04): 서비스 역할·postgres 의 승인 행 payload update / 승인 컬럼 직접 set / 승인된 insert -> 55000 approval_locked,
--   approve_artifact 경로는 성공·설정 복귀, save_input answers(#21') 허용·거부·생략 유지·[] 초기화, M2 회귀(검사 순서·멱등·정규화 형태)
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback.
-- 선행 마이그레이션: 0100 ~ 1000
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-000000000ad1', 'pgtap-guard-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000aa1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-guard-a@example.test',
   '{"name":"G A","department_id":"f0f0f0f0-0000-4000-8000-000000000ad1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-000000000ab2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-guard-b@example.test',
   '{"name":"G B","department_id":"f0f0f0f0-0000-4000-8000-000000000ad1","consent":true}', '{}', now(), now());
update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-000000000aa1', 'b2b2b2b2-0000-4000-8000-000000000ab2');

insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-000000000a11', 'a1a1a1a1-0000-4000-8000-000000000aa1', 'Guard A 작업'),
  ('22222222-0000-4000-8000-000000000a22', 'a1a1a1a1-0000-4000-8000-000000000aa1', 'Guard A 답변 작업');

insert into public.artifacts (id, project_id, stage, version, payload) values
  ('aaaa0001-0000-4000-8000-000000000a01', '11111111-0000-4000-8000-000000000a11', 'input', 1,
   '{"problem":"수기 집계","goal":null,"doc_ids":[]}');
select pg_sleep(0.01);
insert into public.artifacts (id, project_id, stage, version, payload) values
  ('aaaa0002-0000-4000-8000-000000000a02', '11111111-0000-4000-8000-000000000a11', 'analysis', 1, '{"as_is":["a"]}');

-- ---------------------------------------------------------------------------
-- 객체·권한
-- ---------------------------------------------------------------------------
select ok(exists (select 1 from pg_trigger where tgrelid = 'public.artifacts'::regclass and tgname = 'artifacts_before_insert'),
  'artifacts_before_insert 트리거 존재');
select is(has_function_privilege('authenticated', 'public.artifacts_before_insert()', 'execute'), false,
  'artifacts_before_insert: authenticated EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.approve_artifact(uuid)', 'execute'), true, 'approve_artifact: authenticated EXECUTE');
select is(has_function_privilege('anon', 'public.approve_artifact(uuid)', 'execute'), false, 'approve_artifact: anon EXECUTE 없음');
select is(has_function_privilege('authenticated', 'public.save_input(uuid,text,jsonb)', 'execute'), true, 'save_input: authenticated EXECUTE');
select is(has_function_privilege('anon', 'public.save_input(uuid,text,jsonb)', 'execute'), false, 'save_input: anon EXECUTE 없음');
select ok((select array_to_string(proconfig, ',') like '%search_path=""%' from pg_proc
            where oid = 'public.approve_artifact(uuid)'::regprocedure), 'approve_artifact search_path 고정');
-- M2 권한 회귀: service_role 은 artifacts 쓰기 권한을 그대로 가진다(가드는 권한이 아니라 트리거로 막는다)
select is(has_table_privilege('service_role', 'public.artifacts', 'insert'), true, 'service_role artifacts insert 권한 유지');
select is(has_table_privilege('service_role', 'public.artifacts', 'update'), true, 'service_role artifacts update 권한 유지');
select is(has_table_privilege('authenticated', 'public.artifacts', 'update'), false, 'authenticated artifacts update 권한 없음(M2 회귀)');

-- ---------------------------------------------------------------------------
-- F11-03: 승인된 insert 거부 (postgres, service_role)
-- ---------------------------------------------------------------------------
select throws_ok(
  $$insert into public.artifacts (project_id, stage, version, payload, approved_at) values ('11111111-0000-4000-8000-000000000a11', 'analysis', 2, '{}', now())$$,
  '55000', 'approval_locked', '[F11-03] postgres 승인된 insert -> approval_locked');
select throws_ok(
  $$insert into public.artifacts (project_id, stage, version, payload, approved_by) values ('11111111-0000-4000-8000-000000000a11', 'analysis', 2, '{}', 'a1a1a1a1-0000-4000-8000-000000000aa1')$$,
  '55000', 'approval_locked', '[F11-03] approved_by 만 채운 insert -> approval_locked');

set local role service_role;
select throws_ok(
  $$insert into public.artifacts (project_id, stage, version, payload, approved_at) values ('11111111-0000-4000-8000-000000000a11', 'analysis', 2, '{}', now())$$,
  '55000', 'approval_locked', '[F11-03] service_role 승인된 insert -> approval_locked');
-- F11-02 (미승인 행에 승인 컬럼 직접 set)
select throws_ok(
  $$update public.artifacts set approved_at = now(), approved_by = 'a1a1a1a1-0000-4000-8000-000000000aa1' where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'approval_locked', '[F11-02] service_role 승인 컬럼 직접 set -> approval_locked');
-- 미승인 행 payload 수정은 허용(M2 와 같음)
select lives_ok(
  $$update public.artifacts set payload = '{"as_is":["a","b"]}' where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '[허용] service_role 미승인 행 payload 수정');
reset role;

-- ---------------------------------------------------------------------------
-- F11-04: approve_artifact 경로는 성공, 설정은 다시 off
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000aa1","role":"authenticated"}', true);
select is((public.approve_artifact('aaaa0002-0000-4000-8000-000000000a02')).approved_by,
  'a1a1a1a1-0000-4000-8000-000000000aa1'::uuid, '[F11-04] approve_artifact 승인 성공, approved_by = A');
select is(coalesce(current_setting('app.approving', true), ''), 'off', '[F11-04] 승인 뒤 app.approving 은 off');
select is((public.approve_artifact('aaaa0002-0000-4000-8000-000000000a02')).approved_by,
  'a1a1a1a1-0000-4000-8000-000000000aa1'::uuid, '[M2 회귀] 이미 승인된 행 재승인 -> 그대로 반환(멱등)');
select throws_ok($$select public.approve_artifact('aaaa0001-0000-4000-8000-000000000a01')$$,
  '22023', 'invalid_stage', '[M2 회귀] input 승인 -> invalid_stage');
reset role;

select is((select status from public.projects where id = '11111111-0000-4000-8000-000000000a11'),
  'analyzed', '[M2 회귀] 승인 ① 뒤 재계산 트리거 -> analyzed');

-- ---------------------------------------------------------------------------
-- F11-01·02: 승인된 행 payload update / 승인 컬럼 변경 거부 (service_role, postgres)
-- ---------------------------------------------------------------------------
set local role service_role;
select throws_ok(
  $$update public.artifacts set payload = '{"as_is":["변조"]}' where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'approval_locked', '[F11-01] service_role 승인 행 payload update -> approval_locked');
select throws_ok(
  $$update public.artifacts set approved_at = null, approved_by = null where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'approval_locked', '[F11-02] service_role 승인 취소(null) -> approval_locked');
select throws_ok(
  $$update public.artifacts set approved_by = 'b2b2b2b2-0000-4000-8000-000000000ab2' where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'approval_locked', '[F11-02] service_role approved_by 변경 -> approval_locked');
reset role;
select throws_ok(
  $$update public.artifacts set payload = '{"as_is":["변조"]}' where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'approval_locked', '[F11-01] postgres 도 승인 행 payload update 거부');
-- app.approving 이 켜져 있어도 승인 행 payload 는 바꿀 수 없다
select set_config('app.approving', 'on', true);
select throws_ok(
  $$update public.artifacts set payload = '{"as_is":["변조"]}' where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'approval_locked', '[F11-01] app.approving on 이어도 승인 행 payload 변경 거부');
select set_config('app.approving', 'off', true);
select is((select payload from public.artifacts where id = 'aaaa0002-0000-4000-8000-000000000a02'),
  '{"as_is":["a","b"]}'::jsonb, '승인된 payload 는 그대로');
-- 식별 컬럼 회귀
select throws_ok(
  $$update public.artifacts set version = 9 where id = 'aaaa0002-0000-4000-8000-000000000a02'$$,
  '55000', 'artifact_immutable_column', '[M2 회귀] version 변경 -> artifact_immutable_column');

-- ---------------------------------------------------------------------------
-- save_input answers (#21')
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000aa1","role":"authenticated"}', true);

select is((public.save_input('22222222-0000-4000-8000-000000000a22', null,
            '{"problem":"문제","goal":null,"doc_ids":[]}')).payload,
  '{"problem":"문제","goal":null,"doc_ids":[]}'::jsonb, '[M2 회귀] answers 없으면 M2 정규화 형태 그대로(answers 키 없음)');

select is((public.save_input('22222222-0000-4000-8000-000000000a22', null,
            '{"problem":"문제","answers":[{"question_id":" q1 ","question":"빈도는?","answer":"매일"}]}')).payload,
  '{"problem":"문제","goal":null,"doc_ids":[],"answers":[{"question_id":"q1","question":"빈도는?","answer":"매일"}]}'::jsonb,
  '[허용] answers 1개 저장(question_id 공백 제거)');

select is((public.save_input('22222222-0000-4000-8000-000000000a22', null,
            '{"problem":"문제 수정"}')).payload -> 'answers',
  '[{"question_id":"q1","question":"빈도는?","answer":"매일"}]'::jsonb, '[결정] answers 생략 -> 기존 답변 유지');

select is((public.save_input('22222222-0000-4000-8000-000000000a22', null,
            '{"problem":"문제 수정","answers":[]}')).payload,
  '{"problem":"문제 수정","goal":null,"doc_ids":[]}'::jsonb, '[결정] answers [] -> 답변 초기화(키 없음)');

select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  jsonb_build_object('problem', 'x', 'answers',
    (select jsonb_agg(jsonb_build_object('question_id', 'q' || g, 'question', 'Q', 'answer', 'A')) from generate_series(1, 11) g)))$$,
  '22023', 'invalid_payload', '[거부] answers 11개');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","answers":[{"question_id":"q1","question":"Q"}]}')$$,
  '22023', 'invalid_payload', '[거부] answer 키 없음');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","answers":[{"question_id":"q1","question":"Q","answer":"A","extra":1}]}')$$,
  '22023', 'invalid_payload', '[거부] 원소에 허용 외 키');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","answers":[{"question_id":1,"question":"Q","answer":"A"}]}')$$,
  '22023', 'invalid_payload', '[거부] question_id 가 문자열 아님');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","answers":[{"question_id":"q1","question":"Q","answer":"A"},{"question_id":"q1","question":"Q2","answer":"B"}]}')$$,
  '22023', 'invalid_payload', '[거부] question_id 중복');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","answers":{"q1":"A"}}')$$,
  '22023', 'invalid_payload', '[거부] answers 가 배열 아님');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  jsonb_build_object('problem', 'x', 'answers', jsonb_build_array(jsonb_build_object('question_id', 'q1', 'question', 'Q', 'answer', repeat('가', 2001)))))$$,
  '22023', 'payload_too_long', '[거부] answer 2,001자 -> payload_too_long');
select lives_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  jsonb_build_object('problem', 'x', 'answers', jsonb_build_array(jsonb_build_object('question_id', 'q1', 'question', 'Q', 'answer', repeat('가', 2000)))))$$,
  '[허용] answer 2,000자');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","doc_ids":["d1"]}')$$,
  '22023', 'invalid_payload', '[M2 회귀] doc_ids 비어 있지 않음 -> invalid_payload(T20 전)');
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null,
  '{"problem":"x","extra":1}')$$,
  '22023', 'invalid_payload', '[M2 회귀] 허용 외 키');
reset role;

-- 다른 사용자 B 는 A 작업에 저장 불가 (M2 회귀)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-000000000ab2","role":"authenticated"}', true);
select throws_ok($$select public.save_input('22222222-0000-4000-8000-000000000a22', null, '{"problem":"x"}')$$,
  'P0002', 'not_found', '[M2 회귀] B 가 A 작업 save_input -> not_found');
reset role;

-- 답변 저장이 분석 뒤면 새 version -> 분석 stale (C20 재분석 흐름)
select is((select o_state from private.step_states('11111111-0000-4000-8000-000000000a11') where o_step = 2),
  'done', '답변 전 STEP 2 done');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000aa1","role":"authenticated"}', true);
select is((public.save_input('11111111-0000-4000-8000-000000000a11', null,
            '{"problem":"수기 집계","answers":[{"question_id":"q1","question":"빈도는?","answer":"매주"}]}')).version,
  2, '분석 뒤 답변 저장 -> input version 2');
reset role;
select is((select o_state from private.step_states('11111111-0000-4000-8000-000000000a11') where o_step = 2),
  'stale', '답변 저장 뒤 STEP 2 stale(재분석 필요)');

select * from finish();
rollback;
