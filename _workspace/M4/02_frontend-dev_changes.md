# M4 frontend-dev 변경 기록 (T5~T10)

작성: frontend-dev · 2026-12-15 · 근거: `_workspace/M4/01_planner_tasks.md`(계약 #57~#68, C1~C12 모두 (a)), PRD §5.5·§10·AC-09·AC-14, `frontend-conventions`

목(mock)과 `// TODO(mock)`는 없다. 백엔드 T1~T4는 아직 배포되지 않았다. 화면은 실제 supabase-js 호출 코드(api.js)만 쓰고, 확인은 scratchpad에 둔 가짜 supabase 하네스로 했다(아래 "확인"). 실제 서버로는 확인하지 못했다.

## 변경 파일

| 작업 | 파일 | 내용 |
|---|---|---|
| T5 | `web/js/api.js` (끝에 M4 구역 추가, 기존 함수는 바꾸지 않음) | `adminListProjects`(#57), `adminViewProject`(#58), `adminViewRun`(#59), `adminOpsSummary`(#60), `adminListUsers`(#61), `adminUpdateProfile`(#62, M1에 없어서 새로 추가), `listAllDepartments`·`createDepartment`·`updateDepartment`(#63), `adminListAuditLogs`(#68). `ADMIN_TOKEN_MESSAGES`(계약 표 7개 + `forbidden`), 상수 `PROJECT_STATUSES`·`ADMIN_LIST_LIMITS`·`OPS_DAYS`·`AUDIT_ACTION_PREFIXES`·`AUDIT_LOG_LIMIT`·`DEPARTMENT_NAME_MAX` |
| T6 | `web/js/router.js` | `ADMIN_ROUTES`에 users·departments·projects·ops를 추가했다(llm은 맨 뒤). `ADMIN_HOME='/admin/users'`. 동적 경로 `/admin/projects/{uuid}` → section `project`. uuid가 아니면 `admin_bad_project`. `adminProjectPath()` 추가 |
| T6 | `web/js/main.js` | `ADMIN_VIEWS` 5개 등록, 제목 표, `admin_bad_project` → `#/admin/projects` + 안내, 화면에 `params.projectId` 전달 |
| T6 | `web/js/admin/nav.js` | 메뉴 순서: 사용자·부서·작업 열람·운영·LLM 설정. M4 공통 틀 `adminShell`·`adminHead`·`handleAdminForbidden`과 상태·역할 표시 이름 추가 |
| T6 | `web/js/components/topbar.js` | "관리자" 링크 대상만 `ADMIN_HOME`으로 바꿈 |
| T7 | `web/js/admin/users.js`(신규), `web/js/admin/departments.js`(신규), `web/css/app.css`(끝에 M4 절 추가) | 사용자·부서 화면 |
| T8 | `web/js/admin/projects.js`, `web/js/admin/project-view.js`, `web/js/admin/csv.js` (모두 신규) | 작업 열람 목록·상세·CSV |
| T9 | `web/js/admin/ops.js`(신규) | 운영 화면 |
| T10 | `web/js/steps/step5.js`, `web/js/steps/step3.js` | SEC-F-25 안내 문구 |

고치지 않은 파일: `admin/llm.js`, `admin/llm-form.js`, LLM RPC, `components/{score-table,prd-view,log-panel}.js`. 읽기 전용 옵션이 필요하지 않았다. score-table은 `setEditable(true)`를 부를 때만 편집되고, log-panel은 `setCancel`을 부르지 않으면 취소 버튼이 숨겨진다. 그래서 작업 화면 동작에는 영향이 없다.

## 호출하는 API와 기대 응답 (backend 대조용)

| 함수 | 호출 | 기대 응답 / 처리 |
|---|---|---|
| `adminListProjects(f)` | `rpc('admin_list_projects', {p_department_id, p_owner_id, p_grade, p_status, p_include_deleted, p_query, p_limit, p_offset, p_purpose})`. 9개 인자를 항상 모두 보내고, 빈 값은 null로 보낸다 | `{total, rows:[#57 행]}`. 단일 jsonb이거나 1행 배열이어도 받는다. 형식이 틀린 필터(enum·uuid·검색어 >100자·limit 1~200 밖·purpose)는 **호출하지 않고** `invalid_filter`. 서버 `22023`/`22P02` → `invalid_filter` |
| `adminViewProject(id)` | `rpc('admin_view_project', {p_project_id})` | `{project, artifacts[], documents[], runs[]}`. documents는 `id·filename·type_tag·chars·created_at·deleted_at`만 화면에 넘긴다(본문 칸이 섞여 와도 버림). `P0002`·`22P02`·uuid 아님 → `not_found` |
| `adminViewRun(id)` | `rpc('admin_view_run', {p_run_id})` | `{run, logs[]}`. logs는 seq 오름차순으로 다시 정렬한다 |
| `adminOpsSummary(d)` | `rpc('admin_ops_summary', {p_days})`, d∈{1,7,30} | 계약 #60 형태. 빠진 숫자는 null 또는 0 |
| `adminListUsers()` | `from('profiles').select('user_id,name,email,role,status,created_at,department_id,departments(name)').order('status').order('created_at',{ascending:false})` | 화면에서 다시 정렬한다(pending → active → suspended, 가입 최신순) |
| `adminUpdateProfile({userId,status,role})` | `rpc('admin_update_profile', {p_user_id, p_status, p_role})` | 토큰 `cannot_change_own_*`·`invalid_value`·`not_found`·`forbidden` → 계약 문구 |
| `listAllDepartments()` | `from('departments').select('id,name,active,created_at,updated_at').order('name')` | 활성·비활성 모두. 관리자 SELECT RLS가 비활성 행도 보여 주는 것을 전제로 한다 |
| `createDepartment(name)` | `.insert({name}).select(cols).single()` | `23505` → `duplicate_department`, `23514` → `invalid_department_name`. 이름은 제어문자를 지우고 trim한 뒤 1~100자인지 화면에서 먼저 검사한다 |
| `updateDepartment(id,{name}\|{active})` | `.update(patch).eq('id',id).select(cols)` | 빈 배열이면 `not_found` |
| `adminListAuditLogs({prefix})` | `from('audit_logs').select('id,actor_id,action,target,detail,at')[.like('action', prefix+'%')].order('at',{ascending:false}).limit(100)` | prefix는 허용 목록(`admin.`·`auth.login`·`profile.`·`department.`·`llm_setting.`·`project.delete`)이나 null만 받는다 |

관리자 화면 모듈(`web/js/admin/*`)과 api.js M4 구역에는 `projects·artifacts·runs·run_logs·documents` 직접 select가 없다(grep 0건, 하네스 호출 기록도 0건).

### 계약과의 차이·가정 (오케스트레이터 확인 요청)

1. **`success_rate` 단위** (→ backend 답변 반영 절에서 0~1로 확정): 계약에 단위가 없다. 화면은 값이 1 이하면 비율(0~1)로, 1보다 크면 백분율로 본다(`ops.js percentText`). backend가 정한 단위를 changes 파일에 적어 주면 그쪽으로 맞추겠다.
2. **`p_include_deleted`**: 계약은 기본값 false다. 화면은 항상 boolean으로 보낸다.
3. **목록 페이지 크기**: 화면은 50행씩(`p_limit:50`)으로 보여 준다. ~~CSV는 200행씩 최대 10번 이어 받는다~~ → **backend 답변 반영 절 참고: 이제 1회 호출(`p_limit:2000`)한다.**
4. **목록 감사 빈도**: `#/admin/projects`를 열 때 1회 조회한다(감사 1건). 그 뒤에는 "조회" 버튼과 페이지 이동 때만 호출한다. 필터 값을 바꾸는 것만으로는 호출하지 않는다.
5. **SEC-F-25 문구**: STEP 5 PRD 영역에는 계약 문구를 그대로 넣었다: "Markdown 파일은 원문 그대로입니다. 다른 시스템에 게시할 때는 HTML 파일을 쓰세요." 부적합 리포트(STEP 3, STEP 5 부적합 분기)에는 HTML 내려받기가 없어서 둘째 문장을 "다른 시스템에 게시할 때는 내용을 확인한 뒤 게시하세요."로 바꿨다. 원문 그대로 써야 하면 상수 한 줄만 바꾸면 된다.
6. **분석 결과 표시**: 관리자 상세의 STEP 2는 `common.js payloadView`(키·값 텍스트)로 그린다. 작업 화면의 `analysisView`는 `step2.js` 안에 있고 export되지 않으며, 이 파일은 내 소유가 아니다. 같은 모양으로 보여 주려면 다음 마일스톤에 `analysisView` export를 요청한다(선택).

## 화면 (확인 경로와 기대 동작)

- `#/admin`, 상단바 "관리자" → `#/admin/users`. 메뉴 순서: 사용자·부서·작업 열람·운영·LLM 설정.
- `#/admin/users`
  - 승인 대기 행이 맨 위에 있고 배경이 강조된다. "승인 대기 N명" 안내에서 "승인 대기만 보기"를 누를 수 있다.
  - 필터: 상태·부서·이름/이메일 검색. 화면 안에서만 거르고 서버를 부르지 않는다.
  - 행 동작: 승인·정지·재활성, 관리자로 지정 / 일반 사용자로 변경. 모두 확인 대화상자를 거치고 기본 포커스는 "취소"다.
  - 본인 행에는 버튼이 없고 "본인 계정은 상태·역할을 바꿀 수 없습니다"가 표시된다.
- `#/admin/departments`
  - 추가(1~100자, 중복이면 칸 아래에 "같은 이름의 부서가 이미 있습니다").
  - 행 안에서 이름 수정(Esc로 취소).
  - 비활성·재활성: 확인 대화상자에 "소속 사용자 N명"과 "가입 화면의 부서 드롭다운에서 빠집니다"가 나온다.
- `#/admin/projects`
  - 머리에 "이 화면의 조회와 CSV는 감사 로그에 기록됩니다".
  - 필터: 부서·사용자·등급·상태·검색어·삭제 포함. "조회"를 누르면 호출한다.
  - 표 열: 작업명(상세 링크), 소유자, 부서, 상태, 등급, 수정 시각. 50행 단위로 쪽을 넘긴다.
  - "CSV 내보내기": 파일 이름 `작업목록_YYYYMMDD-HHMM.csv`, UTF-8 BOM, CRLF. `= + - @ \t \r`로 시작하는 셀에는 `'`를 붙이고, 쉼표·따옴표·줄바꿈이 있는 셀은 인용한다.
- `#/admin/projects/{id}`
  - 읽기 전용이다. 편집·승인·실행 버튼이 없다.
  - 소유자·부서·상태 메타, "admin.view_project에 기록되었습니다" 안내가 나온다.
  - 단계 결과: STEP 1 입력(문제점·희망·답변), STEP 2 payloadView, STEP 3 score-table + 조정 이력 + 교정 내역 + 부적합 리포트(renderMarkdown), STEP 4 prd-view.
  - 참고문서는 메타데이터만 보인다.
  - 실행 기록 → "로그 보기"를 누르면 `admin_view_run`을 부르고, 로그 패널에 "모델 gemini · {model}", 줄 목록, 비밀값 가림이 보인다.
  - id가 uuid가 아니면 목록으로 돌아가며 "작업을 찾을 수 없습니다"를 보여 준다. 없는 작업이면 같은 문구를 오류로 보여 준다.
- `#/admin/ops`
  - 기간 1·7·30일.
  - 카드: 실행 수·성공률·오늘 사용량/일일 한도(+활성 모델, `<progress>` 막대).
  - 상태별 실행, 오류 코드 Top 5, 단계별 평균 소요(초), 일별·모델별 토큰 표(막대·합계).
  - 최근 감사 로그 100건: 종류 필터, 수행자 이름(없으면 "시스템·SQL Editor"), detail은 JSON 텍스트만.
- 모든 관리자 화면: 서버가 `forbidden`을 돌려주면 `#/projects`로 이동하고 "관리자만 볼 수 있습니다"를 보여 준다.
- STEP 5(PRD 승인 뒤) 내려받기 아래, STEP 3과 STEP 5의 부적합 리포트 아래에 `.md-raw-notice` 한 줄이 붙는다.

## 확인

- 정적 검사
  - `node --check web/js/*.js web/js/*/*.js` 전부 통과.
  - `innerHTML·outerHTML·insertAdjacentHTML·document.write·TODO(mock)·localStorage·sessionStorage·user_metadata·eval(·new Function` 0건.
  - 정규식 수량자 >255 0건, 관리자 화면의 style 속성 0건.
- **Node `node --test` 28/28** (가짜 supabase 클라이언트, scratchpad `frontend-dev/node/`)
  - api.js 11건: 인자 매핑, 잘못된 필터는 호출하지 않음, 토큰·SQLSTATE 문구, 문서 메타 화이트리스트, 로그 정렬, departments 오류 매핑, 감사 like·limit, M4 구역 직접 select 0.
  - csv.js 5건: `=1+1`→`'=1+1`, `+ - @ \t \r`, 제어문자 제거 뒤 드러난 `=`, HYPERLINK 인용, BOM·CRLF.
  - router 1건(8개 단정).
- **headless Edge + 실제 앱(main.js·api.js) + 가짜 supabase 하네스 47/47**
  - 구성: scratchpad 별도 Node 서버 5190, 앱과 같은 CSP(`script-src 'self'; style-src 'self'`).
  - 모든 이름·작업명·부서명·payload·로그·감사 detail에 `<img onerror>`·`<script>`·`<svg onload>`를 넣었다. 리포트 md에는 `3~4시간`·`1~2회`·`javascript:` 링크를 넣었다.
  - 결과
    - 각 화면에서 `window.__xss` 없음, img/script/svg/on* 0, `javascript:` href 0.
    - 범위 표기 보존.
    - 문서 본문(`masked_text`) 미표시.
    - 로그의 `AIza…`·`api_key` 가림.
    - 승인 대화상자 기본 포커스 취소.
    - 업무 테이블 직접 select 0.
    - CSV 바이트 `EF BB BF` + `"'=1+1 <img …"`.
    - LLM 설정 화면 진입, forbidden이면 이동.
    - 콘솔 예외·CSP 위반 0.
  - 첫 실행에서 1건이 실패했다. 하네스가 `Blob.text()`로 BOM을 지운 탓이었고, 바이트로 다시 확인해 통과했다.
- 정리: 하네스·서버·Edge 프로필은 scratchpad에만 있었다. 서버와 내가 띄운 Edge는 프로필 이름으로 찾아 종료했고 프로필 디렉터리는 지웠다. `web/` 아래에는 임시 파일이 없다.

## 미확인 (실서버 필요)

- 실제 RPC 응답 형태(#57~#60 단일 jsonb 여부, `success_rate` 단위). 감사 1건씩 실제로 생기는지는 QA T14가 확인한다.
- 관리자 SELECT RLS에서 비활성 부서가 보이는지, departments update/insert 오류 코드가 실제로 23505·23514인지.
- AC-14 로그 패널 모델명 표시는 기존 `log-panel.js` 그대로다(작업 화면 경로). 관리자 상세에서도 같은 형식으로 나오는 것은 하네스로만 확인했다.

## backend 답변 반영 (backend changes 8절, 2026-12-15)

| 항목 | 반영 | 파일 |
|---|---|---|
| `success_rate`는 0~1 비율 또는 null | `percentText`는 항상 ×100. null이면 "—"를 보여 주고 부제를 "기간 내 끝난 실행 없음"으로 바꾼다. "1 초과면 백분율" 분기는 지웠다 | `admin/ops.js` |
| CSV는 한 번만 호출(감사 1건) | `adminListProjects({...필터, limit:2000, offset:0, purpose:'csv'})`를 1회 호출한다. `total > 2000`이면 앞 2,000행만 내보내고 경고한다. 이어 받기 반복은 지웠다 | `admin/projects.js` |
| purpose별 limit 상한 | 사전 검사를 list 1~200, csv 1~2000으로 맞췄다(`ADMIN_LIST_LIMITS.csvMaxLimit`). 범위 밖이면 호출하지 않고 `invalid_filter`를 돌려준다 | `api.js` |
| 부서 전제 | 변경 없음. 관리자는 비활성 부서도 보고, 23505는 중복, 23514는 trim 뒤 1~100자 위반·빈 이름, 비관리자는 42501(forbidden → 목록으로 이동). 기존 구현이 이미 trim해서 보낸다 | - |
| UUID 필터 오류 22023 | 이미 `invalid_filter`로 바꾸고 있다(22P02도 같은 처리) | - |
| ops `p_days` 1~30, 응답 `days` | api는 정수 1~30을 받고, 응답에서 `days`를 고른다(없으면 요청값). 화면 버튼은 1·7·30 그대로다 | `api.js` |
| `admin_view_project` runs 최대 100 | 100건이면 "최근 실행 100건까지 표시합니다"라는 안내를 붙인다. `setting_id`는 원래 쓰지 않는다 | `admin/project-view.js` |
| `admin_view_run` 로그 최대 500 | 로그 패널은 화면에 최근 400줄만 둔다(`log-panel.js` MAX_ROWS, 이 파일은 고치지 않음). 그래서 400줄을 넘으면 "N줄 중 마지막 400줄만 표시", 500줄이면 상한 안내를 패널에 띄운다 | `admin/project-view.js` |

재시험
- **Node 18/18**. 추가한 단정은 다음과 같다.
  - limit: list 201·2000 거부, csv 2000 허용·2001 거부.
  - ops: `p_days` 0·31·1.5 거부, 3 허용, `days`·null 처리.
  - `percentText`.
- **headless Edge 48/48**. 추가한 단정은 다음과 같다.
  - CSV는 RPC 호출이 정확히 1회 늘고, 인자가 `p_limit:2000`·`p_offset:0`·`purpose:'csv'`다.
  - `success_rate` null이면 "—"를 보여 준다.
- `node --check` 전부 통과, innerHTML 계열 0건.
- 하네스 서버와 Edge는 종료했고 프로필은 지웠다.
