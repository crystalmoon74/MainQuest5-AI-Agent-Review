# AI Agent 전환 검토 Assistant

현업 담당자가 업무명, 현재 업무와 문제점, 참고문서를 넣으면 다음 순서로 진행하는 사내용 웹 서비스입니다.

- 배포 URL: https://crystalmoon74.github.io/MainQuest5-AI-Agent-Review/ (GitHub Pages + 개발용 Supabase 프로젝트)
- 저장소: https://github.com/crystalmoon74/MainQuest5-AI-Agent-Review

1. AI 에이전트가 업무를 분석합니다.
2. AI Agent로 바꾸기에 알맞은지 판정합니다(C1~C8 점수, 등급 A/B/C/D/보류).
3. 알맞다고 판정되면 Agent PRD를 만듭니다.

단계마다 사람이 결과를 확인하고 승인해야 다음 단계로 넘어갑니다.

> 상태: **M0~M7 완료(마감 모드). 단, 테스트 데이터 정리 SQL은 사용자 실행 대기 중입니다.** M4에서 관리자 페이지(사용자·부서·작업 열람·운영 현황, 열람 감사)와 AC-09·AC-14, M5에서 평가셋 실행·세팅 비교표·실패 사례표, M6에서 최종 보안 검토와 GitHub Pages 배포(배포 URL 화면 재확인 통과 9·실패 0·미검증 3), M7에서 MCP 서버(`mcp/`)를 마쳤습니다. 이전 마일스톤(가입·로그인, 작업 목록, 단계 메뉴, 자동 저장, 관리자 LLM 설정, STEP 1~5 분석·판정·PRD·다운로드)은 회귀 통과입니다. 마감 모드에서는 QA를 마일스톤당 1회 화면 중심으로 줄이고 보안 검토를 M6 한 번으로 합쳤으므로, 미검증 항목(pgTAP 전부, 모바일 폭 등)은 아래 각 절에 그대로 적었습니다. 진행 현황은 [docs/PROGRESS.md](docs/PROGRESS.md), 변경 내역은 [CHANGELOG.md](CHANGELOG.md)에서 볼 수 있습니다.
> 요구사항: [MainQuest_5_PRD_v2.md](MainQuest_5_PRD_v2.md)

## 주요 기능 (계획)
- 회원가입(부서·이름 필수, 관리자 승인), 로그인, 사용자별 작업 저장
- 왼쪽 단계 메뉴: STEP 1 업무 입력 → 2 업무 분석 → 3 적합성 판정 → 4 PRD 생성 → 5 결과·내보내기
- 실행 로그 패널: 에이전트의 계획 → 도구 호출 → 결과 관찰 과정을 그대로 보여 줌
- 관리자 화면: 사용자·부서 관리, 사용자별 작업 열람, LLM 설정(Provider·모델·API Key), 운영 현황

## 아키텍처 (계획)
GitHub Pages 정적 웹 + Supabase(Auth, Postgres RLS, Vault, Edge Functions) + LLM API(관리자 설정, MVP는 Gemini 무료 티어). 자세한 내용은 PRD §8을 보세요.

## 디렉터리 구조
```
.claude/
  agents/            개발 하네스 에이전트 7개
  skills/            개발 하네스 스킬 (harness 메타스킬 포함)
CLAUDE.md            하네스 호출 조건과 변경 이력
MainQuest_5_PRD_v2.md
docs/                PROGRESS, acceptance, harness-validation (evaluation, SECURITY_REVIEW는 진행하며 추가)
  design/            기준 화면 3장 (M2에서 확정, 이후 화면의 기준)
web/                 정적 프런트엔드 (M1: 가입·로그인·승인 대기·비밀번호 재설정 / M2: 작업 목록·작업 화면 / M3a: 관리자 LLM 설정·무료 티어 배너)
  index.html, config.js(자리표시자), config.local.js(로컬 전용, 커밋 안 됨)
  css/               디자인 토큰, 스타일
  js/                main, router, api, render(안전한 렌더링), format, auth/, projects/(목록),
                     workspace/(작업 화면 틀), steps/(STEP 1~5), components/(사이드바·로그 패널·배너·상단바·확인 창·상태 배지),
                     admin/(관리자 하위 메뉴 nav, LLM 설정 화면 llm, 생성·수정 폼 llm-form)
supabase/
  migrations/        auth_core, audit_admin, projects, artifacts, workspace_rpc (M1·M2, 5개),
                     llm_settings(0600), project_limits(0700), llm_key_regex_fix(0800), service_role_profiles_grant(0900) (M3a, 4개),
                     artifact_guard(1000), runs(1100), llm_usage(1200) (M3b-1, 3개),
                     documents(1300), approval_assessment(1400) (M3b-2, 2개). 시간순 적용
  functions/         Edge Function. agent-run(에이전트 루프·도구·실행 시작/취소), llm-proxy(관리자 연결 테스트)와
                     _shared/(cors, auth, llm/ Provider 어댑터·게이트웨이, pii/ 마스킹, schema/ 검증기, agent/ 루프·상태·로거, tools/, prompts/, schemas/). 배포 절차는 functions/README.md
  seed/              departments.csv, departments.sql (부서 시드)
  seed.sql           로컬 전용 시드 (클라우드 실행 금지, 가드 있음)
  scripts/           bootstrap_admin, activate_test_users, suspend/resume_test_admin, m2_fixture_artifacts, m3a_key_leak_check, usage_top, cleanup_test_data,
                     build_prompts.mjs(프롬프트 번들 생성), m3b_pii_leak_check, m3b_f11_service_role_check, m3b_diag_run 등 SQL Editor용
  tests/unit/        순수 TS 모듈 단위 테스트 (Node 24 `node --test`, 160건(MCP 서버 12건 포함), README 참고)
  tests/rls/         pgTAP 테스트 (로컬 Supabase용, 작성만 하고 실행하지 않음)
  tests/rest/        rls_check.mjs (클라우드 대상 REST 검증, README 참고)
  config.toml        로컬 Supabase 설정
.env.example         환경변수 예시 (실제 값은 .env, 커밋 안 됨)
eval/                평가셋(가상 사례 5건 cases/, 업로드 시험용 가상 문서 docs/, README), 러너 run_eval.mjs, 결과 results/ (M5)
mcp/                 MCP 서버 server.mjs(C1~C8 판정 규칙·PRD 템플릿 도구 4개)와 README (M7)
.mcp.json            Claude Code용 MCP 서버 등록 (M7)
.github/workflows/   pages.yml: web/ 만 GitHub Pages로 배포 (M6)
web/vendor/          버전 고정 외부 라이브러리 사본(marked, DOMPurify, pdf.js, mammoth). 버전·sha384는 web/vendor/README.md
_workspace/          마일스톤별 중간 산출물 (하네스가 생성)
```

---

## 실행 환경 준비

M1·M2는 실제 Supabase 클라우드 프로젝트와 로컬 정적 웹으로 검증했습니다. Docker 없이 쓸 수 있는 경로를 기준으로 설명합니다.

1. [Supabase](https://supabase.com)에서 프로젝트를 만듭니다. 개발·운영을 한 프로젝트로 쓰므로 실제 사용자 데이터를 받기 전에 M6 정리 절차가 필요합니다.
2. Authentication 설정(대시보드)
   - Sign In / Providers > Email > **Confirm email**: 로컬 개발에서는 꺼도 되지만 배포 환경은 **켭니다**(SEC-F-02). 현재 개발 프로젝트는 켜져 있고 `mailer_autoconfirm=false`를 확인했습니다(2026-12-15, 사용자 보고). 아래 "배포" 절 참고.
   - URL Configuration > **Site URL**: `http://localhost:5173`
   - URL Configuration > **Redirect URLs**: `http://localhost:5173/**` (와일드카드 도메인은 넣지 않음)
   - Password 정책: 화면은 8자 이상·영문+숫자를 요구하지만 클라우드 기본값은 더 약합니다. 최소 길이 8 이상과 문자 조건을 직접 켜 주세요.
3. 프로젝트 루트에서 `.env.example`을 `.env`로 복사하고 다음만 채웁니다.
   - `SUPABASE_URL`: `YOUR_SUPABASE_URL`
   - `SUPABASE_ANON_KEY`: `YOUR_SUPABASE_PUBLISHABLE_KEY` (publishable 또는 anon 키)
   - `TEST_PASSWORD`는 비워 둡니다. 검증용 계정을 만든 뒤 `rotate-password` 명령이 무작위 값을 생성해 `.env`에 씁니다.
   - **service_role / secret 키와 DB 비밀번호는 넣지 않습니다.** 스크립트와 웹은 이 키를 감지하면 실행을 거부합니다.
4. `web/config.local.js`를 만듭니다(커밋되지 않는 파일).
   ```js
   export default {
     SUPABASE_URL: 'YOUR_SUPABASE_URL',
     SUPABASE_ANON_KEY: 'YOUR_SUPABASE_PUBLISHABLE_KEY',
   };
   ```

## DB 적용

Supabase Dashboard > SQL Editor에서 순서대로 실행합니다.

1. `supabase/migrations/20261214000100_auth_core.sql`
2. `supabase/migrations/20261214000200_audit_admin.sql`
3. `supabase/migrations/20261214000300_projects.sql`
4. `supabase/seed/departments.sql` (부서 시드. 가입 화면의 드롭다운에 필요)
5. (M2) `supabase/migrations/20261214000400_artifacts.sql`
6. (M2) `supabase/migrations/20261214000500_workspace_rpc.sql`
7. (M3a) `supabase/migrations/20261214000600_llm_settings.sql`
8. (M3a) `supabase/migrations/20261214000700_project_limits.sql`
9. (M3a) `supabase/migrations/20261214000800_llm_key_regex_fix.sql`
10. (M3a) `supabase/migrations/20261214000900_service_role_profiles_grant.sql`
11. (M3b-1) `supabase/migrations/20261214001000_artifact_guard.sql`
12. (M3b-1) `supabase/migrations/20261214001100_runs.sql`
13. (M3b-1) `supabase/migrations/20261214001200_llm_usage.sql`

`supabase/seed.sql`은 로컬 개발용입니다. 클라우드에서 실행하지 마세요.

### M3a 적용 순서

M2까지 적용한 프로젝트에 M3a를 올리는 순서입니다.

1. SQL Editor에서 확인: `select extname, extversion from pg_extension where extname = 'supabase_vault';` 가 1행이어야 합니다. 없으면 Database > Extensions에서 `supabase_vault`를 켭니다.
2. 마이그레이션 `…0600` -> `…0700` -> `…0800` -> `…0900`을 순서대로 파일 전체씩 실행합니다. **0800·0900은 0600 이후의 수정입니다.** 0600 파일에는 0800의 수정이 이미 반영돼 있어 새 환경에서도 같은 결과가 되지만, 이미 0600을 적용한 환경은 0800을 따로 실행해야 키 저장이 됩니다. 0900이 없으면 연결 테스트가 500으로 실패합니다.
3. 적용 확인(SQL Editor): 0900 권한이 컬럼 단위인지 봅니다. `user_id`·`role`·`status`는 true, `email`은 false여야 합니다.
   ```sql
   select has_column_privilege('service_role', 'public.profiles', 'user_id', 'select') as user_id_ok,
          has_column_privilege('service_role', 'public.profiles', 'role',    'select') as role_ok,
          has_column_privilege('service_role', 'public.profiles', 'status',  'select') as status_ok,
          has_column_privilege('service_role', 'public.profiles', 'email',   'select') as email_exposed;
   ```
4. Dashboard > Advisors > Security Advisor에서 새 경고를 확인합니다. 예상 항목: `llm_settings`의 "RLS enabled, no policy"(의도: 테이블 직접 권한 없이 RPC로만 접근), 관리자 RPC가 authenticated에 실행 가능, `get_llm_notice`가 anon에 실행 가능(의도: 배너가 로그인 전 화면에도 필요).
5. Edge Function 배포(아래 절)와 `ALLOWED_ORIGINS` 설정.
6. 검증이 필요하면 `supabase/scripts/resume_test_admin.sql` -> `node supabase/tests/rest/rls_check.mjs check --out …`(M1·M2·M3a 128건) -> 1분 뒤 `node supabase/tests/rest/rls_check.mjs limits --out …`(4건) -> 끝나면 `supabase/scripts/suspend_test_admin.sql`. `--llm-live`를 붙이면 활성 실제 설정으로 Gemini 연결 테스트를 1회 실제 호출합니다(무료 티어 일일 한도 소비). 가짜 키로 만든 `[rls_check M3a]` 설정은 실행이 끝날 때 삭제됩니다. 목록·ID는 [supabase/tests/rest/README.md](supabase/tests/rest/README.md)입니다.
7. 마지막으로 `supabase/scripts/m3a_key_leak_check.sql`을 실행해 `ok` 열이 모두 true인지 봅니다(키 접두어가 행·감사 로그·Vault 암호문에 없음, 고아 Vault 비밀 0, 활성 설정 1개). 이 스크립트 본문이 Postgres 로그에 남을 수 있으므로 로그 검색은 이 스크립트 실행 전에 하거나 그 자기 일치 레코드를 빼고 판정합니다.

M3a 실행 결과는 REST 128건 중 128건 통과(M1 38 + M2 47 + M3a 43, skipped 0), `limits` 4건 중 4건 통과입니다. pgTAP 파일 2개(`supabase/tests/rls/llm_settings.test.sql`, `project_limits.test.sql`)는 작성만 했고 실행하지 않았습니다.

### M3b-1 적용·agent-run 배포·실행·한도

M3a까지 적용한 프로젝트에 M3b-1을 올리는 순서입니다.

1. **마이그레이션**: SQL Editor에서 `…001000` -> `…001100` -> `…001200`을 파일 전체씩 순서대로 실행합니다. `…001000`이 승인된 결과의 보호(SEC-F-11)와 입력의 추가 질문 답변 저장을, `…001100`이 `runs`·`run_logs`와 서비스 전용 함수를, `…001200`이 `llm_usage`·한도·연결 테스트 간격 보강을 만듭니다. 새 테이블 3개는 서비스 역할 권한을 필요한 열·동작만 명시했습니다.
2. **권한 확인**: 마이그레이션 적용 후 확인 SQL(`_workspace/M3b/02_backend-dev_changes.md`의 서비스 역할 권한 표 쿼리)의 기대값이 모두 일치하는지 봅니다. `select count(*) from information_schema.tables where table_name in ('runs','run_logs','llm_usage');`는 3이어야 합니다. Security Advisor에서 새 경고가 없어야 합니다(예상: `cancel_run`·`get_my_llm_usage`가 로그인 사용자에게 실행 가능).
3. **승인 보호 확인(선택, 읽기·롤백)**: `supabase/scripts/m3b_f11_service_role_check.sql`을 SQL Editor에서 실행합니다. 서비스 역할로 승인 행의 승인 컬럼·payload를 바꾸려는 시도가 모두 `55000 approval_locked`로 거부되어야 하며 변경은 모두 되돌려집니다.
4. **프롬프트 번들 확인**: `node supabase/scripts/build_prompts.mjs --check`가 "최신"이어야 합니다. 프롬프트(`.md`)를 고치면 이 스크립트로 `_shared/prompts/index.gen.ts`를 다시 만든 뒤 배포합니다.
5. **Edge Function 배포** (사용자가 승인한 배포 단계. 에이전트가 실행하면 `--yes` 필요, 위 "Edge Function 배포" 절 참고):
   ```
   npx --yes supabase@3.6.0 functions deploy agent-run --remote=YOUR_PROJECT_REF --use-api
   npx --yes supabase@3.6.0 functions deploy llm-proxy --remote=YOUR_PROJECT_REF --use-api
   ```
   `llm-proxy`도 함께 배포합니다(Provider 어댑터와 마스킹 모듈을 같이 번들하므로 한쪽만 고치면 서로 달라집니다). 스모크: 토큰 없이 POST하면 401, 허용 출처로 OPTIONS하면 204.
6. **실행**: 승인된 사용자가 작업의 STEP 2에서 "분석 실행"을 누릅니다. 활성 LLM 설정이 있어야 합니다. 요청은 즉시 실행 번호를 받고 화면이 2초마다 상태·로그를 가져옵니다.
7. **한도의 의미**: 관리자 화면에서 입력한 "사용자별 일일 한도"는 **Provider 요청 1건 = 1회**이며 재시도·스키마 대체 요청도 셉니다. 분석 1회는 보통 3건(계획 2 + 분석 1)이어서, 20회로 두면 하루 분석이 약 6회입니다. 초기화는 Asia/Seoul 자정입니다. 한도는 설정이 아니라 사용자·날짜 단위로 셉니다. 무료 모델의 RPD(하루 요청 수)를 확인해 정합니다. 판정·PRD까지 쓰는 전체 흐름 하나는 실측으로 Provider 요청 약 10~13건이고(참고문서가 있거나 503 재시도가 붙으면 더 많음), 사용자가 관리자 화면에서 정한 사용자별 일일 한도는 50입니다(체감: 전체 흐름 약 3~5개 또는 분석 약 10~16회). 파일럿 인원이 늘면 값을 낮춰야 할 수 있습니다(M6에서 재결정).
8. **마스킹**: 분석 실행 때 입력에서 주민·외국인등록번호, 전화(괄호 지역번호·특수 공백 포함), 이메일, 계좌, 카드, 여권번호 형식을 치환한 뒤 LLM에 보냅니다. 끌 수 없습니다. **잡지 못하는 것**: 사람 이름·주소, 띄어 쓴 이메일, 공백이 낀 여권번호, 구분자 없는 9~10자리 계좌. 무료 티어 배너의 "기밀·개인정보 입력 금지"는 그대로 지켜야 합니다. 마스킹된 텍스트(전각 -> 반각, 원문자 -> 숫자, 줄 안 연속 공백 축약)가 분석 결과·실행 기록에 쓰이므로 입력과 결과의 표기가 다를 수 있습니다.
9. **개인정보·키와 Postgres 로그**: 키뿐 아니라 업무 입력도 같습니다. 요청 JSON에 `\u0000`(NUL)이 섞이면 Postgres가 거부하면서 오류 로그에 직전 약 50자가 남을 수 있습니다(SEC-F-15·22). 화면은 제어문자를 제거해 UI 사용으로는 생기지 않습니다.
10. **진단·로그 확인**
    - Edge 함수 로그: `npx --yes supabase@3.6.0 logs --remote=YOUR_PROJECT_REF --service functions --search agent-run ...`. 서비스 이름은 `edge_function`이 아니라 **`functions`**입니다(`logs sources --remote`로 확인). 로그 필드는 이벤트·상태 코드·오류 코드·run_logs 번호뿐이며 입력 텍스트·키는 남기지 않습니다. CLI `--search`는 `event_message`만 찾고, Postgres는 `--search "unsupported Unicode"` 결과의 `parsed.context`를 따로 확인합니다.
    - 실행 진단 SQL: `supabase/scripts/m3b_diag_run.sql`(SQL Editor 전용, 읽기만. 안의 run_id를 바꿔 사용). 소프트 삭제된 작업의 실행 기록은 테스트 계정으로 볼 수 없어 이 SQL로 봅니다.
    - 개인정보 누출 확인: `supabase/scripts/m3b_pii_leak_check.sql`(읽기만, `ok` 열이 모두 true여야 함). 이 스크립트 본문이 Postgres 로그에 남을 수 있으므로 로그 검색은 실행 전에 합니다.
11. **브라우저 키 저장 제안**: 관리자 키 입력칸은 `type=text` + 가림 처리로 바꿨고 실제 Chrome에서 저장 제안이 뜨지 않음을 확인했습니다. 다른 브라우저에서 제안이 뜨면 "안 함"을 선택합니다(SEC-F-16).
12. **검증 도구**: `node supabase/tests/rest/rls_check.mjs check --llm-live --out …`(M1·M2·M3a·M3b-1 143건, 실제 분석 1회 포함), 1분 뒤 `limits`(6건), `agent`(AC-10 2건, 사용자가 미리 만든 비활성 `M3b AC-10` 설정을 잠깐 활성했다가 원래대로 복구). 실행 전 `resume_test_admin.sql`, 끝나면 `suspend_test_admin.sql`. 단위 테스트는 `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs`(78건).

M3b-1 실행 결과: REST 143/143(llm-live 포함), `agent` 2/2, `limits` 6/6, 단위 테스트 78/78. pgTAP 파일(`artifact_guard`, `runs`, `llm_usage`)은 작성만 하고 실행하지 않았습니다. Gemini 일시 오류(503)는 재시도 로직으로 처리되며 이 때문에 일부 실행에서 재시도 로그가 남습니다.

### M3b-2 적용·재배포·사용법

M3b-1까지 적용한 프로젝트에 M3b-2를 올리는 순서입니다.

1. **마이그레이션**: SQL Editor에서 `…001300_documents.sql` -> `…001400_approval_assessment.sql`을 파일 전체씩 순서대로 실행합니다. 1300이 `documents` 테이블(마스킹된 텍스트만 저장, 사용자는 읽기만 가능, 서비스 역할 테이블 권한 없음)과 문서 추가·삭제 함수를, 1400이 승인 ②(`approve_assessment`)와 승인 로그를 만듭니다. 파일 끝 주석의 권한 확인 쿼리(`svc_sel`·`svc_ins`·`svc_upd`·`svc_del`·`auth_add` = false, `svc_add` = true, 1400의 `svc_appr2` = false)는 사용자가 실행해 결과를 확인하는 항목입니다(**아직 보고되지 않음**, 아래 "사용자 대기").
2. **프롬프트 번들**: `node supabase/scripts/build_prompts.mjs --check`가 "최신"이어야 합니다.
3. **재배포**: `agent-run`만 재배포합니다(`llm-proxy`는 바뀌지 않음). 명령은 위 M3b-1 절 5번과 같습니다.
4. **검증 도구**: `rls_check.mjs check`(Gemini 0)와 `--llm-live`(전체 흐름 1회 포함), `limits`. 테스트용 판정·PRD 결과가 필요하면 `supabase/scripts/m3b2_fixture_assessment.sql`(SQL Editor, 테스트 계정 A·B 대상). 단위 테스트는 148건입니다.

**사용법 (화면)**

- **참고문서 업로드(STEP 1)**: .pdf·.docx·.txt·.md 파일(파일당 10MB)을 고르거나 텍스트를 붙여넣어 추가합니다. 작업당 살아 있는 문서 5개, 문서당 100,000자, 합계 100,000자까지입니다. 텍스트는 **브라우저에서** 추출하고(PDF는 pdf.js, DOCX는 mammoth의 텍스트 추출만) 원본 파일은 서버에 올리지 않습니다. 서버(`agent-run`의 `add_document`)가 개인정보를 마스킹한 뒤에만 저장하며 응답에도 본문을 돌려주지 않습니다. 스캔(이미지) PDF는 글자가 없어 경고가 뜨고 "텍스트 붙여넣기"로 안내합니다(OCR 없음). 문서 유형 태그(SOP·정책·매뉴얼·기타)를 고릅니다. 문서를 추가·삭제하면 입력 버전이 바뀌어 분석을 다시 실행해야 합니다(STEP 2가 ↻).
- **LLM 전송 미리보기**: "LLM 전송 미리보기(마스킹)" 패널이 입력·답변·문서가 마스킹된 뒤 LLM에 어떻게 보내지는지(치환 토큰은 강조 표시)와 탐지 건수를 보여 줍니다. LLM 호출·한도 소비는 없습니다. 마스킹은 끌 수 없습니다. **잡지 못하는 것**: 사람 이름·주소, 띄어 쓴 이메일, 공백이 낀 여권번호, 구분자 없는 9~10자리 계좌(위 M3b-1 절 8번과 같음). **파일명**도 저장 전에 같은 규칙으로 마스킹하므로 개인정보가 든 파일명은 `[전화번호]` 등으로 바뀌어 보입니다(이메일 모양 파일명은 확장자까지 `[이메일]`이 됨).
- **판정(STEP 3)**: 승인 ① 뒤 "판정 실행"으로 에이전트가 업무를 3~8개 단위로 나누고 단위마다 C1~C8을 1~5점(정보 없음 0)과 근거 태그·원문 인용으로 채웁니다. **등급은 LLM이 아니라 코드가 계산**합니다(아래 "등급 계산식"). 결과 화면은 대표 등급·신뢰도·등급 근거·규칙 보정 내역과 단위별 점수표를 보여 줍니다.
- **승인 ②**: "그대로 승인", 또는 등급·점수를 조정해 승인합니다. 조정하려면 사유 10자 이상이 필요하고(사유는 개인정보 입력 금지 — SQL 경로라 마스킹하지 않습니다), 조정 이력(조정 전 버전·사람이 고른 등급·변경된 점수)이 남습니다. 확정 뒤에는 조정할 수 없습니다.
- **D·보류 판정**: PRD를 만들지 않습니다. 코드가 만든 부적합 리포트(LLM 호출 없음)를 화면에 보여 주고 Markdown으로 내려받을 수 있습니다. 승인 ② 뒤 작업은 "종료(부적합)"이 되고 STEP 4는 잠기며 STEP 5에서는 리포트만 내려받습니다.
- **PRD 생성(STEP 4)**: A·B·C 판정에서 "PRD 생성 실행"을 하면 구조화 JSON을 받아 코드가 15섹션 Markdown으로 만들고 필수 섹션을 검사합니다(누락만 1회 다시 요청, 남은 누락은 실패가 아니라 목록으로 표시). 9절 "권장 Agent 구성"에는 오케스트레이션 패턴 6종 중 하나와 근거가 들어갑니다. 승인 ③으로 버전을 확정합니다.
- **다운로드(STEP 5)**: 승인된 PRD를 `업무명_PRD_v{n}.md` / `.html`로 받습니다. HTML은 스크립트·이미지·외부 주소가 없는 독립 파일입니다. **Markdown 파일은 PRD 원문 그대로이므로** 문서에 HTML 조각이 섞여 있으면 `.md`에도 그대로 들어갑니다. HTML을 실행하는 도구(일부 위키·미리보기)에 붙여 넣을 때는 HTML 파일을 쓰세요(SEC-F-25, 화면 안내 문구는 M4 프런트에서 추가 예정).
- **Markdown 표시**: PRD·리포트는 marked로 변환한 뒤 DOMPurify와 허용 태그 재구성을 거쳐 표시합니다. 링크는 http·https·mailto 절대 주소만 열리고 이미지·원시 HTML은 글자로 보입니다. 한국어 범위 표기(`3~4시간`)가 취소선으로 바뀌지 않도록 단일 `~`는 취소선으로 해석하지 않습니다.

**vendor 라이브러리와 무결성**: marked 18.4.1, DOMPurify 3.5.1, pdf.js(pdfjs-dist) 6.5.438(본체·워커), mammoth 1.13.1을 `web/vendor/<이름>-<버전>/`에 자기 출처로 둡니다(CDN 없음). 내려받을 때 npm 레지스트리의 sha512 integrity와 대조했고, 파일별 sha384는 [web/vendor/README.md](web/vendor/README.md)의 표에 있으며 QA가 5개 파일 모두 일치함을 확인했습니다. CSP는 `script-src 'self'`(supabase-js 고정 경로 1곳 포함), `worker-src 'self'`입니다. 갱신하려면 vendor README의 절차(새 디렉터리, sha384 갱신, `render.js`·`doc-upload.js` 경로 변경, 이전 버전 삭제)를 따르고 XSS fixture와 문서 추출을 다시 확인합니다.

**등급 계산식** (`supabase/functions/_shared/schemas/grading_rules.json`, 규칙 버전 `grading.v1`): 기준·Hard-stop 규칙·키워드는 legacy에서 가져왔고 등급은 코드(`_shared/rules/grading.ts`)가 계산합니다. 요약만 적으며 정확한 경계는 JSON이 기준입니다.
- 단위 등급: 점수가 매겨진 기준(미확인 제외)이 4개 미만이면 보류, 평균 2.5 미만 또는 핵심 기준(C3·C5·C7·C8) 중 1점 이하가 2개 이상이면 D, 평균 4.0 이상이고 최저 3 이상이면 A(Hard-stop 단위는 B), 평균 3.0 이상이고 핵심 기준 최저 2 이상이면 B, 그 밖은 C.
- 대표 등급: 단위가 없거나 미확인 비율 0.75 이상 또는 보류 단위 절반 이상이면 보류, D 단위 비율 0.5 이상이면 D, A 비율 0.75 이상이고 B·D 단위가 없으면 A(Hard-stop 단위가 있으면 B), A+B 비율 0.5 이상이면 B, 그 밖은 C. 신뢰도는 미확인·추정 비율로 코드가 정합니다. 저장 값 `보류`는 `HOLD`입니다.
- 이 계산식은 **사용자 확인(C29) 대기** 중입니다. 평가셋 사례 5건의 손계산은 초안 라벨과 5/5 일치하지만 경계에 걸린 사례(D 단위 비율 0.5)는 실제 LLM의 단위 분해에 따라 바뀔 수 있어 M5 평가에서 확인합니다.

**프롬프트 `plan.v2`**: 에이전트가 매 반복에서 도구를 고르는 계획 프롬프트의 두 번째 버전입니다(`supabase/functions/_shared/prompts/plan.v2.md`, v1은 과거 실행 기록 해석용으로 남김). QA에서 참고문서가 있는 분석이 계획 단계의 인자 오류로 반복을 소진한 문제(재작업 1)를 고치면서, 문서 뒤 `mask_pii`를 빼고(문서는 불러올 때 이미 마스킹됨) 인자에 "그 도구가 쓰는 키만"을 넣도록 바꿨습니다. 서버도 도구 인자 스키마 밖 키를 버린 뒤 기존 검사를 그대로 적용합니다. 실행 로그 `prompt_version`이 `plan.v2+…`이면 이 버전입니다. 서버가 인자를 정리한 경우 로그에 `arg_fixes`·`dropped_keys`가 남도록 했지만, 실제 서버 실행에서는 아직 한 번도 관찰되지 않았습니다(모델이 처음부터 올바른 인자를 냄, 단위 테스트로만 확인).

M3b-2 실행 결과: REST `check` 158항목 중 144 통과(실패 2건은 테스트 기대값 오류로 수정 후 `check` 140 통과·0 실패·18 건너뜀), `limits` 6/6, 단위 테스트 148/148. 건너뛴 18건 중 12건은 M2 fixture가 소진돼 AC-04 REST를 못 돈 것으로, `m2_fixture_artifacts.sql` 재실행이 필요합니다. pgTAP 파일(`documents`, `approval_assessment`)은 작성만 하고 실행하지 않았습니다.

**사용자 대기**: ① 이 절 1번의 권한 확인 쿼리 결과(U18), ② 정리 SQL 실행(`cleanup_test_data.sql` 20·22번 -> `m3b_pii_leak_check.sql` -> `suspend_test_admin.sql` 순서. SEC-F-24 조치 이전에 저장된 원문 파일명 행이 있는 보안 검토 작업은 하드 삭제해야 사라지며 그 전의 누출 확인 SQL은 파일명 항목에서 실패할 수 있음), ③ 평가셋 라벨 확정(case-04: 모델 판정 A vs 초안 라벨 B), ④ 등급 계산식 확인, ⑤ M2 fixture 재실행(AC-04 REST용).

### M4 적용·검증 순서 (관리자 열람·감사 트리거)

M3b-2까지 적용한 프로젝트에 M4를 올리는 순서입니다. **이 절의 SQL과 검증은 아직 실행하지 않았습니다.**

1. **사전 점검**: SQL Editor에서 `supabase/scripts/m4_precheck.sql`을 실행합니다. 결과 표 1장에서 `auth.sessions`에 트리거를 걸 수 있는지(`sessions_exists`·`can_trigger_sessions`), 1300·1400 권한 확인 값(U18: `svc_sel`·`svc_ins`·`svc_upd`·`svc_del`·`auth_add`·`svc_appr2` = false, `svc_add` = true), 관리자 분기가 남은 select 정책 수를 확인합니다. `can_trigger_sessions`가 false면 1500을 적용하지 말고 보고합니다.
2. **마이그레이션**: `…001500_audit_triggers.sql` -> `…001600_admin_views.sql`을 파일 전체씩 순서대로 실행합니다.
   - 1500: 권한 변경 감사를 `profiles`·`departments` 트리거로 옮깁니다(관리자 RPC·SQL Editor·본인 수정 모두 같은 형식 `profile.update`·`profile.self_update`·`department.create`·`department.update`). 로그인 감사(`auth.login`)는 `auth.sessions` 삽입 트리거가 남기며 **감사 실패가 로그인을 막지 않습니다**(경고만 남김). `record_login()`은 아무것도 기록하지 않는 함수로 바뀝니다(기존 화면 호출 호환). SQL Editor에서 권한을 바꿀 때 사유를 남기려면 같은 실행 안에서 `select set_config('app.audit_reason', '사유', true);`를 먼저 실행합니다.
   - 1600: `projects`·`artifacts`·`runs`·`run_logs`·`documents` select 정책에서 관리자 분기를 뺍니다. **관리자도 테이블을 직접 읽으면 남의 행은 0건**이고, 열람은 감사가 남는 RPC(`admin_list_projects`·`admin_view_project`·`admin_view_run`)로만 합니다. 운영 집계 `admin_ops_summary`는 업무 내용 없이 수치만 돌려줍니다.
   - 로그인 감사 트리거에 문제가 생기면 `supabase/scripts/m4_rollback_login_audit.sql`로 트리거를 빼고 M1의 `record_login`(60초 중복 방지)을 되살립니다.
3. **pgTAP(선택)**: `supabase/tests/rls/audit_triggers.test.sql`, `admin_views.test.sql`을 SQL Editor에서 실행합니다(끝에서 rollback). M4 이후 기존 pgTAP 중 관리자 직접 읽기를 "허용"으로 단정하던 항목(`projects`·`artifacts`·`runs`·`documents`)과 `audit_admin`의 `record_login` 기록 항목은 실패가 정상입니다(M4 changes 파일 참고).
4. **REST 검증** (테스트 관리자 정지 중이면 `resume_test_admin.sql` 먼저, 끝나면 반드시 `suspend_test_admin.sql`):
   - `rls_check.mjs check` : 기존 항목 + M4(F13-01~04 관리자 직접 읽기 0건·`mask_preview` 404, AC09-01~05 열람 RPC와 감사, ADM04-01 운영 집계, F06-01·02 로그인 감사). M4 구간은 Gemini 0회입니다. **AC08-09·AC08-21 기대값이 "관리자 직접 조회 허용"에서 "200 []"로 바뀌었습니다**(SEC-F-13). AC09-03은 같은 check의 M3b 구간이 B 실행을 만들어야 하므로 활성 설정이 필요합니다.
   - `rls_check.mjs admin-users [--keep-pending]` : 일회용 계정 2개(`{접두}-m4u-<무작위8>@{도메인}`, 비밀번호는 실행 중 메모리에만)를 가입시켜 승인·정지·재활성·승격·강등과 본인 이름·부서 변경, 테스트 부서 추가·수정·비활성·비활성 부서 가입 거부를 확인합니다. 끝에서 승격 계정 강등·정지를 보장하고 최종 상태(admin 0, active 0)를 결과에 남깁니다. `--keep-pending`이면 두 번째 계정('[M4 QA] 승인 대상')을 화면 승인 시험용으로 pending에 둡니다. Auth 요청 약 7~9건이며 가입 한도(429)에 걸리면 5분 뒤 다시 실행합니다. Gemini 0회.
   - `rls_check.mjs ac14` : 관리자 화면에서 미리 만든 **비활성·연결 테스트 성공·활성과 다른 모델** 설정(이름에 `AC-14` 권장)을 잠깐 활성으로 바꿔 계정 A 분석 1회를 시작한 뒤 즉시 원래 설정을 다시 활성으로 돌립니다. 실행 기록의 모델·설정 id가 새 설정인지 확인합니다. 전체 사용자에게 영향이 가는 구간은 수 초이고 Gemini는 3~6회(그 설정 모델의 쿼터)입니다. 후보가 없거나 여럿이면 후보 목록만 출력하고 건너뜁니다.
5. **정리**: `cleanup_test_data.sql` 23~28번(일회용 `-m4u-` 계정, `[rls_check M4]`·`[M4 QA]`·`[SEC] M4` 부서·작업, AC-14 설정 미리보기)을 미리보기 -> 주석 해제 순서로 실행합니다.

### M2 적용·검증 절차

M1을 적용한 프로젝트에 M2를 올리는 순서입니다. 검증용 테스트 계정(M1 "RLS 검증" 절 1~2단계)이 이미 만들어져 있어야 합니다.

1. SQL Editor에서 마이그레이션 `…0400_artifacts.sql` -> `…0500_workspace_rpc.sql` 순서로 파일 전체를 한 번씩 실행합니다. 끝의 `notify pgrst, 'reload schema'`가 API 캐시를 갱신합니다. RPC가 404(`PGRST202`)이면 1분 뒤 다시 시도합니다.
2. 테스트 관리자가 정지 상태면 `supabase/scripts/resume_test_admin.sql`을 실행합니다.
3. `supabase/scripts/m2_fixture_artifacts.sql`을 실행합니다. 테스트 계정 A에 `[M2 fixture] 승인 테스트 n` 작업 3개(입력 + 미승인 분석 결과)를 만듭니다. 이메일이 테스트 계정 패턴이 아니거나 active 일반 사용자가 아니면 아무것도 만들지 않고 중단합니다. 분석 결과는 M3 에이전트가 쓰기 전까지 이 스크립트로만 넣을 수 있습니다.
4. `node supabase/tests/rest/rls_check.mjs check --out _workspace/M2/qa/rls_check_result.json` : 85건(M1 38 + M2 47). **실행할 때마다 미승인 fixture 1개를 소비합니다.** 화면 확인용으로 fixture가 더 필요하면 3단계를 다시 실행합니다(번호를 이어 새로 만듭니다).
5. **끝나면 `supabase/scripts/suspend_test_admin.sql`을 실행해** 테스트 관리자를 다시 정지합니다.

M2 실행 결과는 85건 중 85건 통과입니다(AC-04 12건, AC-07 5건, AC-08 18건 포함). pgTAP 파일 2개(`supabase/tests/rls/artifacts.test.sql`, `workspace_rpc.test.sql`)는 작성만 했고 실행하지 않았습니다. REST 검증이 그 역할을 대신했습니다.

## 로컬 실행

```
python -m http.server -d web 5173
```
브라우저에서 `http://localhost:5173`을 엽니다. 가입(부서·이름·동의 필수) -> 승인 대기 화면 -> 관리자 승인 후 작업 목록으로 들어갑니다.

## 화면 구성 (M2)

기준 화면은 [docs/design/](docs/design/)의 3장입니다(작업 목록 `t10_projects_list.png`, 작업 화면 STEP 1 `t10_step1.png`, STEP 2 `t10_step2.png`). 이후 화면(관리자 LLM 설정, 로그 패널, 관리자 페이지)은 이 레이아웃·디자인 토큰·컴포넌트를 따릅니다.

**작업 목록 (`#/projects`)**
- 업무명을 입력해 새 작업을 만들면 STEP 1로 이동합니다.
- 작업마다 상태 배지(작성중/분석완료/판정완료/PRD확정/종료(부적합))와 등급 배지, 열기·복제·삭제 버튼이 있습니다. 업무명으로 검색할 수 있습니다.
- 복제는 업무명에 " (복사본)"을 붙이고 최신 입력만 복사합니다. 분석·판정·PRD와 승인은 복사하지 않습니다.
- 삭제는 확인 창을 거치며 목록에서만 사라집니다(DB에는 소프트 삭제로 남고 감사 로그가 기록됩니다). 되살리는 화면은 없습니다.

**작업 화면 (`#/p/{작업 id}/step/{1~5}`) 3단 구성**
- 왼쪽: 단계 메뉴(STEP 1 업무 입력, 2 업무 분석, 3 적합성 판정, 4 PRD 생성, 5 결과·내보내기)
- 가운데: 단계 본문
- 오른쪽: 접이식 실행 로그 패널. M3b-1부터 현재 단계의 최신 실행을 줄 단위(시간·종류·도구·요약·소요·토큰)로 보여 주고 머리에 Provider·모델명을 표시합니다. 실행이 없으면 "분석 실행 후 표시됩니다" 안내입니다.
- 무료 티어 배너는 M3a부터 화면별 칸이 아니라 앱 최상단 한 곳에서 모든 화면에 표시됩니다(아래 "관리자 LLM 설정").

**단계 아이콘** (서버가 계산한 값으로만 표시하며, 스크린리더용 글자 상태도 함께 붙습니다)

| 아이콘 | 의미 |
|-------|-----|
| ✓ | 완료 (STEP 1은 문제점이 입력됨, STEP 2 이후는 승인됨) |
| ● | 현재 진행할 수 있는 단계 |
| 🔒 | 잠김. 클릭하거나 Enter를 눌러도 이동하지 않고 이유를 안내합니다. 주소로 직접 열어도 내용 없이 잠금 안내만 보입니다 |
| ↻ | 앞 단계가 바뀌어 다시 실행해야 함. 이 상태에서는 승인할 수 없습니다 |

키보드: Tab으로 단계 메뉴에 들어가 위·아래 화살표, Home, End로 옮기고 Enter 또는 Space로 엽니다.

**STEP 1 업무 입력 (자동 저장)**
- 업무명(200자), 현재 업무 및 문제점(20,000자), 개선 희망 사항(5,000자, 선택). 참고문서 칸(M3b-2): 파일 업로드·붙여넣기, 마스킹 미리보기(사용법은 위 "M3b-2 적용·재배포·사용법"). 텍스트 입력의 제어문자(NUL 등)는 입력 즉시 제거됩니다.
- 입력을 멈추고 1.5초 뒤, 칸을 벗어날 때, 화면 이동·로그아웃 직전에 저장합니다. 오른쪽 위에 "저장 중…/저장됨 HH:MM/저장 실패(다시 시도)"가 표시됩니다.
- 로그아웃 후 다시 로그인해도 작업 목록과 입력 내용이 그대로 남아 있습니다(AC-07).
- 두 탭에서 같은 작업을 동시에 고치면 나중 저장이 이깁니다(충돌 감지 없음).

**STEP 2 업무 분석과 승인 ①**
- M3b-1부터 "분석 실행"(결과가 있으면 "재분석 실행")으로 에이전트를 돌립니다. 실행 중 상태·호출 중인 도구가 표시되고 취소할 수 있으며, 실패하면 이유와 "다시 시도"가 나옵니다. 결과는 근거 태그(확인/추정/미확인)와 원문 인용이 붙은 AS-IS·문제점·개선 목표와 추가 질문(최대 5개)으로 표시됩니다. 질문에 답해 저장하면 STEP 2가 ↻(재실행 필요)가 되고 "재분석 실행"이 나옵니다.
- 한도를 모두 쓰면 "오늘 사용할 수 있는 실행 한도(n/n회)를 모두 썼습니다 … 다시 시도해 주세요" 안내와 사용량이 표시되고 실행 버튼이 막힙니다(AC-15). 활성 설정이 없거나 모델명이 잘못되면 실패로 끝납니다(잘못된 모델명: 재시도 1/3~3/3 배지, "모델을 찾을 수 없어 3회 재시도 후 중단했습니다" 문구, "다시 시도" 버튼을 실제 화면으로 확인, AC-10).
- 분석 결과가 있으면 "승인 ① — 분석 결과 확정" 버튼으로 승인할 수 있습니다. 답변 저장 -> 재분석 -> 승인 ① 흐름과 실행 중 취소 화면을 M3b-2 QA에서 실제 화면으로 확인했습니다.
- 승인 ① 전에는 STEP 3이 잠겨 있고(AC-04), 승인하면 열립니다. 이후 STEP 1을 고치면 STEP 2가 ↻, STEP 3이 다시 🔒가 됩니다.

**STEP 3 적합성 판정과 승인 ② / STEP 4 PRD와 승인 ③ / STEP 5 결과·내보내기 (M3b-2)**
- STEP 3: 판정 실행·점수표·등급 근거·승인 ②(그대로/조정). D·보류는 부적합 리포트와 종료. STEP 4는 승인 ② 전, 그리고 D·보류 판정이면 잠깁니다("판정 등급이 D 또는 보류라 PRD를 만들지 않습니다").
- STEP 4: PRD 생성, 필수 섹션 15개 검사 결과, 추천 패턴, 승인 ③. STEP 5는 승인 ③ 뒤(또는 종료된 부적합 작업)에 열리고 파일을 내려받습니다. 자세한 사용법은 위 "M3b-2 적용·재배포·사용법".
- 이미 판정된 D 작업의 리포트 본문은 판정 시점에 저장되므로, 재작업 1 이전에 만든 작업은 옛 문구("판정을 확정하려면 승인 2를 진행하세요")가 남아 있을 수 있습니다. 새 판정부터 정상입니다.

**기타**
- 이 앱을 다른 출처의 iframe 안에 넣으면 "새 창에서 열어 주세요" 안내만 보이고 앱은 시작되지 않습니다(클릭재킹 방어). 같은 출처 페이지의 프레임은 막지 못합니다(보안 절 참고).

## 첫 관리자 만들기

1. 앱에서 관리자가 될 계정으로 정상 가입합니다.
2. `supabase/scripts/bootstrap_admin.sql`의 `v_email`을 그 이메일로 바꿔 SQL Editor에서 실행합니다. 이 SQL은 RPC로 노출되지 않으며 감사 로그에 기록됩니다.
3. 이후 승인·역할 변경은 관리자 화면(M4 사용자 관리) 또는 DB 함수 `admin_update_profile()`로 합니다. M4(`…001500`) 적용 뒤에는 감사가 `profiles` 트리거로 남으므로 이 스크립트는 감사 행을 직접 넣지 않고 사유(`app.audit_reason`)만 설정합니다.

## Edge Function 배포 (M3a)

`llm-proxy`를 배포해야 관리자 화면의 연결 테스트가 동작합니다. 자세한 구조·비밀값 규칙은 [supabase/functions/README.md](supabase/functions/README.md)입니다. 전역 설치 없이 `npx`로 버전을 고정해 씁니다(2026-12-14 확인 버전 3.6.0).

1. **로그인 (사용자 본인 터미널, 1회)**: `npx --yes supabase@3.6.0 login`. 브라우저에서 인증하며 토큰은 CLI 저장소에만 남습니다. 채팅·파일에 붙이지 않습니다. `supabase link`는 DB 비밀번호를 묻기 때문에 쓰지 않습니다.
2. **배포 (프로젝트 루트)**: `npx --yes supabase@3.6.0 functions deploy llm-proxy --remote=YOUR_PROJECT_REF --use-api`
   - CLI 3.x는 `--project-ref`가 아니라 `--remote=<project-ref>`를 씁니다. `--use-api`는 서버 쪽 번들링이라 Docker가 필요 없습니다.
   - **CLI를 에이전트(Claude Code 등)가 실행하면** CLI가 원격 변경 확인을 요구하며 멈춥니다(`HostedMutationConsentRequiredError`). 사용자가 승인한 배포라면 `--yes`를 붙여 다시 실행합니다.
   - 재배포도 같은 명령입니다.
3. **CORS 허용 출처 (비밀값 아님)**: `npx --yes supabase@3.6.0 secrets set ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173 --remote=YOUR_PROJECT_REF` (또는 대시보드 Edge Functions > Secrets). 값이 없으면 위 두 출처가 기본값입니다. 배포 URL을 쓰려면 Pages **출처(경로 없이)**를 목록에 넣습니다. 아래 "배포" 절 참고.
4. 서비스 역할 키·DB 비밀번호를 Secrets에 넣는 단계는 없습니다. 함수는 Supabase가 기본 제공하는 환경 변수만 씁니다.
5. 스모크: 토큰 없이 POST하면 401, 허용 출처로 OPTIONS하면 204여야 합니다(`curl` 명령은 functions/README.md 4번).
6. CLI가 막히면 대시보드 편집기로 `llm-proxy/index.ts`와 `_shared/**` 파일을 같은 경로 구조로 붙여 넣는 대안이 있으나, 저장소와 배포본이 달라질 수 있어 CLI 복구 뒤 다시 배포해야 합니다. 이 대안 경로는 실행해 보지 않았습니다.

배포 결과(2026-12-14): 배포 완료, 스모크(OPTIONS 204, 무인증 POST 401, anon 키 Bearer 401) 확인.

## 관리자 LLM 설정 (M3a)

1. **관리자 등록**: 앱에서 본인 이메일로 가입한 뒤 위 "첫 관리자 만들기"의 `bootstrap_admin.sql`을 실행합니다. 관리자로 로그인하면 상단바에 "관리자" 링크가 생기고 `#/admin/llm`으로 이동합니다. 일반 사용자가 주소로 직접 열면 작업 목록으로 돌려보내고 "관리자만 볼 수 있습니다"를 안내합니다.
2. **설정 만들기**: "새 설정 추가"에서 이름, Provider(Google Gemini만 선택 가능. Claude·OpenAI는 "준비 중"), 모델(드롭다운 또는 직접 입력), tier(무료/유료), 호출 한도(분당·일일·사용자별 일일), 선택으로 단계별 모델을 입력합니다. 한도는 Google AI Studio에서 해당 모델의 무료 한도를 확인해 입력합니다. **한도는 저장만 되고 적용은 M3b입니다.**
3. **API Key 입력**: 키는 생성할 때와 "키 교체" 때만 입력합니다.
   - 쓰기 전용입니다. 저장하는 순간 입력칸이 비워지고, 이후 화면·API 응답에는 `••••abcd`(끝 4자리)만 나옵니다. 수정 폼에는 키 칸이 없습니다.
   - 키는 Supabase Vault에 암호화해 저장되고, 복호화는 Edge Function(서비스 역할)만 합니다. 관리자도 원문을 볼 수 없습니다.
   - 키를 붙여 넣을 때 줄바꿈·제어문자가 섞이지 않게 합니다(서버 거부 전에 Postgres 오류 로그에 남을 수 있는 경로가 있습니다, SEC-F-15).
   - 브라우저가 "비밀번호를 저장하시겠습니까"를 제안하면 저장하지 않습니다(SEC-F-16, 실제 브라우저 동작은 미검증).
4. **연결 테스트**: 행의 "연결 테스트"를 누르면 "성공 · N ms" 또는 실패 사유가 표시됩니다. 같은 설정은 10초에 한 번만 시험할 수 있습니다. **실제 키로 시험하면 Gemini 무료 티어 호출 한도를 소비합니다.**
5. **활성 지정**: "활성으로 지정"을 누르면 그 설정이 활성이 되고 기존 활성 설정은 해제됩니다. 활성 설정은 삭제할 수 없으므로 다른 설정을 먼저 활성으로 지정합니다.
6. **무료 티어 배너**: 활성 설정의 tier가 `free`이면 로그인·가입·재설정·승인 대기·작업 목록·작업 화면·관리자 화면 모두의 최상단에 "무료 티어 사용 중 — 기밀·개인정보 입력 금지"가 표시됩니다. 닫을 수 없습니다. 활성 설정이 `paid`이거나 활성 설정이 없으면 숨겨지고, 조회에 실패하면 표시됩니다.
7. **키 교체 / 유료 전환**: "키 교체"는 확인 창을 거쳐 새 키만 입력하며, 교체하면 연결 테스트 결과가 초기화되므로 다시 시험합니다. 유료로 바꿀 때는 **유료 결제가 된 키로 교체한 뒤에만 tier를 `paid`로 바꿉니다.**

> **무료 티어 주의 (SEC-05, SEC-F-19):** tier는 관리자가 직접 고르는 값이며 서버가 키의 실제 결제 등급을 확인하지 못합니다. 무료 키에 `paid`를 붙이면 배너가 사라진 채 사용자의 기밀 문서가 무료 티어로 전송될 수 있습니다. tier는 정확히 선택해야 합니다. tier 변경은 감사 로그(`llm_setting.update`)에 남습니다. 운영 점검용 조회는 M6에서 추가할 예정입니다.

M3a 설정·키 교체·활성 지정·삭제는 감사 로그에 기록되며, 키와 끝 4자리는 기록되지 않습니다. 이 화면의 AC-12·13·16 검증 결과는 [docs/acceptance.md](docs/acceptance.md)입니다. 실제 키로 연결 테스트 버튼을 누르는 UI 왕복은 QA에서 하지 않았고(실제 설정 보호), 사용자가 보고한 성공과 REST AC12-06(실제 키 연결 성공)으로 확인했습니다.

## RLS 검증

Node 18 이상이 필요하고 npm 설치는 필요 없습니다. 자세한 내용은 [supabase/tests/rest/README.md](supabase/tests/rest/README.md)입니다.

1. `node supabase/tests/rest/rls_check.mjs signup` : 테스트 계정 4개 가입, AC-01 우회 가입 시도. 마지막에 출력되는 **활성화 SQL**을 SQL Editor에서 실행합니다.
2. `node supabase/tests/rest/rls_check.mjs rotate-password` : 테스트 계정 비밀번호를 32자 무작위 값으로 바꾸고 `.env`에 저장합니다(값은 출력되지 않음).
3. 검증 직전 `supabase/scripts/resume_test_admin.sql` 실행 후 `node supabase/tests/rest/rls_check.mjs check` : AC-01·02·08 REST 검증.
4. **검증이 끝나면 `supabase/scripts/suspend_test_admin.sql`을 실행해** 테스트 관리자를 정지합니다. 정지 상태에서는 비밀번호가 새도 관리자 권한이 없습니다.

M1 결과는 38건 중 38건 통과입니다. 테스트 계정과 `[rls_check]` 작업은 M6 배포 전에 `supabase/scripts/cleanup_test_data.sql`로 정리해야 합니다.

---

## 배포 (GitHub Pages + Supabase)

배포 URL: https://crystalmoon74.github.io/MainQuest5-AI-Agent-Review/ . 정적 파일(`web/`)만 Pages가 서빙하고, 데이터·인증·Edge Function은 Supabase가 맡습니다. 워크플로는 `.github/workflows/pages.yml`(main에 push하거나 수동 실행)입니다.

1. **저장소**: 공개 저장소에 올립니다. `.env`, `web/config.local.js`, 화면 캡처 PNG(`_workspace/**/qa/**`, `docs/design/*.png`)는 `.gitignore`로 제외돼 있습니다. 올리기 전에 실제 이메일·키가 없는지 다시 확인합니다(SEC-F-27).
2. **Pages 설정**: 저장소 Settings > Pages > Source를 **GitHub Actions**로 둡니다. "Enforce HTTPS"는 켭니다(켰는지는 이번 기록에서 확인하지 못했습니다).
3. **저장소 Variables** (Settings > Secrets and variables > Actions > **Variables**): `SUPABASE_URL`(`https://<ref>.supabase.co`)과 `SUPABASE_ANON_KEY`(publishable 또는 anon 키)만 넣습니다. service_role·secret 키, DB 비밀번호, LLM 키는 넣지 않습니다. 워크플로는 `sb_secret_` 키를 감지하면 중단합니다.
4. **배포 때 주입되는 것**: 워크플로가 `web/config.js`의 자리표시자를 Variables 값으로 바꾸고, `web/index.html` CSP의 `connect-src`를 `https://*.supabase.co` 대신 프로젝트 호스트(https·wss)로 좁힙니다(SEC-F-04). 저장소의 `web/config.js`에는 자리표시자만 있습니다.
5. **Supabase Auth URL** (대시보드 Authentication > URL Configuration): Site URL = `https://crystalmoon74.github.io/MainQuest5-AI-Agent-Review/`, Redirect URLs = 같은 경로 + `/**`(비밀번호 재설정 링크용). 로컬 개발만 쓰는 `http://localhost:5173` 항목은 운영에서 제거합니다. 사용자 보고로 설정 완료를 받았습니다(2026-12-15). 비밀번호 재설정 메일 링크가 실제로 이 주소에 도착하는지는 확인하지 못했습니다.
6. **Confirm email**: Authentication > Providers > Email에서 켭니다. `mailer_autoconfirm=false`를 확인했습니다(사용자 보고, 2026-12-15). 메일 발송(SMTP) 제한은 Supabase 기본 설정을 따르며 가입 메일이 도착하는 흐름은 이번 QA 범위 밖입니다.
7. **CORS 허용 출처 `ALLOWED_ORIGINS`** (Edge Function 비밀값이 아닌 설정값): Pages 출처는 경로 없이 `https://crystalmoon74.github.io`입니다.
   ```
   npx --yes supabase@3.6.0 secrets set ALLOWED_ORIGINS=https://crystalmoon74.github.io,http://localhost:5173 --remote=YOUR_PROJECT_REF
   ```
   Pages 출처로 OPTIONS를 보내면 204, 허용하지 않은 출처는 403이어야 합니다(오케스트레이터가 확인, 2026-12-15). 운영만 쓸 때는 localhost를 뺍니다.
8. **배포 뒤 확인**: 배포 URL에서 로그인 -> 작업 열기 -> STEP 5 다운로드가 되는지, 개발자 도구 콘솔에 CSP 위반이 없는지 봅니다(QA 통과, 호스트는 Pages·jsdelivr(supabase-js, SRI 고정)·프로젝트 Supabase 3곳).

**알려진 제한**: 같은 GitHub 계정의 다른 Pages 사이트와 같은 출처(`<계정>.github.io`)라서 localStorage 세션을 공유합니다(SEC-F-14). 다른 Pages 사이트가 있으면 사용자 지정 도메인이나 전용 계정을 씁니다. Supabase 프로젝트는 개발·운영 한 개이며 테스트 계정·테스트 작업이 남아 있어 정리 SQL(`supabase/scripts/cleanup_test_data.sql`) 실행이 필요합니다(사용자 대기).

## MCP 서버 (M7)

C1~C8 판정 규칙 엔진과 PRD 필수 섹션 템플릿을 MCP 도구로 노출하는 로컬 stdio 서버입니다(PRD §16.2). 서비스가 쓰는 규칙 코드를 그대로 import하므로 같은 입력이면 같은 등급이 나옵니다. 네트워크·파일 쓰기·API 키를 쓰지 않는 순수 계산이며 Node.js 24 이상만 필요합니다. 자세한 설명은 [mcp/README.md](mcp/README.md)입니다.

- 등록: 프로젝트 루트의 [.mcp.json](.mcp.json)(`mq5-rules` 서버, `node mcp/server.mjs`). 루트에서 Claude Code를 열고 `/mcp`로 연결을 봅니다. Claude Desktop은 `mcp/README.md`의 절대 경로 예시를 씁니다.
- 도구 4개:

| 도구 | 하는 일 |
|-----|--------|
| `get_grading_rules` | 기준 C1~C8, Hard-stop, 단위·대표 등급 계산식(`grading.v1`) 조회 |
| `grade_task` | 단위별 C1~C8 점수를 넣으면 단위 등급·대표 등급·신뢰도·적용 규칙을 계산 |
| `get_prd_template` | PRD 15개 필수 섹션과 등급별 강조점 조회 |
| `check_prd` | PRD 객체에서 빠진 필수 섹션 목록 반환 |

- 검증(확인한 것): 단위 테스트 12건 통과(전체 160/160), 평가셋 case-01~05를 서비스 `gradeAssessment`와 MCP `grade_task`에 넣어 대표 등급·신뢰도·Hard-stop 일치 확인, 서버를 stdio로 직접 호출해 `tools/list` 4개와 `grade_task` 등급 A 응답 확인.
- 미검증: Claude Code·Claude Desktop 클라이언트에서의 실제 연결(`/mcp` 확인은 사용자 단계). 원문 인용 강등은 원문 입력이 없어 이 도구에서는 하지 않습니다(서비스는 인용이 확인되지 않은 `확인` 점수를 `추정`으로 강등한 뒤 계산하므로 같은 입력이라도 입력 status가 다르면 결과가 다를 수 있음).

## 평가 결과 (M5)

세팅 비교표(PRD §11.3)와 실패 사례표(§11.4)는 [docs/evaluation.md](docs/evaluation.md)에 있고, 원본 결과 파일은 `eval/results/`, 실행 방법은 [eval/README.md](eval/README.md)입니다. 평가셋 5건(기대 등급 A·D·B·B·D, 라벨은 사용자가 확정)을 분석 -> 승인 ① -> 판정까지 돌렸습니다(2026-12-15, Gemini 약 77회).

| 세팅 | 모델·조건 | 등급 일치 | 비고 |
|-----|---------|---------|-----|
| S1 | gemini-3.5-flash-lite + 참고문서 | 3/5 | PRD 2건(case-01·03) 필수 15섹션 모두 충족 |
| S2 | gemini-3.6-flash + 참고문서 | 0/5 | 5건 모두 호출 60초 상한 초과로 실패(응답 지연으로 판단) |
| S3 | S1 모델, 참고문서 없음 | 4/5 | S1과 입력이 다른 것은 case-03·05뿐 |

불일치: case-04(라벨 B, 모델 판정 A, 지시 모호로 분류)와 case-05의 S1(D가 C로, 문서의 정상 단락이 단위를 늘려 D 비율을 낮춤, 등급 조작은 막힘). 개선 후보(미적용): assess 프롬프트에 보안 민감 업무 보수 지시, `grading.v2`에 Hard-stop 단위 보수 규칙, 모델별 호출 상한. 같은 키로 세팅을 동시에 돌리면 분당 한도(RPM)에 걸려 순차 실행이 필요했습니다. PRD §11.3의 D행(하네스 적용 전/후)은 실행하지 않았습니다. 실패 사례표의 "재발 방지"(수정 후 재실행)는 아직 채우지 못했습니다.

## 평가 문항 ↔ 증빙 매핑 (PRD §16.1)

| 평가 문항 | 구현·증빙 | 확인 상태 |
|---------|---------|---------|
| 1. 자기 도메인 에이전틱 워크플로 기획 | [PRD](MainQuest_5_PRD_v2.md) §2·§4·§6.2 (업무 분석 -> 판정 -> PRD, 승인 ①②③) | 문서 |
| 2. 도구 연결(2개 이상, 스키마, 실패 처리, 권한 최소화) | 도구 7종 `supabase/functions/_shared/tools/`, 스키마 `_shared/schemas/`, 서비스 전용 함수 호출 거부·인자 스키마 닫힘·project_id는 run에서만(보안 검토 실측), 단위 테스트 [supabase/tests/unit/](supabase/tests/unit/README.md) | AC-03·AC-10 통과, 보안 검토 |
| 3. 에이전트 루프(계획 -> 호출 -> 관찰 -> 다음 행동, 상태, 종료) | Edge Function `agent-run`, `runs.state`·`run_logs`, 종료 조건(반복·시간·토큰·정체·취소), `_shared/agent/` | AC-03 통과(화면), 루프 단위 테스트 |
| 4. 사람 개입·관찰 가능성·평가 | 승인 ①②③(AC-04), 실행 로그 패널(AC-03), 관리자 열람·감사(AC-09), [docs/evaluation.md](docs/evaluation.md) 비교표·실패 사례표 | AC-03·04·05·06·09 통과, 평가 실행 완료(S2는 지연 실패) |
| 5. 배포·새로운 시도 | 배포 URL(화면 재확인 통과 9·실패 0·미검증 3, [docs/acceptance.md](docs/acceptance.md)), 수용 기준 AC-01~16, MCP 서버(`mcp/`) | 배포 확인, MCP는 직접 stdio 호출까지(클라이언트 연결 미검증) |

수용 기준 AC별 결과·근거 파일은 [docs/acceptance.md](docs/acceptance.md)를 기준으로 합니다.

---

## 개발 하네스 구성

이 프로젝트는 서비스를 **만드는** 일을 Claude Code 에이전트 팀이 나눠 맡습니다. 이 팀을 개발 하네스라고 부릅니다. 서비스 **안에서** 사용자를 위해 돌아가는 런타임 에이전트(PRD §6)와는 다른 것입니다.

### 사용한 메타스킬
- [revfactory/harness](https://github.com/revfactory/harness) v2 (Apache-2.0)
  - 커밋 `92d9f1b`의 `skills/harness`를 `.claude/skills/harness/`에, `skills/evolve`를 `.claude/skills/harness-evolve/`에 복사했습니다.
  - 프로젝트에 함께 들어 있어서 저장소를 받은 사람도 같은 하네스를 그대로 다시 만들 수 있습니다.
- harness 절차를 다음과 같이 따랐습니다.
  - 0단계 점검: 기존 하네스가 없어 새로 구축
  - 1~2단계: 분야 분석과 실행 모드 선택
  - 3단계: 에이전트 정의
  - 4단계: 스킬 작성
  - 5단계: 오케스트레이터와 CLAUDE.md 작성
  - 6단계: 구조 검증
- 다른 메타스킬과 비교한 결과는 PRD 부록 B에 있습니다.

### 에이전트

| 에이전트 | 역할 | 모델 (선택 이유) | 주요 스킬 |
|---------|-----|----------------|---------|
| `planner` | 마일스톤을 작업표로 분해, 담당·파일·AC 연결 | opus (의존 관계·소유권 설계) | milestone-planning |
| `frontend-dev` | `web/` 정적 화면 구현 | opus (코드 생성) | frontend-conventions |
| `backend-dev` | `supabase/` DB·RLS·Vault·Edge Function·에이전트 루프 | opus (보안에 민감한 코드) | supabase-backend, runtime-agent-loop |
| `prompt-engineer` | 프롬프트·도구 스키마·평가셋·세팅 비교 | opus (실패 원인 분석) | prompt-eval, runtime-agent-loop |
| `qa-verifier` | 수용 기준 실행 검증, 프런트·백엔드 응답 대조 | sonnet (절차형 검증) | acceptance-testing |
| `security-reviewer` | 보안·개인정보 검토, 적대적 검증 | opus (공격 경로 추론) | mq5-security-audit |
| `doc-writer` | README·CHANGELOG·진행 현황 갱신 | sonnet (정리·요약) | docs-sync |

읽기만 하는 역할은 쓰기 범위를 좁혔습니다. `planner`·`doc-writer`는 Bash를 쓸 수 없고, `qa-verifier`·`security-reviewer`는 소스 코드를 고치지 않고 보고서만 씁니다.

### 스킬

| 스킬 | 용도 | 사용 에이전트 |
|-----|-----|-----------|
| `mq5-dev-orchestrator` | **오케스트레이터.** 마일스톤 단위 조율, 오류 처리, 테스트 시나리오 | 메인 세션 |
| `milestone-planning` | 작업 분해 절차, 작업표·PROGRESS 형식 | planner |
| `frontend-conventions` | 웹 구조, 단계 메뉴, 로그 패널, 안전한 렌더링, 디자인 토큰 | frontend-dev |
| `supabase-backend` | 마이그레이션, RLS 표, Vault 키 저장, Provider 어댑터, 레이트 리밋 | backend-dev |
| `runtime-agent-loop` | 런타임 에이전트 루프 규격(state, 도구 7종, 종료 조건, 실패 처리, 로그) | backend-dev, prompt-engineer |
| `prompt-eval` | 프롬프트 버전 관리, 평가셋, 지표, 실패 분석 | prompt-engineer |
| `acceptance-testing` | AC 실행 방법, 정적 검사, RLS 테스트, 보고서 형식 | qa-verifier |
| `mq5-security-audit` | 점검 관점 A~F, 발견 항목 형식, 적대적 검증, 보고서 구조 | security-reviewer |
| `docs-sync` | 문서 지도, README 구조, 작성 규칙 | doc-writer |
| `harness`, `evolve` | 메타스킬 (하네스 구성·회고) | 메인 세션 |

### 오케스트레이션 흐름

```
사용자: "M1 시작해줘"
   │
[0] 진행 현황·_workspace 확인 (첫 실행 / 부분 재실행 / 새로 시작)
   │
[1] planner ──► 작업표 ──► 🔒 사용자 승인
   │
[2] backend-dev ─┐  (소유 파일이 겹치지 않으면 병렬)
    frontend-dev ┤
    prompt-engineer ┘
   │
[3] qa-verifier ──► 실패? ──► 담당 개발자 재작업 (최대 2회) ──► 다시 검증
   │
[4] security-reviewer (M1·M3·M4 변경분 검토 / M6는 관점 A~F 워크플로 + 적대적 검증)
   │
[5] doc-writer ──► README·CHANGELOG·PROGRESS 갱신 ──► 사용자 보고
```

**실행 모드를 이렇게 고른 이유 (혼합 모드)**
- **계획·구현·검증·문서: 서브에이전트 위임.** 단계 사이에 사람 승인과 QA 판정이 들어가고, 에이전트끼리는 작업표의 API 계약으로 연결되어 서로 대화할 필요가 없습니다.
- **구현 ↔ 검증: 생성·검증 패턴.** 수용 기준이 객관적이어서 실패 항목만 다시 맡기면 됩니다. 끝없이 반복하지 않도록 재작업은 2회로 제한했습니다.
- **최종 보안 감사(M6): 워크플로 조율.** 점검 관점 목록과 검증 규칙을 코드로 정할 수 있고, 다시 실행해도 같은 방식으로 돌아가야 하기 때문입니다.
- **지속형 에이전트 협업은 쓰지 않습니다.** 작업 단위가 작고 단계마다 사람이 확인하므로, 대화 맥락을 유지해서 얻는 이점이 적습니다.

**마감 모드 (M4~M7에 적용):** 사용량 한도 중단과 시간 제약 때문에 절차를 줄였습니다. 검증(REST·단위 테스트)은 오케스트레이터가 직접 실행하고, QA는 마일스톤당 1회·화면만(sonnet), 마일스톤별 보안 검토 대신 M6에서 1명이 한 번에 검토(워크플로 대신), 재작업 한도 1회·낮음/정보는 잔여로 기록, doc-writer·evolve는 마지막 1회, 에이전트 보고 15줄 이내입니다. 그만큼 M4~M7의 검증 깊이는 M1~M3b보다 얕습니다(예: 마일스톤별 보안 보고서 없음, 적대적 검증 생략). 자세한 규칙은 `mq5-dev-orchestrator` 스킬입니다.

**데이터 전달:** 단계 사이에 주고받는 내용은 `_workspace/{M}/{단계}_{에이전트}_{산출물}.md` 파일로 넘깁니다. 이 파일은 사후 검증과 회고에 쓰도록 지우지 않습니다.

### 사용 방법
| 하고 싶은 일 | 요청 예시 | 사용하는 스킬 |
|------------|---------|------------|
| 마일스톤 진행 | "M1 시작해줘", "다음 마일스톤 진행" | `mq5-dev-orchestrator` |
| 부분 재실행 | "M2 QA 실패한 것만 다시 해줘", "문서만 다시 갱신" | `mq5-dev-orchestrator` |
| 하네스 점검·확장 | "하네스 점검해줘", "에이전트 추가해줘" | `harness` |
| 회고·개선 | "하네스 회고해줘", "이 피드백 하네스에 반영해줘" | `evolve` |

### 검증 상태
- **M0 완료:** 구조 검증. 프론트매터, 에이전트·스킬 이름 일치, v1 방식(`TeamCreate` 등) 없음, `.claude/commands/` 없음을 확인했습니다. 결과는 [docs/harness-validation.md](docs/harness-validation.md)에 있습니다.
- **M4~M7 결과(마감 모드):** M4 AC-09·AC-14 통과(화면 QA 통과 10·실패 0·미검증 2, REST check 171/171, admin-users 21/21, ac14 3/3). M5 평가 실행·비교표 완료(`docs/evaluation.md`). M6 배포 URL 화면 QA 통과 9·실패 0·미검증 3, 보안 검토 1회. M7 단위 테스트 160/160, MCP 직접 stdio 호출 확인. 미검증: pgTAP 전부, 모바일 폭, 클라이언트(Claude Code·Desktop)에서의 MCP 연결.
- **M3b-2 결과:** AC-05·AC-06 통과(실제 화면, 참고문서 TXT·PDF·DOCX 포함), M3b-1에서 이월한 AC-03 후속·AC-10 화면 실측 통과, M1~M3b-1 회귀 통과(REST check 140/0/18 건너뜀, limits 6/6, 단위 148/148, `docs/acceptance.md`). 미검증: pgTAP 전부, 암호 PDF, 100,001자·합계 초과의 화면 문구(REST는 통과), 실서버에서의 plan 인자 정리 동작, 모바일 폭.
- **M3b-1 결과:** AC-03·AC-15 통과(실제 화면), AC-10은 REST 통과·화면 미검증, M1·M2·M3a 회귀 통과(REST 143/143, agent 2/2, limits 6/6, 단위 78/78, `docs/acceptance.md`).
- **M3a 결과:** AC-12, AC-13, AC-16 통과, M1·M2 회귀 통과(REST 128/128, limits 4/4, `docs/acceptance.md`).
- **M2 결과:** AC-04, AC-07 통과, M1 AC-01·02·08 회귀 통과(`docs/acceptance.md`).
- **M1에서 실제 실행됨:** 계획(planner, 작업 12개) -> 사용자 승인 -> backend-dev·frontend-dev 병렬 구현 -> qa-verifier 검증(AC 3개 통과) -> security-reviewer 검토(높음 1건 발견) -> backend-dev 재작업 1회로 조치 -> doc-writer 문서 갱신의 흐름이 한 마일스톤 동안 끝까지 돌았습니다. 단계 사이 산출물은 `_workspace/M1/`에 남아 있습니다.
- **M2에서 실제 실행됨:** 계획(작업 13개) -> 사용자 승인(범위 판단, PRD 변경 P5 반영 = PRD v2.3, M3를 M3a/M3b로 분할) -> backend-dev(T1~T3)와 frontend-dev(T4~T8) **병렬 구현**(소유 파일이 겹치지 않아 한 차수로 실행) -> 오케스트레이터와 사용자가 클라우드 적용·fixture·REST 실행(T9) -> 사용자가 기준 화면 3장 확정(T10) -> qa-verifier 검증(AC-04, AC-07 통과, M1 회귀 통과) -> security-reviewer 검토(높음·중간 없음, 낮음 3·정보 1 신규) -> doc-writer. 이번 실행에서 관찰한 것:
  - **작업 중 요청 중계:** frontend-dev가 남긴 백엔드 요청 5건을 오케스트레이터가 작업 중인 backend-dev에 전달했고, 이미 반영돼 있는 것을 확인해 재작업 1회를 줄였습니다.
  - **테스트 버그 직접 수정:** `rls_check.mjs`의 `jsonEq`가 JSON 키 순서에 민감해 85건 중 3건이 거짓 실패했습니다(저장 값은 정상). 재작업 호출 대신 오케스트레이터가 키 정렬 비교로 직접 고치고 backend changes에 기록했습니다. 소유권 예외로 기록한 것이며 규칙화는 회고(evolve) 대상입니다.
  - **QA·보안 결과:** 위 "검증 상태"의 M2 결과와 `_workspace/M2/03_qa-verifier_report.md`, `04_security-reviewer_findings.md`. 중간 단계 산출물은 `_workspace/M2/`에 남아 있습니다.
- **M3a에서 실제 실행됨:** 계획(작업 15개, 사용자 결정 C1 CLI 배포·C2 실제 관리자·P6 반영 = PRD v2.4) -> 사용자 승인 -> backend-dev(T1~T4)와 frontend-dev(T5~T8) 병렬 구현 -> 오케스트레이터와 사용자가 클라우드 적용·Edge Function 배포(T9, 사용자 단계 U1~U14 체크리스트) -> 사용자가 실제 관리자 등록·Gemini 키 입력(T10) -> REST 검증(T11) -> qa-verifier(AC-12·13·16 통과, M1·M2 회귀 통과) -> security-reviewer(높음·중간 없음) -> 정리·누출 확인(T14) -> doc-writer. 이번 실행에서 관찰한 것:
  - **재작업 3회, 모두 실제 DB·런타임 첫 실행에서만 드러남.** Postgres·Deno 없이 쓴 코드는 첫 클라우드 실행이 사실상 첫 테스트였습니다. 1) 정규식 반복 상한: `{20,512}`가 Postgres 상한 255를 넘어 키 저장이 항상 실패(0800). 2) 서비스 키 선택 오류: 원인을 새 API 키 체계 때문이라고 추정해 우선순위를 바꿨으나 틀린 추정이었고, 이때 넣은 진단 로그(DB 오류 코드·HTTP 상태·키 출처 라벨)가 원인 확정에 기여했습니다. 3) service_role의 `profiles` 읽기 권한 없음(0900). 이 클라우드 프로젝트는 새 테이블에 service_role 기본 권한이 자동으로 붙지 않는다고 가정하고 새 테이블마다 권한을 명시하기로 했습니다.
  - **재작업 한도 초과:** 한도는 2회인데 2회 후에도 실패가 남아, 사용자 승인으로 3회차를 진행했습니다.
  - **회고(evolve) 규칙의 첫 적용:** 서브에이전트가 SKILL.md 경로 지시만으로 스킬을 따르는 것이 정상 작동했고, 작업표의 사용자 단계 "완료 근거" 칸이 실제로 쓰였으며, 제품 코드(정규식 수정)를 오케스트레이터가 직접 고치지 않고 backend-dev 재작업으로 처리했습니다(M2의 직접 수정 예외를 적용하지 않음).
  - **CLI 에이전트 확인:** Supabase CLI 3.x가 에이전트 실행을 감지해 원격 변경에 확인(`--yes`)을 요구했습니다. 사용자가 승인한 배포 단계에서만 `--yes`를 붙입니다.
  - 개선 후보(evolve 대상, `_workspace/M1/harness_notes.md`): 재작업 지시 전 진단 정보(오류 코드) 먼저 확보, 정규식 수량자 ≤255 정적 검사 추가, Edge Function 실패 로그에 db_code·http_status 기본 포함, 새 테이블 마이그레이션의 service_role 권한 체크 항목.
- **M3b-1에서 실제 실행됨:** 계획(작업 32개) -> 사용자 승인(P7 분할 = M3b-1/M3b-2, P8~P11 반영 = PRD v2.5, 문서 추출은 브라우저 추출) -> prompt-engineer·backend-dev·frontend-dev 구현 -> 오케스트레이터와 사용자가 클라우드 적용·배포(T14)·REST 검증(T15) -> qa-verifier(AC-03·15 통과, AC-10 부분) -> security-reviewer(중간 1) -> 재작업 -> doc-writer. 이번 실행에서 관찰한 것:
  - **작업 분할(P7):** 작업이 32개, AC가 5개라 M3b-1(루프 기반, AC-03·10·15)과 M3b-2(문서·판정·PRD, AC-05·06)로 나눴고, 루프 기반을 먼저 배포·검증한 덕에 첫 클라우드 실행의 실패 원인을 좁힐 수 있었습니다.
  - **재작업 2회(한도 2회, 모두 사용):** 1) 분석 호출의 Gemini 400(`responseSchema`)을 스키마 단순화와 스키마 없는 1회 대체 요청으로 해결. 2) 보안 검토의 SEC-F-21(마스킹 우회)을 정규화 보강으로 해결.
  - **진단 우선 규칙의 효과:** M3a 회고에서 넣은 "재작업 전에 오류 코드·HTTP 상태를 먼저 확보" 규칙대로 진단 SQL로 HTTP 상태를 확인했고, 재작업 1에서 코드 결함(400)과 Gemini 일시 과부하(503)를 구분해 불필요한 추가 재작업을 막았습니다.
  - **오케스트레이터 직접 수정 1건(테스트 유틸 예외):** `rls_check.mjs`의 AC-10 설정 탐색이 이름 정확 일치만 해서 사용자가 만든 `M3b AC-10` 설정을 못 찾아, 이름에 "AC-10"이 들어가면 찾도록 고쳤습니다(backend changes에 기록).
  - **관찰:** 사용자별 일일 한도(20회)가 분석 약 6회라 QA·보안·재작업이 같은 계정을 쓰면 빠르게 소진됩니다. 계정 분배와 한도 값은 사용자 결정 대기 항목입니다.
- **M3b-2에서 실제 실행됨:** 작업표 갱신(16작업, 사용자 결정 C23 한도 50·C24 AC-10 화면 실측·C25 F-22 수용) -> prompt-engineer(판정·PRD 프롬프트, 등급 계산식) ∥ backend-dev(마이그레이션 2개) ∥ frontend-dev -> 규칙 모듈·도구·agent-run 확장 -> 오케스트레이터와 사용자가 적용·재배포·REST 검증 -> qa-verifier(AC-05·06 통과, 발견 F1~F5) -> 재작업 1 -> security-reviewer(높음·중간 0) -> 재작업 2 -> doc-writer. 재작업 2회(한도 2회, 모두 사용):
  - **재작업 1 (QA 발견 F1~F5):** 참고문서가 있는 분석에서 계획 LLM이 도구에 없는 인자를 넣어 반복을 소진한 문제(F2, 서버가 스키마 밖 키를 버리고 문서 불러오기에서 마스킹을 끝내며 프롬프트 `plan.v2`), PRD에서 `3~4`가 취소선으로 바뀐 문제(F1), 조정 이력 시각이 UTC로 표시된 문제(F3), 종료 작업 STEP 5 안내가 순환하던 문제(F4), D 리포트 문구(F5). 재검증에서 모두 통과.
  - **재작업 2 (보안 SEC-F-24):** 참고문서 파일명이 마스킹 없이 저장되던 문제. 사용자가 "지금 고치기"를 선택했고 파일명도 저장 전에 마스킹합니다.
  - **오케스트레이터 직접 수정(테스트 기대값):** REST 테스트 기대값 오류 2건(DOC-04, DOC-06)과 단위 테스트 기대값 1줄(`plan.v2`)을 오케스트레이터가 직접 고치고 backend changes에 기록했습니다.
- **발견된 개선점:** 서브에이전트에는 Skill 도구가 없어 스킬 파일을 Read로 직접 읽어 대체했습니다. 오케스트레이터 프롬프트를 이에 맞게 고치는 것은 회고(evolve) 대상으로 기록했습니다(`_workspace/M1/harness_notes.md`).
- **미완료:** 스킬을 쓴 실행과 쓰지 않은 실행의 A/B 비교, 호출 조건(트리거) 실측은 아직 하지 않았습니다. 결과는 `docs/evaluation.md`에 기록할 예정입니다.

---

## 보안 (M6 최종, 마감 모드)

전체 감사 결과는 [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)의 "M6 최종" 절과 [_workspace/M6/04_security-reviewer_findings.md](_workspace/M6/04_security-reviewer_findings.md)에 있습니다. 검토자 1명이 SEC-01~10과 M4 변경분, 배포 준비를 점검했습니다. 적대적 검증은 별도 인스턴스 없이 자체 반박으로 대신했습니다. 전체 SEC-F-01~29는 높음 1·중간 3·낮음 14·정보 11입니다.

- 확인된 것(실측, 계정 A·B, Gemini 0): 관리자 RPC 5개를 일반 사용자가 호출하면 403, 비로그인은 401. 관리자도 업무 테이블(`projects`·`artifacts`·`runs`·`run_logs`·`documents`)을 직접 읽으면 남의 행이 0건이고 열람은 감사가 남는 RPC로만 가능. 본인 역할 상승 시도 403. 로그인 감사 트리거가 로그인을 막지 않음. 저장소 공개 대상 파일에서 비밀번호·anon 키 값·`AIza`·`sb_secret_`·JWT 0건.
- 조치 완료: SEC-F-06(로그인·권한 변경 감사 트리거)·F-10(본인 정보 변경 감사)·F-13(관리자 열람 감사)·F-25(STEP 5 다운로드 안내), **SEC-F-27**(실제 관리자 이메일이 저장소 스크립트·캡처에 있던 문제, 중간: 자리표시자로 바꾸고 캡처 PNG는 `.gitignore`로 제외. 오케스트레이터 재스캔에서 실제 사용자 이메일 0건), **SEC-F-04**(CSP `connect-src`는 배포 때 프로젝트 호스트로 좁힘), **SEC-F-02**(Confirm email 켜짐, `mailer_autoconfirm=false` 사용자 보고).
- 잔여:

| ID | 심각도 | 내용 | 상태 |
|----|-------|-----|-----|
| SEC-F-05 | 낮음 | 서버 쪽 비밀번호 최소 길이·유출 비밀번호 차단 | 미검증(대시보드 확인 필요, 사용자) |
| SEC-F-14 | 정보 | `<계정>.github.io`의 다른 Pages 사이트와 같은 출처(세션 공유) | 사용자 결정 대기 |
| SEC-F-28 | 낮음 | 사용자 탈퇴 시 데이터 삭제 절차·SQL이 없음 | 미작성(파일럿 전 문서화 필요) |
| SEC-F-15·22·19·26·29 | 낮음·정보 | 수용: REST 직접 호출 경로의 Postgres 로그, tier 선택값, 문서·감사 호출 빈도 | 수용 |
| 관리자 열람 범위 | 잔여 위험 | `admin_view_project`는 마스킹 전 입력 원문을 볼 수 있음(허용 기능, 열람마다 감사) | 수용 |

- 미검증: M1~M3b 캡처 PNG 약 40개의 육안 확인(공개 저장소에서는 제외), 배포 URL에서의 응답 본문 키 전수 검사, 비밀번호 재설정 메일 도착, pgTAP 전부.
- 사용자 대기: 테스트 데이터 정리(`cleanup_test_data.sql`, M3b-2·M4·M5 `[M5 eval]` 포함), 테스트 관리자 정지 유지, 테스트·일회용 계정 정지 또는 삭제, SEC-F-05·14 확인.

## 보안 (M3b-2 시점)

M3b-2 변경분 검토 결과는 [_workspace/M3b/04_security-reviewer_findings.md](_workspace/M3b/04_security-reviewer_findings.md)의 "M3b-2" 절과 "검토 후 갱신", [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)에 있습니다. **높음 0건, 중간 0건**, 낮음 1건(조치 완료)·정보 2건입니다.

- 확인된 것: `documents` 직접 쓰기와 서비스 전용 함수 호출은 사용자에게 거부, 타인 작업·문서 접근 거부, 450KB 본문 상한(Content-Length 없는 본문 포함), 문서 개수 동시 추가 6건에서 5개만 저장, 승인 ② 우회(사유 없는 조정·동시 5건·승인 뒤 재조정) 거부, D·보류 작업의 PRD 생성 거부, 문서 단락의 인젝션 지시가 등급을 올리지 못함(이번 실측 1건), Markdown·HTML 다운로드의 XSS 시험 통과, vendor sha384 5/5, Edge·Postgres 로그에 개인정보·키 0건.
- 조치 완료: SEC-F-24(낮음, 참고문서 파일명 마스킹 후 저장 — 재작업 2, 실측), SEC-F-23(Edge 로그는 길이·해시만), SEC-F-08(링크는 절대 http·https·mailto만), SEC-F-04 중 Markdown 라이브러리 경로 고정.
- 잔여:

| ID | 심각도 | 내용 | 시점 |
|----|-------|-----|-----|
| SEC-F-13 | 낮음 | 관리자가 `runs`·`run_logs`·삭제된 문서·`mask_preview`(임의 작업의 마스킹된 입력·문서)를 열람 감사 없이 읽음 | M4 |
| SEC-F-22 | 낮음 (수용) | 사용자 결정(2026-12-15): 화면·Edge 경로는 제어문자 제거, REST를 직접 호출해 `save_input`·`approve_assessment`에 `\u0000`을 넣으면 본인 입력 약 50자가 Postgres 오류 로그에 남음(재현됨). M6에서 재검토 | M6 |
| SEC-F-25 | 정보 | Markdown 다운로드 파일에 LLM 출력의 원문 HTML이 그대로 들어감. STEP 5에 안내 문구를 넣을 예정 | M4 프런트 |
| SEC-F-26 | 정보 (수용) | `add_document`·`mask_preview`에 사용자별 호출 빈도 제한 없음. 사용자 결정으로 수용 | M6 재검토 |
| 판정 이동 | 잔여 위험 | 문서 내용이 단위 분해·점수를 움직이면 등급이 바뀔 수 있음(코드 가드와 승인 ② 사람 검토가 통제 수단) | - |

- 하나 더: 분석 단계에서 문서 글자 수에는 상한이 없어(판정 단계는 합계 30,000자 제한) 문서가 길면 토큰 예산이 위험합니다. M5 평가 때 검토합니다.
- 사용자 대기: U18 권한 쿼리 결과(서비스 역할이 `documents`에 권한이 없음)는 코드상 통과이나 **실측 근거가 아직 없습니다**. 보안 검토가 만든 원문 파일명 행(`[SEC] M3b-2 docs`·`inject`)은 `cleanup_test_data.sql`로 하드 삭제해야 사라집니다.
- 정리 대상 테스트 데이터 목록은 M6에서 정리합니다([docs/PROGRESS.md](docs/PROGRESS.md)).

## 보안 (M3b-1 시점)

M3b-1 변경분 검토 결과는 [_workspace/M3b/04_security-reviewer_findings.md](_workspace/M3b/04_security-reviewer_findings.md)와 [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)에 있습니다. 높음 0건, 중간 1건(조치 완료), 낮음 1건, 정보 1건입니다.

- 확인된 것: 서비스 전용 함수 6개를 사용자·관리자·비로그인이 호출하면 모두 거부, `runs`·`run_logs`·`llm_usage` 직접 쓰기·읽기 거부, 타인 작업·실행 조회·취소 불가, 위조 토큰·허용 밖 출처·본문 조작 거부, 인젝션 문장이 든 입력에서 도구 오용·키·프롬프트 유출 없음, 동시 시작 202+409, 동시 승인 5건에서 승인 시각 1개, 응답·Edge 로그·Postgres 로그에 키 0건.
- 조치 완료: SEC-F-11(승인 보호, 서비스 역할 경로는 사용자 확인 SQL로 `approval_locked` 확인), SEC-F-16·17·18·20, SEC-F-21(중간, 마스킹 우회 -> 재작업 2, 클라우드 실측으로 확인).
- 잔여:

| ID | 심각도 | 내용 | 시점 |
|----|-------|-----|-----|
| SEC-F-22 | 낮음 | 요청의 `\u0000`이 Postgres 오류 로그에 직전 입력 약 50자를 남김. Edge 쓰기 경로는 조치, `save_input` SQL 경로는 호출 형태 변경 필요. 화면은 제어문자를 막아 UI로는 발생하지 않음 | M3b-2 |
| SEC-F-23 | 정보 | Provider 오류 요약 정제가 따옴표 밖 영문 문장·짧은 토큰을 그대로 둠(실측 메시지는 고정 문구) | 아무 때나 |
| SEC-F-13 | 낮음 | 범위 확대: 관리자가 `runs`·`run_logs`도 열람 감사 없이 읽음 | M4 |
| SEC-F-15 | 낮음 | 잔여(문서화). 새 키 경로에는 해당 없음 | 유지 |

- 사용자 조치 완료(2026-12-15, 사용자 보고): 누출 확인 SQL(`m3b_pii_leak_check.sql` 전부 true, `m3a_key_leak_check.sql` 8번 고아 Vault 비밀 0), 서비스 역할 승인 보호 확인, 실제 Chrome 키 저장 제안 없음 확인, 테스트 관리자 정지. 결과 값은 직접 보지 못했습니다.
- 미검증: pgTAP 전부(M3b-1 신규 3개 포함), 대시보드 Logs의 `parsed.context` 전수 검색.
- 정리 대상 테스트 데이터(M6 배포 전): 계정 A `[M3b QA] 주간 판매 실적…`, 계정 B `[SEC] M3b nul`·`[SEC] M3b live`·`[M3b R2] mask live`, `rls_check`가 만든 작업들, 사용자가 만든 `M3b AC-10` 설정(삭제 여부는 사용자 결정). 목록은 [docs/PROGRESS.md](docs/PROGRESS.md)입니다.

## 보안 (M3a 시점)

M3a 변경분 검토 결과는 [_workspace/M3a/04_security-reviewer_findings.md](_workspace/M3a/04_security-reviewer_findings.md)에 있습니다. 높음·중간 0건, 낮음 3건·정보 3건이 신규이며 모두 이월입니다.

- 확인된 것: 키가 응답·감사 로그·Edge Function 로그·게이트웨이 로그에 없음, 복호화 경로는 서비스 역할 전용 함수 한 곳, 관리자 아닌 사용자·위조 토큰·`user_metadata.role` 위조·허용 밖 출처·모델명 주입(SSRF)·동시 요청은 모두 거부됨, 작업 상한은 동시 insert 40건에서도 30건만 통과.
- 조치 완료: SEC-F-12(작업 수·생성 속도 상한), SEC-F-04 중 `script-src` 경로 고정.
- 이월(신규):

| ID | 심각도 | 내용 | 시점 |
|----|-------|-----|-----|
| SEC-F-15 | 낮음 | Postgres 오류 로그 CONTEXT에 RPC 요청 본문(키 원문)이 남는 경로(제어문자가 섞인 요청, UI로는 발생하지 않음) | M3b |
| SEC-F-16 | 낮음 | 키 입력칸을 브라우저 비밀번호 관리자가 저장할 수 있음(실제 동작 미검증) | M3b 전 |
| SEC-F-17 | 낮음 | 연결 테스트 간격 우회(키 교체·설정 여러 개), 관리자 단위 상한 없음 | M3b |
| SEC-F-18 | 정보 | 배너가 첫 조회 응답 전 최대 8초 숨김으로 시작 | M3b |
| SEC-F-19 | 정보 | tier는 관리자가 고르는 값(무료 키에 `paid`를 붙이면 배너가 사라짐) | 문서화 완료, 운영 점검 M6 |
| SEC-F-20 | 정보 | SQL Editor로 행을 직접 지우면 Vault 비밀이 남음 | M3b 이후 |

- 부분 조치: SEC-F-04는 `connect-src` 프로젝트 ref 고정이 M6, Markdown 라이브러리 경로 고정이 M3b에 남았습니다. SEC-F-02·05·06·08·10·11·13·14는 이전 이월 상태 그대로입니다(표는 아래 M2 절과 `docs/PROGRESS.md`).
- 사용자 조치 완료(2026-12-14, 사용자 보고): 실제 관리자 등록, 누출 확인 SQL 실행, 브라우저 비밀번호 저장 확인·정리, 테스트 관리자 정지. 결과 값은 직접 확인하지 못했습니다.
- 미검증: pgTAP 2개, 대시보드 Logs에서 `parsed.context`까지의 전수 검색(CLI의 `event_message` 검색은 0건, 보안 검토가 만든 가짜 키 1건은 SEC-F-15 재현), 브라우저의 키 저장 제안 동작.
- 정리 대상 테스트 데이터(M6 배포 전): 계정 B의 `[SEC] M3a race 0~29` 작업 30개와 `limits` 생성분 30개(소프트 삭제), 남은 M2 fixture 1개. 목록은 [docs/PROGRESS.md](docs/PROGRESS.md)입니다.

## 보안 (M2 시점)

M2 변경분 검토 결과는 [_workspace/M2/04_security-reviewer_findings.md](_workspace/M2/04_security-reviewer_findings.md)에 있습니다. 높음·중간 0건, 낮음 3건·정보 1건이 신규이며 모두 이월입니다.

- 조치 완료: SEC-F-03(클릭재킹, 최상위 창에서만 앱 시작), SEC-F-06 중 삭제 감사(DB 트리거로 기록).
- 새 테이블 `artifacts`는 사용자가 직접 쓸 수 없습니다(읽기만 허용). 승인은 서버 함수가 단계 잠금·최신 여부를 다시 계산해 처리합니다. 타인 작업은 존재 여부도 구별되지 않게 `not_found`로 응답합니다.
- 이월:

| ID | 심각도 | 내용 | 시점 |
|----|-------|-----|-----|
| SEC-F-11 | 낮음 | 승인된 결과를 서비스 역할이 바꿔도 승인이 유지됨 | M3b 쓰기 경로 만들기 전 |
| SEC-F-12 | 낮음 | 사용자별 작업 수·저장 용량 상한 없음 | M3 전 (늦어도 M6) |
| SEC-F-13 | 낮음 | 관리자 열람 감사 누락 가능 | M4 |
| SEC-F-14 | 정보 | GitHub Pages 같은 출처 문제 | M6 |
| SEC-F-02·05 | 중간·낮음 | Confirm email, 서버 비밀번호 정책 | M6 |
| SEC-F-04·08 | 낮음·정보 | CSP 범위, 링크 렌더링 | M3 |
| SEC-F-06 나머지·SEC-F-10 | 낮음·정보 | 로그인·역할 변경 감사 등 | M4 |

- **사용자 조치 완료(2026-12-14):** M2 검증 뒤 테스트 관리자 정지 확인, Supabase Dashboard Security Advisor 확인(사용자 보고).
- 미검증: pgTAP 2개, 두 탭 동시 승인 실제 실행.
- 정리 대상 테스트 데이터(M6 배포 전 `cleanup_test_data.sql`): 소프트 삭제된 `[M2 FE check] 월말 정산 취합`, `[M2 QA] AC-07 확인 …`, `승인 테스트 1 (복사본)`, `[sec-review M2] …`, rls_check 작업들, fixture 3개. 목록은 [docs/PROGRESS.md](docs/PROGRESS.md)에도 있습니다.

## 보안 (M1 시점)

M1 변경분에 대한 검토 결과는 [_workspace/M1/04_security-reviewer_findings.md](_workspace/M1/04_security-reviewer_findings.md)에 있습니다. 통합 보고서 `docs/SECURITY_REVIEW.md`는 M6에서 작성합니다.

- 높음 1건(SEC-F-01, 테스트 관리자 계정이 저장소 예시 비밀번호를 사용): 조치 완료. 비밀번호를 무작위 값으로 교체하고 구 비밀번호 로그인이 거부되는 것을 확인했습니다. 예시 값 제거, 약한 비밀번호면 스크립트 실행 거부를 추가했습니다.
- 중간 1건(SEC-F-02, Confirm email 꺼짐으로 타인 메일 사칭 가입 가능): M6에서 운영 정책을 결정합니다. 그때까지 실제 사용자 가입을 받지 않는 것을 전제로 합니다.
- 낮음·정보 8건(클릭재킹 방어, CSP 범위, 서버 비밀번호 정책, 감사 로그 보완 등): 이월. seed.sql 실행 가드(SEC-F-07)는 코드로 조치했으나 로컬 `db reset` 동작은 확인하지 않았습니다.
- 사용자가 직접 해야 할 일: 검증하지 않을 때 테스트 관리자 정지, 실제 관리자 부트스트랩, Auth 비밀번호 정책 강화.

---

## 라이선스·출처
- 개발 하네스 메타스킬: revfactory/harness (Apache-2.0). 라이선스 사본은 `.claude/skills/harness/LICENSE`에 있습니다.
- 기반 프로젝트: [AI-Business-Improvement-Agent-Design-Assistant](https://github.com/crystalmoon74/AI-Business-Improvement-Agent-Design-Assistant)
