-- =============================================================================
-- M3a 재작업 3: service_role 에 public.profiles 조회 권한 (컬럼 단위)
--   원인: Edge Function llm-proxy 의 _shared/auth.ts requireAdmin 이 서비스 클라이언트로
--         profiles.select('role,status').eq('user_id', ...) 를 호출할 때 42501(HTTP 403).
--         M1(20261214000100_auth_core.sql)은 profiles 에 anon·authenticated 권한만 다뤘고
--         service_role 에는 grant 가 없다. 이 프로젝트는 새 테이블에 service_role 기본 권한이
--         자동으로 붙지 않는 것으로 보인다(artifacts·llm_settings 는 명시 grant 로 동작).
--   선택: 테이블 전체 SELECT 대신 컬럼 단위 SELECT (user_id, role, status).
--         이유 - 현재 service_role 로 profiles 를 읽는 코드는 requireAdmin 한 곳뿐이고,
--         조회 컬럼(role, status)과 필터 컬럼(user_id, WHERE 에도 SELECT 권한 필요)만 쓴다.
--         email·name·department_id 등 개인정보 컬럼은 서비스 키로도 읽지 못하게 둔다(최소 권한).
--         M3b 이후 다른 컬럼이 필요하면 새 마이그레이션으로 컬럼을 추가한다.
--   service_role 은 BYPASSRLS 라 RLS 정책 추가는 필요 없다. 쓰기 권한은 주지 않는다.
--   멱등: GRANT 는 이미 있는 권한에 다시 실행해도 오류 없이 그대로다. SQL Editor 파일째 실행 가능.
-- =============================================================================

grant select (user_id, role, status) on table public.profiles to service_role;

-- 확인 (모두 true 기대, email 은 false 기대):
--   select has_column_privilege('service_role', 'public.profiles', 'user_id', 'select'),
--          has_column_privilege('service_role', 'public.profiles', 'role',    'select'),
--          has_column_privilege('service_role', 'public.profiles', 'status',  'select'),
--          has_column_privilege('service_role', 'public.profiles', 'email',   'select');
