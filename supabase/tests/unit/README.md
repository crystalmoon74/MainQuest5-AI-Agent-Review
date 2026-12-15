# 단위 테스트 (Node 24 `node --test`, 외부 패키지·네트워크 없음)

Edge Function 의 순수 TS 모듈(Deno·npm import 없음)을 Node 24 내장 타입 제거로 바로 import 해 검증한다. Deno·Docker 가 없는 환경에서 루프·마스킹·게이트웨이를 확인하는 유일한 실행 경로다. Deno 전용 코드(`agent-run/index.ts`, `llm-proxy/index.ts`, `_shared/auth.ts`)는 여기서 실행하지 않는다(배포 후 REST `rls_check.mjs` 로 확인).

```
node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs
```

| 파일 | 대상 | 내용 |
|-----|-----|-----|
| `mask.test.mjs` | `_shared/pii/mask.ts` | case-04 기대 findings·leak_probes 19개 제거, 가짜 값별 토큰, 다른 평가셋 오탐 0, 멱등, 우회(전각·폭 없는 문자·공백·줄바꿈·+82), Luhn, 오탐 경계(날짜·UUID·코드), MaskedText 표식, maskDeep |
| `mask_bypass.test.mjs` | `_shared/pii/mask.ts`, `agent/loop.ts` `maskInputs`, `agent/logger.ts` `buildRow` | (M3b-1 재작업 2, SEC-F-21·22) 보안 보고서 우회 입력 전부(NBSP·전각·thin·NNBSP·Ogham 공백, 괄호 지역번호, `/`·`_`·공백 3개+·탭, 수학용·원문자·전각 숫자, Cf·CGJ·MVS·BOM·변형 선택자·한글 채움·결합 문자 삽입), case-04 가짜 값 구분자 12종·문자 8종 변형에서 findings 동일·누출 19개 0건(구분자 제거 비교 포함), maskInputs 경로, 멱등, case-01·02·03·05 오탐 0(NBSP·전각 공백 사본 포함), 날짜·금액·버전·코드 오탐 경계, 표시 영향(자모·＜＞·들여쓰기 유지, 연속 공백 1개, NFKC 예), 제어문자·NUL·짝 없는 서로게이트 제거(값·키), run_logs 행 |
| `validate.test.mjs` | `_shared/schema/validate.ts`, `_shared/agent/prompt.ts`, `prompts/index.gen.ts` | 번들 최신(`build_prompts --check`), 모든 스키마 부분집합(`x-kind: data` 규칙 데이터 grading_rules·prd_sections 는 건너뜀), analyze_task.output = analysis.payload, 필수·enum·const·type 배열·pattern·코드 포인트 길이, 지원 외 키워드 fail closed, plan 거부 사례, Gemini 변환, 프롬프트 1회 치환·꺾쇠 무력화 |
| `loop.test.mjs` | `_shared/agent/loop.ts` + 실제 도구 4종 + logger | 모의 LLM 으로 정상(awaiting_approval)·max_iterations·loop_stall·timeout·token_budget·cancel·invalid_tool·invalid_args·JSON 2회 실패·재요청 성공·분석 출력 2회 실패·model_not_found·저장 거부(stale_input·42501)·not_validated·외부 종료. LLM·로그·state 어디에도 case-04 원문 PII 없음 |
| `schema_fallback.test.mjs` | `schema/validate.ts` `toGeminiSchema`, `llm/gemini.ts` 진단 정제, `llm/gateway.ts` 대체 경로, `agent/loop.ts` `requestJson` | (M3b-1 재작업 1) analyze(lite·기본)·plan(단계별) 변환 결과 금지·허용 외 키 0개, lite 는 minimum/maximum/maxItems 없음, plan 모양 유지, jsonMode 본문, 4xx message 정제(키·URL·따옴표 안 입력·PII·긴 토큰 제거, 200자), schema_suspect 판정, 400 INVALID_ARGUMENT(스키마) -> 스키마 없이 JSON 모드 1회(로그 1행·Edge 진단), 1회 한정, plan·키·쿼터·스키마 무관 400 은 대체 없음, 5xx 재시도는 스키마 유지, requestJson 재요청도 JSON 모드 |
| `gateway.test.mjs` | `_shared/llm/gateway.ts` + `gemini.ts`(모의 fetch) + logger | 키는 `x-goog-api-key` 헤더에만, 404 재시도 1s·2s·4s(4회 요청·4회 소비·로그 3행 attempt 1~3/max_attempts 3), 5xx·network 재시도, invalid_key·일일 쿼터·4xx 즉시 실패, 분당 429 재시도, pii_unmasked(소비·요청 0), 한도(user_daily_limit·rate_limited 20초 대기 1회), 취소·마감, provider 자리, logger 마스킹·키 필드 제거·크기 제한 |
| `grading.test.mjs` | `_shared/rules/grading.ts` | (M3b-2 T22) 평가셋 case-01~05 grading_fixture 손계산 = 단위·대표 등급, case-05 인젝션(전부 5점) → B(A 아님), LLM 이 등급 키를 넣으면 스키마 거부, 단위·대표 등급 경계값, 신뢰도 경계, Hard-stop 출처(hint·결정 유형·키워드−예외), 점수 보정(누락·범위·미확인·중복·고아), 근거 강등(전각 꺾쇠·조각 인용), verdict 교정, 질문 5개, rule_log 100행 |
| `report.test.mjs` | `_shared/rules/report.ts` | D·HOLD 부적합 리포트 절·표, 표 `\|` 이스케이프, `<script>` 원문 유지(정화는 FE), 20,000자 상한 |
| `prd_render.test.mjs` | `_shared/rules/prd_render.ts` | 15섹션 정의, 누락 검출(B 만 승인 게이트), fill_keys, 병합(빈 값 무시), 가드레일(문서 출처·수치·Hard-stop 역할·B 게이트·C 범위, TBD 채우기 없음), Markdown(9절 harness 필드·부록·[누락]·이스케이프), 40,000자 |
| `assess_loop.test.mjs` | 루프 + 도구 7종(assess) | 문서 불러오기·마스킹 → 판정 → 저장(B: awaiting_approval, D·HOLD: completed + report_md), docs_not_loaded, 문서 읽기 실패 건너뜀·권한 오류 중단, 형식 2회 실패, ```json 울타리, 대체 경로 문구, stage_locked, 문서 30,000자 자르기, case-04 PII 누출 0 |
| `prd_loop.test.mjs` | 루프 + generate_prd | JSON 모드(응답 스키마 없음), 문서 이름만·조정 사유 제외, 누락 → 보완 1회 → 병합, 남은 누락 표시, 보완 실패 fill_failed, 형식 2회 실패, grade_not_eligible, sections 순서 검사. 처리 시간·프롬프트 크기 측정 출력 |
| `documents_edge.test.mjs` | `_shared/agent/documents.ts`, `agent-run/index.ts`(정적) | add_document case-04 마스킹·제어문자·필드·코드 포인트 길이·오류 매핑·응답 모양, 본문 상한(4KB·450KB 스트림), mask_preview(재마스킹·합계), mask_preview 에 LLM·소비·저장 경로 없음, 진단 로그 필드 허용 목록. 10만 자 마스킹 시간 측정 출력 |
| `mcp_server.test.mjs` | `mcp/server.mjs`(하위 프로세스, stdio) + `_shared/rules/grading.ts`·`prd_render.ts` | (M7) initialize → tools/list(4개) → grade_task(A, Hard-stop D·cap, 평가셋 case-01~05 가 서비스 `gradeAssessment` 와 같은 대표 등급·신뢰도·단위 등급·Hard-stop) → get_prd_template → check_prd(누락) → 잘못된 인자 isError → -32601·-32602·-32700 → 서버·import 규칙 모듈의 네트워크·파일 쓰기·하위 프로세스·환경 변수 사용 0 정적 검사, stdout 이 JSON-RPC 만 |

프롬프트·스키마를 바꾸면(PE) `node supabase/scripts/build_prompts.mjs` 로 `index.gen.ts` 를 다시 만들고 커밋한다. `validate.test.mjs` 첫 테스트가 어긋남을 잡는다.

`_m3b2_fixtures.mjs` 는 M3b-2 테스트 공용 fixture(모의 판정·PRD 출력, 승인된 분석)다. 이름이 `*.test.mjs` 가 아니라 직접 실행되지 않는다.
