-- =============================================================================
-- pgTAP: 20261214001400_approval_assessment.sql (0100 ~ 1400 적용 상태 기준)
--   approve_assessment: 권한, 검사 순서(run_in_progress·invalid_adjustment·reason_required·reason_too_long·invalid_text·
--     not_found·not_latest·already_approved), 조정 -> 새 version 승인·payload.adjustment·report_md·projects.grade/status,
--     D 승인 -> closed·STEP 4 grade_not_eligible·prd 시작 stage_locked, 조정 없음 -> 같은 version 승인(멱등),
--     점수 모양 3종(객체·{score}·배열), A/B/C 로 바꾸면 report_md 제거, audit assessment.adjust(사유 포함)
--   승인 로그(①②③): 결과를 만든 run awaiting_approval -> completed(ended_at 유지) + approval 1행(사유 원문 없음)
--   좁은 완화 회귀: service_role approval 로그 직접 insert -> approval_locked, 종료 run 일반 로그 -> run_not_running,
--     service_role 의 awaiting_approval -> completed 직접 update -> run_not_running
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback(Vault 비밀 포함).
-- 기존 활성 설정은 이 트랜잭션 안에서만 해제했다가 rollback 으로 되돌린다. 가짜 키는 'MQ5FAKEKEY-' 접두어.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-000000000ed1', 'pgtap-appr-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000ea1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-appr-a@example.test', '{"name":"P A","department_id":"f0f0f0f0-0000-4000-8000-000000000ed1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-000000000eb2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-appr-b@example.test', '{"name":"P B","department_id":"f0f0f0f0-0000-4000-8000-000000000ed1","consent":true}', '{}', now(), now());
update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-000000000ea1', 'b2b2b2b2-0000-4000-8000-000000000eb2');

-- PA: 실행 흐름(분석 run -> 승인 ① -> 판정 run -> 승인 ② 조정 D) / PB: 조정 없음(배열 점수)
-- PC: 점수만 조정(배열 점수) -> PRD run -> 승인 ③ / PD: D -> B 조정(report_md 제거)
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-000000000e11', 'a1a1a1a1-0000-4000-8000-000000000ea1', 'Appr A flow'),
  ('22222222-0000-4000-8000-000000000e22', 'a1a1a1a1-0000-4000-8000-000000000ea1', 'Appr A plain'),
  ('33333333-0000-4000-8000-000000000e33', 'a1a1a1a1-0000-4000-8000-000000000ea1', 'Appr A score only'),
  ('44444444-0000-4000-8000-000000000e44', 'a1a1a1a1-0000-4000-8000-000000000ea1', 'Appr A D to B');
insert into public.artifacts (project_id, stage, version, payload) values
  ('11111111-0000-4000-8000-000000000e11', 'input', 1, '{"problem":"흐름 문제","goal":null,"doc_ids":[]}'),
  ('22222222-0000-4000-8000-000000000e22', 'input', 1, '{"problem":"조정 없음","goal":null,"doc_ids":[]}'),
  ('33333333-0000-4000-8000-000000000e33', 'input', 1, '{"problem":"점수만","goal":null,"doc_ids":[]}'),
  ('44444444-0000-4000-8000-000000000e44', 'input', 1, '{"problem":"D에서 B","goal":null,"doc_ids":[]}');

-- 시험용 활성 설정(가짜 키)
update public.llm_settings set is_active = false where is_active;
insert into public.llm_settings (id, name, provider, model, stage_models, tier, key_secret_id, key_hint, is_active)
values ('5e5e5e5e-0000-4000-8000-000000000e5e', 'pgtap-appr 설정', 'gemini', 'gemini-2.5-flash', '{}', 'free',
        vault.create_secret('MQ5FAKEKEY-pgtapAPPR0001aaaaaaaaaaaa', 'pgtap_appr_secret', 'pgtap'), 'aaaa', true);

create temp table t_ap (k text primary key, v uuid);
create temp table t_ts (k text primary key, v timestamptz);
grant all on t_ap, t_ts to authenticated, anon, service_role;

-- ---------------------------------------------------------------------------
-- 권한 단정
-- ---------------------------------------------------------------------------
select is(has_function_privilege('authenticated', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute'), true, 'approve_assessment: authenticated');
select is(has_function_privilege('anon', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute'), false, 'approve_assessment: anon 없음');
select is(has_function_privilege('service_role', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute'), false, 'approve_assessment: service_role 없음');
select is(has_function_privilege('authenticated', 'public.approve_artifact(uuid)', 'execute'), true, 'approve_artifact: authenticated (유지)');
select is(has_function_privilege('authenticated', 'private.approval_record(public.artifacts,timestamptz,boolean,text,text,integer)', 'execute'),
  false, 'private.approval_record: authenticated 없음');
select is(has_function_privilege('service_role', 'private.approval_record(public.artifacts,timestamptz,boolean,text,text,integer)', 'execute'),
  false, 'private.approval_record: service_role 없음');
-- service_role 테이블 권한 변화 없음
select is(has_table_privilege('service_role', 'public.runs', 'insert'), false, 'service_role runs insert 없음(변화 없음)');
select is(has_column_privilege('service_role', 'public.runs', 'status', 'update'), true, 'service_role runs.status update(변화 없음)');
select is(has_table_privilege('service_role', 'public.run_logs', 'update'), false, 'service_role run_logs update 없음(변화 없음)');
select is(has_table_privilege('authenticated', 'public.run_logs', 'insert'), false, 'authenticated run_logs insert 없음(변화 없음)');
select ok((select bool_and(array_to_string(proconfig, ',') like '%search_path=""%') from pg_proc
            where oid in ('public.approve_assessment(uuid,text,jsonb,text)'::regprocedure,
                          'public.approve_artifact(uuid)'::regprocedure,
                          'public.runs_before_update()'::regprocedure,
                          'public.run_logs_before_insert()'::regprocedure,
                          'private.approval_record(public.artifacts,timestamptz,boolean,text,text,integer)'::regprocedure,
                          'private.assessment_score_path(jsonb,integer,text)'::regprocedure)),
  '함수 search_path 고정');

-- ---------------------------------------------------------------------------
-- PA 분석 run -> awaiting_approval
-- ---------------------------------------------------------------------------
set local role service_role;
insert into t_ap values ('ra', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ea1',
  '11111111-0000-4000-8000-000000000e11', 'analyze', null)).id);
select lives_ok(format($$select public.agent_save_artifact(%L, 'analysis', '{"as_is":["x"]}')$$, (select v from t_ap where k = 'ra')), '분석 저장');
select is((public.agent_finish_run((select v from t_ap where k = 'ra'), 'awaiting_approval', null, null, null)).status,
  'awaiting_approval', '분석 run awaiting_approval');

-- 좁은 완화가 넓어지지 않았는지 (service_role)
select throws_ok(format($$insert into public.run_logs (run_id, type, summary) values (%L, 'approval', '위조')$$, (select v from t_ap where k = 'ra')),
  '55000', 'approval_locked', '[C31] service_role approval 로그 직접 insert -> approval_locked');
select throws_ok(format($$insert into public.run_logs (run_id, type, summary) values (%L, 'plan', '종료 뒤')$$, (select v from t_ap where k = 'ra')),
  '55000', 'run_not_running', '[C31] 종료(승인 대기) run 일반 로그 -> run_not_running');
select throws_ok(format($$update public.runs set status = 'completed', state = state || '{"status":"completed"}' where id = %L$$, (select v from t_ap where k = 'ra')),
  '55000', 'run_not_running', '[C31] service_role awaiting_approval -> completed 직접 전이 -> run_not_running');
reset role;
insert into t_ts values ('ra_end', (select ended_at from public.runs where id = (select v from t_ap where k = 'ra')));
-- postgres 라도 app.approving 없이 전이 불가
select throws_ok(format($$update public.runs set status = 'completed', state = state || '{"status":"completed"}' where id = %L$$, (select v from t_ap where k = 'ra')),
  '55000', 'run_not_running', '[C31] app.approving 없이 전이 -> run_not_running');

-- ---------------------------------------------------------------------------
-- 승인 ① (approve_artifact) -> run completed + approval 로그
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select ok((public.approve_artifact((select id from public.artifacts where project_id = '11111111-0000-4000-8000-000000000e11'
                                     and stage = 'analysis' order by version desc limit 1))).approved_at is not null,
  '[APPR-01] 승인 ① 성공');
select ok((public.approve_artifact((select id from public.artifacts where project_id = '11111111-0000-4000-8000-000000000e11'
                                     and stage = 'analysis' order by version desc limit 1))).approved_at is not null,
  '승인 ① 재호출 -> 멱등');
select is((select count(*)::int from public.run_logs where run_id = (select v from t_ap where k = 'ra') and type = 'approval'),
  1, '[APPR-01] 승인 ① approval 로그 1행(재호출은 추가 없음, A 가 RLS 로 읽음)');
reset role;
select is((select status from public.runs where id = (select v from t_ap where k = 'ra')), 'completed', '[APPR-01] 분석 run -> completed');
select ok((select ended_at = (select v from t_ts where k = 'ra_end') and state ->> 'status' = 'completed'
             from public.runs where id = (select v from t_ap where k = 'ra')),
  'ended_at 은 루프 종료 시각 유지, state.status = completed');
select ok((select payload ->> 'stage' = 'analysis' and (payload ->> 'adjusted')::boolean = false and tool is null
             and payload ? 'artifact_id' and payload ? 'version'
             from public.run_logs where run_id = (select v from t_ap where k = 'ra') and type = 'approval'),
  'approval 로그 payload {artifact_id, version, stage, adjusted:false}');
-- 종료(completed) run 에도 일반 로그는 여전히 불가
set local role service_role;
select throws_ok(format($$insert into public.run_logs (run_id, type, summary) values (%L, 'observe', 'x')$$, (select v from t_ap where k = 'ra')),
  '55000', 'run_not_running', '[C31] completed run 일반 로그 -> run_not_running');
select throws_ok(format($$update public.runs set heartbeat_at = now() where id = %L$$, (select v from t_ap where k = 'ra')),
  '55000', 'run_not_running', '[C31] completed run update -> run_not_running');

-- ---------------------------------------------------------------------------
-- PA 판정 run (객체 점수 {score} 모양), 실행 중 승인 ② 거부
-- ---------------------------------------------------------------------------
insert into t_ap values ('rs', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ea1',
  '11111111-0000-4000-8000-000000000e11', 'assess', null)).id);
insert into t_ap values ('as1', ((public.agent_save_artifact((select v from t_ap where k = 'rs'), 'assessment',
  '{"grade":"A","confidence":"높음","rules_version":"t",
    "units":[{"name":"접수","scores":{"C1":{"score":4,"status":"확인"},"C2":{"score":5,"status":"추정"}},"unit_grade":"A"},
             {"name":"검토","scores":{"C1":{"score":3,"status":"추정"},"C2":{"score":0,"status":"미확인"}},"unit_grade":"B"}]}'))
  ->> 'artifact_id')::uuid);
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select throws_ok(format($$select public.approve_assessment(%L, null, null, null)$$, (select v from t_ap where k = 'as1')),
  '55000', 'run_in_progress', '[53''] assess run 실행 중 -> run_in_progress');
reset role;

set local role service_role;
select is((public.agent_finish_run((select v from t_ap where k = 'rs'), 'awaiting_approval', null, null, null)).status,
  'awaiting_approval', '판정 run awaiting_approval');
select throws_ok(format($$select public.approve_assessment(%L, null, null, null)$$, (select v from t_ap where k = 'as1')),
  '42501', null, '[거부] service_role approve_assessment -> 42501');
reset role;

-- ---------------------------------------------------------------------------
-- 승인 ② 거부 경로 (A)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select throws_ok(format($$select public.approve_assessment(%L, 'D', null, '짧은 사유')$$, (select v from t_ap where k = 'as1')),
  '22023', 'reason_required', '[ADJ-01] 사유 9자 이하 등급 조정 -> reason_required');
select throws_ok(format($$select public.approve_assessment(%L, 'D', null, null)$$, (select v from t_ap where k = 'as1')),
  '22023', 'reason_required', '[ADJ-01] 사유 없음 -> reason_required');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C1","score":2}]', '         ')$$, (select v from t_ap where k = 'as1')),
  '22023', 'reason_required', '[ADJ-01] 점수만 조정·공백 사유 -> reason_required');
select throws_ok(format($$select public.approve_assessment(%L, 'D', null, %L)$$, (select v from t_ap where k = 'as1'), repeat('가', 1001)),
  '22023', 'reason_too_long', '[거부] 사유 1,001자');
select throws_ok(format($$select public.approve_assessment(%L, 'D', null, %L)$$, (select v from t_ap where k = 'as1'), '충분히 긴 조정 사유입니다' || chr(7)),
  '22023', 'invalid_text', '[거부] 사유 제어문자(U+0007)');
select throws_ok(format($$select public.approve_assessment(%L, 'E', null, '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 등급 허용 외');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C9","score":2}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 기준 C9');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":5,"criterion":"C1","score":2}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 없는 단위');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C3","score":2}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 점수가 없는 기준(C3)');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C1","score":6}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 점수 6');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C1","score":2.5}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 점수 소수');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C1","score":2},{"unit":0,"criterion":"C1","score":3}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 같은 단위·기준 중복');
select throws_ok(format($$select public.approve_assessment(%L, null, '[{"unit":0,"criterion":"C1","score":2,"x":1}]', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] 변경 항목 키 추가');
select throws_ok(format($$select public.approve_assessment(%L, null, '{"unit":0}', '충분히 긴 조정 사유입니다')$$, (select v from t_ap where k = 'as1')),
  '22023', 'invalid_adjustment', '[거부] score_changes 배열 아님');
select throws_ok(format($$select public.approve_assessment(%L, null, null, null)$$,
  (select id from public.artifacts where project_id = '11111111-0000-4000-8000-000000000e11' and stage = 'analysis' order by version desc limit 1)),
  '22023', 'invalid_stage', '[거부] 분석 행에 approve_assessment -> invalid_stage');

select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-000000000eb2","role":"authenticated"}', true);
select throws_ok(format($$select public.approve_assessment(%L, null, null, null)$$, (select v from t_ap where k = 'as1')),
  'P0002', 'not_found', '[ADJ-03] B 가 A 판정 승인 -> not_found');
select throws_ok(format($$select public.approve_assessment(%L, 'D', null, '다른 사용자의 조정 시도입니다')$$, (select v from t_ap where k = 'as1')),
  'P0002', 'not_found', '[ADJ-03] B 가 A 판정 조정 -> not_found');
reset role;
select is((select approved_at from public.artifacts where id = (select v from t_ap where k = 'as1')), null, '거부 뒤 승인 안 됨');
select is((select count(*)::int from public.artifacts where project_id = '11111111-0000-4000-8000-000000000e11' and stage = 'assessment'),
  1, '거부 뒤 새 version 없음');

-- ---------------------------------------------------------------------------
-- 승인 ② 조정 성공: A -> D + 점수 1건 (ADJ-02, AC05-01)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
insert into t_ap values ('as2', (public.approve_assessment((select v from t_ap where k = 'as1'), 'D',
  '[{"unit":0,"criterion":"C1","score":1},{"unit":1,"criterion":"C2","score":0}]',
  '  현업 확인 결과 사람 판단이 핵심이라 부적합  ')).id);
reset role;

select ok((select version = 2 and approved_at is not null and approved_by = 'a1a1a1a1-0000-4000-8000-000000000ea1'
                  and created_by = 'a1a1a1a1-0000-4000-8000-000000000ea1'
             from public.artifacts where id = (select v from t_ap where k = 'as2')),
  '[ADJ-02] 새 version 2 를 만들며 같은 트랜잭션에서 승인');
select is((select approved_at from public.artifacts where id = (select v from t_ap where k = 'as1')), null, '원래 version 1 은 미승인 그대로');
select is((select payload ->> 'grade' from public.artifacts where id = (select v from t_ap where k = 'as2')), 'D', '[C15] 사람이 고른 등급 그대로');
select ok((select payload #>> '{adjustment,from_grade}' = 'A' and payload #>> '{adjustment,to_grade}' = 'D'
                  and payload #>> '{adjustment,reason}' = '현업 확인 결과 사람 판단이 핵심이라 부적합'
                  and payload #>> '{adjustment,by}' = 'a1a1a1a1-0000-4000-8000-000000000ea1'
                  and (payload #>> '{adjustment,from_version}')::int = 1
                  and jsonb_array_length(payload #> '{adjustment,changes}') = 1
             from public.artifacts where id = (select v from t_ap where k = 'as2')),
  '[ADJ-02] adjustment {by, at, reason(앞뒤 공백 제거), from/to_grade, from_version, changes 1건(같은 값 0->0 은 제외)}');
select ok((select payload #> '{adjustment,changes,0}' = '{"unit":0,"criterion":"C1","from":4,"to":1}'::jsonb
             from public.artifacts where id = (select v from t_ap where k = 'as2')),
  'changes[0] = {unit 0, C1, 4 -> 1}');
select is((select (payload #>> '{units,0,scores,C1,score}')::int from public.artifacts where id = (select v from t_ap where k = 'as2')),
  1, '점수 적용({score} 모양), status 등 다른 필드 유지');
select is((select payload #>> '{units,0,scores,C1,status}' from public.artifacts where id = (select v from t_ap where k = 'as2')),
  '확인', '점수 항목의 다른 필드 유지');
select ok((select payload ->> 'report_md' like '# 부적합 리포트%' and payload ->> 'report_md' like '%현업 확인 결과%'
             from public.artifacts where id = (select v from t_ap where k = 'as2')),
  '[C32] D 로 바꿨고 report_md 없음 -> 고정 문구 리포트(등급·사유)');
select is((select status || '/' || grade from public.projects where id = '11111111-0000-4000-8000-000000000e11'),
  'closed/D', '[AC05-01] projects closed / grade D');
select is((select o_state || '/' || o_lock_reason from private.step_states('11111111-0000-4000-8000-000000000e11') where o_step = 4),
  'locked/grade_not_eligible', '[AC05-01] STEP 4 locked(grade_not_eligible)');
select is((select o_state from private.step_states('11111111-0000-4000-8000-000000000e11') where o_step = 3), 'done', 'STEP 3 done');

select is((select status from public.runs where id = (select v from t_ap where k = 'rs')), 'completed', '[APPR] 판정 run -> completed');
select is((select count(*)::int from public.run_logs where run_id = (select v from t_ap where k = 'rs') and type = 'approval'),
  1, '[ADJ-02] 판정 run approval 로그 1행');
select ok((select (payload ->> 'adjusted')::boolean and payload ->> 'from_grade' = 'A' and payload ->> 'to_grade' = 'D'
                  and (payload ->> 'reason_chars')::int = char_length('현업 확인 결과 사람 판단이 핵심이라 부적합')
                  and (payload ->> 'version')::int = 2
                  and payload ->> 'artifact_id' = (select v::text from t_ap where k = 'as2')
             from public.run_logs where run_id = (select v from t_ap where k = 'rs') and type = 'approval'),
  'approval 로그 payload {adjusted, from/to_grade, reason_chars, version 2, artifact_id 새 행}');
select is((select count(*)::int from public.run_logs l
            join public.runs r on r.id = l.run_id
           where r.project_id = '11111111-0000-4000-8000-000000000e11'
             and (l.summary like '%현업 확인%' or l.payload::text like '%현업 확인%')),
  0, '[C31] run_logs 어디에도 사유 원문 없음');
select ok((select detail ->> 'reason' = '현업 확인 결과 사람 판단이 핵심이라 부적합' and detail ->> 'to_grade' = 'D'
                  and (detail ->> 'to_version')::int = 2 and actor_id = 'a1a1a1a1-0000-4000-8000-000000000ea1'
             from public.audit_logs where action = 'assessment.adjust' and target = (select v::text from t_ap where k = 'as2')),
  '[ADJ-02] audit assessment.adjust (사유 포함)');

-- D 종료 뒤 PRD 시작 거부
set local role service_role;
select throws_ok($$select public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ea1', '11111111-0000-4000-8000-000000000e11', 'prd', null)$$,
  '55000', 'stage_locked', '[AC05-01] D 승인 뒤 prd 시작 -> stage_locked');
reset role;

-- 승인 뒤 재조정·멱등·옛 version
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select throws_ok(format($$select public.approve_assessment(%L, 'B', null, '승인 뒤 다시 바꾸려는 시도')$$, (select v from t_ap where k = 'as2')),
  '55000', 'already_approved', '[ADJ-03] 승인된 판정 재조정 -> already_approved');
select is((public.approve_assessment((select v from t_ap where k = 'as2'), null, null, null)).id,
  (select v from t_ap where k = 'as2'), '승인된 판정 조정 없이 다시 승인 -> 멱등');
select is((public.approve_assessment((select v from t_ap where k = 'as2'), 'D', '[{"unit":0,"criterion":"C1","score":1}]', null)).id,
  (select v from t_ap where k = 'as2'), '같은 값(등급 D·점수 1)만 보내면 조정 아님 -> 멱등');
select throws_ok(format($$select public.approve_assessment(%L, null, null, null)$$, (select v from t_ap where k = 'as1')),
  '55000', 'not_latest', '[거부] 옛 version -> not_latest');
reset role;
select is((select count(*)::int from public.run_logs where run_id = (select v from t_ap where k = 'rs') and type = 'approval'),
  1, '멱등 재호출은 approval 로그 추가 없음');

-- ---------------------------------------------------------------------------
-- PB: 조정 없음(배열 점수, 같은 값 변경) -> 같은 version 승인, run 없음(로그 없음)
-- ---------------------------------------------------------------------------
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('22222222-0000-4000-8000-000000000e22', 'analysis', 1, '{"as_is":["x"]}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select ok((public.approve_artifact((select id from public.artifacts where project_id = '22222222-0000-4000-8000-000000000e22' and stage = 'analysis'))).approved_at is not null,
  'PB 승인 ①(run 없음 -> 로그 없음, 오류 없음)');
reset role;
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('22222222-0000-4000-8000-000000000e22', 'assessment', 1,
  '{"grade":"A","units":[{"name":"u","scores":[{"code":"C1","score":4},{"code":"C2","score":3}]}]}');
insert into t_ap values ('pb1', (select id from public.artifacts where project_id = '22222222-0000-4000-8000-000000000e22' and stage = 'assessment'));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select is((public.approve_assessment((select v from t_ap where k = 'pb1'), 'A', '[{"unit":0,"criterion":"C2","score":3}]', null)).id,
  (select v from t_ap where k = 'pb1'), '[53] 변경 없음(같은 등급·같은 점수) -> 같은 행 승인, 사유 불필요');
reset role;
select ok((select approved_at is not null from public.artifacts where id = (select v from t_ap where k = 'pb1')), 'PB 판정 승인됨');
select is((select count(*)::int from public.artifacts where project_id = '22222222-0000-4000-8000-000000000e22' and stage = 'assessment'),
  1, 'PB 새 version 없음');
select is((select status || '/' || grade from public.projects where id = '22222222-0000-4000-8000-000000000e22'),
  'judged/A', 'PB projects judged / grade A');
select is((select o_state from private.step_states('22222222-0000-4000-8000-000000000e22') where o_step = 4), 'current', 'PB STEP 4 열림');
select is((select count(*)::int from public.audit_logs where action = 'assessment.adjust'
            and detail ->> 'project_id' = '22222222-0000-4000-8000-000000000e22'), 0, '조정 없음 -> audit 없음');

-- 등급 없는 판정: 조정 없이 승인 불가
insert into public.projects (id, owner_id, task_name) values
  ('55555555-0000-4000-8000-000000000e55', 'a1a1a1a1-0000-4000-8000-000000000ea1', 'Appr no grade');
insert into public.artifacts (project_id, stage, version, payload) values
  ('55555555-0000-4000-8000-000000000e55', 'input', 1, '{"problem":"등급 없음","goal":null,"doc_ids":[]}');
select pg_sleep(0.01);
select set_config('app.approving', 'on', true);
insert into public.artifacts (project_id, stage, version, payload, approved_by, approved_at)
values ('55555555-0000-4000-8000-000000000e55', 'analysis', 1, '{"as_is":["x"]}', 'a1a1a1a1-0000-4000-8000-000000000ea1', now());
select set_config('app.approving', 'off', true);
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('55555555-0000-4000-8000-000000000e55', 'assessment', 1, '{"units":[]}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select throws_ok(format($$select public.approve_assessment(%L, null, null, null)$$,
  (select id from public.artifacts where project_id = '55555555-0000-4000-8000-000000000e55' and stage = 'assessment')),
  '22023', 'invalid_adjustment', '[거부] 등급 없는 판정을 등급 지정 없이 승인 -> invalid_adjustment(grade_missing)');
reset role;

-- ---------------------------------------------------------------------------
-- PC: 점수만 조정(배열 점수) -> 새 version, 등급 유지 B -> PRD run -> 승인 ③
-- ---------------------------------------------------------------------------
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('33333333-0000-4000-8000-000000000e33', 'analysis', 1, '{"as_is":["x"]}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select ok((public.approve_artifact((select id from public.artifacts where project_id = '33333333-0000-4000-8000-000000000e33' and stage = 'analysis'))).approved_at is not null,
  'PC 승인 ①');
reset role;
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('33333333-0000-4000-8000-000000000e33', 'assessment', 1,
  '{"grade":"B","units":[{"name":"u","scores":[{"code":"C1","score":4},{"criterion":"C2","score":3}]}]}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
insert into t_ap values ('pc2', (public.approve_assessment(
  (select id from public.artifacts where project_id = '33333333-0000-4000-8000-000000000e33' and stage = 'assessment'),
  null, '[{"unit":0,"criterion":"C2","score":5}]', '시스템 연동 가능 확인되어 상향')).id);
reset role;
select ok((select version = 2 and approved_at is not null and payload ->> 'grade' = 'B'
                  and payload #>> '{adjustment,from_grade}' = 'B' and payload #>> '{adjustment,to_grade}' = 'B'
                  and (payload #>> '{units,0,scores,1,score}')::int = 5
                  and not (payload ? 'report_md')
             from public.artifacts where id = (select v from t_ap where k = 'pc2')),
  '[C15] 점수만 조정 -> 새 version, 등급 재계산 없음(B 유지), 배열 모양(criterion 키) 점수 적용');
select is((select status || '/' || grade from public.projects where id = '33333333-0000-4000-8000-000000000e33'),
  'judged/B', 'PC judged / grade B');

set local role service_role;
insert into t_ap values ('rp', (public.agent_start_run('a1a1a1a1-0000-4000-8000-000000000ea1',
  '33333333-0000-4000-8000-000000000e33', 'prd', null)).id);
select lives_ok(format($$select public.agent_save_artifact(%L, 'prd', '{"prd_md":"# PRD"}')$$, (select v from t_ap where k = 'rp')), 'PRD 저장');
select is((public.agent_finish_run((select v from t_ap where k = 'rp'), 'awaiting_approval', null, null, null)).status,
  'awaiting_approval', 'PRD run awaiting_approval');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select ok((public.approve_artifact((select id from public.artifacts where project_id = '33333333-0000-4000-8000-000000000e33' and stage = 'prd'))).approved_at is not null,
  '[APPR-01] 승인 ③');
reset role;
select is((select status from public.runs where id = (select v from t_ap where k = 'rp')), 'completed', '[APPR-01] PRD run -> completed');
select is((select count(*)::int from public.run_logs where run_id = (select v from t_ap where k = 'rp') and type = 'approval' and payload ->> 'stage' = 'prd'),
  1, '[APPR-01] 승인 ③ approval 로그 1행');
select is((select status from public.projects where id = '33333333-0000-4000-8000-000000000e33'), 'prd_final', 'PC prd_final');

-- ---------------------------------------------------------------------------
-- PD: D(report_md 있음) -> B 조정 -> report_md 제거, judged
-- ---------------------------------------------------------------------------
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('44444444-0000-4000-8000-000000000e44', 'analysis', 1, '{"as_is":["x"]}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
select ok((public.approve_artifact((select id from public.artifacts where project_id = '44444444-0000-4000-8000-000000000e44' and stage = 'analysis'))).approved_at is not null,
  'PD 승인 ①');
reset role;
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('44444444-0000-4000-8000-000000000e44', 'assessment', 1,
  '{"grade":"D","report_md":"# 원래 리포트","units":[{"name":"u","scores":{"C1":2}}]}');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000ea1","role":"authenticated"}', true);
insert into t_ap values ('pd2', (public.approve_assessment(
  (select id from public.artifacts where project_id = '44444444-0000-4000-8000-000000000e44' and stage = 'assessment'),
  'B', '[{"unit":0,"criterion":"C1","score":3}]', '검토 지점 두면 Agent 준비 가능')).id);
reset role;
select ok((select payload ->> 'grade' = 'B' and not (payload ? 'report_md') and (payload #>> '{units,0,scores,C1}')::int = 3
             from public.artifacts where id = (select v from t_ap where k = 'pd2')),
  'D -> B: report_md 제거(D/HOLD 전용), 숫자 모양 점수 적용');
select is((select status || '/' || grade from public.projects where id = '44444444-0000-4000-8000-000000000e44'),
  'judged/B', 'PD judged / grade B, STEP 4 열림');

select * from finish();
rollback;
