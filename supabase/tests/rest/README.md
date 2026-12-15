# REST RLS 검증 (`rls_check.mjs`)

Docker·npm 설치 없이 Node 18+(현재 v24) 내장 `fetch`로 Supabase REST/Auth API를 직접 호출해 M1 수용 기준을 확인한다.

| 구분 | 확인 내용 |
|-----|---------|
| AC-01 | 부서 없음·없는 부서·부서 id 형식 오류·이름 공백·동의 없음으로 **API 직접 가입** → 모두 실패, 실패한 이메일로 로그인 불가 |
| AC-02 | pending 계정 로그인 성공 + 프로필 `status='pending'`(화면은 승인 대기로 분기), pending의 projects 생성 403/조회 0건, 본인 status·role 수정 403, `admin_update_profile` 자기 승인 403 |
| AC-08 | A 토큰으로 B 작업 조회 0건·수정 0행·삭제 0행·B 명의 생성 403, B 작업 불변 확인, 관리자 읽기 허용·수정 0행, anon 조회 401 |
| 기타 | metadata 권한 상승(role/status) 무시, grade 직접 수정 403, audit_logs 직접 insert 403, 관리자 audit_logs 조회, `admin_update_profile` 오류 코드 |
| **M2** AC-04 | (fixture 필요) 승인 전 STEP 2 `current`·STEP 3 `locked/need_approval_1`, input 승인 `invalid_stage`, B 승인 `not_found`, artifacts 직접 PATCH/insert/DELETE 403(관리자 포함), pending 승인 `forbidden`, 승인 ① 성공 → STEP 2 `done`·STEP 3 `current`·status `analyzed`, 멱등 재승인, 입력 수정 → input v2·STEP 2 `stale`·STEP 3 `locked`·status `draft`, 이전 분석 재승인 `stale` |
| **M2** AC-07 | 작업 생성 → `save_input` v1 → 같은 행 덮어쓰기(v1 유지, 행 1개, 업무명 갱신) → 로그아웃 → 재로그인 → 목록(#14)·최신 입력(#20)·단계 상태(#19) 스냅샷 동일 |
| **M2** WS-01 | 복제(최신 input만 v1로, draft), 소프트 삭제(과거 시각을 보내도 서버 `now()`), 목록 제외, 되살리기·수정·`save_input` → `55000 project_deleted`, 삭제 작업 단계 상태·복제 → `not_found`, 관리자 토큰으로 `project.delete` 감사 1건(detail은 `owner_id`만), 일반 사용자 감사 0건, status 직접 수정 403 |
| **M2** WS-02 | `save_input` 거부: 허용 외 키·`doc_ids` 비어 있지 않음·타입 불일치 → `invalid_payload`, 문제점 20,001자·개선 희망 5,001자 → `payload_too_long`, 업무명 201자·공백 → `invalid_task_name`, 거부 뒤 내용 불변 |
| **M2** AC-08 확장 | B가 A 작업 `project_step_states`·`save_input`·`duplicate_project` → `not_found`, artifacts 조회 0건 / 관리자 artifacts 읽기 허용·`save_input` `not_found` / pending RPC `forbidden` / anon RPC 401 / 없는 작업 `not_found` |
| **M3a** AC-13 | `llm_settings` 직접 GET: A 403·anon 401·**관리자도 403**(`42501`), A·관리자 직접 POST/PATCH/DELETE 403, A·pending 관리자 RPC #26~#31 6개 모두 `42501 forbidden`, A·관리자·anon `llm_claim_test`·`llm_record_test` 403/403/401 `42501`, 일반 사용자 `llm_setting.*` 감사 0건 |
| **M3a** AC-12 | 가짜 키(`MQ5FAKEKEY-`+무작위 32자, 실행마다 메모리에서 생성)로 설정 생성 → 응답·목록 `key_masked`=`••••`+끝 4자리, `key_secret_id`·`key_hint` 없음, 키 0회 / 입력 검증 11종(모델 `../x`·URL, 짧은 키, 키 공백, provider, 한도, tier, 이름, 단계별 모델, 이름 중복, provider 변경) / `llm-proxy`: A·pending 403, 토큰 없음 401, 400·404·405, 가짜 키 연결 테스트 → `ok:false invalid_key`, 10초 안 재시험 429 `test_throttled`+`retry_after` / 수정 / 키 교체 → `key_masked` 변경·`last_test_*` null / (`--llm-live`) 실제 활성 설정 연결 테스트 `ok:true` / 감사 create·update·key_rotate·activate·deactivate·delete, detail에 키·끝 4자리·`key_secret_id` 없음 |
| **M3a** AC-16·LLM-06 | anon·A·관리자 `get_llm_notice` 같음(`{active,tier}`만) / (활성 설정이 있을 때) paid 가짜 설정 활성 → `{active:true,tier:'paid'}`, 활성 1개·맨 앞, 활성 삭제 `55000 setting_active` → **원래 설정 다시 활성** → 기준값 복귀 → paid 설정 삭제 |
| **M3b-1** RUN | `agent-run`(#48): 토큰 없음 401·OPTIONS 204·GET 405·형식 400·pending 403(RUN-07), 승인 ① 전 assess 409 `stage_locked`(RUN-05), B 가 A 작업 start 404(RUN-02b·c), authenticated `run_logs` insert·`runs` update/insert·서비스 전용 RPC 5종 42501(RUN-03). **가짜 키 설정을 잠깐 활성**으로 두고: 동시 start 202+409 `run_in_progress`(RUN-04), 실행 → 자동 마스킹 로그 → `invalid_key` 실패·최종 error·runs 스냅샷 모델(RUN-08), B 가 A 의 run·로그 0건·취소 `not_found`(RUN-02a), 분당 한도 대기 중 취소 → `cancelled`·로그 증가 없음(RUN-06). 끝에 원래 활성 복구·가짜 설정 삭제 |
| **M3b-1** AC-15·F-17 | `get_my_llm_usage` 본인 값·anon 401(AC15-02), 연결 테스트 → 키 교체 → 즉시 재시험 429 `test_throttled`(F17-01) |
| **M3b-1** `--llm-live` | 실제 활성 설정으로 case-04(가짜 PII) 분석 1회: 202 → `awaiting_approval`, 로그 plan·tool_call·observe, runs.model = 활성 모델(RUN-01), state·로그·분석 결과에 누출 0·findings 일치(PII-01). Gemini 약 3~6회 |
| **M3b-1** `limits` AC15-01 | 가짜 키 설정(`per_user_daily_limit` = B 사용량+1) 활성 → B 1회째 202(invalid_key 실패, 1건 소비) → 2회째 429 `user_daily_limit`+`reset_at`·`limit`·`used` → 복구 |
| **M3b-1** `agent` AC10-01 | `[M3b AC-10] 잘못된 모델` 설정(U7) 활성 → A start → **곧바로 원래 활성 복구**(LLM-06) → run `failed`·`model_not_found`, 재시도 error 3행(attempt 1~3, max_attempts 3, "재시도 n/3") + 최종 error, runs.model = 잘못된 모델 |
| **M3b-2** 참고문서 | (Gemini 0) A: `add_document` case-04 값 → 200·findings·응답/`documents.masked_text` 누출 0·`document` 안 masked_text 없음·input doc_ids(DOC-01), `save_input` 의 doc_ids 무시(DOC-05), 6번째 409 `document_limit`·합계 100,001자 409 `document_total_limit`·빈 본문 400 `empty_text`·100,001자 400 `document_too_long`·460KB 413·start 5KB 400·토큰 없음 401(DOC-02), B 의 추가 404·삭제 P0002·조회 [](DOC-03), `agent_add_document` 직접·documents insert/update/delete 42501(DOC-04), `delete_document` → 조회 []·doc_ids 제거·멱등(DOC-06) |
| **M3b-2** mask_preview | A: 200 `{input,docs,total_findings}`·findings = case-04 기대값·누출 0·사용량 변화 0, B 404, 본문 5KB 400(PREV-01) |
| **M3b-2** 판정 조정·D 종료 | fixture(`m3b2_fixture_assessment.sql`) 필요. 사유 9자 22023 `reason_required`(ADJ-01), 사유 10자+ A→B 조정 → 새 version 승인·adjustment·projects.grade·audit(ADJ-02), 재조정 55000 `already_approved`·B 조정 P0002(ADJ-03), D 그대로 승인 → `closed`·prd start 409 `stage_locked`+`lock_reason: grade_not_eligible`(AC05-01). fixture 가 없으면 SKIP + 후보 목록 |
| **M3b-2** `--llm-live` | 계정 B, case-01: 분석 → 승인 ① → 판정(ASSESS-01: 202 → A/B/C `awaiting_approval`·D/HOLD `completed`, rules_version, score_suitability 로그) → 승인 ② → PRD(PRD-01: sections 15·validation.missing·pattern 6종, D/HOLD 면 SKIP) → 승인 ③, 승인 뒤 run `completed`+approval 1행(APPR-01). 실패 항목에는 정리 전에 run_id·status·error_code·http_status·마지막 error 로그를 남긴다. Gemini 약 9~16회 |
| **SEC-F-12** (`limits`) | 계정 B로 작업 31회 생성 → 30회 201, 31번째 `54000 project_rate_limited`, 복제도 거부, 만든 작업 소프트 삭제 |

## 준비

1. 마이그레이션 5개 적용(M1 3개 + M2 `…0400_artifacts.sql`, `…0500_workspace_rpc.sql`), `supabase/seed/departments.sql` 실행 (부서 1개 이상 필요)
2. 대시보드 Authentication → Sign In / Providers → Email: **Confirm email 끔**
3. 프로젝트 루트에 `.env` (`.env.example` 복사):
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`(anon 또는 publishable 키)
   - `TEST_PASSWORD` (**20자 이상, 영문 대문자·소문자·숫자 포함**, 테스트 전용). `.env.example`은 빈 값이다. 계정이 이미 있으면 `rotate-password`로 무작위 값을 만든다. 규칙을 어기면 종료 코드 3으로 실행을 거부한다 (SEC-F-01)
   - 선택: `TEST_EMAIL_PREFIX`(기본 `mq5test`), `TEST_EMAIL_DOMAIN`(기본 `example.test`)
   - **service_role / secret 키는 넣지 않는다.** 들어 있으면 스크립트가 실행을 거부한다.

## 실행 (프로젝트 루트에서)

```
node supabase/tests/rest/rls_check.mjs signup
```
- 테스트 계정 4개 가입: `{prefix}-a`, `-b`, `-admin`, `-pending` @ `{domain}` (이미 있으면 재사용)
- `-pending` 계정은 가입 metadata에 `role: admin, status: active`를 넣어 권한 상승을 시도한다 (무시돼야 정상)
- AC-01 우회 가입 5건 시도
- 마지막에 **활성화 SQL**(이메일이 채워진 `activate_test_users.sql`)을 출력한다

→ Supabase Dashboard → SQL Editor에서 출력된 SQL 실행 (A·B active, admin 계정 admin/active, pending은 그대로)
→ 검증을 바로 하지 않는다면 곧바로 `supabase/scripts/suspend_test_admin.sql` 실행 (아래 "테스트 관리자 정지")

```
node supabase/tests/rest/rls_check.mjs check --out _workspace/M1/qa/rls_check_result.json
```
- 4개 계정 로그인 → AC-02·AC-08 요청 실행 → 결과 JSON을 화면과 파일로 출력
- 계정이 준비되지 않았으면 종료 코드 2와 함께 활성화 SQL을 다시 출력한다
- 테스트 관리자가 `suspended`이면 종료 코드 2와 함께 `resume_test_admin.sql` 안내를 출력한다
- 끝나면 `suspend_test_admin.sql` 실행 안내를 출력한다

이미 계정이 준비돼 있으면 `node supabase/tests/rest/rls_check.mjs` (= `all`) 한 번으로 가입 확인 + 검증까지 끝난다. `--reuse`는 가입 단계를 건너뛴다.

## M2 fixture (AC-04 판정용)

AC-04는 "분석 결과가 있지만 승인 전" 상태가 필요하다. 분석 결과는 서비스 역할만 쓸 수 있으므로(브라우저·REST 쓰기 권한 없음) SQL Editor로 넣는다.

1. 테스트 계정 A가 active인지 확인한다(`signup` + 활성화 SQL).
2. SQL Editor에서 `supabase/scripts/m2_fixture_artifacts.sql` 실행. 기본으로 A에게 `[M2 fixture] 승인 테스트 n` 작업 3개(입력 + 미승인 분석)를 만든다. 다시 실행하면 번호를 이어서 3개를 더 만든다. 이메일이 `mq5test-*@example.test`가 아니거나, active가 아니거나, role이 user가 아니면 아무것도 만들지 않고 중단한다.
3. `check`는 실행할 때마다 승인 전 fixture 1개를 쓴다(승인 → 입력 수정 → 복제·소프트 삭제). UI QA(T11)도 fixture를 쓰므로 남은 개수를 확인하고 모자라면 다시 실행한다. 마지막 select가 fixture별 STEP 2·3 상태를 보여 준다.
4. 승인 전 fixture가 없으면 `AC04-*` 12개를 **SKIP**으로 기록하고 종료 코드는 실패 여부로만 정한다. 요약 줄의 `skipped=0`을 꼭 확인한다.

M2 항목은 `check`마다 A에게 `[rls_check] M2 저장 …` 작업 1개와 복제본 1개(바로 소프트 삭제)를 더 만들고, 관리자 감사 로그에 `project.delete` 1건을 남긴다. 또 A를 한 번 로그아웃·재로그인한다(Auth 요청 2건 추가).

RPC 오류는 응답의 `code`(SQLSTATE)와 `message`(토큰)로 판정한다. HTTP 상태는 PostgREST 매핑을 따르므로 판정에 쓰지 않는다(예상: `22023`·`P0002` → 400, `55000` → 500, `42501` → 401/403. 실제 값은 T9에서 기록).

## M3a (관리자 LLM 설정, `check`에 포함)

준비: 마이그레이션 `…0600_llm_settings.sql`·`…0700_project_limits.sql` 적용, Edge Function `llm-proxy` 배포(`supabase/functions/README.md`), 테스트 관리자 resume.

```
node supabase/tests/rest/rls_check.mjs check --llm-live --out _workspace/M3a/qa/rls_check_result.json
```

- **가짜 키만 쓴다.** 실행마다 `MQ5FAKEKEY-` + 무작위 32자 키 4개를 메모리에서 만들고, 결과 파일에는 끝 4자리만 남긴다. 가짜 키는 비밀값 목록에 넣어 결과 문자열에 섞이면 저장을 멈춘다. **실제 Gemini 키는 다루지 않는다.**
- 실제(활성) 설정에는 **연결 테스트(`--llm-live`일 때 1회)와 활성 복구만** 한다. 수정·키 교체·삭제는 하지 않는다.
- 활성 설정이 없으면(T10 전) 활성 전환 항목 5개(`AC16-02`, `AC16-03`, `LLM06-01~03`)를 SKIP한다 — 테스트 설정을 활성으로 남기지 않기 위해서다. `--llm-live`가 없으면 `AC12-06`을 SKIP한다. T11에서는 `skipped=0`이어야 한다.
- 끝에서(`finally`, 중간 실패 포함) 자기가 만든 `[rls_check M3a]` 설정과 이전 실행이 남긴 같은 이름의 비활성 설정을 삭제 RPC로 지우고, 원래 활성 설정을 다시 활성으로 만든다(`M3A-CLEANUP`). 실패하면 `cleanup_test_data.sql` 6)~8).
- 외부 호출: 가짜 키 설정 연결 테스트 1회(Google이 키 오류로 거부, 무료 한도 소비 없음) + `--llm-live` 1회(실제 호출). 재실행하면 각각 +1. 10초 간격 제한 때문에 같은 설정을 연달아 시험하지 않는다.
- 활성 전환 중(수 초)에는 모든 사용자 화면의 배너가 paid 기준(숨김)으로 보일 수 있다.
- Edge Function 응답은 `{error:'<토큰>'}`이므로 `actual.code`에 토큰이 들어간다. 토큰 없음 401은 게이트웨이(`verify_jwt`)가 먼저 답할 수 있어 상태 코드만 본다.

## SEC-F-12 작업 생성 상한 (`limits`, 기본 실행에 포함되지 않음)

```
node supabase/tests/rest/rls_check.mjs limits --out _workspace/M3a/qa/limits_result.json
```

- 계정 B로 로그인 → B가 최근 60초 안에 만든 작업이 있으면 서버 시각(`Date` 헤더) 기준으로 최대 65초 기다린다 → 작업 31회 생성 → 31번째가 `54000 project_rate_limited`인지 확인 → 복제도 거부 확인 → 만든 작업 30개 소프트 삭제(감사 `project.delete` 30건이 남는다, 변경 금지라 지울 수 없음).
- B의 삭제되지 않은 작업이 170개 이상이면 시험하지 않고 실패로 기록한다(200개 상한과 섞이지 않게).
- `check` 직후에 실행해도 스크립트가 기다리지만, 작업표대로 1분 간격을 두는 편이 빠르다.

## 테스트 계정 비밀번호 교체 (`rotate-password`, SEC-F-01)

```
node supabase/tests/rest/rls_check.mjs rotate-password
```
1. `.env`의 현재 `TEST_PASSWORD`(구 비밀번호)로 테스트 계정 4개(`-a`, `-b`, `-admin`, `-pending`)에 로그인한다. 하나라도 실패하면 아무것도 바꾸지 않는다. 이 명령만 구 비밀번호의 약함 검사를 건너뛴다(빈 값은 거부).
2. `crypto.randomBytes`로 32자 무작위 비밀번호(영문 대소문자·숫자 모두 포함, 특수문자 없음)를 만들고, 새 `.env` 내용을 같은 폴더의 임시 파일(`.env.{pid}.{난수}.tmp`, `.gitignore`의 `.env.*`에 걸림)로 준비한다.
3. 각 계정 `PUT /auth/v1/user {password}`. 실패하면 이미 바꾼 계정을 같은 세션으로 구 비밀번호로 되돌리고, `.env`는 그대로 둔 채 계정별 상태(구/새)를 보고한다. 되돌리지 못한 계정이 있을 때만 새 비밀번호가 든 임시 파일을 남기고 경로를 알려 준다(구 비밀번호는 들어 있지 않음).
4. 전부 성공하면 임시 파일을 rename해 `.env`의 `TEST_PASSWORD` 줄만 바꾼다(다른 줄·주석·줄바꿈 형식 보존, 백업 파일 없음).
5. 새 비밀번호로 4개 계정 재로그인, 구 비밀번호로 테스트 관리자 로그인이 거부되는지 확인한다.

- 비밀번호 값은 콘솔·파일 어디에도 출력하지 않는다.
- `TEST_PASSWORD`가 셸 환경변수로 지정돼 있으면 거부한다(.env를 바꿔도 반영되지 않으므로).
- 오류 코드는 GoTrue 값을 그대로 보여 준다. `reauthentication_needed`: Authentication → Providers → Email의 **Secure password change**가 켜져 있음 → 잠시 끄고 다시 실행. `weak_password`: 비밀번호 정책이 특수문자를 요구함. `429`/`over_request_rate_limit`: 5분 뒤.
- 이메일 패턴이 같은 다른 계정(예: 보안 검토용 `mq5test-sec1-...`)은 비밀번호를 모르므로 대상이 아니다. `cleanup_test_data.sql`로 지운다.
- Auth 요청 약 13건(로그인 4 + 변경 4 + 재로그인 5).

## 테스트 관리자 정지 (검증하지 않을 때, SEC-F-01)

개발·운영을 한 프로젝트로 쓰므로 테스트 관리자(`{prefix}-admin@{domain}`)는 **검증할 때만** `admin/active`로 둔다. `is_admin()`은 `status='active'`인 관리자만 인정하므로 정지 상태에서는 비밀번호가 새도 관리자 권한이 없다.

| 시점 | SQL Editor에서 실행 |
|-----|-----|
| 검증 직전 | `supabase/scripts/resume_test_admin.sql` |
| 검증 직후(또는 activate 직후 검증을 미룰 때) | `supabase/scripts/suspend_test_admin.sql` |

두 파일 모두 감사 로그(`profile.resume_test_admin` / `profile.suspend_test_admin`, via=sql_editor)를 남기고, 마지막에 테스트 계정과 **모든 관리자** 목록을 보여 준다. `.env`의 prefix·domain을 바꿨다면 `v_email`을 맞춘다.

| 종료 코드 | 의미 |
|---------|-----|
| 0 | 전부 통과 |
| 1 | 실패 항목 있음 |
| 2 | 계정 준비 필요 (SQL Editor 활성화, signup 먼저, 또는 테스트 관리자 정지 상태 → resume. `limits`는 B 로그인·active 필요) |
| 3 | 설정 오류 (.env, 약한/빈 TEST_PASSWORD 포함) |

## 결과 파일

- 기본 경로 `supabase/tests/rest/out/rls_check_result.json` (gitignore 대상). QA 증적은 `--out _workspace/M1/qa/...`로 저장한다.
- 항목: `id`, `ac`, `desc`, `expected`, `actual`(HTTP 상태, 오류 코드·메시지 또는 행 수), `pass`
- 토큰·비밀번호·키는 기록하지 않는다. 저장 직전에 결과 문자열에 토큰/비밀번호/키가 섞였는지 검사하고, 섞였으면 저장을 중단한다.

## 판정 기준 (API 계약 공통 규칙)

- RLS로 걸러진 select·update·delete는 오류가 아니라 **200 + 빈 배열**(`Prefer: return=representation`)
- 권한 없는 insert, 컬럼 권한 밖 update, 권한 없는 RPC는 **403 + `42501`** (anon이면 401)
- 가입 트리거 검증 실패는 GoTrue가 **500 `unexpected_failure`**로 감싼다 (상세 사유 없음)

## 주의

- 실행할 때마다 `[rls_check]` 이름의 작업이 A·B에 1건씩, M2 항목으로 A에 2건(1건은 소프트 삭제)이 더 쌓이고 fixture 1개가 소비된다(삭제 정책이 없으므로). 정리는 `supabase/scripts/cleanup_test_data.sql` (M6 배포 전 필수).
- `admin_update_profile` 검증은 상태를 바꾸지 않는 호출만 한다 (A를 active→active로 갱신해 반환 행 확인, 감사 로그 1건 추가).
- 가입이 `email_address_invalid`로 실패하면 Auth가 해당 도메인을 거부하는 것이다. `TEST_EMAIL_DOMAIN`을 실제 형식의 도메인(본인이 관리하는 도메인 등)으로 바꾼다. Confirm email이 꺼져 있으면 메일은 발송되지 않는다.
- 클라우드 Auth의 가입·로그인 요청 한도(IP당 5분 단위)에 걸리면 429가 난다. 5분 뒤 `check`만 다시 실행한다. `all` 1회는 Auth 요청 약 14건이다.

## 상태

2026-12-14 작성. 클라우드 프로젝트가 없어 **실제 Supabase 대상 미실행**. `node --check` 구문 검사, 설정 오류 경로(서비스 키 거부·자리표시자·.env 없음), 임시 모의 서버(Supabase 동작을 흉내 낸 로컬 HTTP)로 전체 코드 경로 실행과 결과 파일의 비밀값 미포함만 확인했다. 실제 판정은 M1-T5.

2026-12-14 보안 재작업 1(SEC-F-01): 비밀번호 규칙·`rotate-password`·테스트 관리자 정지 확인 추가. 오프라인 단위 테스트(생성 규칙, .env 줄 교체, 원자적 쓰기)와 모의 서버(성공·부분 실패 되돌리기·구 비밀번호 불일치·관리자 정지 시 종료 코드 2·약한 비밀번호 종료 코드 3)만 실행. **실제 클라우드 대상 rotate 미실행**(오케스트레이터가 실행).

2026-12-14 실제 Supabase 클라우드 대상 실행 완료 (M1-T5·T9, 오케스트레이터·QA): `signup` 12/12, `check` 38/38 (두 차례), `rotate-password` 종료 코드 0, 교체 후 `check` 38/38. 위 두 줄의 "미실행"은 작성 시점 기록이다. 증적: `_workspace/M1/qa/`.

2026-12-14 M2-T3: M2 항목 47건 추가(총 85건, M1 38건은 그대로). `node --check` 통과, 임시 모의 서버(M2 RPC 동작을 흉내 낸 로컬 HTTP)로 fixture 있음·없음 두 경로와 결과 파일 비밀값 미포함만 확인했다. **실제 Supabase 대상 미실행**(M2-T9에서 오케스트레이터가 실행).

2026-12-14 M3a-T4: M3a 항목 43건(AC13-* 11, AC12-* 23(AC12-08은 LLM-09, AC12-10은 LLM-02 표기), AC16-* 3, LLM06-* 3, 준비·정리 2 — 활성 설정·`--llm-live`가 없으면 6건 SKIP)과 `limits` 하위 명령(F12 3건) 추가. M1·M2 85건은 그대로. `node --check` 통과. 스크래치 모의 서버(M3a RPC·Edge Function 동작을 흉내 낸 로컬 HTTP)로 `phaseM3a`(활성 있음: 43/43, 활성 없음: SKIP 6)·`phaseLimits`(3/3) 코드 경로와 결과 문자열에 가짜 키가 없음만 확인했다. 모의 결과는 판정 근거가 아니다. **실제 Supabase 대상 미실행**(T11에서 오케스트레이터가 실행).

## M3b-1 실행 (T15, 순서)

1. `resume_test_admin.sql`(SQL Editor) — 테스트 관리자 active
2. `node supabase/tests/rest/rls_check.mjs check --llm-live --out _workspace/M3b/qa/rls_check_result.json`
3. 1분 이상 뒤 `node supabase/tests/rest/rls_check.mjs limits --out _workspace/M3b/qa/limits_result.json` (AC15-01 먼저, 그다음 SEC-F-12)
4. `node supabase/tests/rest/rls_check.mjs agent --out _workspace/M3b/qa/agent_result.json` (U7 설정 필요)
5. `get_llm_notice` 가 원래 활성(free)인지 확인 → 검증이 끝나면 `suspend_test_admin.sql`

- 가짜 키 설정은 `[rls_check M3b] …` 이름으로 만들고 끝(finally)에 원래 활성 복구 + 삭제한다. 중단되면 `cleanup_test_data.sql` 13)·16).
- 활성 설정이 없으면 활성 전환 항목(RUN-04·06·08·02a, AC15-01)은 SKIP 이다(테스트 설정을 활성으로 남기지 않기 위해).
- RUN-06 은 가짜 설정 rpm=1 로 두 번째 실행을 분당 한도 대기 상태로 만든 뒤 취소한다. 분 경계에 걸리면 SKIP(다시 실행).
- F11-01~03(서비스 역할로 승인 행 수정·승인 컬럼 직접 쓰기·승인된 insert)은 service_role 키를 쓰지 않는 이 스크립트로 확인할 수 없다 → `tests/rls/artifact_guard.test.sql`(pgTAP). F11-04(승인 RPC 성공)는 M2 AC04 항목이 회귀로 확인한다.
- Gemini 호출: check(가짜 키) Google 거부 약 3회(쿼터 0) + `--llm-live` 3~6회, limits 거부 1회, agent 404 4회(쿼터 0 가정, C7).
- PII 누출 SQL 검사: `supabase/scripts/m3b_pii_leak_check.sql`(로그 CLI 검사 뒤, U12).

## M3b-2 실행 (T28·T29, 순서)

1. SQL Editor: 마이그레이션 `…001300` → `…001400` (U17), 권한 확인 SQL·Security Advisor (U18).
2. `node supabase/scripts/build_prompts.mjs --check` + `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → `agent-run` 재배포 (U19, `--yes` 는 사용자 승인 단계에서만). `gemini.ts` 는 바뀌지 않았고 `llm-proxy` 는 `gateway.ts` 를 import 하지 않으므로 `llm-proxy` 재배포는 필요 없다.
3. 스모크(Gemini 0, U20) → `supabase/scripts/m3b2_fixture_assessment.sql` (U21) → `resume_test_admin.sql` (U22).
4. `node supabase/tests/rest/rls_check.mjs check --llm-live` → 1분 뒤 `limits` → `agent` (U23). check 1회가 fixture D 1·A 1 을 소비한다.
5. 로그 CLI 검사 → `m3b_pii_leak_check.sql`(documents 포함, U25) → `suspend_test_admin.sql` (U26). 정리 미리보기는 `cleanup_test_data.sql` 17)~20).
