# 수용 기준 검증 결과

최신 갱신: 2026-12-15 (M3b-2) · 검증자: qa-verifier · 원칙: 실제로 실행해 확인한 것만 통과. 상세 근거는 `_workspace/{M}/03_qa-verifier_report.md`.

환경 열: M1·M2·M3a = Supabase 클라우드(개발 프로젝트) + 로컬 웹(localhost:5173, headless Edge). 배포 URL 재확인은 M6에서 별도 열로 추가한다.

| AC | 내용 | 마일스톤 | 결과 | 날짜 | 환경 | 근거 |
|----|-----|--------|-----|-----|-----|-----|
| AC-01 | 부서 미선택 가입 불가 | M1 | 통과(M2 회귀 확인) | 2026-12-14 | 클라우드 + 로컬 웹 | 화면 제출 차단·안내·signup 요청 0건, API 직접 가입 4종 500 차단. `_workspace/M1/qa/ui_check_result.json`, `ac01_api_bypass_qa.json`, `ui_ac01_signup_no_department.png` |
| AC-02 | 승인 전 로그인 시 "승인 대기" | M1 | 통과(M2 회귀 확인) | 2026-12-14 | 클라우드 + 로컬 웹 | pending 로그인 -> `#/pending`, projects 접근 시 복귀, pending projects insert 거부. `ui_ac02_pending_screen.png`, `rls_check_result_qa.json` |
| AC-03 | run_logs에 plan/tool_call/observe | M3b-1·M3b-2 | 통과 | 2026-12-15 | 클라우드 + agent-run 배포본 + 로컬 웹 | M3b-1: UI 분석 실행(첫 로그 약 3.0초, plan·tool_call·observe 10행, 모델명 표시), REST RUN-01·04~08·PII-01. **M3b-2 후속 통과**: 재분석(답변 저장 → ↻ → 재분석 v2) → 승인 ①, 실행 중 취소("취소됨"·다시 시도·로그 증가 0), case-04 PII 화면(미리보기 합계 16 = 입력 8 + 문서 8, 원문 10종 화면·HTML·DB 0건). 참고문서 포함 분석의 `max_iterations` 실패(F2)는 재작업 1로 해소: 재배포 후 case-04 분석·재분석 각 반복 3·invalid_args 0·plan.v2(2026-12-15, `rw1_f2_*`). Gemini 4개 시나리오 약 21건. `_workspace/M3b/qa/t30_c04_*`, `ac03_*`, `rls_check_result_rerun2.json` |
| AC-04 | 승인 전 STEP 3 잠김 | M2 | 통과 | 2026-12-14 | 클라우드 + 로컬 웹 | UI: 미승인 fixture에서 STEP 3 클릭·키보드 Enter·주소 직접 접근 모두 잠김(이유 표시, 내용·artifacts 조회 없음) -> 승인 ① 확인 창 -> STEP 3 열림(M3 준비 중, 사이드바 ✓✓●, 배지 분석완료) -> STEP 1 수정 시 ↻·STEP 3 재잠김. REST AC04 12건 통과(rls_check 85/85). `_workspace/M2/qa/ac04_1~6_*.png`, `s18_stale_step2.png`, `rls_check_result.json` |
| AC-05 | D 사례 | M3b-2 | 통과 | 2026-12-15 | 클라우드 + 로컬 웹 | UI(계정 A, case-02): 분석 → 승인 ① → 판정 D(Hard-stop 2, 규칙 근거) → 부적합 리포트 화면·MD 다운로드(`…_부적합리포트_v1.md`) → 그대로 승인 ② → 작업 "종료(부적합)"·STEP 4 잠금 문구("판정 등급이 D 또는 보류라 PRD를 만들지 않습니다", agent-run 요청 0). REST AC05-01(closed, prd start 409 `stage_locked`) 통과. 재작업 1 재검증(2026-12-15)으로 F4(종료 작업 STEP 5에서 리포트 MD 다운로드, STEP 4 잠김 유지)·F5(새 D 리포트 문구) 해소(`rw1_f4_*`, `rw1_f5*`). 이미 저장된 옛 D 리포트 본문은 옛 문구 유지. `_workspace/M3b/qa/t30_c02_*`, `m3b2_rls_check.json` |
| AC-06 | A 사례 | M3b-2 | 통과(F1 재작업 1로 해소) | 2026-12-15 | 클라우드 + 로컬 웹 | UI(계정 A, case-01, 참고문서 TXT·PDF·DOCX 각 1): 분석(문서 인용 3건) → 승인 ① → 판정 A(규칙 grading.v1, 단위 3·점수 24행) → 그대로 승인 ② → PRD 필수 섹션 15/15·패턴 pipeline → 승인 ③ → STEP 5 MD·HTML 다운로드(HTML `<script`·on* 0, CSP meta 있음, 파일을 열어도 외부 요청 0). XSS fixture PRD 화면·다운로드 HTML 실행 0. F1(`3~4시간`이 `34시간`·취소선으로 표시)은 재작업 1 재검증에서 화면·HTML 다운로드 모두 원문 유지로 확인(`rw1_f1*`). Gemini 12건. `_workspace/M3b/qa/t30_c01_*`, `t30_xss*`, `t30_c01_downloaded_PRD_v1.md/.html` |
| AC-07 | 재로그인 후 동일 데이터 | M2 | 통과 | 2026-12-14 | 클라우드 + 로컬 웹 | UI: 새 작업 -> STEP 1 입력 -> 저장됨 -> 로그아웃 -> 재로그인 -> 목록에 같은 작업·상태, STEP 1 3칸·사이드바 동일, 새로고침도 동일. REST AC07 5건 통과. `ac07_1~4_*.png`, `rls_check_result.json` |
| AC-08 | A 토큰으로 B 작업 조회 거부 | M1 | 통과(M2 회귀 확인) | 2026-12-14 | 클라우드(REST) | M2 회귀: rls_check 85/85 중 AC-08 18건 통과(B의 단계 상태·save_input·복제 not_found 포함). M1: rls_check 38/38, AC08-03~13 전부 통과(조회 0건, 수정·삭제 0행, owner 위조 insert 거부). `rls_check_result_qa.json` |
| AC-09 | admin 열람 감사 | M4 | 통과(화면 T14 + REST T13) | 2026-12-15 | 클라우드 + 로컬 웹 | 화면: 관리자 로그인 후 사용자·부서·작업 열람(필터 D, 상세 1건, 로그 패널 "모델 gemini · gemini-3.5-flash-lite")·CSV 1회(RPC 1회, BOM, CRLF)·운영 화면에서 admin.list_projects 2건·view_project·view_run 감사 행 확인. 계정 A의 #/admin* 4경로 차단·admin RPC 0건. REST: check 171/171, admin-users 21/21. `_workspace/M4/qa/t14_*.png`, `_workspace/M4/03_qa-verifier_report.md` |
| AC-10 | 잘못된 모델명 -> failed, 화면 정상 | M3b-1·M3b-2 | 통과 | 2026-12-15 | 클라우드 + 로컬 웹 | UI(계정 B, `M3b AC-10` 설정을 약 0.8초 활성 → 원래 "Gemini API" 복구·확인): 재시도 배지 1/3·2/3·3/3, 패널 모델 `gemini-nonexistent-model`, 실패 문구 "모델을 찾을 수 없어 3회 재시도 후 중단했습니다…", "다시 시도" 버튼, 새로고침·이동 후에도 정상. REST: failed/`model_not_found`, 재시도 로그 3행(attempt 1~3, 404) + 최종 1행. 계정 A는 사용량이 설정 한도(20) 초과라 B로 실측. `_workspace/M3b/qa/m3b2_ac10_ui.json`, `t30_ac10_*`, `rls_check_agent.json` |
| AC-11 | 키 비노출 | M3 | 부분(M3a·M3b-1·M3b-2 범위 통과, 네트워크 탭 전체 검사는 M6) | 2026-12-15 | 클라우드 + 로컬 웹 | 정적 검사 통과(innerHTML 0 — render.js 포함, 비밀값 0, mock 0, storage 0, eval 0, vendor sha384 5/5), 관리자 화면 네트워크·저장소 키 0건, M3b-2 UI·REST 응답·로그에서 키 0건. `_workspace/M3b/03_qa-verifier_report.md` |
| AC-12 | admin-llm 응답에 key_hint만 | M3a | 통과 | 2026-12-14 | 클라우드 + 로컬 웹 + llm-proxy 배포본 | UI(테스트 관리자, 가짜 키 설정 생성·연결 테스트 invalid_key 문구·10초 내 재시험 throttled 안내·수정·키 교체·삭제): 목록 `••••`+끝4자리만, 키 칸 즉시 비움, DOM·입력·저장소·URL·콘솔·응답 본문 29건에서 키·key_secret_id·key_hint 0건, 키 원문은 create·rotate 요청 본문에만. REST AC12-01~11 통과(rls_check 128/128, 실제 키 연결 857ms). 실제 키 UI 연결 테스트 클릭은 미실행(제약). `_workspace/M3a/qa/ac12_ui_result.json`, `ac12_01~11_*.png`, `rls_check_result.json` |
| AC-13 | 일반 사용자 llm_settings 거부 | M3a | 통과 | 2026-12-14 | 클라우드(REST) + 로컬 웹 | REST 11건: A·관리자 직접 조회 403 `42501`, anon 401, 관리자 RPC 6개·서비스 전용 RPC 거부, 직접 쓰기 거부, 감사 조회 0건. UI: A가 `#/admin/llm` 직접 입력 -> `#/projects` + "관리자만 볼 수 있습니다", 관리자 RPC·llm-proxy 요청 0건. `rls_check_result.json`, `ac16_ac13_ui_result.json`, `ac13_01_user_admin_llm_blocked.png` |
| AC-14 | 활성 설정 변경 후 runs.llm | M4 | 통과 | `_workspace/M4/qa/m4_ac14_b.json` (ac14 3/3: gemini-3.6-flash 기록, setting_id 일치, 원래 활성 설정 복구) | 2026-12-15 | 오케스트레이터 갱신(M4 QA 근거) |
| AC-15 | 일일 한도 | M3b-1 | 통과 | 2026-12-14 | 클라우드 + 로컬 웹 | UI: 계정 A 20/20 후 STEP 2 한도 문구("실행 한도(20/20회)를 모두 썼습니다. 12월 15일 00:00 이후...")·사용량 표시·실행 버튼 비활성. REST AC15-01(429 user_daily_limit+reset_at·limit·used, 원래 활성 복구)·AC15-02(6/6, 143/143). `ac15_01_limit_message_ui.png`, `rls_check_limits.json` |
| AC-16 | free 티어 배너 | M3a | 통과 | 2026-12-14 | 클라우드 + 로컬 웹 | 실제 활성(free) 상태에서 로그인·가입·재설정·승인 대기·작업 목록·작업 화면·관리자 목록·관리자 화면 8곳 배너("무료 티어 사용 중 — 기밀·개인정보 입력 금지", 최상단 고정, 닫기 없음), 조회 실패 시 배너 표시(fail-safe). REST: paid 활성 -> `{paid}`, 원래 설정 복구 -> `{free}`(AC16-02·03). paid 상태의 화면 숨김 UI는 미검증(실제 설정 보호). `ac16_01~09_*.png`, `ac16_ac13_ui_result.json` |

참고: M1 범위의 AUTH-03(비밀번호 재설정 메일 흐름)은 메일 수신이 필요해 미검증.

M2 회귀 메모(2026-12-14): rls_check 85/85(AC-01 1, AC-02 7, AC-08 18 포함) + UI 로그인·로그아웃·pending 차단(작업 화면 주소 직접 접근 포함) 정상. M2 부가: 복제·삭제 확인 창·클릭재킹 iframe 가드 통과. 상세 `_workspace/M2/03_qa-verifier_report.md`.

M3a 회귀 메모(2026-12-14): rls_check 128/128(M1 38 + M2 47 + M3a 43, skipped 0) + limits 4/4 + UI 로그인·로그아웃·pending 차단·작업 목록 17건·STEP 1 사이드바 정상. 관리자 `#/admin/llm` 왕복 정상. 부가 관찰 3건(throttled 안내 잔존, `.notice--warn` 대비, autocomplete=off)은 `_workspace/M3a/03_qa-verifier_report.md`.

M3b-1 회귀 메모(2026-12-14): rls_check 143/143(M1 38 + M2 47 + M3a 43 + M3b-1, skipped 0), agent 2/2, limits 6/6 + UI 로그인·작업 생성·STEP 1 저장·사이드바·배너 정상. 정적 검사 전부 0건. 상세 `_workspace/M3b/03_qa-verifier_report.md`.


M3b-2 회귀 메모(2026-12-15): REST는 재실행하지 않고 `m3b2_rls_check.json`(158 중 144 통과, 실패 2건은 테스트 기대값 오류로 수정 → `m3b2_rls_check_nolive.json` 140/0/18) · `m3b2_limits.json` 6/6을 근거로 함. UI: 로그인·계정 전환·작업 생성·사이드바 잠금·배너 정상. 참고문서(TXT·PDF·DOCX·MD·붙여넣기·스캔 PDF 경고·5개 제한)·마스킹 미리보기·승인 ② 조정(사유 9자 차단/10자 허용) 통과. 미검증: 암호 PDF, 100,001자·합계 초과의 UI 문구. 발견 F1(마크다운 `~` 취소선, 중간)·F2(참고문서 분석 계획 거부 반복, 중간~높음)는 재작업 필요, F3~F5 낮음. Gemini 41건(A 37 · B 4). 상세 `_workspace/M3b/03_qa-verifier_report.md` M3b-2 절.
재작업 1 재검증(2026-12-15): F1~F5 모두 통과. case-04 참고문서 분석·재분석 반복 3·invalid_args 0, 문서 뒤 mask_pii 없음, 조정 이력 KST, 원문 PII 화면·DB(분석 결과) 0, 정적 검사 0건, 단위 145/145. 미관찰: 실서버 `arg_fixes`·`dropped_keys`(모델이 깨끗한 args를 냄, 단위 테스트만 근거). Gemini 13건(계정 B). 상세 `_workspace/M3b/03_qa-verifier_report.md` "M3b-2 재작업 1 재검증" 절.

## 배포 URL 재확인 (2026-12-15, M6)

환경: https://crystalmoon74.github.io/MainQuest5-AI-Agent-Review/ (GitHub Pages) + 개발 Supabase, headless Edge CDP, 계정 A. 구분: 화면 = 배포 URL에서 화면 재확인됨, REST = M4 check 171/171 등 기존 REST 근거 인용(배포 URL에서 재실행 안 함). Gemini 0. 상세 `_workspace/M6/03_qa-verifier_report.md`.

| AC | 배포 URL 재확인 | 구분 |
|----|---------------|-----|
| AC-01 | 가입 화면 열기만(필드·부서 선택 존재), 제출 안 함 | 화면(부분) + REST 인용 |
| AC-02 | 미확인 (pending 계정 미사용) | REST 인용 |
| AC-03 | 완료 작업 STEP 2 실행 로그 패널(모델·반복 4·mask_pii/도구 호출/관찰 행) 표시 | 화면 |
| AC-04 | 완료 작업 STEP 1~5 전부 열림 확인. 잠금 동작은 미확인 | 화면(부분) + REST 인용 |
| AC-05 | 미확인 (D 사례 미사용) | REST 인용 |
| AC-06 | PRD확정 작업 STEP 4·5 표시, MD 14,289 B·HTML 19,036 B 다운로드 | 화면 |
| AC-07 | 로그인 후 목록 124행·작업 단계 데이터 로드, 로그아웃 -> #/login | 화면 |
| AC-08 | 미확인 | REST 인용 |
| AC-09 | #/admin* 접근은 차단 확인. admin 열람 자체는 미확인 | 화면(차단만) + REST 인용(check 171/171) |
| AC-10 | 미확인 | REST·로컬 화면 인용 |
| AC-11 | 콘솔·CSP 위반 0, 실패 요청 0, 호스트 3개(Pages·jsdelivr SRI·Supabase). 응답 본문 키 전수 검사는 미실시 | 화면(부분) |
| AC-12 | 미확인 | REST 인용 |
| AC-13 | 일반 사용자 #/admin·/admin/users·/admin/llm 모두 #/projects 복귀 + "관리자만" 안내, admin RPC·llm-proxy 요청 0 | 화면 |
| AC-15 | 새 실행 429 문구는 실행 버튼 미클릭으로 미검증 | 미검증 |
| AC-16 | 로그인 화면 free 배너 표시 | 화면 |
