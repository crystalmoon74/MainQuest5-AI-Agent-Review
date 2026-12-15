# M4 작업 계획 — 관리자 페이지 (사용자·부서·작업 열람·운영)

작성: planner · 2026-12-15 · 근거: `MainQuest_5_PRD_v2.md`(v2.5) §5.1 AUTH-01·02·04, §5.5 FR-ADM, §5.6 LLM-06·10, §9, §10 관리자 화면, §12 SEC-02·03·08, §14 AC-09·14, §15 M4 / `docs/PROGRESS.md`(이월 보안 표, "M4 이후로 넘길 일", 사용자 결정·작업 대기) / `_workspace/M1/04`(SEC-F-06·10), `_workspace/M2/04`(SEC-F-13), `_workspace/M3b/04`(SEC-F-13 확대, SEC-F-25) / `_workspace/M3a/01_planner_tasks.md`(LLM 설정 화면 범위) / `_workspace/M1/harness_notes.md`(evolve 1~4차) / 현재 코드(`supabase/migrations/…0100~…1400`, `supabase/scripts/*`, `supabase/tests/rest/rls_check.mjs`, `web/js/{router,main}.js`, `web/js/admin/*`, `web/js/components/log-panel.js`)

## 범위

- 대상 AC: **AC-09**(관리자 로그인 → 사용자 B 작업 열람 → 열람 가능, 감사 로그 기록), **AC-14**(활성 설정을 다른 모델로 변경 후 새 실행 → `runs`에 새 모델 기록, 로그 패널에 모델명 표시)
- 대상 FR: ADM-01(사용자 목록·승인·정지·역할 변경), ADM-02(부서 추가·수정·비활성), ADM-03(사용자별·부서별 작업 열람, 등급·상태 필터, CSV), ADM-04(P1, 실행 로그·오류·토큰 사용량), ADM-05(P1, 관리자 열람 감사), AUTH-02·04(승인제·서버 강제), LLM-06·10(AC-14 검증), SEC-02·03·08
- 이월 보안 항목: **SEC-F-13**(관리자의 `projects`·`artifacts`·`runs`·`run_logs`·삭제된 `documents` 직접 읽기와 관리자 토큰 `mask_preview`에 열람 감사 없음), **SEC-F-06 잔여**(로그인 감사가 클라이언트 `record_login`에 의존, profiles 역할·상태 변경 트리거 없음), **SEC-F-10**(본인 부서 변경 기록 없음), **SEC-F-25**(`.md` 다운로드 안내 문구)
- M4에서 만드는 서버 객체(계약 #57~#68): 마이그레이션 2개(`…001500_audit_triggers.sql`, `…001600_admin_views.sql`), 관리자 RPC 4개, 감사 트리거 3개, RLS 관리자 분기 제거 5개 테이블. **Edge Function 변경·재배포 없음**(예상)
- 이미 있는 것(다시 만들지 않음): `admin_update_profile`(M1, 승인·정지·역할), `departments` 관리자 쓰기 RLS(M1), `runs.provider·model·setting_id` 스냅샷(M3b-1, LLM-10), 로그 패널의 모델명 표시(`log-panel.js:211-223`), 관리자 LLM 설정 화면(M3a)

### 범위 판단 근거

1. **SEC-F-13: 관리자 RLS 분기를 빼고 "감사되는 RPC로만 열람"** (C1).
   - SELECT에는 트리거를 걸 수 없어 RLS로 허용한 읽기는 서버에서 감사할 수 없다(M2 F-13 근거). 화면에서 `audit_logs`에 쓰게 하면 REST 직접 읽기가 빠진다(F-06과 같은 구조).
   - `projects`·`artifacts`·`runs`·`run_logs`·`documents`의 select 정책에서 `or is_admin()`을 뺀다. 관리자 **본인 작업**은 소유자 분기로 그대로 보인다(관리자도 active 사용자).
   - 관리자 열람은 definer RPC(#58~#60)로만 한다. RPC가 같은 트랜잭션에서 `audit_logs`에 기록한 뒤 결과를 돌려주므로 "열람했는데 기록 없음"이 생기지 않는다.
   - `mask_preview`(Edge)는 사용자 토큰 + RLS로 읽으므로, 관리자 분기가 빠지면 타인 작업에 대해 자동으로 404가 된다. **Edge 코드 변경 없음**(QA·보안이 실측으로 확인).
   - `profiles`(사용자 관리 메타데이터)와 `audit_logs`·`departments`는 관리자 직접 읽기를 그대로 둔다. 업무 내용이 아니고 사용자 관리 화면이 매번 쓴다(C11).
   - 영향: rls_check `AC08-09`(관리자 → B 작업 조회 허용)·`AC08-21`(관리자 → A artifacts 허용)의 기대값이 "0건"으로 바뀌고, 대신 RPC 허용 + 감사 단정이 생긴다. PRD §9 RLS 칸 "admin 읽기"의 의미를 좁히는 것이라 **P12**로 승인받는다.
2. **SEC-F-06 ①·SEC-F-10: profiles 감사를 트리거 하나로** (C3).
   - `profiles` `after update` 트리거(definer, `search_path=''`)가 `role`·`status`·`department_id`·`name` 중 바뀐 칸의 before/after를 기록한다. actor는 `auth.uid()`(SQL Editor면 null + `via:'sql_editor'`), 경로는 `current_setting('app.audit_reason', true)`가 있으면 detail에 넣는다.
   - `admin_update_profile`의 수동 insert는 지운다(중복 방지, 새 마이그레이션에서 함수 재정의). `activate_test_users`·`resume/suspend_test_admin`·`bootstrap_admin` 스크립트도 수동 insert를 지우고 `set_config('app.audit_reason', …, true)`로 사유만 넘긴다(T4). **스크립트 교체는 마이그레이션 적용 뒤에만 쓴다**(U-순서).
   - 본인 부서 변경 기능(M1 계약 #6)은 그대로 두고 기록만 남긴다. action은 역할·상태 변경 `profile.update`, 본인 이름·부서 변경 `profile.self_update`.
   - `departments`도 같은 방식의 감사 트리거(`department.create/update`) — 지금은 관리자 직접 쓰기에 기록이 없다(ADM-02·SEC-08).
3. **SEC-F-06 ②: 로그인 감사는 `auth.sessions` insert 트리거** (C2).
   - 새 세션 = 새 로그인(비밀번호·복구 링크·가입 직후 자동 로그인). 토큰 갱신은 세션을 새로 만들지 않아 기록되지 않는다. 앱·REST 어느 경로로 로그인해도 기록된다(F-06 probe2 재현이 닫힘).
   - **트리거 오류가 로그인을 막으면 안 된다**: 함수 안에서 `exception when others`로 삼키고(로그인 우선), 실패는 Postgres 로그에 경고 1줄(값 없이). 대시보드 설정 단계가 없다(Hook 방식 대비 장점). M1에서 `auth.users` 트리거를 이미 만들었으므로 권한이 있을 가능성이 높지만, **U1에서 권한을 먼저 확인**하고, 적용 직후 실제 로그인 1회로 확인(U4). 막히면 롤백 스크립트(T4)로 즉시 되돌린다.
   - detail은 `{status, aal}`만(IP·User-Agent는 개인정보라 넣지 않음). `record_login()`은 호출 호환을 위해 남기되 **아무것도 기록하지 않게** 바꾼다(같은 로그인이 2건 되는 것 방지). 프런트 호출은 그대로 둬도 된다.
4. **ADM-03 작업 열람 = 목록 RPC + 상세 RPC + 실행 로그 RPC.**
   - 목록 `admin_list_projects`: 메타데이터만(작업명, 소유자 이름·이메일·부서, 상태, 등급, 생성·수정 시각, 삭제 여부). 필터(부서·사용자·등급·상태·삭제 포함 여부·검색어), 페이지(최대 200행). 감사 `admin.list_projects` detail `{filters, count, purpose}`(`purpose`='list'|'csv').
   - 상세 `admin_view_project`: 작업 메타 + 소유자 + 단계별 **현재 버전** artifacts payload(입력·분석·판정·PRD, 승인 정보) + 문서 **메타데이터만**(마스킹된 파일명·글자 수·유형·삭제 여부, 본문 없음, C6) + 실행 목록(단계·상태·provider·model·토큰·오류 코드·시각). 감사 `admin.view_project` target=project_id, detail `{owner_id}`.
   - 실행 로그 `admin_view_run`: run 1개 + run_logs(마스킹본). 감사 `admin.view_run` target=run_id, detail `{project_id, owner_id}`.
   - CSV는 목록 RPC 결과로 **브라우저에서** 만든다. 수식 주입 방지(셀이 `= + - @ \t \r`로 시작하면 앞에 `'`), UTF-8 BOM, `safeFilename`. 감사는 `purpose:'csv'`로 남는다(C9).
5. **ADM-04(P1) 운영: 집계 RPC 하나 + 최근 감사 로그.** `admin_ops_summary(p_days 1~30)`: 기간 내 실행 수·상태별 수·성공률, 오류 코드 Top 5, 단계별 평균 소요, 일별·모델별 토큰 합, 오늘(서울) 전체 LLM 사용량 / 활성 설정 일일 한도. 업무 내용이 없어 감사하지 않는다. 같은 화면에 `audit_logs` 최근 100건(관리자 직접 select, action 필터) 표 — ADM-05 기록을 관리자가 확인할 곳(C7).
6. **M3a LLM 설정 화면과의 경계.**
   - M4는 `web/js/admin/llm.js`·`llm-form.js`와 `…0600`·`…1200`의 LLM RPC를 **고치지 않는다**. `admin/nav.js` 배열에 항목만 추가하고, `router.js ADMIN_ROUTES`·`main.js ADMIN_VIEWS`에 등록한다(M3a 판단 10 그대로).
   - AC-14는 **기능 추가가 아니라 검증**이다. 활성 전환은 기존 LLM 설정 화면·RPC #30, 모델 기록은 M3b-1 `agent_start_run` 스냅샷, 표시는 `log-panel.js`. 검증에서 결함이 나오면 그때 해당 파일 담당에게 재작업으로 돌린다.
   - ADM-04 토큰 사용량은 운영 화면(읽기 집계)에, 한도 **설정**은 LLM 설정 화면에 그대로 둔다.
   - 관리자 첫 화면(`ADMIN_HOME`)과 상단바 "관리자" 링크는 `#/admin/users`로 바꾼다(승인 대기가 가장 자주 쓰는 일, C10).
7. **SEC-F-25**: STEP 5와 STEP 3(부적합 리포트) 내려받기 영역에 한 줄 안내 "Markdown 파일은 원문 그대로입니다. 다른 시스템에 게시할 때는 HTML 파일을 쓰세요." `.md` 이스케이프 옵션은 만들지 않는다(원문 보존이 `.md`의 목적).
8. **승인·역할 변경 시험은 일회용 가입 계정으로** (C4). 기존 테스트 계정 4개(A·B·PENDING·ADMIN)의 역할·상태는 바꾸지 않는다(AC-02·08 회귀가 PENDING의 pending 상태와 A·B의 user 역할에 기댐). 아래 "테스트 계정 운용" 참고.
9. **AC-14 방법: 실제 관리자가 두 번째 설정을 만들고, 검증은 활성 전환 → 실행 → 원래 활성 복구** (C5). 테스트 관리자는 실제 키를 다룰 수 없고, M3a부터 "실제 설정은 연결 테스트·활성 지정 복구만"이 규칙이다. 다른 모델(`gemini-2.5-flash-lite` 권장, 무료 쿼터가 모델별로 따로라 기존 모델 한도를 덜 씀)로 설정을 하나 더 두면 규칙을 깨지 않고, M5 세팅 비교(§11.3)에도 그대로 쓸 수 있다.

### 범위 밖 후보 (만들지 않음)

| 항목 | 이유 / 시점 |
|-----|-----------|
| 부서 CSV 일괄 등록 화면(D4) | 초기 등록은 `supabase/seed/departments.sql`로 이미 가능. ADM-02는 추가·수정·비활성만 요구 |
| AUTH-06 허용 이메일 도메인 제한(P1) | M4 대상 AC 없음. M6 배포 설정과 함께 검토 |
| 관리자 문서 본문 열람(`admin_view_document`) | C6 (a)면 범위 밖. 필요해지면 같은 감사 RPC 형태로 추가 |
| 사용자 탈퇴·계정 삭제 화면(SEC-09 탈퇴 절차) | M6 |
| 부서 관리자(부서장) 역할 | PRD 역할은 user/admin뿐 |
| 진행 중 실행의 설정 유지(LLM-06 후반, P1) 동시성 시험 | 스냅샷 구조는 M3b-1에 있음. AC-14 판정에 필요 없음. 여유가 있으면 QA 메모로만 |
| 감사 로그 CSV·보관 정책 | M6 |
| SEC-F-26 빈도 제한, F-22·F-04 `connect-src` | M6(이월 그대로) |

## 작업

| ID | 작업 | 담당 | 소유 파일 | FR/AC | 선행 | 상태 |
|----|-----|-----|---------|-------|-----|-----|
| M4-T1 | **감사 트리거 마이그레이션**: ① `profiles` after update 트리거(role·status·department_id·name, 계약 #64) ② `departments` after insert/update 트리거(#65) ③ `auth.sessions` after insert 로그인 트리거(#66, 예외를 삼켜 로그인 차단 없음, 60초 중복 억제 없음) ④ `admin_update_profile` 재정의(수동 insert 제거, 동작·오류 토큰 동일) ⑤ `record_login()` 재정의(no-op, 시그니처·권한 동일). 모든 함수 definer·`search_path=''`·EXECUTE 회수. pgTAP: 트리거별 detail 키 단정, 비밀값 없음, `record_login` 기록 0, 일반 사용자 profiles role 직접 수정 여전히 42501, 서비스 역할 grant 확인 | backend-dev | `supabase/migrations/20261214001500_audit_triggers.sql`, `supabase/tests/rls/audit_triggers.test.sql` | SEC-08, ADM-01, ADM-02, ADM-05, AUTH-04 / AC-09(감사), SEC-F-06, SEC-F-10 | - | 대기 |
| M4-T2 | **관리자 열람 마이그레이션**: `projects`·`artifacts`·`runs`·`run_logs`·`documents` select 정책을 소유자 분기만으로 재생성(정책 이름 바꿔 drop/create). RPC `admin_list_projects`(#57), `admin_view_project`(#58), `admin_view_run`(#59), `admin_ops_summary`(#60) — definer, `is_admin()` 확인, 감사 insert를 결과 반환 전 같은 트랜잭션에서. 입력 검증(필터 enum·uuid·검색어 1~100자·`char_length`, 정규식 수량자 ≤255). 소유자 쪽 기존 동작(M2~M3b 계약 #19·#49·#54·48-P) 불변. pgTAP: 관리자 직접 select 0행(5개 테이블, 관리자 본인 작업은 보임), RPC 비관리자 42501, 감사 1건씩, payload에 원문 파일명 없음 | backend-dev | `supabase/migrations/20261214001600_admin_views.sql`, `supabase/tests/rls/admin_views.test.sql` | ADM-03, ADM-04, ADM-05, SEC-02, SEC-08 / AC-09, SEC-F-13 | - (T1과 병렬, 같은 에이전트) | 대기 |
| M4-T3 | **REST 검증 추가**(`rls_check.mjs`): ① 기대값 변경 `AC08-09`·`AC08-21` → 관리자 직접 조회 0건 ② M4 항목(아래 "QA가 쓸 REST 항목") ③ 새 하위 명령 `admin-users`(일회용 계정, 아래 "테스트 계정 운용") ④ 새 하위 명령 `ac14`(활성 전환 → 계정 A 분석 1회 → runs.model·setting_id 단정 → **finally에서 원래 활성 복구**, 실패 항목은 정리 전에 run_id·status·error_code·http_status·마지막 error 로그 기록). AC-14 설정은 **이름 정확 일치에 기대지 않고** 구별 속성(비활성·provider gemini·`last_test_ok=true`·model ≠ 현재 활성 model, 이름에 `AC-14` 포함 우선)으로 찾고, 0개·여러 개면 후보(이름·모델·마지막 시험)를 출력하고 SKIP ⑤ README(하위 명령·외부 호출 수·소비 fixture) | backend-dev | `supabase/tests/rest/rls_check.mjs`, `supabase/tests/rest/README.md` | SEC-02, SEC-08, ADM-01~05, LLM-06, LLM-10 / AC-09, AC-14 (+AC-01·02·08 회귀) | T1, T2(계약) | 대기 |
| M4-T4 | **운영 스크립트**: ① `m4_precheck.sql`(U1: `auth.sessions` 트리거 권한·존재, 기존 `auth.users` 트리거 목록, **U18 권한 쿼리 동봉**) ② `m4_rollback_login_audit.sql`(로그인 트리거만 제거, 로그인 장애 시) ③ `activate_test_users.sql`·`resume_test_admin.sql`·`suspend_test_admin.sql`·`bootstrap_admin.sql` 수동 audit insert 제거 → `set_config('app.audit_reason', …, true)`, 파일 머리에 "`…001500` 적용 뒤 사용" 명시 ④ `cleanup_test_data.sql` 23번~: `mq5test-m4u-%` 계정(미리보기·삭제, 다른 `mq5test-%` 계정은 건드리지 않음), `[M4 QA]`·`[SEC] M4`·`[rls_check M4]` 접두 부서(참조 없는 것만 삭제)·작업(하드 삭제), `M4 AC-14` 설정(미리보기만, 삭제는 사용자 결정 주석) ⑤ changes 파일(T11·T13 절 제외) | backend-dev | `supabase/scripts/{m4_precheck,m4_rollback_login_audit,activate_test_users,resume_test_admin,suspend_test_admin,bootstrap_admin,cleanup_test_data}.sql`, `_workspace/M4/02_backend-dev_changes.md`(T11·T13 절 제외) | SEC-08, SEC-02 / AC-09, SEC-F-06 | T1, T2 | 대기 |
| M4-T5 | **API 래퍼**: #57~#60 함수(`adminListProjects`, `adminViewProject`, `adminViewRun`, `adminOpsSummary`), 사용자 관리(`adminListUsers` = `from('profiles').select('…, departments(name)')`, 기존 `adminUpdateProfile` 확인·없으면 추가), 부서(`listAllDepartments`, `createDepartment`, `updateDepartment`), 감사 로그(`adminListAuditLogs`, action 접두 필터·최대 100). 오류 토큰 표 추가(아래). 사용자 텍스트 인자는 기존 `stripControlChars` 경유 | frontend-dev | `web/js/api.js` | ADM-01~05 / AC-09 | - (계약은 본 문서) | 대기 |
| M4-T6 | **라우트·메뉴**: `ADMIN_ROUTES`에 `/admin/users`, `/admin/departments`, `/admin/projects`, `/admin/ops` + 상세 `/admin/projects/{uuid}`(uuid 검사, 아니면 목록으로), `ADMIN_HOME`=`/admin/users`, `admin/nav.js` 항목 4개 추가(순서: 사용자·부서·작업 열람·운영·LLM 설정), `main.js ADMIN_VIEWS`·제목 표. 상단바 "관리자" 링크는 `ADMIN_HOME`을 따름. `llm.js`·`llm-form.js`는 고치지 않음 | frontend-dev | `web/js/router.js`, `web/js/main.js`, `web/js/admin/nav.js`, `web/js/components/topbar.js`(링크 대상만 바뀔 때) | ADM-01~04, AUTH-04(화면 분기) / AC-09 | T5 | 대기 |
| M4-T7 | **사용자·부서 화면**: `#/admin/users` — 승인 대기 먼저, 필터(상태·부서·검색), 열(부서·이름·이메일·상태·역할·가입일), 행 동작 승인/정지/재활성/역할 변경(확인 대화상자, 기본 포커스 취소, 본인 행은 비활성 + 이유 표시, 서버 토큰 `cannot_change_own_*` 문구). `#/admin/departments` — 목록(활성·비활성), 추가, 이름 수정, 비활성/재활성(비활성 부서 소속 사용자 수 표시, "가입 드롭다운에서 빠집니다" 안내). 모든 문자열 `h()` 텍스트 노드 | frontend-dev | `web/js/admin/users.js`, `web/js/admin/departments.js`, `web/css/app.css` | ADM-01, ADM-02, AUTH-02 / (AC-01·02 회귀) | T5, T6 | 대기 |
| M4-T8 | **작업 열람 화면**: `#/admin/projects` — 필터(부서·사용자·등급·상태·삭제 포함·검색), 표, CSV 내보내기(`admin/csv.js`: 수식 주입 이스케이프, BOM, 쉼표·따옴표·줄바꿈 인용, `safeFilename`), 머리에 "이 화면의 조회와 CSV는 감사 로그에 기록됩니다". `#/admin/projects/{id}` — 읽기 전용 상세(입력·분석·판정·PRD를 기존 안전 렌더러(`renderMarkdown`, `score-table.js`, `prd-view.js`)로, 편집·승인·실행 버튼 없음), 문서 메타데이터, 실행 목록 → 실행 선택 시 `admin_view_run` 로그를 로그 패널 표시 형식(모델명 포함)으로. 컴포넌트에 읽기 전용 옵션을 추가할 때 작업 화면 동작은 그대로 | frontend-dev | `web/js/admin/projects.js`, `web/js/admin/project-view.js`, `web/js/admin/csv.js`, `web/js/components/{score-table,prd-view,log-panel}.js`(읽기 전용 옵션 추가 시에만) | ADM-03, ADM-05, SEC-03 / AC-09, AC-14(표시 재사용) | T5, T6 | 대기 |
| M4-T9 | **운영 화면**: `#/admin/ops` — 기간 선택(1·7·30일), 카드(실행 수·성공률·오늘 LLM 사용량/일일 한도), 오류 코드 Top 5, 단계별 평균 소요, 일별·모델별 토큰 표(차트 라이브러리 없이 표·막대 CSS), 최근 감사 로그 100건(action 접두 필터: `admin.`·`auth.login`·`profile.`·`department.`·`llm_setting.`·`project.delete`, detail은 JSON 텍스트로만) | frontend-dev | `web/js/admin/ops.js` | ADM-04, ADM-05 / AC-09(감사 확인 화면) | T5, T6 | 대기 |
| M4-T10 | **SEC-F-25 안내 문구**: STEP 5·STEP 3 리포트 내려받기 영역에 한 줄(범위 판단 7). frontend changes 파일(확인 경로·기대 동작·컴포넌트 읽기 전용 옵션 영향) | frontend-dev | `web/js/steps/step5.js`, `web/js/steps/step3.js`, `_workspace/M4/02_frontend-dev_changes.md` | SEC-03, PRD-04 / SEC-F-25 | - | 대기 |
| M4-T11 | **클라우드 적용**(U1~U4, U6): 사전 확인 → 마이그레이션 2개 → Advisor → 실제 관리자 로그인 1회로 로그인 감사·로그인 정상 확인 → fixture 재생성 | **오케스트레이터+사용자** | `_workspace/M4/02_backend-dev_changes.md`(T11 절), `_workspace/M4/qa/t11_apply.md` | SEC-02, SEC-08 / AC-09 | T1~T4 | 대기 |
| M4-T12 | **AC-14용 두 번째 LLM 설정**(U5): 실제 관리자가 `#/admin/llm`에서 설정 생성 → 연결 테스트 1회 → **비활성으로 둠**. 오케스트레이터가 U7 뒤 테스트 관리자 `admin_list_llm_settings`로 식별 값(이름·모델·tier·`last_test_ok`·활성 여부) 확인 | **오케스트레이터+사용자** | `_workspace/M4/qa/t12_ac14_setting.md` | LLM-02, LLM-06 / AC-14 | T11 | 대기 |
| M4-T13 | **REST 검증 실행**(U7, 오케스트레이터 실행): resume → `check --llm-live` → 1분 뒤 `admin-users` → `ac14` → 종료 코드 0, 활성 설정이 원래 것인지 확인. 결과를 backend changes "T13" 절에 | **오케스트레이터+사용자** | `_workspace/M4/02_backend-dev_changes.md`(T13 절), `_workspace/M4/qa/{rls_check,admin_users,ac14}_result.json` | SEC-02, SEC-08 / AC-09, AC-14 (+회귀) | T12 | 대기 |
| M4-T14 | **QA**: **AC-09** 화면(테스트 관리자 → `#/admin/projects` → B 작업 상세 → 감사 로그에 `admin.view_project` target=B 작업, 운영 화면 감사 표에서도 보임) + REST 결과 인용(관리자 직접 조회 0건, `mask_preview` 404). **AC-14** 화면(테스트 관리자가 LLM 설정 화면에서 AC-14 설정 활성 → 계정 A로 STEP 2 분석 1회 → 로그 패널 "모델 gemini · {새 모델}" 스크린샷 → **원래 설정 다시 활성** → 배너 상태 확인). ADM-01(일회용 pending 계정 승인 → 그 계정 로그인 가능, 본인 행 비활성), ADM-02(`[M4 QA]` 부서 추가·이름 수정·비활성 → 가입 드롭다운에서 빠짐), ADM-03(필터·CSV 내용, `=1+1` 작업명의 수식 이스케이프), ADM-04 표시, SEC-F-25 문구. 정적 검사(`innerHTML`, `user_metadata`, 정규식 수량자 grep, 관리자 화면 직접 테이블 select 없음). 경계면 대조(api.js ↔ backend changes). 회귀(REST + 작업 목록·STEP 1·LLM 설정 화면 1회) | qa-verifier | `_workspace/M4/03_qa-verifier_report.md`, `_workspace/M4/qa/**`(T11~T13·T16 파일 제외), `docs/acceptance.md` | AC-09, AC-14 (+AC-01·02·04·07·08·12·13·16 회귀) / ADM-01~05 | T13 | 대기 |
| M4-T15 | **보안 검토(M4 변경분)**: SEC-F-13 닫힘 실측(관리자 토큰 직접 REST 5개 테이블·`mask_preview`·`project_step_states`·소유자 전용 RPC 경로로 우회되는지), 감사 RPC 우회(감사 실패 시 데이터 반환 여부), SEC-F-06 닫힘(REST `POST /auth/v1/token` 로그인 기록, SQL Editor role 변경 기록 actor null), 로그인 트리거 실패가 로그인을 막지 않는지(코드 근거), SEC-F-10 기록, 관리자 RPC 비관리자·pending·suspended 호출, `admin_update_profile` 권한 상승(자기 자신·마지막 관리자), 관리자 화면 XSS(작업명·이름·부서명·감사 detail에 HTML), CSV 수식 주입, 감사 detail에 업무 내용·비밀값 없음, 일회용 관리자 승격 계정이 남지 않는지. 실제 Gemini 호출 최대 6회. 만든 리소스는 `[SEC] M4` 접두만(T4 정리 절 대상). 재작업 뒤에는 "검토 후 갱신" + `docs/SECURITY_REVIEW.md` M4 절 | security-reviewer | `_workspace/M4/04_security-reviewer_findings.md`, `docs/SECURITY_REVIEW.md`(M4 절) | SEC-02, 03, 08, ADM-05 / AC-09, SEC-F-06·10·13·25 | T14 | 대기 |
| M4-T16 | **정리**(U8~U10): `cleanup_test_data.sql` M4 절 실행 → 실제 설정 활성·AC-14 설정 비활성 확인 → `suspend_test_admin.sql`(마지막). 오케스트레이터가 테스트 관리자 RPC 403 확인 | **오케스트레이터+사용자** | `_workspace/M4/qa/t16_cleanup.md` | SEC-02 / AC-09, AC-14 | T15 | 대기 |
| M4-T17 | **문서화**: README "관리자 페이지(사용자·부서·작업 열람·운영)·감사 로그 종류·로그인 감사 방식·관리자 열람은 RPC로만" 절, CHANGELOG M4, PROGRESS M4 행·이월 표(F-06·10·13·25)·사용자 대기 표. 보안 보고서가 재작업 뒤 갱신되면 그 뒤에 작성 | doc-writer | `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M4 종료 갱신), `_workspace/M4/05_doc-writer_summary.md` | (문서) AC-09, AC-14 | T16 | 대기 |

### 실행 차수

| 차수 | 작업 | 비고 |
|-----|-----|-----|
| 1 | backend T1~T4 한 호출 ∥ frontend T5~T10 한 호출 | 소유 파일 겹침 없음. 프런트는 계약만 보고 구현(목 데이터 금지) |
| 2 | T11 (O+U) | SQL Editor 3~4회, 실제 관리자 로그인 1회. 로그인 장애 시 즉시 롤백 스크립트 |
| 3 | T12 (O+U) | 실제 관리자 설정 생성, Gemini 1회 |
| 4 | T13 → T14 → T15 → T16 → T17 | QA 실패 시 진단 정보 확보 후 담당 재호출(최대 2회). QA 화면 실행과 `rls_check --llm-live`·`ac14`를 동시에 돌리지 않음(RPM 15) |

### 파일 소유권 요약

- backend-dev: `supabase/migrations/20261214001500_*.sql`, `…001600_*.sql`, `supabase/tests/rls/{audit_triggers,admin_views}.test.sql`, `supabase/tests/rest/**`, `supabase/scripts/{m4_precheck,m4_rollback_login_audit,activate_test_users,resume_test_admin,suspend_test_admin,bootstrap_admin,cleanup_test_data}.sql`, `_workspace/M4/02_backend-dev_changes.md`(T11·T13 절 제외)
- frontend-dev: `web/**`(M4에서 실제로 고치는 것은 T5~T10 목록. `web/js/admin/llm*.js`는 고치지 않음), `_workspace/M4/02_frontend-dev_changes.md`
- 오케스트레이터(+사용자): backend changes T11·T13 절, `_workspace/M4/qa/{t11_*,t12_*,t16_*}`, `_workspace/M4/qa/{rls_check,admin_users,ac14}_result.json`
- qa-verifier: `_workspace/M4/03_*`, `_workspace/M4/qa/**`(위 제외), `docs/acceptance.md`
- security-reviewer: `_workspace/M4/04_*`, `docs/SECURITY_REVIEW.md`(M4 절). scratch는 `…/scratch/sec/` 하위만
- doc-writer: `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M4 종료 갱신), `_workspace/M4/05_*`
- planner: 본 파일, `docs/PROGRESS.md`(M4 시작 표시)
- prompt-engineer: M4 작업 없음
- 기존 마이그레이션(`…0100~…1400`)은 고치지 않는다(추가만). Edge Function(`supabase/functions/**`)은 M4에서 고치지 않는다 — 고칠 필요가 생기면 오케스트레이터에 요청으로 남기고 재배포 단계를 추가한다.

## 테스트 계정 운용 (속성 변경 금지 제약)

| 계정 | M4 사용 | 바꾸지 않는 것 |
|-----|--------|-------------|
| A, B (`mq5test-a/b`) | 작업 소유자(AC-09 열람 대상 B, AC-14 실행 A) | role=user, status=active |
| PENDING | AC-02 회귀 | status=pending (승인 시험에 쓰지 않음) |
| ADMIN (`mq5test-admin`) | 관리자 화면·RPC, AC-09 열람자, AC-14 활성 전환 | role=admin. status는 resume(U7)~suspend(U10)만 active |
| **일회용 `mq5test-m4u-<무작위8>@<도메인>`** | 승인·정지·재활성·역할 변경 시험 | — |

`admin-users` 하위 명령(1회 실행):
1. 일회용 계정 2개 가입(이름 `[rls_check M4] 승인 대상 n`, 활성 부서, 동의). 비밀번호는 실행마다 무작위 32자, **메모리에만**(파일·결과에 남기지 않음 → 실행 뒤 아무도 로그인 못 함).
2. 계정 1: 가입 직후 RPC → 42501(pending) → 관리자 승인 → 재로그인 후 작업 생성 가능 → 정지 → 로그인은 되지만 RLS 거부(빈 결과/42501) → 역할 `admin` 승격 → **즉시 `user`로 강등** → 정지. 각 단계 뒤 `audit_logs`에 `profile.update`(actor=테스트 관리자, before/after) 1건씩.
3. 계정 1 본인 토큰으로 이름·부서 변경 → `profile.self_update` 1건(SEC-F-10).
4. 계정 2: `--keep-pending` 옵션일 때 **pending으로 남김**(QA가 화면 승인 시험에 사용, 이름 `[M4 QA] 승인 대상`). 옵션이 없으면 계정 1과 같이 정지.
5. `finally`: 승격한 계정이 남아 있으면 강등·정지. 결과 파일에 계정 이메일과 최종 상태 표(누가 admin으로 남았는지 0이어야 함).
- 비활성 부서로 가입 시도 → 거부(ADM-02 효과, AC-01 계열)도 이 하위 명령에서.
- 남은 일회용 계정은 정리 절(T4 ④)로 `auth.users`에서 삭제(cascade). 감사 로그는 변경 금지라 남는다.
- 가입은 Confirm email 꺼짐(SEC-F-02, M6 이월) 상태를 전제로 한다. Auth 가입 속도 제한에 걸리면 결과에 `rate_limited`로 남기고 5분 뒤 재실행.

## 사용자 단계 체크리스트 (완료 근거 칸)

근거가 빈 단계가 있으면 다음 차수로 넘어가지 않는다.

| # | 작업 | 단계 (수행자) | 완료 근거 (기록할 것) |
|---|-----|------------|-----------------|
| U1 | T11 | `m4_precheck.sql` 실행 (사용자, SQL Editor): `auth.sessions` 존재·트리거 권한, 기존 `auth.users` 트리거 2개, **U18 권한 쿼리 결과도 같은 실행에서** | 결과 행 보고(트리거 권한 `true`, U18 `svc_sel/ins/upd/del`·`auth_add`=false, `svc_add`=true, `svc_appr2`=false). 권한 `false`면 **중단 → C2 대안 결정** |
| U2 | T11 | `…001500_audit_triggers.sql` → `…001600_admin_views.sql` 적용 (사용자, SQL Editor) | 각 "Success" + 확인 쿼리(T4가 마이그레이션 끝 주석에 둠): 새 트리거 3개 이름, 5개 테이블 select 정책 정의에 `is_admin` 0건 |
| U3 | T11 | Security Advisor (사용자) | 새 경고가 "authenticated가 실행 가능한 definer 함수"(관리자 RPC 4개) 외에 없는지 요약 |
| U4 | T11 | 실제 관리자로 앱 로그아웃 → 로그인 (사용자). 오케스트레이터가 안내한 조회로 최근 `auth.login` 1건 확인 | **로그인 성공 여부**, `auth.login` 행의 시각·`detail` 키(`status`,`aal`) 보고. 로그인 실패면 즉시 `m4_rollback_login_audit.sql` 실행 후 보고 |
| U5 | T12 | 실제 관리자 → `#/admin/llm` → 새 설정: 이름 **`M4 AC-14`**, Gemini, 모델 **`gemini-2.5-flash-lite`**(AI Studio 목록과 다르면 다른 모델 — 현재 활성 모델과 **달라야 함**), tier free, RPM·일일·사용자별 일일은 **현재 활성 설정과 같게**(사용자별 50), 키는 AI Studio에서 직접 복사(채팅 금지) → 연결 테스트 → **활성으로 지정하지 않음** | 실제 입력한 **이름·모델 값**, "성공 · N ms", 비활성 상태 보고. 오케스트레이터가 U7 뒤 목록 조회로 같은 값 확인. **Gemini 1회** |
| U6 | T11 | `m2_fixture_artifacts.sql` 1회 + `m3b2_fixture_assessment.sql` 1회 (사용자, SQL Editor) — PROGRESS 대기 항목 "M2 fixture 재실행"을 여기서 닫음 | 각 스크립트 마지막 select의 fixture 개수(M2 미소비 ≥2, M3b-2 D·A 각 ≥2). 모자라면 한 번 더 |
| U7 | T13 | `resume_test_admin.sql` (사용자, **U2 뒤 새 버전**) | 마지막 select에서 테스트 관리자 `active` + 새 `profile.update` 감사 1건(actor null, reason) |
| U8 | T16 | `cleanup_test_data.sql` 23번~ 미리보기 → 삭제 절 주석 해제 후 실행 (사용자) | 미리보기 건수, 삭제 후 `mq5test-m4u-%` 0, `[M4 QA]`·`[SEC] M4`·`[rls_check M4]` 부서·작업 0 |
| U9 | T16 | 활성 설정 확인: 오케스트레이터가 `get_llm_notice`·관리자 목록으로 원래 설정 활성·`M4 AC-14` 비활성 확인. `M4 AC-14` 유지/삭제 결정(사용자) | 조회 결과, 결정 |
| U10 | T16 | `suspend_test_admin.sql` (사용자, 마지막) | 관리자 목록(테스트 관리자 `suspended`). 오케스트레이터가 테스트 관리자 RPC 403 확인 |

## 소모성 테스트 데이터·외부 호출 계획

### Gemini 호출 예산 (호출 = Provider HTTP 요청 1건, M3b 실측 단가: 분석 1회 = 3, 503 재시도 시 5~6 / 전체 흐름 9~16)

| 소비자 | 계정·설정 | 내부(요청) | 체감 |
|-----|-----|-----|-----|
| U5 연결 테스트 | 실제 관리자·AC-14 설정 | 1 | - |
| T13 `check --llm-live` 1회 | A·B, 원래 설정 | 13~23 (M3a 시험 1 + M3b-1 분석 3~6 + M3b-2 전체 흐름 9~16) | 분석 1 + 전체 흐름 1 |
| T13 `ac14` 1회 | A, **AC-14 설정** | 3~6 | 분석 1회 |
| T14 QA AC-14 화면 | A, AC-14 설정 | 3~6 | 분석 1회 |
| T15 보안 | B | ≤6 | 분석 최대 2회 (관리자 경로는 LLM 없음) |
| 재작업 예비 | A·B | `check --llm-live` 1회 13~23 + `ac14` 1회 3~6 | 분석 2 + 전체 흐름 1 |
| **합계** | | **약 42~71** | 분석 약 14~24회 분량. RPD 500의 8~14%, **하루 안에 가능** |

- 계정 A: `check` 일부 + ac14 + QA ≈ 15회 안팎 → 사용자별 일일 50 안. AC-14 설정의 사용자별 한도도 50으로 맞춘다(U5) — 아니면 A가 그 설정에서 먼저 막힌다.
- 무료 쿼터는 모델별이라 AC-14 실행(9~12건)은 `gemini-2.5-flash-lite` 쿼터를 쓴다.
- Gemini 5xx는 같은 호출 1회 재실행으로 재현 여부부터 확인(재작업 미산입).

### 기타 소모성 데이터

| 자원 | 소비자별 사용량 | 재생성·복구 |
|-----|--------------|----------|
| M2 fixture(승인 전 분석) | `check` 1회당 1 → T13 1 + 재실행 예비 1 = **2** | U6 `m2_fixture_artifacts.sql` |
| M3b-2 fixture(D 1·A 1) | `check` 1회당 D 1·A 1 → **각 2** | U6 `m3b2_fixture_assessment.sql` |
| 일회용 계정 `mq5test-m4u-*` | `admin-users` 1회당 2(1개 정지, 1개 QA용 pending) · QA 화면 승인 1(위 pending 사용) · 보안 ≤2(`[SEC] M4` 이름) → **최대 6~8** | 재실행 시 새로 가입. 정리 U8 |
| 활성 LLM 설정(전체 사용자 영향) | `ac14` 약 2~3분, QA AC-14 화면 약 5분 | 각자 finally/끝에서 원래 설정 재활성. U9 최종 확인. 중단되면 오케스트레이터가 테스트 관리자로 즉시 복구 |
| 테스트 부서 | rls_check 실행당 1(`[rls_check M4] 부서 <무작위>`, 끝에 비활성), QA 1(`[M4 QA] …`), 보안 ≤2(`[SEC] M4 …`) | 이름 유일이라 무작위 접미사. 정리 U8(참조 없는 것만 삭제) |
| 관리자 열람 감사 로그 | 매 열람 1건(변경 금지라 남음) | 정리 불가 — 문서에 "테스트 관리자 actor의 `admin.*` 로그는 검증 흔적"으로 기록 |
| 테스트 관리자 active 창 | U7 ~ U10 | 중단되면 즉시 suspend, 재개 시 resume |

## API 계약 (프런트-백엔드 경계)

M1 #1~#13, M2 #14~#25, M3a #26~#38, M3b #39~#56은 유효하다. **예외(변경)**: #49 `runs`·`run_logs`, #54 `documents`, `projects`·`artifacts` 직접 조회는 관리자에게도 **소유자 분기만** 적용된다(관리자 본인 작업 외 `[]`). 48-P `mask_preview`는 관리자 토큰으로 타인 작업이면 404.

공통: 관리자 RPC는 `is_admin()`만, 그 밖 `42501 forbidden`, anon 401. 감사 insert가 실패하면 RPC 전체가 실패한다(결과 없이 500/오류). 응답·감사 detail에 비밀값 없음.

| # | 엔드포인트 | 요청 | 응답 | 오류 |
|---|----|----|----|----|
| 57 | RPC `admin_list_projects` | `rpc('admin_list_projects', { p_department_id, p_owner_id, p_grade, p_status, p_include_deleted:false, p_query, p_limit:100, p_offset:0, p_purpose:'list'\|'csv' })` (모두 선택) | `{ total, rows:[{ id, task_name, status, grade, created_at, updated_at, deleted_at, owner_id, owner_name, owner_email, department_id, department_name }] }` `updated_at desc`. 감사 `admin.list_projects` detail `{filters, count, purpose}` | `22023 invalid_filter`(enum·uuid·검색어 1~100자·limit 1~200) / `42501 forbidden` |
| 58 | RPC `admin_view_project` | `rpc('admin_view_project', { p_project_id })` | `{ project:{…#57 행}, artifacts:[{stage, version, payload, approved_at, approved_by_name, created_at}](단계별 현재 버전), documents:[{id, filename(마스킹본), type_tag, chars, created_at, deleted_at}], runs:[{id, stage, status, provider, model, prompt_version, iteration, tokens_in, tokens_out, error_code, started_at, ended_at}] }`. 감사 `admin.view_project` target=project_id detail `{owner_id}` | `P0002 not_found` / `42501 forbidden` |
| 59 | RPC `admin_view_run` | `rpc('admin_view_run', { p_run_id })` | `{ run:{#58 runs 행 + project_id}, logs:[{seq, type, tool, summary, payload, latency_ms, tokens_in, tokens_out, created_at}] }`. 감사 `admin.view_run` target=run_id detail `{project_id, owner_id}` | `P0002 not_found` / `42501 forbidden` |
| 60 | RPC `admin_ops_summary` | `rpc('admin_ops_summary', { p_days: 1\|7\|30 })` | `{ runs:{total, by_status:{…}, success_rate}, error_top:[{error_code, count}], stage_avg_ms:{analyze, assess, prd}, tokens:[{day, model, tokens_in, tokens_out}], today:{used, daily_limit, active_model} }` (업무 내용 없음, 감사 없음) | `22023 invalid_filter` / `42501 forbidden` |
| 61 | `profiles` 목록(기존) | `from('profiles').select('user_id,name,email,role,status,created_at,department_id,departments(name)').order('status').order('created_at',{ascending:false})` | 관리자 전체 행 | 일반 사용자는 본인 1행 |
| 62 | RPC `admin_update_profile`(M1, 재정의) | `rpc('admin_update_profile', { p_user_id, p_status, p_role })` | 갱신된 profiles 행. 감사는 트리거(#64)가 기록(동작 같음) | M1과 같음: `forbidden`, `cannot_change_own_role`, `cannot_change_own_status`, `invalid_value`, `not_found` |
| 63 | `departments`(기존) | `from('departments').select('id,name,active,created_at,updated_at')` / `.insert({name})` / `.update({name}\|{active}).eq('id',id)` | 행. 감사는 트리거(#65) | `23505`(이름 중복 → 토큰 `duplicate_department`), `23514`(이름 1~100자 → `invalid_department_name`), 일반 사용자 쓰기 `42501` |
| 64 | 트리거 `profiles` 감사 | - | `profile.update`(role·status 변경) / `profile.self_update`(본인이 name·department_id 변경): actor=`auth.uid()`(SQL Editor null), target=user_id, detail `{before:{바뀐 칸}, after:{바뀐 칸}, via:'rpc'\|'self'\|'sql_editor', reason?}`. 이름은 길이만이 아니라 값 그대로(관리 메타데이터) | - |
| 65 | 트리거 `departments` 감사 | - | `department.create` / `department.update` detail `{before, after}`(name·active) | - |
| 66 | 트리거 `auth.sessions` 로그인 감사 | - | `auth.login` actor=user_id, target=user_id, detail `{status, aal, via:'session'}`. 실패해도 로그인은 진행 | - |
| 67 | RPC `record_login`(M1, 재정의) | 기존 그대로 | void, **기록 없음**(#66이 대신) | 기존 그대로 |
| 68 | `audit_logs` 목록(기존) | `from('audit_logs').select('id,actor_id,action,target,detail,at').like('action', '<접두>%').order('at',{ascending:false}).limit(100)` | 관리자만 행 | 일반 사용자 `[]` |

### 오류 토큰 → 화면 문구 (api.js 추가분)

| 토큰 | 문구 |
|-----|-----|
| `invalid_filter` | 검색 조건을 확인해 주세요 |
| `cannot_change_own_role` | 자기 자신의 역할은 바꿀 수 없습니다 |
| `cannot_change_own_status` | 자기 자신의 상태는 바꿀 수 없습니다 |
| `invalid_value` | 바꿀 값이 올바르지 않습니다 |
| `duplicate_department` | 같은 이름의 부서가 이미 있습니다 |
| `invalid_department_name` | 부서 이름은 1~100자로 입력해 주세요 |
| `not_found`(관리자 화면) | 대상을 찾을 수 없습니다. 목록을 새로고침해 주세요 |

### QA가 쓸 REST 항목 (T3, ID는 예시)

| ID | 확인 | 기대 |
|----|-----|-----|
| AC08-09' | 관리자 토큰 `GET projects?id=eq.<B작업>` | 200 `[]` |
| AC08-21' | 관리자 토큰 `GET artifacts?project_id=eq.<A작업>` | 200 `[]` |
| F13-01 | 관리자 토큰 `runs`·`run_logs`·`documents`(삭제 행 포함) 타인 행 | 각 200 `[]` |
| F13-02 | 관리자 토큰 `agent-run` `mask_preview` B 작업 | 404 `not_found` |
| F13-03 | 관리자 본인 작업 직접 조회 | 보임(소유자 분기) |
| AC09-01 | 관리자 `admin_view_project(B작업)` | 200, artifacts·runs 포함, 문서 파일명에 원문 PII 없음 |
| AC09-02 | 직후 `audit_logs` `admin.view_project` target=B작업 | 정확히 +1, actor=테스트 관리자, detail 키 `owner_id`만 |
| AC09-03 | `admin_view_run` → 감사 `admin.view_run` | +1 |
| AC09-04 | `admin_list_projects` 필터(부서·등급·상태)·`purpose:'csv'` → 감사 | 필터 결과 일치, detail `purpose='csv'` |
| AC09-05 | A·pending·anon이 #57~#60 | 42501 / 42501 / 401 |
| ADM04-01 | `admin_ops_summary(7)` | 키 구조, 응답 문자열에 작업명·업무 내용 없음 |
| F06-01 | `POST /auth/v1/token`으로 B 로그인 | `auth.login` +1 (`record_login` 호출 없이) |
| F06-02 | `record_login` 호출 | 기록 수 변화 없음 |
| ADM01-01~06 | (`admin-users`) 일회용 계정 승인·정지·재활성·승격·강등 | 각 단계 상태 + `profile.update` 1건씩, 최종 admin 남음 0 |
| F10-01 | (`admin-users`) 본인 이름·부서 변경 | `profile.self_update` 1건 |
| ADM02-01~03 | 부서 추가·이름 수정·비활성 → anon 가입 드롭다운 목록 제외, 비활성 부서로 가입 거부 | `department.create/update` 감사, 가입 400/500 `invalid_signup: department` |
| AC14-01 | (`ac14`) AC-14 설정 활성 → A 분석 start | 202 응답 `model` = 새 모델 |
| AC14-02 | run 종료 후 `runs` | `model`=새 모델, `setting_id`=AC-14 설정, `status` `awaiting_approval` |
| AC14-03 | 원래 설정 재활성 → `get_llm_notice`·관리자 목록 | 원래 설정 활성, 활성 1개 |
| 회귀 | M1~M3b-2 기존 항목 | 위 2건 기대값 변경 외 모두 pass, skipped 0(fixture 있음) |

## 사용자 결정 (2026-12-15)

| 항목 | 결정 |
|-----|-----|
| 작업표 전체 | **승인**. 실행: backend T1~T4 ∥ frontend T5~T10 → T11 → T12 → T13 → T14 → T15 → T16 → T17 |
| C1~C12 | **모두 (a) 권장안** |
| C2 로그인 감사 | `auth.sessions` 트리거로 진행. U1에서 트리거 권한이 없으면 (b) Custom Access Token Hook으로 전환, U4 로그인 실패 시 즉시 `m4_rollback_login_audit.sql` 롤백 |
| C4 시험 계정 | 일회용 계정 자동 가입 허용(`mq5test-m4u-` 접두, 최대 6~8개, 정리 SQL로 삭제) |
| P12 | **반영** — PRD v2.6 §9 다섯 테이블 RLS 칸, 부록 A v2.6 행, 머리 상태 표기 |

## 사용자 결정 필요 (결정 전 기록, 위 표가 우선)

| # | 항목 | 선택지 | 권장 |
|---|-----|-------|-----|
| C1 | SEC-F-13 처리 | (a) 5개 테이블 RLS 관리자 분기 제거 + 감사 RPC로만 열람 / (b) RLS 유지 + 화면에서 열람 기록(REST 직접 읽기는 기록 안 됨) / (c) 현 상태 수용·문서화 | **(a)**. (b)는 F-13을 닫지 못하고, (c)는 SEC-08 "관리자 열람" 감사 요구와 AC-09 "감사 로그 기록"을 우회 가능 상태로 둔다. (a)는 PRD §9 문구 보완(P12) 필요 |
| C2 | 로그인 감사(SEC-F-06 ②) | (a) `auth.sessions` insert 트리거(대시보드 설정 없음, U1 권한 확인 필요) / (b) Custom Access Token Hook(대시보드에서 켬, 토큰 갱신마다 실행돼 `authentication_method`로 걸러야 하고 함수 오류 시 로그인 전체가 막힘) / (c) `record_login` 유지 + Supabase Auth 로그를 근거로 문서화(닫히지 않음) | **(a)**. U1에서 권한이 없으면 (b)로 전환(T1 재작업 1회 소비) |
| C3 | SEC-F-10 부서 변경 | (a) 본인 변경 허용 유지 + 트리거로 기록 / (b) 부서 변경을 관리자 전용으로(계약 #6·화면 변경) | **(a)**. 부서가 아직 권한 근거가 아니고, 기록만으로 F-10의 "기록 없음"이 해소된다 |
| C4 | 승인·역할 변경 시험 계정 | (a) `admin-users`가 실행마다 일회용 계정 가입(무작위 비밀번호, 끝에 정지, 정리 SQL로 삭제) / (b) 사용자가 앱에서 `[QA]` 계정을 직접 가입(재실행마다 다시 가입 필요) / (c) 계정 B를 잠시 바꾸고 복구(제약 위반, 그 사이 AC-08 회귀 깨짐) | **(a)** + QA 화면 승인용 pending 1개를 같은 명령이 남김(`--keep-pending`) |
| C5 | AC-14 방법 | (a) 실제 관리자가 `M4 AC-14`(다른 모델) 설정을 하나 더 만들고, 검증은 활성 전환 → 실행 → 복구 / (b) 테스트 관리자가 실제 활성 설정의 모델을 잠시 바꾸고 복구(키 입력 없음, 그러나 "실제 설정 수정 금지" 규칙 예외·감사에 테스트 관리자의 실제 설정 수정이 남음) / (c) 실제 관리자가 AC-14 전체를 손으로 수행하고 보고 | **(a)**. M5 세팅 비교에서도 재사용. U5 키 입력 1회만 사용자 부담 |
| C6 | 관리자 문서 본문 열람 | (a) 메타데이터만(마스킹 파일명·글자 수) / (b) 감사 RPC로 마스킹 본문까지 | **(a)**. 판정 근거는 분석 artifact의 `reference_findings`로 이미 보임 |
| C7 | ADM-04(P1) 운영 화면 범위 | (a) 집계 RPC + 최근 감사 로그 표 / (b) M4에서 제외(M6 이후) | **(a)**. §15 M4 내용에 "운영"이 명시돼 있고 감사 로그 확인 화면이 AC-09 확인에도 쓰임 |
| C8 | 부서 화면 위치 | (a) 별도 메뉴 `#/admin/departments` / (b) 사용자 화면 안 탭 | **(a)**(파일 크기·QA 분리) |
| C9 | CSV 생성 위치 | (a) 브라우저(목록 RPC 결과, 감사 `purpose:'csv'`) / (b) 서버 RPC가 CSV 문자열 반환 | **(a)** |
| C10 | 관리자 첫 화면 | (a) `#/admin/users` / (b) `#/admin/llm` 유지 | **(a)** |
| C11 | 사용자 목록 열람 감사 | (a) 감사 안 함(사용자 관리 메타데이터, 직접 select 유지) / (b) RPC로 바꿔 `admin.list_users` 기록 | **(a)**. SEC-08의 "관리자 열람"은 업무 내용 열람으로 해석 |
| C12 | 회귀 `--llm-live` | (a) `check --llm-live` 1회 + 재실행은 `--llm-live` 없이 / (b) 매번 `--llm-live` | **(a)**. RLS 변경이 소유자 run·log 읽기에 영향 없는지 1회 실측이면 충분 |

## 미해결 사용자 대기와 M4 영향

| 항목 | M4 진행을 막는가 | 처리 |
|-----|-------------|-----|
| U18 권한 쿼리 결과 | **막지 않음** (M3b 승인 테이블의 서비스 역할 권한, M4 변경과 무관) | U1 `m4_precheck.sql`에 같은 쿼리를 넣어 SQL Editor 한 번에 닫기 |
| M2 fixture 재실행 | **회귀 판정을 막음** (없으면 AC-04 REST 12건 SKIP → T13 `skipped 0` 불가) | U6에서 M3b-2 fixture와 함께 실행 |
| U15 평가셋 라벨 | 막지 않음 | M5 |
| C29 등급 계산식 확인 | 막지 않음 | M5 |

## 확인 필요 / PRD 변경 제안

### 확인 필요 (가정대로 진행)

| # | 항목 | 가정 |
|---|-----|-----|
| Q1 | `auth.sessions` 트리거 권한 | M1의 `auth.users` 트리거가 적용됐으므로 가능하다고 본다. U1에서 `false`면 C2 (b)로 |
| Q2 | 세션 생성 시점 | 비밀번호 로그인·복구 링크·가입 직후 자동 로그인마다 새 세션 행, 토큰 갱신은 새 행 없음. U4·F06-01에서 실측해 다르면 backend changes에 기록 |
| Q3 | 마이그레이션 번호 | `20261214001500`, `…001600`(기존 순서 유지) |
| Q4 | pgTAP | 이전처럼 실행 환경 없음 → REST로 대체, 미검증 기록 |
| Q5 | 관리자 RPC 감사 실패 시 | RPC 전체 실패(결과 미반환). 감사 테이블 쓰기 실패는 드물고, 열람만 되고 기록이 빠지는 쪽이 더 나쁘다 |
| Q6 | `admin_view_project`의 artifacts 범위 | 단계별 **현재 버전**만. 이전 버전 비교(WS-03, P1)는 범위 밖 |
| Q7 | Auth 가입 속도 제한 | 일회용 계정 최대 8개/일은 기본 한도 안으로 본다. 걸리면 5분 뒤 재실행 |

### PRD 변경 제안 (사용자 승인 필요)

| # | 위치 | 제안 | 이유 |
|---|-----|-----|-----|
| P12 | §9 `projects`·`artifacts`·`runs`·`run_logs`·`documents` RLS 칸 | "admin 읽기" → "admin은 **감사 기록되는 관리자 RPC로만** 읽기(테이블 직접 읽기는 소유자만, SEC-08·ADM-05)". 부록 A에 v2.6 행 | C1 (a)를 택하면 테이블 수준에서 관리자 직접 읽기가 없어지므로 §9 문구와 구현이 어긋난다. 승인되지 않으면 C1 (a) 구현은 그대로 두되 "관리자 읽기 = RPC 경유"를 구현 명세로만 기록 |

§15 M4 내용과 AC-09·14 문구는 바꾸지 않는다.
