# M3b-1 QA 보고서 — 2026-12-14 (T16)

환경: Supabase 클라우드(개발 프로젝트) + agent-run·llm-proxy 배포본 + 로컬 웹 http://127.0.0.1:5173(headless Edge, 별도 프로필·포트 9450, 종료함. 서버는 그대로). 활성 설정 "Gemini API"(gemini-3.5-flash-lite)는 건드리지 않음.

## 요약: 통과 2 / 부분 1 / 실패 0 (대상 AC 3개)

| AC | 결과 | 근거 | 담당 |
|----|-----|-----|-----|
| AC-03 | **통과** (재분석·승인 ① 후속은 미검증, 아래) | UI 실행 + REST | - |
| AC-10 | **부분**: REST 통과, 실제 화면 미검증 | `rls_check_agent.json`, FE 하네스 | - |
| AC-15 | **통과** | 실제 UI(계정 A 20/20) + REST AC15-01·02 | - |

## AC-03 (UI 직접 실행, 계정 A, case-01 가상 사례)

절차: 로그인 → 새 작업 `[M3b QA] 주간 판매 실적 ...` 생성 → STEP 1 problem·goal 입력(자동 저장 "저장됨 23:23") → STEP 2 "분석 실행" 클릭 → 로그 패널 관찰 → 결과 → 추가 질문 답변 저장 → 새로고침.

| 확인 | 결과 | 근거 |
|----|----|----|
| 클릭 후 첫 로그 10초 이내 | 통과. **약 3.0초** | `ac03_ui_run.json`(first_log_ms=3034), `ac03_03_first_log.png` |
| 로그 패널 머리에 모델명 | 통과. "모델 gemini · gemini-3.5-flash-lite", 상태 "실행 중" → "승인 대기", 반복 2회, 토큰 4,414→1,255 | `ac03_04/05_*.png`, `ac03_ui_result_text.txt` |
| 로그에 plan/tool_call/observe | 통과. 새로고침 뒤에도 10행: 도구 호출·관찰(mask_pii), 계획, 도구 호출·관찰(analyze_task), 계획, 도구 호출·관찰(validate_schema), 도구 호출·관찰(save_artifact). 마스킹 "탐지 0건"(case-01은 PII 없음) | `ac03_ui_reload.json` |
| 결과 표시 | 통과. 근거 태그 집계(확인 9·추정 0·미확인 0), 요약, 업무 목적, AS-IS 3, 문제점 2, 개선 목표 2, 기대 효과, 이미 확인된 정보 칩, 확인되지 않은 사항, 분석 근거와 한계, 항목마다 태그 배지 + 인용(evidence)이 problem 원문 구절. case-01 `checks.analysis`(3개 시스템 → 매핑 → 병합 → 게시 순서, "3~4시간"·"한 달 1~2번" 문제점이 확인 태그+원문 인용, 질문 ≤5·이미 적힌 범주 재질문 없음) 충족 | `ac03_05_result.png` |
| 추가 질문 | 질문 1개(q1 예외 처리, 이유 표시). 답변 입력 → "답변 저장" → 확인 창("분석을 다시 실행해야 결과에 반영됩니다") → 저장 | `ac03_06~08_*.png` |
| 저장 후 재실행 필요 표시 | 통과. 사이드바 "↻ STEP 2 ... 재실행 필요", 안내 "STEP 1 입력이나 추가 질문 답변이 바뀌었습니다", 버튼 "재분석 실행", 승인 ① 비활성(막힘 사유 표시) | `ac03_ui_answers.json` |
| 종료 후 정리 | 실행 취소 버튼 숨김(offsetParent null), 새로고침 뒤 로그·상태 유지, DOM에 키 모양 문자열 0, localStorage는 Supabase 세션 키(`sb-<ref>-auth-token`) 1개뿐(M1부터 동일) | `ac03_ui_reload.json` |
| REST 보강(오케스트레이터 실행, 재실행 안 함) | check 143/143: RUN-01 202→awaiting_approval, iteration 2, analysis v1, model=활성 모델(LLM-10); RUN-04 동시 start 202+409 run_in_progress; RUN-05 승인 전 assess 409 stage_locked; RUN-06 취소 → cancelled, 이후 로그 증가 0; RUN-07 무인증 401·OPTIONS 204; RUN-08 202 본문 키 4개(run_id, status, provider, model)만; PII-01 가짜 PII 누출 0 + 마스킹 토큰 존재(rrn 2·phone 2·email 1…) | `rls_check_result_rerun2.json` |

**미검증(이유):**
- 재분석 실행과 그 뒤 승인 ①: 이 실행으로 계정 A의 일일 한도가 20/20이 되어 버튼이 막혔다(아래 AC-15). 00:00(KST) 이후 가능. 사용자 확인 없이 한도·설정을 바꾸지 않았다.
- 실행 중 취소 UI 1회: REST RUN-06(취소 → cancelled, 로그 증가 0)과 FE 하네스(02_frontend 차수 1-2)로만 확인. 실제 화면은 미실행.
- PII 사례(case-04)의 화면 실행: REST PII-01로 대체.
- 재시도 배지·failed 시 "다시 시도" 등은 AC-10 항 참조.

## AC-10

| 확인 | 결과 | 근거 |
|----|----|----|
| REST AC10-01 | 통과. 잘못된 모델 설정 활성 → start 202(runs.model=`gemini-nonexistent-model`, LLM-06·10) → 원래 활성 즉시 복구 → run `failed`/`model_not_found`, 재시도 error 3행(attempt 1~3, max_attempts 3, http 404, "1초·2초·4초 뒤 재시도 n/3") + 최종 error("모델을 찾을 수 없어 3회 재시도 후 중단했습니다. 관리자에게 모델 설정 확인을 요청해 주세요."), AC10-CLEANUP 원래 활성 유지 | `rls_check_agent.json` 2/2 |
| 경계면 | payload `attempt`·`max_attempts`·요약 "재시도 n/3"을 FE 로그 패널이 읽는 두 경로와 일치. 최종 문구는 FE `RUN_TOKEN_MESSAGES.model_not_found`와 동일 문구 | 02_frontend_changes 차수 1-2 표, 위 JSON |
| 화면(재시도 n/3 배지·실패 문구·"다시 시도"·앱 정지 없음) | **실제 서버 run으로는 미검증.** 그 run의 작업은 이미 소프트 삭제되어 RLS상 계정 A·B가 조회할 수 없음(A·B의 runs 조회 결과: A는 이번 QA run 1건뿐, B는 0건 — REST로 확인). 새 실행은 활성 설정을 바꿔야 해서 지시대로 하지 않음. FE 하네스(가짜 api, 같은 payload 모양)로는 개발자가 통과 확인 | |

권고: 사용자 승인 아래 관리자가 `[M3b AC-10]` 설정을 잠깐 활성화하고 계정 A로 실행하는 화면 확인 1회(Gemini 호출 0, 404는 쿼터 미소모 가정 — AI Studio 사용량 확인은 사용자 몫, C7). 또는 rls_check `agent`가 만든 작업을 삭제하지 않고 남기는 옵션을 BE에 요청.

## AC-15

| 확인 | 결과 | 근거 |
|----|----|----|
| 실제 UI | 통과. A가 20/20이 된 뒤 STEP 2에서: "오늘 사용할 수 있는 실행 한도(20/20회)를 모두 썼습니다. 12월 15일 00:00 이후 다시 시도해 주세요", 사용량 표시 "20/20회 사용 · 12월 15일 00:00 초기화", 실행 버튼("다시 분석"→"재분석 실행") disabled=true. 계약 표 문구와 동일 | `ac15_01_limit_message_ui.png`, `ac03_ui_answers.json`, REST `get_my_llm_usage` A `{used:20, limit:20}` |
| REST AC15-01 | 통과. B: 한도 = 사용량+1 설정 활성 → 1회째 202(가짜 키 invalid_key로 failed, 1건 소비) → 2회째 429 `{error:user_daily_limit, reset_at:2026-12-15T00:00:00+09:00, limit:1, used:1}` → 원래 활성 복구 | `rls_check_limits.json` 6/6 |
| REST AC15-02 | 통과. get_my_llm_usage 본인 값만, anon 401 | rerun2 |
| 실제 설정 한도 변경 | 하지 않음 |  |

관찰: 한도 단위가 Provider HTTP 요청이라 분석 1회 = 3건(plan 2 + analyze 1), 반복 2회 기준. 사용자당 20건이면 분석 약 6회가 하루 한도다. 오늘 A는 이전 REST·재작업 시험으로 이미 17건을 쓴 상태였다(실패·503 재시도도 계수). 이 때문에 T17(보안, 계정 A 실제 실행)은 자정(KST) 이후 또는 계정 B 사용을 권한다. 계정 B는 오늘 1/20.

## 정적 검사 결과

| 검사 | 결과 |
|----|----|
| innerHTML·outerHTML·insertAdjacentHTML (web/js, render.js 제외) | 0건 |
| 비밀값 패턴(AIza…·sk-…) web/ docs/ README | 0건. `service_role` 단어는 설명·감지 코드·권한 확인 SQL 문구 뿐(값 아님, M3a와 동일) |
| TODO(mock) | 0건. `web/__uitest` 잔재 없음 |
| localStorage·sessionStorage 사용(web/js) | 0건 |
| SQL 수량자 ≥3자리 (`\{[0-9]*,?[0-9]{3,}\}`, 주석 줄 제외) | 0건 |
| `user_metadata`·`?key=` | 주석 설명 뿐, 사용 코드 0건 |
| console.* | web/js: api.js·main.js·run-control.js 모두 이름·상태·토큰 또는 기존 오류 객체. 새 M3b 호출부(api.js 1055·1080·1118·1248, run-control 106)는 name/status/token만. 키·텍스트 기록 없음. 기존 `console.error(context, raw)`(api.js 102·377·383·688)는 M1~M3a 것으로 DB 오류 객체를 남김(사용자 입력 본문은 아님). functions는 console 직접 호출 grep 0건(진단 로거 경유) |

## 경계면 불일치

없음. 확인한 쌍: 202 본문 `{run_id,status,provider,model}`(RUN-08) ↔ `startRun`; 429 본문 `{error,reset_at,limit,used}` ↔ `limitMessage`; `get_my_llm_usage {used,limit,reset_at,active}` ↔ `getMyLlmUsage`; run_logs payload `attempt/max_attempts` ↔ 로그 패널; 분석 payload(근거 태그·evidence·questions) ↔ step2 새 스키마 표시(UI에서 확인, "이전 형식" 대체 표시로 떨어지지 않음).

## 발견 (실패 아님)

| # | 내용 | 담당 |
|---|-----|-----|
| N1 | AC-10 화면 확인용 run이 남지 않음. rls_check `agent`가 만든 작업이 정리 단계에서 삭제되어 UI 증빙 불가 | BE(옵션 추가) 또는 O+U(수동 확인) |
| N2 | 한도 소진이 곧 재분석·승인 ① 검증 차단. 일일 20건이 분석 약 6회라 QA·보안·재작업이 같은 계정을 쓰면 빠르게 소진 | 오케스트레이터(계정 분배, 필요 시 사용자 한도 조정) |
| N3 | 승인 ① 이후 상태·재분석 후 새 version 표시는 오늘 검증하지 못함(00:00 이후 재실행 권장, Gemini 약 3건) | QA 후속 |
| N4 | 실행 중 사이드바 STEP 2 아이콘은 "● 진행 중"(FE 기존 메모와 동일), 실행 상태는 로그 패널·실행 제어에 표시 | 참고 |

## 회귀 확인

- REST check 143/143(M1 38 + M2 47 + M3a 43 + M3b-1 신규, skipped 0). 재실행하지 않고 `rls_check_result_rerun2.json` 근거.
- UI: 로그인, 작업 목록, 새 작업 생성, STEP 1 자동 저장, 사이드바 잠김 표시(STEP 3~5 🔒·이유), 새로고침 유지 정상. 배너("무료 티어 사용 중") 상단 표시 확인(스크린샷).
- 이전 실패 항목: M3b-1 RUN-01(Gemini 400 → 재작업 1 후 해소) 재확인 = 이번 UI 실행 성공(Gemini 400·503 없음).

## Gemini 실제 호출 사용량

- QA UI 1회 실행: **3건**(plan 2 + analyze 1), 재시도·503 없음. 15건 예산 중 3건.
- 재분석·취소·PII 화면 실행 0건. 활성 설정 변경·교체·삭제 0건. 이메일·키·비밀번호는 출력·기록하지 않음.

## 증빙 파일 (`_workspace/M3b/qa/`)

`ac03_01_step1_saved.png`, `ac03_02_step2_before_run.png`, `ac03_03_first_log.png`, `ac03_04_after_run.png`, `ac03_05_result.png`, `ac03_06_answer_typed.png`, `ac03_07_confirm_dialog.png`, `ac03_08_after_answer_saved.png`, `ac03_09_reload_stale_state.png`, `ac15_01_limit_message_ui.png`, `ac03_ui_run.json`, `ac03_ui_result_text.txt`, `ac03_ui_answers.json`, `ac03_ui_reload.json`

남은 테스트 데이터: 계정 A의 작업 `[M3b QA] 주간 판매 실적...`(분석 v1 + 답변 저장으로 재실행 필요 상태). T17·T18 정리 대상.

---

# M3b-2 QA 보고서 (T30) — 2026-12-15

환경: Supabase 클라우드(개발 프로젝트) + `agent-run` 재배포본 + 로컬 웹(http://127.0.0.1:5173) + headless Edge(CDP 실시간 방식, 별도 프로필). 활성 모델 `gemini-3.5-flash-lite`. REST 결과는 다시 돌리지 않고 `m3b2_rls_check.json`(158 중 144 통과·2 실패·12 건너뜀, 실패 2건은 테스트 기대값 오류로 수정) · `m3b2_rls_check_nolive.json`(140 통과·0 실패·18 건너뜀) · `m3b2_limits.json`(6/6)를 근거로 인용한다.

## 요약: 통과 7 / 실패 0 / 부분 1 / 미검증 3 (재작업 필요 발견 2건, 낮은 발견 3건)

| AC·항목 | 결과 | 근거(실제 실행) | 비고·담당 |
|---|---|---|---|
| AC-06 전체 흐름(case-01, 참고문서 3개) | **통과** (발견 F1 있음) | UI(계정 A): 새 작업 → STEP 1 입력 → TXT·PDF·DOCX 각 1 업로드(실제 pdf.js·mammoth 추출, 한글 정상) → 분석(참고문서 검토 3건·인용 표시, 근거 확인 9·추정 1) → 승인 ① → 판정 **A**(규칙 grading.v1, 신뢰도 높음, 단위 3·점수 24행, Hard-stop 0) → **그대로 승인 ②**(요청 본문 `p_grade/p_score_changes/p_reason` 모두 null) → PRD **필수 섹션 15/15**·패턴 `pipeline`·검증 누락 0 → 승인 ③ → STEP 5 MD·HTML 다운로드. 모델이 A를 줘서 재실행·조정 없음(C16 해당 없음) | `t30_c01_*.png`, `t30_c01_*.json`, `t30_c01_downloaded_PRD_v1.md/.html` |
| 다운로드 파일 | **통과** | 파일명 `{업무명}_PRD_v1.md/.html`. HTML: `<script` 0, `on…=` 0, img·iframe·svg·link·form 0, `javascript:` 0, 외부 주소 0, CSP meta(`default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`)·referrer meta 있음. MD: `## 1.`~`## 15.` 15개 | 같은 폴더 |
| AC-05 (D 사례, case-02) | **통과** | UI: 분석 → 승인 ① → 판정 **D**(Hard-stop 2, 규칙 근거 표시) → 부적합 리포트 화면 표시(9개 절·표 1개, img·script 0) → 리포트 MD 다운로드(`…_부적합리포트_v1.md` 1,543자) → 그대로 승인 ②(확인 창에 "종료(부적합)" 경고) → 작업 목록 "종료(부적합)·등급 D". STEP 4 직접 주소·사이드바 모두 잠금 문구 "판정 등급이 D 또는 보류라 PRD를 만들지 않습니다", `agent-run` 요청 0건. REST `AC05-01`(D 승인 → closed, prd start 409 `stage_locked`)은 m3b2_rls_check에서 통과 | `t30_c02_*.png`, `t30_c02_downloaded_report.md` (F4 참고) |
| 승인 ② 조정 화면 | **통과** | UI(case-04 작업, 판정 A): 점수 1건 변경 + 사유 없음/9자 → "조정 내용으로 승인 ②" 비활성, 사유 10자 이상 → 활성. 등급 A→C 선택 시 요약 "등급 A → C · 점수 1건 변경". 확인 창 → 요청 `{p_grade:'C', p_score_changes:[{unit:0,criterion:'C1',score:2}], p_reason}` → 새 v2 승인, 조정 이력("등급 A → C … C1 5 → 2", 사유)·사이드바 STEP 4 열림. REST ADJ-01~03 통과 | `t30_c04_12~14_*.png`, `t30_c04_adj.json` (F3) |
| M3b-1 이월: 재분석 → 승인 ① | **통과** | UI: 답변 저장(확인 창) → STEP 2 ↻·"재분석 실행" → 재분석 v2 → 답변 반영(지난 답변 유지) → 승인 ① 확인 창 → 사이드바 ✓. 단, 첫 재분석은 실패(F2) | `t30_c04_06~10_*.png`, `t30_c04_appr1.json` |
| M3b-1 이월: 실행 중 취소 | **통과** | 재분석 시작 → 실행 영역 "분석 실행 중"·승인·답변 막힘 → "실행 취소" → "취소됨 — 실행을 취소했습니다"·"다시 시도", 패널 "취소됨", 8초간 로그 증가 0 | `t30_c04_07~08_*.png` |
| M3b-1 이월: case-04 PII 화면 | **통과** | 미리보기: 입력 8건 + 문서 8건 = 합계 16건(= 기대 6유형 8건 × 2), 토큰 `[주민번호]`×2·`[전화번호]` 등 `<mark>` 강조, 가짜 값 원문 10종 **0건**(화면 텍스트·전체 HTML·문서 펼친 상태·로그 상세 펼친 상태). 분석 실행 뒤 결과 화면·패널·HTML 원문 0, REST로 runs.state·run_logs·분석 artifact 원문 0. 업로드 본문은 원문 텍스트만(서버가 마스킹), 응답 `masked_text`는 화면에 쓰지 않음 | `t30_c04_02_*.png`, `t30_c04_p1b.json`, `t30_c04_p3.json` |
| AC-10 화면 실측 | **통과** | `M3b AC-10` 설정을 REST(관리자)로 활성 → 계정 **B**로 STEP 2 "분석 실행" 클릭 → run 행(model=`gemini-nonexistent-model`) 확인 직후(활성 0.83초 시점) **"Gemini API" 활성 복구**, 복구 후 목록 재조회로 활성 = "Gemini API"(`gemini-3.5-flash-lite`)만 확인. 화면: 배지 "재시도 1/3·2/3·3/3", 패널 모델 `gemini-nonexistent-model`, 로그 "…404 1초·2초·4초 뒤 재시도", 실패 문구 "모델을 찾을 수 없어 3회 재시도 후 중단했습니다. 관리자에게 모델 설정 확인을 요청해 주세요", "다시 시도" 버튼. 새로고침·STEP 1 이동·목록·STEP 2 복귀 모두 정상(앱 멈춤 없음). REST: run `failed`/`model_not_found`, 재시도 error 3행(attempt 1~3, max 3, http 404) + 최종 1행 | `m3b2_ac10_ui.json`, `t30_ac10_01~02_*.png` |
| 참고문서·마스킹 미리보기 UI | **부분** | 통과: TXT·PDF(1쪽)·DOCX·MD 추출·태그 선택·추가, 스캔(이미지) PDF 경고+붙여넣기 칸 자동 열림, 붙여넣기 문서(NUL·BEL 입력 → 요청 본문 0), 5개가 되면 파일 선택·붙여넣기 비활성·"5 / 5개", 삭제 확인 창(분석 있을 때 "↻" 안내), 요청 키 8개(파일 바이너리 없음, 텍스트만). **미검증**: 100,001자·합계 초과의 UI 문구(REST DOC-02는 통과), 암호 PDF(시험 파일 없음 — 코드 경로만), 서버 거부 문구 표시 | `t30_c01_01~03_*.png` |
| XSS fixture(T23, 계정 A) | **통과** | STEP 4: `<script>`·`<img onerror>`가 글자로 표시, `#app` 안 img·script·iframe·svg·on* 0, 실행(alert 후크) 0, `javascript:` href 0, CSP 위반 0. 승인 ③ 후 STEP 5 HTML: `<script`·`on…=`·img·iframe·`javascript:` 0, 이스케이프된 글자만, CSP meta 있음. 다운로드 파일을 브라우저로 열기: scripts 0, 실행 0, 외부 요청 0 | `t30_xss*.json/png`, `t30_xss_downloaded_PRD.*` |
| F-22(제어문자) | **통과** | STEP 1 텍스트 입력에 NUL·BEL 입력 → 칸 값에서 즉시 제거, `save_input` 요청 본문에 `\u0000`·`\u0007` 0, payload 키 `problem·goal`만(`doc_ids` 없음, C27) | `t30_f22.json` |
| AC-04 회귀 | 통과(부분 근거) | 새 작업 4건에서 승인 ① 전 STEP 3 🔒·이유 문구, 승인 ① 후 열림, 승인 ② 전 STEP 4 🔒, 승인 ③ 전 STEP 5 🔒. M2 fixture는 이미 승인됨이라 AC04 REST 12건은 skip(기존) | 사이드바 기록 |

## 발견 (재작업 필요 또는 확인 필요)

| # | 심각도 | 내용 | 재현 | 담당 |
|---|---|---|---|---|
| F1 | 중간 | **PRD 본문에서 `~`가 취소선으로 해석되어 수치가 바뀜.** "매주 3~4시간 … 월 1~2회"가 "매주 **34시간**… 월 **12회**"로 보이고 사이 문장이 `<del>`(취소선)이 됨. DOM `.prd-body del` 1개. 다운로드 HTML에도 `<del>4시간이 소요되며, …` 로 남음(MD 파일은 원문 `3~4` 유지). 한국어 범위 표기(`3~4`)가 흔해 PRD 수치 왜곡 | case-01 PRD 작업(STEP 4) 또는 `t30_c01_downloaded_PRD_v1.html`에서 "34시간" 검색. marked의 GFM 단일 `~` 취소선 때문 | frontend-dev (`render.js`의 Marked 설정: `del`을 `~~`만 인식하게 하거나 단일 `~` 이스케이프) |
| F2 | 중간~높음 | **참고문서가 있는 분석에서 계획 LLM이 `mask_pii`에 없는 인자(`kind`·`stage`·`pattern`)를 넣어 `invalid_args`로 반복 거부 → 반복 한도 소진.** case-04(문서 1건) 재분석이 `max_iterations`로 실패(run `887a9eb5`, 반복 6회, Provider 요청 7건, 로그 seq 7·9·12·14·16 `계획 거부(invalid_args): …/kind additionalProperties…`), 첫 분석도 3번 거부 + 503 재시도 후 겨우 통과(8건). 원인 추정: `extract_document` 관찰 문구 "마스킹 저장본 - mask_pii 필요"가 이미 마스킹된 문서에 mask_pii를 다시 부르게 유도하고, plan의 mask_pii args가 엄격(`additionalProperties:false`)해서 거부. 문서 없는 분석·판정·PRD는 영향 없음(2~3건). case-01(문서 3건)은 통과(5건). 사용자 입장: 한도 소모(7건)와 AC-06 참고문서 사례의 불안정 | case-04 작업 STEP 1에 가상_퇴사처리_요청메일.txt 추가 → STEP 2 분석 반복. 진단: `_workspace/M3b/qa/t30_c04_p2.json` 패널 | backend-dev(loop: 거부된 계획의 알 수 없는 키 제거 후 실행 또는 문서 마스킹 상태를 state에 반영) + prompt-engineer(plan.v1·extract_document 관찰 문구, mask_pii args 예시) |
| F3 | 낮음 | 승인 ② 조정 이력의 "조정 전 v1 · 2026-12-14 23:22"가 **UTC로 표시**됨(같은 화면의 승인 시각은 KST 2026-12-15 08:22). 날짜 포맷 도우미가 다름 | 조정 후 STEP 3의 조정 이력 줄 | frontend-dev (`score-table.js` adjustmentView) |
| F4 | 낮음 | 종료(부적합) 작업의 **STEP 5가 잠김** "승인 ③ (STEP 4 PRD 확정) 후 열립니다 → STEP 4로 가기"인데 STEP 4도 잠겨 있어 **안내가 순환**함. `step5.js`의 "부적합 작업은 리포트 MD만" 분기는 도달할 수 없음(리포트 다운로드는 STEP 3에서 가능). AC-05 기준은 충족 | case-02 종료 작업에서 STEP 5 열기 | backend-dev(단계 상태 규칙 #19) 또는 frontend-dev(문구) — 설계 결정 필요 |
| F5 | 매우 낮음 | D 리포트 본문(서버 `report_md`)이 승인 ② 뒤에도 "판정을 확정하려면 승인 2를 진행하세요"라고 말함(승인 후 stale 문구, "승인 2" 표기) | 승인된 D 작업 STEP 3 | backend-dev (`rules/report.ts`) 또는 문서 |

## 관찰 (실패 아님)

- 평가셋 대비: case-01 A(라벨 A 일치), case-02 D(일치), case-04는 모델 판정 **A**(PE 초안 라벨 B, 아직 draft — U15 확정 필요). case-04 라벨 재검토 또는 계산식 확인을 PE에 권고.
- `M3b AC-10` 설정의 사용자 한도가 20이라, 일 사용량이 20을 넘은 계정(A 39건)으로는 그 설정이 활성일 때 시작이 429로 막혀 model_not_found가 보이지 않는다. 그래서 AC-10 화면은 **계정 B**(사용량 11)로 실측했다. 실행 영역 사용량 문구가 그 사이에 "11/20회"로 잠깐 표시됨(설정 변경 중 값, 복구 후 50).
- 한도 소모가 큼: 분석 1회 = Provider 요청 2~8건(문서·거부·503 영향), 판정 2~4건, PRD 3건.
- 콘솔: 이번 실행에서 앱 예외 없음(참고문서 추출 실패 시 `[doc-upload:extract]` 코드 로그만, 첫 시도에서 내가 잘못된 파일 경로를 넘겨 1회 발생). 전체 세션 콘솔 수집은 하지 않았다(미검증).

## 정적 검사 결과 (2026-12-15)

| 검사 | 결과 |
|---|---|
| innerHTML·outerHTML·insertAdjacentHTML·document.write (web/js 전체, render.js 포함) | 0건 |
| 비밀값(AIza…·sk-…) web/ docs/ README | 0건. `service_role` 단어는 설명·감지 코드·문서 문구뿐(값 아님) |
| TODO(mock) / mock·dummy·lorem | 0건 |
| localStorage·sessionStorage | 0건 |
| SQL 수량자 ≥3자리 (주석 제외) | 0건 |
| eval( · new Function (web/js) | 0건 |
| `web/__uitest` 잔재 | 없음(`config.js config.local.js css index.html js vendor`) |
| user_metadata · `?key=` | 사용 코드 0건 |
| vendor sha384 = `web/vendor/README.md` | 5/5 일치(marked 18.4.1, DOMPurify 3.5.1, pdf.js 6.5.438 본체·워커, mammoth 1.13.1) |
| CSP | `script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`, `worker-src 'self'` 추가, CDN은 기존 supabase-js 1곳 |
| console.* | 새 M3b-2 호출(doc-upload·export·render·api 문서 함수)은 이름·상태·토큰만. 기존 `console.error(context, raw)` 패턴은 M3b-1과 동일 |

## 경계면 대조

- `add_document` 요청(키 8개: action·project_id·filename·source·mime·type_tag·byte_size·text) ↔ 서버(DOC-01 통과), 응답 `document`에 `masked_text` 없음 ↔ FE는 `{document, input_version}`만 사용. `mask_preview` `{input, docs, total_findings}` ↔ 미리보기 화면(합계 16 일치). `approve_assessment(p_artifact_id,p_grade,p_score_changes,p_reason)` ↔ 화면 요청(`unit`은 `payload.units` 배열 위치 정수). `runs`/`run_logs` payload `attempt·max_attempts` ↔ 재시도 배지. 불일치 없음.

## 회귀 확인

- REST(재실행하지 않음, 위 파일 근거): check 140/0/18, llm-live 흐름 ASSESS-01·PRD-01·APPR-01·AC05-01 통과, limits 6/6.
- UI: 로그인·로그아웃·계정 전환(A ↔ B), 작업 생성·STEP 1 자동 저장, 사이드바 잠금·완료 표시, 배너 정상.
- 이전 실패 항목: M3b-1 AC-10 화면 미검증(N1) → 이번에 해소. N2·N3(한도 소진·재분석 승인 ①) → 해소. N4 참고 유지.

## Gemini 실제 호출 사용량 (Provider 요청 단위, 사용자 일일 카운터 기준)

| 계정 | 시작 | 끝 | 소모 | 내역 |
|---|---|---|---|---|
| A | 4 | 41 | **37** | case-04: 분석 8(문서 1, 거부·503) · 취소된 재분석 2 · 실패한 재분석 7(max_iterations) · 문서 삭제 뒤 재분석 2 · 조정용 판정 2 / case-01: 분석 5(문서 3) · 판정 4 · PRD 3 / case-02: 분석 2 · 판정 2 |
| B | 11 | 15 | **4** | AC-10 화면(404 시도 4건) |
| 합계 | | | **41** (한도 50 이내) | 재작업으로 센 재실행 없음. 503은 로그에서 확인(F2 사례), 별도 재실행 안 함 |

- 활성 설정 "Gemini API"는 수정·교체·삭제하지 않았다. `M3b AC-10`을 약 0.8초 활성 → 복구, 복구 후 활성 목록 확인("Gemini API" 1개). 이메일·키·비밀번호·ref는 출력·기록하지 않음.

## 남은 테스트 데이터·fixture

- 계정 A: `[M3b-2 QA] 퇴사자 …`(분석 v2·판정 v2 조정 C 승인, STEP 4 열림), `[M3b-2 QA] 주간 판매 …`(PRD v1 확정), `[M3b-2 QA] 징계 …`(종료·D), `[M3b-2 fixture] XSS PRD 1 (A)`(승인 ③으로 소진). 계정 B: `[M3b-2 QA] AC-10 화면 …`(실패 run). 모두 T32 정리 대상(`cleanup_test_data.sql`).
- M3b-2 fixture: A의 D 판정 1·2, A 판정 1·2 모두 소진(REST가 승인함), 미승인 fixture 없음. 추가 UI 검증이 필요하면 `m3b2_fixture_assessment.sql` 재실행 필요. M2 승인 테스트 fixture 9개는 이미 분석 승인 상태라 AC04 REST는 skip.
- 오늘 남은 Gemini: A 9건(50 한도), B 35건.
- 시험 파일: `_workspace/M3b/qa/m3b2_docs/`(가상 TXT·MD·PDF·DOCX·스캔형 PDF, 개인정보 없음). 다운로드 증빙: `t30_c01_downloaded_PRD_v1.md/.html`, `t30_c02_downloaded_report.md`, `t30_xss_downloaded_PRD.md/.html`.

## 증빙 파일 (`_workspace/M3b/qa/`)

`t30_c01_01~06_*.png`(문서 3개·스캔 경고·5개·판정 결과·승인 ②·PRD 결과·STEP 5), `t30_c02_01~04_*.png`(리포트·종료·STEP 4·5 잠금), `t30_c04_01~14_*.png`(마스킹 미리보기·분석 결과·답변 저장·실행 중·취소·재분석·승인 ①·문서 삭제·조정), `t30_ac10_01~02_*.png`, `t30_xss_01~02_*.png`, `m3b2_ac10_ui.json`, `t30_*.json`.

---

# M3b-2 재작업 1 재검증 (QA T30 발견 F1~F5) — 2026-12-15

환경: 클라우드 + 재배포된 `agent-run`(plan.v2) + 로컬 웹 5173 + headless Edge(CDP 실시간 방식, 별도 프로필). REST check는 다시 돌리지 않음(근거: `m3b2_rw1_check.json`, 158 중 136 통과·0 실패·22 건너뜀). 단위 테스트는 다시 실행해 145/145 통과.

## 요약: F1~F5 모두 통과 / 회귀 통과 / 새 발견 낮음 1건

| 항목 | 결과 | 근거(실제 실행) |
|---|---|---|
| F2 참고문서 분석(계정 B, case-04, 문서 1건, 새 작업 `[M3b-2 RW1] …`) | **통과** | 1차 분석: `awaiting_approval`, 반복 3, invalid_args **0**·error 로그 0, 로그 흐름 mask_pii(자동) → plan → extract_document → plan → analyze_task → plan → validate_schema → save_artifact, `prompt_version=plan.v2+analyze.v1`, Gemini 400 없음(Provider 요청 4). 같은 작업 재분석(다시 분석 → 확인 창): analysis v2, 반복 3, error 0, Provider 요청 4. 문서 뒤 `mask_pii` 재호출 **없음**(extract_document 관찰 "개인정보 마스킹 완료 - mask_pii 를 다시 부르지 않아도 됨", masked=true). 이전 실패(반복 6·7건·max_iterations)가 사라짐. 503 등 일시 오류 없음 |
| F2 arg_fixes·dropped_keys | **미관찰(실행 근거 부족)** | 이번 두 실행에서 모델이 처음부터 깨끗한 args를 내서 plan 로그에 `arg_fixes`, tool_call 로그에 `dropped_keys`가 한 번도 생기지 않았다(필드 없음). 정리 동작 자체는 단위 테스트 `plan_args.test.mjs` 5건(run 887a9eb5 재현)으로만 확인, 실서버 근거는 없음 |
| F1 `~` 범위(계정 A, `[M3b-2 QA] 주간 판매…` PRD, Gemini 0) | **통과** | 화면 `.prd-body`: "3~4"·"1~2" 원문, "34시간"·"월 12회" 없음, `<del>` 0. 다운로드 HTML(11,659자)·MD 모두 `3~4시간`·`1~2회` 유지, `<del` 0, `<script` 0. `rw1_f1.json`, `rw1_f1_prd_screen.png`, `rw1_f1_downloaded_PRD.html/.md` |
| F3 조정 이력 시각 KST(계정 A, 조정 승인된 `[M3b-2 QA] 퇴사자…`) | **통과** | "등급 A → C · 조정 전 v1 · 2026-12-15 08:22" — 승인 시각 "2026-12-15 08:22"와 같은 KST(DB 값 2026-12-14 23:22 UTC). 이전 실패는 "2026-12-14 23:22". `rw1_f3_adjust_history.png`, `rw1_f34.json` |
| F4 종료 작업 STEP 5(계정 A, `[M3b-2 QA] 징계…` 종료·D) | **통과** | 사이드바 STEP 5 "✓ 완료", `#/p/{id}/step/5` 직접 열림, 버튼 "부적합 리포트 Markdown 내려받기" → 파일 `…_부적합리포트_v1.md`(3,050자) 실제 다운로드. STEP 4는 계속 잠김("판정 등급이 D 또는 보류라 PRD를 만들지 않습니다"), 사이드바 aria-disabled, 직접 주소에서도 잠금, agent-run 요청 0. `rw1_f4_*.png`, `rw1_f4_downloaded_report.md` |
| F5 D 리포트 문구(계정 B, case-02 새 작업 1회) | **통과(새 판정 기준)** | 새 D 판정 화면·승인 ② 뒤 모두 "D 판정이 승인으로 확정되면 … 종료(부적합)", "판정 승인 전이라면 등급·점수를 조정하고 … 승인 뒤에 다시 판단하려면 STEP 1 입력을 고쳐 …"로 나오고 "확정하려면 승인 2" 없음. 승인 ② 후 STEP 5 "완료", STEP 4 잠김. 분석(반복 1)·판정(반복 2) 모두 completed, `prompt_version=plan.v2+…`. `rw1_f5*.json/png` |
| 회귀: case-04 PII | **통과** | 새 분석 두 번 뒤 결과 화면·로그 패널·HTML 전체에 원문 10종(주민번호·전화·이메일·계좌·카드·여권 가짜 값) 0. DB: runs.state·run_logs·분석 artifact v1·v2·documents(masked_text)·projects 0. 단 `input` artifact(사용자가 입력한 원문 그대로 저장되는 STEP 1 입력)에는 원문이 있다 — 설계상 저장본이며 LLM 전송 전 마스킹은 로그(입력 마스킹 완료: rrn 2, phone 2, email 1, account 1, card 1, passport 1)로 확인. 이전 QA와 같음 |
| 회귀: 정적 검사 | **통과** | innerHTML·outerHTML·insertAdjacentHTML·document.write 0건, 비밀값 패턴 0, TODO(mock) 0, localStorage·sessionStorage 0, SQL 수량자 ≥3자리 0, eval·new Function 0 |

## 새 발견

- N1 (낮음, 실패 아님): 이미 저장된 D 리포트 본문(`report_md`)은 판정 시점에 만들어져 저장되므로, 수정 전에 판정된 작업의 STEP 5 다운로드(`[M3b-2 QA] 징계…`)에는 옛 문구("판정을 확정하려면 승인 2를 진행하세요")가 그대로 남는다. 새 판정부터 정상. 기존 작업은 STEP 1 수정 후 재판정하면 갱신된다. 조치 불필요(테스트 데이터는 정리 대상), 운영 데이터가 생긴 뒤라면 안내가 필요.
- N2 (정보): F2 정리 로그(`arg_fixes`·`dropped_keys`)는 실제 모델이 잘못된 args를 낼 때만 생겨, 이번에는 실서버 근거가 없다. 단위 테스트만 근거.

## Gemini 사용량 (사용자 일일 카운터)

| 계정 | 시작 | 끝 | 이번 재검증 소모 |
|---|---|---|---|
| B | 15 | 28 | **13**(상한 20 이내): case-04 분석 4 + 재분석 4 + case-02 분석 1 + 판정 2~4(카운터 기준 합 13) |
| A | 42 | 42 | 0 |

재작업 재실행·503 없음. 활성 설정 변경 없음.

## 남은 테스트 데이터

계정 B: `[M3b-2 RW1] …` 2건(case-04 분석 v2 승인 전 / case-02 종료·D). 모두 T32 정리 대상. 이메일·키·비밀번호·ref는 기록하지 않음.

## 증빙 (`_workspace/M3b/qa/`)

`rw1_f2_run1/2.json·png`, `rw1_f1.json`, `rw1_f1_prd_screen.png`, `rw1_f1_downloaded_PRD.html/.md`, `rw1_f3_adjust_history.png`, `rw1_f34.json`, `rw1_f4_step5_closed.png`, `rw1_f4_step4_locked.png`, `rw1_f4_downloaded_report.md`, `rw1_f5.json`, `rw1_f5_after_approve.json`, `rw1_f5_step3_report.png`.
