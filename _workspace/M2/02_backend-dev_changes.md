# M2 backend-dev 변경 기록 (T1~T3)

작성: backend-dev · 2026-12-14 · 입력: `_workspace/M2/01_planner_tasks.md`(계약 #14~#25, 오류 토큰 표, 상태·잠금 규칙), PRD v2.3 §9, M1 changes·보안 결과
범위: M2-T1, T2, T3. **T9(클라우드 적용·실행)는 하지 않음** — 오케스트레이터+사용자 몫.

> 실행 상태 요약: SQL(마이그레이션 2개·pgTAP 2개·fixture·cleanup)은 **전부 미실행**(Postgres·Docker·SQL 파서 없음). 눈으로 검토하고 `$$`·괄호 짝만 기계로 확인했다. `rls_check.mjs`는 `node --check` 통과, 스크래치 폴더의 임시 모의 서버(M2 RPC 규칙을 JS로 흉내 낸 로컬 HTTP)로 fixture 있음/없음 경로를 실행해 런타임 오류가 없고 결과 파일에 비밀값이 없는 것만 확인했다. 모의 서버 결과는 판정 근거가 아니다.

## 1. 변경 파일

| 파일 | 작업 | 내용 |
|-----|-----|-----|
| `supabase/migrations/20261214000400_artifacts.sql` (신규) | T1 | `private` 스키마, `artifacts` 테이블·제약·RLS·권한, `artifacts_before_update()` 트리거, `private.step_states()`(계산 본체, invoker), `project_step_states()`(RPC, invoker), `recompute_project_status()`(definer) + `artifacts_after_change()` 트리거 |
| `supabase/migrations/20261214000500_workspace_rpc.sql` (신규) | T2 | `projects_guard_update()` 트리거(소프트 삭제 가드 + `project.delete` 감사), `save_input()`, `approve_artifact()`, `duplicate_project()` |
| `supabase/tests/rls/artifacts.test.sql` (신규) | T1 | pgTAP 허용/거부 |
| `supabase/tests/rls/workspace_rpc.test.sql` (신규) | T2 | pgTAP 허용/거부 |
| `supabase/tests/rls/README.md` | T1·T2 | 표에 두 파일 행 추가, 상태 줄 (소유 파일 목록에는 없지만 테스트 파일 설명이라 함께 갱신 — §4 #D12) |
| `supabase/scripts/m2_fixture_artifacts.sql` (신규) | T3 | SQL Editor 전용 fixture(계약 #25) |
| `supabase/scripts/cleanup_test_data.sql` | T3 | 3) 테스트 계정 작업 요약(fixture/rls_check/기타, 소프트 삭제·artifacts·승인 수), 4) 테스트 계정이 아닌 fixture 이름 작업 점검, 5) 작업만 하드 삭제(주석) |
| `supabase/tests/rest/rls_check.mjs` | T3 | M2 항목 47건 추가(`phaseM2`), 요약에 `skipped` 추가, SKIP 안내 출력. M1 38건·비밀번호 검사·redact·결과 비밀값 검사·관리자 정지 시 종료 코드 2는 그대로 |
| `supabase/tests/rest/README.md` | T3 | M2 항목 표, "M2 fixture" 절, 준비 단계(마이그레이션 5개), 주의·상태 갱신 |

M1 마이그레이션 3개는 수정하지 않았다. 루트 `README.md`는 doc-writer 소유라 건드리지 않았다.

## 2. 작업별 요약

### T1 artifacts (`…0400_artifacts.sql`)
- **테이블**: `id, project_id(FK projects on delete cascade), stage(input/analysis/assessment/prd), version(>=1), payload(jsonb 객체), created_by(default auth.uid()), created_at, updated_at, approved_by, approved_at`, `unique(project_id, stage, version)`. input은 승인 컬럼을 가질 수 없음(check). `created_by`·`approved_by`는 FK 없음(사용자 삭제 시 set null UPDATE가 재계산 트리거를 건드리지 않게, 기록 보존 — audit_logs와 같은 이유).
- **시각 규칙**: `created_at`·`updated_at` 기본값은 `clock_timestamp()`(같은 트랜잭션 안에서도 문장 순서대로 증가 → fixture·pgTAP에서도 stale 판단이 맞음). `updated_at`은 **payload가 바뀔 때만** 갱신하고, 승인(approved_*)만 바뀌면 그대로 둔다(승인 때문에 뒤 단계가 ↻가 되지 않게). 식별 컬럼(id, project_id, stage, version, created_at, created_by) 변경은 서비스 역할도 `55000 artifact_immutable_column`.
- **권한**: anon 없음, authenticated는 select만(insert/update/delete grant 없음 → 관리자 포함 42501, 계약 #23), service_role 전체.
- **RLS select**: (active & 본인 작업 & 삭제되지 않음) 또는 admin.
- **`private.step_states(p_project_id)`**: 계약 #19 표 그대로(우선순위 locked > stale > done > current). PostgREST에 노출되지 않는 `private` 스키마에 두고 invoker라 호출한 역할의 RLS 범위만 읽는다. `project_step_states`(authenticated)와 `approve_artifact`·`recompute_project_status`(definer=소유자, 전체 읽음)가 같은 계산을 공유한다. STEP 3이 done이면 승인된 판정 payload.grade(허용 값만, 아니면 null)를 함께 돌려준다(내부 열 `o_grade`).
- **`project_step_states(p_project_id)`**: invoker, stable. 비로그인·비활성 → `42501 forbidden`, 안 보이는·삭제된·없는 작업 → `P0002 not_found`. 5행 반환.
- **`recompute_project_status(p_project_id)`**: definer, `search_path=''`, EXECUTE는 service_role만. 계약 재계산 표 그대로. 삭제된 작업은 건너뜀. 값이 같으면 update하지 않음.
- **`artifacts_after_change` 트리거**: insert/update/**delete** 후 재계산(M3 서비스 역할 쓰기도 자동 반영 — 호출 쪽 협조에 기대지 않음).

### T2 RPC·소프트 삭제 (`…0500_workspace_rpc.sql`)
- **`projects_guard_update`** (before update, definer): 이미 삭제된 행은 어떤 수정도 `55000 project_deleted`(되살리기 포함, 서비스 역할도). `deleted_at`을 값으로 바꾸면 보낸 값은 무시하고 `now()`. 삭제 시 `audit_logs(actor_id=auth.uid(), action='project.delete', target=id, detail={owner_id})`. 이름순으로 `projects_set_updated_at`보다 먼저 실행. 하드 삭제(cascade·cleanup)는 대상 아님.
- **`save_input`**: 검사 순서 forbidden → not_found(타인·없음) → project_deleted(본인 삭제 작업) → invalid_task_name → invalid_payload → payload_too_long → 쓰기. 저장 payload는 `{problem, goal(null 가능), doc_ids: []}`로 정규화. 버전 규칙: 없으면 v1 / **정규화 payload가 최신과 같으면 변경 없이 최신 반환** / 최신 input 이후(`created_at >=`) 만든 analysis가 있으면 v+1 / 아니면 최신 행을 그 자리에서 고침. 작업 행 `for update`로 동시 저장 순서 결정(나중 저장이 이김). 업무명은 앞뒤 공백 제거 후 저장.
- **`approve_artifact`**: forbidden → not_found(없음·타인, 관리자도 타인 작업은 not_found) → project_deleted → invalid_stage(input) → not_latest → stage_locked → stale → (이미 승인이면 그대로 반환) → `approved_by=auth.uid(), approved_at=now()`. 작업 행 잠금 후 artifact를 다시 읽어 두 탭 동시 승인은 두 번째가 멱등 반환.
- **`duplicate_project`**: 본인 & 삭제되지 않은 작업만(그 밖은 not_found). `left(원본, 194) || ' (복사본)'`(200자 이내, 접미사 유지), 최신 input payload만 v1로 복사, 결과 status `draft`.
- 모든 definer 함수 `search_path=''`, 객체 스키마 한정, `public/anon/authenticated`에서 EXECUTE 회수 후 RPC 3개만 authenticated에 다시 줌. 트리거 함수는 API 역할 EXECUTE 없음.

### T3 테스트 데이터·REST 검증
- **fixture** (`m2_fixture_artifacts.sql`): `v_email`(기본 `mq5test-a@example.test`), `v_count`(기본 3, 1~10). 가드: 정규식 `^mq5test-[a-z0-9._-]+@example\.test$`(와일드카드 불가), profiles·auth.users 이메일 일치, `active`, role `user` — 하나라도 아니면 아무것도 만들지 않고 예외. 다시 실행하면 번호를 이어서 N개를 더 만든다(승인한 fixture는 재사용 불가이므로 "새 fixture 생성" 방식). input(정규화 형태, created_by=A) + analysis(`{fixture:true, as_is, problems, goals, questions:[]}`, created_by=null, 미승인). 마지막 select가 fixture별 STEP 2·3 상태를 보여 준다.
- **rls_check.mjs**: `check`의 M1 항목 뒤에 `phaseM2` 실행. 총 85건(M1 38 + M2 47). 승인 전 fixture를 못 찾으면 `AC04-*` 12건을 SKIP(pass=null)으로 기록하고 안내, 요약에 `skipped=N`과 경고 출력(종료 코드는 실패 여부로만). A를 한 번 로그아웃·재로그인한다(AC-07, Auth 요청 +2).

| ID | 확인 |
|----|-----|
| AC07-00~05 | 작업 생성 → `save_input` v1 → 이름 변경 포함 두 번째 저장(같은 id·v1·행 1개·업무명 갱신) → `POST /auth/v1/logout` 204 → 재로그인 → 목록(#14)·최신 입력(#20)·단계 상태(#19) 스냅샷 동일 |
| WS02-01~08 | 허용 외 키·doc_ids 비어 있지 않음·problem 숫자 → `invalid_payload` / 20,001자·goal 5,001자 → `payload_too_long` / 201자·공백 업무명 → `invalid_task_name` / 거부 후 내용 불변 |
| AC08-16~25 | B: 단계 상태·save_input(+A 입력 불변)·복제 `not_found`, artifacts 0건 / anon RPC 401 42501 / 관리자 artifacts 읽기 허용·save_input `not_found` / pending RPC `forbidden` / 없는 작업 `not_found` |
| WS01-01 | A가 status 직접 PATCH → 403 42501 (회귀) |
| AC04-01~08 (+04a~d, 06b) | 작업표 QA 항목 그대로. AC04-04는 PATCH/insert/DELETE/관리자 insert 4건으로 나눔, 06b는 멱등 재승인 |
| WS01-02~11 | 복제(fixture가 있으면 fixture, 없으면 AC-07 작업) → draft·input v1만·payload 동일 / 과거 시각으로 소프트 삭제 → 1행·deleted_at≈현재(±10분) / 목록 제외 / 되살리기·업무명 수정·save_input → `55000 project_deleted` / 단계 상태·복제 → `not_found` / 관리자 토큰 `project.delete` 감사 정확히 1건(actor=A, detail 키는 `owner_id`만) / B 감사 0건 |

## 3. RLS·권한 요약 (M2 추가분)

| 객체 | anon | authenticated (일반) | authenticated (admin) | 직접 쓰기 |
|-----|------|------|------|------|
| artifacts | 권한 없음(42501) | select: active & 본인 & 삭제되지 않은 작업 | select 전체 | insert/update/delete grant 없음 → 모두 42501. 쓰기는 RPC(definer)·service_role |
| projects (변경) | - | M1과 같음 + 가드 트리거: 삭제된 행 수정 `55000`, deleted_at은 서버 `now()`, 삭제 감사 | - | status·grade는 재계산 트리거만 |

| 함수 | 종류 | EXECUTE | 비고 |
|-----|-----|--------|-----|
| `project_step_states(uuid)` | invoker, stable | authenticated, service_role | RLS로 범위 제한 |
| `save_input(uuid,text,jsonb)` | definer | authenticated | 내부에서 active·소유자 확인 |
| `approve_artifact(uuid)` | definer | authenticated | 〃 |
| `duplicate_project(uuid)` | definer | authenticated | 〃 |
| `recompute_project_status(uuid)` | definer | service_role | API 역할 실행 불가 |
| `private.step_states(uuid)` | invoker | authenticated, service_role | `private` 스키마는 PostgREST 미노출. invoker라 직접 실행해도 RLS 범위만 읽음 |
| `artifacts_before_update`, `artifacts_after_change`, `projects_guard_update` | 트리거 (뒤 둘은 definer) | API 역할 없음 | |

## 4. API 계약 대비 차이

요청·응답 형태와 오류 토큰은 계약 #14~#25·오류 토큰 표 그대로 구현했다. 아래는 계약에 없던 동작이나 해석이 필요한 점이다.

| # | 차이 | 이유 / 프런트·QA 영향 |
|---|-----|-----------|
| D1 (#21) | 정규화 payload가 최신 input과 **같으면** 새 버전·수정 없이 최신 행 반환 | blur·화면 이동 자동 저장이 같은 내용을 다시 보내도 승인된 분석이 ↻가 되지 않게. 프런트 영향 없음 |
| D2 (#21) | payload는 `{problem, goal, doc_ids:[]}`로 정규화해 저장(`goal` 생략 → null, `doc_ids` 생략 → []). `problem` 키는 필수(문자열, 빈 문자열 허용) | 반환 행의 payload는 항상 세 키 |
| D3 (#21) | `p_task_name`은 앞뒤 공백을 제거해 저장 | 화면이 저장 후 업무명을 다시 읽으면 공백이 빠져 있을 수 있음 |
| D4 (#21·#22) | 본인 작업이 삭제된 경우만 `55000 project_deleted`, 타인·없는 작업은 `not_found`. #18 `duplicate_project`와 #19는 삭제 작업도 `not_found` | 공통 규칙(존재 노출 금지)과 #21·#22 오류 목록을 함께 만족시키는 해석. 본인에게만 삭제 사실이 보임 |
| D5 (#22) | 검사 순서 `forbidden → not_found → project_deleted → invalid_stage → not_latest → stage_locked → stale → 멱등 반환`. stale 검사가 멱등 반환보다 먼저 | AC04-08(승인된 분석이 ↻가 된 뒤 재승인 → `stale`)을 만족시키기 위함 |
| D6 (#20) | 일반 사용자는 **삭제된 작업의 artifacts를 볼 수 없음**(RLS). 관리자는 볼 수 있음 | 삭제 작업은 `not_found` 규칙과 일관. 프런트는 삭제 작업을 열지 않음 |
| D7 (#19) | 관리자는 타인 작업(삭제 제외)의 단계 상태도 조회 가능 | RLS 기반 invoker라 projects 관리자 읽기 권한을 따름(M4 사용) |
| D8 | `artifacts.updated_at` = **payload 변경 시각**(승인만 바뀌면 그대로), 시각 기본값은 `clock_timestamp()` | stale 판단 기준. PRD §9 컬럼 의미 보충 |
| D9 | 반환 artifact 행에 `created_by` 열이 추가로 들어 있음(#21·#22 RPC 반환은 테이블 행 전체) | 프런트는 무시하면 됨 |
| D10 | 추가 오류 `55000 artifact_immutable_column` — 서비스 역할이 식별 컬럼을 바꿀 때만. 브라우저 경로로는 발생하지 않음 | M3 서비스 쓰기 보호 |
| D11 | 재계산 트리거가 artifacts **delete**에도 걸림. 판정 payload.grade가 허용 값이 아니면 grade null | M3 서비스 역할 삭제·잘못된 값 방어 |
| D12 | `supabase/tests/rls/README.md`(소유 목록 밖) 표에 두 줄 추가 | 테스트 파일 설명. 문제가 되면 되돌려도 동작 영향 없음 |
| D13 | rls_check ID: AC04-04를 a~d로 나누고 AC04-06b(멱등) 추가, WS01-01~11·WS02-01~08·AC07-00~05·AC08-16~25로 번호를 매김 | 작업표 "ID는 예시" |
| D14 | HTTP 상태(예상, PostgREST 매핑): `22023`·`P0002` → 400, **`55000` → 500**, `42501` → 401(anon)/403 | 계약대로 프런트는 HTTP 상태로 분기하지 않는다. `55000`이 500이라 브라우저 콘솔에 서버 오류처럼 보일 수 있음. T9에서 실제 값 기록 |

### 엔드포인트 요청·응답 예시 (REST, 기대값 — 미실행)

```
# 단계 상태 (#19)
POST /rest/v1/rpc/project_step_states {"p_project_id":"{fixture id}"}
  -> 200 [{"step":1,"stage":"input","state":"done","lock_reason":null,"artifact_id":"…","version":1,"approved_at":null},
          {"step":2,"stage":"analysis","state":"current","lock_reason":null,"artifact_id":"…","version":1,"approved_at":null},
          {"step":3,"stage":"assessment","state":"locked","lock_reason":"need_approval_1","artifact_id":null,"version":null,"approved_at":null},
          {"step":4,"stage":"prd","state":"locked","lock_reason":"need_approval_2",…},
          {"step":5,"stage":null,"state":"locked","lock_reason":"need_approval_3",…}]
  B 토큰 -> 400 {"code":"P0002","message":"not_found",…} / pending -> 403 {"code":"42501","message":"forbidden"} / anon -> 401 {"code":"42501","message":"permission denied for function project_step_states"}

# 입력 저장 (#21)
POST /rest/v1/rpc/save_input {"p_project_id":"…","p_task_name":null,"p_payload":{"problem":"…","goal":null,"doc_ids":[]}}
  -> 200 {"id":"…","project_id":"…","stage":"input","version":1,"payload":{"problem":"…","goal":null,"doc_ids":[]},"created_by":"…","created_at":"…","updated_at":"…","approved_by":null,"approved_at":null}
  허용 외 키 -> 400 {"code":"22023","message":"invalid_payload"} / 20,001자 -> 400 {"code":"22023","message":"payload_too_long"}
  삭제된 본인 작업 -> 500 {"code":"55000","message":"project_deleted"}

# 승인 (#22)
POST /rest/v1/rpc/approve_artifact {"p_artifact_id":"{analysis id}"}
  -> 200 {…,"stage":"analysis","approved_by":"{A}","approved_at":"…"}
  input -> 400 {"code":"22023","message":"invalid_stage"} / ↻ 상태 -> 500 {"code":"55000","message":"stale"}

# 복제 (#18)
POST /rest/v1/rpc/duplicate_project {"p_project_id":"…"} -> 200 {"id":"…","owner_id":"…","task_name":"원본 (복사본)","status":"draft","grade":null,…,"deleted_at":null}

# 소프트 삭제 (#17)
PATCH /rest/v1/projects?id=eq.{id}&deleted_at=is.null&select=id {"deleted_at":"2000-01-01T00:00:00Z"} (Prefer: return=representation)
  -> 200 [{"id":"…"}]   (저장값은 서버 now())
PATCH /rest/v1/projects?id=eq.{id} {"deleted_at":null} -> 500 {"code":"55000","message":"project_deleted"}

# artifacts 직접 쓰기 (#23)
POST /rest/v1/artifacts {…} -> 403 {"code":"42501","message":"permission denied for table artifacts"}
```

## 5. SQL Editor 적용 순서 (M2-T9, 오케스트레이터+사용자)

1. **마이그레이션** (SQL Editor, 파일 전체를 붙여넣어 각각 1회, 이 순서로)
   1. `supabase/migrations/20261214000400_artifacts.sql`
   2. `supabase/migrations/20261214000500_workspace_rpc.sql`
   - 두 파일 끝의 `notify pgrst, 'reload schema'`로 API 스키마 캐시를 갱신한다. RPC가 404(`PGRST202`)이면 1분 뒤 다시 시도하거나 Dashboard → Settings → API에서 스키마 다시 읽기.
   - CLI로 나중에 `db push`를 쓰려면 `npx supabase migration repair --status applied 20261214000400 20261214000500`.
2. **점검**: Dashboard → Database → Security Advisor. 예상: `artifacts` RLS 켜짐, search_path 경고 없음. "security definer 함수를 authenticated가 실행할 수 있음" 류 경고는 `save_input`·`approve_artifact`·`duplicate_project`에 대해 의도된 것(내부에서 active·소유자 확인). M1 U-04 항목도 함께 확인.
3. **테스트 관리자 재활성화**: 정지 상태면 `supabase/scripts/resume_test_admin.sql`.
4. **fixture**: `supabase/scripts/m2_fixture_artifacts.sql` (기본 A에 3개). 마지막 select에서 각 행 `step2=current`, `step3=locked`, `step3_reason=need_approval_1` 확인.
5. **REST 검증**: `node supabase/tests/rest/rls_check.mjs check --out _workspace/M2/qa/rls_check_result.json` → 종료 코드 0, 요약 `total=85 passed=85 failed=0 skipped=0`(M1 38건 회귀 포함). 이 실행이 fixture 1개를 쓰므로 UI QA(T11)용으로 2개가 남는다.
6. **곧바로** `supabase/scripts/suspend_test_admin.sql` (테스트 관리자 다시 정지).
7. (선택) pgTAP: `supabase/tests/rls/README.md` B 절차로 `artifacts.test.sql`, `workspace_rpc.test.sql` → `failed=0`.
8. 결과·실제 HTTP 상태(특히 55000·P0002)를 이 파일 "T9" 절에 기록하고 §4 D14와 대조.

## 6. 미실행 항목과 실행 조건

| 항목 | 상태 | 실행 조건 |
|-----|-----|---------|
| 마이그레이션 2개 적용 | 미실행 | SQL Editor(T9). 문법은 눈 검토 + `$$`·괄호 짝 검사만(SQL 파서 없음). 특히 확인할 곳: `project_step_states`의 `#variable_conflict use_column` 지시자, `private` 스키마 생성 권한 |
| pgTAP 2개 | 미실행 | SQL Editor 수동 또는 Docker 로컬. `workspace_rpc.test.sql`은 임시 테이블을 소유자로 만들고 authenticated에 select를 주는 방식이라 SQL Editor에서 `create temp table`이 허용되는지 확인 필요 |
| `m2_fixture_artifacts.sql`, `cleanup_test_data.sql` 추가분 | 미실행 | SQL Editor(T9) |
| `rls_check.mjs` 실제 대상 | 미실행 | T9. 모의 서버 결과(fixture 있음: M2 47건 통과·M1 AC08-15만 모의 서버 한계로 실패 / fixture 없음: AC04 12건 SKIP + 안내)는 코드 경로 확인용일 뿐 |
| `POST /auth/v1/logout`이 204를 주는지, 로그아웃 후 재로그인 rate limit | 미확인 | T9. 실패하면 AC07-03/04가 FAIL로 나옴 |
| PostgREST HTTP 상태 매핑(D14) | 미확인 | T9에서 기록 |

## 7. 다음 마일스톤 참고

- M3 에이전트는 service_role로 `artifacts`에 analysis/assessment/prd를 insert하면 상태가 자동 재계산된다. 재실행은 같은 stage에 `version = 최신+1`로 새 행을 넣는다(승인 정보 없이). 판정 payload에는 규칙 엔진의 `grade`(A/B/C/D/HOLD)를 넣는다.
- `save_input`의 `doc_ids`는 M2에서 빈 배열만 허용한다. M3b 업로드 때 새 마이그레이션으로 `create or replace`해 문서 id 검증을 추가한다.
- 승인 ②의 조정·사유는 `approve_artifact`의 인자 추가 대신 별도 RPC를 권장(감사 기록 포함).
- SEC-F-06 나머지(profiles 역할·상태 변경 트리거)는 M4.

## 프런트 요청 반영 (`_workspace/M2/02_frontend-dev_changes.md` §5)

| # | 요청 | 반영 | 근거 위치 |
|---|-----|-----|---------|
| 1 | #19 없는·타인·삭제 작업이면 `P0002 not_found` raise | **반영됨**(처음부터 이렇게 구현). 비활성·비로그인은 `42501 forbidden`이 먼저 | `…0400_artifacts.sql` `project_step_states`, pgTAP `artifacts.test.sql`, rls_check AC08-16·25, WS01-08 |
| 2 | #21 `goal: null` 허용, 응답에 `updated_at` | **반영됨**. `goal`은 문자열·JSON null·생략 모두 허용(생략은 null로 저장). 반환은 artifacts 행 전체라 `updated_at` 포함. 단, D1에 따라 **내용이 같은 저장은 아무것도 바꾸지 않으므로 `updated_at`이 이전 값 그대로**다 — "저장됨 HH:MM"을 응답 `updated_at`으로 표시하면 같은 내용 재저장 때 이전 시각이 보인다(데이터상 맞는 값). 현재 시각을 원하면 화면이 성공 시점의 시계를 쓰면 된다 | `…0500_workspace_rpc.sql` `save_input` |
| 3 | #22 이미 승인된 최신 행이면 그 행 반환(멱등) | **반영됨**. 단 stale·stage_locked 검사가 멱등 반환보다 먼저다(D5, AC04-08 요구). 두 탭 동시 승인은 작업 행 잠금 후 두 번째가 멱등 반환 | `approve_artifact`, rls_check AC04-06b |
| 4 | `message` = 토큰 그대로 | **반영됨**. 모든 RPC·트리거가 `raise exception '<토큰>' using errcode = …`로 접두·접미 없이 던진다(`not_found`, `forbidden`, `invalid_payload`, `payload_too_long`, `invalid_task_name`, `project_deleted`, `invalid_stage`, `not_latest`, `stale`, `stage_locked`). 예외: 권한 회수로 막히는 경로(anon RPC, artifacts 직접 쓰기, status 직접 PATCH)는 Postgres 기본 메시지 `permission denied for …`(code `42501`)라 토큰이 아니다 — 화면은 SQLSTATE `42501`로 "권한이 없습니다"를 고르면 된다 | 두 마이그레이션 |
| 5 | RPC 반환 형태 명시 | **반영**(아래 표). 실제 값은 T9에서 확인 |

### RPC 반환 형태 (PostgREST, supabase-js `rpc()`의 `data`)

| RPC | SQL 반환 타입 | `data` 형태 |
|-----|------------|-----------|
| `project_step_states` | `returns table(...)` (집합) | **배열** 5개 행 `[{step,stage,state,lock_reason,artifact_id,version,approved_at}, …]` (step 순) |
| `save_input` | `returns public.artifacts` (단일 복합값) | **객체** 1개 `{id,project_id,stage,version,payload,created_by,created_at,updated_at,approved_by,approved_at}` |
| `approve_artifact` | `returns public.artifacts` | **객체** 1개 (위와 같은 열) |
| `duplicate_project` | `returns public.projects` | **객체** 1개 `{id,owner_id,task_name,status,grade,created_at,updated_at,deleted_at}` |

(M1의 `admin_update_profile`도 같은 방식으로 객체를 반환했고 T5에서 확인됨.) `projects` 테이블 PATCH/POST는 `Prefer: return=representation`일 때 배열이다(#15는 `.single()`로 객체화).

## T9. 클라우드 적용·실행 결과 (2026-12-14, 오케스트레이터+사용자)

| 단계 | 결과 |
|-----|-----|
| 마이그레이션 0400·0500, resume_test_admin, m2_fixture_artifacts | 사용자가 SQL Editor로 적용 — 오류 없음 |
| `rls_check check` 1차 | 82/85 — AC07-01, WS02-08, AC08-18 실패. 공통 원인 `payload_same:false` |
| 원인 | **테스트 버그**: `jsonEq`가 `JSON.stringify` 비교라 키 순서에 민감. jsonb는 키를 자체 순서(`goal, doc_ids, problem`)로 저장. 저장 값 자체는 정상(실제 조회로 확인). 프런트는 같은 패턴 없음(stringify는 표시용 1곳) |
| 조치 | 오케스트레이터가 `rls_check.mjs`의 `jsonEq`를 키 정렬 비교(`canonJson`)로 수정 — 1줄급 테스트 유틸 수정이라 재작업 호출 대신 직접 처리 |
| `rls_check check` 2차 | **85/85 통과**, skipped 0 (AC-04 12, AC-07 5, AC-08 18, WS-01 11, WS-02 8 등). 결과 `_workspace/M2/qa/rls_check_result.json` |
| fixture 잔여 | 3개 중 2개를 rls_check가 사용 → **UI QA용 미승인 fixture 1개** 남음 |
| 확인된 HTTP 매핑 | P0002 → 500 (PostgREST 기본, 코드·메시지는 토큰 그대로) |
| 테스트 관리자 정지(U-05)·Security Advisor(U-04) | 2026-12-14 사용자가 SQL Editor·대시보드에서 완료 보고 (오케스트레이터는 직접 확인하지 않음) |
