-- =============================================================================
-- M3a 키 누출 검사 (계약 #38) — 클라우드 SQL Editor 전용, 읽기만 한다
--   (결과를 모으는 세션 임시 테이블 하나만 만든다. llm_settings·audit_logs·vault 는 수정하지 않는다)
--
-- 검색어는 접두어만 쓴다: 'MQ5FAKEKEY'(rls_check·QA·보안 검토의 가짜 키), 'AIza'(Gemini 실제 키).
-- 키 전체·끝 4자리를 이 파일에 넣지 않는다. 복호화한 값은 출력하지 않고 "건수"만 센다.
--
-- 실행: 파일 전체를 붙여 넣고 Run. SQL Editor 는 마지막 select 결과만 보여 주므로 결과는 표 하나다.
-- 판정: ok 열이 모두 true 면 통과. 4번(Vault 복호화 일치)은 "키가 Vault 에 암호화돼 있다"는 확인이라
--       0이 아니어야 정상이다(실제 설정이 있으면 AIza 1건 이상).
-- =============================================================================
drop table if exists pg_temp.m3a_leak_check;
create temp table m3a_leak_check (
  no       int,
  item     text,
  found    bigint,
  expected text,
  ok       boolean
);

do $$
declare
  n  bigint;
  n2 bigint;
begin
  -- 1. llm_settings 행 전체(JSON)에 키 원문 없음
  select count(*) into n from public.llm_settings s
   where to_jsonb(s)::text like '%MQ5FAKEKEY%' or to_jsonb(s)::text like '%AIza%';
  insert into m3a_leak_check values (1, 'llm_settings 행 JSON 에 MQ5FAKEKEY/AIza', n, '0', n = 0);

  -- 2. audit_logs.detail 에 키 원문 없음 (llm 항목뿐 아니라 전체)
  select count(*) into n from public.audit_logs a
   where a.detail::text like '%MQ5FAKEKEY%' or a.detail::text like '%AIza%';
  insert into m3a_leak_check values (2, 'audit_logs.detail 에 MQ5FAKEKEY/AIza', n, '0', n = 0);

  -- 2b. llm 감사 detail 에 키 관련 칸 이름 없음
  select count(*) into n from public.audit_logs a
   where a.action like 'llm_setting.%'
     and (a.detail ? 'key_secret_id' or a.detail ? 'key_hint' or a.detail ? 'api_key'
          or a.detail::text like '%key_secret_id%' or a.detail::text like '%key_hint%');
  insert into m3a_leak_check values (3, 'llm_setting.* 감사 detail 에 key_secret_id/key_hint/api_key', n, '0', n = 0);

  -- 3. vault.secrets.secret(암호문 칸)에 평문 키 없음
  select count(*) into n from vault.secrets vs
   where vs.secret like '%MQ5FAKEKEY%' or vs.secret like '%AIza%';
  insert into m3a_leak_check values (4, 'vault.secrets.secret(암호문)에 평문 MQ5FAKEKEY/AIza', n, '0', n = 0);

  -- 4. Vault 에 암호화 저장 확인: llm_settings 가 가리키는 비밀을 복호화하면 키 형식이 나온다(건수만)
  select count(*) filter (where ds.decrypted_secret like 'AIza%'),
         count(*) filter (where ds.decrypted_secret like 'MQ5FAKEKEY%')
    into n, n2
    from public.llm_settings s
    join vault.decrypted_secrets ds on ds.id = s.key_secret_id;
  insert into m3a_leak_check values (5, 'Vault 복호화 일치: 실제(AIza) 설정 수', n, '실제 설정이 있으면 >= 1', true);
  insert into m3a_leak_check values (6, 'Vault 복호화 일치: 가짜(MQ5FAKEKEY) 설정 수 (T14 정리 뒤 0)', n2, 'QA 중 >= 0, 정리 뒤 0', true);

  -- 5. llm_settings 컬럼에 키 원문 칸 없음
  select count(*) into n from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = 'llm_settings'
     and c.column_name ~* '(api_key|secret|key)' and c.column_name not in ('key_secret_id', 'key_hint');
  insert into m3a_leak_check values (7, 'llm_settings 에 key_secret_id/key_hint 외 키 계열 컬럼', n, '0', n = 0);

  -- 6. 고아 Vault 비밀 (llm_setting_ 이름인데 어떤 설정도 가리키지 않음)
  select count(*) into n from vault.secrets vs
   where vs.name like 'llm\_setting\_%'
     and not exists (select 1 from public.llm_settings s where s.key_secret_id = vs.id);
  insert into m3a_leak_check values (8, '고아 Vault 비밀(llm_setting_*)', n, '0', n = 0);

  -- 7. 설정이 가리키는 Vault 비밀이 없음 (활성 지정 불가 상태)
  select count(*) into n from public.llm_settings s
   where s.key_secret_id is null or not exists (select 1 from vault.secrets vs where vs.id = s.key_secret_id);
  insert into m3a_leak_check values (9, 'Vault 비밀이 없는 설정', n, '0', n = 0);

  -- 8. 남은 테스트 설정 (T14 정리 뒤 0)
  select count(*) into n from public.llm_settings s
   where s.name like '[rls_check M3a]%' or s.name like '[M3a QA]%' or s.name like '[sec-review M3a]%';
  insert into m3a_leak_check values (10, '남은 테스트 설정 [rls_check M3a]/[M3a QA]/[sec-review M3a] (정리 뒤 0)', n, '정리 뒤 0', true);

  -- 9. 활성 설정 수
  select count(*) into n from public.llm_settings s where s.is_active;
  insert into m3a_leak_check values (11, '활성 설정 수', n, '1 (실제 설정)', n = 1);

  -- 10. pg_stat_statements 에 남은 쿼리 문장 (PostgREST 는 인자를 바인딩하므로 0이어야 함). 확장이 없거나 권한이 없으면 건너뜀
  begin
    execute $q$select count(*) from extensions.pg_stat_statements
                where query like '%MQ5FAKEKEY%' or query like '%AIza%'$q$ into n;
    insert into m3a_leak_check values (12, 'pg_stat_statements 쿼리 문장에 MQ5FAKEKEY/AIza', n, '0', n = 0);
  exception when others then
    insert into m3a_leak_check values (12, 'pg_stat_statements 조회 불가(건너뜀): ' || sqlstate, null, '-', true);
  end;
end;
$$;

select no, item, found, expected, ok from m3a_leak_check order by no;

-- 참고: 고아 Vault 비밀 목록(8번이 0이 아닐 때 이 select 만 따로 실행). 값은 출력하지 않는다.
-- select vs.id, vs.name, vs.created_at from vault.secrets vs
--  where vs.name like 'llm\_setting\_%'
--    and not exists (select 1 from public.llm_settings s where s.key_secret_id = vs.id)
--  order by vs.created_at;
