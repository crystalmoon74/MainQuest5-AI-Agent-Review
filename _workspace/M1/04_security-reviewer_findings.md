# M1 보안 검토 (M1-T10, 변경분)

- 검토일: 2026-12-14 / 검토자: security-reviewer (단일 검토자 — 항목마다 스스로 반박을 시도했고, 그 결과를 함께 적음)
- 범위: `supabase/migrations/*.sql`, `supabase/scripts/*.sql`, `supabase/seed.sql`, `supabase/tests/rest/rls_check.mjs`, `web/**`, `.gitignore`, `.env.example`, `_workspace/M1/qa/*`
- 기준: PRD §12 SEC-01·02·03·08, AUTH-01~05, 작업표 T10 점검 초점, `mq5-security-audit` 점검 관점 A(인증·권한)·B(비밀값)·C(입력·출력)·F(배포 설정)
- 방법: 정적 검토(파일·줄 번호), 저장소 비밀값 스캔(.env 값과 대조하되 값은 출력하지 않음), 클라우드 프로젝트 대상 REST 요청(anon(publishable) 키와 테스트 계정만 사용, service_role 키 없음)
- 데이터 변경: 새 테스트 계정 1개 생성 `mq5test-sec1-mxmx0hua@example.test` (pending, user_metadata에 role=admin이 남아 있음. 정리 패턴 `mq5test-%@example.test`에 포함됨). 그 밖의 쓰기 시도는 모두 "현재 값과 같은 값" 또는 존재하지 않는 행(`id=lt.0`)을 대상으로 했고, 모두 거부되거나 0행이었다. 비밀번호 강도 확인용 가입 2건은 트리거가 거부해 계정이 만들어지지 않았다(500).
- 증적에서 비밀값 처리: 프로젝트 URL·키·비밀번호·토큰은 이 문서에 적지 않았다. 요청 스크립트는 scratchpad에만 두었고, 출력에서 토큰·키·비밀번호를 가렸다.

## 요약: 높음 1 · 중간 1 · 낮음 5 · 정보 3 — 조치 완료 0, 신규 10

| ID | 심각도 | 제목 | 담당 |
|----|-------|-----|-----|
| SEC-F-01 | **높음** | 운영 겸용 프로젝트의 유일한 활성 관리자가 저장소에 적힌 예시 비밀번호를 쓰는 테스트 계정임 | backend-dev (+ 사용자/오케스트레이터: 비밀번호 교체) |
| SEC-F-02 | **중간** | 이메일 확인이 꺼져 있고 누구나 가입할 수 있음 → 다른 직원 메일로 가입해 승인을 받아 내는 사칭이 가능 | backend-dev (M6 Auth 설정) / frontend-dev (M4 목록 표시) |
| SEC-F-03 | 낮음 (M4에서 중간으로 오름) | 클릭재킹 방어 없음 (meta CSP로는 frame-ancestors를 걸 수 없음) | frontend-dev |
| SEC-F-04 | 낮음 | CSP 허용 범위가 넓음 (script-src jsdelivr 전체, connect-src `*.supabase.co`) | frontend-dev |
| SEC-F-05 | 낮음 | 서버 비밀번호 정책(6자, 문자 조건 없음)이 화면 규칙(8자 + 영문·숫자)보다 약함 | backend-dev (대시보드 설정 안내) |
| SEC-F-06 | 낮음 | 로그인·권한 변경 감사가 호출하는 쪽의 협조에 의존함 (API로 직접 로그인하면 기록 없음) | backend-dev |
| SEC-F-07 | 낮음 | `seed.sql`(알려진 비밀번호의 관리자 생성)을 클라우드에서 실행하지 못하게 막는 장치 없음 | backend-dev |
| SEC-F-08 | 정보 | `safeUrl()`의 `//` 차단은 `/\host`로 우회되며, http(s) 절대 URL을 허용하므로 실제 효과가 없음 | frontend-dev |
| SEC-F-09 | 정보 | user_metadata에 role/status가 들어갈 수 있음 (지금 DB는 무시함) — 앞으로 권한 판정에 쓰지 말 것 | backend-dev |
| SEC-F-10 | 정보 | 사용자가 본인 부서를 바꿔도 승인·감사 기록이 없음 | backend-dev (M4 결정) |

## T10 점검표

| 점검 항목 | 판정 | 근거 |
|---------|-----|-----|
| security definer 함수 `search_path` | 통과 | 함수 5개 모두 `set search_path = ''`이고 객체를 스키마로 한정함: `is_admin`(auth_core.sql:103-117), `is_active_user`(:119-132), `handle_new_user`(:144-186), `handle_user_email_change`(:196-208), `admin_update_profile`(audit_admin.sql:70-134), `record_login`(:144-174). invoker 함수 3개도 `search_path=''` |
| security definer EXECUTE 권한 | 통과 | 모두 `public, anon, authenticated`에서 회수한 뒤 필요한 역할에만 다시 줌 (auth_core.sql:134-137, 188, 210 / audit_admin.sql:136-137, 176-177). 실제 확인(S3): anon으로 `rpc/is_admin`, `is_active_user`, `admin_update_profile`, `record_login` 호출 → 모두 401 `42501 permission denied for function`. 트리거 함수(`handle_new_user`, `set_updated_at`) → 404 `PGRST202`(RPC로 노출 안 됨) |
| metadata로 role/status 올리기 | 통과 | 트리거가 role/status를 상수로 넣음(auth_core.sql:181-182). E0/E1: `data.role=admin,status=active`로 가입 → 프로필 `user/pending`. E2/E3: 가입 후 `PUT /auth/v1/user {data:{role:'admin',status:'active'}}` → 200(user_metadata는 바뀜) / 프로필은 `user/pending` 그대로. rls_check AC02-02 통과. 남는 주의점은 SEC-F-09 |
| 컬럼 권한 우회(본인 role/status 변경) | 통과 | `grant update (name, department_id)`(auth_core.sql:229). A1~A5: active 사용자 A가 본인 email·status·role·consent_at·user_id를 PATCH → 모두 403 `42501`. D4: 관리자도 profiles.role을 직접 PATCH → 403 `42501` (감사 로그를 남기는 RPC를 거치지 않는 길이 없음). A6: A가 B 프로필 수정 → 0행. D7: 관리자가 RPC로 자기 status 변경 → 403 `cannot_change_own_status` |
| audit_logs 위·변조 | 통과 (잔여: SEC-F-06) | select 권한만 있음(audit_admin.sql:33-34), 변경 금지 트리거(:43-61). A12/A13: 일반 사용자 PATCH/DELETE → 403 `42501`. D1~D3: 관리자 PATCH/DELETE/POST → 403 `42501`. rls_check AC08-14 통과. 남는 위험: 테이블 소유자(SQL Editor)는 트리거를 끌 수 있음 — 의도된 운영 행위로 받아들임(:41-42 주석) |
| departments anon 노출 범위 | 통과 (정보) | S1: anon `select=*` → 200, 8행, 열 `id,name,active,created_at,updated_at`(개인정보 없음). S2: 비활성 부서 → 0행. P1: pending 사용자도 active 부서 8행. 가입 화면에 필요한 공개 범위로 판단 |
| `web/config.js`·저장소에 service_role/DB 비밀번호 없음 | 통과 (예외: SEC-F-01) | `.env`의 각 값을 저장소 전체 파일과 대조(값은 출력 안 함): publishable 키는 `web/config.local.js`(.gitignore:10에 등록)에만 있음. `.env`의 SUPABASE_DB_URL은 비어 있음. JWT·`sb_secret_`·`postgres://user:pw@` 패턴 0건. `web/config.js:18-19`는 자리표시자. **단, `.env`의 TEST_PASSWORD가 `.env.example:18`의 예시 값과 같음 → SEC-F-01** |
| 재설정 리디렉트 URL | 미검증 (정보) | 코드: `redirectTo = location.origin + location.pathname + '#/reset'`(api.js:41-43, 280-282). 허용 목록은 대시보드 설정이라 REST로 확인할 수 없음. 확인 방법: 대시보드 Authentication > URL Configuration에서 Redirect URLs가 `http://localhost:5173/**`만 있는지, M6에서 `https://<user>.github.io/<repo>/**`처럼 **저장소 경로까지 고정**한 항목만 추가하는지(`https://*.github.io/**` 금지) 확인. PKCE라서 code가 새어도 verifier 없이는 교환할 수 없어 위험이 낮음. Site URL이 `http://localhost:5173`인 운영 겸용 프로젝트이므로 M6에서 반드시 바꿀 것 |
| CSP | 부분 통과 | index.html:12-15. 인라인 스크립트·스타일 없음, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, SRI·`crossorigin`(:26-31). 남는 문제는 SEC-F-03(frame-ancestors), SEC-F-04(허용 범위) |
| PKCE 흐름 | 통과 | `flowType:'pkce'`(api.js:25-30). code만 가로채서는 세션을 만들 수 없음(verifier가 요청한 브라우저에만 있음) → 로그인 CSRF·세션 고정 방지. 리디렉트 파라미터는 replaceState로 지움(router.js:50-56). `error_description` 원문은 화면에 보이지 않음(main.js:329-335) → 피싱 문구 주입 방지 |
| render.js URL·속성 필터 | 통과 (정보: SEC-F-08) | 문자열은 텍스트 노드로만 넣음(render.js:34-45), inner/outerHTML·srcdoc·문자열 on* 속성·style 속성은 예외를 던짐(:65-85). `javascript:`, 앞에 붙은 제어문자, `java\tscript:` → `#`로 바뀜(Node로 확인). `grep innerHTML/insertAdjacentHTML/localStorage web/js` 0건(QA와 같은 결과) |
| rls_check.mjs가 비밀값을 기록하지 않는지 | 통과 | 토큰을 `SECRETS`에 모아 두고 결과를 저장하기 전에 토큰·비밀번호·anon 키가 들어 있으면 저장을 중단함(rls_check.mjs:466-471). 실패 로그는 `errInfo`/`rowsInfo` 요약만 출력(:166-173). service_role·`sb_secret_` 키는 실행을 거부(:77-89, :106-108). `_workspace/M1/qa/*` 전체 스캔에서 키·비밀번호·JWT 0건. 결과에 `target_host`(project ref)가 들어가지만 ref는 공개값임 |
| GraphQL / OpenAPI 노출 | 통과 | S5: `/graphql/v1` → "pg_graphql extension is not enabled". S6: anon `GET /rest/v1/` → 401 |
| projects 컬럼 우회 | 통과 | A14/A15: 본인 작업의 owner_id·status를 같은 값으로 PATCH해도 403 `42501`. rls_check AC08-11(grade) 통과 |

## 발견 항목

### SEC-F-01: 운영 겸용 프로젝트의 유일한 활성 관리자가 저장소에 적힌 예시 비밀번호를 쓰는 테스트 계정임
- 관점: A, B / 관련 요구: SEC-01, AUTH-04, ADM-01
- 심각도: **높음** (권한 상승: 관리자 권한 획득과 다른 사용자 데이터 열람)
- 위치: `.env.example:18` (TEST_PASSWORD 예시 값, 커밋 대상), `supabase/tests/rest/rls_check.mjs:178-186`(계정 이메일 규칙 `{prefix}-admin@{domain}`, 기본값 :101-102), `.env.example:15-16`(prefix·domain 예시), `supabase/scripts/activate_test_users.sql`(admin/active로 승격)
- 근거:
  - 스캔: 로컬 `.env`의 TEST_PASSWORD 값이 `.env.example`에 그대로 들어 있음 (파일 대조 결과 "SECRET PW in .env.example". 값은 이 문서에 옮기지 않음). 이 값은 흔한 "단어+숫자+기호" 형태로 사전 공격 목록에 있을 만한 수준임.
  - L/L2: `.env`의 TEST_PASSWORD로 `POST /auth/v1/token?grant_type=password`에 `mq5test-admin@example.test` 로그인 → 200, 본인 프로필 `{"role":"admin","status":"active"}`.
  - D5: 이 토큰으로 `GET /rest/v1/profiles` → 4행(전체 사용자). 현재 profiles에 실제 관리자는 없음 → 이 테스트 계정이 운영 프로젝트의 유일한 관리자임.
  - 작업표 C2: 개발과 운영을 한 프로젝트로 운영하고, 테스트 데이터 정리는 M6에서 하기로 함.
- 공격 시나리오: 저장소(.env.example, rls_check.mjs)를 본 사람, 또는 흔한 비밀번호를 넣어 보는 사람이 배포된 번들에서 URL과 publishable 키를 얻는다(키는 공개값이고 M6 GitHub Pages 배포 후 누구나 볼 수 있음). 그 뒤 ① 테스트 관리자로 로그인해 모든 사용자의 프로필(이름·이메일·부서), 모든 작업(이후 M2·M3의 업무 문서·분석 결과 포함), 감사 로그를 읽는다. ② 자기 계정으로 가입한 뒤 `rpc/admin_update_profile`로 `status=active, role=admin`을 준다. 이렇게 만든 관리자는 정리 패턴 `mq5test-%@example.test`에 걸리지 않으므로 M6에서 테스트 계정을 정리해도 남는다. 감사 로그에는 테스트 관리자가 한 행위로 남아 탐지하기 어렵다.
- 권장 조치:
  1. (즉시, 사용자/오케스트레이터) 무작위 긴 비밀번호(예: 24자 이상)로 `.env`의 TEST_PASSWORD를 바꾸고 테스트 계정 4개의 비밀번호를 그 값으로 교체한다(각 계정으로 로그인 → `PUT /auth/v1/user {password}`, 또는 대시보드). 이번 검토에서 만든 계정 `mq5test-sec1-mxmx0hua@example.test`도 같이 정리하거나 교체한다.
  2. (backend-dev) `.env.example`의 `TEST_PASSWORD=`를 빈 값으로 둔다. `rls_check.mjs`의 `loadConfig`는 `.env.example`의 값과 같거나 16자 미만이면 실행을 거부하게 한다.
  3. (backend-dev) 테스트 관리자는 검증할 때만 `admin/active`로 두고, 끝나면 `suspended`로 되돌리는 SQL(`supabase/scripts/`)을 추가한다. 또는 실제 관리자를 부트스트랩한 뒤 테스트 관리자를 정지한다. M6 정리(`cleanup_test_data.sql`)는 "관리자 권한을 가진 모든 계정 목록 확인"까지 하게 바꾼다.
  4. 조치 확인 방법: 예시 값으로 테스트 관리자 로그인 → 400 `invalid_credentials`.
- 반박 시도: (a) "프로젝트 URL이 아직 공개되지 않았다" → publishable 키는 설계상 공개값이고, M6 배포 때 번들에 들어가며, 작업표상 저장소를 Pages로 공개한다. 비공개라는 사실에 기대는 방어는 오래 가지 않음. (b) "지금은 테스트 데이터만 있다" → 맞다. 그래서 지금 당장 새는 데이터는 적다. 그러나 ②로 만든 영구 관리자 계정은 이후 들어오는 실제 데이터에 접근할 수 있고, 프로젝트가 운영 겸용이다. (c) "Supabase 로그인 횟수 제한이 막는다" → 비밀번호를 알면 한 번에 성공하므로 해당 없음. **반박 실패 → confirmed**
- 담당: backend-dev (`.env.example`, `rls_check.mjs`, 정리·정지 SQL) / 사용자·오케스트레이터 (실제 비밀번호 교체 — 클라우드 계정 작업)
- 상태: 신규

### SEC-F-02: 이메일 확인이 꺼져 있고 누구나 가입할 수 있음 → 다른 직원 메일로 가입해 승인을 받아 내는 사칭이 가능
- 관점: A, F / 관련 요구: AUTH-01, AUTH-02, AUTH-06(P1), 작업표 C4
- 심각도: **중간** (조건부: 관리자가 이메일과 이름만 보고 승인하는 경우)
- 위치: 클라우드 Auth 설정, `supabase/config.toml`(`enable_confirmations = false`), `handle_new_user()`(auth_core.sql:144-186, 이메일 도메인·소유 확인 없음)
- 근거: S0 `GET /auth/v1/settings` → `{"disable_signup":false,"mailer_autoconfirm":true,"providers_on":["email"]}`. E0: 존재하지 않는 메일 주소(`...@example.test`)로 가입 → 200, 곧바로 세션 발급(메일 소유를 확인하지 않음). 프로필에 그 이메일이 그대로 들어감(E1).
- 공격 시나리오: 외부인 또는 다른 직원이 실제 직원의 사내 메일 주소(아직 가입하지 않은 사람)와 그 사람 이름, 부서로 가입한다. M4 사용자 관리 화면의 관리자는 "이메일·이름·부서"만 보고 사내 인원이라고 판단해 승인한다. 그러면 공격자는 사칭한 신원으로 서비스를 쓰고, 이후 진짜 직원은 "이미 가입된 이메일"이라 가입할 수 없다. AUTH-06(도메인 제한)이 들어와도 메일 소유를 확인하지 않으면 사내 도메인 메일을 아무나 쓸 수 있다.
- 권장 조치:
  1. (backend-dev, M6 결정 C4) 운영 전에 Confirm email을 켠다. 이를 위해 사용자 지정 SMTP가 필요하다(C3). 켜지 않기로 하면 아래 2를 필수로 한다.
  2. (backend-dev + frontend-dev, M4) 관리자 목록에 "이메일 확인 여부(`auth.users.email_confirmed_at`)"를 보여 준다(security definer 조회 함수 또는 profiles에 복사). 승인 화면에는 "사내 메신저 등 다른 경로로 본인을 확인한 뒤 승인"이라는 안내를 넣는다.
  3. AUTH-06을 구현할 때 가입 트리거뿐 아니라 이메일 변경 시에도 도메인을 검사한다(아래 제외 항목 X-08 참고).
- 반박 시도: "관리자 승인(AUTH-02)이 사람 확인 단계다" → 관리자가 보는 값(이메일·이름·부서)이 전부 가입자가 정한 값이고, 메일 소유를 확인한 흔적이 없어 승인만으로는 사칭을 걸러낼 근거가 부족하다. 승인 단계가 있어서 피해 범위가 줄어드는 것은 인정해 '높음'이 아니라 '중간'으로 판정. **반박 일부 성공(심각도 하향), 문제 자체는 confirmed**
- 담당: backend-dev (Auth 설정·SMTP·조회 함수), frontend-dev (M4 목록 표시)
- 상태: 신규 (C4에 따라 M6에서 결정할 잔여 위험으로 추적)

### SEC-F-03: 클릭재킹 방어 없음 (meta CSP로는 frame-ancestors를 걸 수 없음)
- 관점: C, F / 관련 요구: SEC-03(방어 심층화), ADM-01
- 심각도: 낮음 (M4에서 관리자 승인·역할 변경 버튼이 생기면 **중간**으로 오름)
- 위치: `web/index.html:12-15` (meta CSP), `web/js/main.js` (프레임 감지 코드 없음)
- 근거: CSP 사양상 `frame-ancestors`는 `<meta>`로 전달하면 무시된다. X-Frame-Options도 meta로는 걸 수 없다. GitHub Pages는 응답 헤더를 설정할 수 없다(frontend-dev 기록 #5). `grep -rn "window.top|top !== self|self !== top" web/` → 0건.
- 공격 시나리오: 공격자 페이지가 이 앱을 투명한 iframe으로 싣고, 로그인한 관리자가 다른 버튼을 누른다고 믿게 만들어 실제로는 M4의 "승인" 또는 "관리자 지정" 버튼을 누르게 한다. M1에는 로그아웃 정도만 있어 피해가 작다.
- 권장 조치: (frontend-dev) 기본 CSS로 `#app`을 숨기고, `main.js`가 시작할 때 `window.top === window.self`일 때만 보이게 한다(스크립트가 꺼져 있을 때도 안전한 방식). 프레임 안이면 "새 창에서 열기" 안내만 보여 준다. M6에서 헤더를 설정할 수 있는 호스팅(Cloudflare Pages, Netlify 등)으로 옮기면 `frame-ancestors 'none'` 헤더를 쓴다. 늦어도 M4 관리자 화면보다 먼저 적용한다.
- 반박 시도: "SameSite 쿠키처럼 막혀 있다" → supabase-js 세션은 localStorage에 있어 iframe 안에서도 그대로 로그인 상태가 된다(같은 출처 저장소). 반박 실패. **confirmed** (frontend-dev가 스스로 잔여 위험으로 보고한 항목)
- 담당: frontend-dev
- 상태: 신규

### SEC-F-04: CSP 허용 범위가 넓음
- 관점: C / 관련 요구: SEC-03
- 심각도: 낮음 (XSS가 생겼을 때의 2차 방어선이 약함)
- 위치: `web/index.html:14`
- 근거: `script-src 'self' https://cdn.jsdelivr.net` → jsdelivr에 있는 아무 npm 패키지나 GitHub 저장소 파일도 실행할 수 있다(누구나 npm에 올린 스크립트를 jsdelivr로 받을 수 있음). SRI는 지정된 `<script>` 태그 하나만 보호한다. `connect-src https://*.supabase.co wss://*.supabase.co` → 공격자가 만든 다른 Supabase 프로젝트로도 데이터를 보낼 수 있다.
- 공격 시나리오: M3 이후 Markdown 렌더링 등에서 HTML 주입이 하나라도 생기면, `<script src="https://cdn.jsdelivr.net/npm/<공격자 패키지>">`로 CSP를 통과해 세션 토큰을 공격자의 `*.supabase.co` 프로젝트로 보낼 수 있다.
- 권장 조치: (frontend-dev) `script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`(CSP는 경로까지 비교함) 또는 supabase-js를 `web/vendor/`에 두고 직접 제공. M3에서 DOMPurify·marked를 추가할 때도 파일 경로까지 고정한다. `connect-src`는 실제 프로젝트 주소(`https://<ref>.supabase.co wss://<ref>.supabase.co`)로 좁힌다. 이 값은 배포할 때 config와 함께 생성한다.
- 반박 시도: "현재 HTML 주입 경로가 없다" → 맞다(render.js 검토 통과). 그래서 '낮음'(방어 심층화)으로 판정. **confirmed(낮음)**
- 담당: frontend-dev
- 상태: 신규

### SEC-F-05: 서버 비밀번호 정책이 화면 규칙보다 약함
- 관점: A, F / 관련 요구: AUTH-03
- 심각도: 낮음
- 위치: 클라우드 Auth 비밀번호 설정. 화면 규칙은 `web/js/auth/validate.js:16-23`(8자 이상, 영문+숫자). `supabase/config.toml`의 `minimum_password_length = 8`은 로컬에만 적용됨
- 근거: S7 비밀번호 `6자 영숫자`, S7b `8자 소문자`로 metadata 없이 가입 → 둘 다 500 "Database error saving new user"(비밀번호 검사는 통과하고 트리거에서 거부됨. 계정은 만들어지지 않음). 클라우드는 6자, 문자 조건 없음으로 보인다. 비밀번호가 약하면 422 `weak_password`가 나와야 한다.
- 공격 시나리오: API를 직접 호출해 화면 규칙을 건너뛰고 약한 비밀번호로 가입하거나 `PUT /auth/v1/user`로 비밀번호를 바꾼다. 그러면 계정이 비밀번호 대입 공격에 약해진다(관리자 계정이면 SEC-F-01과 같은 결과).
- 권장 조치: (사용자 대시보드 작업, backend-dev가 README·T0 절차에 추가) Authentication > Policies(Password): 최소 길이 8 이상, "lowercase, uppercase letters and digits" 등 문자 조건을 켠다. 유출 비밀번호 차단(Pro 플랜)을 쓸 수 있으면 켠다. "Secure password change"(최근 로그인 재확인)도 함께 검토(아래 미검증 U-02).
- 반박 시도: "500은 비밀번호가 아니라 트리거 때문" → 그렇다. 바로 그 점이 근거다. GoTrue는 비밀번호 검사를 DB insert보다 먼저 하므로, 트리거까지 갔다는 것은 비밀번호가 받아들여졌다는 뜻이다. **confirmed**
- 담당: backend-dev (설정 절차 문서화) / 사용자 (대시보드 변경)
- 상태: 신규

### SEC-F-06: 로그인·권한 변경 감사가 호출하는 쪽의 협조에 의존함
- 관점: A / 관련 요구: SEC-08
- 심각도: 낮음 (탐지·추적을 피할 수 있음. 직접적인 권한 상승은 없음)
- 위치: `web/js/api.js:210-228`(로그인 후 클라이언트가 `record_login`을 부름), `supabase/migrations/20261214000200_audit_admin.sql:144-177`, 가입 직후 세션(`signup.js:202-204`)에서는 `record_login`을 부르지 않음. `supabase/scripts/activate_test_users.sql`·`bootstrap_admin.sql`은 감사 기록을 SQL 안에서 직접 insert함(SQL Editor에서 role/status를 직접 UPDATE하면 기록이 남지 않음)
- 근거: probe2 — 관리자 토큰으로 B의 `auth.login` 기록 수를 센 다음, `POST /auth/v1/token`으로 B를 3번 로그인(모두 200) → 기록 수 그대로 1건(마지막 06:46:38Z, 확인 시각 06:53:37Z). 이번 검토 중 테스트 관리자 로그인도 `audit_logs`에 남지 않음.
- 공격 시나리오: SEC-F-01처럼 계정을 탈취한 공격자가 앱 대신 API로 로그인하면 `audit_logs`에 로그인 흔적이 없다. 운영자가 SQL Editor에서 profiles.role을 직접 바꿔도 기록이 없다.
- 권장 조치: (backend-dev) ① `profiles`에 `after update of role, status` 트리거를 걸어(security definer, `search_path=''`) 어떤 경로로 바뀌든 `audit_logs`에 남긴다(actor는 `auth.uid()`, SQL Editor면 null + `current_user`). 그러면 RPC의 수동 insert와 겹치지 않도록 정리한다. ② 로그인 감사는 Supabase 자체 기록(`auth.audit_log_entries` / Auth 로그)을 근거로 쓰고 문서에 적는다. 또는 Custom Access Token Hook(토큰 발급 시 실행)에서 기록하는 방식을 M4에서 검토한다. `record_login`은 화면용 보조 기록으로 위치를 낮춘다.
- 반박 시도: "Supabase Auth 로그에 로그인이 남는다" → 남지만 PRD SEC-08이 요구하는 서비스 감사 로그(관리자가 보는 `audit_logs`)에는 없다. 무료 플랜은 로그 보관 기간도 짧다. **confirmed(낮음)**
- 담당: backend-dev
- 상태: 신규

### SEC-F-07: `seed.sql`을 클라우드에서 실행하지 못하게 막는 장치 없음
- 관점: B / 관련 요구: SEC-01
- 심각도: 낮음 (사람이 실수했을 때만 생김)
- 위치: `supabase/seed.sql:1-14, 40, 50, 73` (비밀번호가 주석·코드에 적힌 `local-admin@example.test`를 admin/active로 만듦)
- 근거: 파일 위쪽 주석("클라우드에서 실행하지 않는다") 말고는 실행을 막는 조건이 없다. 운영 겸용 프로젝트에서 SQL Editor에 이 파일을 붙여넣으면, 저장소에 비밀번호가 적힌 관리자가 생긴다(GoTrue 버전에 따라 로그인이 되면 SEC-F-01과 같은 결과). 정리 SQL 패턴(`mq5test-%`)에도 걸리지 않는다.
- 권장 조치: (backend-dev) do 블록 첫 줄에 막는 조건을 넣는다. 예: `if current_setting('app.allow_local_seed', true) is distinct from 'on' then raise exception ...`처럼 로컬에서만 설정하는 값을 확인하거나, `auth.users`에 `local-` 이외의 사용자가 있으면 중단한다. `cleanup_test_data.sql` 미리보기에 `local-%@example.test`도 넣는다.
- 반박 시도: "로컬 `supabase db reset`만 이 파일을 쓴다" → 실행 경로가 그것뿐이라는 근거는 주석밖에 없고, 이 팀은 SQL Editor에 파일 전체를 붙여넣는 절차를 쓴다(changes §5). **confirmed(낮음)**
- 담당: backend-dev
- 상태: 신규

### SEC-F-08: `safeUrl()`의 `//` 차단은 효과가 없음
- 관점: C / 관련 요구: SEC-03
- 심각도: 정보
- 위치: `web/js/render.js:18-32`
- 근거: Node로 같은 로직을 실행 — `"/\\evil.example/x"` → 그대로 통과 → 브라우저는 `http://evil.example/x`로 해석. `"\\\\evil.example"` → 통과 → `http://evil.example/`. 애초에 `https://evil.example`도 허용 목록에 있다. 스크립트 실행(`javascript:` 등)은 모두 `#`로 막힘.
- 영향: 지금은 링크가 전부 코드에 박힌 `#/...`라 영향이 없다. M3에서 LLM이 만든 Markdown 링크를 그릴 때 "외부 링크를 어떻게 다룰지"를 이 함수에 의존하면 안 된다.
- 권장 조치: (frontend-dev, M3) 주석을 실제 동작에 맞게 고치거나(`//` 차단은 의미가 없으니 "http(s)는 외부 링크 허용"이라고 적기), 외부 링크를 막으려면 `new URL(value, location.href).origin === location.origin`으로 판단한다. LLM 출력 링크에는 `rel="noopener noreferrer nofollow"`, `target="_blank"`, 주소 표시를 붙인다.
- 반박 시도: 스크립트 실행 우회는 찾지 못함 → XSS 문제는 아니고 정보 항목으로 판정.
- 담당: frontend-dev
- 상태: 신규

### SEC-F-09: user_metadata에 role/status가 들어갈 수 있음 — 앞으로 권한 판정에 쓰지 말 것
- 관점: A / 관련 요구: AUTH-04
- 심각도: 정보
- 근거: E0(가입 metadata)·E2(`PUT /auth/v1/user {data:{role:'admin'}}` → 200, `user_metadata.role = "admin"`). 사용자가 user_metadata를 마음대로 바꿀 수 있고, 이 값은 액세스 토큰(JWT)의 `user_metadata`에도 들어간다. 지금 마이그레이션과 `web/js`는 이 값을 읽지 않는다(`grep user_metadata|raw_user_meta_data|auth.jwt` → `handle_new_user`의 가입 시 3개 키만 읽음).
- 권장 조치: (backend-dev) 규칙으로 정한다 — RLS·Edge Function(M3 `admin-llm` 등)·프런트 분기는 권한을 `profiles`/`is_admin()`으로만 판정하고 `auth.jwt()->'user_metadata'`·`user.user_metadata`는 쓰지 않는다. 필요하면 `app_metadata`(사용자가 바꿀 수 없음)를 쓴다. QA 정적 검사에 `user_metadata` grep을 추가한다.
- 담당: backend-dev
- 상태: 신규 (이번 검토용 계정 `mq5test-sec1-mxmx0hua@example.test`에 user_metadata.role=admin이 남아 있음 — M6 정리 대상)

### SEC-F-10: 사용자가 본인 부서를 바꿔도 승인·감사 기록이 없음
- 관점: A / 관련 요구: SEC-08, ADM-02
- 심각도: 정보
- 위치: `auth_core.sql:229`(update `(name, department_id)`), `:276-280`, `:76-92`(활성 부서인지만 확인)
- 근거: 계약 #6에 따라 의도된 동작이다. 다만 승인된 뒤에도 부서를 자유롭게 바꿀 수 있고 기록이 남지 않는다.
- 영향: 이후 부서별 통계·부서 관리자 열람 같은 기능이 생기면 부서 값이 권한이나 보고의 근거가 될 수 있다.
- 권장 조치: (backend-dev, M4에서 결정) 부서 변경을 관리자 RPC로 옮기거나, `profiles` 감사 트리거(SEC-F-06 ①)에 department_id·name 변경도 넣는다.
- 담당: backend-dev
- 상태: 신규

## 잔여 위험과 수용 근거 (현재)

- audit_logs 변경 금지 트리거는 테이블 소유자(SQL Editor)가 끌 수 있다 → 운영 권한자만 할 수 있는 의도된 행위로 수용(audit_admin.sql:41-42).
- SEC-F-02는 작업표 C4에 따라 M6에서 결정한다. 그때까지는 실제 사용자 가입을 받지 않는다는 전제로 추적한다.
- SEC-F-03은 M4 관리자 화면보다 먼저 조치해야 한다. 조치하지 않고 M4에 들어가면 '중간'으로 올린다.

## 검토 후 제외한 항목 (refuted — 다시 조사하지 않음)

| # | 가설 | 결과 | 근거 |
|---|-----|-----|-----|
| X-01 | 가입 metadata 또는 updateUser로 role/status를 올림 | 막혀 있음 | E1/E3 프로필 `user/pending` 그대로, rls_check AC02-02 |
| X-02 | 본인 profiles의 role/status/email/consent_at/user_id를 PATCH | 막혀 있음 | A1~A5 403 `42501` (컬럼 권한) |
| X-03 | 관리자가 RPC를 거치지 않고 profiles.role을 바꿔 감사를 피함 | 막혀 있음 | D4 403 `42501` |
| X-04 | audit_logs insert/update/delete(일반·관리자) | 막혀 있음 | A12/A13/D1/D2/D3 403 `42501`, AC08-14 |
| X-05 | security definer 함수를 anon이 실행하거나 search_path를 가로챔 | 막혀 있음 | 모두 `search_path=''` + 스키마 한정, S3 anon 401 `42501`, 트리거 함수는 RPC 404 |
| X-06 | 일반 사용자가 departments를 추가·수정·삭제 | 막혀 있음 | A9 0행, A10 403 RLS, A11 403 권한 없음 |
| X-07 | projects의 owner_id/status/grade를 바꿔 소유권을 위조하거나 판정을 우회 | 막혀 있음 | A14/A15 403, AC08-08·AC08-11 |
| X-08 | 이메일 변경으로 profiles.email을 즉시 위조하거나 정리 패턴·AUTH-06을 우회 | 현재 설정에서 막혀 있음 | E4: `PUT /auth/v1/user {email}` → 400 `email_address_invalid`(기존 주소로 확인 메일을 보내려다 실패 = 이메일 변경은 메일 확인이 필요함, `double_confirm_changes`). E5 프로필 email 그대로, E6 새 주소로 로그인 실패. 주의: AUTH-06을 구현할 때 `handle_user_email_change`에도 도메인 검사를 넣을 것 |
| X-09 | PKCE 리디렉트로 로그인 CSRF·세션 고정 | 막혀 있음 | verifier가 없으면 code를 교환할 수 없음(api.js:25-30). 잘못된 `?code=#/reset`으로 들어오면 이미 로그인한 사용자 본인의 새 비밀번호 화면만 열림 → 공격자가 얻는 것 없음 |
| X-10 | 리디렉트 오류 파라미터로 화면에 문구 주입 | 막혀 있음 | main.js:329-335는 고정 문구만 표시 |
| X-11 | DOM XSS(innerHTML, javascript: 링크, on* 문자열) | 막혀 있음 | render.js:62-92, grep 0건, safeUrl 실행 우회 없음 |
| X-12 | GraphQL·OpenAPI로 스키마가 anon에 노출 | 막혀 있음 | S5 pg_graphql 비활성, S6 401 |
| X-13 | rls_check 결과·QA 증적에 토큰·비밀번호·키가 남음 | 없음 | 저장 전 검사 로직(rls_check.mjs:466-471), `_workspace/M1/qa/*` 스캔 0건 |
| X-14 | web/config.js·저장소에 service_role·DB 비밀번호 | 없음 | 스캔 0건, `.env`의 SUPABASE_DB_URL 비어 있음, 브라우저·스크립트 모두 비밀 키를 넣으면 실행 거부(main.js:131-132, rls_check.mjs:106-108) |
| X-15 | departments anon 노출이 지나침 | 수용 | 활성 부서 이름 5개 열만, 개인정보 없음, 가입 화면에 필요한 범위(S1/S2) |

## 미검증 — 확인 방법

| # | 항목 | 확인 방법 | 담당 |
|---|-----|---------|-----|
| U-01 | Redirect URLs 허용 목록, Site URL | 대시보드 Authentication > URL Configuration에서 `http://localhost:5173/**` 외에 와일드카드 도메인이 없는지 확인. M6에서 Pages 경로까지 고정한 항목만 추가하고 Site URL을 운영 주소로 변경 | 사용자 / backend-dev(M6 절차) |
| U-02 | Secure password change(비밀번호 변경 시 최근 로그인 재확인), Auth 요청 횟수 제한 | 대시보드 Authentication > Providers(Email)와 Rate Limits 화면에서 값 확인 | 사용자 / backend-dev |
| U-03 | `.gitignore`가 실제 커밋에서 `.env`·`web/config.local.js`를 빼는지 | 지금은 git 저장소가 아님. `git init` 후 `git check-ignore -v .env web/config.local.js`, `git status --ignored` 확인. 첫 커밋 전 비밀값 스캔(gitleaks 등) | 오케스트레이터 |
| U-04 | Supabase Security Advisor 경고 | 대시보드 Database > Advisors에서 RLS·search_path·노출 함수 경고 0건 확인(backend changes §5-4 절차가 실행됐는지 기록 없음) | 사용자 / backend-dev |

## 재검토 계획

- SEC-F-01은 조치한 뒤 바로 다시 확인한다(예시 비밀번호로 테스트 관리자 로그인 → 400이어야 함). M2를 시작하기 전에 닫혀 있어야 한다.
- SEC-F-03·F-06은 M4 보안 검토에서, SEC-F-02·F-05·U-01·U-02는 M6 최종 감사에서 다시 확인한다. SEC-F-04·F-08은 M3에서 Markdown 렌더링을 추가할 때 함께 다룬다.

## 조치 확인 (오케스트레이터, 2026-12-14)

| 항목 | 상태 | 근거 |
|-----|-----|-----|
| SEC-F-01 (높음) | **조치 완료** — 재작업 1회 | `rls_check.mjs rotate-password` 종료 코드 0: 테스트 계정 4개 비밀번호를 32자 무작위 값으로 교체(.env에만 저장), 구 비밀번호로 테스트 관리자 로그인 400 `invalid_credentials`. `.env.example` TEST_PASSWORD 빈 값, 약한 비밀번호면 스크립트 실행 거부. 교체 후 `check` 38/38 (`_workspace/M1/qa/rls_check_result_after_rotate.json`). 남은 사용자 작업: 검증하지 않을 때 `suspend_test_admin.sql` 실행, 실제 관리자 부트스트랩 |
| SEC-F-07 (낮음) | 조치 완료 (코드) | seed.sql 실행 가드·하드코딩 비밀번호 제거. 로컬 `db reset` 동작은 미확인 |
| SEC-F-02 (중간) | 이월 — M6 결정 | Confirm email 운영 정책 |
| SEC-F-03~06, 08~10 | 이월 | M4(클릭재킹·관리자 화면), M6(CSP·Auth 정책), backend 감사 트리거 후보 |
