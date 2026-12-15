# M4 backend-dev 변경 내역 (T1~T4)

작성: backend-dev · 2026-12-15 · 근거: `_workspace/M4/01_planner_tasks.md`(계약 #57~#68, C1~C12 모두 (a)), PRD §5.5·§9·§12, `supabase-backend`·`runtime-agent-loop` 스킬

**상태: 전부 미실행.** 배포·SQL 적용·Gemini 호출 금지 지시에 따라 SQL·pgTAP·REST 를 한 번도 실행하지 않았다. 실행한 검사는 `node --check supabase/tests/rest/rls_check.mjs`(통과)와 정적 확인(헬퍼 이름 존재, SQL 정규식 수량자 ≤255 — `{8}`·`{4}`·`{12}` 만)뿐이다. T11·T13 절은 오케스트레이터가 채운다.

## 1. 변경 파일

| 작업 | 파일 | 내용 |
| --- | --- | --- |
| T1 | `supabase/migrations/20261214001500_audit_triggers.sql` (신규) | #64 `profiles_audit_after_update`, #65 `departments_audit`, #66 `mq5_audit_login_on_session`(auth.sessions after insert, 오류 삼킴), #62 `admin_update_profile` 재정의(수동 insert 제거), #67 `record_login` no-op. 트리거 함수 3개 security definer·`search_path=''`·EXECUTE 는 public·anon·authenticated·service_role 모두 회수 |
| T1 | `supabase/tests/rls/audit_triggers.test.sql` (신규) | 권한·definer·트리거 존재, 승인 1건 detail 정확 일치, 승격·강등, 같은 값 무기록, self_update, SQL Editor 사유(제어문자 공백화), 부서 생성·수정·비활성, 로그인 기록·세션 update 무기록, **감사 insert 실패해도 세션 insert 성공**, record_login 무기록·anon 42501, detail 에 ip·user_agent 없음 |
| T2 | `supabase/migrations/20261214001600_admin_views.sql` (신규) | 5개 테이블 select 정책 교체(관리자 분기 제거), `private.admin_project_json`, #57~#60 RPC |
| T2 | `supabase/tests/rls/admin_views.test.sql` (신규) | 정책 구성, 관리자 직접 select 0행(본인 작업만 1), 소유자 회귀, RPC 권한(anon·service_role false), 비관리자·pending·정지 관리자 42501, 열람·감사 1건·detail, 문서 메타데이터만, 필터·입력 검증, CSV limit 2000, 운영 집계 키·누출 없음·감사 없음, 감사 실패 시 RPC 실패 |
| T3 | `supabase/tests/rest/rls_check.mjs` | 아래 4절 |
| T3 | `README.md` | "M4 적용·검증 순서" 절 추가, "첫 관리자 만들기" 3번 갱신 |
| T4 | `supabase/scripts/m4_precheck.sql` (신규) | U1+U18 한 행 결과 |
| T4 | `supabase/scripts/m4_rollback_login_audit.sql` (신규) | 세션 트리거·함수 제거 + M1 `record_login`(60초 중복 방지) 복원 + 확인 select |
| T4 | `supabase/scripts/{activate_test_users,resume_test_admin,suspend_test_admin,bootstrap_admin}.sql` | 수동 `audit_logs` insert 제거 → 1500 트리거 존재 가드 + `set_config('app.audit_reason', …, true)`. 머리 주석 "001500 적용 뒤 사용". bootstrap 의 이메일 값은 그대로 |
| T4 | `supabase/scripts/cleanup_test_data.sql` | 23~28번 추가(아래 7절) |

Edge Function 변경 없음.

## 2. 엔드포인트 (요청·응답 예시)

모두 `POST /rest/v1/rpc/<name>`, 관리자 JWT. 응답은 단일 jsonb. 오류는 PostgREST `{code, message, details}` — `message` 가 토큰.

| SQLSTATE / 토큰 | HTTP | 언제 |
| --- | --- | --- |
| 42501 `forbidden` | 403 | 비관리자·pending·정지 관리자 |
| 42501 (토큰 없음) | 401 | anon(EXECUTE 없음). 인자 이름이 틀리면 404 `PGRST202` |
| 22023 `invalid_filter` (details = 필드명) | 400 | 목록 필터·운영 일수 |
| P0002 `not_found` | 400 | 없는 작업·실행, null id |

### #57 `admin_list_projects`
요청(9개 인자 모두 선택, 이름으로):
```json
{"p_department_id":null,"p_owner_id":"b2b2…","p_grade":null,"p_status":"draft","p_include_deleted":false,
 "p_query":"판매","p_limit":50,"p_offset":0,"p_purpose":"list"}
```
- uuid 인자는 **text** — 형식 오류를 22P02 가 아니라 22023 `invalid_filter`(details `department_id`·`owner_id`)로 돌려주기 위해.
- grade `A|B|C|D|HOLD`, status `draft|analyzed|judged|prd_final|closed`, query 는 trim 후 1~100자·제어문자 없음(작업명·소유자 이름·이메일 부분 일치, 대소문자 무시), offset 0~100000, purpose `list|csv`.
- **limit: list 1~200, csv 1~2000** (아래 8절 답 2). 기본 100.
- 정렬: `updated_at desc, id`.
응답:
```json
{"total":2,"rows":[{"id":"…","task_name":"…","status":"draft","grade":null,"created_at":"…","updated_at":"…","deleted_at":null,
  "owner_id":"…","owner_name":"…","owner_email":"…","department_id":"…","department_name":"…"}]}
```
감사(성공 시마다 1건): `admin.list_projects`, target null, detail `{filters:{department_id, owner_id, grade, status, include_deleted, query, limit, offset}, count, total, purpose}`. 거부·검증 실패는 기록 없음.

### #58 `admin_view_project` — `{"p_project_id":"…"}`
```json
{"project":{…#57 행 12키…},
 "artifacts":[{"stage":"input","version":1,"payload":{…},"approved_at":null,"approved_by_name":null,"created_at":"…"}, …],
 "documents":[{"id":"…","filename":"연락처 [전화번호] 목록.txt","type_tag":"sop","chars":14,"created_at":"…","deleted_at":null}],
 "runs":[{"id":"…","stage":"analyze","status":"awaiting_approval","provider":"gemini","model":"…","prompt_version":"plan.v2+analyze.v1",
          "iteration":…,"tokens_in":…,"tokens_out":…,"error_code":null,"started_at":"…","ended_at":"…"}]}
```
- runs 항목에 `setting_id` 는 없다(실행 설정 확인은 소유자 runs 조회 — ac14 가 그렇게 함).
- artifacts: 단계별 현재 버전, 순서 input → analysis → assessment → prd. 삭제된 작업도 열람 가능.
- documents: **메타데이터만**(본문·masked_text·findings 없음, C6), 삭제 문서 포함. runs: 최신순 최대 100.
- 감사: `admin.view_project` target=project_id, detail `{owner_id}`.

### #59 `admin_view_run` — `{"p_run_id":"…"}`
`{"run":{…#58 runs 항목 + project_id…},"logs":[{"seq":1,"type":"plan","tool":null,"summary":"…","payload":{…},"latency_ms":…,"tokens_in":…,"tokens_out":…,"created_at":"…"}]}` — logs seq 순 최대 500.
감사: `admin.view_run` target=run_id, detail `{project_id, owner_id}`.

### #60 `admin_ops_summary` — `{"p_days":7}` (1~30 정수, 화면 1·7·30)
```json
{"days":7,
 "runs":{"total":12,"by_status":{"running":0,"awaiting_approval":5,"completed":4,"failed":3,"cancelled":0},"success_rate":0.75},
 "error_top":[{"error_code":"invalid_key","count":2}],
 "stage_avg_ms":{"analyze":41000,"assess":null,"prd":null},
 "tokens":[{"day":"2026-12-15","model":"gemini-2.5-flash","tokens_in":1234,"tokens_out":567}],
 "today":{"used":31,"daily_limit":250,"active_model":"gemini-2.5-flash"}}
```
- `success_rate` = (awaiting_approval + completed) / (running 이 아닌 실행 수). **0~1 비율, 소수 4자리**, 끝난 실행이 없으면 null.
- 업무 내용(작업명·입력·산출물) 없음. **감사 없음**(판단 5). 활성 설정이 없으면 today 세 값 null.

### #62~#68 (기존 경로, 동작 변화만)
- #62 `admin_update_profile`: 응답·오류 동일. 감사는 #64 트리거가 `profile.update` detail `{before:{바뀐 칸}, after:{바뀐 칸}, via:'rpc'}` 로 남김.
- #63 departments: insert·update 감사는 #65 트리거(`department.create` `{before:null, after:{name, active}}`, `department.update` 바뀐 칸만).
- #66 로그인: `POST /auth/v1/token` 성공 → auth.sessions insert → `auth.login` actor=target=user_id, detail `{status, aal, via:'session'}`. 실패 시 경고 로그 `mq5_login_audit_failed sqlstate=…` 만 남기고 로그인 진행.
- #67 `record_login`: 200(void), 기록 없음. anon 42501 그대로.

## 3. RLS·권한 요약

| 객체 | 변경 |
| --- | --- |
| `projects_select_owner`, `artifacts_select_owner`, `runs_select_owner`, `run_logs_select_owner`, `documents_select_owner` | 옛 `*_owner_or_admin` 정책을 지우고 소유자 분기만 그대로 재생성(documents 는 `deleted_at is null` 유지). 관리자도 남의 행 직접 select 0건, 본인 작업은 보임. `project_step_states`(invoker)도 남의 작업이면 not_found |
| #57~#60 | security definer, `search_path=''`, EXECUTE: authenticated 만(public·anon·**service_role 회수**, pgTAP 단정). 함수 안에서 `is_admin()`(active admin) 확인 |
| `private.admin_project_json` | EXECUTE 전부 회수(service_role 포함) |
| 트리거 함수 3개 | EXECUTE 전부 회수(트리거 실행에는 불필요) |
| 테이블 grant | 변화 없음 |

## 4. rls_check.mjs 변경

- **AC08-09 기대값 변경**: "관리자 B 작업 조회 200+1건" → **"200 []"**. 근거: C1·P12·SEC-F-13 — 1600 이 projects select 에서 관리자 분기를 뺐고 관리자 열람은 감사되는 #58 로만 한다(AC09-01·02 가 대신 확인).
- **AC08-21 기대값 변경**: 관리자 artifacts 직접 조회 "1건 이상" → **"200 []"**. 근거 같음.
- AC08-15: 감사 조회에 `action=eq.auth.login` 필터 추가(로그인 기록이 세션 트리거로 바뀌어 다른 감사 행에 밀릴 수 있음).
- `activationSql()`(signup 이 출력하는 활성화 SQL): 수동 insert 제거, 1500 가드 + `app.audit_reason`.
- **check 에 M4 구간(`phaseM4`)**, Gemini 0: M4-00 준비, F13-01~04, AC09-01~05, ADM04-01, F06-01·02. AC09-03 은 같은 check 의 M3b 구간이 만든 `[rls_check M3b] B` 작업의 실행을 목록 RPC 로 찾음(없으면 SKIP). 끝에 M4 작업 소프트 삭제.
  - anon 거부 판정은 401 42501 또는 404 PGRST202 (둘 다 실행되지 않음 — M3b-2 DOC-04 와 같은 근거).
- **하위 명령 `admin-users [--keep-pending]`**: 테스트 부서 추가(ADM02-01)·수정(02)·중복 23505·101자 23514(04) → 일회용 계정 2개 가입(`{prefix}-m4u-<hex8>@{domain}`, 32자 무작위 비밀번호는 SECRETS 에만) → ADM01-01~09·F10-01 → 부서 비활성(ADM02-03: 감사, anon 목록 제외, **관리자에게는 비활성으로 보임**, 그 부서로 가입 실패·로그인 400) → `finally` 강등·정지 + 최종 상태(ADM01-CLEANUP: admin 0, active 0). Auth 약 7~9건, Gemini 0.
- **하위 명령 `ac14`**: 비활성·gemini·`last_test_ok`·분석 모델이 활성과 다른 설정을 찾음(이름 `AC-14` 우선, 0·복수면 후보 목록 출력 후 SKIP) → 활성 → A 분석 start(AC14-01) → **즉시 원래 설정 복구** → 폴링(AC14-02, 실패 시 runDiag 를 정리 전에 기록) → AC14-03(활성 1개=원래, `get_llm_notice`) → `finally` 복구 재확인·소프트 삭제. Gemini 3~6.

## 5. 계약과의 차이

1. #57 감사 detail 에 `total` 추가(계약은 `count` 만). 목록 응답 `{total, rows}`.
2. #57 uuid 필터 인자가 text(위 이유). PostgREST 호출 형태는 같음.
3. #57 limit 상한: csv 목적일 때 2000(frontend 요청 반영, 8절).
4. #60 응답에 `days` 추가, p_days 는 1~30 아무 정수나 허용(계약은 1·7·30).
5. #62: 같은 값으로 바꾸는 호출은 감사 행이 없음(트리거가 바뀐 칸이 없으면 기록 안 함). M1 은 1건 남겼음.
6. SQL Editor 스크립트의 감사 action 이 `profile.activate_test_user`·`profile.resume_test_admin`·`profile.suspend_test_admin`·`profile.bootstrap_admin` → 모두 **`profile.update` (via `sql_editor`, reason)** 으로 통일. 운영 화면 감사 필터 `profile.` 접두에는 그대로 걸린다.
7. 롤백 스크립트는 세션 트리거를 빼면서 M1 `record_login` 기록을 되살린다(감사 공백 방지).
8. SEC-F-24 이전에 원문 파일명으로 저장된 documents 행은 #58 이 다시 마스킹하지 않는다(그대로 반환). 해당 행은 cleanup 22번으로 지운다.
9. #58 runs 최대 100, #59 logs 최대 500 (계약에 상한 없음).

## 6. M4 기대값으로 고친 기존 pgTAP 단정 (오케스트레이터 지시, 결정 C1·C2·P12)

| 파일 | 위치 | 이전 | 이후 |
| --- | --- | --- | --- |
| `tests/rls/audit_admin.test.sql` | 62~64행 | record_login 기록·60초 중복 무시 | 호출 성공(no-op)만 확인 + 근거 주석 |
| 〃 | 79~83행 | `auth.login` 1건 + detail status pending (2개 단정) | `auth.login` **0건** 1개 단정(#67 no-op, 로그인 감사는 세션 트리거 — `audit_triggers.test.sql` 이 확인) |
| `tests/rls/projects.test.sql` | 183행 | 관리자 4건 조회 | **0건**(4개 모두 타인 소유) |
| `tests/rls/artifacts.test.sql` | 164·168~171행 | 관리자 artifacts 1건, `project_step_states` 5행 | artifacts **0건**, `project_step_states` **P0002 not_found** |
| `tests/rls/runs.test.sql` | 200행 | admin run 1건 | **0건** |
| `tests/rls/documents.test.sql` | 221·223행 | admin 문서 2건 | **0건** |

모든 파일이 `no_plan()` 이라 계획 수는 바꿀 필요 없음. audit_admin 의 승인 감사 단정(약 100행, `profile.update` before pending → after active 1건)은 1500 트리거도 같은 형식으로 남기므로 그대로 둠. 고친 파일도 미실행이며 **1500·1600 적용 뒤에만 통과**(적용 전에는 위 단정이 실패).

## 7. 사용자 단계 순서 (T11·T13 이 쓰는 값)

1. **U1** `supabase/scripts/m4_precheck.sql` → 한 행 보고. 기대: `sessions_exists` true, `can_trigger_sessions` true, `sessions_cols` 3, `login_trigger_free` true, `svc_sel/ins/upd/del`·`auth_add`·`svc_appr2` false, `svc_add` true, `admin_select_policies` 5, `applied_1500/1600` false. `users_triggers` 는 참고용. **`can_trigger_sessions` false 면 중단 → C2 대안.**
2. **U2** `…001500_audit_triggers.sql` → `…001600_admin_views.sql` (파일 전체씩). 각 파일 끝 주석의 확인 쿼리: 트리거 3개 이름, 5개 정책에 `is_admin` 0건, 함수 권한.
3. U3 Advisor → U4 실제 관리자 로그아웃·로그인, `auth.login` 1건(`detail` 키 status·aal·via). **로그인 실패면 즉시 `m4_rollback_login_audit.sql`**.
4. (선택) pgTAP 2개를 `pgtap_sql_editor_report.sql` 방식으로 실행.
5. U6 fixture → **U7 `resume_test_admin.sql`은 U2 뒤 새 버전으로만**(1500 이전에 돌리면 가드가 막음). 마지막 select 와 함께 `profile.update` actor null·reason 1건.
6. T13: `check --llm-live` → 1분 뒤 `admin-users` (QA 화면 승인용이면 `--keep-pending`) → `ac14` → **`suspend_test_admin.sql`**.
7. 정리: `cleanup_test_data.sql` 23(미리보기) → 24(계정 삭제, 주석 해제) → 25 → 26(부서) → 27(작업) → 28(AC-14 설정 미리보기, 삭제는 관리자 화면).

## 8. frontend-dev 계약 확인 요청 답 (02_frontend-dev_changes.md "계약과의 차이·가정")

1. **`success_rate` 단위**: **0~1 비율**, 소수 4자리, 끝난 실행이 없으면 null. 백분율은 화면이 ×100 한다. (1보다 큰 값은 오지 않으므로 `percentText` 의 "1 초과면 백분율" 분기는 필요 없음.)
2. **CSV**: 한 번 호출로 받도록 RPC 를 바꿨다 — **`p_purpose:'csv'` 이면 `p_limit` 1~2000 허용**(list 는 그대로 1~200, list 로 201 이상 또는 csv 로 2001 이상은 22023 `invalid_filter` details `limit`). CSV 내보내기는 `{…필터, p_limit:2000, p_offset:0, p_purpose:'csv'}` **1회 호출 → 감사 1건**. `total > 2000` 이면 앞 2000행만 내보내고 안내. 화면의 "limit 1~200 밖은 호출하지 않음" 검사는 purpose 별 상한으로 맞춰 주세요. pgTAP 이 csv 2000 허용·2001 거부·list 2000 거부를 단정.
3. **부서 화면 전제** (0100 기준, 변경 없음):
   - 관리자 SELECT: `departments_select_authenticated` 가 `active or is_admin() or 본인 소속` → **active admin 은 비활성 부서 포함 전체가 보인다.** (일반 사용자는 활성 + 본인 소속, anon 은 활성만.) `admin-users` 의 ADM02-03 이 REST 로 확인.
   - 이름 중복: unique 제약 `departments_name_key` → **23505**(PostgREST 409). 정확히 같은 문자열만 중복(대소문자·공백 구분 — 화면이 trim 후 보내면 충분).
   - 이름 길이: check `departments_name_not_blank` = `char_length(btrim(name)) between 1 and 100` → **23514**(400). 공백만인 이름도 23514.
   - 일반 사용자·pending insert/update → 42501(RLS `is_admin()`).

## 9. 미실행 / 확인 필요

- 마이그레이션 1500·1600, pgTAP 2개, 운영 스크립트 전부, rls_check 의 M4 구간·`admin-users`·`ac14` — **모두 미실행**. 실행 조건: U1 결과(특히 `can_trigger_sessions`), SQL Editor 적용(U2), 테스트 관리자 resume, AC-14 설정(U5).
- 세션 트리거가 Supabase Auth 의 refresh 흐름에서 새 세션 행을 만들지 않는다는 가정(refresh 는 `refresh_tokens` 만 갱신) — U4·F06-01 에서 확인. 만약 refresh 마다 세션 insert 가 생기면 `auth.login` 이 늘어난다.
- `admin-users` 의 비활성 부서 가입 거부는 GoTrue 가 DB 트리거 오류를 500 으로 감싸는 동작을 전제(status 2xx 가 아니면 통과로 봄).

## T11 U1 사전 확인 결과 (오케스트레이터, 2026-12-15)
- 사용자 실행 `m4_precheck.sql` 1행: sessions_exists true, sessions_owner supabase_auth_admin, run_as postgres, can_trigger_sessions **true**, sessions_cols 3, sessions_triggers (없음), login_trigger_free true, users_triggers on_auth_user_created·on_auth_user_email_changed, can_set_config true, admin_select_policies 5, applied_1500 false, applied_1600 false, active_admins 1.
- U18(M3b-2 이월) 종결: service_role documents select/insert/update/delete 모두 false, agent_add_document authenticated false·service_role true, approve_assessment service_role false — 기대값과 일치.
- 판정: C2 트리거 방식 진행 가능 → U2(1500 → 1600).

## T11 U2~U4 (오케스트레이터, 2026-12-15)
- 사용자 보고: 1500 → 1600 적용, Advisor 확인, 실제 관리자 로그아웃·로그인 정상("적용·로그인 확인 완료").
- 오케스트레이터 스모크(REST): 계정 A·B·테스트 관리자(정지 상태) 로그인 모두 정상(트리거가 로그인을 막지 않음), A·B 자기 작업 조회 200, 정지된 테스트 관리자의 projects 직접 조회 200 [] (관리자 분기 제거 확인). 로그인 감사 행 자체는 U7 resume 뒤 check F06-01에서 확인.

## T13 REST (오케스트레이터, 2026-12-15)
- U6 fixture 재생성·U7 resume: 사용자 "완료, 문제 없음".
- `check --llm-live`: **171/171 pass, 0 fail, 0 skip** (M1~M3b-2 회귀 + M4 F13·AC09·ADM04·F06 항목 포함, AC08-09·21 새 기대값 통과). 결과 qa/m4_check.json.
- `admin-users --keep-pending`: **21/21 pass** (일회용 계정 승인·정지·승격·강등, pending 1개 유지). 결과 qa/m4_admin_users.json.
- 남음: U5(실제 관리자가 `M4 AC-14` 설정 생성) → `ac14`.

## T12·T13 AC-14 (오케스트레이터, 2026-12-15)
- U5: 사용자가 `M4 AC-14`(gemini-3.6-flash, 비활성) 생성. gemini-2.5-flash-lite는 사용 불가로 교체.
- 첫 실행 A·B 모두 429 user_daily_limit: 사용자별 한도가 활성 설정 기준이고 새 설정 한도 20 < 오늘 사용량(A 47·B 43). 사용자가 60으로 수정.
- 테스트 유틸 1줄 수정(오케스트레이터): ac14 계정을 `AC14_AS=B`로 고를 수 있게.
- `AC14_AS=B ac14`: **3/3 pass** — 활성 전환 200 → 시작 202 provider gemini·model gemini-3.6-flash → run awaiting_approval, runs.model gemini-3.6-flash, setting_id = AC-14 설정 → 원래 활성 복구(활성 1개 = 원래, AC-14 비활성). 결과 qa/m4_ac14_b.json.

## T16 정리 (오케스트레이터, 2026-12-15)
- 사용자 '정리 완료'(cleanup 23~28, suspend_test_admin). 확인: 테스트 관리자 RPC 거부. M4 AC-14 설정은 M5 비교용으로 유지.
