# M2 작업 계획: 사이드바 단계 UI, 작업 저장

작성: planner · 2026-12-14 · 근거: `MainQuest_5_PRD_v2.md` §4, §5.2, §5.3(AGT-01·02 범위 판단), §9(v2.2), §10, §12, §14, §15, §17 / M1 산출물(`_workspace/M1/01~04`, `harness_notes.md`) / 현재 코드(`supabase/migrations/2026121400{01,02,03}00_*.sql`, `web/js/{main,router,api,home,render}.js`)

## 범위

- 대상 AC: **AC-04**(승인 ① 전에 STEP 3 클릭하면 잠김), **AC-07**(로그아웃 후 재로그인해도 작업 목록과 단계 결과가 그대로)
- 대상 FR: WS-01(목록·생성·열기·복제·소프트 삭제), WS-02(자동 저장, 새로고침·재로그인 후 이어서), WS-04(상태 표시) / AGT-03 중 "단계별 승인 대기"의 **승인 수단(RPC)과 잠금 계산**만 / AUTH-04·SEC-02(새 테이블·RPC의 RLS와 거부 테스트) / SEC-08(삭제 감사) / SEC-03(클릭재킹 방어, SEC-F-03 이월분) / §10 레이아웃(사이드바·중앙·우측 로그 패널 자리·상단 배너 자리) / §13 접근성(키보드로 단계 이동)
- M2에서 만드는 DB 객체
  - 테이블: `artifacts`(단계 결과, 버전, 승인 정보)
  - 함수: `project_step_states()`(잠금·상태 계산, invoker), `save_input()`·`approve_artifact()`·`duplicate_project()`(RPC, definer), `recompute_project_status()`(artifacts 트리거, definer), projects 소프트 삭제 트리거(삭제 시각 강제, 되살리기 금지, 감사 기록)
- M2에서 **만들지 않는** 것: `runs`·`run_logs`·`llm_settings`·Edge Function(M3), 분석·판정·PRD 실제 생성(M3), 참고문서 업로드·PII 마스킹(M3, 아래 판단 3), 승인 ②의 등급·점수 조정과 사유 입력(M3), 버전 이력 화면(WS-03, P1)

### 범위 판단 근거

1. **`artifacts` 테이블은 M2에서 만든다. 승인은 RPC로 만들고, M2에서는 테스트용 분석 결과(fixture)로 검증한다.**
   - 마일스톤 메모(milestone-planning §4)에 "M2: 단계 잠금은 서버 데이터(approved_at)로 계산"이라고 되어 있다. AC-04를 "화면에서 하드코딩한 잠금"이 아니라 데이터 기반 잠금으로 증명하려면 **승인 전에는 잠기고 승인 후에는 풀리는** 두 상태를 모두 보여야 한다. STEP 2~4를 "아직 실행 전"으로만 두면 잠금이 항상 켜져 있어 계산이 맞는지 확인할 수 없다.
   - 분석 결과는 M3 에이전트가 서비스 역할로 쓴다. M2에서는 **SQL Editor 전용 fixture 스크립트**(사용자가 실행)로 테스트 계정 A의 작업에 "분석 결과(미승인)"를 넣는다. 브라우저·REST에는 artifacts 쓰기 권한을 주지 않는다(insert/update grant 없음). 그래서 M3에서 생길 쓰기 경로와 같은 조건(서비스 권한만 분석 결과를 씀)에서 테스트할 수 있다.
   - STEP 1 입력은 `artifacts(stage='input')`로 저장한다. 이렇게 하면 "앞 단계 수정 → 뒤 단계 재실행 필요(↻)" 규칙을 입력 단계까지 같은 방식으로 계산하고, M3 `analyze_task`의 입력(`task_name, problem, goal?, doc_texts[]`)을 이 행에서 읽으면 된다.
   - 승인 RPC `approve_artifact()`는 모든 stage(analysis/assessment/prd)에 공통으로 만들되, 화면의 승인 버튼은 **STEP 2(승인 ①)만** M2에서 만든다. 승인 ②(조정·사유)와 ③은 M3에서 화면과 함께 확장한다.
2. **projects.status·grade는 사용자가 직접 바꿀 수 없다(M1 계약 차이 #12). M2에서는 artifacts 트리거가 다시 계산한다.**
   - 상태를 RPC 안에서만 바꾸면 M3의 서비스 역할 쓰기(`save_artifact`)가 상태 갱신을 빠뜨릴 수 있다. SEC-F-06에서 배운 대로 호출하는 쪽의 협조에 기대지 않도록 `artifacts` insert/update 트리거에서 `recompute_project_status(project_id)`를 부른다. 상태는 항상 artifacts에서 계산되는 값이 된다.
   - grade는 "승인된 최신 판정 결과의 payload.grade"를 복사한다. 판정 payload는 서비스 역할(M3 규칙 엔진)만 쓰므로 판정 우회가 생기지 않는다.
3. **참고문서 업로드(AGT-01)와 PII 마스킹 미리보기(AGT-02)는 M3로 미룬다(범위 밖 후보).**
   - PRD §15는 M2를 "사이드바 단계 UI, 작업 저장"으로 정의하고 AC-04·07만 대상으로 한다. 두 AC 모두 업로드 없이 검증할 수 있다.
   - 업로드는 `extract_document`·`mask_pii` 도구(§6.2, M3 "도구"), Storage 버킷과 30일 원본 자동 삭제 예약 작업(D5·SEC-09), 파일 형식·크기 검증(SEC-04)이 한 묶음이다. 저장만 M2에 넣으면 "추출 텍스트만 저장" 원칙(D5)을 지킬 수 없는 중간 상태가 생긴다.
   - 대신 M2의 STEP 1 payload에 `doc_ids: []` 자리를 두고, 화면에는 "참고문서 첨부는 다음 단계(M3)에서 제공" 안내 칸만 둔다. M3 작업표가 커지므로 M3 계획 때 배치를 나누도록 확인 필요 C3에 적었다.
4. **WS-01·WS-02·WS-04는 M2에서 전부, WS-03(버전 이력·비교, P1)은 화면 제외.** artifacts에 `version` 컬럼과 "하위 결과가 생긴 뒤 입력을 고치면 새 버전" 규칙은 M2에서 만든다(M3 재실행이 이 규칙을 그대로 씀). 이력 목록·비교 화면은 범위 밖 후보.
5. **레이아웃은 §10 그대로 만들되, M3에서 채울 칸은 자리만 둔다.** 좌측 사이드바(STEP 1~5 + ✓ ● 🔒 ↻), 중앙 작업 영역, 우측 접이식 로그 패널("실행 로그는 분석 실행 후 표시됩니다" 빈 상태), 상단 배너 칸(기본 숨김, M3 LLM-08이 채움).
6. **M1 보안 이월 항목 판단**
   - **SEC-F-03 클릭재킹: M2에서 조치한다.** M2에서 처음으로 상태를 바꾸는 버튼(승인 ①, 작업 삭제, 복제)이 생긴다. 승인은 되돌릴 수 없는 HITL 행위이므로 클릭재킹 대상이 된다. 조치 비용이 작다(기본 CSS로 `#app` 숨김 → 최상위 창일 때만 표시).
   - **SEC-F-06 일부(삭제 감사)**: SEC-08이 "삭제"를 감사 대상으로 명시하고, M2에서 소프트 삭제 화면이 생긴다. 프런트 호출이 아니라 **projects 트리거**에서 기록한다(호출 쪽 협조에 기대지 않음). profiles 역할·상태 변경 트리거는 M4 그대로.
   - SEC-F-04(CSP 범위), SEC-F-08(safeUrl): M3에서 Markdown 렌더링과 함께. SEC-F-02·05: M6. SEC-F-10: M4.

### 범위 밖 후보 (만들지 않음)

| 항목 | 이유 / 시점 |
|-----|-----------|
| AGT-01 참고문서 업로드, AGT-02 마스킹 미리보기 | 판단 3. M3(도구·Storage·30일 삭제와 한 묶음) |
| 분석·판정·PRD 실제 실행, 실행 로그 내용, 취소 버튼(AGT-03·04) | M3 |
| 승인 ②의 등급·점수 조정과 사유 입력, 승인 ③ 버튼, MD/HTML 내보내기 | M3(PRD-04, AC-05·06과 함께) |
| WS-03 버전 이력 목록·이전 버전 비교 화면 | P1. 데이터(version)만 M2에서 준비. M3 이후 여유가 있을 때 |
| 삭제한 작업 되살리기·휴지통, 삭제 작업 영구 정리 | PRD 요구 없음. 보관 기간 정책 미정(C8) |
| 무료 티어 배너 내용 | M3(LLM-08, AC-16). M2는 자리만 |
| 로그인 후 원래 열던 작업 화면으로 자동 복귀 | AC-07은 "작업 목록과 단계 결과 그대로"만 요구. 원래 주소 보관에 저장소를 써야 해 보류(C13) |

## 작업

| ID | 작업 | 담당 | 소유 파일 | FR/AC | 선행 | 상태 |
|----|-----|-----|---------|-------|-----|-----|
| M2-T1 | `artifacts` 테이블 + RLS + 잠금 계산: 컬럼 `id, project_id(FK projects on delete cascade), stage('input'/'analysis'/'assessment'/'prd'), version(1부터), payload jsonb, created_by, created_at, updated_at, approved_by, approved_at`, `unique(project_id, stage, version)`. 권한: authenticated는 **select만**(insert/update/delete grant 없음, 쓰기는 RPC·서비스 역할만). RLS select = 소유 작업 & active, 또는 admin. `project_step_states(p_project_id)`(security **invoker**, stable, 계약 #19 규칙), `recompute_project_status(p_project_id)`(definer, `search_path=''`) + artifacts after insert/update 트리거 → projects.status·grade 갱신(계약 #19 표). pgTAP 허용/거부 | backend-dev | `supabase/migrations/20261214000400_artifacts.sql`, `supabase/tests/rls/artifacts.test.sql` | WS-02, WS-04, AGT-03(잠금), AUTH-04, SEC-02 / AC-04, AC-07, AC-08(확장) | - | 대기 |
| M2-T2 | 작업 RPC + 소프트 삭제 트리거: `save_input(p_project_id, p_task_name, p_payload)`(입력 검증·버전 규칙, 계약 #21), `approve_artifact(p_artifact_id)`(선행 단계·최신·재실행 필요 검사, 계약 #22), `duplicate_project(p_project_id)`(업무명 + 최신 입력만 복사, 계약 #18). projects before update 트리거: `deleted_at`은 null→값만 허용하고 값은 `now()`로 강제, 되살리기·삭제된 행 수정 거부, 삭제 시 `audit_logs` `project.delete` 기록(security definer, 계약 #17). 모든 definer 함수 `search_path=''`, EXECUTE는 authenticated만. pgTAP | backend-dev | `supabase/migrations/20261214000500_workspace_rpc.sql`, `supabase/tests/rls/workspace_rpc.test.sql` | WS-01, WS-02, WS-04, AGT-03(승인), SEC-08 / AC-04, AC-07 | T1 | 대기 |
| M2-T3 | 테스트 데이터·REST 검증: ① `m2_fixture_artifacts.sql`(SQL Editor 전용, 테스트 계정 A 이메일을 받아 `[M2 fixture]` 작업 N개(기본 3) 생성 + 입력 + **미승인 분석 결과**(`payload.fixture=true`) 삽입, 실제 사용자 이메일이면 중단하는 가드) ② `cleanup_test_data.sql`에 fixture 작업·artifacts 미리보기 추가 ③ `rls_check.mjs check`에 M2 항목 추가(아래 "QA가 쓸 REST 항목"), fixture가 없으면 해당 항목을 skip하고 안내 출력 ④ README 갱신 ⑤ changes 파일에 계약 대비 차이 기록 | backend-dev | `supabase/scripts/m2_fixture_artifacts.sql`, `supabase/scripts/cleanup_test_data.sql`, `supabase/tests/rest/rls_check.mjs`, `supabase/tests/rest/README.md`, `_workspace/M2/02_backend-dev_changes.md` | WS-01, WS-02, SEC-02 / AC-04, AC-07, AC-08 | T2 | 대기 |
| M2-T4 | 라우팅·프레임 가드: `router.js`에 패턴 라우트 `#/p/{uuid}`(현재 진행 단계로 이동), `#/p/{uuid}/step/{1-5}` 추가(uuid 형식이 아니면 목록으로). `main.js` 분기에 작업 화면 연결, 활성 사용자만. **SEC-F-03**: `index.html`/기본 CSS에서 `#app`을 숨겨 두고 `main.js`가 `window.top === window.self`일 때만 표시, 프레임 안이면 "새 창에서 열기" 안내만 | frontend-dev | `web/index.html`, `web/js/router.js`, `web/js/main.js` | WS-01, WS-02, SEC-03(SEC-F-03) / AC-04, AC-07 | - (계약은 본 문서) | 대기 |
| M2-T5 | API 래퍼 확장: 계약 #14~#22 함수 추가(`listProjects`, `createProject`, `getProject`, `deleteProject`, `duplicateProject`, `getStepStates`, `getLatestArtifact`, `saveInput`, `approveArtifact`). RPC 오류는 `error.message`의 기계용 토큰(예: `stage_locked`)을 한국어로 바꾸는 표를 둔다(계약 "오류 토큰" 표) | frontend-dev | `web/js/api.js` | WS-01, WS-02, WS-04 / AC-04, AC-07 | - | 대기 |
| M2-T6 | 내 작업 목록 화면(`#/projects`): 상태 배지(WS-04 한국어 표기)·등급 배지, 업무명 검색(클라이언트 필터), 새 작업(업무명 입력 → 생성 → STEP 1로 이동), 열기, 복제, 삭제(확인 대화상자). 빈 목록 안내. `home.js`의 자리표시자를 대체(home.js는 삭제하거나 list.js를 다시 내보내기만) | frontend-dev | `web/js/projects/list.js`, `web/js/components/status-badge.js`, `web/js/home.js` | WS-01, WS-04 / AC-07 | T5 | 대기 |
| M2-T7 | 작업 화면 셸: 상단바(브랜드·작업명·상태 배지·목록으로·로그아웃), 상단 배너 칸(기본 숨김), **좌측 사이드바**(STEP 1~5, 아이콘 ✓ ● 🔒 ↻ + 글자 상태(`aria-label`), `project_step_states` 결과로만 잠금 표시, 잠긴 단계 클릭 시 이동하지 않고 이유 안내(예: "승인 ① 후 열립니다"), 키보드 이동(Tab/화살표, `aria-current`)), 중앙 작업 영역, **우측 접이식 로그 패널**(빈 상태, 접힘 상태는 메모리에만). 잠긴 단계를 주소로 직접 열어도 내용 대신 잠금 안내 | frontend-dev | `web/js/workspace/workspace.js`, `web/js/components/sidebar.js`, `web/js/components/log-panel.js`, `web/js/components/banner.js`, `web/css/app.css` | WS-04, AGT-03(잠금 표시), §10, §13 접근성 / AC-04 | T4, T5 | 대기 |
| M2-T8 | 단계 화면: **STEP 1**(업무명·현재 업무 및 문제점·(선택) 개선 희망 사항, 글자 수 표시, 참고문서 칸은 "M3 제공" 안내, **자동 저장**: 입력 멈춘 뒤 1.5초 디바운스 + blur + 화면 이동·로그아웃 직전 즉시 저장, "저장 중…/저장됨 HH:MM/저장 실패(다시 시도)" 표시, 다시 열면 최신 입력 복원), **STEP 2**(분석 결과가 없으면 "분석 실행은 다음 단계(M3)에서 제공" 안내, 있으면 payload를 textContent로 키·값 나열 + **승인 ① 버튼**(확인 대화상자 → `approve_artifact` → 사이드바 상태 다시 읽기), 재실행 필요(↻)면 승인 버튼 비활성 + 안내), **STEP 3~5**(열려 있으면 "M3 준비 중" 안내, 판정·PRD 결과가 있으면 읽기 전용 표시). 확인 경로·기대 동작을 changes에 기록 | frontend-dev | `web/js/steps/step1.js`, `web/js/steps/step2.js`, `web/js/steps/step3.js`, `web/js/steps/step4.js`, `web/js/steps/step5.js`, `_workspace/M2/02_frontend-dev_changes.md` | WS-02, AGT-03(승인 ①) / AC-04, AC-07 | T7 | 대기 |
| M2-T9 | 클라우드 적용·실행: SQL Editor로 `…0400_artifacts.sql` → `…0500_workspace_rpc.sql` 적용, Security Advisor 경고 확인(M1 U-04 포함), 테스트 관리자가 suspended면 `resume_test_admin.sql`, `m2_fixture_artifacts.sql` 실행(작업 3개), `rls_check.mjs check --out _workspace/M2/qa/rls_check_result.json` → 종료 코드 0(M1 38건 회귀 포함), **끝나면 `suspend_test_admin.sql`**. 결과·실제 응답 예시를 backend changes "T9" 절에 기록 | **오케스트레이터+사용자** | `_workspace/M2/02_backend-dev_changes.md`(T9 절만 추가), `_workspace/M2/qa/rls_check_result.json` | SEC-02 / AC-04, AC-07, AC-08 | T3 (+T8 끝난 뒤면 UI도 바로 확인 가능) | 대기 |
| M2-T10 | 기준 화면 확정(§10 "기준 화면 1장을 먼저 만들어 확정"): 로컬 웹에서 STEP 1 화면(사이드바·로그 패널 포함)과 작업 목록 스크린샷을 사용자에게 보여 승인받음. 수정 요청이 있으면 frontend-dev 재호출(T6~T8 범위 안) | **오케스트레이터+사용자** | `_workspace/M2/qa/design_baseline_*.png` | §10 / AC-07(STEP 1 화면) | T8, T9 | 대기 |
| M2-T11 | QA: **AC-04** UI(fixture 작업에서 승인 전 STEP 3 클릭 → 🔒·이동 없음·안내, `#/p/{id}/step/3` 직접 입력 → 잠금 안내, STEP 2 승인 ① → STEP 3 열림(●), 이후 STEP 1 입력 수정 → STEP 2 ↻·STEP 3 🔒) + REST(아래 항목). **AC-07** UI(새 작업 생성 → STEP 1 입력 → "저장됨" 확인 → 로그아웃 → 재로그인 → 목록에 같은 작업·상태, STEP 1 내용·사이드바 상태 동일, 새로고침도 동일) + REST. WS-01 복제·삭제(삭제 후 목록에서 사라짐, 감사 로그 1건은 관리자 토큰으로 확인). 클릭재킹 확인(로컬 다른 포트의 iframe 페이지에서 앱이 안 보임). 정적 검사(innerHTML, localStorage/sessionStorage 직접 사용, 비밀값, `user_metadata` 권한 사용 grep(SEC-F-09)). 경계면 대조(api.js ↔ backend changes). M1 AC-01·02·08 회귀(rls_check 결과 포함) | qa-verifier | `_workspace/M2/03_qa-verifier_report.md`, `_workspace/M2/qa/**`(T9·T10 파일 제외), `docs/acceptance.md` | AC-04, AC-07 (+ AC-01·02·08 회귀) / WS-01, WS-02, WS-04, SEC-03 | T9, T10 | 대기 |
| M2-T12 | 보안 검토(변경분): artifacts RLS·grant(사용자가 analysis/assessment/prd를 쓰거나 approved_at을 직접 바꿀 수 없는지), definer RPC 3개·트리거 2개의 `search_path`·EXECUTE 권한·소유자 확인 누락, `project_step_states`(invoker)로 타인 작업 상태를 알아낼 수 있는지, `save_input` payload 크기·키 검증(저장 용량 남용), 자동 저장 연타에 따른 버전 폭증 여부, 승인 경합(두 탭 동시 승인·오래된 버전 승인), 소프트 삭제 우회(deleted_at 되돌리기·과거 시각 지정)와 감사 기록, 복제로 타인 작업 복사 가능 여부, fixture 스크립트의 실제 계정 가드, 클릭재킹 조치 효과 | security-reviewer | `_workspace/M2/04_security-reviewer_findings.md` | AUTH-04, SEC-02, SEC-03, SEC-08 | T11 | 대기 |
| M2-T13 | 문서화: README에 "M2 마이그레이션 적용·fixture·검증 절차" 절과 화면 사용법(작업 목록·단계 메뉴·자동 저장), CHANGELOG M2 항목, PROGRESS M2 행(통과 AC) 갱신 | doc-writer | `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M2 종료 갱신), `_workspace/M2/05_doc-writer_summary.md` | (문서) AC-04, AC-07 결과 반영 | T12 | 대기 |

### 실행 차수 (병렬 가능 묶음)

| 차수 | 작업 | 비고 |
|-----|-----|-----|
| 1 | backend T1~T3 한 호출 ∥ frontend T4~T8 한 호출 | 소유 파일 겹침 없음. 프런트는 계약만 보고 구현(목 데이터 금지. 실제 확인은 T9 뒤) |
| 2 | T9(오케스트레이터+사용자) | SQL Editor 작업 2회(마이그레이션, fixture) + 테스트 관리자 resume/suspend |
| 3 | T10(오케스트레이터+사용자) | 수정 요청 시 frontend-dev 재호출 후 다시 확인 |
| 4 | T11 → T12 → T13 | QA 실패 시 담당 재호출(최대 2회). fixture 작업은 승인하면 다시 쓸 수 없으므로 QA가 더 필요하면 오케스트레이터에게 fixture 재실행을 요청 |

### 파일 소유권 요약

- backend-dev: `supabase/migrations/20261214000400_*.sql`, `…0500_*.sql`, `supabase/tests/rls/artifacts.test.sql`, `supabase/tests/rls/workspace_rpc.test.sql`, `supabase/scripts/m2_fixture_artifacts.sql`, `supabase/scripts/cleanup_test_data.sql`, `supabase/tests/rest/**`, `_workspace/M2/02_backend-dev_changes.md`(T9 절 제외)
- frontend-dev: `web/**`, `_workspace/M2/02_frontend-dev_changes.md`
- 오케스트레이터(+사용자): `_workspace/M2/02_backend-dev_changes.md`의 T9 절, `_workspace/M2/qa/rls_check_result.json`, `_workspace/M2/qa/design_baseline_*.png`
- qa-verifier: `_workspace/M2/03_*`, `_workspace/M2/qa/**`(위 오케스트레이터 파일 제외), `docs/acceptance.md`
- security-reviewer: `_workspace/M2/04_*`
- doc-writer: `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M2 종료 갱신), `_workspace/M2/05_*`
- planner: 본 파일, `docs/PROGRESS.md`(M2 시작 표시만)
- prompt-engineer: M2 작업 없음. (M3에서 analysis/assessment/prd payload 스키마를 정하면 STEP 2~4 표시를 그 스키마에 맞춤)
- M1 마이그레이션 3개는 고치지 않는다(추가만). projects 컬럼 grant 변경이 필요하면 `…0500`에서 한다.

## API 계약 (프런트-백엔드 경계)

M1 계약 #1~#13은 그대로 유효하다(`_workspace/M1/01_planner_tasks.md`, 차이는 `_workspace/M1/02_backend-dev_changes.md` §4). 아래는 M2에서 추가하는 #14~#25다.

공통 규칙
- 모든 호출은 `web/js/api.js`를 거친다. `{ data, error }`, `error = { code, message(한국어) }`.
- **RPC 오류 형식**: 백엔드는 `raise exception '<토큰>' using errcode = '<SQLSTATE>'`로 던진다. PostgREST 응답의 `code`는 SQLSTATE, `message`는 아래 토큰이다. api.js는 `message` 토큰으로 한국어 문구를 고르고, 모르는 토큰이면 SQLSTATE로 고른다. HTTP 상태는 PostgREST 매핑에 따르므로 T9에서 실제 값을 기록한다(프런트는 HTTP 상태로 분기하지 않는다).
- 타인 작업·삭제된 작업·없는 작업은 구별하지 않고 `not_found`로 응답한다(존재 여부 노출 방지, AC-08과 일관).
- 비활성(pending·suspended) 사용자는 모든 M2 RPC에서 `42501 forbidden`.

### 단계·stage 대응과 상태 규칙

| STEP | stage | 승인 | 비고 |
|-----|------|-----|-----|
| 1 업무 입력 | `input` | 없음 | 사용자가 `save_input`으로 씀 |
| 2 업무 분석 | `analysis` | 승인 ① | M3 에이전트(서비스 역할)가 씀. M2는 fixture |
| 3 적합성 판정 | `assessment` | 승인 ② | M3. payload.grade(A/B/C/D/HOLD)는 규칙 엔진 값 |
| 4 PRD 생성 | `prd` | 승인 ③ | M3 |
| 5 결과·내보내기 | (없음) | - | 승인 ③ 뒤 열림 |

**최신**: stage별 version이 가장 큰 행. **재실행 필요(stale)**: 어떤 stage의 최신 행 `created_at`이 바로 앞 stage 최신 행의 `updated_at`보다 이르면 stale. (앞 stage가 새 버전으로 바뀌었다는 뜻)

**단계 상태 계산** (`project_step_states`, 각 STEP의 `state`는 우선순위 locked > stale > done > current 중 하나)

| STEP | locked 조건 (lock_reason) | done 조건 |
|-----|-----|-----|
| 1 | 없음 | 최신 input의 `payload.problem`이 공백이 아님 |
| 2 | STEP 1이 done 아님 (`need_input`) | 최신 analysis가 승인됨 & stale 아님 |
| 3 | STEP 2가 done 아님 (`need_approval_1`) | 최신 assessment가 승인됨 & stale 아님 |
| 4 | STEP 3이 done 아님 (`need_approval_2`) 또는 승인된 grade가 D/HOLD (`grade_not_eligible`) | 최신 prd가 승인됨 & stale 아님 |
| 5 | STEP 4가 done 아님 (`need_approval_3`) | 없음(열리면 `current`) |

- 위 표에서 locked가 아니고 최신 행이 stale이면 `stale`(↻), 승인되면 `done`(✓), 그 밖(결과 없음·미승인 포함)은 `current`(●).
- 예: 분석 승인 뒤 STEP 1을 고치면(입력 새 버전) → STEP 2 `stale`(↻), STEP 3 `locked`(🔒).

**projects.status·grade 재계산** (`recompute_project_status`, artifacts 변경 트리거)

| 조건 (위에서부터 첫 번째) | status | grade |
|-----|-----|-----|
| STEP 3 done & grade ∈ {D, HOLD} | `closed` (종료(부적합)) | 승인된 판정 payload.grade |
| STEP 4 done | `prd_final` (PRD확정) | 〃 |
| STEP 3 done | `judged` (판정완료) | 〃 |
| STEP 2 done | `analyzed` (분석완료) | null |
| 그 밖 | `draft` (작성중) | null |

### 계약 표

| # | 엔드포인트/테이블 | 요청 (supabase-js) | 응답 | 오류 |
|---|----|----|----|----|
| 14 | `projects` 목록 | `from('projects').select('id,task_name,status,grade,created_at,updated_at').is('deleted_at', null).order('updated_at', { ascending: false })` | `[{ id, task_name, status:'draft'\|'analyzed'\|'judged'\|'prd_final'\|'closed', grade:null\|'A'\|'B'\|'C'\|'D'\|'HOLD', created_at, updated_at }]`. 검색은 화면에서 task_name 부분 일치 필터 | 네트워크 → `network`. 0건이면 빈 목록 안내 |
| 15 | `projects` 생성 | `from('projects').insert({ task_name }).select('id,task_name,status,grade,created_at,updated_at').single()` | 새 행(status `draft`) → `#/p/{id}/step/1` | 업무명 1~200자 위반 `23514` → "업무명은 1~200자로 입력해 주세요" / 비활성 `42501` |
| 16 | `projects` 한 건 | `from('projects').select('id,task_name,status,grade,created_at,updated_at').eq('id', id).is('deleted_at', null).maybeSingle()` | 행 또는 `null` | `null` → "작업을 찾을 수 없습니다" 후 목록으로 |
| 17 | `projects` 소프트 삭제 | `from('projects').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null).select('id')` | `[{ id }]` 1건. 서버 트리거가 `deleted_at = now()`로 덮어쓰고 `audit_logs`에 `{ action:'project.delete', target: id, detail:{ owner_id } }` 기록(업무명 등 내용은 넣지 않음) | 0건 → 이미 삭제됐거나 권한 없음 → "작업을 찾을 수 없습니다" / 삭제된 행을 되살리거나 수정 → `55000 project_deleted` (화면에서는 호출하지 않음) |
| 18 | RPC `duplicate_project` | `rpc('duplicate_project', { p_project_id })` | 새 projects 행. `task_name = 원본 + ' (복사본)'`(200자 넘으면 자름), 원본의 **최신 input만** version 1로 복사, 분석·판정·PRD·승인은 복사하지 않음 → status `draft` | `P0002 not_found` / `42501 forbidden` |
| 19 | RPC `project_step_states` | `rpc('project_step_states', { p_project_id })` | 항상 5행, step 순: `[{ step:1..5, stage:'input'\|'analysis'\|'assessment'\|'prd'\|null, state:'done'\|'current'\|'locked'\|'stale', lock_reason:null\|'need_input'\|'need_approval_1'\|'need_approval_2'\|'grade_not_eligible'\|'need_approval_3', artifact_id:uuid\|null, version:int\|null, approved_at:timestamptz\|null }]` | `P0002 not_found`(타인·삭제·없음; invoker라 RLS로 안 보임) / `42501 forbidden` |
| 20 | `artifacts` 최신 1건 | `from('artifacts').select('id,project_id,stage,version,payload,approved_by,approved_at,created_at,updated_at').eq('project_id', id).eq('stage', stage).order('version', { ascending: false }).limit(1).maybeSingle()` | 행 또는 `null`. 관리자는 모든 작업 select 가능(M4에서 사용) | 타인 작업 → `null` |
| 21 | RPC `save_input` | `rpc('save_input', { p_project_id, p_task_name: string\|null, p_payload: { problem: string, goal: string\|null, doc_ids: [] } })` | 저장된 input artifacts 행(#20 형태). `p_task_name`이 null이 아니면 projects.task_name도 같은 트랜잭션에서 갱신. **버전 규칙**: 최신 input보다 늦게 만든 analysis가 없으면 최신 input 행을 그대로 고침(같은 version, updated_at 갱신) / 있으면 version+1 새 행. 빈 문자열 problem도 저장 가능(작성 중), done 판정만 안 됨 | `22023 invalid_payload`(허용 키 `problem, goal, doc_ids` 외의 키, 타입 불일치, `doc_ids`가 빈 배열이 아님 — M2는 업로드 없음) / `22023 payload_too_long`(problem 20,000자·goal 5,000자 초과) / `22023 invalid_task_name`(1~200자 위반) / `55000 project_deleted` / `P0002 not_found` / `42501 forbidden` |
| 22 | RPC `approve_artifact` | `rpc('approve_artifact', { p_artifact_id })` | 승인된 artifacts 행(`approved_by = auth.uid()`, `approved_at = now()`). 트리거가 projects.status 재계산 → 화면은 #19 다시 호출. 이미 승인된 최신 행이면 그대로 돌려줌(멱등) | `22023 invalid_stage`(input 승인 시도) / `55000 not_latest`(최신 version 아님) / `55000 stale`(재실행 필요 상태) / `55000 stage_locked`(해당 STEP이 locked) / `55000 project_deleted` / `P0002 not_found` / `42501 forbidden` |
| 23 | `artifacts` 직접 쓰기 | `from('artifacts').insert/update/delete(...)` | - | 모든 사용자(관리자 포함) `42501` (grant 없음). 화면에서 호출하지 않음 — REST 거부 테스트용 |
| 24 | `audit_logs` (관리자 확인용) | `from('audit_logs').select('*').eq('action','project.delete')` | 관리자만 행. QA가 삭제 감사 확인에 사용 | 일반 사용자 `[]` |
| 25 | fixture (서버 내부, SQL Editor 전용) | `m2_fixture_artifacts.sql`에서 테스트 계정 이메일 지정 | `[M2 fixture] 승인 테스트 n` 작업 N개, 각각 input(problem 채움) v1 + analysis v1(`payload = { fixture: true, as_is: [...], problems: [...], goals: [...], questions: [] }`, 미승인) | 테스트 이메일 패턴(`mq5test-%@example.test`)이 아니면 예외로 중단 |

### 오류 토큰 → 화면 문구 (api.js 표)

| 토큰 | 문구 |
|-----|-----|
| `not_found` | 작업을 찾을 수 없습니다 |
| `forbidden` | 권한이 없습니다 |
| `invalid_payload` | 입력 형식이 올바르지 않습니다. 새로고침 후 다시 시도해 주세요 |
| `payload_too_long` | 입력이 너무 깁니다 (문제점 20,000자, 개선 희망 사항 5,000자 이하) |
| `invalid_task_name` | 업무명은 1~200자로 입력해 주세요 |
| `project_deleted` | 삭제된 작업입니다 |
| `invalid_stage` | 이 단계는 승인 대상이 아닙니다 |
| `not_latest` | 최신 결과만 승인할 수 있습니다. 새로고침해 주세요 |
| `stale` | 앞 단계가 바뀌어 다시 실행해야 합니다 |
| `stage_locked` | 앞 단계 승인 후 진행할 수 있습니다 |

### QA가 쓸 REST 항목 (T3에서 `rls_check.mjs`에 추가, ID는 예시)

| ID | 확인 | 기대 |
|----|-----|-----|
| AC04-01 | A: fixture 작업의 `project_step_states` | STEP 2 `current`, STEP 3 `locked`/`need_approval_1` |
| AC04-02 | A: `approve_artifact`(input 행) | `invalid_stage` |
| AC04-03 | B: A의 fixture analysis 승인 | `not_found`, 승인 안 됨 |
| AC04-04 | A: artifacts `approved_at` 직접 PATCH / analysis 직접 insert | `42501` |
| AC04-05 | pending: `approve_artifact` | `42501 forbidden` |
| AC04-06 | A: fixture analysis 승인 | 성공, STEP 2 `done`, STEP 3 `current`, projects.status `analyzed` |
| AC04-07 | A: 그 작업 `save_input`(문제점 수정) | input version 2, STEP 2 `stale`, STEP 3 `locked`, status `draft` |
| AC04-08 | A: 이전 analysis 다시 승인 | `stale` |
| AC07-01 | A: 작업 생성 + `save_input` → 로그아웃(`POST /auth/v1/logout`) → 재로그인 → #14·#20·#19 | 같은 작업·같은 payload·같은 단계 상태 |
| AC07-02 | A: `save_input` 연속 2회(하위 결과 없음) | version 1 유지(행 1개) |
| WS01-xx | 복제(타인 작업 `not_found`, 원본 input만 복사), 소프트 삭제(목록 제외, 되살리기 `55000`, 관리자 토큰으로 `project.delete` 감사 1건), 일반 사용자 projects.status 직접 PATCH `42501`(회귀) | |
| AC08-xx | B: A 작업의 `project_step_states`·artifacts select·`save_input`·`duplicate_project` | 모두 `not_found` 또는 `[]` |

## 사용자 결정 (2026-12-14)

| 항목 | 결정 |
|-----|-----|
| P5 artifacts 명세 | **반영** — PRD v2.3 §9 |
| C3 M3 분할 | **M3a(LLM 설정, AC-12·13·16) / M3b(업로드·마스킹·루프·도구·로그·한도, AC-03·05·06·10·15)** — PRD §15, PROGRESS 반영. 업로드는 M3b |
| 나머지 C1~C14 | 작업표 가정대로 |
| 작업표 전체 | **승인** (2026-12-14). 실행: backend T1~T3 ∥ frontend T4~T8 → T9 → T10 → T11 → T12 → T13 |

## 확인 필요 / PRD 변경 제안

### 확인 필요

| # | 항목 | 가정(이대로 진행) |
|---|-----|--------------|
| C1 | AC-04 검증 방식 | artifacts·승인 RPC를 M2에 만들고, 분석 결과는 SQL Editor fixture(테스트 계정 전용)로 넣어 "승인 전 잠김 → 승인 후 열림"을 둘 다 확인한다. fixture 실행은 사용자가 SQL Editor로 한다(T9). 대안(STEP 2~4를 항상 잠금으로만 표시)은 데이터 기반 잠금을 증명하지 못해 채택하지 않음 |
| C2 | 승인 ②(등급·점수 조정 + 사유 필수)와 승인 ③ 화면 | M3. M2의 `approve_artifact`는 조정 없는 승인만 처리한다. M3에서 조정용 RPC를 추가하거나 인자를 늘린다 |
| C3 | AGT-01 업로드·AGT-02 마스킹 미리보기 | M3로 미룬다. **M3는 대상 AC가 8개라 이미 크다.** M3 계획 때 "M3a: LLM 설정·Vault·연결 테스트(AC-12·13·16)" / "M3b: 문서 업로드·추출·마스킹 + 루프·도구·로그(AC-03·05·06·10·14·15)"처럼 배치를 나누는 것을 권장. 만약 M2에 넣기를 원하면 Storage 버킷·documents 테이블·업로드 화면만 추가하는 작업 2개(backend 1, frontend 1)가 늘어난다 |
| C4 | WS-03 버전 이력 화면 | 범위 밖(P1). version 데이터는 M2에서 쌓인다 |
| C5 | 입력 길이 제한 | 업무명 1~200자(M1과 같음), 현재 업무 및 문제점 20,000자, 개선 희망 사항 5,000자. 참고문서 100k자(AGT-01)와 별도. 사내 업무 설명 길이 기준이 따로 있으면 알려 주면 반영 |
| C6 | 자동 저장 방식 | 입력을 멈춘 뒤 1.5초 + 칸을 벗어날 때 + 화면 이동·로그아웃 직전. 하위 결과(분석)가 생기기 전까지는 같은 버전을 덮어써서 버전이 쌓이지 않게 함. 두 탭에서 동시에 고치면 나중 저장이 이긴다(충돌 감지 없음) |
| C7 | 복제 범위 | 업무명 + " (복사본)"과 최신 입력만 복사. 분석·판정·PRD와 승인은 복사하지 않음(다시 실행·승인 필요) |
| C8 | 삭제한 작업 | 목록에서만 사라지고 DB에는 남는다(소프트 삭제, 감사 기록). 되살리기 화면 없음. 삭제 작업을 언제 영구 삭제할지는 PRD에 없음 → M6 보관 정책(SEC-09)에서 결정 |
| C9 | fixture를 운영 겸용 프로젝트에 넣는 것 | 테스트 계정 A의 `[M2 fixture]` 작업에만 넣고, `cleanup_test_data.sql`로 M6 전에 지운다(M1 C2 결정과 같은 처리) |
| C10 | M1 보안 이월 반영 | SEC-F-03(클릭재킹)과 SEC-F-06 일부(삭제 감사 트리거)를 M2에서 조치. SEC-F-04·08은 M3, SEC-F-02·05는 M6, SEC-F-10과 profiles 감사 트리거는 M4 |
| C11 | 판정 D/HOLD 시 `closed`와 STEP 4 잠금 | 규칙은 M2에서 만들고(계약 #19 표), 실제 동작 확인은 M3 AC-05에서 한다 |
| C12 | STEP 1 "완료(✓)" 기준 | 현재 업무 및 문제점이 비어 있지 않으면 완료. 별도 "제출" 버튼 없음(자동 저장). STEP 2는 STEP 1이 완료돼야 열린다 |
| C13 | 재로그인 후 원래 화면 복귀 | 하지 않음. 로그인하면 작업 목록으로 간다(M1 동작 유지). AC-07은 목록과 단계 결과가 남아 있는지를 본다 |
| C14 | 사전 조건 | M1 남은 사용자 작업(테스트 관리자 정지 상태 유지, 실제 관리자 부트스트랩, Auth 비밀번호 정책 강화)은 M2를 막지 않는다. 단 T9에서 테스트 관리자를 resume → check → **suspend**하는 순서를 지킨다 |

### PRD 변경 제안 (사용자 승인 필요, 경미)

| # | 위치 | 제안 | 이유 |
|---|-----|-----|-----|
| P5 | §9 `artifacts` | 컬럼에 `created_by`, `created_at`, `updated_at` 추가, `stage` 값을 `input`/`analysis`/`assessment`/`prd`로 명시, `(project_id, stage, version)` 유일. RLS 칸에 "쓰기는 RPC·서비스 역할만" 추가 | 재실행 필요(↻) 판단과 목록 정렬에 시각이 필요하다. STEP 1 입력을 같은 테이블에 버전으로 두어 "앞 단계 수정 → 뒤 단계 재실행 필요" 규칙을 한 방식으로 계산한다. 사용자가 analysis 등을 직접 쓰면 HITL·판정을 우회할 수 있어 쓰기 경로를 막는다 |

승인되지 않으면 P5는 구현 내부 명세로만 두고 PRD는 그대로 둔다(동작은 같음). 마일스톤 내용(§15)은 바꾸지 않는다. AGT-01·02는 §15에서 원래 M3 "도구"에 속한다고 읽을 수 있어 PRD 변경이 필요 없다.

## T10 기준 화면 확정 (2026-12-14, 사용자 승인)

사용자가 아래 3장을 기준 화면으로 확정함. 이후 화면(M3a 관리자 LLM 설정, M3b 로그 패널, M4 관리자 페이지)은 이 레이아웃·토큰·컴포넌트를 따른다.
- `_workspace/M2/qa/t10_projects_list.png` — 작업 목록
- `_workspace/M2/qa/t10_step1.png` — 작업 화면 3단(사이드바 / 본문 카드 / 실행 로그 패널), STEP 1
- `_workspace/M2/qa/t10_step2.png` — STEP 2 결과 표시 + 승인 버튼
