# M2 보안 검토 (M2-T12, 변경분)

- 검토일: 2026-12-14 / 검토자: security-reviewer (단일 검토자. 항목마다 스스로 반박을 먼저 시도했고, 그 결과를 함께 적음)
- 범위: `supabase/migrations/20261214000400_artifacts.sql`, `20261214000500_workspace_rpc.sql`, `supabase/scripts/m2_fixture_artifacts.sql`, `cleanup_test_data.sql`, `supabase/tests/rest/rls_check.mjs`(비밀값 처리만), `web/**`(index.html, main.js, router.js, api.js, render.js, projects/, workspace/, steps/, components/), `_workspace/M2/**` 증적
- 기준: PRD §12 SEC-01·02·03·08, AUTH-04, 작업표 M2-T12 점검 초점, `mq5-security-audit` 관점 A(인증·권한)·B(비밀값)·C(입력·출력)·E(데이터)·F(배포)
- 방법: 정적 검토(파일·줄 번호), 저장소·증적 비밀값 스캔(.env 값과 대조, 값은 출력하지 않음), 클라우드 REST 요청(publishable 키 + 테스트 계정 A·B만. service_role 키·관리자 계정 사용 안 함). `rls_check.mjs`는 실행하지 않았다.
- 데이터 변경(본인이 만든 것만): 계정 A로 작업 1건 `28b55fc8-8063-457c-88c0-bd06ec145718`(업무명 `[sec-review M2] …`)을 만들어 save_input 12회(동시 10회 포함, 최대 길이 입력 1회) 후 소프트 삭제 → `audit_logs`에 `project.delete` 1건이 생김. `cleanup_test_data.sql` 정리 대상(테스트 계정 소유). 그 밖의 쓰기 시도는 모두 거부됐다(아래 근거).
- 증적의 비밀값: 요청 스크립트는 scratchpad에만 두었고, 출력에서 키·토큰·비밀번호를 가렸다. 이 문서에 프로젝트 URL·키·비밀번호·토큰은 없다.

## 요약: 높음 0 · 중간 0 · 낮음 3 · 정보 1 — 모두 신규(이번 마일스톤에서 막아야 할 항목 없음)

| ID | 심각도 | 제목 | 담당 | 조치 시점 |
|----|-------|-----|-----|---------|
| SEC-F-11 | 낮음 | 승인된 결과의 payload·승인 컬럼을 서비스 역할이 바꿔도 승인이 유지됨 (HITL 무결성이 호출 쪽 협조에 의존) | backend-dev | M3b(에이전트 쓰기 경로 만들 때) 전 |
| SEC-F-12 | 낮음 | 사용자별 작업 수·저장 용량 상한 없음 → 승인된 사용자가 무료 티어 DB를 채워 서비스 전체를 멈출 수 있음 | backend-dev | M3 전 권장, 늦어도 M6 |
| SEC-F-13 | 낮음 | 관리자가 모든 사용자의 단계 결과(업무 내용)를 REST로 바로 읽을 수 있고 열람 기록이 남지 않음 (SEC-08 "관리자 열람") | backend-dev (+ frontend-dev M4 화면) | M4 |
| SEC-F-14 | 정보 | GitHub Pages는 같은 계정의 모든 저장소 페이지가 같은 출처 → 같은 출처 프레임·세션 저장소는 프레임 가드로 막을 수 없음 | frontend-dev / backend-dev (M6 호스팅 결정) | M6 |

M1 이월 항목 상태는 아래 "M1 발견 항목 갱신" 절.

## T12 점검표

| 점검 항목 | 판정 | 근거 |
|---------|-----|-----|
| definer 함수 `search_path`·스키마 한정 | 통과 | `recompute_project_status`(artifacts.sql:275-316), `artifacts_after_change`(:322-336), `projects_guard_update`(workspace_rpc.sql:25-44), `save_input`(:66-176), `approve_artifact`(:189-262), `duplicate_project`(:272-316) 모두 `set search_path = ''`이고 객체를 `public.`/`private.`/`auth.`로 한정. invoker 함수(`artifacts_before_update`, `private.step_states`, `project_step_states`)도 `search_path=''` |
| definer EXECUTE 권한 | 통과 | 모두 `public, anon, authenticated`에서 회수 후 RPC 3개만 authenticated(workspace_rpc.sql:178-179, 264-265, 318-319). `recompute_project_status`는 service_role만(artifacts.sql:318-319). 실제 확인: P3 A가 `rpc/recompute_project_status` → 403 `42501 permission denied for function`. P4 `rpc/projects_guard_update`, P4b `rpc/artifacts_after_change` → 404 `PGRST202`(트리거 함수 미노출) |
| `private` 스키마 노출 | 통과 | P1 `Accept-Profile: private`로 조회 → 406 `PGRST106 Only the following schemas are exposed: public, graphql_public`. P2 `Content-Profile: private`로 `rpc/step_states` → 406. `private.step_states`는 invoker라 SQL로 직접 불러도 RLS 범위만 읽음(artifacts.sql:106-120, 219-221) |
| RPC 소유자 확인 | 통과 | `save_input`은 `owner_id = v_uid` 조건으로 행을 잠금(workspace_rpc.sql:91-98) → 타인 작업은 잠그지도 않고 not_found. `approve_artifact`는 artifact를 읽은 뒤 작업 소유자 비교(:208-219), 관리자도 타인 작업 not_found. `duplicate_project`는 `owner_id = v_uid and deleted_at is null`(:289-296). P9a B가 A의 분석 승인 → 500 `P0002 not_found`, P9b B가 없는 id 승인 → 500 `P0002 not_found`(코드·메시지·HTTP 상태 동일 → 존재 여부 구별 불가). rls_check AC04-03·AC08-16~25 통과 |
| artifacts 직접 쓰기 차단 | 통과 | `revoke all … grant select`(artifacts.sql:347-349), 쓰기 정책 없음. P12 A가 `PATCH artifacts {payload}` → 403 `42501`. rls_check AC04-04a~d(PATCH approved_at·insert analysis·DELETE·관리자 insert) 모두 403 |
| 사용자가 analysis/assessment/prd를 쓰거나 approved_at을 직접 바꿈 | 통과 | 위와 같음. `save_input`은 stage를 `'input'`으로 고정(workspace_rpc.sql:153-171), input은 승인 컬럼을 가질 수 없음(check, artifacts.sql:48). W6 A가 본인 input 승인 → 400 `22023 invalid_stage` |
| 잠금 우회(승인 순서) | 통과 | `approve_artifact`가 서버에서 `private.step_states`로 locked/stale를 다시 계산(workspace_rpc.sql:238-248), 최신 version만 허용(:231-236). 화면의 잠금 표시는 편의일 뿐 서버 판정에 영향 없음. P11 A가 ↻ 상태 fixture 분석 재승인 → 500 `55000 stale`. rls_check AC04-08 통과 |
| `project_step_states`(invoker)로 타인 작업 상태 알아내기 | 통과 | 존재 확인을 projects RLS 아래에서 함(artifacts.sql:248-253) → 타인·없음·삭제 모두 같은 `P0002 not_found`. 계산 본체도 invoker라 artifacts RLS 범위만 읽음. rls_check AC08-16, W11(본인 삭제 작업 → not_found) |
| save_input 입력 검증·저장 용량 | 통과(잔여 SEC-F-12) | 허용 키 3개·타입·`doc_ids` 빈 배열만·길이(problem 20,000자, goal 5,000자, 업무명 200자) 검사(workspace_rpc.sql:103-137). W5 20,001자 → 400 `payload_too_long`. W4 4바이트 문자로 최대 길이 저장 → 200, payload 약 100KB(문자 수 제한이라 바이트로는 4배). 작업 수 상한이 없는 점은 SEC-F-12 |
| 자동 저장 연타 → 버전 폭증 | 통과 | 하위 결과(분석)가 없으면 같은 행을 고치고(:167-171), 내용이 같으면 아무것도 바꾸지 않음(:156-157). 새 버전은 "최신 입력 이후 분석이 생긴 경우"만(:158-166) → 버전 수 ≤ 분석 실행 수. W2/W3: 같은 작업에 save_input 동시 10회 → 모두 200, 행 1개·version 1(작업 행 `for update`로 직렬화, 중복 키 오류 없음) |
| 승인 경합(두 탭 동시 승인·오래된 버전 승인) | 통과(정적 + REST 일부) | 작업 행 `for update` 후 artifact를 다시 읽고(workspace_rpc.sql:213-225), 이미 승인됐으면 그대로 반환(:250-252). 두 번째 탭은 첫 트랜잭션 커밋까지 기다린 뒤 멱등 반환. `save_input`도 같은 행을 잠그므로 "입력 수정 ↔ 승인"도 직렬화됨. 오래된 버전은 `not_latest`. rls_check AC04-06b(멱등) 통과. 미승인 fixture가 남아 있지 않아(QA 부가 관찰 1) 실제 동시 승인은 실행하지 않음. 서비스 역할 쓰기와의 경합은 아래 X-23(무해) |
| 소프트 삭제 우회(되살리기·과거/미래 시각·삭제 행 수정) | 통과 | `projects_guard_update`(workspace_rpc.sql:25-51): 삭제된 행은 모든 수정 거부, 시각은 `now()`로 강제. W7 `deleted_at: 2099-01-01` → 저장값 요청 시각(2026-12-14T07:45Z). W8 다시 날짜 지정 → 500 `55000 project_deleted`. W9 `deleted_at:null` → 500 `55000`. W12 삭제 작업 save_input → `55000`. P5 insert 때 deleted_at 지정 → 403 `42501`(insert 컬럼 권한 `owner_id, task_name`만, projects.sql:44). W10 하드 DELETE → 200 `[]`(삭제 정책 없음) |
| 서비스 역할의 소프트 삭제 트리거 우회 | 통과(잔여 위험 수용) | 트리거는 역할과 무관하게 적용(서비스 역할 PATCH도 같은 규칙). 우회는 SQL Editor(테이블 소유자)에서 트리거를 끄거나 `session_replication_role`을 바꾸는 경우와 하드 DELETE(cleanup, auth.users cascade)뿐 → 운영 권한자의 의도적 행위로 수용(아래 잔여 위험) |
| 삭제 감사 기록 무결성 | 통과 | 감사 insert가 트리거 안에 있어 호출 쪽 협조에 기대지 않음(SEC-F-06 교훈 반영). actor는 `auth.uid()`(위조 불가), detail은 `owner_id`만(업무명 등 내용 없음). audit_logs 변경 금지 트리거·권한(M1) 그대로. P13 A가 audit_logs 조회 → `[]`. rls_check WS01-10(관리자 토큰으로 정확히 1건, actor=A, detail 키 `owner_id`만)·WS01-11(B 0건) |
| 복제로 타인 작업 복사 | 통과 | `duplicate_project` 소유자·삭제 조건(:289-296). rls_check AC08 B 복제 → `not_found` |
| fixture 스크립트의 실제 계정 가드 | 통과 | 정규식 `^mq5test-[a-z0-9._-]+@example\.test$`(앞뒤 고정, `%`·`_` 와일드카드 아님, m2_fixture_artifacts.sql:31), profiles·auth.users 이메일 둘 다 일치(:39-47), `active`(:48), role `user`(:51) — 하나라도 아니면 아무것도 만들지 않음(`do` 블록 예외 → 전체 롤백). 운영 사용자 이메일은 패턴에서 걸러짐. cleanup 4)가 "테스트 계정이 아닌데 fixture 이름인 작업"을 점검함(cleanup_test_data.sql:157-162) |
| 클릭재킹 조치 효과 (SEC-F-03) | 통과(잔여 SEC-F-14) | 아래 "M1 발견 항목 갱신" SEC-F-03 |
| 프런트 XSS (payload 렌더링) | 통과 | payload 키·값을 모두 `h()` 텍스트 노드로 넣음(steps/common.js:36-75). 링크·HTML 해석 없음, 깊이 4 넘으면 `JSON.stringify` 텍스트. 업무명은 목록·aria-label에서 텍스트/속성값으로만 씀(projects/list.js:109-131, `href`는 서버 uuid로 만든 `#/p/{id}`). `innerHTML|outerHTML|insertAdjacentHTML|document.write|eval(|new Function|srcdoc` grep 0건(render.js의 차단 정규식 제외). `__proto__`·`constructor` 같은 키는 화면에 "[object Object]" 등 엉뚱한 글자가 보일 뿐 실행 경로 없음(X-25) |
| 라우터 입력 검증 | 통과 | `#/p/{id}`는 uuid 정규식 통과 시에만 작업 화면, 아니면 목록(router.js:63-86). step은 `^[1-5]$`만. 라우트 진입만으로 상태를 바꾸는 호출 없음(읽기만) |
| 비밀값 (저장소·번들·증적) | 통과 | 스캔: `_workspace/`, `supabase/`, `web/`, `docs/`, `README.md`, `CHANGELOG.md`, `.env.example` 103개 파일(png 포함)에서 `.env`의 TEST_PASSWORD·DB URL 값 0건, JWT·`sb_secret_`·refresh_token 패턴 0건. publishable 키는 `web/config.local.js`(.gitignore 대상)에만 있음 — 의도된 위치. `_workspace/M2/qa/rls_check_result.json`·`rls_check_stdout.txt`에 토큰·비밀번호 없음(테스트 이메일만) |
| user_metadata 권한 사용 (SEC-F-09) | 통과 | 새 마이그레이션·web에 `user_metadata`·`auth.jwt()` 사용 0건(QA 정적 검사와 같음) |

## 발견 항목

### SEC-F-11: 승인된 결과의 payload·승인 컬럼을 서비스 역할이 바꿔도 승인이 유지됨
- 관점: A, D / 관련 요구: AGT-03(HITL), SEC-07(도구 권한 최소화), SEC-08
- 심각도: 낮음 (지금은 쓰기 경로가 service_role·SQL Editor뿐. M3b 에이전트 쓰기 경로가 생기면 HITL 우회 가능성이 됨)
- 위치: `supabase/migrations/20261214000400_artifacts.sql:64-86`(`artifacts_before_update`: 식별 컬럼만 막고, payload 변경 시 `updated_at`만 갱신, `approved_*`는 손대지 않음), `:349`(service_role 전체 쓰기)
- 근거: 코드 검토. ① 승인된 analysis 행의 payload를 update하면 `approved_at`이 그대로라 `private.step_states`는 STEP 2를 계속 `done`으로 계산한다(:151-157 — STEP 2 stale 판정은 input 기준이라 analysis 자체 수정은 보지 않음). 사람이 승인한 내용과 실제 저장 내용이 달라진다. ② service_role은 `approved_by`·`approved_at`을 직접 넣을 수 있다(사람 승인 없이 STEP 3을 여는 것과 같음). 사용자 경로(REST·RPC)에서는 재현되지 않음(P12 403, 직접 쓰기 grant 없음).
- 공격 시나리오: M3b에서 에이전트 도구(`save_artifact` 등)가 service_role로 artifacts를 쓴다. 도구 코드의 실수나 프롬프트 인젝션으로 유도된 도구 호출이 "새 버전 insert" 대신 승인된 최신 행을 update하거나 승인 컬럼을 채우면, 사용자는 ✓ 상태 그대로 바뀐 분석·판정을 보고 다음 단계로 넘어간다. 판정 등급(`payload.grade`)이 승인 뒤에 바뀌면 `recompute_project_status`가 그 값을 그대로 projects.grade에 복사한다.
- 권장 조치: (backend-dev, M3b 에이전트 쓰기 전에 새 마이그레이션으로) `artifacts_before_update`에 ① `old.approved_at is not null and new.payload is distinct from old.payload` → 예외(승인 뒤 내용 수정 금지, 바꾸려면 새 version insert) ② `approved_by/approved_at` 변경은 `approve_artifact`가 트랜잭션 로컬 설정(`set_config('app.approving', 'on', true)`)을 켠 경우만 허용하고, 그 밖(서비스 역할 포함)은 예외. insert 때 승인 컬럼을 채우는 것도 같은 방식으로 막는다(before insert 트리거). pgTAP에 서비스 역할 거부 케이스 추가.
- 반박 시도: (a) "M3 에이전트는 새 version insert만 한다(changes §7)" → 문서상 약속일 뿐 DB가 강제하지 않는다. M1 SEC-F-06에서 "호출 쪽 협조에 기대지 않는다"를 원칙으로 정했고 M2도 상태 재계산·삭제 감사는 그 원칙대로 트리거로 만들었다. 승인만 예외일 이유가 없다. (b) "service_role은 이미 모든 권한이 있다" → 맞다. 그래서 '높음'이 아니라 '낮음'(방어 심층화)이다. 다만 service_role은 LLM 도구 실행 경로가 쓰게 되므로(SEC-07) 사람 키보다 신뢰 수준이 낮다. **반박 실패 → confirmed(낮음)**
- 담당: backend-dev
- 상태: 신규

### SEC-F-12: 사용자별 작업 수·저장 용량 상한 없음
- 관점: E, F / 관련 요구: WS-01, SEC-06(남용 방지 취지), §8 무료 티어
- 심각도: 낮음 (승인된 사용자만 가능, 가용성 문제. 데이터 노출 없음)
- 위치: `supabase/migrations/20261214000300_projects.sql:44, 60-66`(insert 정책에 개수 제한 없음), `20261214000500_workspace_rpc.sql:272-316`(`duplicate_project` 횟수 제한 없음), `:135`(`char_length` — 문자 수 제한이라 바이트로는 최대 4배)
- 근거: W4 — 4바이트 문자로 업무명 200자·problem 20,000자·goal 5,000자 저장 → 200, payload 약 100KB(행 1개). 작업 생성(POST projects)·복제·소프트 삭제에 사용자별 상한이나 속도 제한이 없다(PostgREST에는 기본 요청 제한이 없음). 소프트 삭제한 작업과 artifacts는 DB에 남고(C8, 영구 정리 정책 미정), 삭제할 때마다 audit_logs 1행이 쌓인다(변경 금지라 지울 수 없음).
- 공격 시나리오: 승인된 사용자(또는 그 계정을 탈취한 사람)가 스크립트로 "작업 생성 → 최대 길이 입력 저장 → 삭제"를 반복한다. 요청 1회당 약 100KB가 남으므로 약 5,000회(수 분)면 무료 티어 DB 500MB에 닿아 모든 사용자의 저장이 실패한다. 삭제 감사 로그도 같이 불어난다.
- 권장 조치: (backend-dev) ① projects before insert 트리거(definer, `search_path=''`)로 사용자별 삭제되지 않은 작업 수 상한(예: 200)과 짧은 시간 생성 횟수 상한(예: 1분 30건)을 둔다 — `duplicate_project`도 같은 트리거를 지나므로 함께 막힘. ② `save_input` 길이 검사에 `octet_length` 상한(예: problem 80KB)을 더하거나 문서화한다. ③ M6 보관 정책(C8·SEC-09)에서 소프트 삭제 작업의 영구 삭제 주기를 정한다. ④ 운영 점검용으로 `cleanup_test_data.sql` 옆에 "사용자별 작업 수·artifacts 크기 상위" 조회를 둔다.
- 반박 시도: (a) "자동 저장 연타로 버전이 쌓이지 않는다" → 맞다(W2/W3, 동시 10회에도 행 1개). 그래서 버전 폭증은 제외(X-22). 남는 경로는 작업 수다. (b) "승인된 사내 직원만 쓴다" → 그래서 '낮음'. 다만 승인은 가입자가 적은 이메일·이름만 보고 하므로(SEC-F-02) 승인 자체가 강한 경계가 아니다. **반박 일부 성공(심각도 낮음), confirmed**
- 담당: backend-dev
- 상태: 신규

### SEC-F-13: 관리자가 모든 사용자의 단계 결과를 REST로 바로 읽을 수 있고 열람 기록이 남지 않음
- 관점: A, E / 관련 요구: SEC-08("관리자 열람" 감사), ADM-03, ADM-05
- 심각도: 낮음 (관리자 열람 자체는 ADM-03로 허용된 기능. 빠진 것은 감사 기록. M4 설계에서 바로잡기 쉬운 지금 기록)
- 위치: `supabase/migrations/20261214000400_artifacts.sql:355-369`(`… or (select public.is_admin())`), backend changes D6·D7(관리자는 삭제된 작업의 artifacts·타인 작업 단계 상태도 조회 가능)
- 근거: 코드 검토 + rls_check AC08 "관리자 artifacts 읽기 허용" pass(결과 파일). SELECT에는 트리거를 걸 수 없으므로 RLS로 허용한 읽기는 서버에서 감사할 방법이 없다. 화면(M4)에서 `audit_logs`에 쓰게 해도 관리자가 REST로 직접 읽으면 기록이 빠진다(SEC-F-06과 같은 구조).
- 공격 시나리오: 관리자 계정(또는 탈취된 관리자 계정 — M1 SEC-F-01 경로)이 `GET /rest/v1/artifacts?select=*`로 모든 직원의 업무 문제점·분석·판정·PRD(M3b 이후에는 참고문서 추출 텍스트까지)를 한 번에 내려받는다. `audit_logs`에는 아무 기록이 없어 사후에 누가 무엇을 봤는지 알 수 없다.
- 권장 조치: (backend-dev, M4) artifacts RLS에서 관리자 분기를 빼고, 관리자 열람은 `admin_view_project(p_project_id)` 같은 definer RPC로만 하게 한다. 이 RPC는 `audit_logs(action='admin.view_project', target, actor)`를 남기고 결과를 돌려준다. projects 목록(ADM-03 필터·CSV)도 같은 방식 또는 "목록은 메타데이터만, 내용 열람은 RPC"로 나눈다. (frontend-dev, M4) 관리자 화면은 그 RPC만 쓴다. 테스트 관리자는 검증 시간 외에는 계속 정지 상태로 둔다(U-05).
- 반박 시도: (a) "ADM-05는 P1" → §12 SEC-08이 "관리자 열람"을 감사 대상으로 명시한다(PRD:394). (b) "M2에는 관리자 화면이 없다" → 맞다. 그래서 지금은 낮음이고, M4에서 RLS 관리자 분기를 그대로 두면 감사가 구조적으로 불가능해지므로 M4 설계 입력으로 기록한다. **confirmed(낮음)**
- 담당: backend-dev (+ frontend-dev M4 화면)
- 상태: 신규 (M4 조치 대상)

### SEC-F-14: GitHub Pages 같은 출처 문제 — 프레임 가드와 세션 저장소가 같은 계정의 다른 페이지를 막지 못함
- 관점: F / 관련 요구: SEC-03, §16 배포
- 심각도: 정보 (M6 호스팅 결정 입력)
- 위치: `web/js/main.js:457-492`(프레임 가드는 `window.top === window.self`만 확인), supabase-js 세션은 브라우저 localStorage(출처 단위). 배포 계획 `https://<user>.github.io/<repo>/`
- 근거: GitHub Pages의 프로젝트 사이트는 출처가 `https://<user>.github.io`로 같다(경로는 출처에 포함되지 않음). 같은 계정의 다른 저장소 페이지는 이 앱을 iframe으로 열면 프레임 가드에 막히지만, 같은 출처라 iframe DOM과 localStorage(세션 토큰)에 직접 접근할 수 있다. QA도 "같은 출처 프레임 방어는 대상 아님"으로 남겼다(03 보고서 미검증 표).
- 공격 시나리오: 배포 계정에 다른 GitHub Pages 저장소(개인 블로그, 실습 페이지 등)가 있고 그곳에 XSS나 신뢰할 수 없는 외부 스크립트가 있으면, 그 스크립트가 이 앱의 세션 토큰을 읽어 사용자 권한으로 작업·결과를 조회·승인할 수 있다.
- 권장 조치: (M6, 오케스트레이터·사용자 결정 / frontend-dev 배포 절차) ① 이 서비스 전용 GitHub 계정·조직(다른 Pages 저장소 없음)으로 배포하거나 사용자 지정 도메인을 쓴다. ② 또는 헤더를 설정할 수 있는 호스팅으로 옮겨 `frame-ancestors 'none'`·`X-Frame-Options: DENY`를 건다(M1 SEC-F-03 권장과 같음). 결정 내용을 SECURITY_REVIEW.md 잔여 위험에 적는다.
- 반박 시도: "프레임 가드가 iframe을 막는다" → 다른 출처는 막지만(QA `ac_clickjack_iframe.png`, 5174→5173), 같은 출처는 iframe 없이도 저장소를 읽을 수 있어 가드의 범위 밖이다. **confirmed(정보)**
- 담당: frontend-dev / backend-dev (M6)
- 상태: 신규

## M1 발견 항목 갱신

| ID | 이전 | 현재 상태 | 근거 |
|----|-----|---------|-----|
| SEC-F-01 (높음) | 조치 완료(M1, 비밀번호 교체) | **조치 완료 유지 — 단 U-05 확인 필요** | 스캔에서 `.env` TEST_PASSWORD 값이 저장소·증적 어디에도 없음(32자). M2-T9 결과표(backend changes "T9")에 `resume_test_admin.sql` 실행은 있으나 `suspend_test_admin.sql` 실행 기록이 없음. `rls_check_stdout.txt` 12행 실행 당시 관리자 `active` |
| SEC-F-02 (중간) | 이월 M6 | 이월 유지 | 변경 없음. SEC-F-12 판단에도 영향(승인 경계가 약함) |
| SEC-F-03 (낮음) | M2 조치 대상 | **조치 완료 (2026-12-14 확인)** | `#app`이 `hidden` 속성으로 시작(index.html:39) + CSS `html:not(.is-top) #app {display:none !important}`(app.css:411) → 스크립트가 안 돌거나(sandbox iframe) 실패해도 숨김 상태(fail-closed). `main.js:457-492`: 최상위 창일 때만 `is-top`·`hidden=false`·`boot()`, 비교 예외도 프레임으로 간주. supabase 클라이언트는 `boot()` 안에서만 생성(api.js:20-30, main.js:401) → 프레임 안에서는 세션 조회·PKCE 교환·API 호출 없음. `window.top`은 위조할 수 없는 속성이라 부모 페이지가 덮어쓸 수 없음. QA R1: 다른 출처 iframe에서 안내만 표시, `*.supabase.co` 요청 0건. 승인·삭제 확인 창의 기본 포커스가 "취소"(confirm-dialog.js:35)라 키 입력 유도형 공격도 줄어듦. 잔여: 같은 출처(SEC-F-14), 응답 헤더 방식은 M6 |
| SEC-F-04 (낮음) | 이월 M3 | 이월 유지 | index.html:14 CSP 변화 없음(jsdelivr 전체, `*.supabase.co`). M3 Markdown 렌더링 때 함께 |
| SEC-F-05 (낮음) | 이월 M6 | 이월 유지 | 서버 비밀번호 정책 변경 기록 없음 |
| SEC-F-06 (낮음) | 일부(삭제 감사) M2 조치 대상 | **삭제 감사 부분 조치 완료** / 나머지 이월 M4 | 삭제 감사가 트리거로 들어감(workspace_rpc.sql:25-51, 호출 쪽 협조 불필요). W7 소프트 삭제 1건 → 트리거 경로 실행, rls_check WS01-10 관리자 토큰으로 정확히 1건 확인. 남은 것: 로그인 감사(`record_login` 클라이언트 의존), profiles 역할·상태 변경 트리거 → M4 |
| SEC-F-07 (낮음) | 조치 완료(M1) | 조치 완료 유지 | cleanup 1)에 `local-%@example.test` 포함(cleanup_test_data.sql:118-125) |
| SEC-F-08 (정보) | 이월 M3 | 이월 유지 | render.js:18-32 변화 없음. M2 화면 링크는 모두 코드에서 만든 `#/…` |
| SEC-F-09 (정보) | 규칙 | 지킴 | 새 코드 `user_metadata`·`auth.jwt()` 0건 |
| SEC-F-10 (정보) | 이월 M4 | 이월 유지 | 변경 없음 |

## 잔여 위험과 수용 근거 (M2 추가분)

- 소프트 삭제 가드·삭제 감사는 테이블 소유자(SQL Editor)가 트리거를 끄거나 `session_replication_role = replica`로 우회할 수 있고, 하드 DELETE(cleanup 5), auth.users 삭제 cascade)에는 `project.delete` 감사가 남지 않는다 → 운영 권한자의 의도적 행위로 수용(workspace_rpc.sql:22-23 주석). M6 SECURITY_REVIEW에 "하드 삭제는 운영 절차로만, 실행 기록은 별도 보관"으로 적을 것.
- 작업 소유자는 본인 소프트 삭제 작업의 projects 행을 REST로 계속 볼 수 있다(P7: A 토큰 `deleted_at=not.is.null` → 5행, 그 artifacts는 0행 P7b). 본인 데이터라 노출 문제는 아니며, 탈퇴·보관 정책(SEC-09, C8)에서 영구 삭제 주기와 함께 정한다.
- 오류 응답의 PostgREST 기본 `hint`("Grant the required privileges … GRANT INSERT ON public.projects …")가 테이블 이름을 보여 준다. 테이블 구조는 공개 코드와 같아 추가 노출이 없다고 보고 수용.

## 검토 후 제외한 항목 (refuted — 다시 조사하지 않음)

| # | 가설 | 결과 | 근거 |
|---|-----|-----|-----|
| X-16 | 일반 사용자가 artifacts에 analysis 등을 쓰거나 approved_at을 직접 바꿔 승인 우회 | 막혀 있음 | P12 403, AC04-04a~d 403, 쓰기 grant·정책 없음 |
| X-17 | `private` 스키마의 계산 함수를 REST로 불러 RLS 밖 데이터를 읽음 | 막혀 있음 | P1·P2 406 `PGRST106`, 본체는 invoker |
| X-18 | `recompute_project_status`·트리거 함수를 RPC로 호출해 상태·등급 조작 | 막혀 있음 | P3 403, P4·P4b 404 |
| X-19 | `approve_artifact`·`project_step_states` 응답 차이로 타인 작업·artifact 존재 여부 확인 | 구별 불가 | P9a/P9b 같은 500 `P0002 not_found`, W11. (B가 A의 artifact id를 알면 승인 호출 동안 A 작업 행이 잠깐 잠기지만, uuid를 알아야 하고 즉시 롤백되어 영향 없음) |
| X-20 | insert 때 `deleted_at`·`status`·`grade`를 넣어 감사 없는 삭제·판정 위조 | 막혀 있음 | P5·P6 403 `42501`(insert 컬럼 권한) |
| X-21 | 소프트 삭제 시각 조작·되살리기·삭제 작업 수정 | 막혀 있음 | W7(미래 시각 → 서버 now()), W8·W9·W12 `55000`, W10 하드 DELETE 0행 |
| X-22 | 자동 저장 연타·동시 저장으로 버전 폭증 또는 중복 키 오류 | 없음 | W2/W3 동시 10회 → 모두 200, 행 1개·version 1 |
| X-23 | 승인 확인과 서비스 역할의 새 버전 insert 사이 경합으로 승인 우회 | 무해 | 경합 시 오래된 v1에 승인이 찍혀도 단계 상태는 최신 v2(미승인) 기준이라 `current` — 잠금이 풀리지 않음(artifacts.sql:132-157). 승인 뒤 같은 행 수정은 SEC-F-11 |
| X-24 | B가 A 작업을 복제·저장·상태 조회 | 막혀 있음 | rls_check AC08-16~25 |
| X-25 | payload 키 `__proto__`·`constructor`로 화면 XSS 또는 프로토타입 오염 | 없음 | `KEY_LABELS[key] ?? key` 결과가 객체·함수여도 `appendChildren`이 `String()` 텍스트로 넣음(render.js:34-45). JSON.parse는 `__proto__`를 자체 속성으로 만들어 오염 없음. 표시가 어색할 뿐 |
| X-26 | 라우트 해시에 스크립트·다른 id 형식을 넣어 주입 | 막혀 있음 | uuid·`[1-5]` 정규식(router.js:63-86), 값은 `#/p/{uuid}` 문자열로만 사용 |
| X-27 | 프레임 가드 우회(sandbox iframe, `window.top` 덮어쓰기, 스크립트 차단) | 막혀 있음 | 스크립트가 안 돌면 `hidden`·CSS로 숨김 상태, `window.top`은 위조 불가 속성, 클라이언트 생성은 최상위 창에서만 |
| X-28 | 프레임 안 "새 창에서 열기"(`href = location.href`)로 공격자 경로·파라미터 주입 | 영향 없음 | 같은 앱을 새 탭으로 열 뿐. 라우트 진입은 읽기만, `?code`는 verifier가 없어 교환 실패(M1 X-09), 오류 파라미터는 고정 문구(M1 X-10) |
| X-29 | fixture를 운영 사용자에게 실수로 적용 | 막혀 있음 | 이메일 정규식·두 테이블 일치·active·role user 가드(m2_fixture_artifacts.sql:31-53). 누군가 `mq5test-…@example.test`로 가입해도(SEC-F-02) pending이라 가드에 걸리고, 운영자가 그 이메일을 지정해야만 적용됨 |
| X-30 | 증적(png·json·stdout)에 토큰·비밀번호·DB URL | 없음 | 103개 파일 스캔 0건 |

## 미검증 — 확인 방법

| # | 항목 | 확인 방법 | 담당 |
|---|-----|---------|-----|
| U-05 | **테스트 관리자가 M2-T9 뒤 다시 정지됐는지** (SEC-F-01 잔여 조건) | SQL Editor `select email, role, status from public.profiles where role = 'admin';` → `mq5test-admin@example.test`가 `suspended`여야 함. 아니면 `supabase/scripts/suspend_test_admin.sql` 실행 후 backend changes T9 절에 기록. 이번 검토는 a/b 계정만 쓰기로 해 직접 확인하지 않음 | 오케스트레이터·사용자 |
| U-04 | Security Advisor 경고(M1 이월) | M2 T9 결과에 Advisor 확인 기록이 없음. Dashboard → Database → Advisors에서 RLS·search_path 경고 0건, "authenticated가 실행 가능한 definer 함수" 경고는 `save_input`·`approve_artifact`·`duplicate_project`(의도된 것)만인지 확인 | 사용자 / backend-dev |
| U-06 | 실제 두 탭 동시 승인 | 미승인 fixture가 없어 실행하지 않음(정적 근거와 AC04-06b로 판정). 확인하려면 fixture 1개를 새로 만든 뒤 같은 토큰으로 `rpc/approve_artifact`를 동시에 2회 → 둘 다 200, `approved_at` 같은 값 | qa-verifier (선택) |
| U-07 | pgTAP 2개(`artifacts.test.sql`, `workspace_rpc.test.sql`) | 실행 환경 없음. REST 85건으로 대체됨 | backend-dev |

## 재검토 계획

- SEC-F-11은 M3b 계획 단계에서 에이전트 쓰기 경로(서비스 역할)와 함께 다시 확인한다 — 승인 뒤 payload update와 승인 컬럼 직접 쓰기가 예외로 막히는지 REST(서비스 역할은 Edge Function 테스트)·pgTAP로 본다.
- SEC-F-12는 M3 보안 검토에서 LLM 호출 한도(SEC-06)와 함께 다시 본다.
- SEC-F-13·SEC-F-06 나머지·SEC-F-10은 M4(관리자 화면) 보안 검토에서, SEC-F-14·SEC-F-02·F-05는 M6 최종 감사에서 다시 확인한다.
- U-05는 M3 시작 전에 닫는다.
