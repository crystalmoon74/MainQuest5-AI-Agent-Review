# M1 작업 계획 — Supabase 스키마·RLS·Auth, 로그인/가입 화면

작성: planner · 2026-12-14 · 근거: `MainQuest_5_PRD_v2.md` §5.1, §5.5, §8, §9, §10, §12, §14, §15, §17

## 범위

- 대상 AC: **AC-01**(부서 미선택 가입 불가), **AC-02**(승인 전 로그인 → "승인 대기"), **AC-08**(A 토큰으로 B 작업 조회 거부)
- 대상 FR: AUTH-01, AUTH-02, AUTH-03, AUTH-04, AUTH-05 / ADM-01(승인 RPC만, 화면 제외), ADM-02(테이블·초기 데이터만, 화면 제외) / WS-01(projects 테이블만) / SEC-01, SEC-02, SEC-08(로그인·권한 변경 기록)
- M1에서 만드는 DB 객체 (이후 마일스톤의 기반)
  - 테이블: `departments`, `profiles`, `audit_logs`, `projects`(최소)
  - 함수: `is_admin()`, `is_active_user()`, `handle_new_user()`(auth.users 트리거), `admin_update_profile()`(RPC), `record_login()`(RPC)
- M1에서 **만들지 않는** 것: `artifacts`, `runs`, `run_logs`(M2·M3), `llm_settings`·Vault·Edge Function(M3), 관리자 화면 전체(M4)

### 범위 판단 근거

1. **projects 최소 테이블을 M1에 만든다.** AC-08은 "다른 사용자의 작업 조회 거부"이므로 작업 테이블과 owner 기반 RLS가 있어야 검증할 수 있다. 또 supabase-backend 스킬 §2의 "pending이면 업무 테이블 정책 전부 거부"(AUTH-02의 서버 강제)도 업무 테이블이 있어야 테스트된다. 컬럼은 PRD §9 그대로(id, owner_id, task_name, status, grade, created_at, deleted_at) + updated_at. 화면(작업 목록)은 M2.
2. **가입 승인 수단: 화면 없이 RPC + SQL로 충분하다.** AC-02는 "승인 전 로그인 → 승인 대기 화면"이고 승인 후 동작은 M1 AC가 아니다. 다만 QA가 "승인 후에는 대기 화면이 아니다", "pending은 업무 테이블 거부 / active는 허용"을 확인해야 하므로 승인 수단은 필요하다. → `admin_update_profile()` RPC(관리자만, 감사 로그 기록)를 M1에서 만들고, M1에서는 SQL Editor/REST로 호출한다. M4 사용자 관리 화면(ADM-01)은 이 RPC를 그대로 쓴다. 관리자 계정은 로컬은 seed, 클라우드는 `bootstrap_admin.sql`로 승격한다.
3. **부서 초기 데이터(D4)**: `supabase/seed/departments.csv`(예시 부서) + `seed.sql`. 부서 관리 화면(ADM-02)은 M4.
4. **가입 검증은 화면과 서버 둘 다 한다(AC-01).** 화면에서 부서·이름·동의를 필수로 막고, 서버에서도 `handle_new_user()` 트리거가 metadata의 `department_id`(존재·active), `name`(공백 아님), `consent=true`를 확인해 실패하면 예외를 던져 가입 자체를 롤백한다. API 직접 호출로 부서 없이 가입하는 우회를 막기 위해서다.

### 범위 밖 후보 (만들지 않음)

| 항목 | 이유 / 시점 |
|-----|-----------|
| AUTH-06 허용 이메일 도메인 제한 | P1. 트리거에 넣기 쉬우나 도메인 값 미정. M4 또는 M6에서 설정값으로 |
| 관리자 사용자·부서 관리 화면 | ADM-01·02 화면은 M4 |
| 관리자 열람 감사(ADM-05, AC-09) | M4 |
| 운영용 SMTP 설정(비밀번호 재설정 메일 실발송) | M6 배포 준비 (아래 확인 필요 C3) |

## 작업

| ID | 작업 | 담당 | 소유 파일 | FR/AC | 선행 | 상태 |
|----|-----|-----|---------|-------|-----|-----|
| M1-T0 | 실행 환경 결정·준비: 선택지 결정(아래 C1), 권장안 ②이면 Supabase 클라우드 개발 프로젝트 생성, Auth 설정(Confirm email 끔, Site URL·Redirect URL에 `http://localhost:5173`), URL·anon(publishable) 키·DB 연결 문자열을 로컬 `.env`에 기록(커밋 금지) | 사용자(오케스트레이터 안내) | `.env`(로컬 전용, 미커밋) | SEC-01 | - | 대기 |
| M1-T1 | 저장소 기반 + 핵심 스키마: `departments`, `profiles`(status pending/active/suspended, role user/admin, consent_at, email), `is_admin()`·`is_active_user()`(security definer, `search_path=''`), `handle_new_user()` 트리거(metadata 검증 → profiles 생성, role·status는 metadata에서 절대 읽지 않음), RLS·컬럼 권한(본인은 name·department_id만 update), departments는 anon/authenticated가 active 행만 select, admin 전체. pgTAP 허용/거부 테스트 | backend-dev | `supabase/config.toml`, `supabase/migrations/20261214000100_auth_core.sql`, `supabase/tests/rls/auth_core.test.sql`, `.gitignore`, `.env.example` | AUTH-01,02,04,05, ADM-02 / AC-01, AC-02 | - (작성은 T0와 병렬, 실행은 T5) | 대기 |
| M1-T2 | 감사 로그·관리자 RPC: `audit_logs`(admin select만, insert/update/delete 정책 없음 → security definer 함수로만 기록), `admin_update_profile(p_user_id, p_status, p_role)`(is_admin 확인, 자기 role 변경 금지, 변경 전후 audit 기록), `record_login()`(본인 로그인 1건 기록). pgTAP 테스트 | backend-dev | `supabase/migrations/20261214000200_audit_admin.sql`, `supabase/tests/rls/audit_admin.test.sql` | AUTH-02,04, ADM-01(RPC), SEC-08 / AC-02 | T1 | 대기 |
| M1-T3 | projects 최소 테이블 + RLS: select/insert/update는 `owner_id = auth.uid() and is_active_user()`, admin은 select만, delete 정책 없음(소프트 삭제). status·grade check 제약(WS-04 값). pgTAP 테스트(A→B 조회 0건, B owner로 insert 거부, pending insert 거부, admin select 허용) | backend-dev | `supabase/migrations/20261214000300_projects.sql`, `supabase/tests/rls/projects.test.sql` | WS-01(테이블), AUTH-02,04, SEC-02 / AC-08, AC-02 | T1 | 대기 |
| M1-T4 | 시드·부트스트랩·REST 검증 스크립트: 로컬용 seed(부서 + 테스트 계정 A·B·admin·pending, 로컬 전용 표시), 부서 CSV, 클라우드용 관리자 승격 SQL, Docker 없이 돌릴 수 있는 Node REST RLS 검증 스크립트(테스트 계정 가입 → SQL 승격 안내 → A/B/pending/admin 토큰으로 AC-02·08 요청, 결과 JSON 출력) | backend-dev | `supabase/seed.sql`, `supabase/seed/departments.csv`, `supabase/scripts/bootstrap_admin.sql`, `supabase/tests/rest/rls_check.mjs`, `supabase/tests/rest/README.md` | ADM-02, SEC-02 / AC-02, AC-08 | T2, T3 | 대기 |
| M1-T5 | 환경 적용·실행: T0 환경에 마이그레이션 적용(클라우드면 `npx supabase db push` 또는 SQL Editor), 부서·테스트 계정 준비, pgTAP(가능 시)·`rls_check.mjs` 실행, 결과와 미실행 명령을 changes에 기록. API 계약 표와 실제 응답 예시 대조 기록 | backend-dev | `_workspace/M1/02_backend-dev_changes.md` (T1~T4도 이 파일에 이어 씀) | SEC-02 / AC-01, 02, 08 | T0, T4 | 대기 |
| M1-T6 | 프런트 골격·디자인 토큰: 단일 페이지, `config.js`(SUPABASE_URL·anon 키 자리표시자, 공개값만), supabase-js UMD 빌드를 버전 고정 CDN + SRI로 로드, tokens.css(스킬 §5 값), app.css(인증 카드 레이아웃), `render.js`(textContent 기반 유틸, M1은 Markdown 미사용) | frontend-dev | `web/index.html`, `web/config.js`, `web/css/tokens.css`, `web/css/app.css`, `web/js/render.js` | AUTH-03(화면 기반), SEC-01, SEC-03 / AC-01, AC-02 | - | 대기 |
| M1-T7 | 세션·라우팅·API 래퍼: `main.js`(세션 확인 → 프로필 status에 따라 분기), `router.js`(`#/login`, `#/signup`, `#/pending`, `#/reset`, `#/projects` 자리표시자; Supabase 리디렉트 파라미터를 라우팅 전에 처리), `api.js`(아래 API 계약의 함수만, 오류를 `{code, message(한국어)}`로 정규화, 로그인 성공 시 `record_login` 호출) | frontend-dev | `web/js/main.js`, `web/js/router.js`, `web/js/api.js` | AUTH-02,03,04, SEC-08 / AC-02 | T6 (계약은 본 문서) | 대기 |
| M1-T8 | 인증 화면: 로그인, 회원가입(이메일·비밀번호·이름·부서 드롭다운·개인정보/관리자 열람 고지 동의 체크, 미입력 시 안내 메시지와 제출 차단), 승인 대기(pending)·이용 정지(suspended) 화면(로그아웃 버튼), 비밀번호 재설정 요청·새 비밀번호 입력, `#/projects` 자리표시자("M2 준비 중"). 확인 경로·기대 동작을 changes에 기록 | frontend-dev | `web/js/auth/login.js`, `web/js/auth/signup.js`, `web/js/auth/pending.js`, `web/js/auth/reset.js`, `web/js/home.js`, `_workspace/M1/02_frontend-dev_changes.md` | AUTH-01,02,03,05 / AC-01, AC-02 | T7 | 대기 |
| M1-T9 | QA: AC-01(화면 + API 직접 호출 우회 시도), AC-02(pending 로그인 → 대기 화면, pending 토큰으로 projects insert 거부), AC-08(A 토큰으로 B projects select 0건·update 0건·B owner insert 거부), 정적 검사(innerHTML, 비밀값, service_role, localStorage), 경계면 대조(api.js ↔ 02_backend changes) | qa-verifier | `_workspace/M1/03_qa-verifier_report.md`, `_workspace/M1/qa/`, `docs/acceptance.md` | AC-01, AC-02, AC-08 / SEC-02 | T5, T8 | 대기 |
| M1-T10 | 보안 검토(변경분): security definer 함수의 search_path·권한, metadata로 role/status 상승 가능성, 컬럼 권한 우회(본인 role/status 변경), audit_logs 위·변조 가능성, departments anon 노출 범위, `web/config.js`·저장소에 service_role/DB 비밀번호 없음, 재설정 리디렉트 URL 허용 목록 | security-reviewer | `_workspace/M1/04_security-reviewer_findings.md` | AUTH-04, SEC-01, SEC-02, SEC-08 | T9 | 대기 |
| M1-T11 | 문서화: README에 "실행 환경 준비(M1-T0)·마이그레이션 적용·관리자 부트스트랩·테스트 계정" 절, CHANGELOG M1 항목, PROGRESS M1 행(통과 AC) 갱신 | doc-writer | `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M1 행), `_workspace/M1/05_doc-writer_summary.md` | (문서) AC-01, 02, 08 결과 반영 | T10 | 대기 |

### 실행 차수 (병렬 가능 묶음)

| 차수 | 작업 | 비고 |
|-----|-----|-----|
| 1 | T0(사용자) ∥ T1(backend) ∥ T6(frontend) | 소유 파일 겹침 없음 |
| 2 | T2 ∥ T3 (backend, 서로 다른 마이그레이션 파일) ∥ T7(frontend) | T2·T3는 같은 에이전트이므로 한 호출로 묶어도 됨 |
| 3 | T4(backend) ∥ T8(frontend) | |
| 4 | T5(backend) | T0 완료 필수 |
| 5 | T9 → T10 → T11 | QA 실패 시 담당 재호출(최대 2회) |

### 파일 소유권 요약

- backend-dev: `supabase/**`, `.gitignore`, `.env.example`, `_workspace/M1/02_backend-dev_changes.md`
- frontend-dev: `web/**`, `_workspace/M1/02_frontend-dev_changes.md`
- qa-verifier: `_workspace/M1/03_*`, `_workspace/M1/qa/**`, `docs/acceptance.md`
- security-reviewer: `_workspace/M1/04_*`
- doc-writer: `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M1 종료 갱신), `_workspace/M1/05_*`
- planner: 본 파일, `docs/PROGRESS.md`(M1 시작 표시만)
- prompt-engineer: M1 작업 없음

## API 계약 (프런트-백엔드 경계)

공통 규칙
- 프런트는 `web/js/api.js`의 함수만 통해 Supabase를 호출한다. 각 함수는 `{ data, error }`를 돌려주고 `error`는 `{ code: string, message: string(한국어) }` 형태로 정규화한다. 원문 오류는 `console.error`에만 남긴다.
- PostgREST 원본 오류 형태: `{ code, message, details, hint }` (예: `42501` 권한 거부). Auth 원본 오류: `AuthError { status, code, message }`.
- RLS로 걸러진 select는 오류가 아니라 **200 + 빈 배열**이다. AC-08의 "거부"는 "0건 반환(select) / 0행 변경(update) / 403·42501(insert)"으로 판정한다.

| # | 엔드포인트/테이블 | 요청 (supabase-js) | 응답 | 오류 |
|---|----|----|----|----|
| 1 | `departments` select (anon 허용, active만) | `from('departments').select('id,name').eq('active', true).order('name')` | `[{ id: uuid, name: string }]` | 네트워크 실패 → `{code:'network', message:'부서 목록을 불러오지 못했습니다'}` |
| 2 | Auth 가입 | `auth.signUp({ email, password, options: { data: { name: string, department_id: uuid, consent: true }, emailRedirectTo: <origin>/ } })` | `{ user, session }` — Confirm email 끔이면 session 있음 → 프로필 조회 후 `#/pending`; 켬이면 session null → "메일 확인 후 로그인" 안내 | `user_already_exists`(422) → "이미 가입된 이메일입니다" / `weak_password` → 비밀번호 규칙 안내 / 트리거 검증 실패 → GoTrue가 **500 `unexpected_failure` "Database error saving new user"**로 감싸므로 상세 사유가 전달되지 않음 → "가입 정보(부서·이름·동의)를 확인해 주세요". 따라서 화면 검증이 1차 안내, 트리거는 우회 차단용 |
| 3 | `handle_new_user()` 트리거 (서버 내부) | auth.users insert 시 `raw_user_meta_data`의 `name`, `department_id`, `consent`만 읽음 | profiles 1행: `status='pending'`, `role='user'`, `consent_at=now()`, `email=new.email` | 부서 없음/비활성, 이름 공백, consent≠true → `raise exception`(가입 롤백) |
| 4 | Auth 로그인 | `auth.signInWithPassword({ email, password })` | `{ session, user }` | `invalid_credentials`(400) → "이메일 또는 비밀번호가 올바르지 않습니다" / `email_not_confirmed` → "메일 인증 후 로그인해 주세요" |
| 5 | `profiles` select (본인) | `from('profiles').select('user_id,name,email,role,status,consent_at,department:departments(id,name)').eq('user_id', uid).single()` | `{ user_id, name, email, role:'user'\|'admin', status:'pending'\|'active'\|'suspended', consent_at, department:{id,name} }` → 프런트 분기: pending→`#/pending`, suspended→`#/pending`(정지 문구), active→`#/projects` | 행 없음 `PGRST116` → "계정 정보를 찾을 수 없습니다. 관리자에게 문의하세요" 후 로그아웃 |
| 6 | `profiles` update (본인) | `from('profiles').update({ name, department_id }).eq('user_id', uid)` | 갱신 행 | role·status 등 다른 컬럼 포함 시 `42501` (컬럼 권한). M1 화면에서는 사용 안 함(계약만) |
| 7 | RPC `record_login` | `rpc('record_login')` (인자 없음, 로그인 직후 1회) | `null` (void) | 실패해도 로그인 흐름은 계속, 콘솔 기록만 |
| 8 | Auth 로그아웃 | `auth.signOut()` | - | 무시 후 `#/login` |
| 9 | Auth 재설정 요청 | `auth.resetPasswordForEmail(email, { redirectTo: <origin>/#/reset })` | `{}` — 존재 여부와 무관하게 같은 안내("메일을 보냈습니다") | `over_email_send_rate_limit`(429) → "잠시 후 다시 시도해 주세요" |
| 10 | Auth 새 비밀번호 | `PASSWORD_RECOVERY` 이벤트 수신 후 `auth.updateUser({ password })` | `{ user }` → `#/login` | `same_password`, `weak_password` 안내 |
| 11 | RPC `admin_update_profile` (M1은 SQL/REST로만 호출, M4 화면에서 사용) | `rpc('admin_update_profile', { p_user_id: uuid, p_status?: 'pending'\|'active'\|'suspended', p_role?: 'user'\|'admin' })` | 갱신된 profiles 행 1개 | 비관리자 → `42501 'forbidden'` / 자기 자신 role 변경 → `42501 'cannot_change_own_role'` / 잘못된 값 → `22023 'invalid_value'` / 대상 없음 → `P0002 'not_found'`. 성공 시 `audit_logs`에 `action='profile.update', target=p_user_id, detail={before,after}` |
| 12 | `projects` (M1은 QA·REST 검증용, 화면 사용은 M2) | select: `GET /rest/v1/projects?id=eq.{id}` / insert: `POST {task_name}`(owner_id 기본값 `auth.uid()`) / update: `PATCH ?id=eq.{id}` | 본인·active: 행 반환 / 타인: `[]` / admin: 전체 select | 타인 owner_id로 insert, pending·suspended 사용자 insert → 403 `42501` / 타인 행 update → 0행 / delete → 정책 없음(0행) |
| 13 | `audit_logs` select | `from('audit_logs').select('*')` | admin: 행 목록 `{id, actor_id, action, target, detail, at}` / 일반: `[]` | insert·update·delete 직접 호출 → `42501` |

## 사용자 결정 (2026-12-14)

| 항목 | 결정 |
|-----|-----|
| C1 실행 환경 | **② Supabase 클라우드 무료 프로젝트** |
| C2 프로젝트 분리 | **하나로 운영** (개발·운영 같은 프로젝트). → 테스트 계정·데이터는 M6 배포 전에 정리하는 작업이 필요(M6 작업표에 반영) |
| PRD 변경 P1~P4 | **모두 승인**, PRD §9에 반영 완료 (v2.2) |
| C3~C8 | 작업표의 가정대로 진행 |
| 작업표 전체 | **승인** (2026-12-14). 실행: backend T1~T4 한 호출 ∥ frontend T6~T8 한 호출 → T0 완료 후 T5 |

## 확인 필요 / PRD 변경 제안

### C1. 실행 환경 선택 (확인 필요 — M1-T0, T5, T9에 직접 영향)

현재 PC: Node v24, npm/npx, Python 3.14 있음. **Docker·Supabase CLI(전역)·Deno 없음.** `supabase start`·`supabase db reset`·`supabase test db`는 Docker가 필요하다. `npx supabase@<버전>`으로 CLI를 설치 없이 실행해 `db push`(원격 적용)는 Docker 없이 쓸 수 있을 것으로 보이나 이 PC에서 확인하지 않았다(T5에서 확인).

| 선택지 | 작업 영향 | QA(AC 실행 검증) 영향 | 비용·위험 |
|-------|---------|------------------|---------|
| ① Docker Desktop + Supabase CLI 설치, 로컬 실행 | 스킬 문서 절차 그대로(`db reset`, seed 자동 적용, `test db`). 재설정 메일은 로컬 메일 확인 도구로 확인 | AC-01·02·08 모두 실행 검증 가능, pgTAP 자동 실행 가능. 배포 환경과 설정 차이는 M6에서 다시 확인 필요 | Windows 11 Home은 WSL2 필요, 수 GB 설치·재부팅, 설치 실패 시 M1 지연. M3 Edge Function 로컬 실행에도 결국 필요 |
| **② Supabase 클라우드 무료 프로젝트를 개발용으로 사용 (권장)** | 마이그레이션은 `npx supabase db push`(DB 비밀번호 필요) 또는 SQL Editor에 붙여넣기. seed는 자동 적용 안 됨 → 부서는 SQL/CSV 가져오기, 테스트 계정은 `rls_check.mjs`가 signUp으로 만들고 `bootstrap_admin.sql`로 승격. `config.toml`의 auth 설정은 클라우드에 자동 반영 안 되므로 대시보드에서 직접 설정 | AC-01·02·08을 Node REST 스크립트로 실행 검증 가능. pgTAP은 SQL Editor에서 수동 실행(pgtap 확장 활성화) 또는 생략하고 REST 결과를 근거로 사용. 배포 환경과 같은 종류라 M6 재확인 부담이 줄어듦 | 기본 메일 발송은 프로젝트 팀원 주소로만 가고 시간당 발송 한도가 낮다 → 개발용은 Confirm email 끄기, 재설정 메일은 팀원 주소로만 확인(C3). `db reset`이 없어 데이터 초기화는 수동. 무료 프로젝트는 비활성 시 일시 정지됨. 운영과 같은 프로젝트를 쓸지 별도로 둘지 결정 필요(C2) |
| ③ 코드만 작성, 실행 검증 보류 | 구현은 진행 가능, T5는 "미실행"으로 기록 | AC-01·02·08 전부 **미검증** → acceptance-testing 원칙상 M1을 완료로 닫을 수 없음. 오류는 M3 이후에 몰려 발견됨 | 비용 0이나 평가 증빙(AC 통과 기록)이 비어 감점 위험 |

**권장: ②.** 설치 없이 오늘 바로 AC 3건을 실행 검증할 수 있고, 최종 AC 확인도 어차피 클라우드(배포 URL)에서 한다. 단, M3에서 Edge Function 개발·배포에 Deno/Docker가 필요할 수 있으므로(CLI 버전에 따라 Docker 없이 API 배포 가능 여부 확인 필요) ①은 M3 시작 전에 다시 판단한다.
②를 고르면 사용자가 할 일: 프로젝트 생성, Authentication 설정(Confirm email 끄기, Site URL `http://localhost:5173`, Redirect URLs에 `http://localhost:5173/**`), 로컬 `.env`에 `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_DB_URL`(또는 access token) 기록. **service_role 키와 DB 비밀번호는 채팅에 붙여넣지 말고 `.env`에만 둔다.**

### C2. 개발용과 운영용 Supabase 프로젝트 분리 여부 (확인 필요)
- 무료 플랜은 활성 프로젝트 2개까지 가능하다. 가정: 개발용 1개로 M1~M5 진행, M6에서 운영용을 새로 만들지 결정. 운영 데이터와 테스트 계정이 섞이지 않게 하려면 분리를 권장한다.

### C3. 비밀번호 재설정 메일(AUTH-03) 검증 범위 (확인 필요)
- 클라우드 기본 메일 발송기는 팀원 주소로만 보내고 한도가 낮다. M1에서는 "재설정 요청 화면 동작 + 팀원 주소로 메일 수신·새 비밀번호 설정"까지만 검증하고, 실제 사내 사용자 대상 발송(사용자 지정 SMTP)은 M6 배포 준비로 미룬다고 가정한다. AUTH-03은 M1 대상 AC가 아니므로 미검증이어도 M1 완료를 막지 않는다.

### C4. 이메일 인증(Confirm email) 정책 (확인 필요)
- 가정: 관리자 승인제(AUTH-02)가 사내 인원 확인 역할을 하므로 개발 중에는 Confirm email을 끈다. 운영에서 켤지는 M6에서 결정(켜면 가입 → 메일 인증 → 관리자 승인의 2단계가 된다). 프런트는 두 경우(session 있음/없음)를 모두 처리한다(API 계약 #2).

### C5. 동의 고지 문구(AUTH-05) (확인 필요)
- 수집 항목(이메일·이름·부서·작업 내용), 이용 목적, 보관 기간, "관리자가 작업 내용을 열람할 수 있음"을 담은 초안을 frontend-dev가 작성한다. 사내 법무·개인정보 담당 검토 문구가 따로 있으면 받아서 교체한다. 동의 문구 버전 관리는 하지 않는다(PRD에 consent_at만 있음).

### C6. 실제 부서 목록 (확인 필요)
- M1은 예시 부서(가상 이름 5~8개)로 진행한다. 실제 부서 CSV는 사용자가 제공하면 M4(ADM-02) 또는 그 전에 가져오기 한다.

### C7. 관리자 부트스트랩 절차 (결정 사항, 확인만)
- 대시보드의 "Add user"는 metadata를 넣을 수 없어 `handle_new_user()` 검증에 걸린다. 따라서 첫 관리자는 **앱에서 정상 가입 → `bootstrap_admin.sql`(이메일로 role='admin', status='active')을 SQL Editor에서 실행**한다. 이 SQL은 service 권한으로만 실행되며 RPC로 노출하지 않는다.

### C8. 해시 라우터와 Supabase 인증 리디렉트 (구현 주의, 확인 불필요)
- 기본(implicit) 흐름은 토큰을 URL 해시(`#access_token=...`)로 돌려줘 해시 라우터와 충돌한다. frontend-dev는 supabase-js를 `flowType: 'pkce'`로 만들거나, 라우터가 인증 파라미터를 먼저 처리하도록 한다(T7). supabase-js가 세션을 브라우저 저장소에 두는 것은 라이브러리 동작이므로 QA의 `localStorage` 검사는 `web/js`의 직접 사용만 대상으로 한다.

### PRD 변경 제안 (사용자 승인 필요, 모두 경미)

| # | 위치 | 제안 | 이유 |
|---|-----|-----|-----|
| P1 | §9 `profiles` | 컬럼에 `email`, `created_at`, `updated_at` 추가 | ADM-01 사용자 목록이 "이메일·가입일"을 요구하는데 브라우저는 `auth.users`를 읽을 수 없다. 가입 트리거가 복사해 둔다 |
| P2 | §9 `profiles.status` | 값 `pending`/`active`/`suspended` 명시 | AUTH-02(pending)와 ADM-01(정지)을 한 컬럼으로 표현 |
| P3 | §9 `audit_logs` | `detail jsonb` 컬럼 추가 | 권한 변경 전후 값(SEC-08)을 남기기 위해. 비밀값은 넣지 않음 |
| P4 | §9 `projects` | `updated_at` 추가, `status` 값을 WS-04에 맞춰 `draft`/`analyzed`/`judged`/`prd_final`/`closed`, `grade` 값 `A`/`B`/`C`/`D`/`HOLD`로 명시 | 목록 정렬·상태 표시 일관성. 값 이름은 M2에서 다시 확인 |

승인되지 않으면 P1만 필수(없으면 M4 AC-09 이전 ADM-01 목록에서 이메일을 보일 방법이 없음 — 대안은 관리자용 security definer 조회 함수), P2~P4는 구현 내부 명세로만 두고 PRD는 그대로 둔다.
