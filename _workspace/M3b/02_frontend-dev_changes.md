# M3b frontend-dev 변경 내역

## M3b-1 차수 1-1: T10(API 래퍼), T13(이월 프런트 보안 SEC-F-16·F-18)

목(mock) 응답 없음. `// TODO(mock)` 없음. 새 함수는 모두 계약(#21'·#43·#48·#49·#50)대로 짠 실제 supabase-js 호출이다. 백엔드(`agent-run`, `runs`·`run_logs`, `cancel_run`, `get_my_llm_usage`)가 아직 없어서 **실제 서버와 붙여 보지는 못했다**. 가짜 클라이언트로 Node에서 요청 형태와 오류 처리를 확인했다(아래 "확인").

### 변경 파일

| 파일 | 작업 | 내용 |
|---|---|---|
| `web/js/api.js` | T10 | ① `saveInput`에 선택 인자 `answers` 추가(#21'). ② `TOKEN_MESSAGES`(RPC 토큰)에 M3b 표 항목 추가: `stale_input`, `run_in_progress`, `pii_unmasked`, `document_limit`, `document_total_limit`, `document_too_long`, `invalid_text`, `reason_required`. `test_daily_limit`은 `LLM_TOKEN_MESSAGES`(llm-proxy)에 추가. ③ M3b 절 새로 만듦: `startRun`, `getLatestRun`, `getRun`, `listRunLogs`, `cancelRun`, `getMyLlmUsage` 그리고 도우미 `RUN_STAGES`, `RUN_TERMINAL`, `RUN_POLL_MS`(2000), `isRunTerminal`, `formatResetAt`, `limitMessage`, `runErrorMessage`, `RUN_TOKEN_MESSAGES` |
| `web/js/admin/llm-form.js` | T13 (SEC-F-16, C19) | API Key 칸을 `type="text"`로 바꾸고 CSSOM으로 `-webkit-text-security: disc`을 걸었다. 가림을 지원하지 않는 브라우저에서는 `password`로 되돌린다. 생성 폼과 키 교체 대화상자 모두 `<form>`을 `div role="form"`으로 바꾸고, 저장은 `type="button"` 클릭과 입력칸 Enter(한글 조합 중 Enter는 무시)로 처리한다. M3a의 "제출 즉시 칸 비움"·"닫을 때 비움" 로직은 그대로 두었다 |
| `web/js/components/banner.js` | T13 (SEC-F-18) | 배너를 처음부터 표시 상태(`hidden:false`, `data-notice=pending`)로 만든다. 숨김은 응답이 paid이거나 활성 설정이 없을 때만 한다 |
| `web/js/main.js` | T13 (SEC-F-18) | 주석만 바꿨다(시작 상태가 "표시"라는 설명). `applyNotice`와 `refreshNotice` 로직은 그대로다. 조회 실패·형태 이상·8초 시간 초과는 계속 `error`로 표시된다 |

### 호출 API와 기대 응답 (T11·T12·T25가 쓸 계약)

모든 함수는 `{ data, error }`를 돌려준다. 원문 오류는 콘솔에만 남기며 토큰·상태만 기록하고 본문은 남기지 않는다.

| 함수 | 호출 | 성공 data | error |
|---|---|---|---|
| `startRun(projectId, stage)` | `functions.invoke('agent-run', { body:{ action:'start', project_id, stage } })` (#48). stage가 `analyze`·`assess`·`prd`가 아니면 호출하지 않는다 | `{ run_id, status, provider, model }` (202) | `{ code, message, status, resetAt, retryAfter, limit, used }`. code는 다음 중 하나: `user_daily_limit`·`daily_limit`·`rate_limited`(429, 값이 함께 옴)·`run_in_progress`·`stage_locked`·`stale_input`·`no_active_setting`·`not_found`·`forbidden`·`unauthorized`·`bad_request`·`internal`·`function_not_found`(토큰 없는 404)·`network_error`·`bad_response`·`http_NNN`. `retryAfter`는 본문 `retry_after`를 먼저 쓰고, 없으면 `Retry-After` 헤더를 쓴다 |
| `getLatestRun(projectId, stage)` | `from('runs').select(#49 열).eq('project_id').eq('stage').order('started_at',desc).limit(1).maybeSingle()` | runs 행 또는 `null`(없음·타인·uuid 형식 오류) | 토큰/SQLSTATE 규칙(`normalizeDbError`) |
| `getRun(runId)` | `from('runs').select(#49 열).eq('id').maybeSingle()` (폴링용) | runs 행 또는 `null` | 같음 |
| `listRunLogs(runId, afterSeq = -1)` | `from('run_logs').select(#49 열).eq('run_id').gt('seq', afterSeq).order('seq')` | 배열(타인이면 `[]`) | 같음 |
| `cancelRun(runId)` | `rpc('cancel_run', { p_run_id })` (#43, 멱등) | runs 행 | `not_found`("실행 기록을 찾을 수 없습니다")·`forbidden` |
| `getMyLlmUsage()` | `rpc('get_my_llm_usage')` (#50) | `{ used, limit, reset_at, active }`. `limit`과 `reset_at`은 null일 수 있다 | `forbidden`, 형태가 계약과 다르면 `bad_response` |
| `saveInput({ projectId, taskName, problem, goal, answers? })` | `rpc('save_input', …)` (#21') | M2와 같다 | M2와 같다, 추가로 `invalid_payload` |

화면 쪽 도우미:
- `runErrorMessage(run)`: `cancelled`이면 "실행을 취소했습니다"를 돌려준다. 그다음 `error_code` 표(`model_not_found`, `max_iterations`·`loop_stall`·`timeout`·`token_budget`, `invalid_output`, `pii_unmasked`)를 보고, 없으면 서버의 `error_message`(200자로 자름), 그것도 없으면 기본 문구를 쓴다. **반환값은 textContent로만 넣는다.**
- `limitMessage(token, {resetAt, retryAfter, limit, used})`: 시각은 Asia/Seoul 기준 "12월 15일 00:00" 형식이다. 시각을 읽을 수 없으면 "내일 0시(한국 시간)"로 쓴다.
- `isRunTerminal(status)`: `awaiting_approval`·`completed`·`failed`·`cancelled`이면 폴링을 멈춘다.

T12·T25에 전달할 주의 사항:
1. `save_input`은 호출할 때마다 새 version을 만든다. `answers`를 생략하면 payload에 `answers` 키가 아예 없으므로 **STEP 1을 다시 저장하면 이전 답변이 빠진다.** 답변을 유지하려면 호출하는 쪽(T12 step1/step2)이 직전 `input.payload.answers`를 다시 넘겨야 한다. 이게 의도된 동작인지(입력이 바뀌면 답변도 초기화) 백엔드 T3 정의와 맞춰 볼 것.
2. `doc_ids`는 아직 항상 `[]`이다(M3b-1에서 서버가 빈 배열만 허용). T25에서 `docIds` 인자를 추가할 때 같은 문제(생략하면 문서 연결이 사라짐)를 처리해야 한다.
3. `run_logs.summary`·`payload`와 `runs.error_message`는 LLM 출력이나 사용자 입력의 영향을 받는다. api.js는 이 값을 가공하지 않고 넘기므로 화면에서는 `textContent`나 `render.js`만 써야 한다(SEC-03).

### 확인

**정적 검사**
- `node --check`: `web/js/api.js`, `web/js/admin/llm-form.js`, `web/js/components/banner.js`, `web/js/main.js` 모두 통과.
- `grep -rn innerHTML web/js`에서 render.js를 뺀 결과 0건. `localStorage|sessionStorage` 0건. `TODO(mock)` 0건.
- `llm-form.js`에 `type: 'password'` 리터럴, `type: 'submit'`, `'form'` 태그 모두 없음. `style` 속성 문자열 없음(CSSOM `setProperty`만 쓴다).

**T10: Node + 가짜 supabase 클라이언트** (임시 스크립트, 프로젝트에는 남기지 않음)
- start 202 결과가 정리된 형태로 오고, 요청 본문이 `{action:'start', project_id, stage}`임을 확인. stage가 틀리면 호출 0회에 `bad_request`.
- 429 `user_daily_limit`(reset_at, limit 20, used 20) → "오늘 사용할 수 있는 실행 한도(20/20회)를 모두 썼습니다. 12월 15일 00:00 이후 다시 시도해 주세요". `resetAt`·`limit`·`used`가 error에 담겨 전달됨.
- 429 `daily_limit` → 표의 문구와 시각. `rate_limited`의 `retry_after` 7.2 → "8초 뒤". 본문 없이 `Retry-After: 5` 헤더만 있어도 "5초 뒤".
- 409(3종), 503, 404(토큰 있음·없음), 401, 500, 네트워크 오류 모두 표의 code와 문구로 나옴.
- runs·run_logs 쿼리 체인이 #49 열·필터·정렬과 정확히 같음. `cancel_run` 인자는 `p_run_id`, P0002 → `not_found`.
- `getMyLlmUsage` 정상 응답은 정리된 형태로, `used`가 숫자가 아니면 `bad_response`.
- `saveInput`: answers를 생략하면 `{problem, goal, doc_ids:[]}`(M2와 같음). answers를 넘기면 다른 키는 버리고 `question_id, question, answer`만 남김.
- 콘솔 기록에 응답 본문 값(`reset_at` 등)이 없음.

**T13: headless Edge** (로컬 서버 `http://127.0.0.1:5173`, 별도 Edge 프로필·포트 9444. 확인이 끝난 뒤 Edge만 종료했고 서버는 그대로 둠)
- 키 칸(가짜 ctx 하네스 `web/__uitest/`, **확인 후 삭제함**. 테스트 관리자가 정지 상태라 실제 관리자 화면 대신 `createLlmForm`·`keyRotateDialog`를 직접 그렸다. 페이지 CSP는 index.html과 같은 `style-src 'self'`):
  - 속성: `type=text`, `autocomplete=off`, `spellcheck=false`, `value`·`name` 속성 없음. 계산된 `-webkit-text-security`가 `disc`. 페이지에 `<form>` 0개, `input[type=password]` 0개, 저장 버튼 `type=button`. CSP 위반 이벤트 0건.
  - 가짜 키 `MQ5FAKEKEY-…`(35자)를 `Input.insertText`로 실제처럼 입력한 뒤 다음을 확인함.
    - 이름 없이 클릭 → submit 0회, 칸 비움.
    - 이름 `dup` + 키 칸에서 Enter → submit 1회(키 길이 35), 서버 오류 문구 표시, 칸 비움.
    - 한글 조합 중 Enter(`isComposing`) → 추가 호출 없음.
    - 정상 저장 → onDone 호출, 칸 비움.
  - 키 교체 대화상자: 키 칸 `type=text`·disc·포커스 있음, `<form>` 0개. 짧은 키 + Enter → 호출 없이 칸 비움. 정상 키 + Enter → 교체되고 대화상자 닫힘.
  - 매 단계마다 `outerHTML`, 모든 input 값, localStorage, sessionStorage(둘 다 길이 0), URL, 콘솔에서 `MQ5FAKEKEY` **0건**.
- 배너(실제 앱 `#/login`, CDP Fetch로 `get_llm_notice` 응답을 붙잡아 둠):
  - 응답 전 1.5초와 4초 시점: 배너 `hidden=false`, `data-notice=pending`, 높이 > 0(화면에 보임).
  - paid 응답 `{active:true, tier:'paid'}`을 넣은 뒤: `hidden=true`, `data-notice=paid`.
  - 붙잡지 않은 실제 응답(현재 클라우드 값 free): `hidden=false`, `data-notice=free`.

### 수동 확인 방법 (QA)

| 경로 | 동작 | 기대 |
|---|---|---|
| `#/login` (개발자 도구 Network에서 "Slow 3G" 또는 `get_llm_notice` 요청 차단) | 새로고침 | 첫 화면부터 배너가 보임(`data-notice=pending`, 차단했다면 8초 뒤 `error`). 붙잡지 않으면 free 환경에서 계속 표시 |
| `#/admin/llm` → 새 설정 추가 (관리자 active 창에서) | 키 칸 확인 | Elements에서 `input.input--secret[type=text]`, 화면에는 ●로 가려짐. `<form>` 없음 |
| 같은 화면 | 가짜 키 입력 → 키 칸에서 Enter 또는 "설정 저장" | 저장 요청이 나가고 칸이 바로 비워짐. Elements·Console·Application·URL에 키 0건 |
| 같은 화면 (실제 Chrome·Edge, 비밀번호 관리자 켜 둠) | 가짜 키로 저장 | **"비밀번호 저장" 제안이 뜨지 않아야 함**(SEC-F-16 ①). headless로는 확인할 수 없어 사용자 확인 단계(U9~U13 관리자 창)에서 봐야 함 |
| 목록 → 키 교체 | 대화상자에서 Enter | 위와 같음 |

### 남은 위험과 확인하지 못한 것
- 브라우저 비밀번호 관리자 저장 제안이 실제로 사라졌는지는 headless로 볼 수 없다. 관리자 창(U9~U13)에서 사용자가 확인해야 한다.
- 텍스트 칸이라 Chrome의 **자동 완성(주소·양식 기록)**이 제안될 수 있다. `autocomplete=off`이고 `<form>` 제출이 없으므로 양식 기록이 저장될 계기는 없지만, 실제 브라우저로 확인하지는 않았다.
- `-webkit-text-security`를 지원하지 않는 브라우저에서는 `password`로 되돌린다. 이 경우 SEC-F-16 위험은 M3a 수준으로 남는다. Chromium·Safari와 최근 Firefox는 지원한다.
- T10 함수들은 백엔드 배포 전이라 실제 응답으로 확인하지 못했다. T9 REST 결과가 나오면 T11에서 실제 화면으로 확인한다.

### 요청 사항
- (소유자: `web/css/app.css` 담당 작업) 키 칸 가림을 CSS 규칙 `.input--secret { -webkit-text-security: disc; }`로 옮기면 llm-form.js의 `el.style.setProperty` 한 줄을 지울 수 있다. 지금은 T13 소유 파일이 아니어서 CSSOM으로 처리했다. 이 방식도 CSP에서 문제없음을 확인했다.
- (doc-writer) README 관리자 절에 "브라우저가 API Key 저장을 제안하면 '안 함'을 누른다" 한 줄 추가(SEC-F-16 권장 ③).
- (backend-dev) `answers`를 생략한 `save_input`이 이전 답변을 유지하지 않는다는 해석이 T3 정의와 맞는지 확인(위 주의 사항 1).

## M3b-1 차수 1-2: T11(실행 로그 패널 + 실행 제어), T12(STEP 2 분석 실행·결과·추가 질문)

목(mock) 없음, `// TODO(mock)` 없음. 새 화면은 T10 api.js 함수(실제 supabase-js 호출)만 쓴다. 서버(`agent-run`, runs·run_logs, `cancel_run`, `get_my_llm_usage`)가 아직 배포되지 않아 **실제 서버로는 확인하지 못했다.** 가짜 api를 쓰는 임시 하네스로 headless Edge에서 확인했다. 하네스(`web/__uitest/`)는 확인 뒤 지웠다.

### 변경 파일

| 파일 | 작업 | 내용 |
|---|---|---|
| `web/js/components/log-panel.js` | T11 | run_logs를 seq 순서로 보여 준다(중복 seq 무시, 최대 400줄). 한 줄은 `시간(HH:MM:SS) · type 배지 · 도구 · [재시도 n/3] · ms · 입력→출력 tok` 다음에 요약이 온다. error는 빨간 배지·빨간 줄이다. 재시도 표시는 `payload.attempt/max_attempts`나 요약의 "재시도 n/3"에서 읽는다. 머리에는 상태 배지·시작 시각·**provider·model**(LLM-10)·반복·토큰, 실행 중이면 "실행 취소"를 둔다. payload는 "상세"를 펼칠 때만 `<pre>` 텍스트로 보여 준다(6,000자 상한). 화면 쪽 방어도 하나 더 뒀다. 키 이름이 `api_key/token/authorization/password…`인 값과 `AIza…`·`sk-…`·`Bearer …`·JWT 모양 문자열은 `[숨김]`으로 바꾼다. `RUN_STATUS_LABELS` export |
| `web/js/components/run-control.js` (새 파일) | T11 | `createRunTracker`: 단계별 최신 run을 읽고(#49) running이면 **2초(RUN_POLL_MS)** 간격으로 `getRun` 다음 `listRunLogs(afterSeq)`를 부른다. **종료 상태면 폴링을 멈춘다.** `isStale()`·`hashchange`·`pagehide`·`destroy()`가 오면 타이머를 정리하고 더 요청하지 않는다. 연속 실패가 3회면 경고하고, 15회면 멈춘 뒤 "다시 확인" 버튼을 보여 준다. `start`(#48, `run_in_progress`면 그 실행을 따라감), `cancel`(#43, D14로 바로 cancelled가 오면 바로 반영). `createRunControl`: 시작 버튼, 진행 상태(스피너 + "○○ 실행 중 · 반복 n회째", 마지막 로그의 type·tool로 정함), 취소, 종료 상태별 안내(awaiting_approval/completed는 ok, cancelled는 info, failed는 `runErrorMessage`), 실패·취소 뒤 "다시 시도", **429 안내**(`user_daily_limit`·`daily_limit`이면 버튼을 막고 문구에 사용량·한도·초기화 시각, `rate_limited`이면 retry_after초 동안 막음), `get_my_llm_usage`로 "오늘 실행 한도 n/m회 사용 · 시각 초기화"를 표시하고 used≥limit이면 미리 막음 |
| `web/js/workspace/workspace.js` | T11 | `STEP_RUN_STAGE {2:analyze, 3:assess, 4:prd}`. 잠기지 않은 STEP 2~4는 추적기를 만들어 `ws.run`·`ws.runReady`로 넘긴다. STEP 1·5와 잠긴 단계는 패널에 안내 문구만 보여 준다. 화면 렌더가 stale이면 추적기를 정리한다 |
| `web/css/app.css` | T11·T12 | 로그 패널(폭 340px, 본문 sticky·스크롤), 로그 배지 색, 실행 제어·스피너(`prefers-reduced-motion` 대응), 근거 태그(확인 ok·추정 warn·미확인 muted), claim·evidence, 칩, 추가 질문, 지난 답변. T13 요청 사항이던 `.input--secret{-webkit-text-security:disc}`도 넣었다(llm-form.js는 손대지 않음) |
| `web/js/steps/step2.js` | T12 | 아래 "STEP 2 동작" |
| `web/js/steps/common.js` | T12 | `stripControlChars`(C0(탭·LF 제외)·DEL·C1·BOM·짝 없는 서로게이트 제거, CRLF/CR/U+2028·2029는 `\n`으로), `tagBadge` |
| `web/js/steps/step1.js` | T12 | 저장 직전에 업무명·문제점·개선 희망에 `stripControlChars`를 적용한다(비교용 원문은 그대로 둔다). `answers`는 넘기지 않는다. 백엔드 T3 결정 "생략=유지"에 따라 STEP 1을 다시 저장해도 답변은 남는다 |

### STEP 2 동작 (`#/p/{id}/step/2`)
- 실행 영역: 결과가 없으면 "분석 실행", 결과가 stale(↻)이면 "재분석 실행", 결과가 있고 최신·미승인이면 보조 버튼 "다시 분석"(확인 대화상자가 뜬다)을 보여 준다. 승인 ①이 끝났으면 실행 버튼을 두지 않는다(재분석은 입력·답변을 바꾼 뒤 한다). input이 없으면 버튼을 막는다.
- 이 화면에서 지켜본 실행이 awaiting_approval/completed로 끝나면 flash를 띄우고 `ws.reload()`로 새 결과를 그린다. failed/cancelled로 끝나면 `ws.refresh()`만 한다.
- 결과는 `isAnalysisPayload()`로 느슨하게 검사한다. summary, task_purpose claim, as_is(step)/problems/goals 1개 이상, claim마다 tag가 확인·추정·미확인 중 하나여야 하고 선택 배열의 형태도 본다. 통과하면 새 스키마로 표시한다: 근거 태그 집계(`tags`, 없으면 직접 셈) · 요약 · 업무 목적 · AS-IS(order 순서) · 문제점 · 개선 목표 · 기대 효과 · 참고문서 검토(type·doc·인용) · 이미 확인된 정보 칩 · 확인되지 않은 사항 · 분석 근거와 한계. claim마다 태그 배지와 내용을 보여 주고, `확인`이면 "인용 “evidence”", 그 밖이면 "근거 …", 그리고 "출처: source_doc"을 붙인다.
- **대체 표시**: 통과하지 못하면(M2 fixture 문자열 목록 등) "이전 형식의 결과입니다 … 분석을 다시 실행하면 새 형식으로 표시됩니다"라는 안내와 함께 기존 `payloadView`(텍스트 노드)로 원문 목록을 보여 준다. 이 경우 답변 폼은 없다.
- 추가 질문: q1~q5마다 이유를 보여 주고 textarea(2,000자)를 둔다. 같은 질문 문구에 대한 이전 답은 미리 채운다. 지금 목록에 없는 이전 답변은 "지난 분석에서 답한 내용"으로 기본 유지하고 "빼기"로 뺄 수 있다. question_id가 겹치면 `prev-…`로 바꾼다. 최대 10개. "답변 저장"은 바뀐 것이 있을 때만 눌린다. 확인 대화상자(승인 ① 뒤라면 재승인 경고 포함)를 거쳐 `saveInput({taskName:null, problem, goal(최신 input에서, 제어문자 제거), answers})`를 부른다. 모두 빼면 `answers: []`가 가서 서버가 답변을 지운다. 성공하면 flash를 띄우고 reload한다. STEP 2가 ↻가 되고 "재분석 실행"이 보인다.
- 승인 ①은 M2 로직 그대로다. stale 문구만 "재분석 실행"을 안내하도록 바꿨다. 실행 중(starting/running)에는 승인 버튼과 답변 칸을 막고 "새 분석이 진행 중입니다"를 표시한다.

### 호출 API (T10 계약 그대로, 새 API 없음)
`getLatestRun`·`getRun`·`listRunLogs(runId, afterSeq)`(#49), `startRun(projectId,'analyze')`(#48), `cancelRun`(#43), `getMyLlmUsage`(#50), `saveInput(… answers)`(#21'), `getLatestArtifact('analysis'|'input')`, `approveArtifact`. 기대 응답과 오류는 위 T10 표와 같다.

### 확인
**정적 검사**
- `node --check`: log-panel.js, run-control.js, workspace.js, step1.js, step2.js, common.js 모두 통과.
- `grep -rn "innerHTML|outerHTML|insertAdjacentHTML" web/js`에서 render.js를 뺀 결과 0건. `TODO(mock)`·`localStorage`·`sessionStorage` 0건. 새 `console.*`는 run-control.js의 구독자 예외 1건뿐이다(오류 이름만 남김). style 속성은 쓰지 않는다(CSS 클래스만).
- `stripControlChars` 9개 사례(NUL·BEL·CRLF·CR·BOM·U+2028·서로게이트 쌍 유지·짝 없는 서로게이트·C1)를 Node로 확인함.

**headless Edge + 가짜 api 하네스** (로컬 서버 5173, 포트 9445 별도 프로필. 하네스 CSP는 `script-src 'self'; style-src 'self'`. 확인 뒤 `web/__uitest/`는 지웠고 서버는 그대로 둠)
| 시나리오 | 결과 |
|---|---|
| 결과 없음 → "분석 실행" | 사용량 "3/20회 · 12월 15일 00:00 초기화" 표시. 시작 뒤 패널에 "실행 중 · gemini · gemini-2.5-flash"와 취소 버튼 2곳이 보임. 진행 문구가 "개인정보 마스킹 실행 중 → 오류가 생겨 다시 시도…"로 바뀜. 로그 6줄이 seq 순서로 나옴. error는 빨간 배지와 "재시도 1/3" |
| 완료 | awaiting_approval이 되면 flash와 함께 새 스키마 결과로 다시 그려짐. **완료 뒤 4.5초 동안 getRun 호출 증가 0**(폴링 정지) |
| XSS·키 | 요약·AS-IS·질문·로그 요약에 넣은 `<img onerror>`가 글자로 표시됨. `#app img` 0개, 실행 0회. payload의 `api_key: AIza…`와 `Bearer …`는 상세를 펼쳐도 `[숨김]`. 문서 전체 HTML에 원문 0건 |
| M2 fixture | "이전 형식" 안내와 문자열 목록 4줄이 텍스트로 나옴. 답변 폼 없음. 버튼은 "다시 분석" |
| 새 스키마 + 답변 | claim 8개, 태그 배지, q1 미리 채움, 지난 답변 1건. 처음에는 저장 버튼이 꺼져 있음. q2에 NUL·BEL을 섞어 저장하면 요청 answers에서 제어문자가 빠지고 `prev-q1`로 바뀐 id가 들어감 → reload 뒤 "재분석 실행"과 승인 막힘 사유 표시 |
| 한도(429) | 사용량 20/20 → 버튼 "분석 실행(비활성)"과 문구 "오늘 사용할 수 있는 실행 한도(20/20회)를 모두 썼습니다. 12월 15일 00:00 이후 다시 시도해 주세요" |
| 실패(AC-10 모양) | "실패: 모델을 찾을 수 없어 3회 재시도 후 중단했습니다…"와 "다시 시도". 재시도 배지 1/3·2/3·3/3. 모델명 `gemini-nonexistent-model`. 서버 error_message의 `<b>`는 태그로 해석되지 않음 |
| 실행 중 → 취소 | 승인 버튼·답변 칸이 막힘. 취소 1회 뒤 다음 폴링에서 "취소됨 — 실행을 취소했습니다"와 "다시 시도" |
| 화면 이동 | 실행 중에 STEP 1로 해시 이동하면 5초 동안 getRun 증가 0. STEP 1 패널은 안내 문구만 보여 줌 |
| 승인 완료 | 실행 영역 없음, "✓ 승인 ① 완료", 답변 폼은 있음(저장 시 재승인 경고) |
| 콘솔 | favicon 404 말고는 오류 없음 |

기준 화면(`docs/design/t10_step2.png`)보다 실행 영역과 로그 내용이 늘어서 `docs/design/t12_step2_run.png`(실행 중 화면)을 새로 저장했다.

### 수동 확인 방법 (QA, 서버 배포 뒤)
| 경로 | 동작 | 기대 |
|---|---|---|
| `#/p/{새 작업}/step/2` (STEP 1 입력 저장 뒤) | "분석 실행" | 10초 안에 패널에 모델명과 첫 로그(plan/tool_call/observe)가 보임. 2초마다 갱신. 끝나면 결과가 새 스키마로 표시되고 승인 ① 버튼이 켜짐. Network에서 종료 뒤 runs·run_logs 요청이 멈춤 |
| 같은 화면, 실행 중 | "실행 취소"(본문 또는 패널) | 잠시 뒤 "취소됨" + "다시 시도". 로그 증가 멈춤 |
| 같은 화면, 실행 중 | 다른 단계·목록으로 이동 | runs·run_logs 요청이 더 나가지 않음. 돌아오면 최신 run을 다시 읽고 running이면 이어서 폴링 |
| 추가 질문이 있는 결과 | 답 입력 → "답변 저장" → 확인 | 사이드바 STEP 2가 ↻, "재분석 실행" 표시, 승인 막힘. STEP 1을 다시 저장해도 답변이 유지됨(서버 T3) |
| M2 fixture 작업 | STEP 2 | "이전 형식" 안내와 원문 목록 |
| AC-10 설정 활성 | 실행 | 재시도 배지 3개, 실패 문구, "다시 시도". 새로고침·화면 이동이 정상 |
| AC-15(한도 소진 계정 B) | STEP 2 | 사용량 n/n, 실행 버튼 비활성, 한도 문구(초기화 시각) |

### 남은 위험과 확인하지 못한 것
- 실제 서버 응답으로 확인하지 못했다: run_logs payload 필드 이름(`attempt`/`max_attempts`), 재시도 요약 문구, 202 응답 직후 getRun이 행을 바로 읽을 수 있는지. 재시도 표시는 두 경로(payload 필드·요약 정규식) 중 하나만 맞으면 나온다. 둘 다 아니면 빨간 error 배지만 보인다.
- 실행 중 사이드바 STEP 2 아이콘은 그대로다(●). 상태는 실행 제어 영역과 패널에 표시된다.
- `router.navigate(replace)`로 같은 단계를 다시 그리면 hashchange가 없다. 그래서 이전 추적기는 다음 tick(최대 2초)에 `isStale()`로 멈춘다(그 사이 추가 요청 0~1회).

### 요청 사항
- (backend-dev, T7·T8) 재시도 error 로그 payload에 `attempt`(1부터)와 `max_attempts`를 넣어 주면 패널의 "재시도 n/3" 표시가 정확해진다. 아니면 summary에 "재시도 n/3" 문구를 넣어 달라.
- (backend-dev, T8) `agent-run` 202 응답의 `provider`·`model`은 패널 머리에 그대로 쓴다. 키나 URL이 섞이지 않게 해 달라(화면에도 키 모양 가림이 있지만 서버가 기본이다).

## M3b-2 T34·T24 (차수 2-1, 2026-12-15)

목(mock) 없음, `// TODO(mock)` 없음. 백엔드의 새 동작(`add_document`·`mask_preview`·`delete_document`·`approve_assessment`·`documents`)은 아직 배포되지 않았다. 그래서 실제 호출 코드만 짰고, 가짜 클라이언트로 요청 형태와 오류 매핑을 확인했다. **vendor 라이브러리는 내려받지 않았다**(사용자 허락 대기, 아래 "내려받기 필요 목록"). 허락 전에는 Markdown이 원문 글자로 표시된다.

### 변경 파일

| 파일 | 작업 | 내용 |
|---|---|---|
| `web/js/text.js` (새 파일) | T34 | `stripControlChars`(위치만 옮김, 동작은 같고 멱등)와 `stripOrNull` |
| `web/js/steps/common.js` | T34 | `stripControlChars` 정의를 지우고 `export { stripControlChars } from '../text.js'`로 다시 내보냄. step1·step2는 바꾸지 않음 |
| `web/js/api.js` | T34 | ① **F-22 (C25 (a))**: 보내기 직전에 `stripControlChars` 적용. 대상은 `saveInput`(taskName·problem·goal·answers의 question_id·question·answer), `createProject`(task_name), `signUp`(name), `createLlmSetting`·`updateLlmSetting`(name), `addDocument`(filename·mime·text), `approveAssessment`(reason, 단위 id가 문자열일 때). API Key 인자는 바꾸지 않음 ② **`saveInput`은 `doc_ids`를 보내지 않음**(#21'', C27) ③ 오류 토큰 추가: `empty_text`·`payload_too_large`·`invalid_document`·`invalid_adjustment`(§8 문구) ④ `normalizeRunFunctionError(err, ctx, extraMessages)`: 동작별 토큰표를 먼저 보고, **413은 본문이 없어도 `payload_too_large`**로 처리 ⑤ M3b-2 절 새로 만듦: `addDocument`·`maskPreview`·`listDocuments`·`deleteDocument`·`approveAssessment`, 상수 `DOC_LIMITS`·`DOC_SOURCES`·`DOC_TYPE_TAGS`·`ASSESSMENT_GRADES`·`SCORE_CRITERIA`·`REASON_LIMITS`, 도우미 `charLength`(코드 포인트 기준, 서버 `char_length`와 같음) |
| `web/js/render.js` | T24 | ① **F-08**: `safeUrl`에서 역슬래시가 든 값을 `#`로 바꾸고 주석을 실제 동작에 맞춤("외부 링크 차단 수단이 아님"). 새 `safeLinkUrl`은 http·https·mailto **절대 주소만** 받고 상대·#·`//`·`/\`·공백·제어문자는 거부 ② `loadMarkdownLibs()`: `web/vendor/`에서 동적 import(전용 `Marked` 인스턴스, raw HTML은 글자로 이스케이프, 이미지는 `[이미지: alt]` 글자로 표시, 전용 `DOMPurify(window)` 인스턴스) ③ `renderMarkdown(md, {className})`(async, HTMLElement 반환): marked → DOMPurify(허용 태그 목록, `RETURN_DOM_FRAGMENT`, URI는 http·https·mailto만) → **2차 재구성**(허용 태그만 `createElement`로 새로 만들고 속성은 `a[href,rel,referrerpolicy,title]`·`th/td[align]`·`ol[start]`만 남김. script·style·svg·math·iframe·form 등은 내용째 버림). 링크에는 `rel="noopener noreferrer nofollow"`·`referrerpolicy=no-referrer`·`title=실제 주소`를 붙이고 target은 없앰. 30만 자를 넘으면 잘라서 경고. 라이브러리를 못 불러오면 원문을 `<pre>` textContent로 보여 주고 경고 ④ `markdownToSafeHtml(md)`: 같은 정화 트리를 직접 직렬화(텍스트·속성에서 `& < > " ' = \``을 숫자 참조로 바꿈. 그래서 결과 문자열에 `<script`나 `on…=` 모양이 생길 수 없다) ⑤ `escapeHtml`, `MD_MAX_CHARS` export. **`innerHTML`류 대입은 render.js에도 0건**(DOM은 노드 생성으로만 만든다) |
| `web/js/export.js` (새 파일) | T24 | `safeFilename`(제어문자·`\ / : * ? " < > |` 제거, 앞뒤 점·공백 제거, Windows 예약 이름은 대체 이름으로, 80자 제한), `prdFilename(task, v, 'md'|'html')` → `업무명_PRD_v{n}.ext`, `reportFilename(task, v)` → `업무명_부적합리포트_v{n}.md`, `downloadMarkdown(name, md)`(text/markdown;charset=utf-8 Blob), `buildStandaloneHtml({title, markdown, meta})`(스크립트 없는 독립 문서, 내부 CSP `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`, `referrer no-referrer`, 인라인 스타일만. 마지막에 활성 콘텐츠 정규식으로 한 번 더 검사하고 걸리면 중단), `downloadHtml(name, input)` → `{error}` |
| `web/index.html` | T24 | CSP에 `worker-src 'self'`만 추가. 주석에 vendor 경로 원칙(SEC-F-04: 자기 출처, CDN 추가 없음)을 적음. 다른 지시어는 바꾸지 않음 |
| `web/vendor/README.md` (새 파일) | T24 | 버전·tarball URL·npm `dist.integrity`·복사할 파일·사용 조건(pdf.js `isEvalSupported:false`, mammoth `extractRawText`만)·내려받기 검증 절차·갱신 절차. **sha384 칸은 내려받은 뒤에 채움** |

### 호출 API와 기대 응답 (T25·T26·T27이 쓸 계약)

모든 함수는 `{data, error}`를 돌려준다. Edge 동작의 error 형태는 `{code, message, status, resetAt, retryAfter, limit, used}`(startRun과 같음)이다. 요청 본문, 문서 텍스트, 응답 본문은 콘솔에 남기지 않는다(토큰·상태만).

| 함수 | 호출 | 성공 data | error.code |
|---|---|---|---|
| `addDocument({projectId, filename, source, mime?, typeTag, byteSize, text})` | `functions.invoke('agent-run', {body:{action:'add_document', project_id, filename, source, mime, type_tag, byte_size, text}})` (#48-D). mime이 비면 source별 기본값. **호출 전 검사**: 이름 1~200자, source·type_tag 값, byte_size 0~10,485,760 정수 → `invalid_document` / 제어문자를 뺀 텍스트가 비면 `empty_text` / 100,000자 초과(코드 포인트) → `document_too_long` / 본문 450KB 초과 → `payload_too_large`. 이때는 호출하지 않는다 | `{document:{id, filename, source, mime, type_tag, byte_size, chars, findings:[{type,count}], created_at}, masked_text, input_version}`. document는 허용 열만 골라 돌려준다(본문 칸이 섞여 와도 버림) | `empty_text`·`document_too_long`·`invalid_document`·`invalid_text`·`document_limit`·`document_total_limit`·`payload_too_large`(413, 본문이 없어도)·`not_found`·`project_deleted`·`unauthorized`·`forbidden`·`bad_request`·`internal`·`network_error`·`bad_response`·`http_NNN` |
| `maskPreview(projectId)` | `invoke('agent-run', {body:{action:'mask_preview', project_id}})` (#48-P) | `{input:{task_name, problem, goal, answers:[{question_id,question,answer}], findings}, docs:[{id, filename, type_tag, masked_text, findings}], total_findings}` | 위와 같은 표. 형태가 다르면 `bad_response` |
| `listDocuments(projectId)` | `from('documents').select('id,filename,source,mime,type_tag,byte_size,chars,findings,created_at').eq('project_id').is('deleted_at',null).order('created_at')` (#54) | 행 배열(타인·uuid 형식 오류 → `[]`) | DB 공통 |
| `deleteDocument(id)` | `rpc('delete_document', {p_document_id})` (#52') | `{id, input_version}` | `not_found`("참고문서를 찾을 수 없습니다…", 22P02 포함) |
| `approveAssessment({artifactId, grade?, scoreChanges?, reason?})` | `rpc('approve_assessment', {p_artifact_id, p_grade, p_score_changes, p_reason})` (#53'). 그대로 승인하면 세 값 모두 null. scoreChanges는 `[{unit, criterion:'C1'..'C8', score:0..5 정수}]`(다른 키는 버림, 64건까지), reason은 제어문자를 빼고 trim한 뒤 비면 null. 등급·형식이 틀리면 호출하지 않고 `invalid_adjustment`. **사유가 필요한지는 판단하지 않는다**(변경 여부는 서버가 payload와 비교해서 정함. 화면이 안내하고 서버가 최종 판단) | 승인된 assessment 행 | `reason_required`·`invalid_adjustment`·`invalid_text`·`run_in_progress`("판정이 실행 중입니다…")·`not_found`("판정 결과를…")·M2 #22 토큰 |
| `renderMarkdown(md, {className='md'})` | render.js | `Promise<HTMLElement>` (`div.md`, 실패 시 `div.md.md--plain` + 경고 + `pre.md__plain`) | - |
| `markdownToSafeHtml(md)` / `buildStandaloneHtml({title, markdown, meta?})` / `downloadHtml(name, input)` / `downloadMarkdown(name, md)` | render.js / export.js | 문자열 / 다운로드 | `export_failed` |

T25~T27에 전달할 주의 사항:
1. `renderMarkdown`은 **async**다. 자리표시 요소를 먼저 넣고 결과로 바꾸거나 `await`한 뒤 `mount`한다.
2. STEP 1 입력란에서도 입력 이벤트 때 `stripControlChars`를 적용하면 화면 값과 저장 값이 같아진다(F-22 권장 1의 뒷부분). api.js는 보낼 때 다시 적용한다(멱등).
3. `.md` 표시용 CSS(표 테두리·코드·인용·`md--plain`·`md__plain`)는 `app.css`에 아직 없다. T25 이후 `app.css` 담당 순서(T25→T26→T27)에서 넣는다.
4. pdf.js·mammoth 로더는 T25(`doc-upload.js`)에서 만든다. 경로와 옵션은 `web/vendor/README.md`의 "사용처"를 따른다(`isEvalSupported:false`, `workerSrc`는 같은 출처의 `.mjs`, blob 워커는 CSP가 막는다).

### 확인

**정적 검사**
- `node --check`: `web/js/*.js`, `web/js/*/*.js` 전부 통과.
- `grep -rn "innerHTML|outerHTML|insertAdjacentHTML|document.write" web/js`: 0건(render.js 포함).
- `TODO(mock)`·`localStorage`·`sessionStorage`·`eval(`·`new Function`: `web/js`에서 0건.
- 새 `console.*`는 3건이다(render.js 2, export.js 1). 모두 오류 이름만 남기고 내용은 남기지 않는다. api.js의 새 함수는 기존 normalize 함수만 쓴다.
- 정규식 `{n,}` 수량자 >255: 0건. `api.js`의 `doc_ids` 문자열은 주석 2곳뿐이고 요청에는 없다.

**T34: Node + 가짜 supabase 클라이언트** (`node --test`, 임시 스크립트를 scratchpad에 둠, 프로젝트에는 남기지 않음) — **11/11 통과**
- saveInput: 요청 payload에 `doc_ids` 키가 없음. 업무명·문제점·개선 희망·답변에서 NUL·BEL이 빠지고 CRLF는 `\n`으로 바뀜. 전체 호출 기록에 `\u0000` 0건. taskName·goal이 null이면 null로 감.
- createProject·updateLlmSetting 이름에서 NUL이 빠짐. common.js 재수출이 동작함. startRun('assess') 본문이 같음.
- addDocument: 본문이 계약 키 8개와 같음(이름 trim·제어문자 제거, mime 기본값 `text/plain`). 응답 document에 끼어든 `masked_text`는 버려짐. 사전 거부 6종(빈 텍스트·잘못된 source·201자 이름·10MB+1·잘못된 태그·100,001자)은 모두 호출 0회. 4바이트 이모지 100,000자(UTF-16 200,000)는 통과(코드 포인트 기준).
- 오류 매핑 12종(409 document_limit/total, 400 empty_text/invalid_document/document_too_long/invalid_text, 413 본문 없음/있음, 404 not_found/project_deleted, 401, 500)과 네트워크·형태 오류. 콘솔 기록에 문서 텍스트 0건.
- maskPreview: 본문, 응답 정리(null 문서와 다른 키는 버림), 404, 형태 오류. listDocuments 쿼리 체인이 #54와 정확히 같고 22P02 → `[]`. deleteDocument 인자 `p_document_id`, P0002 → 문서용 문구.
- approveAssessment: 그대로 승인 시 null 3개. 조정 시 `HOLD`·`[{unit:0, criterion:'C3', score:4}]`·사유(NUL 제거·trim). 잘못된 입력 5종은 호출 0회. 서버 토큰 5종 문구.

**T24: headless Edge** (로컬 서버 5173, 임시 `web/__uitest/` 하네스와 프로필. 하네스 CSP는 `script-src 'self'; worker-src 'self'`. **확인 뒤 하네스·임시 stub·프로필을 모두 지웠고 서버는 그대로 둠**)
- A. vendor가 없는 지금 상태: `renderMarkdown`이 대체 모드(`md--plain`)로 동작하고 원문이 글자로 보임. XSS 표본 11종(script, img onerror, javascript:/JaVaScRiPt:/data: 링크, `/\`·`//` 링크, a onclick·target, svg onload, math, iframe·form·style, style·class·id·data 속성, 표 안 `<b onmouseover>`, 이미지, details ontoggle) 중 실행된 것 0. 내보낸 HTML에서 `<script`·`on…=`·`href=javascript`·`<img/svg/iframe` 0건, CSP meta 있음. `safeLinkUrl` 거부 11종·허용 2종, `safeUrl`의 `/\evil`·`\\evil` → `#`. 파일 이름 규칙 4종 통과.
- B. **최악 조건 시험**: 아무것도 정화하지 않는 가짜 DOMPurify와 raw HTML을 그대로 넘기는 가짜 marked를 `web/vendor/`에 잠깐 두고(확인 뒤 삭제) 2차 재구성만으로 확인했다. 실행 0건. img·svg·math·iframe·script·style·form·input·details 0개. 콘텐츠 안 on*/style/id/class/target 속성 0개. href는 `https://…`·`mailto:` 2종뿐이고 모두 `rel="noopener noreferrer nofollow"`. javascript:·data:·`/\`·`//`·`#` 링크는 href 없는 글자로 남음. 표의 `align="evil"`은 지워짐. 직렬화 결과에서 `=`가 `&#61;`로 바뀜. (raw `<script>`를 "글자로 보이기"와 이미지 대체 글은 실제 marked의 renderer 훅이 하는 일이라 이 stub에서는 확인할 수 없음 → 내려받은 뒤 다시 확인)

### 수동 확인 방법 (QA, vendor 설치 뒤)

| 경로 | 동작 | 기대 |
|---|---|---|
| T23 XSS fixture PRD 작업 `#/p/{id}/step/4` (T27 화면) | 화면 열기 | `<script>`·`<img onerror>`가 글자로 보임. `#app img` 0개, 알림·실행 0. `javascript:` 링크에 href 없음. 외부 링크에 rel 3종이 있고 target 없음. title에 실제 주소 |
| STEP 5 HTML 다운로드 | 파일을 텍스트로 열기 | `<script`·` on…=` 0건. `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; …">` 있음. 브라우저로 열었을 때 외부 요청 0(개발자 도구 Network) |
| STEP 5 다운로드 | 업무명에 `/ : * ? " < > |` 넣은 작업 | 파일 이름이 `업무명(금지 문자는 공백)_PRD_v{n}.md/.html` |
| 개발자 도구 Network (STEP 1 자동 저장) | `rpc/save_input` 요청 본문 | `doc_ids` 키 없음. NUL을 붙여 넣어도 본문에 `\u0000` 없음 |
| index.html 로드 | 콘솔 | CSP 위반 0. vendor가 없으면 Markdown 자리에 "서식을 불러오지 못해 원문 그대로 표시합니다" 경고 |
| `web/vendor/README.md` | sha384 대조 | 표 값과 실제 파일 sha384가 같음 |

### 내려받기 필요 목록 (사용자 허락 필요, 아직 받지 않음)

npm 레지스트리 **메타데이터만** 조회했다(`npm view`, 2026-12-15). tarball은 받지 않았다. 허락을 받으면 `web/vendor/README.md`의 절차대로 진행한다: 빈 임시 디렉터리에 `npm pack` → integrity 대조 → 필요한 파일만 복사 → sha384 기록 → eval 점검.

| 파일 (복사 위치) | 출처 (공식 npm 레지스트리 tarball) | 버전 | 크기 | npm integrity |
|---|---|---|---|---|
| `web/vendor/marked-18.4.1/marked.esm.js` + LICENSE.md | https://registry.npmjs.org/marked/-/marked-18.4.1.tgz | 18.4.1 | unpacked 673,932 B (복사 파일은 약 40~60KB로 예상) | sha512-t0LCLuEv9HH38OZDnLhwUQZ/bwCeg0tK8eY3ssZHKEtiYW0nS5CKWqwETSt/pP6OC46Zwa26S1m5bwbjKTJgPA== |
| `web/vendor/dompurify-3.5.1/purify.es.mjs` + LICENSE | https://registry.npmjs.org/dompurify/-/dompurify-3.5.1.tgz | 3.5.1 | unpacked 1,641,942 B (복사 파일 약 60~70KB 예상) | sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg== |
| `web/vendor/pdfjs-6.5.438/pdf.min.mjs`, `pdf.worker.min.mjs` + LICENSE | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.5.438.tgz | 6.5.438 | unpacked 37,616,588 B (tarball 전체. 복사 파일 2개는 합계 약 1.5~2MB 예상) | sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA== |
| `web/vendor/mammoth-1.13.1/mammoth.browser.min.js` + LICENSE | https://registry.npmjs.org/mammoth/-/mammoth-1.13.1.tgz | 1.13.1 | unpacked 1,672,817 B (복사 파일 약 600~700KB 예상) | sha512-DfEUYgI3VP4nJtY8zcW+0+u1yHC2lthlfLYVPDQHQhISwGIqHZiBqIvdMBNOslADb0PHipJG7IvhFe6snZlAuw== |

- 복사 파일 크기는 예상치다. 실제 값은 받은 뒤 README에 적는다. tarball 안 경로(`package/lib/marked.esm.js` 등)도 가정이므로 다르면 README와 `render.js` `MD_VENDOR`를 함께 고친다.
- 버전은 조회 시점의 latest다. pdfjs-dist 6.x·marked 18.x는 메이저 버전이 최근이므로, 받은 뒤 `Marked` 클래스·`renderer.html(token)` 형태와 pdf.js `getDocument` 옵션을 실제 파일로 확인한다.
- mammoth 브라우저 빌드는 UMD이고 동적 import하면 `window.mammoth`에 붙는다(T25에서 확인). 내부에 `eval`·`new Function` 경로가 있는지는 받은 뒤 grep으로 확인한다(bluebird·underscore 포함 여부).

### 남은 위험과 확인하지 못한 것
- 실제 marked·DOMPurify로는 아직 렌더링하지 않았다(파일 없음). 최악 조건(정화 없음)에서 2차 재구성이 막는 것은 확인했다.
- 백엔드 새 동작이 미배포라 실제 응답 형태(특히 `add_document`의 `document` 안 키, `delete_document` 반환, `approve_assessment`의 `unit` 형식: 문자열 id인지 순번인지)는 T28·T29 뒤에 확인해야 한다. api.js는 `unit`으로 정수와 문자열을 모두 받는다.
- C25 (a) 수용 위험: REST를 직접 호출하는 비 UI 클라이언트는 제어문자 제거를 거치지 않는다(`save_input` 22P05 → Postgres CONTEXT 약 50자). README 기록은 doc 담당이다.

### 요청 사항
- (backend-dev, T21) `approve_assessment`의 `p_score_changes[].unit`이 단위 순번(정수)인지 단위 id(문자열)인지 changes에 적어 달라. FE는 둘 다 보낼 수 있다.
- (backend-dev, T33) `add_document` 응답 `document`에는 `masked_text`를 넣지 말고 최상위 `masked_text`만 써 달라(계약대로). FE는 document 안 본문 칸을 버린다.
- (오케스트레이터) vendor 내려받기 허락. 허락 뒤 frontend-dev가 절차대로 받거나 U16 경로(`npm pack`)로 진행.

### 추가: vendor 설치 (사용자 허락 후, 2026-12-15)

**절차**: scratchpad 빈 디렉터리에서 `npm pack marked@18.4.1 dompurify@3.5.1 pdfjs-dist@6.5.438 mammoth@1.13.1 --ignore-scripts`를 실행했다. 패키지 스크립트와 `npm install`은 실행하지 않았다. tarball의 sha512를 직접 계산해 보고한 `dist.integrity`와 대조했고 **4개 모두 일치**했다. 패키지마다 별도 디렉터리에 풀고, 필요한 파일과 LICENSE만 `web/vendor/<이름>-<버전>/`으로 복사했다. sha384는 README에 적었고 실제 파일과 대조해 5/5 일치했다. eval도 점검했다. 임시 디렉터리(tarball·압축 해제본), 하네스, Edge 프로필은 모두 지웠다. 5173 서버는 그대로 두었다.

| 파일 | 크기 | sha384 |
|---|---|---|
| `web/vendor/marked-18.4.1/marked.esm.js` (+LICENSE) | 58,868 B | sha384-OYip8pYPEbrfRttN7twHwnAuIaQar61rYfHwiuY0S9+jNxpFb9I963n/lVFz6u91 |
| `web/vendor/dompurify-3.5.1/purify.es.mjs` (+LICENSE, LICENSE-MPL) | 89,068 B | sha384-db02p6oqVI5jbMq5VlPQC50ejOQSWbDX81NLF56WWarjicswpzCD/OeLzs/4WjGG |
| `web/vendor/pdfjs-6.5.438/pdf.min.mjs` (+LICENSE) | 474,284 B | sha384-6MTG6VynDVMfHzijur0VKc9BdrA6HaXHZd+pK6iGWh2acDj3CibR0CRwHizMoy1N |
| `web/vendor/pdfjs-6.5.438/pdf.worker.min.mjs` | 1,271,915 B | sha384-/+r9qqXFj/8aZJ0d2yiuf6sqAR9T1UyN6NdZoI8cMvzccicdUNx62wDS8JsPedce |
| `web/vendor/mammoth-1.13.1/mammoth.browser.min.js` (+LICENSE) | 405,200 B | sha384-bQoq4ieEm8Csj50AInBmWbAeEP4t5EXnDZS9LUXf3XyBh09kWLkOpaMb7BxarpIL |

실제 경로는 README의 가정과 같았다. 다른 점은 marked의 라이선스 파일 이름이 `LICENSE`라는 것과, DOMPurify가 `LICENSE-MPL`도 함께 둔다는 것뿐이다.

**eval 점검**
- marked, DOMPurify, pdf.min.mjs: 0건.
- pdf.worker: 1건 나왔지만 `new FunctionBasedShading`라는 클래스 이름이어서 오탐이다. pdf.js 6.5에는 eval 경로가 없고 `isEvalSupported` 옵션도 없다. 이 옵션은 넘겨도 무시된다.
- mammoth: underscore `_.template`의 `new Function`(호출할 때만 실행)과 전역 탐지용 `Function("return this")`(브라우저에서는 `self`로 단락되어 실행되지 않음)가 있다. 앱 CSP에 `'unsafe-eval'`이 없으므로 실행되더라도 예외로 막힌다. T25에서 `extractRawText` 경로의 CSP 위반 0건을 확인한다.

**재작업 1건 (render.js, 실제 라이브러리로 확인하다 발견)**
- 증상: 표 정렬(`align`)이 사라졌다.
- 원인: DOMPurify 3.5는 `ALLOWED_URI_REGEXP`를 `align`·`start`에도 적용한다.
- 조치: 정규식을 `/^(?:(?:https?|mailto):|(?:left|center|right|\d{1,5})$)/i`로 바꿨다. href는 재구성 단계의 `safeLinkUrl`이 계속 최종 판단하므로 보안 경계는 그대로다.

**실제 marked 18.4.1 + DOMPurify 3.5.1로 다시 확인** (headless Edge, 앱과 같은 CSP의 임시 하네스, 확인 뒤 삭제): **전부 통과**
- XSS 표본 12종에서 실행 0. img·svg·math·iframe·script·style·form·input·details·div는 0개.
- 속성은 허용 목록뿐이다(`a[href,rel,referrerpolicy,title]`, `th/td[align]`, `ol[start]`).
- href는 `https://example.com/a?b=1`, `mailto:`, 자동 링크 3개뿐이고 모두 rel 3종을 달고 target이 없다. javascript:·JaVaScRiPt:·data:·`/\`·`//`·`#` 링크 6개는 href 없는 글자로 남는다.
- `<script>window.__xss++</script>`가 글자 그대로 보인다. 이미지는 `[이미지: alt]`로 보인다.
- 표 정렬, `ol start=3`, code·pre·blockquote·strong이 정상이다.
- 내보낸 HTML: `<script`·`on…=`·javascript href·img/svg/iframe/form 0건, CSP meta 있음, 링크 `&#61;` 이스케이프 유지.
- CSP 위반 0건.

**T25 사전 확인** (CDP, 실시간)
- pdf.js 6.5.438 워커(`worker-src 'self'`)로 손으로 만든 1쪽 PDF에서 "Hello PDF 123"을 추출했다.
- `window.mammoth.extractRawText`가 있다.
- CSP 위반 0건.
- 콘솔에는 `standardFontDataUrl` 경고 1회와 404 1회(파비콘)만 나왔다.
- 참고: headless `--virtual-time-budget`에서는 pdf.js 워커 응답을 기다리지 못해 멈춘다. 화면 확인은 CDP 실시간 방식으로 해야 한다.

## M3b-2 T25·T26·T27 (차수 2-2, 2026-12-15)

목(mock)과 `// TODO(mock)`는 없다. 백엔드 T22·T33·T23이 아직 배포되지 않아 모든 화면은 T34 api.js 함수(실제 supabase-js 호출)만 부른다. 확인은 가짜 api를 넣은 임시 하네스로 했다(아래 "확인").

### T34 후속 (backend 답변 D26·D27 반영, `web/js/api.js`)
- `approveAssessment`: `scoreChanges[].unit`은 **0 이상의 정수**만 받는다. 값은 `payload.units` 배열 위치다(D26). 문자열·음수는 호출 전에 `invalid_adjustment`로 거부한다. 인자 4개는 항상 보내고, 없는 값은 null이다.
- 오류 토큰 문구 추가: `already_approved`("이미 승인된 판정은 조정할 수 없습니다. 새로고침해 주세요"), `reason_too_long`("조정 사유는 1,000자 이하로 입력해 주세요"). 승인 ②에서 `stale`이 오면 문구를 "분석 결과가 바뀌어 판정을 다시 실행해야 합니다"로 덮어쓴다.
- `addDocument`: 응답에 `masked_text`가 있어도 **돌려주지 않는다**. 반환 형태는 `{document, input_version}`이다. 마스킹 본문은 `maskPreview`로만 본다.

### T25 STEP 1 참고문서·마스킹 미리보기

| 파일 | 내용 |
|---|---|
| `web/js/components/doc-upload.js` (새 파일) | 파일 선택(.pdf/.docx/.txt/.md, 10MB)과 텍스트 붙여넣기를 지원한다. 텍스트는 브라우저에서 추출한다. **pdf.js** 6.5.438: 같은 출처 워커, `isEvalSupported:false`, 쪽마다 `getTextContent`, 최대 500쪽, 진행 "n/m쪽" 표시. 암호 PDF(`PasswordException`) → 경고. 쪽당 보이는 글자가 20자 미만이면 스캔 PDF로 보고 경고를 띄운 뒤 붙여넣기 칸을 연다. **mammoth** `extractRawText`. **TXT·MD**: UTF-8을 엄격 모드로 읽고, 실패하면 EUC-KR(CP949)로 다시 읽는다. 추출 뒤 제어문자를 지우고 줄바꿈을 정리한다. 원문 기준으로 보수적으로 미리 검사한다(문서당 100,000자, 합계 100,000자, 5개). 걸리면 호출 전에 막는다. 서버 거부 문구(`document_too_long`·`document_total_limit` 등)도 그대로 표시한다. 유형 태그는 4종(SOP·규정·매뉴얼·기타)이다. 추가·삭제 전에 STEP 1 입력을 먼저 저장한다(`saveNow`). 분석이 이미 있으면 "다시 분석" 확인 대화상자를 띄우고, 승인 ① 뒤라면 "승인 ①·뒤 단계를 다시" 문구를 넣는다. 추가 결과에는 저장 글자 수와 탐지 건수(유형별)만 보여 준다. 목록에는 이름·유형·형식·글자 수·시각·탐지 건수와 삭제 버튼이 있다. 5개가 되면 파일 선택을 막는다. 파일 원본은 서버로 보내지 않는다 |
| `web/js/components/mask-preview.js` (새 파일) | "LLM 전송 미리보기(마스킹)" 패널이다. 처음에는 닫혀 있고, 열거나 다시 불러오기 전에 입력을 저장한다. 업무명·문제점·개선 희망·답변·문서별 마스킹 결과를 보여 주고, `[전화번호]` 같은 토큰은 `<mark>` **텍스트 노드**로 강조한다. 유형별 탐지 칩과 합계 건수를 표시한다. 안내 3줄: 마스킹은 끌 수 없음, 잡는 유형 6가지, 이름·주소는 잡지 못함. 문서 본문은 접이식이고 20,000자까지만 보여 준다. 문서를 추가·삭제하면 열려 있을 때 다시 불러온다 |
| `web/js/steps/step1.js` | 자리표시를 지우고 참고문서 영역과 미리보기 패널을 붙였다. **SEC-F-22 권장 1의 뒷부분**: 입력 이벤트에서 제어문자를 지워 화면 값과 저장 값이 같게 했다(커서 위치 보정 포함) |

### T26 STEP 3 판정·승인 ②

| 파일 | 내용 |
|---|---|
| `web/js/components/score-table.js` (새 파일) | 업무 단위 카드에는 번호·이름·단위 등급·평균·미확인 수·Hard-stop 배지(출처: AI 표시/키워드/판단 유형)·판정과 근거·Hard-stop 사유·접이식 단위 정보(계기·입력·형태·산출물·판단 유형·시스템·수행자·예외)가 들어간다. 그 아래 C1~C8 표(기준 이름·점수·근거 상태 태그·근거·인용)가 있다. 편집 모드에서는 점수를 0~5로 고르고(0 = 정보 없음), 바뀐 행을 강조한다. `getChanges()`는 `{unit: 배열 위치, criterion, score}`를 돌려준다. 이 밖에 `adjustmentView`(조정 이력: 등급 from→to·조정 전 버전·시각·사유·변경 목록), `ruleLogView`(교정 내역 접이식), `gradePill`, `GRADE_FULL_LABELS`(grading_rules `grade_labels`, HOLD → "보류. 판정 보류")가 있다 |
| `web/js/steps/step3.js` | 실행은 run-control을 쓴다(판정 실행 / 재판정 실행(↻) / 다시 판정은 확인 대화상자). 결과에는 대표 등급 큰 배지·등급 이름·신뢰도·단위 수·미확인 비율·Hard-stop 수를 보여 주고, "등급과 신뢰도는 AI가 아니라 규칙(grading.v1)에 따라 코드가 계산" 문구를 붙였다. 그 밖에 등급 근거, 조정 이력, 점수표, 교정 내역, HITL·위험·전제·대안·기대 효과·질문을 표시한다. **D/보류**: `report_md`를 `renderMarkdown`으로 그리고 MD로 내려받게 한다(`업무명_부적합리포트_v{n}.md`). "그대로 승인 ②를 하면 종료(부적합) 확정" 경고를 띄운다. **승인 ②**: "그대로 승인 ②"는 null 3개를 보낸다. "등급·점수 조정"은 최종 등급 선택(현재 표시)·점수 편집·사유 입력(10~1,000자 카운터)으로 이뤄진다. 바뀐 내용 요약을 보여 주고, 점수만 바꿨으면 "등급은 그대로(필요하면 고르세요)"라고 안내한다(C15). 변경이 없거나 사유 길이가 범위 밖이면 버튼을 막는다. 확인 대화상자에서는 D/보류일 때 종료를 경고한다. 등급을 바꾼 경우에만 `p_grade`를 보낸다. 오류 문구를 보여 주고, `not_latest`·`stale`·`stage_locked`·`already_approved`·`run_in_progress`이면 새로고침 버튼을 붙인다. 실행 중이거나 stale·최신 아님이면 승인을 막는다. 승인이 끝나면 A·B·C는 "STEP 4로", D·보류는 "종료(부적합)·STEP 4 열리지 않음" 안내를 보여 준다. 새 형식이 아닌 payload는 "이전 형식" 안내와 `payloadView`로 표시한다 |

### T27 STEP 4·5 PRD·승인 ③·다운로드

| 파일 | 내용 |
|---|---|
| `web/js/components/prd-view.js` (새 파일) | `PATTERN_LABELS`(6종 한국어), `isPrdPayload`, `prdSummary`(제목·기준 등급·PRD 유형·추천 패턴·패턴 근거·권장 Agent 구성(이름·역할·도구)·근거 버전), `validationView`(필수 섹션 n/15, 누락 목록 `no. 제목 (path)`, 자동 보완 1회와 요청 항목, 섹션별 ✓/✗ 접이식), `prdBody`(await `renderMarkdown(prd_md)`) |
| `web/js/steps/step4.js` | 실행은 run-control을 쓴다(PRD 생성 / 다시 생성 / 다시 생성(↻)). 결과는 요약·검증·가드레일 내역·본문이다. 승인 ③은 `approveArtifact`를 부르고, 누락 섹션이 있으면 확인 대화상자에 "n개가 비어 있는 채로 확정"을 넣는다. 승인 뒤에는 "v{n} 확정"과 STEP 5 링크를 보여 준다 |
| `web/js/steps/step5.js` | 요약은 업무명·등급·패턴·확정 버전·승인 시각·판정 버전·필수 섹션 수다. **승인 ③된 최신 PRD만** MD·HTML로 내려받는다(`업무명_PRD_v{n}.md/.html`, 금지 문자는 공백으로 바꿈). HTML은 `downloadHtml`로 만들며 머리에 등급·패턴·승인·섹션 수를 넣는다. 최신 PRD가 승인 전이면 안내만 하고 STEP 4 링크를 보여 준다. 부적합(D·보류·closed) 작업은 부적합 리포트 MD 버튼만 둔다 |
| `web/css/app.css` | T25(doc-upload·doc-list·doc-paste·doc-pending·mask-preview·pii-token·mask-chip), T24 `.md` 렌더링, T26(grade-summary·grade-big·unit-card·score-table·badge--hs·adjust·adjustment·rule-log·report), T27(prd-validation·prd-sections·prd-body) 스타일. 점수표는 최소 폭 600px에 가로 스크롤을 둔다(좁은 폭에서 근거 열이 접히던 문제를 고침). 기존 규칙은 바꾸지 않았다 |

workspace.js·run-control.js·log-panel.js는 바꾸지 않았다.

### 확인

**정적 검사**: `node --check`는 web/js 전부 통과했다. `innerHTML`·`outerHTML`·`insertAdjacentHTML`·`document.write`는 0건, `TODO(mock)`·`localStorage`·`sessionStorage`·`eval(`·`new Function`도 0건이다. 새 `console.*`는 1건(doc-upload 추출 실패 코드만)이다. style 속성은 쓰지 않았다. 정규식 수량자 >255는 0건이다. api.js 후속 변경은 Node로 확인했다(unit 문자열·음수 거부, `masked_text` 제외, 새 토큰 2개 문구).

**headless Edge + CDP 실시간 + 가짜 api 하네스**: 앱과 같은 CSP를 썼다. 임시 `web/__uitest/`, 시험 파일, 프로필은 모두 지웠고 5173 서버는 그대로 두었다. 페이로드는 T19 스키마 모양으로 만들고, 모든 문자열 칸에 `<img onerror>`·`<script>`·`javascript:` 링크·`<iframe>`을 넣었다. 결과는 **62/63 통과**다. 실패 1건은 하네스 검사식 오류(STEP 5 안내 문구에 "HTML" 글자가 들어 있음)였고, 다시 확인해 통과했다.
- STEP 1:
  - CP949 TXT가 한글로 디코드되고 CRLF가 사라진다.
  - text PDF 1쪽을 추출하고 태그 `policy`를 고를 수 있다.
  - 스캔 PDF는 경고와 함께 붙여넣기 칸이 열린다.
  - DOCX를 mammoth로 추출한다(`<script>` 글자 유지).
  - 100,001자 TXT는 호출 전에 막힌다.
  - 붙여넣기의 NUL이 사라지고 source=paste, tag=other로 간다.
  - 서버 `document_total_limit` 문구를 표시한다.
  - 5개가 되면 파일 선택이 막힌다. 삭제·확인 대화상자(승인 ① 경고)가 동작한다.
  - 미리보기에서 mark 토큰·합계 5건·문서 4개가 보인다.
  - 문제점 칸의 NUL은 입력 즉시 지워진다.
  - XSS 0·CSP 위반 0·예외 0. 콘솔에는 pdf.js `standardFontDataUrl` 경고 1회와 스캔 PDF 추출 실패 코드 로그만 있다.
- STEP 3 A:
  - 등급 A와 규칙 문구가 보이고, 단위 2개·점수 행 16개·Hard-stop 배지(키워드·AI 표시)가 있다.
  - 조정 버튼은 처음에 막혀 있다. 사유가 10자 미만이면 막히고 C15 안내가 나온다.
  - 등급 D, 점수 1건, 사유(제어문자 포함)로 조정하면 확인 대화상자에 종료 경고가 나온다.
  - 이때 `approveAssessment({grade:'D', scoreChanges:[{unit:1, criterion:'C3', score:1}], reason:'현업 확인…'})`가 호출된다.
  - 그대로 승인하면 null 3개가 간다. `already_approved` 오류 문구와 새로고침 버튼이 나온다.
- STEP 3 D: 리포트 Markdown이 렌더링되고 `<script>`는 글자로 보인다. 링크는 https만 남는다. MD 파일 이름은 `업무_부적합리포트_v1.md`, 종료 경고도 나온다.
- STEP 3 승인 완료(조정됨): "승인 ② 완료"·조정 이력(`2. 대금 지급 요청 · C3`)·"STEP 4는 열리지 않습니다"가 보이고 실행 영역은 없다.
- STEP 4: 필수 섹션 14/15, 누락 "13. 평가·테스트 (evaluation.metrics)", 자동 보완 표시, 패턴 "생성·검증"이 보인다. 본문에 iframe·img가 없고 href는 `https://example.com/x`뿐이다. 확인 대화상자에 "1개가 비어"가 나오고 `approveArtifact(prd v4)`가 호출된다.
- STEP 5:
  - 파일 이름: `주간 판매 보고 x_PRD_v4.md` / `.html`(업무명 `주간 판매/보고:"x"`).
  - MD 내용은 `prd_md`와 같다.
  - HTML에 `<script`·`on…=`·iframe·img·`javascript:` href가 없고, 내부 CSP·표·안전한 링크가 있다.
  - 부적합 작업에는 리포트 MD 버튼만 있다.
- 화면 캡처로 STEP 1·3·4 배치를 확인했다. 그때 찾은 점수표 접힘 문제는 고쳤고 다시 측정했다(행 높이 80px, 근거 열 328px).

### 수동 확인 방법 (QA, T28 배포 뒤)

| 경로 | 동작 | 기대 |
|---|---|---|
| `#/p/{id}/step/1` | PDF·DOCX·TXT 각 1개 추가(U16 파일) | 글자 수·쪽수 표시 → "문서 추가" → 탐지 건수 메시지. 목록·합계 갱신. 사이드바 STEP 2가 ↻(분석이 있었다면) |
| 같은 화면 | 이미지 PDF | "스캔·이미지 문서" 경고와 붙여넣기 칸 |
| 같은 화면 | 6번째 문서 / 합계 초과 | 파일 선택 비활성 / 합계 문구(서버 거부 시 서버 문구) |
| 같은 화면 | "미리보기 열기"(case-04 값) | `[전화번호]` 등이 강조되고, 합계 = expected_findings. 사용량(STEP 2 실행 영역)은 그대로 |
| 개발자 도구 Network | add_document 요청 | 본문에 원문 텍스트만 있고 파일 바이너리는 없다. 응답 masked_text는 화면에 쓰지 않는다 |
| `#/p/{id}/step/3` (승인 ① 뒤) | 판정 실행 → 결과 | 대표 등급·규칙 문구·단위 점수표. D/보류면 리포트와 MD 다운로드 |
| 같은 화면 | 조정 → 점수·등급 변경, 사유 9자 / 10자 | 9자면 버튼이 막힌다. 10자면 승인되고 새 버전에 조정 이력이 남는다 |
| AC-05 | case-02 → D → 그대로 승인 ② | 작업 상태 종료(부적합), STEP 4 잠김(사이드바 이유), STEP 5 리포트만 |
| AC-06 | case-01 → A → 승인 ② → STEP 4 PRD 생성 → 승인 ③ → STEP 5 | 필수 섹션 15/15와 패턴 표시. MD·HTML 다운로드 파일 이름과 내용(HTML에 `<script`·on* 0) |
| T23 XSS fixture PRD | STEP 4 화면 / STEP 5 HTML | 스크립트가 글자로 보이고 실행 0. 링크 href는 https·mailto뿐 |

### 남은 위험과 확인하지 못한 것
- 실제 서버(add_document·mask_preview·assess·prd·approve_assessment)로는 아직 확인하지 못했다(미배포). 특히 다음은 T29·T30에서 봐야 한다.
  - add_document 응답의 `findings` 모양.
  - 54000 토큰의 HTTP 상태.
  - 승인 ② 응답 `payload.grade`.
  - 승인 ①③ 뒤 run이 `completed`로 바뀐 것을 실행 영역이 "완료"로 표시하는지.
- 암호 PDF 경로(`PasswordException`)는 시험 파일을 만들지 못해 코드로만 확인했다.
- 일부 브라우저에서는 큰 PDF(수백 쪽) 추출이 오래 걸릴 수 있다. 진행 표시는 있지만 취소 버튼은 없다.
- CP949 판별은 "UTF-8 엄격 디코딩 실패 → EUC-KR"이다. 드문 인코딩(UTF-16 등)은 글자가 깨질 수 있다. 그럴 때는 붙여넣기를 쓰면 된다.
- headless에서는 `--virtual-time-budget`으로 pdf.js 워커를 기다리지 못한다. QA는 CDP 실시간 방식을 써야 한다.

### 요청 사항
- (QA, T30) U16 PDF·DOCX 파일로 실제 추출을 확인하고, 암호 PDF 1개를 가능하면 추가해 달라.
- (doc-writer, T32) README에 STEP 1 참고문서 사용법(브라우저 추출, 스캔 PDF는 붙여넣기, 마스킹 미리보기에서 이름·주소는 잡지 못함)을 넣어 달라.

---

## M3b-2 재작업 1 (QA T30 F1·F3·F4)

### 변경 파일
| 파일 | 발견 | 내용 |
| --- | --- | --- |
| `web/js/render.js` | F1 | `loadMarkdownLibs`의 `marked.use`에 `tokenizer.del` 재정의. 화면(`renderMarkdown`)과 HTML 내보내기(`markdownToSafeHtml`)가 같은 경로를 써서 둘 다 고쳐진다. |
| `web/js/components/score-table.js` | F3 | `adjustmentView`의 시각을 `formatDateTime(toIso(adj.at))`로 표시(브라우저 현지 = KST, 다른 시각과 같은 'YYYY-MM-DD HH:MM'). `toIso`(export)는 Postgres `now()::text` 형식(`2026-12-14 23:22:00.123456+00`)을 ISO로 바꾼다. 형식이 다르면 원문 그대로. |
| `web/js/workspace/workspace.js` | F4 | `displayStates(project, states)`(export) 추가. 처음 읽을 때와 `refresh()`에서 모두 적용한다. 사이드바, 잠금 화면, `progressStep`이 같은 결과를 본다. |

### F1 방침: 물결표(`~`)
- 취소선은 **`~~텍스트~~`만** 인정한다. 이중 물결이어야 하고, 안쪽 앞뒤가 공백이나 `~`이면 안 되며, 닫는 `~~` 바로 뒤에 `~`가 없어야 한다.
- 그 밖의 `~`는 모두 글자 그대로 둔다. 단일 `~`(3~4시간, 1~2회), 짝 없는 `~~`, 3개 이상 이어진 `~~~`가 여기에 해당한다.
- 줄 맨 앞의 `~~~`는 CommonMark 코드 펜스로 남는다(표준 동작이며 바꾸지 않았다).
- 이 재정의가 XSS 경로에는 영향이 없다. 출력은 여전히 DOMPurify와 2차 허용목록 재구성을 거친다.

### F4 표시 규칙 (서버 변경 없음)
- 조건: `project.status === 'closed'` 이고 서버 #19가 STEP 5를 `locked`로 주는 경우(`lock_reason`이 `need_approval_3`이든 `grade_not_eligible`이든).
- 처리: 화면에서만 STEP 5를 `done`으로 바꿔 보여 준다(`display_override: 'closed_report'` 표시를 붙인다).
- 결과: step5.js의 기존 분기("부적합 리포트 Markdown 내려받기")에 도달한다. 진행 중인 단계가 없는 종료 작업은 `#/p/{id}`로 열면 STEP 5로 간다.
- 그대로 두는 것: 진행 중(active) 작업과 STEP 1–4는 바꾸지 않는다. STEP 4는 종료 작업에서도 계속 잠긴다(AC-05).
- 권한 판단: 이것은 권한 완화가 아니다. STEP 5에는 서버 쓰기나 실행이 없다. 리포트는 RLS로 본인 assessment를 읽을 뿐이고, 승인 ③ RPC는 서버가 계속 막는다.

### 확인
- headless Edge, 실제 marked 18.4.1과 DOMPurify 3.5.1 사용: **18/18 PASS**.
  - 물결표 8종: "매주 3~4시간 … 월 1~2회" 원문 유지, `<del>` 0개. 10~20%, 짝 없는 `~`/`~~`, 줄 중간 `~~~`, 공백 낀 `~~`, 코드 안 `~`, `~~취소선~~`만 `<del>` 1개.
  - 내보내기 HTML: "3~4시간", "1~2회"가 그대로 있고 `<del>` 없음.
  - 기존 XSS 12종 재실행: 실행 0, 위험 요소 0, 속성 허용목록, href는 https/mailto만, table align·ol start 유지, 내보내기 정적 검사, CSP 위반 0.
- Node: `toIso` + `formatDateTime`(TZ=Asia/Seoul). `2026-12-14 23:22:00.123456+00`이 `2026-12-15 08:22`로 표시되고, `+09`·`Z`·`+0000` 형식도 맞게 나온다.
- Node: `displayStates`/`progressStep` 8/8 PASS.
  - closed + 두 lock_reason 모두 STEP 5 열림, 이동 대상 5.
  - active는 같은 객체 그대로 반환, 종료 작업의 STEP 4는 계속 잠김, 입력 배열 변경 없음, null 그대로 통과.
- 정적 검사: `node --check` 3개 파일 통과, innerHTML 계열 0.
- 실제 서버 호출과 Gemini 호출은 하지 않았다.
- 정리: 하네스 `web/__uitest/`와 Edge 프로필(`edgeprof5`)을 지웠고, 프로필 이름으로 찾은 내 Edge만 종료했다. 5173은 HTTP 200으로 유지된다.

### QA 재확인 방법
1. 종료(D 또는 보류) 작업을 연다. 사이드바 STEP 5가 "완료"로 보이고 링크가 열려 있어야 하며, STEP 5에서 부적합 리포트 MD를 내려받을 수 있어야 한다. STEP 4는 계속 잠겨 있어야 한다.
2. 승인 ②를 조정 승인한 작업을 연다. STEP 3 조정 이력의 시각이 KST(UTC + 9시간)로 보여야 한다.
3. 기존 `t30_c01` 작업의 PRD를 연다. 화면과 HTML 내보내기에서 "3~4시간", "1~2회"가 원문 그대로 나와야 한다.

### 요청 사항 (선택, 백엔드)
- 서버 #19가 종료 작업의 STEP 5를 `done`이나 별도 상태(예: `closed_report`)로 주면 프런트의 표시 규칙(`displayStates`)을 없앨 수 있다.
- 지금 구조로도 기능과 권한에는 문제가 없으므로 급하지 않다.
