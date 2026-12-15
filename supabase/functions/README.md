# Edge Functions

| 함수 | 마일스톤 | 내용 |
|-----|--------|-----|
| `llm-proxy` | M3a | 계약 #33. `action: 'test'`(관리자 연결 테스트)만. `generate`는 M3b |

```
supabase/functions/
├── llm-proxy/index.ts        # 진입점: CORS -> 관리자 인증 -> llm_claim_test -> 어댑터 -> llm_record_test
└── _shared/
    ├── cors.ts               # ALLOWED_ORIGINS 기반 CORS, JSON 응답 도우미
    ├── auth.ts               # 서비스 클라이언트, Bearer 토큰 -> auth.getUser -> profiles.role/status
    └── llm/
        ├── types.ts          # LlmProvider 인터페이스, 오류 코드, 모델 이름 형식, 15초 제한
        ├── index.ts          # provider 문자열 -> 어댑터 (gemini/claude/openai)
        ├── gemini.ts         # 실구현: generateContent "ping", x-goog-api-key 헤더
        ├── claude.ts         # 자리: provider_not_implemented
        └── openai.ts         # 자리: provider_not_implemented
```

## agent-run (M3b-T8 계약 #48 → M3b-T33 계약 #48'·48-P·48-D)

| action | 본문 상한 | 응답 |
|-----|-----|-----|
| `start` {project_id, stage: analyze·assess·prd} | 4KB (넘으면 400) | 202 `{run_id,status,provider,model}`. 409 stage_locked 에는 `lock_reason`(need_approval_1·need_approval_2·grade_not_eligible) 덧붙음 |
| `mask_preview` {project_id} | 4KB | 200 `{input, docs, total_findings}` — 사용자 토큰 읽기·마스킹만(저장·LLM·한도 0) |
| `add_document` {project_id, filename, source, mime, type_tag, byte_size, text} | 450KB (넘으면 413) | 200 `{document, masked_text, input_version}` — 원문은 메모리에만, 마스킹본만 `agent_add_document`(service) |

- 단계 입력(C30): analyze·assess 는 살아 있는 문서 목록을 state.docs 에 넣고 본문은 `extract_document`(사용자 토큰)가 읽는다. runs.state 에는 문서 본문을 저장하지 않는다. assess = 승인된 analysis, prd = 승인된 analysis·assessment + 문서 이름만.
- 종료: assess 저장 결과가 D/HOLD 면 `completed`, 그 밖은 `awaiting_approval`.


| 경로 | 역할 |
|-----|-----|
| `agent-run/index.ts` | 인증(`requireActiveUser`) → 본문 검사 → `agent_start_run`(service) → **202 `{run_id,status,provider,model}`** → `EdgeRuntime.waitUntil(executeRun)` |
| `_shared/agent/loop.ts` | 순수 루프(DI). iteration 0 자동 마스킹 → plan(1~3 actions) → 화이트리스트·인자 검사 → 도구 실행 → 종료 조건(6회·80,000토큰·120초·취소·loop_stall·JSON 2회 실패) |
| `_shared/agent/state.ts`·`prompt.ts`·`logger.ts` | state 모양·해시, 프롬프트 렌더(1회 치환·꺾쇠 무력화), run_logs 행 정리(마스킹·키 이름 필드 제거·300자/16KB) |
| `_shared/llm/gateway.ts` | **Provider 호출 유일 경로**: MaskedText+남은 PII 검사(pii_unmasked) → `llm_claim_for_run` → 요청마다 `llm_consume` → 어댑터 `generate`. 재시도 1s·2s·4s(model_not_found·rate_limited·network·5xx), 재시도 로그 `{error_code,http_status,attempt,max_attempts:3,call_no,retry_in_ms}` |
| `_shared/pii/mask.ts` | 마스킹 규칙(정규화·UUID 보호·Luhn 카드), `MaskedText` 표식 |
| `_shared/schema/validate.ts` | JSON Schema 부분집합 검증기(fail closed) + Gemini responseSchema 변환 |
| `_shared/tools/*` | 도구 7종(M3b-2): extract_document·mask_pii·analyze_task·score_suitability·generate_prd·validate_schema(analysis·assessment·prd)·save_artifact |
| `_shared/rules/grading.ts` | (M3b-2) 규칙 엔진: `grading_rules.json`으로 단위·대표 등급, Hard-stop(hint·결정 유형·키워드−예외), 신뢰도, 근거 강등, rule_log. **등급은 여기서만 계산** |
| `_shared/rules/report.ts` | (M3b-2) D/HOLD 부적합 리포트 Markdown(코드 생성, 20,000자) |
| `_shared/rules/prd_render.ts` | (M3b-2) PRD 15섹션 검사(`prd_sections.json`)·보완 병합·가드레일·Markdown 렌더(40,000자) |
| `_shared/agent/documents.ts` | (M3b-2) add_document 검사·마스킹·오류 매핑, mask_preview 응답, 본문 스트림 상한 읽기(순수 TS) |
| `_shared/prompts/index.gen.ts` | **생성 파일**. `node supabase/scripts/build_prompts.mjs`(검사 `--check`). PE 소유 `prompts/*.md`·`active.json`·`schemas/**` 를 묶는다 |

- 사용자 토큰 클라이언트(`userClient`)로 입력·단계 상태를 읽고(RLS), service 클라이언트로 runs 갱신·run_logs insert·서비스 RPC 를 부른다. 공개 키는 `SUPABASE_PUBLISHABLE_KEYS`(default) → `SUPABASE_ANON_KEY` 순으로 찾는다.
- 진단 로그 한 줄: `{"fn":"agent-run","event":…,"run_id":…,"db_code":…,"http_status":…,"error_code":…,"key_source":…}` — 키·토큰·사용자 id·요청 본문·PII 금지.

## 비밀값 규칙

- 함수가 쓰는 환경 변수는 **Supabase 기본 제공 값**(`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, 새 키 체계에서는 `SUPABASE_SECRET_KEYS`)과 `ALLOWED_ORIGINS`(비밀값 아님)뿐이다. 서비스 역할 키·DB 비밀번호를 Secrets 화면·채팅·파일에 직접 넣는 단계는 없다.
- LLM API 키는 Vault에 있고, 함수가 `llm_claim_test`(service_role 전용 RPC)로 한 번 복호화해 Provider 호출 헤더에만 쓴다. 응답·로그·예외 메시지에 키·Provider 응답 본문을 넣지 않는다.
- Gemini 키는 `x-goog-api-key` 헤더로 보낸다(URL `?key=` 금지). Provider URL은 코드에 고정돼 있고, 모델 이름은 DB 제약과 코드 양쪽에서 `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`만 허용한다(슬래시·URL 불가, SSRF 방지). 리다이렉트는 따라가지 않는다.
- 로그 한 줄 형식: `{"fn":"llm-proxy","event":"test","setting_id":…,"provider":…,"ok":…,"error_code":…,"provider_status":…,"latency_ms":…}`.

## 배포 (CLI, 작업표 C1 결정)

Supabase CLI는 전역 설치 없이 `npx`로 **버전을 고정**해 쓴다. 2026-12-14 확인 버전: **`supabase@3.6.0`** (`npx --yes supabase@3.6.0 --version` → `3.6.0`). CLI 3.x는 대상 프로젝트를 `--project-ref`가 아니라 **`--remote=<project-ref>`**로 지정한다(`functions deploy --help`로 확인). `--use-api`는 서버 쪽 번들링이라 Docker가 필요 없다. `supabase link`는 DB 비밀번호를 묻기 때문에 쓰지 않는다.

1. **로그인 (사용자, 1회, 사용자 자신의 터미널)** — 브라우저 인증. 토큰은 CLI 저장소에만 남고 채팅·파일에 쓰지 않는다.
   ```
   npx --yes supabase@3.6.0 login
   ```
2. **배포 (오케스트레이터, 프로젝트 루트에서)**
   ```
   npx --yes supabase@3.6.0 functions deploy llm-proxy --remote=<project-ref> --use-api
   npx --yes supabase@3.6.0 functions deploy agent-run --remote=<project-ref> --use-api
   ```
   - 배포 전 `node supabase/scripts/build_prompts.mjs --check` 와 `node --test supabase/tests/unit/*.test.mjs` 가 통과해야 한다.
   - `[functions.agent-run] verify_jwt = true`. agent-run 은 M3b-1 마이그레이션 3개(`…001000`~`…001200`) 적용 **뒤** 배포한다(새 RPC 없으면 500). llm-proxy 는 `…001200` 적용 직후 함께 재배포한다(`llm_claim_test` 새 시그니처).
   - `supabase/config.toml`의 `[functions.llm-proxy] verify_jwt = true`가 적용된다(작업표 C11). 게이트웨이가 정상 관리자 토큰을 401로 거부하면(새 JWT 서명 키 체계) `verify_jwt = false`로 바꾸거나 `--no-verify-jwt`를 붙여 다시 배포하고 T9에 기록한다. 함수 안의 `auth.getUser` 검증은 그대로 남는다.
   - 재배포(QA 재작업)도 같은 명령 1줄이다.
   - CLI가 hosted 변경에 확인을 물으면 `--yes`를 붙인다(전역 플래그).
3. **CORS 허용 출처 (사용자 또는 오케스트레이터)** — 비밀값 아님. 대시보드 Edge Functions → Secrets에서 `ALLOWED_ORIGINS` = `http://localhost:5173,http://127.0.0.1:5173` 를 넣거나:
   ```
   npx --yes supabase@3.6.0 secrets set ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173 --remote=<project-ref>
   ```
   값이 없으면 함수가 위 두 출처를 기본값으로 쓴다. 쉼표 구분·정확히 일치, `*`는 무시된다. M6 배포 때 GitHub Pages 출처를 추가한다.
4. **스모크 (오케스트레이터)** — 토큰 없이 호출하면 401이어야 한다.
   ```
   curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://<project-ref>.supabase.co/functions/v1/llm-proxy" -H "Content-Type: application/json" -d "{\"action\":\"test\",\"setting_id\":\"00000000-0000-4000-8000-000000000000\"}"
   curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS "https://<project-ref>.supabase.co/functions/v1/llm-proxy" -H "Origin: http://localhost:5173" -H "Access-Control-Request-Method: POST"
   ```
   기대: 첫 줄 `401`, 둘째 줄 `204`(허용 출처). 상세 검증은 `node supabase/tests/rest/rls_check.mjs check`(AC12-03~05·09).

### 대안: 대시보드 편집기 (CLI가 막힐 때)

Dashboard → Edge Functions → Deploy a new function → Via Editor, 이름 `llm-proxy`. `llm-proxy/index.ts`와 `_shared/cors.ts`, `_shared/auth.ts`, `_shared/llm/*.ts` 6개를 **같은 상대 경로 구조로** 모두 추가한다(하나라도 빠지면 import 오류로 배포 실패). 함수 설정에서 "Enforce JWT verification"을 켠다. 저장소와 배포본이 달라질 수 있으므로 CLI가 복구되면 CLI로 다시 배포한다.

## 로컬 실행

`supabase start` / `supabase functions serve`는 Docker가 필요해 현재 환경에서 쓸 수 없다(작업표 C13). Deno도 없다. 검증은 배포 뒤 REST(`rls_check.mjs`)로 한다.

## 상태

2026-12-14 M3a-T3 작성. **Deno·Supabase 런타임에서 미실행.** 확인한 것: Node 24 `stripTypeScriptTypes`로 타입을 지운 뒤 `node --check` 구문 통과, 스크래치 모의 하네스(Deno·supabase-js·fetch 흉내)로 상태 코드 경로 20개(401·403(출처/비관리자)·204·405·400·404·429·invalid_key·provider_error·ok·model_not_found·rate_limited·network·provider_not_implemented·timeout 15초) 통과, 키가 URL·로그·응답·기록 인자에 없음. 모의 결과는 판정 근거가 아니며 실제 확인은 T9·T11.

2026-12-15 M3b-T22·T33 작성. **Deno·Supabase 런타임에서 미실행(배포 전).** 확인한 것: 타입 제거 후 `node --check` 구문 통과(agent-run 포함), 순수 모듈 `node --test` 140건 통과(모의 LLM, Gemini 0회). DB 읽기(documents·artifacts 사용자 토큰), `agent_add_document` 호출, 본문 스트림 상한은 배포 뒤 T23 REST(DOC-01~06·PREV-01)로 확인한다.

2026-12-14 M3b-T6~T8 작성. **Deno·Supabase 런타임에서 미실행.** 확인한 것: 모든 `.ts` 타입 제거 후 `node --check` 구문 통과, 순수 모듈(마스킹·검증기·루프·게이트웨이·Gemini 어댑터 generate·logger) `node --test` 48건 통과(모의 LLM·모의 fetch, 실제 Gemini 0회). `agent-run/index.ts`·`llm-proxy/index.ts`·`auth.ts` 의 Deno·supabase-js 경로와 `EdgeRuntime.waitUntil` 은 배포 뒤 T15 REST 로 확인한다.
