# M1 frontend-dev 변경 내역 — M1-T6, T7, T8

작성: frontend-dev · 2026-12-14 · 근거: `_workspace/M1/01_planner_tasks.md`(작업표, API 계약, C5, C8), PRD §5.1, §10, §12(SEC-01, SEC-03)

## 1. 변경 파일

| 파일 | 작업 | 내용 |
|-----|-----|-----|
| `web/index.html` | T6 | 단일 페이지 `<div id="app">`. CSP meta(스크립트: self + cdn.jsdelivr.net, 연결: `*.supabase.co`, 인라인 스크립트·style 없음). supabase-js **2.120.0 UMD** 버전 고정 + SRI + `crossorigin="anonymous"` |
| `web/config.js` | T6 | `SUPABASE_URL`, `SUPABASE_ANON_KEY` **자리표시자만**(ES 모듈 `export default`). 값 채우는 방법 주석 |
| `web/css/tokens.css` | T6 | 스킬 §5 토큰 그대로 + 파생값(약한 배경색 등) |
| `web/css/app.css` | T6 | 인증 카드 레이아웃, 폼·버튼·안내·상태 화면·상단바 |
| `web/js/render.js` | T6 | `h()`(문자열은 항상 텍스트 노드, inner/outerHTML·srcdoc·문자열 on* 속성·style 속성 거부, href/src는 `safeUrl`), `mount`, `field`, `notice`, `messageSlot`, `setBusy`, `authCard`. Markdown 렌더링은 M3에서 추가 |
| `web/js/api.js` | T7 | 계약 #1,2,4,5,7,8,9,10 래퍼. `{data, error}` 반환, `error={code, message(한국어)}`, 원문은 `console.error`만. `flowType:'pkce'` |
| `web/js/router.js` | T7 | 해시 라우터(`#/login`, `#/signup`, `#/pending`, `#/reset`, `#/projects`), 인증 리디렉트 파라미터 캡처·정리 |
| `web/js/main.js` | T7 | 설정 로드 → 리디렉트 캡처 → 클라이언트 생성 → 세션 → 프로필 status 분기, 인증 이벤트 처리 |
| `web/js/auth/login.js` | T8 | 로그인 |
| `web/js/auth/signup.js` | T8 | 회원가입(이메일·비밀번호·비밀번호 확인·이름·부서·동의) + 동의 고지 문구 초안(C5) |
| `web/js/auth/pending.js` | T8 | 승인 대기 / 이용 정지 화면 |
| `web/js/auth/reset.js` | T8 | 재설정 요청 / 새 비밀번호 |
| `web/js/home.js` | T8 | `#/projects` 자리표시자 ("작업 목록 화면은 M2 준비 중입니다.") |
| `web/js/auth/validate.js` | T8 (**작업표에 없던 추가 파일**) | 이메일·비밀번호 검사 공통 함수. login/signup/reset 중복 제거용. `web/**`는 frontend 소유라 추가함 |

목(mock) 응답 없음. `// TODO(mock)` 없음. 모든 호출은 계약 기반 실제 supabase-js 호출이다.

## 2. 설정 방법 (사용자 작업)

`web/config.js`는 자리표시자 그대로 두고 **`web/config.local.js`** 를 만든다 (main.js가 config.js 값이 자리표시자일 때만 동적 import로 읽는다).

```js
// web/config.local.js  (커밋 금지)
export default {
  SUPABASE_URL: 'https://<project-ref>.supabase.co',
  SUPABASE_ANON_KEY: '<anon 또는 publishable 키>',
};
```

- 값 위치: Supabase 대시보드 > Project Settings > API (API Keys).
- 설정이 비어 있으면 "설정이 필요합니다" 화면과 위 예시를 보여 준다.
- 안전장치: 키가 `sb_secret_`로 시작하거나 JWT의 `role`이 `service_role`이면 실행을 멈추고 오류 화면을 보여 준다(SEC-01). 그래서 `web/js/main.js`에 `service_role` 문자열이 있다(감지용, 비밀값 아님) — QA 정적 검사 시 참고.
- 배포(M6, GitHub Pages): config.local.js가 배포되지 않으므로 config.js의 자리표시자를 공개값으로 바꿔 배포하거나, 배포 워크플로에서 config.js를 생성한다. M6에서 결정.
- 로컬 Supabase(127.0.0.1:54321)를 쓰려면 index.html CSP `connect-src`에 주소 추가 필요(클라우드 결정이라 넣지 않음).

## 3. supabase-js 로드와 SRI

- URL: `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js` (2026-12-14 기준 npm latest)
- integrity: `sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV`
- 계산: Node `fetch` → sha384 → base64. jsdelivr와 unpkg 두 곳에서 받아 **해시 일치 확인**(222,811바이트). 헤드리스 Edge에서 SRI 통과·`window.supabase.createClient` 동작 확인.
- 재계산 명령은 index.html 주석에 있음.

## 4. 호출하는 API와 기대 응답 (계약 대비)

| 계약 # | api.js 함수 | 호출 | 화면 처리 |
|-------|-----------|-----|---------|
| 1 | `listDepartments()` | `from('departments').select('id,name').eq('active',true).order('name')` | 드롭다운. 실패 → "부서 목록을 불러오지 못했습니다" + 다시 불러오기, 0건 → 경고, 가입 버튼 비활성 |
| 2 | `signUp({email,password,name,departmentId})` | `auth.signUp({ email, password, options:{ data:{ name, department_id, consent:true }, emailRedirectTo: appBaseUrl() } })` | session 있음 → 프로필 조회 → `#/pending`. session 없음 → "가입 신청이 접수되었습니다… 메일 확인 후 로그인". `user_already_exists`/`email_exists` → "이미 가입된 이메일입니다", `weak_password` → 규칙 안내, `unexpected_failure`·500 → "가입 정보(부서·이름·동의)를 확인해 주세요" |
| 4 | `signIn({email,password})` | `auth.signInWithPassword` | `invalid_credentials`, `email_not_confirmed` 한국어 안내. 성공 → #7 → 프로필 분기 |
| 5 | `getMyProfile(uid)` | `from('profiles').select('user_id,name,email,role,status,consent_at,department:departments(id,name)').eq('user_id',uid).single()` | pending → `#/pending`, suspended → `#/pending`(정지 문구), active → `#/projects`. `PGRST116` → 안내 후 로그아웃(`#/login`에 오류 표시). 기타 오류 → "계정 정보를 불러오지 못했습니다" + 다시 시도/로그아웃 |
| 7 | `recordLogin()` | `rpc('record_login')` | `signIn` 성공 직후 1회. 실패해도 계속, 콘솔만 |
| 8 | `signOut()` | `auth.signOut()` (실패 시 `scope:'local'`) | 오류 무시 → `#/login` |
| 9 | `requestPasswordReset(email)` | `auth.resetPasswordForEmail(email, { redirectTo: appBaseUrl() + '#/reset' })` | 가입 여부와 무관하게 같은 "메일을 보냈습니다" 안내. 429 → "잠시 후 다시 시도해 주세요" |
| 10 | `updatePassword(password)` | `auth.updateUser({ password })` (PASSWORD_RECOVERY 세션) | 성공 → 로그아웃 → `#/login`에 "비밀번호를 변경했습니다…". `same_password`, `weak_password` 안내. 세션 없음 → 요청 화면으로 |
| 6, 11, 12, 13 | (미사용) | M1 화면에서 호출하지 않음 | - |

### 계약과의 차이 (backend 영향 없음, 기록만)

1. **리디렉트 주소**: 계약은 `<origin>/`, `<origin>/#/reset`. 구현은 `location.origin + location.pathname`(`appBaseUrl()`) 기준. 로컬(`http://localhost:5173/`)에서는 동일하고, GitHub Pages 하위 경로(`/<repo>/`) 배포 시에도 맞게 하기 위함. → M6에서 Supabase Redirect URLs에 `https://<user>.github.io/<repo>/**` 추가 필요.
2. **PKCE 흐름**: `flowType:'pkce'`라 재설정·메일 확인 링크는 `?code=...#/reset` 형태로 돌아온다. PKCE 특성상 **재설정을 요청한 같은 브라우저**에서 링크를 열어야 한다(다른 브라우저면 "재설정 링크를 확인하지 못했습니다…" 안내). 안내 문구에 반영함.
3. **signUp 반환**: 계약 `{user, session}`에 `needsEmailConfirm`(= session 없음) 필드를 덧붙임(화면 내부용).
4. **비밀번호 규칙(화면)**: 8자 이상, 영문+숫자, 72자 이하. Supabase 기본 최소 길이(6)보다 엄격 — 서버 설정과 맞추려면 대시보드 Auth > Password 최소 길이를 8로 두는 것을 권장(필수 아님).
5. **오류 코드 추가 매핑**: `email_exists`, `over_request_rate_limit`, `signup_disabled`, `session_not_found`, `user_banned`, `email_address_invalid`, `validation_failed`, `42501` → 한국어 문구. 네트워크 실패는 `code:'network'`.

## 5. 화면별 확인 경로와 기대 동작

준비: `web/config.local.js` 작성 → `python -m http.server -d web 5173` → `http://localhost:5173/`. Supabase Auth 설정은 Site URL `http://localhost:5173`, Redirect URLs `http://localhost:5173/**`, Confirm email 끔(M1-T0).

| # | 경로·조작 | 기대 동작 | AC/FR |
|---|---------|---------|------|
| F1 | config.local.js 없이 `/` | "설정이 필요합니다" + 작성 예시 | SEC-01 |
| F2 | config.local.js 키를 `sb_secret_…` 또는 service_role JWT로 | 빨간 오류 "브라우저용 설정에 비밀 키…", 앱 시작 안 함 | SEC-01 |
| F3 | 비로그인으로 `#/projects`, `#/pending`, `#/없는경로` | `#/login`으로 이동 | AUTH-04(화면) |
| F4 | `#/signup` 진입 | 부서 드롭다운에 active 부서만(이름순), 로딩 중에는 가입 버튼 비활성 | AUTH-01 |
| F5 | `#/signup`에서 **부서 미선택**, 나머지 입력 후 "가입 신청" | 제출 안 됨. 상단 "입력 내용을 확인해 주세요." 목록 + 부서 필드 아래 "부서를 선택해 주세요", 부서 select에 포커스. 네트워크 탭에 `/auth/v1/signup` 요청 없음 | **AC-01** |
| F6 | 이름 공백, 동의 미체크, 이메일 형식 오류, 비밀번호 7자, 비밀번호 확인 불일치 각각 | 해당 필드 아래 한국어 오류, 제출 차단, 요청 없음 | AC-01, AUTH-05 |
| F7 | 동의 고지 상자 | 수집 항목·이용 목적·보관 기간·관리자 열람·외부 AI 처리·거부 권리 표시. 체크박스 "(필수)" | AUTH-05 |
| F8 | 정상 입력으로 가입(Confirm email 끔) | 곧바로 `#/pending` "승인 대기 중입니다", 이름·이메일·부서 표시 | **AC-02**, AUTH-02 |
| F9 | 이미 가입된 이메일로 가입 | "이미 가입된 이메일입니다" (Confirm email 켬이면 Supabase가 존재 여부를 숨겨 F10처럼 보일 수 있음) | AUTH-01 |
| F10 | (Confirm email 켠 경우) 가입 | "가입 신청이 접수되었습니다… 확인 메일의 링크를 열어…" | 계약 #2 |
| F11 | pending 계정으로 `#/login` 로그인 | `#/pending` 승인 대기 화면. 주소창에 `#/projects` 입력해도 `#/pending`으로 돌아옴 | **AC-02** |
| F12 | `#/pending` "승인 상태 다시 확인" | 아직 pending → "아직 승인되지 않았습니다…". SQL/RPC로 active 승인 후 누르면 `#/projects` | AUTH-02 |
| F13 | suspended 계정 로그인 | `#/pending`에 "이용이 정지된 계정입니다", 다시 확인 버튼 없음, 로그아웃만 | ADM-01 대비 |
| F14 | active 계정 로그인 | `#/projects` 상단바(이름·부서 배지·로그아웃) + "작업 목록 화면은 M2 준비 중입니다." | AUTH-03 |
| F15 | 틀린 비밀번호 | "이메일 또는 비밀번호가 올바르지 않습니다", 비밀번호 칸 비워짐 | AUTH-03 |
| F16 | 로그인 직후 네트워크 탭 | `POST /rest/v1/rpc/record_login` 1회 (실패해도 화면 진행) | SEC-08 |
| F17 | 로그아웃 버튼(대기·정지·projects) | `#/login`, 새로고침해도 로그인 안 된 상태 | AUTH-03 |
| F18 | `#/reset` 이메일 입력 | 가입 여부와 무관하게 "메일을 보냈습니다…같은 브라우저에서 열어 주세요". 짧은 시간에 반복 시 "잠시 후 다시 시도해 주세요" | AUTH-03 |
| F19 | 재설정 메일 링크를 **같은 브라우저**에서 열기 (`/?code=…#/reset`) | "새 비밀번호 설정" 화면, 주소창에서 `?code` 제거됨. 변경 성공 → `#/login`에 "비밀번호를 변경했습니다…" → 새 비밀번호로 로그인 가능 | AUTH-03 |
| F20 | 같은 링크 재사용/만료 (`?error_code=otp_expired…#/reset` 또는 `#error=…`) | 재설정 요청 화면(또는 로그인)에 "링크가 만료되었거나 이미 사용되었습니다…". URL의 `error_description` 원문은 화면에 표시하지 않음 | AUTH-03 |
| F21 | 다른 브라우저에서 링크 열기 | "재설정 링크를 확인하지 못했습니다. 재설정을 요청한 같은 브라우저에서…" | C8 |
| F22 | 정적 검사 `grep -rn "innerHTML\|insertAdjacentHTML\|localStorage" web/js` | 0건 | SEC-03 |

### 이미 확인한 것 (백엔드 없이)

- `node --check`: `web/config.js`, `web/js/*.js`, `web/js/auth/*.js` 11개 모두 통과 (.mjs 복사본으로 실행).
- 헤드리스 Edge(`--dump-dom`) + 임시 더미 config.local.js(확인 후 삭제):
  - F1 설정 필요 화면, F2 비밀 키 차단 화면 렌더링 확인
  - `#/login`, `#/signup`, `#/reset` 렌더링, `#/pending`·`#/projects` → 로그인 화면으로 리디렉트 확인
  - 더미 URL이라 부서 조회 실패 → "부서 목록을 불러오지 못했습니다" 표시, 가입 버튼 비활성 확인
  - F20 두 형태(쿼리·해시 오류)와 F21(검증자 없는 `?code=`) 안내 문구 확인
- 백엔드 미배포로 F4~F19의 실제 호출은 **미확인** — T5 이후 QA(T9)가 위 표대로 확인.

## 6. 미완·요청 사항

1. **gitignore 추가 요청 (backend-dev 소유 `.gitignore`)**: `web/config.local.js` 추가.
2. **동의 문구(C5)는 초안**: `web/js/auth/signup.js` 상단 `CONSENT_*` 상수. 사내 법무·개인정보 담당 문구로 교체 필요. "외부 AI 처리(마스킹 후 전송, 무료 티어 학습 가능성)" 항목은 SEC-05 근거로 추가함 — 원치 않으면 삭제.
3. **보관 기간 문구**는 PRD SEC-09(원본 30일 삭제)를 따랐고, 계정·작업 내용은 "탈퇴·삭제 시까지"로 가정. 확정 필요.
4. **Supabase Auth 설정 확인(사용자/T0)**: Redirect URLs에 `http://localhost:5173/**` (PKCE 리디렉트 `/?code=…` 허용). M6에서 Pages 주소 추가.
5. **보안 검토(T10) 참고**: CSP는 meta 태그라 `frame-ancestors`를 걸 수 없다(GitHub Pages는 응답 헤더 설정 불가). 클릭재킹 위험은 낮으나 잔여 위험으로 기록 요망.
6. 서버 트리거가 거부할 때 GoTrue가 500으로 감싸므로 화면은 일반 문구만 보여 준다(계약 #2 그대로).
