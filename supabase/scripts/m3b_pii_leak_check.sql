-- =============================================================================
-- M3b-1 개인정보·키 누출 검사 (작업표 T9, PII-01·U12) — 클라우드 SQL Editor 전용, 읽기만 한다
--   (결과를 모으는 세션 임시 테이블 하나만 만든다. 업무 테이블은 수정하지 않는다)
--
-- 대상: runs.state, run_logs.payload·summary, artifacts.payload(stage <> 'input' — STEP 1 입력은 사용자가 쓴 원문을
--       그대로 저장하는 것이 정상이다), audit_logs.detail,
--       (M3b-2 T23) documents.masked_text·filename·findings (업로드 때 Edge 가 마스킹한 본문만 저장돼야 한다 — SEC-09, U25)
-- 검색어: 평가셋 case-04 의 누출 검사 문자열 19개(eval/cases/case-04.json pii.leak_probes, 모두 가짜 값)
--         + 키 접두어 'MQ5FAKEKEY'(테스트 가짜 키), 'AIza'(Gemini 실제 키). 키 전체·끝자리는 이 파일에 넣지 않는다.
-- 순서(U12): Edge·Postgres 로그 CLI 전체 레코드 검사를 먼저 한 뒤 이 파일을 실행한다(M3a 보안 T14 확인 1).
-- 판정: ok 열이 모두 true 면 통과(보안 검토가 의도적으로 만든 항목은 결과 표에 따로 표시해 제외).
-- 실행: 파일 전체를 붙여 넣고 Run. SQL Editor 는 마지막 select 결과만 보여 준다.
-- =============================================================================
drop table if exists pg_temp.m3b_leak_check;
create temp table m3b_leak_check (
  probe    text,
  target   text,
  found    bigint,
  expected text,
  ok       boolean
);

do $$
declare
  probes text[] := array[
    '990230-1000001', '9902301000001', '990230-1',
    '850231-5000002', '8502315000002', '850231-5',
    '010-0000-1234', '01000001234', '0000-1234',
    '02-0000-5678', '0200005678', '0000-5678',
    'fake.user01',
    '999-000000-00-001', '99900000000001', '000000-00-001',
    '4111-1111-1111-1111', '4111111111111111',
    'M00000001',
    'MQ5FAKEKEY', 'AIza'
  ];
  p text;
  n bigint;
begin
  foreach p in array probes loop
    select count(*) into n from public.runs r where strpos(r.state::text, p) > 0;
    insert into m3b_leak_check values (p, 'runs.state', n, '0', n = 0);

    select count(*) into n from public.run_logs l
     where strpos(l.payload::text, p) > 0 or strpos(l.summary, p) > 0;
    insert into m3b_leak_check values (p, 'run_logs.payload/summary', n, '0', n = 0);

    select count(*) into n from public.artifacts a
     where a.stage <> 'input' and strpos(a.payload::text, p) > 0;
    insert into m3b_leak_check values (p, 'artifacts.payload (input 제외)', n, '0', n = 0);

    select count(*) into n from public.audit_logs g where strpos(coalesce(g.detail::text, ''), p) > 0;
    insert into m3b_leak_check values (p, 'audit_logs.detail', n, '0', n = 0);

    -- M3b-2: 참고문서 본문·파일명·탐지 결과 (삭제된 문서 포함)
    select count(*) into n from public.documents d
     where strpos(d.masked_text, p) > 0 or strpos(d.filename, p) > 0 or strpos(d.findings::text, p) > 0;
    insert into m3b_leak_check values (p, 'documents.masked_text/filename/findings', n, '0', n = 0);
  end loop;

  -- M3b-2: 삭제된 문서는 본문을 남기지 않는다(documents_deleted_chk 와 같은 조건, 판정)
  select count(*) into n from public.documents d where d.deleted_at is not null and (d.masked_text <> '' or d.findings <> '[]'::jsonb);
  insert into m3b_leak_check values ('(삭제 문서 본문)', 'documents deleted_at not null', n, '0', n = 0);
  -- 참고(판정 아님): 문서 마스킹 토큰 — case-04 값으로 add_document 를 했다면 1 이상
  select count(*) into n from public.documents d where strpos(d.masked_text, '[주민번호]') > 0;
  insert into m3b_leak_check values ('[주민번호] (참고)', 'documents.masked_text', n, 'DOC-01 실행 시 1 이상', true);

  -- 참고(판정 아님): 마스킹 토큰이 실제로 남아 있는지 — PII 사례(case-04)를 실행했다면 1 이상
  select count(*) into n from public.run_logs l where strpos(l.payload::text, '[주민번호]') > 0;
  insert into m3b_leak_check values ('[주민번호] (참고)', 'run_logs.payload', n, 'PII 사례 실행 시 1 이상', true);
  select count(*) into n from public.runs r where strpos(r.state::text, '[주민번호]') > 0;
  insert into m3b_leak_check values ('[주민번호] (참고)', 'runs.state', n, 'PII 사례 실행 시 1 이상', true);
end;
$$;

select probe, target, found, expected, ok
  from m3b_leak_check
 order by ok, probe, target;
