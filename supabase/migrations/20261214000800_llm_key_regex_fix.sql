-- =============================================================================
-- M3a 재작업 1  private.llm_clean_api_key 정규식 반복 상한 수정
--   증상: admin_create_llm_setting / admin_rotate_llm_key 호출 시
--         400 {"code":"2201B","message":"invalid regular expression: invalid repetition count(s)"}
--   원인: 20261214000600 의 '^[!-~]{20,512}$' — Postgres 정규식 반복 횟수 상한은 255(RE_DUP_MAX).
--   수정: 같은 시그니처·같은 의미(앞뒤 공백·줄바꿈 제거 후 인쇄 가능 ASCII [!-~] 만, 길이 20~512).
--         정규식은 '^[!-~]+$' 로 문자 종류만, 길이는 char_length 로 검사한다.
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행 (또는 npx supabase db push). 여러 번 실행해도 안전.
-- =============================================================================

create or replace function private.llm_clean_api_key(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
           when p is null then null
           when btrim(p, E' \t\r\n') ~ '^[!-~]+$'
                and char_length(btrim(p, E' \t\r\n')) between 20 and 512 then btrim(p, E' \t\r\n')
           else null
         end;
$$;

revoke execute on function private.llm_clean_api_key(text) from public, anon, authenticated;
