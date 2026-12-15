# M2 frontend-dev 변경 내역: M2-T4, T5, T6, T7, T8

작성: frontend-dev · 2026-12-14 · 근거: `_workspace/M2/01_planner_tasks.md`(작업표, 계약 #14~#25, 오류 토큰 표, 계약 #19 상태 규칙, C5·C6·C7·C12·C13), PRD §4·§5.2·§10·§13, `_workspace/M1/04_security-reviewer_findings.md` SEC-F-03, `.claude/skills/frontend-conventions/SKILL.md`

목(mock) 응답 없음. `// TODO(mock)` 없음. 모든 M2 호출은 계약 표대로 작성한 실제 supabase-js 호출이다. backend 마이그레이션(…0400, …0500)을 클라우드에 적용하기 전이라 M2 RPC를 쓰는 화면은 아직 실제로 확인하지 못했다. 미확인 항목은 §6에 적었다.

## 1. 변경 파일

| 파일 | 작업 | 내용 |
|-----|-----|-----|
| `web/index.html` | T4 | `#app`에 `hidden` 속성을 붙여 시작(CSS를 못 불러와도 브라우저 기본값으로 숨김). 프레임 안내용 `#frame-guard`(hidden) 추가. CSP meta는 바꾸지 않음 |
| `web/js/router.js` | T4 | `parseRoute()`: `#/p/{uuid}`, `#/p/{uuid}/step/{1-5}` 패턴. uuid가 아니면 `bad_project`(목록으로 보냄), 단계 번호가 잘못되면 `step:null`(진행 단계로 보냄). `projectPath()`, `isUuid()` 추가 |
| `web/js/main.js` | T4 | ① **SEC-F-03 클릭재킹 방어**: `window.top === window.self`일 때만 `html.is-top`을 붙이고 `#app`을 보인 뒤 `boot()`. 프레임 안이면 앱을 시작하지 않고(세션·API 호출 없음) "새 창에서 열기" 안내만 보임 ② 라우팅: `parseRoute` 기반. 작업 화면은 active 사용자만(비로그인은 `#/login`, pending·suspended는 `#/pending`) ③ **이탈 가드**: `ctx.setLeaveGuard({isDirty, flush})`. 라우트 전환과 로그아웃 전에 `flush()`를 기다림(최대 8초, 실패하면 다음 화면에 경고). `beforeunload`(저장 안 된 입력이 있으면 브라우저 확인 창 + 저장 시도), `visibilitychange`(탭이 숨겨지면 저장) ④ `renderView`는 화면이 `[data-autofocus]`로 지정한 요소가 있으면 그 요소에, 없으면 h1에 포커스 |
| `web/js/api.js` | T5 | 계약 #14~#22 래퍼 9개 + `TOKEN_MESSAGES`(오류 토큰 표) + `normalizeDbError()` + `LIMITS` |
| `web/js/projects/list.js` | T6 | 내 작업 목록 (§3 W1~W9) |
| `web/js/home.js` | T6 | `projects/list.js`를 다시 내보내기만 함(예전 import 경로 호환) |
| `web/js/components/status-badge.js` | T6 | 상태 배지(작성중/분석완료/판정완료/PRD확정/종료(부적합)), 등급 배지(A~D, HOLD→"보류") |
| `web/js/workspace/workspace.js` | T7 | 작업 화면 틀: 배너 칸, 상단바(브랜드·← 목록으로·작업명·상태/등급 배지·이름·로그아웃), 좌측 사이드바, 중앙, 우측 로그 패널, "본문으로 건너뛰기" 링크. `#/p/{id}`는 진행 단계로 이동(`progressStep`). 잠긴 단계를 주소로 직접 열면 단계 결과를 조회하지 않고 잠금 안내만 보임 |
| `web/js/components/sidebar.js` | T7 | STEP 1~5, 아이콘 ✓ ● 🔒 ↻ + 스크린리더용 글자 상태, `aria-current="step"`, 잠긴 단계는 `aria-disabled="true"`. 누르면 이동하지 않고 이유를 `role=status`로 안내. 키보드: Tab, ↑/↓(처음·끝에서 반대쪽으로 넘어감), Home/End, Enter/Space. 사이드바에서 이동하면 새 화면에서도 같은 단계 링크에 포커스 |
| `web/js/components/log-panel.js` | T7 | 우측 접이식 패널, 빈 상태 "실행 로그는 분석 실행 후 표시됩니다." 접힘 상태는 모듈 변수(메모리)에만 저장. `aria-expanded`·`aria-controls` |
| `web/js/components/banner.js` | T7 | 상단 배너 자리(`hidden`, `show/hide`). M3a에서 내용을 채움 |
| `web/css/app.css` | T6·T7 | `html:not(.is-top) #app {display:none !important}`, 목록·대화상자·작업 화면 3열 그리드(1100px 이하에서는 로그 패널이 아래로, 760px 이하에서는 1열)·사이드바·저장 상태·payload 표시 스타일. 토큰만 사용 |
| `web/js/steps/step1.js` | T8 | STEP 1 입력과 자동 저장 (§3 S1~S12) |
| `web/js/steps/step2.js` | T8 | STEP 2 결과 표시와 승인 ① (§3 S13~S19) |
| `web/js/steps/step3.js`, `step4.js` | T8 | 읽기 전용. 결과가 없으면 "M3에서 제공, 준비 중", 있으면 버전·생성·승인 정보와 payload 표시, 재실행이 필요하면 경고 |
| `web/js/steps/step5.js` | T8 | "내보내기는 M3에서 제공" 안내 |
| **작업표에 없던 추가 파일** (`web/**` 범위 안) | | |
| `web/js/components/topbar.js` | T6·T7 | 목록과 작업 화면이 함께 쓰는 상단바 |
| `web/js/components/confirm-dialog.js` | T6·T8 | `<dialog>.showModal()` 확인 창(삭제·승인). 처음 포커스는 "취소", Esc는 취소로 처리, 닫으면 원래 버튼으로 포커스를 되돌림 |
| `web/js/steps/common.js` | T8 | `stepHeader`, `payloadView`(payload를 키·값으로 표시, 모두 텍스트 노드, 4단계보다 깊으면 JSON 문자열을 `<code>` 텍스트로), `artifactMeta`, `readOnlyStage` |
| `web/js/format.js` | T6·T8 | `formatDateTime`, `formatTime` |

## 2. 호출하는 API와 기대 응답 (계약 대비)

| 계약 # | api.js 함수 | 호출 | 화면 처리 |
|-------|-----------|-----|---------|
| 14 | `listProjects()` | `from('projects').select('id,task_name,status,grade,created_at,updated_at').is('deleted_at',null).order('updated_at',{ascending:false})` | 목록. 0건이면 빈 목록 안내. 실패하면 오류 문구 + "다시 불러오기" |
| 15 | `createProject(taskName)` | `insert({task_name}).select(…).single()` | 성공하면 `#/p/{id}/step/1`로 이동(안내: "새 작업을 만들었습니다…"). `23514` → `invalid_task_name` 문구 |
| 16 | `getProject(id)` | `select(…).eq('id',id).is('deleted_at',null).maybeSingle()` | `null`이면 "작업을 찾을 수 없습니다"를 보이고 목록으로 |
| 17 | `deleteProject(id)` | `update({deleted_at: new Date().toISOString()}).eq('id',id).is('deleted_at',null).select('id')` | 확인 창 → 성공하면 "작업을 삭제했습니다." 후 목록 새로고침. **0건이면 `not_found`** |
| 18 | `duplicateProject(id)` | `rpc('duplicate_project',{p_project_id})` | 성공하면 `"{새 업무명}" 작업을 만들었습니다. 업무 입력만 복사…` 후 목록 새로고침 |
| 19 | `getStepStates(id)` | `rpc('project_step_states',{p_project_id})` | 5행·step 1..5·state 값 검사. 형태가 다르면 `bad_response`(콘솔 기록) |
| 20 | `getLatestArtifact(projectId, stage)` | `from('artifacts').select('id,project_id,stage,version,payload,approved_by,approved_at,created_at,updated_at').eq('project_id').eq('stage').order('version',{ascending:false}).limit(1).maybeSingle()` | STEP 1 복원, STEP 2~4 표시 |
| 21 | `saveInput({projectId, taskName, problem, goal})` | `rpc('save_input',{p_project_id, p_task_name, p_payload:{problem, goal, doc_ids:[]}})` | 자동 저장. 성공하면 "저장됨 HH:MM"(응답 `updated_at` 기준) + 상단바·사이드바 갱신(#16·#19 다시 호출) |
| 22 | `approveArtifact(artifactId)` | `rpc('approve_artifact',{p_artifact_id})` | STEP 2 승인 ① → 성공하면 같은 단계를 다시 그림(#16·#19·#20 다시 호출) |
| 23~25 | (화면에서 호출하지 않음) | | |

오류 처리(`normalizeDbError`): ① `error.message`가 토큰 표의 키와 정확히 같으면 그 문구를 쓰고 `code`=토큰 ② 아니면 SQLSTATE로 고름(`P0002`→not_found, `42501`→forbidden, `23514`→invalid_task_name, `22023`→invalid_payload, `55000`→project_deleted) ③ 그 밖에는 M1 `normalizeError`(네트워크·429·일반 문구). 원문은 `console.error`에만 남긴다. HTTP 상태로는 분기하지 않는다.

### 계약과의 차이 (backend 영향 없음, 기록만)

1. **RPC 반환 형태를 둘 다 받음**: `duplicate_project`·`save_input`·`approve_artifact`가 단일 composite(객체)를 돌려주든 `setof`(배열)를 돌려주든 첫 행을 쓴다(`oneRow`).
2. **#16 `22P02`(uuid 형식 오류)는 `null`로 처리**한다. 라우터가 uuid 형식을 먼저 걸러서 보통은 생기지 않는다.
3. **#17이 0건이면 `{code:'not_found'}` 오류로 돌려준다**(계약의 "0건 → 작업을 찾을 수 없습니다"를 api 층에서 처리).
4. **#21 인자**: `p_task_name`은 업무명이 **바뀌었고 1~200자일 때만** 문자열로 보내고, 그 밖에는 `null`. `goal`이 공백뿐이면 `null`. `doc_ids`는 항상 `[]`.
5. **토큰이 없을 때 SQLSTATE 대체 문구**: `22023`은 `invalid_payload`, `55000`은 `project_deleted` 문구를 쓴다. 정상적으로는 서버가 토큰을 보내므로 이 대체 문구는 쓰이지 않는다.
6. **#19 응답 검사**: 5행이 아니거나 state 값이 계약에 없는 값이면 화면은 "요청을 처리하지 못했습니다"를 보인다(잠금을 잘못 풀어 보이지 않게 함).

## 3. 화면별 확인 경로와 기대 동작

준비: `web/config.local.js`(이미 있음) → `python -m http.server -d web 5173 --bind 127.0.0.1` → `http://localhost:5173/`. 테스트 계정 A(`mq5test-a@example.test`)로 로그인. M2 RPC를 쓰는 항목(★)은 T9(마이그레이션 적용 + fixture) 뒤에 확인할 수 있다.

### 클릭재킹·라우팅 (T4)

| # | 경로·조작 | 기대 동작 |
|---|---------|---------|
| R1 | 다른 출처 페이지(예: `http://localhost:5174/`)에서 `<iframe src="http://localhost:5173/#/projects">` | 프레임 안에 "새 창에서 열어 주세요" 카드와 "새 창에서 열기" 버튼만 보임. 로그인 화면·앱 내용은 보이지 않음. `#app`은 `hidden`이고 `html`에 `is-top` 클래스가 없음. 네트워크 탭에 Supabase 요청이 없음 |
| R2 | 최상위 창에서 `/` | 평소처럼 동작(`html.is-top`, `#app` 보임) |
| R3 | 비로그인 상태에서 `#/p/{uuid}`, `#/p/{uuid}/step/3`, `#/p/abc` | `#/login` (C13: 로그인 뒤 원래 화면으로 돌아가지 않음) |
| R4 | 로그인(active) 상태에서 `#/p/not-a-uuid/step/1` | `#/projects` + "작업을 찾을 수 없습니다" |
| R5 | 로그인 상태에서 `#/p/{없는 uuid}/step/9` | 진행 단계를 찾는 과정에서 작업이 없으므로 → `#/projects` + "작업을 찾을 수 없습니다" |
| R6 | pending 계정으로 `#/p/{uuid}` | `#/pending` |
| R7★ | `#/p/{id}` (단계 없이) | 진행 단계로 바뀜: 잠기지 않은 단계 중 첫 번째 ●/↻ 단계, 없으면 잠기지 않은 마지막 단계. 새 작업이면 `/step/1`, fixture 작업(승인 전)이면 `/step/2` |

### 작업 목록 `#/projects` (T6)

| # | 조작 | 기대 동작 |
|---|-----|---------|
| W1 | 로그인 | 상단바(브랜드·이름·부서·로그아웃), "내 작업" 카드(새 작업 입력), "작업 목록" 카드(검색, "전체 N건", 행마다 업무명·상태 배지·등급 배지(있으면)·"수정 YYYY-MM-DD HH:MM"·열기/복제/삭제) |
| W2 | 업무명을 비우고 "새 작업 만들기" | "업무명을 입력해 주세요", 요청 없음. 입력칸 `maxlength=200` |
| W3 | 업무명 입력 → 만들기 | `#/p/{새 id}/step/1`로 이동, 위에 "새 작업을 만들었습니다…" 안내 (★ 백엔드 적용 전에는 단계 상태 RPC가 없어 "작업을 불러오지 못했습니다") |
| W4 | 검색칸에 일부 문자열 | 대소문자 구분 없이 부분 일치로 즉시 거름. "검색 결과 n건 / 전체 N건", 없으면 "검색어와 일치하는 작업이 없습니다." |
| W5 | 작업 0건 | "아직 작업이 없습니다" 빈 목록 안내 |
| W6 | 삭제 | 확인 창(작업명, "되살릴 수 없습니다", 처음 포커스는 취소, Esc는 취소). 삭제하면 "작업을 삭제했습니다."와 함께 목록에서 사라짐. 감사 로그 1건(관리자 토큰으로 #24 확인) |
| W7★ | 복제 | `"원본 (복사본)" 작업을 만들었습니다…` + 목록 맨 위에 새 작업(작성중). 열면 STEP 1에 원본의 최신 입력이 있고 STEP 2는 결과 없음 |
| W8★ | 상태 배지 | fixture 승인 뒤 "분석완료", STEP 1 수정 뒤 다시 "작성중" |
| W9 | 열기 / 업무명 클릭 | `#/p/{id}` → R7 |

### 작업 화면 틀 (T7)

| # | 조작 | 기대 동작 |
|---|-----|---------|
| S0★ | 아무 단계나 열기 | 3열 배치: 좌측 단계 메뉴(240px), 중앙 카드, 우측 "실행 로그" 패널(빈 상태). 상단 배너 칸은 숨김. 1100px 이하에서는 로그 패널이 아래로 내려감 |
| S0a★ | 로그 패널 "접기"/"펼치기" | 본문이 숨거나 보임, `aria-expanded` 바뀜. 같은 탭 안에서 단계를 옮겨도 상태 유지, 새로고침하면 펼침으로 돌아감 |
| S0b★ | 단계 메뉴에서 Tab → ↑/↓/Home/End | 단계 링크 사이로 포커스 이동(끝에서 반대쪽으로 넘어감). Enter/Space로 열기. 열면 새 화면에서도 같은 단계 링크에 포커스(`aria-current="step"`) |
| S0c★ | Tab 첫 번째 | "본문으로 건너뛰기"가 보이고, 누르면 중앙 h1으로 포커스 이동 |

### STEP 1 (T8) — AC-07

| # | 조작 | 기대 동작 |
|---|-----|---------|
| S1★ | 새 작업 STEP 1 | 업무명(작업명으로 채워짐, 글자 수 n/200), 현재 업무 및 문제점(n/20,000), 개선 희망 사항(n/5,000), 참고문서 칸에 "M3에서 제공" 안내. 오른쪽 위 저장 상태 "아직 저장 전". 사이드바: 1 ●, 2~5 🔒 |
| S2★ | 문제점 입력 후 멈춤 | 입력 중 "입력 중… 잠시 후 자동 저장됩니다", 1.5초 뒤 "저장 중…" → "저장됨 HH:MM". 네트워크 탭에 `rpc/save_input` 1회(연속 입력 중에는 보내지 않음) |
| S3★ | S2 뒤 사이드바 | STEP 1 ✓, STEP 2 ● (2는 결과 없음 → "분석 실행은 M3에서 제공"), 상단 배지는 "작성중". 화면 아래 "STEP 2 업무 분석(으)로" 버튼 |
| S4★ | 입력 칸을 벗어남(Tab) | 바뀐 내용이 있으면 바로 저장 |
| S5★ | 입력하고 1.5초 안에 사이드바·"← 목록으로"·로그아웃 | 이동하기 전에 저장을 마침(다시 열면 마지막 글자까지 있음) |
| S6★ | 입력하고 1.5초 안에 새로고침·탭 닫기 | 브라우저의 "나가시겠습니까?" 확인 창 + 백그라운드 저장 시도 |
| S7★ | 업무명 변경 후 저장 | 상단바 작업명·문서 제목이 바뀜, 목록에도 반영 |
| S8★ | 업무명을 모두 지움 | "업무명을 입력해 주세요". 업무명은 보내지 않고 문제점 등 나머지만 저장 |
| S9★ | **AC-07**: S2 → "저장됨" 확인 → 로그아웃 → 다시 로그인 → 목록 → 같은 작업 열기 | 목록에 같은 작업·상태, STEP 1 세 칸 내용 동일, 사이드바 상태 동일. 새로고침해도 동일 |
| S10★ | 하위 결과가 없을 때 연속 저장 | 서버 규칙에 따라 같은 version 덮어쓰기(QA REST AC07-02) |
| S11★ | 저장 실패(네트워크 끊기) | "저장 실패" + "다시 시도" 버튼 + 오류 문구. 다시 연결한 뒤 누르면 저장됨 |
| S12★ | 다른 탭에서 작업을 삭제한 뒤 입력 | "삭제된 작업입니다"(또는 "작업을 찾을 수 없습니다"), 입력칸 비활성, 더 저장하지 않음 |

### STEP 2~5 (T8) — AC-04

| # | 조작 | 기대 동작 |
|---|-----|---------|
| S13★ | **AC-04**: fixture 작업, 사이드바에서 STEP 3 클릭(또는 포커스 후 Enter) | 🔒, 주소가 바뀌지 않음, 사이드바 아래 "STEP 3 적합성 판정은(는) 잠겨 있습니다. 승인 ① (STEP 2 분석 결과 승인) 후 열립니다." |
| S14★ | **AC-04**: 주소창에 `#/p/{fixture id}/step/3` | 중앙에 "🔒 적합성 판정 — 잠겨 있습니다" + 이유 + "STEP 2 업무 분석(으)로 가기". artifacts 조회 요청 없음 |
| S15★ | fixture STEP 2 | 버전 v1·생성 시각·"아직 승인 전", "테스트 데이터" 표시, AS-IS 프로세스/문제점/개선 목표/추가 질문 목록(텍스트로만 표시). "승인 ① — 분석 결과 확정" 버튼 |
| S16★ | 승인 ① → 확인 창 "승인" | `rpc/approve_artifact` 1회 → 다시 그림: "승인 ①을 완료했습니다. STEP 3…" 안내, "✓ 승인 ① 완료 · 일시", 사이드바 2 ✓, 3 ●, 상단 배지 "분석완료". STEP 3은 "M3 준비 중" |
| S17★ | 그 뒤 STEP 1 문제점 수정 → 저장 | 사이드바 2 ↻, 3 🔒, 배지 "작성중". STEP 1 아래 "이미 분석 결과가 있습니다… 다시 실행해야 합니다(↻)" |
| S18★ | ↻ 상태의 STEP 2 | 경고 "승인 ① 이후 앞 단계(STEP 1)가 바뀌어… 승인할 수 없습니다", 승인 버튼 비활성 |
| S19★ | 두 탭에서 같은 결과를 승인하거나 오래된 화면에서 승인 | 서버 오류 토큰 문구(`not_latest`/`stale`/`stage_locked`) + "새로고침" 버튼 |
| S20★ | STEP 4·5(잠김) | S14와 같은 잠금 안내(이유: 승인 ②·③) |

### T10 기준 화면 스크린샷 경로 (오케스트레이터용)

- 창 크기 1440×1000 권장. 테스트 계정 A로 로그인.
- 작업 목록: `http://localhost:5173/#/projects` (fixture 작업 3개 + 기존 rls_check 작업이 보이는 상태)
- STEP 1: `http://localhost:5173/#/p/{fixture 작업 id}/step/1`. fixture는 입력과 분석이 있으므로 사이드바가 1 ✓ / 2 ● / 3~5 🔒, 중앙에 내용이 채워진 입력과 "STEP 2 업무 분석(으)로" 버튼, 우측에 빈 로그 패널이 보인다. 빈 STEP 1 화면이 필요하면 목록에서 새 작업을 만들어 `/step/1`을 연다.
- (참고) 백엔드 없이 가짜 ctx 하네스로 미리 찍은 화면이 있다(앱 코드 아님, 하네스는 삭제함): `C:\Users\cryst\AppData\Local\Temp\claude\s\466858343931\scratchpad\step1_fixture.png`, `step1_empty.png`, `step2_fixture.png`, `step2_stale.png`, `step3_locked.png`, 실제 클라우드 목록 화면 `list_initial.png`, `list_delete_dialog.png`. 이 스크린샷들은 레이아웃을 수정하기 전에 찍은 것도 있으므로 T10에서는 실제 화면으로 다시 찍을 것.

## 4. 이미 확인한 것

- `node --check` (.mjs 복사본): `web/config.js`, `web/js/**/*.js` **26개 모두 통과**.
- 정적 검사 `grep -rnE "innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|eval\(|new Function|user_metadata|TODO\(mock\)" web/js` → **0건**. `style=` 속성 0건(CSP). `service_role`·`sb_secret_` 문자열은 M1부터 있는 `main.js`의 비밀 키 감지 코드뿐이다.
- 헤드리스 Edge(CDP), 실제 클라우드(M1 스키마):
  - R1 클릭재킹: 다른 포트(5174) iframe에서 "새 창에서 열어 주세요"만 보임(스크린샷 `framed.png`). R2 최상위 창에서 정상 동작.
  - R3~R6 라우팅(위 표대로).
  - **M1 회귀**: 계정 A 로그인 → `#/projects` / 로그아웃 → `#/login` / active 계정으로 `#/pending` → `#/projects`.
  - 목록(W1·W2·W4·W6): 실제 목록 3건 표시, 생성(#15 실제 insert) → `#/p/{id}/step/1`로 이동(단계 상태 RPC가 아직 없어 "작업을 불러오지 못했습니다"가 예상대로 표시됨), 검색 필터, 삭제 확인 창(처음 포커스 "취소") → 소프트 삭제 → 목록에서 사라짐. 복제는 RPC가 아직 없어 일반 오류 문구. **확인용으로 만든 `[M2 FE check] 월말 정산 취합` 작업 1개(복제는 실패해 추가 생성 없음)는 화면에서 소프트 삭제함**. 이 작업은 DB에 deleted 상태로 남아 있으므로 `cleanup_test_data.sql` 정리 대상이다.
  - 가짜 ctx 하네스(임시 `web/__uitest/`, 확인 후 **삭제함**)로 workspace를 그려서 확인한 것: 사이드바 아이콘·글자 상태·`aria-disabled`·`aria-current`, 잠긴 단계 클릭/Enter로 이동 안 함 + 이유 안내, ↑/↓/Home/End(끝에서 반대쪽으로 넘어감)·Space, STEP 3 주소 직접 열기 → 잠금 안내, 자동 저장(1.0초까지 0회 → 2.2초에 1회, blur 저장, `flush()`가 true를 돌려주고 업무명 변경분을 보냄, 업무명이 비면 보내지 않음), 승인 확인 창 → `approveArtifact('an1')` → 같은 단계로 다시 이동, ↻ 상태에서 승인 버튼 비활성, `<img onerror>`·`<script>`가 들어간 업무명·payload가 텍스트로만 표시됨(요소 0개), 로그 패널 접기.

## 5. 백엔드 요청·확인 사항 (backend-dev / 오케스트레이터)

1. **#19 `project_step_states`는 없는 작업·타인 작업·삭제된 작업에서 `P0002 not_found`를 던져야 한다**(계약대로). 5행(모두 locked)을 돌려줘도 화면은 #16 `null`로 걸러 목록으로 보내지만, 계약을 지켜 주는 쪽이 낫다.
2. **#21 `save_input`이 `p_payload.goal = null`을 받아야 한다**(계약 타입 `string|null`). 응답 행에 `updated_at`이 있어야 한다("저장됨 HH:MM" 표시에 사용).
3. **#22 `approve_artifact`가 이미 승인된 최신 행에 대해 오류 없이 그 행을 돌려줘야 한다**(멱등). 두 탭에서 동시에 승인할 때 화면이 이 동작에 기대고 있다.
4. RPC 오류는 반드시 `message`=토큰 그대로(`raise exception 'stage_locked'`), 앞뒤에 다른 문자가 붙지 않게. 화면은 `message`가 토큰과 **정확히 같을 때만** 토큰 문구를 쓴다.
5. T9 기록에 각 RPC의 실제 반환 형태(객체인지 배열인지)를 남겨 주면 api.js의 `oneRow` 분기를 정리할 수 있다.

## 6. 미검증 항목·잔여 위험

- ★ 표시 항목 전부(M2 RPC·artifacts 테이블 적용 전). 특히 AC-04(S13~S18)와 AC-07(S9)의 실제 흐름은 T9 뒤에 QA(T11)가 확인한다.
- 이탈 가드: 하네스에서 `flush()` 동작은 확인했지만, 실제 해시 이동·로그아웃 직전 저장(S5), `beforeunload` 확인 창(S6), `visibilitychange` 저장은 실제 백엔드에서 확인하지 못함. 탭을 닫는 순간의 저장은 브라우저가 요청을 끊을 수 있어 보장되지 않는다(그래서 확인 창을 띄움).
- 여러 탭에서 동시에 편집하면 나중 저장이 이긴다(C6, 충돌 감지 없음).
- **클릭재킹 방어의 한계**: ① 같은 출처 페이지의 프레임은 막지 못한다. GitHub Pages 사용자 사이트(`<user>.github.io`)는 저장소끼리 출처가 같으므로, 같은 계정의 다른 저장소 페이지는 이 앱을 프레임에 넣을 수 있다. 다만 그런 페이지는 같은 출처라서 localStorage 세션도 직접 읽을 수 있으므로 프레임 방어로 해결할 문제가 아니다. M6 호스팅을 정할 때(전용 출처 또는 `frame-ancestors` 헤더를 설정할 수 있는 호스팅) 함께 결정해야 한다. ② `sandbox` iframe에서 스크립트를 막으면 앱이 시작되지 않고 `#app`이 `hidden` 상태로 남아 안전하다.
- 모바일 폭(760px 이하) 배치는 headless 화면 크기 조정으로만 확인했다. 실제 기기에서는 확인하지 않음.
- WCAG AA 대비: 토큰 색(`--muted #6b6862` on `--bg`)은 M1과 같다. 별도 측정은 하지 않음.
