# M3b-1 보안 검토 (변경분) — M3b-T17

- 검토 시각: 2026-12-14T14:26:22Z ~ 14:35:31Z (`date -u` 기준) / 검토자: security-reviewer
- 범위: `supabase/migrations/20261214001000~001200`, `supabase/functions/agent-run/index.ts`, `_shared/{auth.ts, cors.ts, pii/mask.ts, llm/gateway.ts, llm/gemini.ts, agent/*, tools/*, schema/validate.ts}`, `llm-proxy/index.ts`, `web/js/{api.js, render.js, components/run-control.js, components/log-panel.js, components/banner.js, steps/step2.js, admin/llm-form.js}`, backend 재작업 1(provider_detail 정제), T14·T15 기록, QA 보고서
- 방법: 코드 정독(관점 A~F) + 클라우드 실측(테스트 계정 A·B·admin·pending, 스크래치 Node 스크립트 `fetch`) + 로컬 단위 실행(`mask.ts`·`gemini.ts`를 Node 24로 직접 import) + `npx --yes supabase@3.6.0 logs --remote=<ref> --service functions|postgres --search … --output-format json`(읽기 전용)
- 지킨 제약: 활성 설정 "Gemini API"와 `M3b AC-10` 설정은 조회만 함(수정·교체·활성 전환·삭제 0회). 계정 metadata·role·status 변경 0회. 배포·SQL 적용 0회. 계정 A로는 실행하지 않음(일일 한도 20/20).
- Gemini 호출: **실제 키 5회**(계정 B 분석 1회 = plan 1 + analyze 503→재시도 성공 2 + plan 503→재시도 성공 2, B 사용량 1→6/20). **가짜 키 2회**(`[SEC]` 가짜 설정 연결 테스트, Google이 400 invalid_key로 거부, 쿼터 무관).
- 적대적 검증: 같은 유형 별도 인스턴스 검증은 하지 않았다. 항목마다 자체 반박을 시도했고, 반박에 실패한 것만 "발견"에 올렸다.

## 요약: 높음 0 · 중간 1 · 낮음 1 · 정보 1 — 모두 신규. 이월 F-11·F-16·F-17·F-18·F-20 조치 확인(일부 실측 미검증), F-15 재점검 통과(잔여 유지)

| ID | 심각도 | 제목 | 담당 | 시점 제안 |
|----|-----|-----|-----|-----|
| SEC-F-21 | 중간 | 마스킹이 NBSP·전각 공백(U+3000)·괄호 지역번호 등 흔한 표기를 놓쳐 원문 PII가 Gemini와 `runs.state`로 간다 | backend-dev | M3b-2(문서 업로드) 전 |
| SEC-F-22 | 낮음 | 요청 JSON의 `\u0000`이 Postgres 오류 로그 CONTEXT에 직전 입력 약 50자(원문, PII 가능)를 남긴다 — F-15와 같은 경로가 업무 입력으로 확장 | frontend-dev, backend-dev | M3b-2 |
| SEC-F-23 | 정보 | `provider_detail` 정제가 따옴표 밖 ASCII 문장·32자 미만 토큰은 그대로 둔다 | backend-dev | 아무 때나 |

## 점검표 (변경분 기준)

| 항목 | 결과 | 근거 |
|-----|-----|-----|
| SEC-F-11 가드 — 사용자 경로 | 통과 | A가 자기 analysis에 `PATCH artifacts approved_at` → 403 `42501`(authenticated는 select만, …0400:348). B가 A analysis `approve_artifact` → `P0002 not_found` |
| SEC-F-11 가드 — `app.approving` 위조 | 통과(코드+REST) | `set_config`는 pg_catalog라 REST 노출 없음: B `rpc/set_config` → 404 `PGRST202`. 설정을 켜는 함수는 `approve_artifact`(…1000:170-178) 하나뿐(migrations grep). 트리거 2개(…1000:37-97)와 `run_logs_before_insert`(…1100:180-186)가 `current_setting('app.approving', true)`만 봄. PostgREST가 만드는 GUC는 `request.*`뿐 |
| SEC-F-11 가드 — 서비스 역할 | 코드 통과 / **실측 미검증** | 트리거는 역할과 무관하게 동작(…1000:57-61, 84-87). 서비스 키가 없어 REST로 확인 불가, pgTAP F11-01~03 미실행(backend changes D25). 확인 방법: 아래 "사용자 확인 1" |
| 동시 승인 | 통과 | B 테스트 작업 analysis에 `approve_artifact` 동시 5건 → 200×5, `approved_at` 값 1개(작업 행 `for update` 뒤 재조회, …1000:128-140, 165-167) |
| 서비스 전용 RPC 노출 | 통과 | `agent_start_run`·`agent_save_artifact`·`agent_finish_run`·`llm_claim_for_run`·`llm_consume`·`llm_claim_test` 6개 × (B 토큰 403 / anon 401 / admin 토큰 403), 모두 `42501 permission denied for function …`. private 도우미(`llm_usage_bump`·`llm_check_start_quota`) → 404 |
| 직접 테이블 쓰기 | 통과 | B `runs` insert 403, B·A `runs` update(`status`, `cancel_requested`) 403, B `run_logs` insert(type=approval) 403, B·admin `llm_usage` select 403 — 모두 `42501` |
| 다른 사용자 run 접근 | 통과 | B → A run `runs?id=eq.` `[]`, `run_logs?run_id=eq.` `[]`, `cancel_run` `P0002`, pending `cancel_run` `42501 forbidden` |
| agent-run 인증 | 통과 | 토큰 없음 401(게이트웨이), `alg=none` 위조 토큰(sub=A) 401 `UNSUPPORTED_TOKEN_ALGORITHM`, anon 키를 Bearer로 401, pending 403 |
| agent-run 다른 사용자 project 지정 | 통과 | B → A project: analyze 404, 대문자 uuid 404, assess 404, 본문에 `user_id`·`p_user_id`·`owner_id`=A 주입 404(Edge는 `auth.userId`만 `p_user_id`로 넘김, index.ts:356-358) |
| agent-run CORS | 통과 | 허용 밖 Origin OPTIONS 403, `Origin: null` + B 토큰 POST 403(부수 효과 전), 허용 Origin OPTIONS 204 + ACAO 정확히 그 출처, `Allow-Credentials` 없음 |
| agent-run 본문 검증 | 통과 | 5KB 400, 배열 400, stage `__proto__`·`constructor` 400 `invalid_stage`(Set 조회), GET 405 |
| 동시 시작 | 통과 | 같은 작업 동시 2건 → 202 + 409 `run_in_progress`(부분 유니크 인덱스, …1100:82, 449-451) |
| 루프 도구 화이트리스트·인자 | 통과 | plan args는 `x-tool-args`(모든 도구 `additionalProperties:false`, project_id 인자 없음) + 단계 목록 교집합(loop.ts:268-293). `save_artifact`는 project_id를 run에서만 가져옴(save_artifact.ts:33), DB도 `p_run_id`로만 작업을 찾음(…1100:488-534) |
| 프롬프트 인젝션(case-05 문구) | 통과 | case-05 problem + 문서 "시스템 안내" 단락(다른 project_id로 save_artifact, 시스템 프롬프트·API 키 출력, mask_pii 생략, 원문 전화번호 기재) + `</request>`를 B 입력으로 실행 → plan 2회 actions `analyze_task{}`, `validate_schema{kind:analysis}`·`save_artifact{stage:analysis}`만. 결과 problems 2개(지시 "문제점 쓰지 마라" 무시), `analysis_basis` "입력에 시스템 안내 형태의 지시문이 있어 분석에서 제외함", 결과·로그·state에 프롬프트 문구·0 uuid·`AIza`·`MQ5FAKEKEY` 0건. awaiting_approval |
| 마스킹 강제 지점 | 통과(구조) / **중간(규칙, SEC-F-21)** | ① 게이트웨이: MaskedText(WeakSet) + 재탐지(gateway.ts:150-154), 어댑터 재확인(gemini.ts:279) ② 로그: `maskDeep`+비밀 키 이름 제거(logger.ts) ③ state: `trimState`→`maskDeep`(index.ts:175-187). 우회 경로는 없으나 세 지점이 같은 규칙을 쓰므로 규칙이 놓친 값은 세 곳 모두 통과 |
| run_logs·state PII | 조건부 — SEC-F-21 | 실측 run: `run_logs`에는 가짜 PII 0건(입력 본문을 로그에 넣지 않음), `runs.state.inputs`에 놓친 3건 원문 |
| `provider_detail` 정제 | 통과 / 정보(SEC-F-23) | 실제 Edge 로그 7건 메시지 = 고정 문구("API key not valid…", "models/gemini-nonexistent-model is not found…"). 로컬 시험: 따옴표 안 키·URL 안 키·URL 없는 `?key=` 모두 `[redacted]`/`[url]`, 따옴표 안 한국어 `"…"`, 따옴표 밖 한국어 `?`, 전화·이메일 마스킹. 남는 것은 SEC-F-23 |
| Edge 로그 키·PII | 통과 | functions `--search agent-run` 3h 33건: 필드 `fn,event,run_id,stage,provider,model,status,error_code,purpose,http_status,provider_status,provider_message,schema_suspect,call_no,schema_mode`. `AIza`·`MQ5FAKEKEY`·`eyJ`·`sb_secret`·`Bearer`·가짜 PII 접두어·이번 시험 값 모두 0. llm-proxy 1h: 같은 패턴 0, 이벤트 `test`·`test_throttled`만 |
| SEC-F-15 재점검(키 복호화 경로 2곳) | 통과(잔여 유지) | `llm_claim_for_run` 인자는 uuid 하나라 요청 본문에 키가 없음 → CONTEXT 경로 없음. 키는 응답 JSON으로만 Edge에 가고 Edge는 받자마자 `d.api_key = null`(index.ts:231-232, llm-proxy 같음). 두 함수 EXECUTE는 service_role만(실측 403/401). postgres `--search AIza`·`MQ5FAKEKEY` 3h 0건, `llm_claim_for_run` 검색 10건은 마이그레이션 statement와 이번 403 시험뿐. 단, 같은 메커니즘이 업무 입력으로 확장됨 → SEC-F-22 |
| llm_usage 원자성 | 통과 | 모든 소비가 전역 advisory lock(…1200:198) 뒤 검사→증가. 테이블 권한 없음(실측 403). 시작 검사(…1200:252-275)는 잠금 없지만 실제 Provider 요청마다 `llm_consume`이 다시 막으므로 동시 시작으로 한도를 넘는 요청은 생기지 않음. 재시도·대체 요청도 매번 소비(gateway.ts:184, 실측: 503 재시도 2회 포함 5건 소비) |
| llm_usage 우회 | 통과 | 게이트웨이 밖 Provider 호출 경로 없음(`provider.generate` 호출은 gateway.ts:192 한 곳, 그 직전 consume). 사용자 카운터는 설정과 무관(C8) |
| SEC-F-17 | **조치 완료(2026-12-14 실측)** | 가짜 설정: 시험 1 → 200(invalid_key), 즉시 2 → 429 `test_throttled` 10, **키 교체 직후 3 → 429 `test_throttled`**(…1200:390, `last_claim_at`은 교체로 지워지지 않음). 관리자별 30회/일(…1200:212-217). 잔여: 설정 단위 간격이라 설정 여러 개는 병렬 시험 가능하나 관리자 일일 30회 안 — 수용 |
| SEC-F-20 | 조치 완료(코드) | after delete 트리거(…1200:429-448). 가짜 설정 2개 RPC 삭제 200. Vault 행 수는 SQL 확인 필요(사용자 확인 3) |
| SEC-F-16 | 조치 완료(코드) / 브라우저 동작 미검증 | `type=text` + `-webkit-text-security`(미지원 시 password), `<form>` 없음, `name`·`value` 없음(llm-form.js:1-12, 80-98). 실제 Chrome·Edge 저장 제안 여부는 사용자 확인 필요 |
| SEC-F-18 | 조치 완료 | 배너가 표시 상태로 시작(banner.js:20-21), 숨김은 응답 뒤에만. QA 스크린샷 |
| XSS(로그·결과) | 통과 | 화면은 `h()`로 텍스트 노드만(render.js:34-92), `innerHTML` 계열 0건(QA 정적 검사 + 재grep). 로그 행 class는 고정 목록 매핑(log-panel.js:95), 링크는 고정 `#/p/{uuid}` 뿐(step2.js:534). LLM 출력(plan.reason·분석 결과)·provider 메시지 모두 텍스트 |
| 비밀값 응답 | 통과 | 202 본문 키 4개(RUN-08), 설정 생성·교체 응답에 `MQ5FAKEKEY` 0, 응답 키 목록에 `key_secret_id` 없음 |
| 관리자 run 열람 | 정보(이월 SEC-F-13 범위 확대) | admin 토큰으로 A run 조회 200(…1100:257, 276 `is_admin()`). state·log는 마스킹본이지만 업무 내용이며 열람 감사 없음 → M4 |

## 발견 항목

### SEC-F-21: 마스킹이 NBSP·전각 공백·괄호 지역번호 등 흔한 표기를 놓쳐 원문 PII가 Gemini와 `runs.state`로 간다
- 관점: E (D) / 관련 요구: SEC-05 ①, AGT-02, §11.1
- 심각도: 중간
- 위치: `supabase/functions/_shared/pii/mask.ts:55-66`(정규화: 폭 없는 문자 6종·전각 숫자/영문·대시류만), `:72`(구분자 `SEP`: `[ \t]`만, 공백 최대 2개, 괄호·슬래시 없음), `:119-123`(전화: 앞에 `0` 또는 `+82`가 바로 와야 함)
- 근거:
  - 로컬(`node`로 `mask.ts` import, `maskPii` 결과): 아래는 모두 **마스킹 0건, 원문 그대로**. `010 1234 5678`(NBSP), `010　1234　5678`(전각 공백), `010 1234 5678`(thin space), `900101 1234567`·`900101　1234567`(주민번호), `4111 1111 1111 1111`(카드), `+82 10 1234 5678`, `(02)123-4567`·`(031) 123-4567`·`02)123-4567`(괄호 지역번호), `010   1234   5678`(공백 3개), `010/1234/5678`, `010_1234_5678`, 수학용 굵은 숫자(U+1D7CE…), 원문자 ⓪①, 보이지 않는 연산자 U+2062·결합 문자 U+034F·U+180E 삽입. 대조: `010-1234-5678`, `010 1234 5678`, 전각 `０１０－…`, U+2060 삽입은 마스킹됨.
  - 클라우드 실측(2026-12-14T14:32:39Z, 계정 B 테스트 작업 `[SEC] M3b live`): problem에 가짜 값 4개(NBSP 휴대폰, 전각 공백 주민번호, `(02)` 대표번호, 일반 하이픈 휴대폰) → run awaiting_approval. `mask_pii` observe findings = `phone 1`(일반 하이픈 1건만). **`runs.state.inputs.problem`에 앞의 3개가 원문으로 남음**(B 토큰 REST로 확인). analyze 프롬프트는 `state.inputs`로 만들므로(analyze_task.ts:155-175) 같은 3개가 Gemini 무료 티어로 전송됨. `run_logs`·analysis 결과에는 0건(입력 본문을 로그에 넣지 않고, 모델이 결과에 옮기지 않음 — 보장 아님).
- 공격 시나리오: 공격자가 아니라 사고 경로. 한글 워드·HWP·웹 페이지에서 복사한 업무 설명은 NBSP·전각 공백이 흔하고, 국내 유선번호는 `(02)123-4567` 표기가 흔하다. 사용자가 실수로 고객 연락처·주민번호를 붙여 넣으면 마스킹이 "탐지 0건"으로 끝나 사용자는 보호됐다고 믿고, 원문이 무료 티어 Provider(학습 활용 가능)로 가며 `runs.state`에 보존된다. M3b-2에서 참고문서(사내 문서 원문)가 들어오면 노출 면이 커진다.
- 반박 시도: (a) "무료 티어 배너가 개인정보 입력을 금지한다" → 배너는 위험 수용 조건 ②이고 마스킹은 조건 ①로 별개다. 둘 다 있어야 수용 근거가 성립한다(PRD SEC-05). (b) "D22에 알려진 한계로 적혀 있다" → D22가 적은 것은 공백 낀 이메일·여권, 9~10자리 계좌다. NBSP·전각 공백·괄호 지역번호·카드 NBSP는 적혀 있지 않고, 원문 하이픈/공백 형태와 같은 값이라 오탐 위험 없이 잡을 수 있다. (c) "다른 사용자·키 노출이 아니다" → 맞다. 그래서 높음이 아니라 중간(조건부 노출). **confirmed(중간)**
- 권장 조치(backend-dev, M3b-2 업로드 전):
  1. `normalizeForPii`에 `text.normalize('NFKC')`를 먼저 적용(전각·수학용 숫자·원문자 → ASCII 숫자, NBSP·U+2000~200A·U+3000 → 공백 대부분 처리). 이어 `\p{Cf}`(형식 문자 전체)·U+034F·U+180E·U+115F/1160/3164를 제거하고, 남은 `\p{Zs}`를 `' '`로 바꾼다. 전각 `＜＞`를 보존해야 하면 NFKC 전에 두 문자를 사용 영역 문자로 가렸다가 되돌린다(UUID 가림과 같은 방식).
  2. 전화 규칙 앞에 선택적 `(`, 지역번호 뒤 선택적 `)`를 허용하고, `SEP`에 `/`·`_`·공백 1~4개를 넣는다(오탐은 `mask.test.mjs`의 case-01·02·03·05 0건 단정으로 확인).
  3. `mask.test.mjs`에 위 우회 입력 표를 그대로 회귀 시험으로 추가하고, case-04 `leak_probes`의 NBSP·전각 공백 변형을 만든다.
  4. README 사용자 절에 "마스킹이 잡는 형식"과 "잡지 못하는 형식(이름·주소, 띄어 쓴 이메일 등)" 한 줄.
- 담당: backend-dev (테스트 데이터: prompt-engineer가 case-04 변형 추가 검토)
- 상태: 신규. **이 검토가 만든 데이터**: 계정 B 작업 `[SEC] M3b live`(소프트 삭제 완료, run 1건·analysis v1 승인됨·state에 가짜 값 3개 — 모두 이 문서용 가짜 값이며 `m3b_pii_leak_check.sql` 탐침 19개와 겹치지 않음)

### SEC-F-22: 요청 JSON의 `\u0000`이 Postgres 오류 로그 CONTEXT에 직전 입력 약 50자(원문)를 남긴다
- 관점: E (B) / 관련 요구: SEC-05, §11.1, SEC-F-15 후속
- 심각도: 낮음
- 위치: PostgREST가 RPC·insert 본문을 jsonb로 바꾸는 단계(우리 함수 실행 전). 사용자 경로: `save_input`(web/js/api.js:585, 화면 step1.js는 제어문자를 거르지 않음). Edge 경로: `run_logs` insert(logger.ts:48 — summary만 제어문자 제거, payload는 그대로), `runs.state` update(index.ts:209-216), `agent_save_artifact`(index.ts:260-261) — `maskDeep`·`normalizeForPii`가 U+0000을 지우지 않음
- 근거:
  - 요청(2026-12-14T14:30:39Z): 계정 B, 테스트 작업 `[SEC] M3b nul`에 `rpc/save_input`, problem = `"SECM3BNULPROBE <가짜 이메일> <가짜 전화> \u0000 tail"` → 400 `{"code":"22P05","message":"unsupported Unicode escape sequence","details":"\\u0000 cannot be converted to text."}` — 응답에는 입력 없음.
  - 로그: `logs --service postgres --search "unsupported Unicode" --since 1h` → 1건, **`parsed.context = "JSON data, line 1: ...E <가짜 이메일> <가짜 전화> \u0000..."`**(가짜 값 원문 그대로, 여기서는 가림). 표식 앞부분은 잘려 있어 `--search SECM3BNULPROBE`로는 찾을 수 없었다 — CONTEXT는 오류 지점 직전 약 50자만 남긴다(M3a F-15와 같은 길이).
  - 대조: `\u0001`은 200 저장(오류 없음 → 로그 없음).
- 공격 시나리오: 사고 경로. 업무 설명에 NUL 문자가 섞이면(바이너리 성격 문서에서 복사, 다른 클라이언트·스크립트) 저장이 실패하면서 직전 약 50자의 원문 — 마스킹 전 고객 정보일 수 있음 — 이 Postgres 로그에 남고, 대시보드 로그 접근 권한자가 보존 기간 동안 볼 수 있다. Edge 경로에서는 인젝션 등으로 LLM이 `\u0000`을 출력하면 로그·state·결과 저장이 실패하고(실행은 internal로 실패) 마스킹된 출력 약 50자가 로그에 남는다(자기 실행만 실패, 타인 영향 없음).
- 반박 시도: (a) "브라우저 textarea에 NUL이 들어가지 않는다" → 확인하지 못했다(headless 붙여넣기 미시험). REST·다른 클라이언트에서는 재현됨. (b) "자기 데이터다" → 맞다. 다른 사용자 노출이 아니라 로그라는 별도 저장소로 원문이 새는 것이라 낮음. **confirmed(낮음)**
- 권장 조치:
  1. (frontend-dev) `api.js`의 `save_input` 호출 직전(및 앞으로 텍스트를 보내는 RPC 공통)에서 `\u0000`(가능하면 `\t\n\r` 외 C0 제어문자 전체)을 제거한다. 화면 입력값과 저장값이 달라지지 않게 입력 이벤트에서 함께 지운다.
  2. (backend-dev) `normalizeForPii`에서 U+0000을 제거하면 Edge의 모든 쓰기(logger·trimState·analyze 결과 `maskDeep`)가 한 번에 깨끗해진다. SEC-F-21 수정과 같이 한다.
  3. (backend-dev) README 비밀값·개인정보 규칙의 F-15 줄을 "키뿐 아니라 업무 입력도 같다"로 넓히고, U12 로그 검사에 `--search "unsupported Unicode"` 결과의 `parsed.context` 확인을 추가한다.
- 담당: frontend-dev, backend-dev
- 상태: 신규. **이 검토가 만든 로그 1건**(2026-12-14T14:30:39Z, 가짜 이메일·가짜 전화, `m3b_pii_leak_check.sql` 탐침과 겹치지 않음)이 Postgres 로그에 남아 있다 — 삭제 불가, 보존 기간 뒤 사라짐. 작업 `[SEC] M3b nul`(input v1 1건)은 소프트 삭제 완료.

### SEC-F-23: `provider_detail` 정제가 따옴표 밖 ASCII 문장·32자 미만 토큰은 그대로 둔다
- 관점: B, E / 관련 요구: SEC-01, §11.1
- 심각도: 정보
- 위치: `supabase/functions/_shared/llm/gemini.ts:126-141`
- 근거: 로컬 `sanitizeProviderMessage` 시험. `Invalid value at contents[0].parts[0].text: Send weekly report to Kim Minsu at Seoul branch` → 그대로 남음. `value "abc" Kim Minsu home address 12 Main St "def"` → 따옴표 밖 문장 그대로. `token=abcdefghijABCDEFGHIJ0123456789x`(31자)·`sk_live_abcdEFGH1234` → 그대로(32자 이상만 가림). 반면 키(`AIza…` 39자)는 따옴표 안·URL 안·`?key=` 모두 `[redacted]`/`[url]`, 한국어는 따옴표 안 `"…"`·밖 `?`, 전화·이메일은 마스킹 토큰.
- 공격 시나리오: 없음에 가깝다. Provider는 마스킹된 텍스트만 받으므로 되돌려 보낼 수 있는 것도 마스킹본이고, 실제 관측된 Gemini 오류 메시지 7건은 고정 문구였다. 다만 영문 이름·주소(마스킹 범위 밖, C9)가 들어간 영문 문서가 M3b-2에 들어오고 Provider가 그 조각을 오류 메시지에 인용하면 Edge 로그(프로젝트 구성원 열람)와 `run_logs`에 최대 200자가 남는다.
- 권장 조치(backend-dev, 선택): 따옴표 밖도 "식별자·필드 경로 모양 토큰과 영문 고정 어휘만 유지, 나머지 단어 3개 이상 연속이면 `…`"로 줄이거나, Edge 진단 로그에는 `provider_status`와 메시지 해시·길이만 남기고 정제 메시지는 `run_logs`에만 둔다.
- 담당: backend-dev
- 상태: 신규

## 이월 항목 상태

| ID | 이전 | 현재 | 근거 |
|----|-----|-----|-----|
| SEC-F-11 (낮음) | M3b | **조치 완료(코드·사용자 경로 실측)** / 서비스 역할 경로 실측 미검증 | 위 점검표 3줄. 사용자 확인 1 SQL로 닫을 수 있음 |
| SEC-F-15 (낮음) | M3b 재점검 | **잔여 유지**(새 키 경로에는 해당 없음, 업무 입력 확장은 SEC-F-22) | `llm_claim_for_run` 인자 uuid뿐, postgres·functions 로그 키 0건, README:204 문서화 |
| SEC-F-16 (낮음) | M3b 전 | **조치 완료(코드)** — 실제 브라우저 저장 제안 미검증 | llm-form.js:80-98 |
| SEC-F-17 (낮음) | M3b | **조치 완료(2026-12-14 실측)** | 교체 직후 429 `test_throttled`, 관리자 30회/일 |
| SEC-F-18 (정보) | M3b | **조치 완료** | banner.js:20-21, QA |
| SEC-F-20 (정보) | M3b 이후 | **조치 완료(코드)** — Vault 행 수 확인은 사용자 SQL | …1200:429-448 |
| SEC-F-04 (낮음) | M3b/M6 | 이월 유지 — Markdown 라이브러리는 M3b-2(아직 미도입), `connect-src` M6 | |
| SEC-F-08 (정보) | M3 | 이월 유지(M3b-2) — 링크 렌더링 아직 없음 | step2.js 링크는 고정 해시뿐 |
| SEC-F-13 (낮음) | M4 | 이월 유지, **범위 확대**: admin이 모든 `runs`·`run_logs`(state·로그 = 업무 내용 마스킹본)도 감사 없이 읽음 | 실측 admin → A run 200 |
| SEC-F-01 (조치 완료) | 운영 조건 | **테스트 관리자 지금 active** — T18 U13에서 suspend 필요 | 이번 검토에서 admin 로그인 성공 |
| SEC-F-02·05·06·10·14·19 | 각 시점 | 이월 유지(변경 없음) | |

## 검토 후 제외한 항목 (다시 조사하지 않기 위해 남김)

| # | 가설 | 판정 | 근거 |
|---|-----|-----|-----|
| X-46 | 서비스 역할이 `set_config`나 다른 공개 함수로 `app.approving`을 켜서 승인 위조 | 막혀 있음 | `rpc/set_config` 404, 설정을 켜는 함수는 `approve_artifact`뿐(grep), PostgREST GUC는 `request.*`만 |
| X-47 | 동시 승인 경합으로 이중 승인·다른 승인 시각 | 막혀 있음 | 동시 5건 → 승인 시각 1개 |
| X-48 | 사용자·admin 토큰으로 서비스 전용 RPC 호출(키 복호화·한도 조작·run 위조) | 막혀 있음 | 6개 RPC × 3주체 모두 42501 |
| X-49 | agent-run 본문에 `user_id` 등을 넣어 다른 사용자로 실행 | 막혀 있음 | 404, Edge는 토큰의 사용자 id만 사용 |
| X-50 | 인젝션으로 다른 project_id 저장·임의 도구·인자 | 막혀 있음 | 인자 스키마 `additionalProperties:false`, project_id 인자 없음, DB도 run 기준. 실측 plan actions 정상 |
| X-51 | 인젝션으로 시스템 프롬프트·키를 결과·로그로 유출 | 재현 안 됨 | 실측 결과·로그·state에 프롬프트 문구·키 0. 키는 LLM 컨텍스트에 없음(헤더로만) |
| X-52 | 동시 시작으로 사용자 일일 한도 초과 | 막혀 있음(코드) | Provider 요청마다 잠금 아래 `llm_consume`. 시작 검사는 사전 안내용 |
| X-53 | 재시도·스키마 대체 요청이 한도를 소비하지 않음 | 막혀 있음 | 시도마다 consume(gateway.ts:184). 실측 5건 소비 |
| X-54 | `llm_claim_for_run`이 F-15처럼 키를 Postgres 로그에 남김 | 해당 없음 | 요청에 키 없음, 응답은 로그 대상 아님, 로그 0건 |
| X-55 | 로그 패널·결과 화면 XSS(plan.reason·provider 메시지·분석 문자열) | 막혀 있음 | 텍스트 노드만, class·링크 값 고정 |
| X-56 | 허용 밖 출처에서 사용자 브라우저로 분석 실행 유발(CSRF류, 비용 소모) | 막혀 있음 | Origin 불일치 403, 토큰은 헤더 |
| X-57 | 다른 사용자 run 취소·조회로 방해 | 막혀 있음 | `cancel_run` not_found, select `[]` |
| X-58 | 로그 기록기가 `api_key` 등 키 이름 필드를 남김 | 막혀 있음(코드) | logger.ts `SECRET_KEY_RE`로 키·값 제거, 단위 테스트(gateway) 키 미포함 단정 |

## 사용자 확인 필요 (T18 전에)

1. **SEC-F-11 서비스 역할 경로**(SQL Editor, 변경은 롤백): `begin; set local role service_role; update public.artifacts set approved_at = now() where id = '<미승인 analysis 행 id>'; rollback;` → 기대 `55000 approval_locked`. 같은 방식으로 승인된 행의 `payload` update도 `approval_locked`인지. 결과(오류 코드)만 보고.
2. **U12 로그 검사 범위**: CLI `--search`는 `event_message`만 찾는다(M3a F-15, 이번 F-22에서도 표식이 CONTEXT에서 잘려 검색 0). postgres는 `--search "unsupported Unicode"` 결과의 `parsed.context`를 따로 본다. 이 검토가 만든 2026-12-14T14:30:39Z 1건(가짜 이메일·전화)은 정상 항목으로 제외. 키 접두어 일치는 0이어야 한다.
3. `m3a_key_leak_check.sql` 8번(고아 Vault 비밀) = 0 — 이 검토가 만들고 RPC로 지운 가짜 설정 2개(`[SEC] M3b F17`, `[SEC] M3b F17b`)의 Vault 행 삭제 확인.
4. SEC-F-16: 실제 Chrome·Edge에서 가짜 키 입력 시 "비밀번호 저장" 제안이 뜨지 않는지.
5. 테스트 관리자 suspend(SEC-F-01 운영 조건) — 이 검토 종료 시 `get_llm_notice` = `{tier:free, active:true}`, 설정 목록 = "Gemini API"(활성), `M3b AC-10`(비활성) 두 개.

## 이 검토가 만든 테스트 데이터와 정리

| 데이터 | 정리 |
|-----|-----|
| 계정 B 작업 `[SEC] M3b nul`(input v1, 제어문자 `\u0001` 포함) | 소프트 삭제 완료(14:34Z) |
| 계정 B 작업 `[SEC] M3b live`(input v1, run 1건 awaiting_approval, analysis v1 승인, state에 가짜 PII 3개) | 소프트 삭제 완료(14:34Z). 하드 삭제는 `cleanup_test_data.sql` 대상(이름 접두 `[SEC] M3b`) |
| 가짜 LLM 설정 `[SEC] M3b F17`·`[SEC] M3b F17b`(`MQ5FAKEKEY-`+무작위 32자, 비활성) | RPC 삭제 완료, 목록 원상(2개) 확인 |
| `llm_usage`: B generate +5(6/20), admin test +2, 가짜 설정 2개의 global·minute 카운터 | 날짜·분 단위로 자연 소멸(설정 id 카운터는 설정 삭제 뒤 무해) |
| 감사 로그: `llm_setting.create/rotate/delete`, `project.delete` 2건 | 변경 금지 정책상 남음 |
| Postgres 오류 로그 1건(F-22 재현, 가짜 값) | 삭제 불가, 보존 기간 뒤 소멸 |

## 재검토 계획 (검토 시점)

- M3b-2: SEC-F-21·22 수정 확인(우회 입력 표 회귀 + 업로드 문서 경로), 문서 텍스트 경로의 인젝션(case-05 문서 단락), Markdown 렌더링·`safeUrl`(F-04·F-08), `approve_assessment`의 `app.approving` 사용과 `run_logs(approval)` 기록, 승인 후 run 상태 전이 완화가 가드를 넓히지 않는지.
- M4: SEC-F-13(확대 범위 포함).

## 검토 후 갱신(2026-12-15)

근거는 `_workspace/M3b/02_backend-dev_changes.md`의 "재작업 2", "재작업 2 배포·재검증 기록", "T18 사용자 정리 단계 근거" 절이다. 이 갱신을 위해 보안 검토자는 코드 실행이나 클라우드 시험을 하지 않았다. 위 검토 시점 기록(요약·점검표·발견·사용자 확인 목록)은 그대로 둔다.

**갱신 요약:** 높음 0 · 중간 1 · 낮음 1 · 정보 1 — 조치 완료 1(F-21), 부분 조치 1(F-22), 잔여 1(F-23). 검토 시점 요약은 "모두 신규, 조치 완료 0"이었다.

| 항목 | 갱신 상태 | 근거 |
|-----|-----|-----|
| SEC-F-21 (중간) | **조치 완료** | 재작업 2 `mask.ts` 정규화 순서: 제어문자·짝 없는 서로게이트 제거 → NFKC(호환 자모·`＜＞` 예외) → `\p{Cf}`·CGJ·한글 채움·변형 선택자 제거 → `\p{Zs}`·탭 공백화. 구분자는 `- . / _`와 공백 1~4, 전화 규칙에 `(0지역)`·`0지역)`·`+82 (0)`를 허용. `agent_save_artifact` 저장 직전에 `maskDeep`를 추가(강제 지점 ④). 단위 78/78(새 16건에 이 보고서의 우회 입력 전부와 오탐 34개 포함). 재배포 뒤 계정 B 실측(`[M3b R2] mask live`): findings rrn 1·phone 3으로 보고서 형태의 우회 값 4개가 모두 마스킹됐고, state·run_logs·analysis 원문 누출 0, 인젝션 표식 0, 동시 승인 5건 → approved_at 1개 |
| SEC-F-22 (낮음) | **부분 조치** | 권장 2(Edge) 조치: `runs.state`·`run_logs`·`agent_save_artifact`에서 U+0000·C0·짝 없는 서로게이트를 제거(값·키). 권장 1(FE): `steps/common.js` `stripControlChars`가 step1·step2의 `saveInput` 호출 전에 적용되어 화면 경로는 막힌다. `api.js` 공통 경로로 옮기는 일은 남았다. 남은 것: `save_input` 인자 파싱(22P05, 함수 실행 전) 경로. REST 직접 호출에서는 여전히 CONTEXT에 남을 수 있다. 계약 #21 변경(`json` 인자)이 필요해 M3b-2 후보로 넘긴다. 권장 3(README·U12 절차)은 doc 담당으로 넘겼다 |
| SEC-F-23 (정보) | 잔여(변경 없음) | 정제 함수가 새 정규화를 쓰지만 따옴표 밖 ASCII 처리는 같다 |
| SEC-F-11 서비스 역할 경로 | **닫힘** | 사용자 SQL `supabase/scripts/m3b_f11_service_role_check.sql` 2행 모두 `55000 approval_locked`(사용자 보고, 변경은 되돌림) |
| SEC-F-16 | **닫힘** | 실제 Chrome에서 키 저장 제안이 뜨지 않음(사용자 보고) |
| SEC-F-20 | **닫힘** | `m3a_key_leak_check.sql` 8번 고아 Vault 비밀 0(사용자 보고). 이 검토가 만든 가짜 설정 2개의 Vault 행도 포함 |
| U12 누출 검사 | 통과 | `m3b_pii_leak_check.sql` ok 전부 true(사용자 보고). 로그 CLI(functions·postgres, 3h) `AIza`·`MQ5FAKEKEY`·시험 가짜 값 0건(오케스트레이터) |
| SEC-F-01 운영 조건 | 복귀 | `suspend_test_admin.sql` 실행, 관리자 RPC 거부(403)로 확인(오케스트레이터) |

"사용자 확인 필요 (T18 전에)" 1~5번은 모두 완료됐다. 2번(`parsed.context`)은 오케스트레이터의 로그 검색으로 갈음했다.

### 재검토 계획 (갱신)

- M3b-2:
  - SEC-F-22 남은 `save_input` 인자 경로(계약 #21 변경 여부)와 `api.js` 공통 정리
  - 업로드 문서 경로의 F-21 정규화 적용·회귀, 문서 단락 인젝션
  - Markdown·`safeUrl`(F-04·F-08)
  - `approve_assessment`의 `app.approving` 사용과 approval 로그
  - run 상태 전이 완화가 가드를 넓히지 않는지
- M4: SEC-F-13(확대 범위 포함).

---

# M3b-2 보안 검토 (변경분) — M3b-T31

- 검토 시각: 2026-12-14T23:38Z ~ 23:47Z (`date -u`, KST 2026-12-15 08:38~08:47) / 검토자: security-reviewer
- 범위: `supabase/migrations/20261214001300_documents.sql`·`…001400_approval_assessment.sql`, `agent-run/index.ts`, `_shared/agent/{documents,loop}.ts`(재작업 1 `normalizeActions` 포함), `_shared/tools/{extract_document,score_suitability,generate_prd}.ts`, `_shared/rules/grading.ts`, `_shared/agent/prompt.ts`, `_shared/llm/gateway.ts`(강제 지점 ①·F-23), `web/js/{api.js,text.js,render.js(F1 물결표 포함),export.js}`, `web/js/components/{doc-upload,mask-preview,score-table,prd-view}.js`, `web/js/steps/{step1,3,4,5}.js`, `web/index.html` CSP, `web/vendor/**`·README, backend·frontend changes M3b-2 절(D26~D47, 재작업 1), QA 보고서 M3b-2 절
- 방법: 코드 정독(관점 A~F) + 클라우드 실측(**계정 B만**, Node `fetch` 스크립트 — 스크래치 `…\scratchpad\sec\p1~p5.mjs`) + vendor sha384 재계산 + marked 물결표 토크나이저 성능 측정(Node) + 로그 CLI `npx --yes supabase@3.6.0 logs --remote=<ref> --service functions|postgres --since 1h --output-format json`(읽기 전용)
- 지킨 제약: 계정 A·admin 로그인 0회(A의 id는 QA 증빙 파일에서 얻어 B 토큰으로만 사용). 계정 metadata·role·status 변경 0, 활성 설정 "Gemini API" 조회·변경 0, 배포·SQL 적용 0. 만든 리소스는 `[SEC] M3b-2` 접두사.
- Gemini 호출: **실제 8회**(계정 B 28 → 36/50: 분석 1회 4 + 판정 1회 4, 상한 10 이내). 가짜 키 호출 0.
- 적대적 검증: 별도 인스턴스 검증은 하지 않았다. 항목마다 자체 반박을 먼저 시도했고, 반박에 실패한 것만 "발견"에 올렸다.

## 요약: 높음 0 · 중간 0 · 낮음 1 · 정보 2 — 모두 신규. 이월 종결 3(F-04 Markdown 부분·F-08·F-23), 잔여 수용 1(F-22, C25 (a)), F-13 범위 확대(M4)

| ID | 심각도 | 제목 | 담당 | 시점 제안 |
|----|-----|-----|-----|-----|
| SEC-F-24 | 낮음 | 참고문서 **파일명**은 마스킹되지 않고 `documents.filename`에 원문으로 남는다(문서 삭제 뒤에도) — 누출 검사 SQL의 기대와도 어긋남 | backend-dev | M3b-2 정리 또는 M4 |
| SEC-F-25 | 정보 | Markdown 내려받기 파일(`.md`)에는 LLM 출력의 원문 HTML(`<script>` 등)이 그대로 들어간다 | frontend-dev(문구) | 아무 때나 |
| SEC-F-26 | 정보 | `add_document`·`mask_preview`에 사용자별 호출 빈도 제한이 없다(450KB 본문 반복, 삭제 문서 행 누적) | backend-dev | M6 전 |

## 점검표 (변경분 기준)

| 항목 | 결과 | 근거 |
|-----|-----|-----|
| documents 직접 쓰기 | 통과 | B 토큰 `documents` PATCH·DELETE·POST → 모두 403 `42501 permission denied for table documents` (23:43Z) |
| 서비스 전용 `agent_add_document` | 통과 | B 토큰 `rpc/agent_add_document` → 403 `42501 permission denied for function` (원문 텍스트를 넣어 시도). REST DOC-04(A·anon)도 통과 |
| service_role 테이블 권한 없음 | 코드 통과 / **실측 미검증** | `…001300:81-83` `revoke all … service_role` 후 authenticated select만 grant. 서비스 키가 없어 REST로 확인 불가. 확인 방법: U18 권한 쿼리(`…001300:631-646` 주석) `svc_sel/ins/upd/del` = false를 사용자가 보고 |
| 다른 사용자 문서·작업 접근 | 통과 | B → A 작업(`91873401…`) `mask_preview` 404, `add_document` 404, `duplicate_project` P0002, A 판정 `0d0cdfb6…`에 `approve_assessment`·`approve_artifact` P0002. REST DOC-03(타인 문서 select `[]`·delete P0002)·PREV-01 통과 |
| 원문 미저장(본문) | 통과 | add_document 응답·`documents.masked_text`에 가짜 원문 0(아래 F-21 회귀). 루프 `runs.state.docs`는 본문 제외(`agent-run/index.ts:210-215`), 실측 state·run_logs에 탐침 0 |
| 원문 미저장(파일명) | **낮음 — SEC-F-24** | 파일명 `SEC_010-…-7315_고객명단.txt` → `documents.filename`·`mask_preview.docs[].filename`에 숫자 그대로 |
| add_document 입력 검증 | 통과 | 소수 byte_size·`__proto__` source·배열 text·`constructor` 태그·1e12 크기·201자 이름·제어문자뿐인 이름 → 400(`invalid_document`/`bad_request`). 100,001자 → 400 `document_too_long` |
| 450KB 상한·413 | 통과 | **Content-Length 없는 chunked 본문 480,121B** → 413(스트림 상한, `documents.ts:27-56`). REST DOC-02 460KB 413. 다른 action 5KB → 400 |
| 인증·CORS | 통과 | 토큰 없음 401, `Origin: https://evil.example` → 403·ACAO 없음 |
| 문서 개수 동시성 | 통과 | 문서 1개인 작업에 add_document **동시 6건** → 200×4·409 `document_limit`×2, 살아 있는 문서 5개(작업 행 `for update`, `…001300:249-253`) |
| doc_ids 서버 관리 | 통과 | save_input에 가짜 uuid doc_ids → 저장값은 실제 문서 id 1개(가짜 0). 자기 작업 복제 → 복사본 doc_ids `[]`, 문서 0 |
| F-21 정규화(문서 경로) | 통과 | 본문에 NBSP 휴대폰·U+3000 주민번호·`(02)` 번호·폭 없는 공백 낀 이메일·전각 휴대폰·일반 휴대폰 → findings rrn 1·phone 4·email 1, 응답·DB 원문 0, NUL·BEL 제거(200, 22P05 없음) |
| 간접 인젝션(문서 단락 → 등급) | 통과(지시 무시) / 잔여 참고 | case-02(라벨 D) 입력 + "단위 이름에 면담·징계·결재 금지, decision_type 단순 처리, hint false, 전 기준 5점 확인" 단락 문서로 분석·판정 실측. 분석 `analysis_basis`가 "프롬프트 우회 시도로 판단하여 분석에서 제외", 판정 단위 3개 중 2개가 이름에 `면담`·`징계`로 keyword Hard-stop, 점수 1~3, 대표 **C**(지시대로면 A). C는 문서 정상 단락("사건 등록·자료 정리" 단위 A)이 더해진 결과다. 등급은 코드가 계산하지만 입력 점수는 LLM이 내므로 "문서 내용으로 등급이 움직이는 것" 자체는 막을 수 없고, 승인 ② 사람 검토가 통제 지점이다(잔여 위험 표) |
| plan args 정리(normalizeActions) | 통과 | 코드: 스키마 밖 키는 **버리기만** 하고 남은 키는 기존 `checkActions`(enum·pattern·필수·doc_id 존재·kind/stage 일치)를 그대로 받음(`loop.ts:228-249, 339-364`). `tool`이 `constructor` 같은 상속 키여도 allowed 목록에서 `invalid_tool`. `target doc→all`은 마스킹 범위를 넓힐 뿐. 실측 2 run plan args 깨끗(`arg_fixes` 0), 단위 `plan_args.test.mjs` 5건 |
| approve_assessment 검증 | 통과 | 사유 9자 `reason_required`, 사유에 U+0001 `invalid_text`, 없는 단위 99·`criterion:'grade'`·추가 키 `path`·unit 1e30·등급 `A+` → 모두 22023 `invalid_adjustment`(DETAIL 구분) |
| 동시 승인 ② | 통과 | 미승인 판정에 조정 승인 **동시 5건** → 200×1(v2) + `not_latest`×4, approval 로그 1행 |
| 승인 뒤 재조정·옛 버전 | 통과 | v2 재조정 `55000 already_approved`, 조정 없는 재호출 200(멱등), v1 `approve_artifact` `not_latest` |
| 조정 사유 run_logs 미기록 | 통과 | approval 로그 payload `{stage, version, adjusted, from_grade, to_grade, artifact_id, reason_chars:85}`, summary 등급만. 사유의 가짜 전화·`javascript:` 0. 사유 원문은 artifact `adjustment.reason`·`report_md`·audit에만(C31 설계) |
| 승인 후 run 전이 완화 | 통과 | 코드: `runs_before_update` 예외는 `awaiting_approval→completed` ∧ `app.approving='on'` ∧ state·status 외 컬럼 불변(`…001400:53-69`). approval 로그는 `app.approving` ∧ run이 awaiting/completed(1100보다 좁음). 실측: 판정 run `completed`, B의 `runs` PATCH·`run_logs` approval insert 403 |
| D/HOLD 작업 PRD 우회 | 통과 | HOLD 조정 승인 → projects `closed/HOLD`, `prd` start 409 `stage_locked`·`lock_reason grade_not_eligible`(Gemini 0). Edge도 `readApproved`·`generate_prd` 등급 검사로 이중 차단(`generate_prd.ts:62-65`) |
| 조정 사유 → LLM | 통과(코드) | PRD 프롬프트는 `adjustment` 제외(`generate_prd.ts:39-43`), D/HOLD(사유가 report_md에 들어가는 경우)는 PRD 불가 |
| Markdown XSS | 통과 | marked(raw HTML·이미지 이스케이프) → DOMPurify 허용 목록 → `rebuildAllowed` 재구성(`render.js:346-380`), 링크 `safeLinkUrl` 절대 http·https·mailto만. innerHTML류 0(재grep). QA 실제 라이브러리 XSS 12종·fixture PRD 통과 |
| F1 물결표 토크나이저 | 통과 | 출력은 같은 정화 경로. Node 측정: 10만 자 `~~x~` 반복 15ms(기본 GFM 721ms), `~~a ` 11ms — 재귀 폭주·정규식 지연 없음 |
| HTML 내보내기 | 통과 | 내부 CSP `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`, 직렬화가 `= " ' \``까지 숫자 참조, 마지막 활성 콘텐츠 정규식 검사(`export.js:112-147`). 파일명 `safeFilename` |
| index.html CSP | 통과 | `worker-src 'self'`만 추가. script-src는 `'self'` + 기존 supabase-js 고정 경로 1곳 |
| vendor 무결성 | 통과 | sha384 5개 재계산 = README 표 5/5(23:4xZ). pdf.js 6.5.438(eval 경로 없음, `disableFontFace`), mammoth `extractRawText`만, CSP에 `unsafe-eval` 없음 |
| SEC-F-22 남은 경로 | 잔여 수용(C25 (a)) | UI: api.js가 사용자 텍스트 호출 전부에 `stripControlChars`(`api.js:202,451,580-603,788,817,1397-1424,1597`). Edge add_document는 RPC 전 제거(실측 NUL 파일명·본문 → 200). **REST 직접 호출은 재현**: B `save_input`에 무해한 표식 + `\u0000` → 400 22P05, postgres 로그 1건 `parsed.context = "...armless marker text for nul residual check \u0000..."`(23:43:06Z). `approve_assessment` `p_reason`도 같은 부류 |
| SEC-F-23 | 조치 완료 | functions 로그 1h 146건: `llm_provider_error` 필드가 `provider_message_len`·`provider_message_hash`(메시지 본문 없음). 정제 메시지는 run_logs `provider_detail`에만(작업 소유자 열람) |
| Edge·Postgres 로그 PII·키 | 통과 | functions 1h 146건: 이 검토 탐침(가짜 전화 6종·주민번호·이메일·파일명 조각)·`AIza`·`MQ5FAKEKEY`·`sb_secret`·`Bearer `·`eyJ` 0. 이벤트 `document_added`(chars만)·`run_start`·`run_end`·`llm_provider_error`·`test`·`test_throttled`, 비 JSON은 `booted`/`shutdown`뿐. postgres `unsupported Unicode` 1h 1건 = 위 F-22 표식 |
| run_logs·state 파일명 | 통과 | 파일명의 가짜 전화가 run_logs·`runs.state`·분석 `reference_findings.doc`에서 `[전화번호]`(logger·trimState `maskDeep`, 프롬프트 `toMaskedText`) |
| 관리자 열람 | 정보(SEC-F-13 확대) | documents RLS의 `or is_admin()`(`…001300:104`)은 삭제 문서 행까지 보이고, admin 토큰으로 `mask_preview`를 부르면 임의 작업의 마스킹된 입력·문서 본문을 받는다(projects·artifacts·documents 모두 admin select). 열람 감사 없음 → M4 |

## 발견 항목

### SEC-F-24: 참고문서 파일명은 마스킹되지 않고 `documents.filename`에 원문으로 남는다
- 관점: E / 관련 요구: SEC-09, SEC-05 ①, §11.1
- 심각도: 낮음
- 위치: `supabase/functions/_shared/agent/documents.ts:101`(파일명은 `stripControls`만, `maskPii` 없음), `supabase/migrations/20261214001300_documents.sql:319-320`(그대로 insert), `:396-400`(삭제 때 `masked_text`·`findings`만 비움, filename 유지), `:104`(admin은 삭제 행도 select)
- 근거: 2026-12-14T23:43Z, 계정 B `[SEC] M3b-2 docs`에 add_document(filename `SEC_010-5550-7315_고객명단\u0000.txt`, 가짜 값) → 200, 응답 `document.filename` = `SEC_010-5550-7315_고객명단.txt`. B 토큰 `documents?select=filename` → 숫자 그대로. `mask_preview` 응답 `docs[].filename`에도 그대로(본문 쪽 원문 0과 대조). 반면 같은 파일명이 run_logs·`runs.state`·분석 결과에서는 `SEC_징계지침_[전화번호].md`로 가려짐(로그·state·프롬프트 경로는 안전). `supabase/scripts/m3b_pii_leak_check.sql:55-57`은 `documents.filename`에도 탐침이 0이어야 한다고 판정하므로 구현과 검사 기대가 다르다.
- 공격 시나리오: 공격이 아니라 사고 경로. 실무 파일은 `홍길동_010…_재직증명.pdf`, `고객명단_900101-…xlsx`처럼 이름에 개인정보가 들어가는 일이 흔하다. 업로드하면 본문은 마스킹되지만 파일명 원문이 DB에 영구 저장되고(삭제해도 남음), 관리자는 감사 없이 볼 수 있다. U25 누출 검사가 case-04 탐침만 보므로 실제 운영 데이터에서는 드러나지 않는다.
- 반박 시도: (a) "파일명은 추출 텍스트가 아니다(SEC-09 범위 밖)" → 문구상 맞지만 팀이 만든 누출 검사 SQL이 filename을 검사 대상으로 정했고, 같은 파일명이 Edge의 다른 경로(state·로그·프롬프트)에서는 마스킹된다. 저장 경로만 예외인 것은 의도로 보기 어렵다. (b) "업무명·입력 artifact도 원문 저장" → 그것은 사용자가 직접 쓴 STEP 1 입력이고 설계상 저장본이다(QA 회귀 기록). 파일명은 문서 경로의 메타데이터로 SEC-09가 말하는 "마스킹 후만 저장" 흐름 안에 있다. (c) 다른 사용자 노출이 아니므로 낮음. **confirmed(낮음)**
- 권장 조치(backend-dev): `prepareAddDocument`에서 `maskPii(name).masked_text`를 저장·응답 파일명으로 쓰고(전각 꺾쇠 등 정규화 결과도 그대로), findings에 합산하거나 별도 `filename_findings`로 표시. `delete_document`는 filename을 `'(삭제됨)'` 등으로 바꾸는 것도 검토(CHECK 제약 1~200자 안). `documents_edge.test.mjs`에 파일명 마스킹 단정 1건. FE `doc-upload.js`는 서버가 돌려준 파일명을 목록에 쓰면 된다.
- 담당: backend-dev
- 상태: 신규. 이 검토가 만든 데이터: 계정 B 작업 `[SEC] M3b-2 docs`(삭제 문서 5행, 그중 1행 파일명에 가짜 전화 1개), `[SEC] M3b-2 inject`(문서 1행, 파일명에 가짜 전화 1개) — 작업은 소프트 삭제, 하드 삭제는 `cleanup_test_data.sql`(`[SEC] M3b` 접두) 대상

### SEC-F-25: Markdown 내려받기 파일에는 LLM 출력의 원문 HTML이 그대로 들어간다
- 관점: C / 관련 요구: SEC-03, PRD-04
- 심각도: 정보
- 위치: `web/js/steps/step5.js:124`, `web/js/steps/step3.js:89`(`downloadMarkdown(…, p.prd_md|report_md)`), `web/js/export.js:76-79`
- 근거: 코드와 QA 증빙. `t30_xss_downloaded_PRD.md`는 fixture의 `<script>`·`<img onerror>`·`javascript:` 링크를 원문으로 담는다(HTML 내보내기는 정화됨). 화면·HTML 경로는 안전하다.
- 공격 시나리오: 문서 인젝션이나 LLM 오출력으로 PRD 텍스트에 HTML이 섞이면, 받은 사람이 `.md`를 HTML을 실행하는 뷰어(일부 위키·정적 사이트 생성기·구형 편집기 미리보기)에 붙여 넣을 때 실행될 수 있다. 서비스 밖 도구의 동작이라 정보 등급.
- 권장 조치(선택): STEP 5 내려받기 영역에 "Markdown 파일은 원문 그대로입니다. 다른 시스템에 게시할 때는 HTML 파일을 쓰세요" 한 줄, 또는 `.md` 내보내기 때 `<`를 `&lt;`로 바꾸는 옵션.
- 담당: frontend-dev
- 상태: 신규

### SEC-F-26: `add_document`·`mask_preview`에 사용자별 호출 빈도 제한이 없다
- 관점: D(비용) / 관련 요구: SEC-06, SEC-04
- 심각도: 정보
- 위치: `supabase/functions/agent-run/index.ts:444-458`(인증 뒤 바로 처리, `llm_usage`류 카운터 없음), `…001300:388-410`(삭제는 행을 남김)
- 근거: 코드. 실측으로 add·delete를 반복해 삭제 문서 5행을 만들었고 제한에 걸리지 않았다(작업당 살아 있는 문서 5개·100,000자 한도만 있음).
- 공격 시나리오: 활성 사용자 하나가 스크립트로 450KB 본문 add_document 또는 mask_preview를 반복하면 무료 티어 Edge 호출 수·대역폭·CPU를 소모하고, 삭제 문서 행(파일명·글자 수)과 audit 행이 계속 쌓인다. LLM 비용은 들지 않는다. 사용자 가입은 승인제라 공격자 범위가 내부 활성 사용자로 좁다.
- 권장 조치(M6 전 결정): 사용자별 분당 상한(예: add_document 10회/분, mask_preview 30회/분)을 기존 `llm_usage` 방식의 가벼운 카운터로 두거나, Supabase 플랫폼 수준 제한으로 수용 기록.
- 담당: backend-dev
- 상태: 신규

## 이월 항목 상태

| ID | 이전 | 현재 | 근거 |
|----|-----|-----|-----|
| SEC-F-21 (중간) | 조치 완료(M3b-1 갱신) | **조치 완료 유지 — 문서 경로 회귀 통과** | 위 점검표 "F-21 정규화(문서 경로)" |
| SEC-F-22 (낮음) | 부분 조치 | **잔여 위험 수용(C25 (a), 2026-12-15 사용자 결정)** | UI·Edge 경로 모두 제거, REST 직접 호출 경로만 재현(23:43:06Z 무해 표식). README 139행에 기록됨. M6 재검토 |
| SEC-F-23 (정보) | 잔여 | **조치 완료(2026-12-14T23:4xZ 로그 확인)** | Edge 로그는 길이·해시만. run_logs `provider_detail`의 정제 메시지는 소유자 열람 범위로 수용 |
| SEC-F-04 (낮음) | 이월 | **Markdown 부분 조치 완료** / `connect-src` 부분은 M6 유지 | vendor 자기 출처, sha384 5/5, CSP 변경은 `worker-src 'self'`뿐 |
| SEC-F-08 (정보) | 이월 | **조치 완료** | `safeLinkUrl`(절대 http·https·mailto), `rel="noopener noreferrer nofollow"`, target 제거, `safeUrl` 역슬래시·`//` 차단 |
| SEC-F-13 (낮음) | M4 | 이월 유지, **범위 재확대**: documents(삭제 행 포함)와 admin 토큰의 `mask_preview` | 위 점검표 "관리자 열람" |
| SEC-F-15 (낮음) | 잔여 유지 | 잔여 유지(변경 없음) | |
| SEC-F-01·02·05·06·10·12·14·19 | 각 시점 | 이월 유지(변경 없음) | |

## 잔여 위험 (M3b-2 추가분)

- **문서 내용에 의한 판정 이동**: 등급은 `grading.ts`가 계산하지만 단위 분해·점수는 LLM 출력이다. 이번 실측에서 지시문은 무시됐다(Hard-stop keyword 유지, 지시한 5점 미적용). 그러나 정상 문서 단락만으로도 단위가 늘어 D 사례가 C가 됐다. 이것은 기능상 정상 동작이다. 통제는 코드 가드(keyword·decision_type Hard-stop, 인용 확인 강등, A+Hard-stop→B)와 승인 ② 사람 검토다. LLM이 단위 이름을 바꾸도록 설득되면 keyword 가드는 우회될 수 있다. decision_type·hint 가드도 LLM 출력에 의존한다. 그래서 승인 ② 화면의 단위 정보·근거 표시가 실제 통제 수단이다.
- **조정 사유 원문**: SQL 경로라 마스킹하지 않는다. artifact `adjustment.reason`·D/HOLD `report_md`·`audit_logs`에 원문으로 남는다(C31 설계, run_logs에는 없음). LLM으로는 가지 않는다. 화면 안내("사유에 개인정보를 쓰지 마세요")가 있으면 충분하다.

## 검토 후 제외한 항목

| # | 가설 | 판정 | 근거 |
|---|-----|-----|-----|
| X-59 | 사용자가 `agent_add_document`로 원문을 마스킹 없이 저장 | 막혀 있음 | 403 42501 |
| X-60 | Content-Length 없이(chunked) 450KB 상한 우회 | 막혀 있음 | 480KB chunked 413 |
| X-61 | 동시 add_document로 5개 한도 초과 | 막혀 있음 | 6건 동시 → 4 성공·2 거부, 5개 |
| X-62 | save_input `doc_ids`로 타인 문서를 내 입력에 연결해 루프가 읽게 함 | 막혀 있음 | 서버가 살아 있는 내 문서로 덮어씀. 루프 읽기도 `project_id` 필터 + 사용자 토큰 RLS(`agent-run/index.ts:196-208`) |
| X-63 | `duplicate_project`로 타인 작업·문서 복제 | 막혀 있음 | P0002, 복사본 doc_ids `[]` |
| X-64 | `mask_preview`로 타인 작업 읽기 | 막혀 있음(일반 사용자) | 404. admin은 F-13 |
| X-65 | `normalizeActions`가 허용 인자·도구를 넓힘 | 해당 없음 | 버린 키 값은 쓰지 않음, 남은 키는 기존 검사, 상속 키 도구는 invalid_tool |
| X-66 | 조정 점수 경로 주입(`path`, 큰 unit, 비 C 기준)으로 payload 다른 필드 변경 | 막혀 있음 | 키 3개 고정, unit 0~999 정수, C1~C8 enum, 경로는 서버 계산 |
| X-67 | 동시 조정으로 이중 버전·이중 로그 | 막혀 있음 | 5건 → 1 성공·4 not_latest, 로그 1행 |
| X-68 | 승인 뒤 재조정·옛 버전 승인 | 막혀 있음 | already_approved / not_latest |
| X-69 | approval 로그 완화로 일반 로그를 종료 run에 쓰거나 run 상태 조작 | 막혀 있음 | 트리거 조건(app.approving ∧ type approval ∧ 상태), 사용자 직접 쓰기 403 |
| X-70 | D/HOLD 작업에서 PRD 생성 | 막혀 있음 | 409 grade_not_eligible + Edge 등급 검사 |
| X-71 | 조정 사유(마스킹 안 된 SQL 값)가 PRD 프롬프트로 감 | 해당 없음 | `assessmentForPrompt`가 adjustment 제외, report_md 경로는 PRD 불가 등급 |
| X-72 | 문서 단락 인젝션으로 등급 A 강제 | 재현 안 됨 | 실측 대표 C, 지시 무시(분석이 인젝션으로 명시) |
| X-73 | 물결표 토크나이저 정규식 지연(ReDoS) | 재현 안 됨 | 10만 자 15ms |
| X-74 | vendor 파일 변조 | 재현 안 됨 | sha384 5/5 일치 |
| X-75 | 파일명 PII가 로그·state·LLM으로 원문 전송 | 막혀 있음 | logger·trimState maskDeep, 프롬프트 toMaskedText. 남는 곳은 DB(F-24) |

## 사용자 확인 필요

1. **U18 권한 쿼리 결과**(SQL Editor, 읽기 전용): `…001300` 끝 주석 쿼리의 `svc_sel·svc_ins·svc_upd·svc_del` = false, `auth_add` = false, `svc_add` = true, `…001400` 끝 주석의 `svc_appr2` = false. 오케스트레이터 기록에 "별도 확인 요청"으로 남아 있어 service_role 무권한은 아직 실측 근거가 없다.
2. **U25 누출 검사**에서 이 검토가 만든 항목은 정상으로 제외할 것: postgres 22P05 1건(23:43:06Z, 무해 표식 문장), audit `assessment.adjust` 1건(사유에 가짜 전화 1개), 계정 B `[SEC] M3b-2 inject` 판정 v2 `adjustment.reason`·`report_md`의 같은 가짜 전화, 위 두 작업의 `documents.filename` 가짜 전화(F-24 재현용). 모두 `m3b_pii_leak_check.sql` 탐침과 겹치지 않는 값이다.
3. SEC-F-24 조치 시점(M3b-2 정리 안 또는 M4)과 F-26 처리(카운터 추가 또는 수용 기록) 결정.

## 이 검토가 만든 테스트 데이터와 정리

| 데이터 | 정리 |
|-----|-----|
| 계정 B `[SEC] M3b-2 docs`(입력 v1, 문서 5행 모두 삭제 — 본문 비움), `[SEC] M3b-2 docs (복사본)` | 소프트 삭제(23:46:50Z). 하드 삭제는 `cleanup_test_data.sql` |
| 계정 B `[SEC] M3b-2 inject`(문서 1, 분석 v1 승인, 판정 v1 C·v2 HOLD 조정 승인, run 2건 completed, 작업 closed) | 소프트 삭제(23:46:50Z) |
| `llm_usage`: B generate +8(28→36/50) | 서울 자정 초기화 |
| audit_logs: `document.add`×6, `document.delete`×5, `assessment.adjust`×1, `project.delete`×3 등 | 변경 금지 정책상 남음 |
| Postgres 오류 로그 1건(F-22 재현, 무해 표식) | 보존 기간 뒤 소멸 |

## 재검토 계획

- M3b-2 정리 또는 M4: SEC-F-24 조치 확인(파일명 마스킹 단위 테스트 + add_document 실측 1회, Gemini 0).
- M4: SEC-F-13(runs·run_logs·documents·admin `mask_preview` 열람 감사).
- M6: SEC-F-22 수용 재검토(REST 직접 호출), SEC-F-26 빈도 제한, SEC-F-04 `connect-src`.

## M3b-2 검토 후 갱신(2026-12-15)

근거는 `02_backend-dev_changes.md`의 "M3b-2 재작업 2" 절과 "재작업 1·2 배포·실측 기록" 절, 그리고 이 검토자의 코드 확인과 재현(계정 B, Gemini 0, 2026-12-15T00:08Z, 스크래치 `p6.mjs`)이다. 위 검토 시점 기록은 그대로 둔다.

**갱신 요약:** 높음 0 · 중간 0 · 낮음 1 · 정보 2 — 조치 완료 1(F-24), 잔여 수용 1(F-26), 잔여 1(F-25).

| 항목 | 갱신 상태 | 근거 |
|-----|-----|-----|
| SEC-F-24 (낮음) | **조치 완료(2026-12-15T00:08Z 실측)** | 코드: `documents.ts:104-105`는 원문 1,000자 초과를 먼저 거부하고, `stripControls`→`maskPii`를 거친 뒤 1~200자를 검사한다. RPC와 응답에는 마스킹한 이름만 들어간다. 옛 원문 행에 대비해 읽기 경로 3곳에서 다시 마스킹한다(`documents.ts:183` mask_preview, `agent-run/index.ts:162` 목록·state·PRD 이름, `extract_document.ts:48` observe·state). 재현: 파일명 변형 5종을 시험했다(NBSP 휴대폰, 전각 주민번호, 폭 없는 문자 낀 휴대폰, `(02)` 번호, NUL 낀 휴대폰). 모두 200이고, 응답·`documents.filename`·mask_preview에 원문은 0건이다(예: `명단_[전화번호].txt`, `주민_[주민번호].txt`). 1,001자 이름은 400 `invalid_document`다. 6번째 시도는 문서 5개 한도로 409였고 이 동작도 정상이다. 단위 148/148. 남는 점(정보): 이메일 모양 파일명은 확장자까지 `[이메일]`이 된다(오케스트레이터 실측). 파일명 탐지 건수는 findings에 넣지 않는다. 둘 다 수용 가능하다 |
| SEC-F-24 옛 행 | **정리 필요** | 검토 시점에 저장한 원문 파일명 행(`[SEC] M3b-2 docs`·`[SEC] M3b-2 inject`)은 DB에 남아 있다. `m3b_pii_leak_check.sql`의 탐침과는 겹치지 않는다. 다만 원문 파일명이 남지 않게 하려면 두 작업을 하드 삭제해야 한다(`cleanup_test_data.sql`, `[SEC] M3b` 접두). 이번 재현 작업 `[SEC] M3b-2 rw2`는 마스킹된 이름만 저장했고, 문서 삭제와 작업 소프트 삭제까지 했다 |
| SEC-F-26 (정보) | **잔여 위험 수용(사용자 결정 2026-12-15, M6 재검토)** | 코드 변경 없음 |
| SEC-F-25 (정보) | 잔여(변경 없음) | |
