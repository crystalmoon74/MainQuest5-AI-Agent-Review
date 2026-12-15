# M1 backend-dev 변경 기록 (T1~T4)

작성: backend-dev · 2026-12-14 · 입력: `_workspace/M1/01_planner_tasks.md`, PRD v2.2 §5.1·§5.5·§9·§12
범위: M1-T1, T2, T3, T4. **T5(클라우드 적용·실행)는 하지 않음** — Supabase 프로젝트 준비 전.

> 실행 상태 요약: SQL(마이그레이션·pgTAP·seed·스크립트)은 **전부 미실행**(Postgres/Supabase 없음, 눈으로 재검토와 괄호·`$$` 짝 검사만). `rls_check.mjs`는 `node --check` 통과, 설정 오류 경로와 임시 모의 서버 대상 전체 코드 경로 실행만 확인(실제 Supabase 대상 미실행).

## 1. 변경 파일

| 파일 | 작업 | 내용 |
|-----|-----|-----|
| `supabase/config.toml` | T1 | 로컬 CLI 설정(auth site_url `http://localhost:5173`, Confirm email 끔, seed 경로). 클라우드에는 자동 반영 안 됨 |
| `supabase/migrations/20261214000100_auth_core.sql` | T1 | departments, profiles, `set_updated_at()`, `profiles_before_update()`, `is_admin()`, `is_active_user()`, `handle_new_user()`·`handle_user_email_change()` + auth.users 트리거, 권한·RLS |
| `supabase/migrations/20261214000200_audit_admin.sql` | T2 | audit_logs(+변경 금지 트리거), `admin_update_profile()`, `record_login()` |
| `supabase/migrations/20261214000300_projects.sql` | T3 | projects 최소 테이블, 컬럼 권한, RLS |
| `supabase/tests/rls/auth_core.test.sql` | T1 | pgTAP 허용/거부 (가입 검증, metadata 상승 무시, departments·profiles 범위·컬럼 권한) |
| `supabase/tests/rls/audit_admin.test.sql` | T2 | pgTAP (RPC 허용/거부·오류 코드, 감사 로그, 직접 쓰기 거부, 변경 금지) |
| `supabase/tests/rls/projects.test.sql` | T3 | pgTAP (AC-08, AC-02 pending/suspended, admin 읽기 전용, check 제약) |
| `supabase/tests/rls/README.md` | T1~T3 | pgTAP 실행법(로컬 / SQL Editor 수동) |
| `supabase/scripts/pgtap_sql_editor_report.sql` | T1~T3 | SQL Editor용 결과 출력 + 자동 롤백 블록 (tests/ 밖에 둬 `supabase test db`가 실행하지 않게 함) |
| `supabase/seed.sql` | T4 | **로컬 전용**: 부서 + 테스트 계정 4개(auth.users·identities 직접 삽입) |
| `supabase/seed/departments.sql`, `supabase/seed/departments.csv` | T4 | 클라우드·로컬 공용 예시 부서 8개 (멱등) |
| `supabase/scripts/bootstrap_admin.sql` | T4 | 첫 관리자 승격(SQL Editor, 감사 로그 기록) |
| `supabase/scripts/activate_test_users.sql` | T4 | 테스트 계정 A·B active, admin 계정 admin/active (감사 로그 기록) |
| `supabase/scripts/cleanup_test_data.sql` | T4 | 테스트 계정·데이터 정리(미리보기 + 주석 처리된 삭제), M6 배포 전용 |
| `supabase/tests/rest/rls_check.mjs` | T4 | Node 내장 fetch만 사용하는 REST 검증(AC-01·02·08), service_role 불필요 |
| `supabase/tests/rest/README.md` | T4 | 실행법, 판정 기준, 종료 코드 |
| `.gitignore` | T1 | `.env*`(예시 제외), supabase 로컬 상태, REST 결과 출력, QA 폴더의 토큰·세션·HAR 파일 |
| `.env.example` | T1 | 자리표시자만 (URL, anon 키, DB URL 선택, 테스트 계정 설정) |

## 2. 작업별 요약

### T1 인증 핵심 (`..._auth_core.sql`)
- **departments**: `id, name(unique), active, created_at, updated_at`. delete 권한 없음(비활성화만).
- **profiles**: `user_id(PK, auth.users FK cascade), name, email, department_id(FK), role(user/admin), status(pending/active/suspended), consent_at, created_at, updated_at` — PRD §9 v2.2 그대로.
- **handle_new_user()** (security definer, `search_path=''`): metadata에서 `name`, `department_id`, `consent`만 읽음. 부서 uuid 형식·존재·active, 이름 1~100자, `consent`가 JSON `true`인지 검사 → 실패 시 `22023 invalid_signup: {email|name|department|consent}` 예외로 가입 롤백. `role='user'`, `status='pending'`을 **명시적으로** 넣음(metadata의 role/status 무시).
- **handle_user_email_change()**: auth.users 이메일 변경 시 profiles.email 동기화(ADM-01 목록용).
- **is_admin()** = role admin **이고 status active** (정지된 관리자는 권한 상실). **is_active_user()** = status active. 둘 다 security definer, `search_path=''`, EXECUTE는 authenticated·service_role만.
- **profiles_before_update()**: 부서를 바꾸면 활성 부서인지 확인(`22023 invalid_department`), updated_at 갱신.
- 모든 함수는 `public, anon, authenticated`에서 EXECUTE 회수 후 필요한 역할에만 grant. 모든 테이블은 `revoke all ... from anon, authenticated` 후 필요한 권한만 grant(Supabase 기본 권한 무력화).

### T2 감사·관리자 RPC (`..._audit_admin.sql`)
- **audit_logs**: `id(identity), actor_id(FK 없음), action, target, detail jsonb, at`. API 역할은 select만(admin 정책). insert/update/delete 권한 없음 → 직접 호출 42501. 추가로 **update/delete/truncate 금지 트리거**(서비스 권한 포함, `55000 audit_logs_immutable`). actor_id에 FK를 두지 않은 이유: 사용자 삭제 시 `set null`이 UPDATE가 되어 금지 트리거와 충돌하고, 기록은 사용자보다 오래 남아야 함.
- **admin_update_profile(p_user_id, p_status, p_role)**: 계약 #11대로 구현 + 자기 status 변경 금지 추가(§4). 변경 전후 role/status를 `profile.update`로 기록.
- **record_login()**: 본인 `auth.login` 1건 기록(detail에 당시 status). 같은 사용자 60초 내 반복 호출은 오류 없이 무시(감사 로그 채우기 방지).

### T3 projects (`..._projects.sql`)
- 컬럼: `id, owner_id(default auth.uid()), task_name(1~200자), status(draft/analyzed/judged/prd_final/closed, 기본 draft), grade(A/B/C/D/HOLD/null), created_at, updated_at, deleted_at`.
- 컬럼 권한: insert `(owner_id, task_name)`, update `(task_name, deleted_at)`, select 전체, delete 권한은 있으나 정책 없음(계약대로 0행).
- RLS: select = (owner & active) 또는 admin / insert·update = owner & active. pending·suspended는 본인 행도 거부.

### T4 시드·부트스트랩·REST 검증
- 클라우드는 `seed/departments.sql`만 사용. 테스트 계정은 `rls_check.mjs signup`으로 정상 가입 → `activate_test_users.sql`(또는 스크립트가 출력하는 이메일 채워진 SQL)로 활성화. 첫 실제 관리자는 앱 가입 후 `bootstrap_admin.sql`.
- `rls_check.mjs`: `.env` 직접 파싱(dotenv 없음), anon 키 자리에 service_role JWT·`sb_secret_` 키가 오면 실행 거부, 결과 저장 직전 토큰·비밀번호·키 포함 여부 검사. 검증 항목 48개(가입 준비 포함) — 목록은 `supabase/tests/rest/README.md`.

## 3. RLS·권한 요약

| 테이블 | anon | authenticated (일반) | authenticated (admin) | 직접 쓰기 |
|-------|------|------|------|------|
| departments | select: active만 | select: active + 본인 소속 부서 | select 전체, insert·update(name, active) | delete 권한 없음 |
| profiles | 권한 없음(42501) | select 본인, update 본인 `(name, department_id)`만(정지 시 0행) | select 전체. role/status 직접 update 불가 → RPC | insert/delete 권한 없음 |
| audit_logs | 권한 없음 | select 0건 | select 전체 | insert/update/delete 권한 없음 + 변경 금지 트리거 |
| projects | 권한 없음 | owner & active: select·insert·update(task_name, deleted_at) | select 전체, 쓰기 0행/42501 | delete 정책 없음(0행), status·grade 사용자 수정 불가 |

| 함수 | EXECUTE | 비고 |
|-----|--------|-----|
| is_admin, is_active_user | authenticated, service_role | 정책용 |
| admin_update_profile | authenticated (내부에서 is_admin 확인) | |
| record_login | authenticated | |
| handle_new_user, handle_user_email_change, set_updated_at, profiles_before_update, audit_logs_block_mutation | API 역할 없음 | 트리거 전용 |

## 4. API 계약 대비 차이

계약 표(#1~#13)의 요청·응답 형태는 그대로 구현했다. 아래는 계약에 없던 **추가 제한**과 명시가 필요한 점이다.

| # | 차이 | 이유 / 프런트 영향 |
|---|-----|-----------|
| 11 | 오류 1종 추가: 관리자 **자기 status 변경** → `42501 'cannot_change_own_status'` | 관리자가 자기를 정지·대기로 바꿔 잠기는 것 방지. M4 화면은 본인 행의 상태 변경 버튼을 숨기거나 이 코드를 안내 |
| 11 | 변경 항목이 둘 다 null → `22023 'invalid_value'` | 무의미한 호출·감사 로그 방지 |
| 12 | 사용자 insert 가능 컬럼 `owner_id, task_name`, update 가능 컬럼 `task_name, deleted_at`. **status·grade 직접 수정은 403 42501** | 등급은 코드 계산(PRD §6.2)이므로 사용자가 grade를 쓰면 판정 우회. **M2에서 status 전이가 필요하면 새 마이그레이션으로 RPC 또는 컬럼 grant 추가 필요** |
| 7 | `record_login`은 60초 내 재호출 시 기록 없이 성공(void). 비로그인(anon) 호출은 401 42501 | 계약 동작(실패해도 흐름 계속)과 호환 |
| 5 | 일반 사용자는 **본인 소속 부서가 비활성이어도** `department` 임베드로 볼 수 있음 | 비활성화 후에도 프로필 화면에 부서명이 null이 되지 않게 |
| 6 | 정지(suspended) 사용자의 본인 profiles update는 0행 | 정지 계정의 정보 변경 차단 |
| 13 | audit_logs는 서비스 권한으로도 수정·삭제 불가(`55000 audit_logs_immutable`) | 위·변조 방지. M6 테스트 데이터 정리 때도 감사 로그는 남음 |
| 3 | 가입 실패 사유 메시지: `invalid_signup: email/name/department/consent` (GoTrue가 500 `unexpected_failure`로 감싸 프런트엔 전달 안 됨 — 계약과 동일) | DB 로그에서 원인 확인용 |

### 엔드포인트 요청·응답 예시 (REST, 기대값 — 미실행)

```
# 부서 (anon)
GET /rest/v1/departments?select=id,name&active=eq.true&order=name      -> 200 [{"id":"…","name":"IT운영팀"}, …]

# 가입 우회 (부서 없음)
POST /auth/v1/signup {"email":"…","password":"…","data":{"name":"x","consent":true}}
  -> 500 {"code":500,"error_code":"unexpected_failure","msg":"Database error saving new user"}

# 본인 role 수정 시도
PATCH /rest/v1/profiles?user_id=eq.{uid} {"role":"admin"}               -> 403 {"code":"42501","message":"permission denied for table profiles",…}

# pending 사용자 작업 생성
POST /rest/v1/projects {"task_name":"x"}                                  -> 403 {"code":"42501","message":"new row violates row-level security policy for table \"projects\"",…}

# A 토큰으로 B 작업 조회 / 수정 (Prefer: return=representation)
GET   /rest/v1/projects?id=eq.{bId}                                       -> 200 []
PATCH /rest/v1/projects?id=eq.{bId} {"task_name":"x"}                     -> 200 []

# 관리자 승인
POST /rest/v1/rpc/admin_update_profile {"p_user_id":"{uid}","p_status":"active"}
  -> 200 {"user_id":"…","name":"…","email":"…","department_id":"…","role":"user","status":"active","consent_at":"…","created_at":"…","updated_at":"…"}
비관리자 -> 403 {"code":"42501","message":"forbidden"} / 잘못된 값 -> 400 {"code":"22023","message":"invalid_value"} / 대상 없음 -> {"code":"P0002","message":"not_found"} (HTTP 상태는 PostgREST 매핑에 따름, T5에서 확인)

# 로그인 기록
POST /rest/v1/rpc/record_login {}                                         -> 204
```

## 5. 클라우드 적용 순서 (M1-T5에서 수행)

1. **T0 확인**: 프로젝트 생성, Authentication에서 Confirm email 끔, Site URL `http://localhost:5173`, Redirect URLs `http://localhost:5173/**`. 루트 `.env`에 `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `TEST_PASSWORD` 기록 (service_role 키·DB 비밀번호는 채팅에 붙여넣지 않음).
2. **마이그레이션 적용** — 둘 중 한 가지 방식만 쓴다.
   - (권장, 비밀번호 불필요) SQL Editor에서 `20261214000100_auth_core.sql` → `…0200_audit_admin.sql` → `…0300_projects.sql` 순서로 파일 전체를 붙여넣어 각각 1회 실행.
   - 또는 `npx supabase@latest login` → `npx supabase@latest link --project-ref <ref>` → `npx supabase@latest db push` (DB 비밀번호 입력 필요, Docker 불필요 예상 — 미확인).
   - 주의: SQL Editor로 적용한 뒤 나중에 `db push`를 쓰려면 이력 등록이 필요: `npx supabase migration repair --status applied 20261214000100 20261214000200 20261214000300`.
3. **부서**: SQL Editor에서 `supabase/seed/departments.sql` 실행 (마지막 select로 8개 확인).
4. **점검**: Dashboard → Database → Security Advisor에서 RLS 미적용·search_path 경고가 없는지 확인. Table Editor에서 4개 테이블 모두 "RLS enabled".
5. **(선택) pgTAP**: `supabase/tests/rls/README.md` B 절차로 3개 파일을 SQL Editor에서 실행 → `failed=0` 확인.
6. **REST 검증**:
   1. `node supabase/tests/rest/rls_check.mjs signup`
   2. 출력된 활성화 SQL을 SQL Editor에서 실행
   3. `node supabase/tests/rest/rls_check.mjs check --out _workspace/M1/qa/rls_check_result.json` → 종료 코드 0 확인
7. **첫 관리자**: 프런트 가입 화면(또는 API)으로 실제 관리자 계정 가입 → `supabase/scripts/bootstrap_admin.sql`의 `<ADMIN_EMAIL>`을 바꿔 SQL Editor에서 실행.
8. 결과·실제 응답 예시를 이 파일 "T5" 절에 추가하고 §4 예시와 대조.
9. (M6 배포 전) `supabase/scripts/cleanup_test_data.sql`로 테스트 계정 정리.

## 6. 미실행 항목과 실행 조건

| 항목 | 상태 | 실행 조건 |
|-----|-----|---------|
| 마이그레이션 3개 적용 | 미실행 | 클라우드 프로젝트(T0). 문법은 눈으로 재검토 + `$$`·괄호 짝 검사만 함. SQL 파서 도구 설치는 이 세션에서 허용되지 않아 못 함 |
| pgTAP 3개 파일 | 미실행 | SQL Editor 수동 또는 Docker 로컬 `supabase test db`. `pgtap_sql_editor_report.sql`은 pgTAP 내부 임시 테이블 `__tresults__`(열 `numb, ok, descr`)에 의존 — 실제 확인 필요 |
| `seed.sql`(로컬 전용) | 미실행 | Docker 로컬 스택. auth.users 직접 삽입 방식은 GoTrue 버전에 따라 로그인 실패 가능 |
| `rls_check.mjs` 실제 대상 실행 | 미실행 | T0 완료 + 위 2~3단계. 구문 검사·설정 오류 경로·모의 서버 전체 경로 실행만 확인(모의 서버 결과는 판정 근거가 아님) |
| `npx supabase db push`의 Docker 불필요 여부 | 미확인 | T5에서 확인 |
| 테스트 이메일 도메인 `example.test` 허용 여부 | 미확인 | Auth가 `email_address_invalid`로 거부하면 `TEST_EMAIL_DOMAIN` 변경 (README 안내) |

## 7. 다음 마일스톤 참고

- M2: projects의 status 변경·복제가 필요하면 새 마이그레이션으로 RPC 추가(권장) 또는 update 컬럼 grant 추가. grade는 계속 서버(서비스 역할/규칙 엔진)만 기록.
- M4: ADM-01 화면은 `admin_update_profile`을 그대로 사용. 관리자 열람 감사(ADM-05)는 별도 RPC/함수로 `audit_logs`에 기록해야 함(현재 select 정책만으로는 기록되지 않음).
- AUTH-06(도메인 제한)은 `handle_new_user()`를 새 마이그레이션에서 `create or replace`하면 된다.

## T5. 클라우드 적용·실행 결과 (2026-12-14, 오케스트레이터 수행)

| 단계 | 결과 |
|-----|-----|
| Auth 설정 | 사용자가 Confirm email 끔 → `/auth/v1/settings` `mailer_autoconfirm=true` 확인 |
| 마이그레이션 3개 + `seed/departments.sql` | 사용자가 SQL Editor로 적용. anon으로 departments 200·8건, profiles/projects/audit_logs 401 `42501` 확인 |
| `rls_check.mjs signup` | 12/12 통과 (AC-01 우회 가입 5건 차단, 테스트 계정 4개 생성) |
| 활성화 SQL | 사용자가 SQL Editor로 실행 |
| `rls_check.mjs check` | **38/38 통과** (AC-01 1, AC-02 5, AC-08 10, ADM-01 4, ADM-02 1, AUTH-04 3, AUTH-05 1, SEC-02 1, SEC-08 7, WS-01 2, setup 3). 결과: `_workspace/M1/qa/rls_check_result.json` |
| pgTAP | 미실행 (선택 항목, REST 결과로 대체) |
| `npx supabase db push` | 사용하지 않음 (SQL Editor로 적용). 이후 CLI를 쓰면 `migration repair` 필요 |
| 비고 | 사용자가 처음에 실제 값을 `.env.example`에 넣어 오케스트레이터가 `.env`로 옮기고 예시 파일을 자리표시자로 복구. `web/config.local.js` 생성(gitignore) |

## 재작업 1 — SEC-F-01 (+ SEC-F-07) (2026-12-14, backend-dev)

### 변경 파일

| 파일 | 변경 |
|-----|-----|
| `.env.example` | `TEST_PASSWORD=` 빈 값. 주석: rotate 명령이 무작위 값 생성, 규칙(20자 이상·대소문자·숫자), 테스트 관리자 정지 안내 |
| `supabase/tests/rest/rls_check.mjs` | ① TEST_PASSWORD 규칙 검사(`testPasswordProblem`): 비었거나 20자 미만이거나 영문 소문자·대문자·숫자 중 하나라도 없으면 종료 코드 3 + rotate 안내. ② 새 모드 `rotate-password`. ③ `check`: 테스트 관리자가 `admin/suspended`면 종료 코드 2 + `resume_test_admin.sql` 안내, 검증이 끝나면 `suspend_test_admin.sql` 안내 출력. ④ 직접 실행할 때만 `main()`이 돌도록 가드(단위 테스트용 export: `generateTestPassword`, `testPasswordProblem`, `replaceEnvValue`, `prepareAtomicWrite`, `atomicWriteFile`) |
| `supabase/tests/rest/README.md` | 비밀번호 규칙, rotate 절차, "테스트 관리자 정지" 절, 종료 코드 표 |
| `supabase/scripts/suspend_test_admin.sql` (신규) | 테스트 관리자 `status='suspended'`(role은 admin 유지) + `audit_logs` `profile.suspend_test_admin`. 마지막에 테스트 계정·모든 관리자 목록 |
| `supabase/scripts/resume_test_admin.sql` (신규) | 검증 직전 `active` + `profile.resume_test_admin`. role이 admin이 아니면 예외 |
| `supabase/scripts/activate_test_users.sql` | 머리 주석에 정지 안내 1줄 |
| `supabase/scripts/cleanup_test_data.sql` | 0) 관리자 권한을 가진 모든 계정 목록(F-01 권장 3), 미리보기·삭제 패턴에 `local-%@example.test` 추가(F-07) |
| `supabase/seed.sql` | (F-07) 맨 앞 가드: `mq5.allow_local_seed`가 `'on'`이 아니면 예외, `auth.users`에 `local-%@example.test` 이외 사용자가 있으면 예외. 계정 생성·상태 변경 블록에도 플래그 재확인. 하드코딩 비밀번호 제거 → 세션 설정 `mq5.local_seed_password`(20자 이상) 또는 없으면 무작위(로그인 불가) |
| `supabase/seed/local_seed_enable.sql` (신규) | `set_config('mq5.allow_local_seed','on', false)` 한 줄. 로컬 `supabase db reset`용 |
| `supabase/config.toml` | `[db.seed] sql_paths = ["./seed/local_seed_enable.sql", "./seed.sql"]` |

마이그레이션은 바꾸지 않았다(스키마 변경 없음).

### `rotate-password` 동작

1. `.env`의 현재 `TEST_PASSWORD`로 4개 계정(`{prefix}-a/-b/-admin/-pending@{domain}`) 로그인. 하나라도 실패 → 아무것도 바꾸지 않고 종료 1. 이 모드만 약함 검사를 건너뛴다(빈 값은 거부). 테스트 관리자가 정지 상태여도 로그인은 되므로 rotate는 정지 상태에서 실행해도 된다.
2. 32자 비밀번호 생성(`randomBytes` + 거부 샘플링, 62자 영문·숫자, 세 문자군 포함 보장). 새 `.env` 내용을 같은 폴더 임시 파일 `.env.{pid}.{hex}.tmp`(`.gitignore`의 `.env.*`)에 미리 쓰고 다시 읽어 확인 — 쓰기가 안 되는 환경이면 계정을 건드리기 전에 멈춘다.
3. 계정별 `PUT /auth/v1/user {password}`. 실패하면 이미 바꾼 계정을 같은 세션 토큰으로 구 비밀번호로 되돌리고 계정별 상태(구/새)를 보고, `.env`는 그대로, 임시 파일은 삭제. 되돌리기까지 실패한 계정이 있을 때만 임시 파일(새 비밀번호만 들어 있음)을 남기고 경로와 복구 방법을 출력. GoTrue 오류 코드(`reauthentication_needed`, `weak_password`, `same_password`, 429 등)를 그대로 보여 주고 원인 안내.
4. 전부 성공 → 임시 파일 rename으로 `.env`의 `TEST_PASSWORD` 줄만 교체(다른 줄·주석·CRLF·BOM 보존, 백업 없음).
5. 새 비밀번호로 4개 재로그인 + 구 비밀번호로 테스트 관리자 로그인 거부(400) 확인. 이상 있으면 종료 1.
- 비밀번호 값은 출력하지 않는다(콘솔 출력은 `redact()`를 거침). `TEST_PASSWORD`가 셸 환경변수로 지정돼 있으면 거부(종료 3).
- 대상 외: 이메일 패턴이 같은 다른 계정(`mq5test-sec1-mxmx0hua@example.test`, AC01 우회 시도 계정 등)은 비밀번호를 모르므로 바꾸지 않는다 → `cleanup_test_data.sql`로 삭제 권장(특히 `-sec1-` 계정은 user_metadata.role=admin이 남아 있음, SEC-F-09).
- Auth 요청 약 13건.

### 검증 (실행한 것)

| 항목 | 결과 |
|-----|-----|
| `node --check supabase/tests/rest/rls_check.mjs` | 통과 |
| 오프라인 단위 테스트(스크래치 임시 파일, 실행 후 삭제) | 통과 — 생성 2000회 모두 32자·`[A-Za-z0-9]`·규칙 만족·중복 없음, 문자 분포 ±15% 이내, 길이 <32 거부 / 규칙: 빈 값·자리표시자·10자 안팎 단어+숫자+기호형·19자·문자군 누락 거부, 20자 허용 / 줄 교체: CRLF·주석 줄(`# TEST_PASSWORD=`)·`export`·따옴표 값·BOM·접두/접미가 같은 다른 키(`TEST_PASSWORD_OTHER`, `MY_TEST_PASSWORD`) 보존, 줄 없으면 추가, 공백·`#` 값 거부 / 원자적 쓰기 후 폴더에 `.env`만 남음(임시·백업 없음) |
| 모의 Auth 서버(127.0.0.1, 실행 후 삭제) | 통과 — 약한 비밀번호로 check → 3 / ADMIN 변경 실패(`reauthentication_needed`) → A·B 되돌림, `.env` 바이트 동일, 임시 파일 없음, 오류 코드·Secure password change 안내 출력 / 구 비밀번호 불일치 계정 1개 → 아무 계정도 안 바뀜 / 성공 → `.env`는 TEST_PASSWORD 줄만 다름, 4계정 새 값, 구 값 디스크에 없음 / 관리자 suspended로 check → 2 + resume 안내 / 모든 출력·결과 JSON에 구·새 비밀번호 없음 |
| 실제 `.env`로 `check` | 종료 코드 3(20자 미만) — 네트워크 요청 전에 멈춤, 값 미출력 |

**미실행**: 실제 클라우드 대상 `rotate-password`·`check`(오케스트레이터 몫), suspend/resume SQL(SQL Editor), `seed.sql` 가드(로컬 스택 없음). 특히 `supabase db reset`이 `sql_paths`의 두 파일을 **같은 DB 세션**에서 실행하는지 확인하지 못했다. 세션이 다르면 로컬 reset에서 seed가 가드에 걸려 실패한다 → 그때는 `psql "<로컬 DB URL>" -c "set mq5.allow_local_seed = 'on'" -f supabase/seed.sql`로 수동 실행(로컬 전용).

### 오케스트레이터 실행 순서

1. (선택) Dashboard → Authentication → Providers → Email의 **Secure password change**가 켜져 있으면 끈다(켜져 있으면 PUT이 `reauthentication_needed`로 실패하고 스크립트가 자동 되돌린다).
2. `node supabase/tests/rest/rls_check.mjs rotate-password` → 종료 코드 0 확인. (구 비밀번호가 현재 `.env` 값이므로 그대로 실행. 실패하면 출력된 계정별 상태·오류 코드를 보고)
3. 예시 값 차단 확인: 저장소 예시 비밀번호로 `mq5test-admin@example.test` 로그인 → 400 `invalid_credentials` (rotate 5단계에서 자동 확인됨).
4. 검증: 테스트 관리자가 active면 바로, suspended면 SQL Editor에서 `resume_test_admin.sql` 먼저 → `node supabase/tests/rest/rls_check.mjs check --out _workspace/M1/qa/rls_check_result.json` → 종료 코드 0.
5. **바로 `supabase/scripts/suspend_test_admin.sql`을 SQL Editor에서 실행**(사용자 작업). 마지막 select로 테스트 관리자 `suspended`, 다른 `admin/active` 계정이 없는지(또는 의도한 실제 관리자뿐인지) 확인. 실제 관리자를 부트스트랩하기 전에는 활성 관리자가 0명이 되는 것이 정상.
6. (권장) `cleanup_test_data.sql` 미리보기로 `mq5test-sec1-mxmx0hua@example.test`와 AC01 우회 시도 흔적 확인 후 보안 검토용 계정 삭제.

### SEC-F-09 (정보) 규칙 기록

권한 판정은 `profiles`/`is_admin()`(필요 시 `app_metadata`)으로만 한다. RLS·Edge Function·프런트 분기에서 `auth.jwt()->'user_metadata'`, `user.user_metadata`, `raw_user_meta_data`를 권한 근거로 쓰지 않는다(`handle_new_user`의 name·department_id·consent 읽기만 예외). 이번 재작업에서는 코드 변경 없음.
