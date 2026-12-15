# M2 QA 보고서 — 2026-12-14

환경: Supabase 클라우드(개발 프로젝트, M2 마이그레이션 0400·0500 적용) + 로컬 웹(`python -m http.server -d web 5173`) + headless Edge 159(CDP, Node 24 WebSocket, 1440x1000). 테스트 계정 A(mq5test-a, active), pending(mq5test-pending). 비밀번호·토큰은 `.env`에서 읽어 입력만 했고 증적에 기록하지 않음(`qa/`에서 `eyJ|access_token|refresh_token` 0건, 비밀번호 문자열 포함 파일 0건 확인).

`rls_check.mjs`는 다시 실행하지 않았다. REST 판정은 오케스트레이터가 오늘 실행한 `_workspace/M2/qa/rls_check_result.json`(total 85 / passed 85 / failed 0 / skipped 0, 종료 코드 0)을 인용한다. UI 판정은 이번에 직접 실행했다.

## 요약: 통과 2 / 실패 0 / 미검증 0 (대상 AC-04, AC-07) + M1 회귀 AC-01·02·08 통과 3 — 부가 관찰 4건(실패 아님)

| AC | 결과 | 근거(명령·응답·경로) | 실패 시 재현 방법 | 담당 |
|----|-----|------------------|--------------|-----|
| AC-04 승인 ① 전 STEP 3 잠김 | **통과** | UI(미승인 fixture `[M2 fixture] 승인 테스트 3`): (1) 승인 전 사이드바 `✓1 ●2 🔒3 🔒4 🔒5`(aria-disabled=true). STEP 3 링크 클릭 → 주소 변화 없음, 사이드바 아래 "STEP 3 적합성 판정은(는) 잠겨 있습니다. 승인 ① (STEP 2 분석 결과 승인) 후 열립니다." `qa/ac04_1_click_locked_step3.png`. (2) 키보드: STEP 1에서 ArrowDown x2 → STEP 3 링크 포커스, Enter → 이동 없음 + 같은 안내, 끝에서 ArrowDown은 STEP 1로 순환, End/Home 동작. (3) 주소창 `#/p/{id}/step/3`(4·5도 동일) → "🔒 적합성 판정 — 잠겨 있습니다 / 승인 ① … 후 열립니다 / STEP 2로 가기", 내용 없음. 이 화면에서 발생한 요청은 `GET projects`, `POST rpc/project_step_states` 뿐이고 `artifacts` 조회 없음. `qa/ac04_2_direct_step3_locked.png`. (4) STEP 2 "승인 ① — 분석 결과 확정" → 확인 창("분석 결과를 승인할까요? (승인 ①)", 처음 포커스 "취소") `qa/ac04_3_approve_dialog.png` → "승인" → 요청 `POST rpc/approve_artifact` 1회 후 `projects`·`project_step_states`·`artifacts` 재조회. 사이드바 `✓1 ✓2 ●3 🔒4 🔒5`, 상단 배지 "분석완료", 안내 "승인 ①을 완료했습니다. STEP 3 적합성 판정이 열렸습니다." `qa/ac04_4_after_approve_step2.png`. STEP 3 링크 클릭 → 이동, "적합성 판정 실행과 승인 ②는 다음 단계(M3)에서 제공합니다. 준비 중입니다." `qa/ac04_5_step3_open.png`. 목록 행 "분석완료". (5) 승인 뒤 STEP 1 문제점 수정 → "입력 중…" → "저장됨" → 사이드바 `✓1 ↻2 🔒3 🔒4 🔒5`, STEP 3 주소 직접 접근도 다시 잠김 `qa/ac04_6_edit_after_approve_stale.png`. (6) ↻ 상태 fixture(승인 테스트 1)의 STEP 2: 승인 버튼 disabled + "승인 ① 이후 앞 단계(STEP 1)가 바뀌어 분석을 다시 실행해야 합니다(↻)…" `qa/s18_stale_step2.png`. REST(rls_check_result.json, AC-04 12건 전부 pass): AC04-01 단계 상태 `2:current 3:locked/need_approval_1`, 02 input 승인 `22023 invalid_stage`, 03 B가 A의 분석 승인 `P0002 not_found`·approved_at null, 04a~d artifacts PATCH/insert/DELETE/관리자 insert 모두 `403 42501`, 05 pending 승인 `403 forbidden`, 06 승인 성공·STEP 3 current·status analyzed, 06b 멱등, 07 save_input → version 2·STEP 2 stale·STEP 3 locked·status draft, 08 이전 분석 재승인 `55000 stale` | - | - |
| AC-07 재로그인 후 동일 데이터 | **통과** | UI: 새 작업 `[M2 QA] AC-07 확인 …` 생성 → `#/p/{id}/step/1`(사이드바 `●1 🔒2~5`, "아직 저장 전", `qa/ac07_1_new_step1_empty.png`) → 업무명·문제점·개선 희망 입력 → "입력 중… 잠시 후 자동 저장됩니다" → `POST rpc/save_input` 후 "저장됨 16:39", 사이드바 `✓1 ●2 🔒3~5` `qa/ac07_2_step1_saved.png`. 새로고침 후 문제점 동일. 로그아웃 → `#/login`, 로그아웃 상태에서 `#/p/{id}/step/1` 직접 접근 → `#/login`. 재로그인 → `#/projects`, 목록에 같은 업무명·"작성중" `qa/ac07_3_relogin_list.png`. 작업 열기 → 업무명·문제점·개선 희망 3칸 모두 입력값과 정확히 일치, 사이드바 상태 동일, 새로고침 후에도 동일 `qa/ac07_4_relogin_step1_restored.png`. 승인 상태 유지: fixture 3은 승인 직후 목록 "분석완료", 사이드바 ✓✓●. 입력 후 목록으로 이동 즉시 재진입 시 마지막 수정 반영(이탈 전 저장 확인). 작업은 화면에서 소프트 삭제하여 목록에서 사라짐 확인. REST(AC-07 5건 pass): AC07-01 생성+save_input v1·payload 동일, 02 연속 저장 version 1 유지·행 1개·업무명 갱신, 03 `POST /auth/v1/logout` 204, 04 재로그인 200, 05 로그아웃 전후 목록·최신 입력·단계 상태 스냅샷 동일 | - | - |
| AC-01 (M1 회귀) | 통과 | rls_check_result.json AC-01 1건 pass. UI 로그인·로그아웃·pending 화면은 이번 실행에서 정상(아래) | - | - |
| AC-02 (M1 회귀) | 통과 | rls_check_result.json AC-02 7건 전부 pass. UI: pending 계정 로그인 → `#/pending`("승인 대기 중입니다"), `#/projects`·`#/p/{id}/step/1`·`#/p/{id}/step/3` 직접 접근 모두 `#/pending`으로 복귀, artifacts·project_step_states·save_input 요청 0건 `qa/pending_blocked_workspace.png`. active 계정 로그인 → `#/projects` | - | - |
| AC-08 (M1 회귀 + M2 확장) | 통과 | rls_check_result.json AC-08 18건 전부 pass(M1 AC08-03~13 + M2 AC08-16~25: B의 단계 상태·save_input·복제 `P0002 not_found`, artifacts 0건, A 입력 불변 `payload_same:true`, anon RPC 거부, pending RPC `forbidden`) | - | - |

### M2 부가 확인 (AC 외 WS-01, SEC-03)

| 항목 | 결과 | 근거 |
|-----|-----|-----|
| 복제(W7) | 통과 | `승인 테스트 1` 복제 → "…(복사본)" 작업 생성 안내, 목록 11건, 상태 "작성중", 열기 → STEP 1에 원본 최신 입력(문제점·개선 희망) 복사, STEP 2는 "분석 실행은 다음 단계(M3)에서 제공합니다"(분석 미복사). 사이드바 `✓1 ●2 🔒3~5`. `qa/ws01_duplicate_list.png`. REST WS01-02 pass(draft, input:v1만, payload 동일) |
| 삭제 확인 창(W6) | 통과 | 삭제 클릭 → 확인 창 "작업을 삭제할까요?" 처음 포커스 "취소" `qa/ws01_delete_dialog.png`, Esc → 창 닫힘·목록 11건 유지. 다시 열어 "삭제" → "작업을 삭제했습니다.", 목록 10건, 목록에서 사라짐. 삭제한 주소(`#/p/{id}/step/1`) 직접 접근 → `#/projects` + "작업을 찾을 수 없습니다". 서버 쪽(삭제 시각 강제·되살리기 거부 `55000`·감사 로그 1건·타인 0건): WS01-03~11 pass |
| 잠긴 단계 키보드 이동(S0b) | 통과 | 위 AC-04 (2) |
| 클릭재킹(R1, SEC-F-03) | 통과 | 다른 출처(`localhost:5174`)의 iframe으로 `localhost:5173/#/projects` 로드 → "새 창에서 열어 주세요 / 새 창에서 열기"만 표시 `qa/ac_clickjack_iframe.png`. 프레임 안 `html.is-top` 없음, `#app` hidden·`display:none`, 프레임 안내 표시. 이 로드 동안의 네트워크 요청은 정적 파일과 CDN 스크립트뿐, `*.supabase.co` 요청 0건(세션·API 호출 없음) |
| pending 계정의 작업 화면 접근 차단 | 통과 | 위 AC-02 |
| 이탈 전 저장(S5, 목록으로 이동) | 통과 | 개선 희망 수정 직후 "← 목록으로" 클릭 → 재진입 시 수정 내용 저장돼 있음 |
| 상태 배지 갱신(W8) | 통과 | 승인 뒤 목록 "분석완료". STEP 1 수정 뒤 사이드바 ↻(목록 배지의 "작성중" 복귀는 rls_check AC04-07 `project_status: draft`로 확인, 화면에서 별도 캡처하지 않음) |

## T10 기준 화면 (1440x1000, 계정 A, 실제 클라우드 데이터)

| 파일 | 내용 |
|-----|-----|
| `_workspace/M2/qa/t10_projects_list.png` | 작업 목록(`#/projects`): 새 작업 입력, 검색, "전체 10건", fixture·rls_check 작업, 상태 배지 "작성중", 열기/복제/삭제 |
| `_workspace/M2/qa/t10_step1.png` | 미승인 fixture `승인 테스트 3`의 STEP 1: 상단바(← 목록으로 / 작업명 / 상태 배지), 좌측 사이드바(✓●🔒🔒🔒 + 범례), 입력 3칸·글자 수·"저장됨 16:33", 우측 "실행 로그" 패널(빈 상태, 접기 버튼) |
| `_workspace/M2/qa/t10_step2.png` | 같은 작업 STEP 2: 버전 v1·생성·"아직 승인 전", "테스트 데이터" 표시, AS-IS·개선 목표·문제점·추가 질문 목록, "승인 ① — 분석 결과 확정" 버튼. 촬영 직후 이 작업에서 승인을 실행했으므로 같은 상태는 다시 볼 수 없음(fixture 소진) |

## 정적 검사 결과

| 검사 | 결과 |
|-----|-----|
| `grep innerHTML web/js` (render.js 제외) | 0건 통과. `insertAdjacentHTML|outerHTML|document.write|eval(|new Function` 0건 |
| 비밀값 `AIza..|sk-..|service_role` (web/ docs/ README.md) | 5건 매치, 모두 비밀값 아님(config.js 주석 2, main.js 비밀 키 거부 조건·안내 문구 2, README 안내 1). 실제 키 값 0건. 통과. `web/config.local.js`는 `.gitignore:10` |
| `TODO(mock)` web/js | 0건 통과 |
| `localStorage|sessionStorage` web/js 직접 사용 | 0건 통과 |
| `user_metadata` (web, supabase/migrations) | 0건 통과(SEC-F-09) |
| `style=` 속성 | 0건(CSP 영향 없음) |
| 증적 파일 비밀값(토큰 패턴, 테스트 비밀번호) | 0건 |

## 경계면 불일치

대조: `web/js/api.js` 호출 ↔ 마이그레이션 0400·0500 ↔ backend changes(§4 D1~D14, RPC 반환 형태 표) ↔ 이번 UI 실행에서 실제로 받아 처리한 응답 ↔ rls_check_result.json.

| 호출 | 프런트가 읽는 것 | 실제 응답 | 판정 |
|-----|--------------|---------|-----|
| `project_step_states` | 5행 배열·`step`=1..5·`state`∈{done,current,locked,stale}, `lock_reason`로 안내 | rls_check AC04-01·AC07-05: 5행, `n:state/lock_reason` 일치. UI에서 5행 검사(`bad_response` 미발생)를 통과해 사이드바 렌더, 안내 문구 4종(need_input·need_approval_1/2/3) 표시 확인 | 일치 |
| `save_input` | 객체(`oneRow`), `updated_at`, payload `{problem,goal,doc_ids:[]}` | 객체 반환(AC07-01·02). UI에서 "저장됨 HH:MM" 표시. D1(내용이 같으면 변경 없음) 영향으로 같은 내용 재저장 시 `updated_at`이 이전 값 — 화면이 성공 시점 시계를 쓰는지는 관찰하지 않음 | 일치(경미 메모 아래) |
| `approve_artifact` | 객체, 성공 후 #16·#19·#20 재조회 | UI에서 승인 후 3개 재조회 요청 확인, 배지·사이드바 갱신. 오류 토큰 `stale`(AC04-08) 형태 `{code:'55000', message:'stale'}`는 api.js 토큰 표와 일치 | 일치 |
| `duplicate_project` | 객체 `data.task_name` | UI에서 `"…(복사본)" 작업을 만들었습니다` 메시지로 `task_name` 정상 사용. WS01-02 | 일치 |
| 소프트 삭제 PATCH | 1행 반환이면 성공, 0행이면 `not_found` | UI 삭제 성공, 목록에서 제외. WS01-03(1행)·WS01-04 | 일치 |
| 오류 형태 | `message`=토큰 정확 일치 시 한국어 문구, 아니면 SQLSTATE | `P0002`·`55000`·`22023`은 token message, `42501` 직접 권한 거부는 `permission denied for table …`(토큰 아님, SQLSTATE 매핑) | 일치 |
| HTTP 상태 | 프런트는 사용 안 함 | `P0002`·`55000` → **500**, `22023` → 400, `42501` → 403(D14 예측과 일치, 오케스트레이터 T9 기록과 일치). 브라우저 콘솔에 서버 오류처럼 보일 수 있음 | 불일치 아님, 인지 사항 |

## 부가 관찰 (실패 아님)

1. **fixture 상태**: 3개 모두 소진. 승인 테스트 1·2는 rls_check가 승인 후 입력을 고쳐 ↻ 상태, 3은 이번 QA에서 승인(이후 STEP 1 수정 → ↻). 미승인 fixture가 더 필요하면 `m2_fixture_artifacts.sql`을 다시 실행해야 한다.
2. **DB 잔여 데이터(정리 대상, `cleanup_test_data.sql`)**: 소프트 삭제된 `[M2 QA] AC-07 확인 …` 1건, `승인 테스트 1 (복사본)` 1건(감사 로그 `project.delete` 2건 추가 생성됨), 프런트 확인 때 삭제된 `[M2 FE check]` 1건, rls_check 작업들, fixture 3건.
3. **미분리 확인**: 자동 저장 1.5초 디바운스의 정확한 지연은 이번 CDP 입력(칸 이동 시 blur 저장이 먼저 동작)으로는 분리해 측정하지 못했다. 입력 중 "입력 중…" 표시 → 저장 1회(연속 입력 중 다중 요청 없음)와 "저장됨" 표시는 확인. 디바운스 타이밍은 frontend 하네스 결과(1.0초까지 0회, 2.2초에 1회)를 인용.
4. **`save_input` 같은 내용 재저장 시 표시 시각**: D1 때문에 `updated_at`이 바뀌지 않으므로 응답 시각을 그대로 쓰면 이전 시각이 보일 수 있다. 이번 흐름에서는 내용이 바뀐 저장만 해서 문제 없음. 화면 코드가 성공 시점 시계를 쓰는지는 확인하지 않았다.

## 미검증 항목 (ID 기준)

| 항목 | 이유 |
|-----|-----|
| S6 `beforeunload` 확인 창, `visibilitychange` 저장 | headless CDP에서 브라우저 확인 창을 확인하지 못함 |
| S11 저장 실패(네트워크 차단)·다시 시도, S12 다른 탭 삭제 후 입력, S19 두 탭 동시 승인 | 이번 범위에서 실행하지 않음(S19는 서버 쪽 멱등·`stale`을 AC04-06b·08로 확인) |
| 승인·삭제 감사 로그를 화면 흐름 직후 관리자 토큰으로 조회 | 관리자 로그인이 필요해 이번엔 실행하지 않음. rls_check WS01-10(감사 정확히 1건, actor=A, detail 키 owner_id만)으로 대체 |
| pgTAP 2개 | 실행 환경 없음(REST로 대체) |
| 모바일 폭(760px 이하) 배치, WCAG 대비 | 이번 범위 밖 |
| 같은 출처 프레임 방어 | frontend 문서의 한계(호스팅 결정 M6)대로 방어 대상 아님 |

## 회귀 확인 (이전 실패 항목)

이전 M2 QA 보고서 없음(M2 첫 검증). M1 보고서(AC-01·02·08 통과)와 비교: rls_check 85건에 M1 38건이 포함되어 전부 통과, UI 로그인·로그아웃·pending 화면·active 목록 진입 정상. 회귀 없음. M1 "작업 목록 화면은 M2 준비 중" 자리표시자는 실제 목록으로 대체됨.

## 실행 메모

- 로컬 웹 서버(5173), 클릭재킹 확인용 임시 서버(5174), headless Edge(9333)는 본인이 띄운 것만 종료했고 응답 없음을 확인함. UI 자동화 스크립트는 임시 폴더에만 있고 저장소에 포함하지 않음.
- 증적: `_workspace/M2/qa/*.png` 18장(위 표 참고), `rls_check_result.json`(오케스트레이터 생성).
- 테스트 계정 이메일은 증적에 포함되나 비밀번호·토큰은 없음.
