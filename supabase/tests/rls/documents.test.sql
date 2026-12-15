-- =============================================================================
-- pgTAP: 20261214001300_documents.sql (0100 ~ 1300 적용 상태 기준)
--   권한 단정(테이블·함수, service_role 4동작 false), RLS(타인 0건·삭제 문서 숨김·admin),
--   agent_add_document 허용·거부(형식·한도·타인 작업·authenticated 42501), doc_ids 서버 관리(save_input),
--   delete_document(본문 비움·doc_ids 제거·타인 not_found·멱등), 버전 규칙(분석 뒤 문서 추가 -> 새 version·stale),
--   duplicate_project 복사본 doc_ids [], M2·M3b-1 회귀(save_input 형식 오류·answers 유지)
-- 실행: SQL Editor 수동 실행(tests/rls/README.md B). 한 트랜잭션, 끝에서 rollback.
-- 텍스트는 가짜 마스킹 결과만 쓴다(원문 PII 없음).
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-000000000dd1', 'pgtap-docs-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-000000000da1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-docs-a@example.test', '{"name":"D A","department_id":"f0f0f0f0-0000-4000-8000-000000000dd1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-000000000db2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-docs-b@example.test', '{"name":"D B","department_id":"f0f0f0f0-0000-4000-8000-000000000dd1","consent":true}', '{}', now(), now()),
  ('adadadad-0000-4000-8000-000000000dad', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-docs-admin@example.test', '{"name":"D 관리자","department_id":"f0f0f0f0-0000-4000-8000-000000000dd1","consent":true}', '{}', now(), now()),
  ('c3c3c3c3-0000-4000-8000-000000000dc3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-docs-pending@example.test', '{"name":"D 대기","department_id":"f0f0f0f0-0000-4000-8000-000000000dd1","consent":true}', '{}', now(), now());
update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-000000000da1', 'b2b2b2b2-0000-4000-8000-000000000db2');
update public.profiles set role = 'admin', status = 'active' where user_id = 'adadadad-0000-4000-8000-000000000dad';

-- PA: A(입력 있음, 답변 있음) / PB: B / PC: A(한도 시험, 입력 없음) / PD: A(합계 시험)
insert into public.projects (id, owner_id, task_name) values
  ('11111111-0000-4000-8000-000000000d11', 'a1a1a1a1-0000-4000-8000-000000000da1', 'Docs A'),
  ('22222222-0000-4000-8000-000000000d22', 'b2b2b2b2-0000-4000-8000-000000000db2', 'Docs B'),
  ('33333333-0000-4000-8000-000000000d33', 'a1a1a1a1-0000-4000-8000-000000000da1', 'Docs A 개수'),
  ('44444444-0000-4000-8000-000000000d44', 'a1a1a1a1-0000-4000-8000-000000000da1', 'Docs A 합계');
insert into public.artifacts (project_id, stage, version, payload) values
  ('11111111-0000-4000-8000-000000000d11', 'input', 1,
   '{"problem":"주간 집계","goal":null,"doc_ids":[],"answers":[{"question_id":"q1","question":"빈도는?","answer":"매주"}]}'),
  ('22222222-0000-4000-8000-000000000d22', 'input', 1, '{"problem":"B 문제","goal":null,"doc_ids":[]}');

create temp table t_docs (k text primary key, v uuid);
grant all on t_docs to authenticated, anon, service_role;

-- ---------------------------------------------------------------------------
-- 권한 단정 (evolve 2차 규칙)
-- ---------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.documents'::regclass), 'documents RLS 켜짐');
select is(has_table_privilege('anon', 'public.documents', 'select'), false, 'anon documents select 없음');
select is(has_table_privilege('authenticated', 'public.documents', 'select'), true, 'authenticated documents select');
select is(has_table_privilege('authenticated', 'public.documents', 'insert'), false, 'authenticated documents insert 없음');
select is(has_table_privilege('authenticated', 'public.documents', 'update'), false, 'authenticated documents update 없음');
select is(has_table_privilege('authenticated', 'public.documents', 'delete'), false, 'authenticated documents delete 없음');
select is(has_column_privilege('authenticated', 'public.documents', 'masked_text', 'update'), false, 'authenticated masked_text update 없음');
select is(has_table_privilege('service_role', 'public.documents', 'select'), false, 'service_role documents select 없음(사용자 토큰으로 읽음)');
select is(has_table_privilege('service_role', 'public.documents', 'insert'), false, 'service_role documents insert 없음(RPC 만)');
select is(has_table_privilege('service_role', 'public.documents', 'update'), false, 'service_role documents update 없음');
select is(has_table_privilege('service_role', 'public.documents', 'delete'), false, 'service_role documents delete 없음');
select is(has_function_privilege('authenticated', 'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute'),
  false, 'agent_add_document: authenticated 없음');
select is(has_function_privilege('anon', 'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute'),
  false, 'agent_add_document: anon 없음');
select is(has_function_privilege('service_role', 'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute'),
  true, 'agent_add_document: service_role');
select is(has_function_privilege('authenticated', 'public.delete_document(uuid)', 'execute'), true, 'delete_document: authenticated');
select is(has_function_privilege('anon', 'public.delete_document(uuid)', 'execute'), false, 'delete_document: anon 없음');
select is(has_function_privilege('authenticated', 'private.write_input(uuid,uuid,jsonb)', 'execute'), false, 'private.write_input: authenticated 없음');
select is(has_function_privilege('service_role', 'private.write_input(uuid,uuid,jsonb)', 'execute'), false, 'private.write_input: service_role 없음');
select is(has_function_privilege('authenticated', 'public.save_input(uuid,text,jsonb)', 'execute'), true, 'save_input: authenticated (유지)');
select ok((select bool_and(array_to_string(proconfig, ',') like '%search_path=""%') from pg_proc
            where oid in ('public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)'::regprocedure,
                          'public.delete_document(uuid)'::regprocedure,
                          'public.save_input(uuid,text,jsonb)'::regprocedure,
                          'public.duplicate_project(uuid)'::regprocedure,
                          'private.write_input(uuid,uuid,jsonb)'::regprocedure,
                          'private.sync_input_doc_ids(uuid,uuid)'::regprocedure,
                          'private.project_doc_ids(uuid)'::regprocedure)),
  '함수 search_path 고정');

-- ---------------------------------------------------------------------------
-- agent_add_document (service_role)
-- ---------------------------------------------------------------------------
set local role service_role;
insert into t_docs values ('d1', ((public.agent_add_document(
  'a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'SOP 매뉴얼.pdf', 'pdf', 'application/pdf', 'sop', 20480,
  E'담당자 연락처 [전화번호]\n메일 [이메일]', '[{"type":"phone","count":1},{"type":"email","count":1}]')) ->> 'id')::uuid);
select ok((select v from t_docs where k = 'd1') is not null, '[DOC-01] 추가 -> id 반환');
select is((public.agent_add_document(
  'a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  '붙여넣기', 'paste', 'text/plain', 'other', 0, '정책 본문', null) ->> 'chars'),
  '5', '[DOC-01] findings null -> [], chars = char_length');
select throws_ok($$select public.agent_add_document('b2b2b2b2-0000-4000-8000-000000000db2', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, '본문', '[]')$$,
  'P0002', 'not_found', '[DOC-03] B 명의로 A 작업에 추가 -> not_found');
select throws_ok($$select public.agent_add_document('c3c3c3c3-0000-4000-8000-000000000dc3', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, '본문', '[]')$$,
  '42501', 'forbidden', '[거부] pending 사용자');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.exe', 'exe', 'application/x', 'other', 1, '본문', '[]')$$,
  '22023', 'invalid_document', '[거부] source 허용 외');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  E'a\nb.txt', 'txt', 'text/plain', 'other', 1, '본문', '[]')$$,
  '22023', 'invalid_document', '[거부] 파일명 제어문자');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  repeat('가', 201), 'txt', 'text/plain', 'other', 1, '본문', '[]')$$,
  '22023', 'invalid_document', '[거부] 파일명 201자');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 10485761, '본문', '[]')$$,
  '22023', 'invalid_document', '[거부] byte_size 10MB 초과');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'bogus', 1, '본문', '[]')$$,
  '22023', 'invalid_document', '[거부] type_tag 허용 외');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, E'  \n\t ', '[]')$$,
  '22023', 'empty_text', '[DOC-02] 빈 텍스트');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, repeat('가', 100001), '[]')$$,
  '22023', 'document_too_long', '[DOC-02] 100,001자');
select throws_ok(format($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, %L, '[]')$$, '본문' || chr(1) || '끝'),
  '22023', 'invalid_text', '[거부] 본문 제어문자(U+0001)');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, '본문', '[{"type":"name","count":1}]')$$,
  '22023', 'invalid_findings', '[거부] findings 유형 허용 외');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, '본문', '[{"type":"phone","count":"1"}]')$$,
  '22023', 'invalid_findings', '[거부] findings count 문자열');

-- 개수 한도: PC 에 5개 -> 6번째 거부 (input 이 없던 작업은 input v1 이 생긴다)
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '33333333-0000-4000-8000-000000000d33', 'c1.txt', 'txt', 'text/plain', 'other', 1, '하나', '[]')$$, '개수 1');
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '33333333-0000-4000-8000-000000000d33', 'c2.txt', 'txt', 'text/plain', 'other', 1, '둘', '[]')$$, '개수 2');
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '33333333-0000-4000-8000-000000000d33', 'c3.txt', 'txt', 'text/plain', 'other', 1, '셋', '[]')$$, '개수 3');
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '33333333-0000-4000-8000-000000000d33', 'c4.txt', 'txt', 'text/plain', 'other', 1, '넷', '[]')$$, '개수 4');
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '33333333-0000-4000-8000-000000000d33', 'c5.txt', 'txt', 'text/plain', 'other', 1, '다섯', '[]')$$, '개수 5');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '33333333-0000-4000-8000-000000000d33', 'c6.txt', 'txt', 'text/plain', 'other', 1, '여섯', '[]')$$,
  '54000', 'document_limit', '[DOC-02] 6번째 문서 -> document_limit');
select is((select jsonb_array_length(payload -> 'doc_ids') || '/' || (payload ->> 'problem') || '/' || version::text
             from public.artifacts where project_id = '33333333-0000-4000-8000-000000000d33' and stage = 'input'
             order by version desc limit 1),
  '5//1', '입력 없던 작업: input v1 생성(problem 빈 값), doc_ids 5개');

-- 합계 한도: 60,000 + 40,000 = 100,000 허용, +1 거부
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '44444444-0000-4000-8000-000000000d44', 's1.txt', 'txt', 'text/plain', 'other', 1, repeat('가', 60000), '[]')$$, '합계 60,000');
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '44444444-0000-4000-8000-000000000d44', 's2.txt', 'txt', 'text/plain', 'other', 1, repeat('나', 40000), '[]')$$, '합계 100,000 (경계 허용)');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '44444444-0000-4000-8000-000000000d44', 's3.txt', 'txt', 'text/plain', 'other', 1, '다', '[]')$$,
  '54000', 'document_total_limit', '[DOC-02] 합계 100,001자 -> document_total_limit');

-- service_role 테이블 직접 접근 없음
select throws_ok($$select count(*) from public.documents$$, '42501', null, '[거부] service_role documents select');
select throws_ok($$insert into public.documents (project_id, owner_id, filename, source, chars, masked_text)
  values ('11111111-0000-4000-8000-000000000d11', 'a1a1a1a1-0000-4000-8000-000000000da1', 'x', 'txt', 1, 'x')$$,
  '42501', null, '[거부] service_role documents insert');
reset role;

-- input doc_ids (PA): 문서 2개, 답변 유지
select is((select jsonb_array_length(payload -> 'doc_ids') from public.artifacts
            where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input' order by version desc limit 1),
  2, '[DOC-01] input doc_ids 에 문서 2개');
select ok((select payload -> 'doc_ids' ? (select v::text from t_docs where k = 'd1') from public.artifacts
            where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input' order by version desc limit 1),
  '[DOC-01] doc_ids 에 첫 문서 id');
select is((select jsonb_array_length(payload -> 'answers') from public.artifacts
            where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input' order by version desc limit 1),
  1, '문서 추가가 답변을 지우지 않음');
select is((select count(*)::int from public.artifacts where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input'),
  1, '분석 전이면 같은 version 갱신(save_input 버전 규칙)');
select ok((select masked_text = E'담당자 연락처 [전화번호]\n메일 [이메일]' from public.documents where id = (select v from t_docs where k = 'd1')),
  '마스킹본 그대로 저장(원문 컬럼 없음)');
select is((select count(*)::int from information_schema.columns
            where table_schema = 'public' and table_name = 'documents' and column_name in ('text', 'raw_text', 'content', 'original_text')),
  0, '[SEC-09] 원문 컬럼 없음');
select is((select count(*)::int from public.audit_logs where action = 'document.add' and target = (select v::text from t_docs where k = 'd1')),
  1, 'audit document.add 1건');
select ok((select not (detail::text like '%SOP 매뉴얼%') from public.audit_logs where action = 'document.add' and target = (select v::text from t_docs where k = 'd1')),
  'audit detail 에 파일명 없음');

-- ---------------------------------------------------------------------------
-- RLS / authenticated
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000da1","role":"authenticated"}', true);
select is((select count(*)::int from public.documents where project_id = '11111111-0000-4000-8000-000000000d11'), 2, '[허용] A 본인 문서 조회 2건');
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  'x.txt', 'txt', 'text/plain', 'other', 1, '본문', '[]')$$,
  '42501', null, '[DOC-04] authenticated agent_add_document -> 42501');
select throws_ok($$insert into public.documents (project_id, owner_id, filename, source, chars, masked_text)
  values ('11111111-0000-4000-8000-000000000d11', 'a1a1a1a1-0000-4000-8000-000000000da1', 'x', 'txt', 1, '원문')$$,
  '42501', null, '[DOC-04] authenticated documents insert -> 42501');
select throws_ok(format($$update public.documents set masked_text = '원문' where id = %L$$, (select v from t_docs where k = 'd1')),
  '42501', null, '[DOC-04] authenticated documents update -> 42501');

-- DOC-05: save_input 은 doc_ids 를 바꾸지 않는다
select is((public.save_input('11111111-0000-4000-8000-000000000d11', null, '{"problem":"주간 집계","goal":null,"doc_ids":[]}')).payload -> 'doc_ids',
  (select payload -> 'doc_ids' from public.artifacts where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input' order by version desc limit 1),
  '[DOC-05] doc_ids [] 를 보내도 서버 목록 유지');
select is(jsonb_array_length((public.save_input('11111111-0000-4000-8000-000000000d11', null,
            '{"problem":"주간 집계","goal":null,"doc_ids":["99999999-0000-4000-8000-000000000999"]}')).payload -> 'doc_ids'),
  2, '[DOC-05] 임의 uuid 를 보내도 무시(2개 유지)');
select is(jsonb_array_length((public.save_input('11111111-0000-4000-8000-000000000d11', null,
            '{"problem":"주간 집계","goal":null}')).payload -> 'doc_ids'),
  2, '[DOC-05] doc_ids 생략 -> 유지');
select is((select count(*)::int from public.artifacts where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input'),
  1, '같은 내용 재저장 -> 새 version 없음');
select is(jsonb_array_length((public.save_input('11111111-0000-4000-8000-000000000d11', null,
            '{"problem":"주간 집계","goal":null}')).payload -> 'answers'),
  1, '[회귀] answers 생략 -> 유지');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-000000000d11', null, '{"problem":"x","doc_ids":["d1"]}')$$,
  '22023', 'invalid_payload', '[M2 회귀] doc_ids 형식(uuid 아님) -> invalid_payload');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-000000000d11', null, '{"problem":"x","doc_ids":"x"}')$$,
  '22023', 'invalid_payload', '[거부] doc_ids 배열 아님');
select throws_ok($$select public.save_input('11111111-0000-4000-8000-000000000d11', null, '{"problem":"x","extra":1}')$$,
  '22023', 'invalid_payload', '[M2 회귀] 허용 외 키');

-- B: A 문서 조회·삭제
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-000000000db2","role":"authenticated"}', true);
select is((select count(*)::int from public.documents where project_id = '11111111-0000-4000-8000-000000000d11'), 0, '[DOC-03] B 가 A 문서 조회 -> 0건');
select throws_ok(format($$select public.delete_document(%L)$$, (select v from t_docs where k = 'd1')),
  'P0002', 'not_found', '[DOC-03] B 가 A 문서 삭제 -> not_found');

-- admin 직접 읽기 없음 (M4 C1·P12·SEC-F-13 — 문서 메타데이터는 admin_view_project 로만)
select set_config('request.jwt.claims', '{"sub":"adadadad-0000-4000-8000-000000000dad","role":"authenticated"}', true);
select is((select count(*)::int from public.documents where project_id = '11111111-0000-4000-8000-000000000d11'), 0, '[거부] admin 도 타인 문서 직접 조회 0건 (M4)');

-- pending
select set_config('request.jwt.claims', '{"sub":"c3c3c3c3-0000-4000-8000-000000000dc3","role":"authenticated"}', true);
select is((select count(*)::int from public.documents), 0, '[거부] pending 사용자 문서 0건');
select throws_ok(format($$select public.delete_document(%L)$$, (select v from t_docs where k = 'd1')),
  '42501', 'forbidden', '[거부] pending delete_document');
reset role;

-- ---------------------------------------------------------------------------
-- 분석 뒤 문서 추가 -> input 새 version, 분석 stale
-- ---------------------------------------------------------------------------
select pg_sleep(0.01);
insert into public.artifacts (project_id, stage, version, payload)
values ('11111111-0000-4000-8000-000000000d11', 'analysis', 1, '{"as_is":["x"]}');
set local role service_role;
insert into t_docs values ('d3', ((public.agent_add_document(
  'a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11',
  '규정.md', 'md', 'text/markdown', 'policy', 300, '규정 본문', '[]')) ->> 'id')::uuid);
reset role;
select is((select max(version) from public.artifacts where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input'),
  2, '[C12] 분석 뒤 문서 추가 -> input version 2');
select is((select o_state from private.step_states('11111111-0000-4000-8000-000000000d11') where o_step = 2),
  'stale', '[C12] 분석 재실행 필요(stale)');

-- ---------------------------------------------------------------------------
-- DOC-06 delete_document (A)
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000da1","role":"authenticated"}', true);
select is((public.delete_document((select v from t_docs where k = 'd1')) ->> 'id'),
  (select v::text from t_docs where k = 'd1'), '[DOC-06] A 본인 문서 삭제');
select is((select count(*)::int from public.documents where id = (select v from t_docs where k = 'd1')), 0, '삭제된 문서는 소유자에게도 안 보임');
select is((public.delete_document((select v from t_docs where k = 'd1')) ->> 'id'),
  (select v::text from t_docs where k = 'd1'), '같은 문서 다시 삭제 -> 멱등');
select throws_ok($$select public.delete_document('99999999-0000-4000-8000-000000000999')$$,
  'P0002', 'not_found', '[거부] 없는 문서');
reset role;
select ok((select deleted_at is not null and masked_text = '' and findings = '[]'::jsonb
             from public.documents where id = (select v from t_docs where k = 'd1')),
  '[DOC-06] deleted_at, masked_text 비움, findings []');
select ok((select not (payload -> 'doc_ids' ? (select v::text from t_docs where k = 'd1'))
             and jsonb_array_length(payload -> 'doc_ids') = 2
             from public.artifacts where project_id = '11111111-0000-4000-8000-000000000d11' and stage = 'input'
             order by version desc limit 1),
  '[DOC-06] doc_ids 에서 제거(남은 2개)');
select is((select count(*)::int from public.audit_logs where action = 'document.delete' and target = (select v::text from t_docs where k = 'd1')),
  1, 'audit document.delete 1건(멱등 재호출은 기록 없음)');
-- 삭제 뒤 개수 한도에서 빠진다
set local role service_role;
select lives_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '11111111-0000-4000-8000-000000000d11', 'r.txt', 'txt', 'text/plain', 'other', 1, '다시', '[]')$$,
  '삭제 뒤 추가 가능');
reset role;
-- 제약: 삭제된 문서에 본문을 되살릴 수 없다
select throws_ok(format($$update public.documents set masked_text = 'x' where id = %L$$, (select v from t_docs where k = 'd1')),
  '23514', null, '[제약] 삭제 문서 본문 비움 유지(postgres 도 위반)');

-- ---------------------------------------------------------------------------
-- 삭제된 작업 / duplicate_project
-- ---------------------------------------------------------------------------
insert into t_docs values ('d44', (select id from public.documents where project_id = '44444444-0000-4000-8000-000000000d44' order by created_at limit 1));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-000000000da1","role":"authenticated"}', true);
insert into t_docs values ('dup', (public.duplicate_project('11111111-0000-4000-8000-000000000d11')).id);
select is((select payload -> 'doc_ids' from public.artifacts a
            where a.project_id = (select v from t_docs where k = 'dup') and a.stage = 'input'),
  '[]'::jsonb, '[#18] 복사본 input doc_ids = [] (문서 미복사)');
update public.projects set deleted_at = now() where id = '44444444-0000-4000-8000-000000000d44';
select is((select count(*)::int from public.documents where project_id = '44444444-0000-4000-8000-000000000d44'), 0, '삭제된 작업의 문서 0건(RLS)');
select throws_ok(format($$select public.delete_document(%L)$$, (select v from t_docs where k = 'd44')),
  'P0002', 'not_found', '[거부] 삭제된 작업의 문서 삭제 -> not_found');
reset role;
set local role service_role;
select throws_ok($$select public.agent_add_document('a1a1a1a1-0000-4000-8000-000000000da1', '44444444-0000-4000-8000-000000000d44', 'z.txt', 'txt', 'text/plain', 'other', 1, '본문', '[]')$$,
  '55000', 'project_deleted', '[거부] 삭제된 작업에 추가');
reset role;

select * from finish();
rollback;
