# M3b backend-dev 변경 기록

## T3~T5 (M3b-1 차수 1-1, 마이그레이션 3개) — 2026-12-14

상태: **미실행.** Docker·Postgres·클라우드 접근이 없어 SQL·pgTAP 모두 실행하지 않았다. 첫 클라우드 적용(U2)이 곧 첫 실행이다.

### 변경 파일

| 파일 | 내용 |
|-----|-----|
| `supabase/migrations/20261214001000_artifact_guard.sql` | SEC-F-11 가드(`artifacts_before_update` 교체, `artifacts_before_insert` 신규), `approve_artifact` 재정의(`app.approving` on/off만 추가), `save_input` 재정의(answers) |
| `supabase/migrations/20261214001100_runs.sql` | `runs`·`run_logs` 테이블·트리거·권한·RLS, RPC #43 `cancel_run`, #44 `agent_start_run`, #45 `agent_save_artifact`, #46 `agent_finish_run`, #47 `llm_claim_for_run`, 한도 검사 자리 함수 `private.llm_check_start_quota`(검사 없음) |
| `supabase/migrations/20261214001200_llm_usage.sql` | `llm_usage`, #47 `llm_consume`, #50 `get_my_llm_usage`, `private.llm_check_start_quota` 실제 검사로 교체, F-17(`last_claim_at`, `llm_claim_test` 재정의), F-20(삭제 시 Vault 비밀 삭제 트리거) |
| `supabase/tests/rls/artifact_guard.test.sql` | F11-01~04, answers 허용·거부·생략 유지·`[]` 초기화, M2 회귀 |
| `supabase/tests/rls/runs.test.sql` | 권한 단정 24개, RPC 허용·거부, RLS(타인 0건·admin), 상태 전이, 로그 가드, abandoned 정리, stale_input, LLM-06 |
| `supabase/tests/rls/llm_usage.test.sql` | 권한 단정, 한도 직전 허용·초과 거부(사용자·분당·전체·관리자 시험), AC-15 시작 거부·DETAIL, F-17, F-20 |

적용 순서: `…001000` → `…001100` → `…001200`. 각 파일은 SQL Editor에서 혼자 실행할 수 있다. `…001100`만 적용된 상태에서는 시작 시 한도 검사가 꺼져 있다(`…001200`이 켬). `…001200`은 앞 파일과 PG15+가 없으면 첫 줄에서 분명한 메시지로 멈춘다.

### 사용자 결정 반영: save_input `answers` 생략 시 동작

| 요청 payload | 저장 결과 |
|-----|-----|
| `answers` 키 **생략** | 최신 input의 답변을 **유지**한다. STEP 1 재저장이 답변을 지우지 않는다 |
| `answers: []` (명시적 빈 배열) | 답변을 **지운다**. 저장 형태에 `answers` 키가 없다 |
| `answers: [ … ]` | 그 값으로 바꾼다(최대 10개) |

- 답변이 없으면 저장 형태는 M2와 같은 `{problem, goal, doc_ids:[]}`이다. 그래서 M2 때 저장한 입력을 자동 저장으로 다시 보내도 새 version이나 stale이 생기지 않는다.
- 답변이 바뀌면 입력이 바뀐 것이므로 분석이 "재실행 필요"(stale)가 된다(C20).
- 답변을 유지한 채 problem만 고쳐도 답변은 그대로 따라간다. 질문이 더 이상 맞지 않으면 화면에서 `[]`를 보내 지운다.

### 계약 대비 차이 (프런트·QA·다음 차수 확인 필요)

| # | 계약 | 구현 | 이유 |
|---|-----|-----|-----|
| D1 | 테이블 표: runs의 service_role에 `insert` | **insert 권한 없음.** 생성은 `agent_start_run`으로만 한다 | 최소 권한. 이렇게 하면 시작 검사(잠금·한도·중복)를 우회해 run을 만들 수 없다. T8은 이미 `agent_start_run`을 쓰는 설계다 |
| D2 | `llm_usage.subject uuid null` | 범위별 subject: `user`=사용자 id, `admin_test`=관리자 id, **`global`·`minute`=설정 id** | Provider 쿼터는 키 단위라서 그렇다. AC-15·limits 시험이 가짜 키 설정의 카운터를 채워도 실제 설정의 전체 카운터는 줄지 않는다. 사용자 일일 카운터는 설정과 무관하다(C8 그대로) |
| D3 | #21' 오류 `invalid_payload`(answers 형식·개수) | 형식·개수·중복 question_id·빈 question → `invalid_payload`. **question > 1,000자, answer > 2,000자 → `payload_too_long`** | M2 problem·goal 초과와 같은 토큰이다. question 상한 1,000자와 question_id 1~64자(문자열만)는 계약에 없던 값이다 |
| D4 | #22' 승인 시 `run_logs(approval)` | **이번 차수에서는 넣지 않았다**(작업표상 T21 범위) | T3는 "동작·오류 토큰 동일"이다. 대신 approval 로그 위조 방지 장치를 미리 넣었다(아래 run_logs 규칙) |
| D5 | #44 오류 목록 | 추가: `invalid_stage`(22023), `invalid_prompt_version`(22023), `project_deleted`(55000). `stage_locked`에 DETAIL `lock_reason=<사유>` | Edge 매핑: invalid_* → 400, project_deleted → 404 권장 |
| D6 | #44 `stale_input` 의미 | 앞 단계 step 상태가 `stale`이면 `stale_input`, 그 밖의 잠금은 `stage_locked` | step_states상 앞 단계가 stale이면 대상 단계는 항상 locked다. 그래서 더 구체적인 토큰을 먼저 낸다 |
| D7 | #45 오류 목록 | 추가: `not_found`, `invalid_payload`·`payload_too_long`(payload 객체 아님·256KB 초과), **`stale_input`**(실행 시작 뒤 앞 단계 결과가 바뀜), `stage_locked`(앞 단계 승인 풀림). 취소가 요청된 run에 저장하면 `run_not_running` | 옛 입력으로 만든 분석이 새 입력 뒤에 저장되면 "최신"으로 보이는 무결성 문제를 막는다 |
| D8 | #45 `p_stage` | run 단계 이름(`analyze`/`assess`/`prd`)과 결과 이름(`analysis`/`assessment`/`prd`) 둘 다 받는다 | T1·T8 표기가 아직 정해지지 않았다 |
| D9 | #46 | 종료 토큰은 `run_not_running`. `p_status` 허용 외 → `22023 invalid_status`. `p_error_code` 형식 밖 → `internal`로 저장. `p_error_message`는 제어문자를 제거하고 200자로 자른다. `p_audit_action`은 `^run\.[a-z_]+$`(≤60)만 허용(그 밖 `22023 invalid_value`) | 자유 문자열 저장 금지 |
| D10 | #47 `llm_claim_for_run` 오류 | `not_found`, `run_not_running`(종료된 run에는 키를 주지 않음), `setting_missing`, `no_key` | |
| D11 | #47 `llm_consume` 반환 | 성공 `{ok:true, used, limit, reset_at}` / 실패 `{ok:false, reason:'user_daily_limit'\|'test_daily_limit', reset_at, limit, used}`·`{ok:false, reason:'daily_limit', reset_at}`·`{ok:false, reason:'rate_limited', retry_after}`. 인자 오류는 예외(`invalid_kind`·`invalid_value` 22023, `setting_missing` 55000, `not_found`, `run_not_running`) | 한도 초과는 예외가 아니라 값이다. 증가하지 않는다 |
| D12 | `reset_at` 형식 | 문자열 `YYYY-MM-DDT00:00:00+09:00`(다음 서울 자정). #44 DETAIL: `reset_at=…;limit=N;used=N`(user_daily_limit), `reset_at=…`(daily_limit) | |
| D13 | `llm_claim_test` 시그니처 | `(p_setting_id uuid, p_admin_id uuid default null)`. 옛 `(uuid)`는 drop(오버로드 모호성 PGRST203 방지) | 관리자별 30회를 세려면 관리자 id가 필요하다. 배포된 M3a llm-proxy는 그대로 동작한다(아래 T8 참고) |
| D14 | `cancel_run` | heartbeat가 180초 지난 running은 바로 `cancelled`로 끝낸다. 삭제된 작업의 run은 `not_found` | 이미 죽은 함수가 취소 요청을 영영 읽지 못하는 경우 |

### 권한·RLS 요약 (U3 확인용)

| 대상 | anon | authenticated | service_role |
|-----|-----|-----|-----|
| `runs` | 없음 | select (RLS: active & 본인 & 작업 미삭제, 또는 admin) | select, update(status, state, iteration, tokens_in, tokens_out, error_code, error_message, heartbeat_at, ended_at). **insert·delete·cancel_requested 없음** |
| `run_logs` | 없음 | select (RLS: runs·projects 경유 본인, 또는 admin) | select, insert(run_id, seq, type, tool, summary, payload, latency_ms, tokens_in, tokens_out). update·delete 없음 |
| `llm_usage` | 없음 | 없음 | **없음**(definer 함수만, 주석 명시). RLS 켜짐, 정책 없음 |
| `artifacts`·`llm_settings` | 변경 없음 | 변경 없음 | 변경 없음 |
| 함수 | — | `cancel_run`, `get_my_llm_usage`, (기존) `approve_artifact`, `save_input` | `agent_start_run`, `agent_save_artifact`, `agent_finish_run`, `llm_claim_for_run`, `llm_consume`, `llm_claim_test(uuid,uuid)`, (기존) `llm_record_test` |

권한 확인 SQL은 `…001100`과 `…001200` 파일 끝 주석에 기대값과 함께 있다(U3에 그대로 쓴다).

### 동작 규칙 (T6~T8이 알아야 할 것)

- **runs 상태**: `running`에서만 바뀐다. 종료 상태(running이 아닌 모든 값)의 행에 update하면 `55000 run_not_running`이 난다. `ended_at`은 트리거가 정하므로 보내지 않아도 된다. 식별 컬럼(provider, model, setting_id 등)을 바꾸면 `run_immutable_column`이 난다. iteration·tokens가 줄면 `22023 invalid_run_update`가 난다.
- **run_logs**: run이 `running`일 때만 insert할 수 있다(종료 뒤 → `run_not_running`). 따라서 **error 로그는 `agent_finish_run` 전에 써야 한다.** `seq`를 생략하면 트리거가 그 run의 최대값+1을 넣는다(run 행 잠금으로 직렬화). 넣으면 그 값을 쓰며 중복은 23505다. `created_at`은 서버 시각이다. `type='approval'`은 `app.approving='on'`일 때만 허용되고, 그 밖은 `approval_locked`다(service_role 위조 방지. T21 승인 RPC가 승인 update와 같은 구간에서 기록하면 된다). 크기 제한: summary ≤300자, payload ≤16KB(object만), tool은 `^[a-z][a-z0-9_]*$`.
- **runs.state**: object, 512KB 이하.
- **agent_start_run 응답**: runs 행 전체. Edge 202 응답의 `run_id/provider/model`은 여기서 꺼낸다. state 초기값은 runtime-agent-loop §2 구조(`llm` 스냅샷 포함, `inputs`는 `{}` — Edge가 마스킹된 입력을 채운다).
- **abandoned 정리**: 같은 작업으로 다음 `agent_start_run`이 호출될 때, heartbeat가 180초 지난 running을 `failed`/`error_code='abandoned'`로 바꾸고 error 로그를 1건 남긴다. Edge는 반복마다 `heartbeat_at`을 갱신해야 한다.
- **승인 가드**: artifacts의 승인 컬럼 쓰기와 승인 행 payload 변경은 service_role을 포함해 모두 `55000 approval_locked`이다. 에이전트 쓰기는 `agent_save_artifact`(새 version insert, `created_by null`)만 쓴다.

### 요청·응답 예 (Edge 서비스 클라이언트 기준)

```
rpc('agent_start_run', {p_user_id, p_project_id, p_stage:'analyze', p_prompt_version:'plan.v1+analyze.v1'})
  -> 200 {id, project_id, owner_id, stage:'analyze', status:'running', setting_id, provider:'gemini', model:'gemini-2.5-flash-lite', state:{...}, ...}
  -> 400 {code:'54000', message:'user_daily_limit', details:'reset_at=2026-12-15T00:00:00+09:00;limit=20;used=20'}  (PostgREST 54000 HTTP 매핑은 실측 필요 — M3a 미확인 항목)
rpc('llm_consume', {p_user_id, p_run_id, p_setting_id, p_kind:'generate'})
  -> {ok:true, used:3, limit:20, reset_at:'2026-12-15T00:00:00+09:00'} | {ok:false, reason:'rate_limited', retry_after:17}
rpc('agent_save_artifact', {p_run_id, p_stage:'analysis', p_payload:{...}}) -> {artifact_id, version}
rpc('agent_finish_run', {p_run_id, p_status:'awaiting_approval', p_error_code:null, p_error_message:null, p_audit_action:null}) -> runs 행
rpc('llm_claim_for_run', {p_run_id}) -> {provider, model, api_key}   // api_key는 로그·응답 금지
rpc('cancel_run', {p_run_id})  (사용자 토큰) -> runs 행 (cancel_requested:true)
rpc('get_my_llm_usage')        (사용자 토큰) -> {used:3, limit:20, reset_at:'2026-12-15T00:00:00+09:00', active:true}
```

### 다음 차수(T6~T9)에 넘길 사항

1. **T8 llm-proxy**: `llm_claim_test` 호출에 `p_admin_id`(requireAdmin이 확인한 사용자 id)를 추가한다. 새 오류 매핑: `54000 test_daily_limit` → 429 `{error:'test_daily_limit', reset_at}`, `54000 daily_limit` → 429, `54000 rate_limited` → 429 `retry_after`(DETAIL `retry_after=N`), `42501 forbidden` → 403. 재배포 전까지는 옛 llm-proxy가 `p_admin_id` 없이 호출하므로, 모든 관리자의 시험이 "관리자 미상" 한 묶음으로 하루 30회를 함께 쓰고 초과 시 500 `internal`(claim_failed 로그)이 된다.
2. **T7 gateway**: Provider 요청 직전마다 `llm_consume`를 호출한다(재시도도 매번). `rate_limited`면 `retry_after`(≤20초로 자름)만큼 기다린 뒤 1회 재시도하고, 그래도 안 되면 `rate_limited`로 실패시킨다. 실행 도중 `user_daily_limit`·`daily_limit`이 오면 재시도 없이 그 코드로 종료한다.
3. **T8 agent-run**: PostgREST 오류의 `message`가 토큰이다. 409(`stage_locked`·`stale_input`·`run_in_progress`), 429(`user_daily_limit`·`daily_limit` — DETAIL 파싱), 503(`no_active_setting`), 404(`not_found`·`project_deleted`), 400(`invalid_stage`·`invalid_prompt_version`)으로 매핑한다. RLS·권한 오류로 끝낼 때는 `agent_finish_run(..., p_audit_action:'run.permission_denied')`.
4. **T9 rls_check**: RUN-03의 "authenticated runs update"는 42501(컬럼 권한 없음)이 기대값이다. F17-01은 `test_throttled`가 기대값이다(키 교체 뒤에도). AC15-01은 가짜 키 설정이 자기 `global` 카운터만 채운다(D2). 동시 시작(RUN-04)·동시 소비 경합은 REST 동시 요청으로만 확인할 수 있다(pgTAP 불가).
5. **기존 pgTAP 파일 회귀(소유 범위 밖이라 고치지 않음, 오케스트레이터 판단 요청)**:
   - `supabase/tests/rls/artifacts.test.sql` 178·196·201·230·233·242행은 postgres로 승인 컬럼을 직접 쓴다. `…001000` 적용 뒤에는 `approval_locked`로 실패한다. 파일 앞쪽에 `select set_config('app.approving', 'on', true);` 한 줄을 넣으면 원래 의도대로 동작한다(SQL Editor = 의도적 운영 행위).
   - `supabase/tests/rls/llm_settings.test.sql` 61~63·78행의 `llm_claim_test(uuid)` 시그니처는 `(uuid,uuid)`로 바꿔야 한다. 286행 "[교체] 교체 뒤 시험 가능"은 F-17로 의도가 뒤집혔다(교체 뒤에도 `test_throttled`).
   - REST `rls_check.mjs`의 M1~M3a 128건은 코드 대조상 영향이 없다. M3a AC12 흐름에는 교체 직후 재시험이 없고, save_input 거부 시험은 `extra` 키를 쓴다. 실측은 T15에서 한다.
6. **T21(M3b-2)**: 승인 RPC는 승인 update와 approval 로그 insert를 모두 `app.approving='on'` 구간 안에서 한다. awaiting_approval → completed 같은 승인 후 run 상태 전이가 필요하면 `runs_before_update`(종료 상태 update 전부 거부)를 새 마이그레이션에서 완화해야 한다.
7. **T20(M3b-2)**: `save_input`의 `doc_ids` 검사(빈 배열만)를 바꿀 때, 이 파일의 answers 규칙(생략=유지, `[]`=초기화)을 그대로 옮긴다.

### 미실행·확인 필요

| 항목 | 상태 | 확인 방법 |
|-----|-----|-----|
| 마이그레이션 3개 문법·실행 | 미실행 | U2 SQL Editor(각 파일 "Success") |
| pgTAP 3개 | 미실행 | README B 절차(선택). `llm_usage.test.sql`의 분당 단정은 분 경계를 넘으면 어긋날 수 있다 |
| `unique nulls not distinct` + `on conflict on constraint` | 미실행(PG15+ 가정) | `…001200` 0번 블록이 버전을 확인한다 |
| `select … into new.seq`(트리거 안 NEW 필드 대입) | 미실행 | runs.test.sql "seq 자동 1, 2" |
| PostgREST의 54000 HTTP 상태 | 미확인(M3a부터 이월) | T15 실측 후 Edge 매핑 확정 |
| 키 복호화 경로 2곳(`llm_claim_test`, `llm_claim_for_run`) | 설계 | 보안 T17에서 SEC-F-15 재점검(키가 응답 JSON으로 Edge까지 지남, 둘 다 service_role 전용) |

---

## T6~T9 (M3b-1 2차, 2026-12-14)

### 바꾼 파일

| 작업 | 파일 | 내용 |
|-----|-----|-----|
| T6 | `supabase/functions/_shared/pii/mask.ts` (새) | `maskPii`·`detectPii`·`maskDeep`·`luhnValid`·`toMaskedText`/`isMaskedText`(WeakSet 표식). 정규화(전각→ASCII, 대시류→`-`, 폭 없는 문자 제거, `＜＞`는 유지) 뒤 규칙 적용. UUID 를 사용 영역 문자로 감싸 계좌 규칙 오탐 방지. **날짜 유효성·주민번호 체크섬 검사 없음**, 카드는 Luhn 통과 + 13~19자리 |
| T6 | `supabase/functions/_shared/schema/validate.ts` (새) | PE §4 부분집합 검증기(지원 외 키워드 fail closed, 주석 키·`x-*` 무시, type 배열·const·pattern·코드 포인트 길이), `toGeminiSchema` |
| T6 | `supabase/scripts/build_prompts.mjs` (새) → `_shared/prompts/index.gen.ts` (생성) | prompts/*.md·active.json·schemas/** 를 한 모듈로 묶음(`--check` 로 최신 여부). PE 원본은 수정하지 않음 |
| T7 | `_shared/agent/state.ts`·`prompt.ts`·`loop.ts`·`logger.ts` (새) | 순수 루프(DI). 종료 6종 + invalid_tool/args/output, 최종 error 로그(`payload.final:true`)를 `agent_finish_run` 전에 남김 |
| T7 | `_shared/llm/gateway.ts` (새), `_shared/llm/types.ts`·`gemini.ts`·`claude.ts`·`openai.ts`·`index.ts` (수정) | 게이트웨이 + 어댑터 `generate()`(Gemini 구현, claude/openai 는 `provider_not_implemented`). `testConnection` 은 그대로 |
| T7 | `_shared/tools/mask_pii.ts`·`analyze_task.ts`·`validate_schema.ts`·`save_artifact.ts`·`index.ts` (새) | 도구 4종 |
| T8 | `supabase/functions/agent-run/index.ts` (새), `_shared/auth.ts` (추가: `requireActiveUser`·`userClient`·`pickPublishableKey`), `supabase/config.toml` (`[functions.agent-run] verify_jwt = true`) | 계약 #48 |
| T8 | `supabase/functions/llm-proxy/index.ts` (수정) | `llm_claim_test(p_setting_id, p_admin_id)`, 54000 `test_daily_limit`/`daily_limit` → 429 `{error, reset_at}`, 54000 `rate_limited` → 429 `{error, retry_after}`+`Retry-After`, 42501 → 403 `forbidden`, `claim_failed` 로그에 `error_code`(토큰 형식일 때만) |
| T8 | `supabase/functions/README.md` | agent-run 구조·배포 순서·로그 필드 |
| 회귀 | `supabase/tests/rls/artifacts.test.sql` | `no_plan()` 다음에 `set_config('app.approving','on',true)` (postgres 가 승인 컬럼을 직접 쓰는 기존 단정 유지) |
| 회귀 | `supabase/tests/rls/llm_settings.test.sql` | 시그니처 `(uuid,uuid)` 4곳, 호출에 관리자 id, 286행 → `throws_ok '55000','test_throttled'`(F-17: 교체 직후에도 10초 간격) |
| T9 | `supabase/tests/rest/rls_check.mjs` | check 에 `phaseM3b`(RUN-00·02a·02b·02c·03·04·05·06·07·08, AC15-02, F17-01, `--llm-live` RUN-01·PII-01), limits 앞에 AC15-01, 새 하위 명령 `agent`(AC10-01) |
| T9 | `supabase/scripts/m3b_pii_leak_check.sql` (새, 읽기 전용) / `cleanup_test_data.sql` 11)~16) 추가 / `supabase/tests/rest/README.md` / `supabase/tests/unit/README.md` (새) | |
| 테스트 | `supabase/tests/unit/mask.test.mjs`·`validate.test.mjs`·`loop.test.mjs`·`gateway.test.mjs` (새) | Node 24 `node --test`, 외부 패키지 없음 |

### 실행 결과 (실제 실행)

- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → **48/48 통과**(mask 10, validate 10, loop 17, gateway 11), 0.44초. 실제 Gemini 호출 0회(모의 LLM·모의 fetch).
  - mask: case-04 findings = `expected_findings`(rrn 2·phone 2·email 1·account 1·card 1·passport 1), leak_probes 19개 모두 사라짐(가짜 주민번호 2월 30·31일 포함), case-01·02·03·05 오탐 0, 멱등, 우회 입력, Luhn 경계.
  - loop: 모의 LLM 으로 정상(awaiting_approval)·max_iterations·loop_stall·timeout·token_budget·cancel + invalid_tool·invalid_args·JSON 2회 실패(invalid_output)·재요청 성공·model_not_found·stale_input·42501(forbidden+`run.permission_denied`)·not_validated·외부 종료. LLM 에 보낸 텍스트·로그·state 어디에도 case-04 원문 PII 없음.
  - gateway: 404 → 1s·2s·4s 재시도(요청 4·소비 4·재시도 로그 3행 attempt 1~3), invalid_key(400/401/403)·일일 쿼터·4xx 즉시 실패, pii_unmasked 는 소비·요청 0, 키는 `x-goog-api-key` 헤더에만.
  - 중간에 gateway 테스트가 멈춘 원인은 테스트 쪽(`Response.clone()` 재사용으로 본문 tee 가 끝나지 않음, 대기 2초 분할을 모른 기대값)이었고 테스트만 고쳤다. 코드 변경 없음.
- `node supabase/scripts/build_prompts.mjs --check` → 최신.
- Edge `.ts` 22개: `stripTypeScriptTypes` 후 `node --check` 구문 통과. **Deno·supabase-js·EdgeRuntime 경로는 미실행.**
- `rls_check.mjs`: `node --check` 통과, `--help`, 도달 불가 URL(127.0.0.1:9)로 check·limits·agent 배선만 확인(결과 파일 생성, 네트워크 판정 없음). **클라우드 실행 안 함.**
- SQL(마이그레이션·pgTAP·`m3b_pii_leak_check.sql`·cleanup 추가분): **미실행.**

### 계약과 다른 점·추가 결정

| # | 내용 |
|---|-----|
| D15 | agent-run 단계: `analyze` 만 구현. `assess`·`prd` 는 사용자 토큰으로 `project_step_states` 를 읽어 이전 단계 stale → 409 `stale_input`, 현재 locked → 409 `stage_locked`, 그 밖 400 **`stage_not_supported`**(새 토큰, M3b-2 에서 사라짐). 목록 밖 단계 400 `invalid_stage`, 형식 오류 400 `bad_request` |
| D16 | `prompt_version` = active.json 의 `plan+worker`(예 `plan.v1+analyze.v1`) |
| D17 | 어댑터 `generate` 입력 messages = `{role:'user'|'model', content: MaskedText}`. MaskedText 가 아니면 게이트웨이가 `pii_unmasked`(강제 지점 ①), 어댑터도 다시 확인 |
| D18 | 오류 코드 추가: `quota_exhausted`(일일 쿼터 429, 즉시 실패), `cancelled`, `pii_unmasked`(치명), 도구 비치명 `not_masked`·`schema_invalid`, 저장 전 미검증 `not_validated`(치명) |
| D19 | **FE 요청 1 반영함**: 재시도 error 로그 payload `{error_code, http_status, attempt(1부터), max_attempts:3, call_no, retry_in_ms}`, summary `LLM 호출 실패(<code>) — <d>초 뒤 재시도 n/3`. 분당 한도 대기 로그는 `{error_code:'rate_limited', wait_s, source:'llm_usage'}` |
| D20 | **FE 요청 2 충족**: 202 `{run_id, status:'running', provider, model}` 의 provider·model 은 `agent_start_run` 이 돌려준 runs 행 스냅샷(설정의 provider 이름·모델 식별자)만 쓴다. 키·URL·엔드포인트는 runs 컬럼에도 응답에도 없다(모델은 DB 제약 `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`) |
| D21 | 재시도·한도 대기는 취소 확인을 위해 2초 단위로 나눠 잔다(4초 대기 = 2+2). 마감(120초)이 대기보다 가까우면 재시도하지 않고 `timeout` |
| D22 | 마스킹은 정규화 뒤 텍스트를 돌려준다(전각 숫자·대시류가 ASCII 로 바뀜). 알려진 한계: 공백이 끼어든 이메일·여권번호, 구분자 없는 9~10자리 계좌는 잡지 않음(오탐 방지 우선). 이 범위는 SEC 재점검 대상 |
| D23 | llm-proxy 새 429/403 은 `…001200` 적용 + 재배포 뒤에만 나온다. 적용~재배포 사이 옛 함수는 `p_admin_id` 없이 호출(D 절 "넘길 사항" 1) |
| D24 | rls_check 의 활성 전환 항목은 원래 활성이 없으면 SKIP(테스트 설정을 활성으로 남기지 않음), finally 에서 원래 활성 복구 + 가짜 설정 삭제 + `M3B-CLEANUP-*` 기록. AC10-01 은 시작 직후 곧바로 원래 활성을 복구(LLM-06 스냅샷 확인 겸) |
| D25 | F11-01~03 은 service_role 키가 없는 REST 로 확인 불가 → pgTAP 몫. RUN-06 은 rpm=1 가짜 설정으로 B 실행을 분당 한도 대기에 넣고 취소(분 경계면 SKIP) |

### 서비스 역할이 쓰는 권한 (Edge → DB)

| 대상 | 방식 | 근거 |
|-----|-----|-----|
| `agent_start_run`·`agent_save_artifact`·`agent_finish_run`·`llm_claim_for_run`·`llm_consume`·`llm_claim_test` | RPC (service_role 전용 execute) | 001100·001200 |
| `runs` update(state·iteration·tokens_in/out·heartbeat_at, `status='running'` 조건) | service client | D1(insert 없음) |
| `run_logs` insert(seq 는 트리거) / `runs.cancel_requested` select | service client | |
| `artifacts`(input)·`project_step_states` | **사용자 토큰** client(RLS) | |

### T14 사용자 단계 (순서)

1. SQL Editor 에 `…001000_artifact_guard.sql` → `…001100_runs.sql` → `…001200_llm_usage.sql` 순서로 각각 실행("Success"). 이어서 작업표 U3 권한 확인 SQL.
2. (선택) pgTAP `artifact_guard`·`runs`·`llm_usage` + 고친 `artifacts`·`llm_settings`.
3. 로컬: `node supabase/scripts/build_prompts.mjs --check` 와 `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs`.
4. 배포(승인된 단계에서만 `--yes`):
   ```
   npx --yes supabase@3.6.0 functions deploy llm-proxy --remote=<project-ref> --use-api
   npx --yes supabase@3.6.0 functions deploy agent-run --remote=<project-ref> --use-api
   ```
5. 스모크: `agent-run` 토큰 없이 POST → 401, OPTIONS(허용 출처) → 204.
6. T15: `tests/rest/README.md` "M3b-1 실행" 1~5, 그 뒤 로그 CLI 검사 → `m3b_pii_leak_check.sql`.

### 미실행·확인 필요 (이번 차수)

| 항목 | 확인 방법 |
|-----|-----|
| agent-run·llm-proxy·auth.ts 의 Deno 실행, `EdgeRuntime.waitUntil` 이 202 뒤 루프를 끝까지 돌리는지(무료 벽시계 150초) | T15 RUN-08·RUN-01 |
| `SUPABASE_PUBLISHABLE_KEYS`(default) / `SUPABASE_ANON_KEY` 환경 변수 존재 | RUN-08(입력 읽기 실패 시 `input_read_failed` 로그) |
| PostgREST 가 54000·55000 을 어떤 HTTP 상태로 주는지(Edge 는 `code`·`message` 로만 판정해 상태와 무관) | T15 |
| Gemini 가 `thinkingConfig`(2.5: thinkingBudget, 3: thinkingLevel)·변환한 `responseSchema` 를 받아들이는지 | `--llm-live` RUN-01(거부되면 provider_error 400) |
| 404 model_not_found 가 쿼터를 쓰지 않는지(C7) | `agent` AC10-01 후 AI Studio 사용량 |
| 마이그레이션·pgTAP·새 SQL 스크립트 | U2·T15 |

## T14 클라우드 적용·배포 기록 (오케스트레이터, 2026-12-14)

- U2: 사용자 "적용 완료" 보고(001000→001100→001200). U1·U3·U4·U7·U8 완료 근거는 T15 전 사용자에게 요청.
- U5: `npx --yes supabase@3.6.0 functions deploy llm-proxy|agent-run --remote=<ref> --use-api --yes` (사용자 승인 "배포 진행") → 둘 다 "Deployed Functions."
- 사전: `build_prompts.mjs --check` 최신, `node --test` 48/48 (오케스트레이터 재실행).
- 스모크(Gemini 0회): agent-run 무인증 POST 401, OPTIONS 204 + ACAO localhost:5173, llm-proxy 무인증 401. 계정 A: agent-run `{}` 400 bad_request, 없는 project 404 not_found, stage 'zzz' 400 invalid_stage, `get_my_llm_usage` 200 `{used:0, limit:20, active:true, reset_at:…+09:00}`.
- U6 실제 분석 실행은 T15 `check --llm-live`의 RUN-01과 합쳐 Gemini 호출을 아낀다.
- 사용자 근거(2026-12-14): U1 Gemini 3.5 Flash Lite, RPM 15, RPD 500 / U3 기대값 일치 / U4 새 경고 없음 / U7 `[M3b AC-10] 잘못된 모델` 생성·비활성 / U8 fixture 실행.

## 재작업 1 (M3b-1, RUN-01 실패 · AC-03) — 2026-12-14

### 입력 진단(오케스트레이터 확보, 사실)
run 8f882f31: seq3 plan 200(1551ms, in 1321/out 63) → seq5 analyze_task observe `provider_error` http 400(5940ms, 4xx 즉시 실패). 같은 모델(`gemini-3.5-flash-lite`)·키·thinkingConfig. Gemini 400 본문(error.status/message)은 기록되지 않아 **정확한 원인은 미확정**.

### plan 요청 vs analyze 요청 (재작업 전, 코드에서 계산)

| 항목 | plan (200) | analyze_task (400) |
|-----|-----|-----|
| systemInstruction·contents | 짧음(in 1321) | 프롬프트 6KB + 입력·문서(더 김) |
| maxOutputTokens / temperature | 1024 / 0 | 8192 / 0.2 |
| thinkingConfig | `{thinkingLevel:'low'}` | 같음 |
| responseMimeType | application/json | 같음 |
| responseSchema 크기(JSON) | 852B | 3,217B |
| 속성 수 / 최대 깊이 | 9 / 5 | 40 / 4 |
| 배열(maxItems 합) / 객체 배열 수 | 1개(3) / 1 | 8개(75) / 6 |
| 정수 범위(minimum/maximum) | 없음 | 1곳(`as_is[].order` 1~30) |
| INTEGER 형 | 없음 | 있음 |
| enum 값 수 | 20(영문) | 37(한국어, 카테고리 9개 목록 2곳) |
| 금지 키(pattern·const·type 배열·additionalProperties·$schema/$id/title/x-*·minLength/maxLength·description) | 0 | **0** (기존 `toGeminiSchema` 가 이미 제거) |

판단 근거: 금지 키는 재작업 전에도 0개라 "지원하지 않는 키워드" 가설은 코드상 배제된다. thinkingConfig·mimeType·모델·키는 plan 과 같아 배제. 남는 차이는 (a) 스키마 복잡도 — Gemini 문서가 "too many states" 400 의 전형 원인으로 드는 중첩 배열 길이 제한·정수 범위가 analyze 에만 있음, (b) maxOutputTokens 8192·temperature 0.2(모델 한도 안이라 가능성 낮음), (c) 입력 길이. **(a)가 가장 유력한 후보이나 본문 미기록이라 단정하지 않는다** — 다음 실행의 `provider_detail` 로 확정한다.

### 바꾼 것

| 파일 | 내용 |
|-----|-----|
| `_shared/llm/gemini.ts` | generate 4xx 에서 본문 1회 읽어 코드 분류 + `providerDetail{status, message, schema_suspect}`. `sanitizeProviderMessage`: 앞 1,000자 → URL `[url]` → 따옴표 안 값은 식별자·필드 경로 모양(영문·숫자·`_.[],` 80자 이하)만 유지, 나머지 `"…"` → `AIza…`·32자 이상 토큰 `[redacted]` → 공백 정리 → 비ASCII `?`(한국어 입력 조각 차단) → `maskPii` → 200자. status 는 `^[A-Z][A-Z_]{0,39}$` 아니면 `UNKNOWN`. `schema_suspect` = INVALID_ARGUMENT 이고 (메시지에 schema/too many states/property_ordering/response_mime) 또는 (thinking·temperature·max_output·contents·system_instruction·api key·model 등 다른 필드를 지목하지 않음 — 일반 문구 "Request contains an invalid argument." 포함). `jsonMode` 이면 `responseMimeType` 만 보냄. testConnection 동작은 그대로(헬퍼만 분리) |
| `_shared/llm/types.ts` | `ProviderDetail`, `GenerateInput.jsonMode`, 실패 결과 `providerDetail?` |
| `_shared/llm/gateway.ts` | `LlmRequest.jsonMode`·`schemaFallback`, `GatewayDeps.diag?`. 4xx 진단을 Edge 진단(`event:'llm_provider_error'`, purpose, error_code, http_status, provider_status, provider_message, schema_suspect, call_no, schema_mode)과 최종 실패 `detail.provider_detail`·재시도 로그 payload 에 넣음. **대체 경로**: `schemaFallback` 호출이 400·provider_error·INVALID_ARGUMENT·schema_suspect 이면 run_logs error 1행(`fallback:'json_mode_no_schema'`, http_status, call_no, provider_detail) + Edge `llm_schema_fallback` → responseSchema 없이 JSON 모드로 **1회** 재요청(한도 1건 소비, 재시도 카운터와 별개). 이때 system 끝에 같은 스키마 JSON 을 "출력 JSON 형식(응답 스키마 대체)" 절로 붙인다. 성공 결과에 `schemaFallback:true`. 다른 4xx 는 기존대로 즉시 실패 |
| `_shared/agent/loop.ts` | `requestJson`: 대체 경로를 탄 뒤 형식 오류 재요청은 처음부터 스키마 없이 JSON 모드 + 형식 절(다시 400 안 맞게), 결과에 `schemaFallback`. plan LLM 실패에 http_status/provider_detail 이 있으면 error 1행 남김 |
| `_shared/tools/analyze_task.ts` | `GEMINI_SCHEMA = toGeminiSchema(LLM_OUTPUT_SCHEMA, {numericBounds:false, arrayBounds:'min'})`(minimum/maximum·maxItems 제거, minItems≥1만 — 3,019B, 객체 배열 상한 0), `schemaFallback:true`, observe 에 `provider_detail`(실패 시)·`schema_fallback`. 서버 검증 스키마(`LLM_OUTPUT_SCHEMA`)는 그대로 |
| `_shared/schema/validate.ts` | `toGeminiSchema(schema, opts?)` 허용 목록 방식(`GEMINI_ALLOWED_KEYS`), 옵션 `numericBounds`·`arrayBounds`. 기본값은 기존과 같은 출력(plan 요청 불변) |
| `agent-run/index.ts` | 게이트웨이 `diag` → `console.log({fn:'agent-run', ...진단, run_id})` 1줄 배선 |
| `tests/unit/schema_fallback.test.mjs`(새), `gateway.test.mjs`, `README.md` | 새 14건. gateway AC-10 의 "본문 문구가 로그에 없음" 단정은 새 계약(정제 message 기록)과 충돌해 "provider_detail 형식·키 `[redacted]`" 단정으로 바꿈(키 미포함 단정은 유지) |

PE 소유 파일(prompts/·schemas/) 수정 없음. 단, 대체 경로에서 system 에 스키마 JSON 절을 덧붙이는 것은 게이트웨이 동작이므로 PE 확인 요청.

### 계약 변경(QA·보안·FE)
- run_logs payload 에 `provider_detail{status, message(≤200, 정제), schema_suspect}` 이 새로 나온다(analyze_task observe, 재시도·대체 경로 error 행, plan 실패 error 행). Provider 원문 본문은 여전히 없음. 보안 재점검 대상: 정제 규칙.
- 새 error 행: summary "응답 스키마 요청이 거부되어(400 INVALID_ARGUMENT) 스키마 없이 JSON 모드로 1회 다시 요청합니다.", payload `fallback:'json_mode_no_schema'`. analyze_task 성공 observe 에 `schema_fallback`.
- Edge 로그 이벤트 `llm_provider_error`, `llm_schema_fallback`.

### 실행 결과 (실제 실행)
- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → **62/62 통과**(기존 48 + 새 14). 실제 Gemini 호출 0회.
- `node supabase/scripts/build_prompts.mjs --check` → 최신. 바꾼 `.ts` 7개 타입 제거 후 `node --check` 통과.
- **미실행**: Deno 타입 검사·배포·실제 Gemini 호출·SQL(SQL 변경 없음).

### 재배포
- `agent-run` (필수). `llm-proxy` 는 gemini.ts 를 함께 번들하지만 testConnection 동작이 같아 선택.
- 확인: RUN-01 재실행 1회 → (성공) analyze_task observe `schema_fallback` 유무로 lite 스키마만으로 통과했는지 확인 / (실패) observe·error 행 `provider_detail.status/message` 와 Edge `llm_provider_error` 로 원인 확정.

## T15 REST 검증 기록 (오케스트레이터, 2026-12-14)

| 실행 | 결과 | 비고 |
|-----|-----|-----|
| check --llm-live (1차) | 142/143 | RUN-01 analyze_task Gemini 400 (진단 SQL로 http_status 확보) → 재작업 1 |
| 재작업 1 재배포(agent-run, llm-proxy, 사용자 승인) 후 check --llm-live | 142/143 | RUN-01 analyze_task 503 ×3(재시도 1/3~3/3 정상) — 400 해소, Provider 일시 과부하 |
| check --llm-live (재실행) | **143/143** | RUN-01 awaiting_approval, iteration 2, analysis v1, model gemini-3.5-flash-lite / PII-01 누출 0 |
| agent | **2/2** | AC10-01 model_not_found·재시도 3·final·원래 활성 복구 |
| limits | **6/6** | AC15-01 429 user_daily_limit, SEC-F-12 |

- 재작업 횟수: 1 (한도 2). 503은 코드 결함 아님(재시도 동작 확인).
- 오케스트레이터 직접 수정(테스트 유틸 1줄 예외): `rls_check.mjs` AC-10 설정 탐색이 이름 정확 일치만 해서 사용자 설정 `M3b AC-10`을 못 찾음 → 모델·이름의 "AC-10" 포함으로도 찾게 함.
- 진단 경로 메모: CLI 로그 서비스 이름이 `edge_function` → `functions`로 바뀜(`logs sources --remote`로 확인). 소프트 삭제된 작업의 run_logs는 테스트 계정으로 볼 수 없어 SQL Editor 읽기 전용 쿼리(`supabase/scripts/m3b_diag_run.sql`) 사용.
- 실제 활성 설정 "Gemini API"는 매 실행 뒤 활성 상태 유지 확인. Gemini 실제 호출 누계 약 20회(예산 50).

## 재작업 2 (M3b-1, SEC-F-21 중간 · SEC-F-22 낮음 서버 부분) — 2026-12-14

### 바꾼 파일
| 파일 | 내용 |
|-----|-----|
| `supabase/functions/_shared/pii/mask.ts` | `normalizeForPii` 다시 작성(아래 순서). 새 export `stripControls`. 구분자 `SEP`: `-` `.` `/` `_`(앞뒤 공백 0~4) · 공백 1~4 · 줄바꿈 1(앞뒤 공백 0~4). 전화 규칙: `(0지역)`·`0지역)`·`+82 (0)` 허용, 여는 괄호는 닫는 괄호와 짝일 때만 토큰에 포함(`(010-1234-5678)` → `([전화번호])`). `maskDeep` 이 객체 키의 제어문자도 지움(키 마스킹은 하지 않음). 정규식 수량자 최대 `{13,19}`·`{1,64}` 등 모두 ≤255 |
| `supabase/functions/agent-run/index.ts` | `agent_save_artifact` 인자 `p_payload: maskDeep(payload)` (강제 지점 ④, 멱등이라 검증 통과 초안과 같은 값) |
| `supabase/tests/unit/mask_bypass.test.mjs` (새) | 16건(아래) |
| `supabase/tests/unit/README.md` | 새 파일 행 |

`_shared/agent/*`·`_shared/tools/*` 는 수정 불필요: state(`trimState`→`maskDeep`), run_logs(`buildRow`→`maskPii`·`maskDeep`), analyze 결과(`maskDeep`), mask_pii 도구·`maskInputs`(`maskPii`), Gemini 진단 정제(`maskPii`)가 모두 `normalizeForPii` 를 거치므로 한 곳 수정으로 전 경로에 적용된다. PE 소유 파일(prompts/·schemas/) 수정 없음. SQL 변경 없음(마이그레이션 `…1300` 만들지 않음, 아래 F-22 근거).

### 정규화 순서 (`normalizeForPii`)
1. 짝 없는 서로게이트 제거, CR LF·CR·U+2028·U+2029 → LF, VT·FF → 공백, 나머지 C0(탭·LF 제외)·DEL·C1 제거(U+0000 포함)
2. NFKC. 예외: 한글 호환 자모 U+3131~318E(ㅋ·ㆍ), 반각 한글 자모 U+FFA1~FFDC, 전각 `＜` `＞`(프롬프트 꺾쇠 무력화 보존) — 이 문자들만 NFKC 를 건너뛴다
3. `\p{Cf}` 전체(U+200B~200F, U+2060~2064, BOM, U+00AD, U+180E, 양방향 제어 등)·U+034F·U+115F/1160/3164/FFA0·변형 선택자(U+FE00~FE0F, U+E0100~E01EF) 제거, 숫자 바로 뒤 결합 문자 `\p{M}` 제거
4. 탭·`\p{Zs}` → `' '`, 대시류 → `-`(기존)
5. 줄 안 연속 공백(앞뒤가 공백 아닌 문자 사이) → 1개. 줄 첫머리 들여쓰기·줄 끝 공백은 유지

수학용 숫자(U+1D7CE…)·원문자 ⓪①…⑨·전각 숫자·전각 괄호·NBSP·U+2000~200A·U+3000 은 NFKC 로 처리됨을 테스트로 확인. Ogham 공백(U+1680)처럼 NFKC 가 바꾸지 않는 공백은 4단계가 처리.

### 결과 표시 영향 (정규화된 텍스트가 LLM 전송·`runs.state`·`run_logs`·analysis payload 에 그대로 들어감)
- 바뀌는 것: 전각 영숫자·기호 → 반각(`ＡＢＣ（주）` → `ABC(주)`), 원문자·위첨자 → 숫자(`①단계` → `1단계`, `㎡` → `m2`, `10²` → `102`), `…` → `...`, `™` → `TM`, 대시류(— – −) → `-`(기존), NBSP·전각 공백·탭 → 공백, 줄 안 연속 공백 → 1개, ZWJ 이모지 조합은 개별 이모지로 분리, CR LF → LF, 제어문자 삭제.
- 유지되는 것: 한글 음절·호환 자모(ㅋㅋ, 가운뎃점 ㆍ)·반각 자모, `·`(U+00B7), `＜＞`, 줄바꿈, 줄 첫머리 들여쓰기(Markdown 목록), 줄 끝 두 칸(Markdown 강제 줄바꿈), 이모지 단독, UUID.
- STEP 1 `input` artifact 는 사용자가 입력한 원문 그대로다(Edge 가 쓰지 않음). 화면에서 입력과 분석 결과 표기가 다를 수 있다(예: 입력 `①`, 결과 `1`). M3b-2 `prd_md` 도 같은 정규화를 거치므로 코드 블록 안 정렬용 연속 공백은 1개로 줄어든다(알려진 영향).

### SEC-F-22 서버 부분
- Edge 쓰기 경로 3곳 모두 U+0000·C0 제어문자 없음: `runs.state`(trimState→maskDeep, 값·키), `run_logs`(buildRow: summary·payload 값·키), `agent_save_artifact`(analyze_task maskDeep + index.ts 저장 직전 maskDeep). 짝 없는 서로게이트도 지워 jsonb 거부(같은 CONTEXT 경로)를 막는다. 테스트: `F-22:` 3건.
- `save_input`: SQL 로 막을 수 없다. PostgREST 가 요청 본문을 함수 인자(`p_payload jsonb`, `p_task_name text`)로 바꾸는 단계에서 `\u0000` → text 변환이 22P05 로 실패하고, 이 시점에 `save_input` 본문은 아직 실행되지 않는다(보안 보고서 재현의 오류 CONTEXT 가 `JSON data, line 1` = 인자 파싱 단계). 트리거·함수 안 검사·CHECK 제약 모두 그 뒤에 실행된다. 회피하려면 인자를 단일 `json`(파싱만 하고 text 변환 안 함)으로 바꿔 함수 안에서 `strpos(p::text, '\u0000')` 를 먼저 보는 방식이 있으나 계약 #21 변경(프런트 호출 형태 변경)이라 이번 재작업 범위 밖 — 필요하면 M3b-2 계획에 올린다. 그래서 새 마이그레이션 없음.
- 프런트 경로 확인(읽기만): `web/js/steps/common.js` `stripControlChars`(짝 없는 서로게이트, CR LF→LF, U+2028/2029→LF, C0(탭·LF 제외)·DEL·C1·BOM 제거)가 `step1.js:143-145`(taskName·problem·goal)와 `step2.js:224`(answer), `step2.js:310-311`(problem·goal 재저장)에서 `saveInput` 호출 전에 적용된다. `api.js` `saveInput` 자체는 정리하지 않으므로 다른 호출자가 생기면 빠질 수 있다 → frontend-dev 에 "api.js 공통 경로로 옮기기" 권고(F-22 권장 1과 같음). `step2.js:224` 의 `question` 은 정리하지 않지만 값이 서버 analysis(이번 수정으로 제어문자 없음)에서 오므로 경로상 안전.

### 테스트 (`mask_bypass.test.mjs`, 16건)
- 보고서 우회 입력 전부: 특수 공백 5종 × (휴대폰·주민번호·카드·+82), 괄호 지역번호 `(02)123-4567`·`(031) 123-4567`·`(031) 123 4567`·`02)123-4567`·전각 괄호, `/`·` / `·`_`·공백 3·5개·탭, `+82 (0)10`, 수학용 굵은·겹선·원문자·전각 숫자, Cf·CGJ·MVS·BOM·WJ·VS16·한글 채움·LRM·LRO·소프트 하이픈 삽입(전화·주민번호·이메일), 결합 악센트·키캡, NUL 삽입, 대조군 유지
- case-04: 가짜 값 구분자 12종·문자 8종 변형 → findings = expected_findings, 누출 검사 19개 0건(원형 + 구분자 제거 비교), 가짜 값 단독 토큰, `maskInputs` 경로
- 오탐: case-01·02·03·05 0건(원본 + 공백을 NBSP·전각 공백으로 바꾼 사본), 날짜(`2026/12/14`·`02/14`·`01/15/2026`·`2026_12_14`)·금액·버전(`v1.10.2024`)·시각·분기·`ISO/IEC 27001`·`TCP 443/8080`·파일명·`(02)` 단독 등 34개
- 멱등(정규화·마스킹 두 번), 표시 영향 고정, 제어문자·서로게이트 제거, maskDeep 키·값, buildRow
- 추가 확인(일회성 스크립트): 프롬프트·스키마 번들 문자열 666개 `detectPii` 0건(system 재탐지 오탐 없음)

### 실행 결과 (실제 실행)
- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → **78/78 통과**(기존 62 + 새 16). 기존 `mask.test.mjs` 10건 변경 없이 통과. Gemini 호출 0회.
- 바꾼 `.ts`(mask.ts, agent-run/index.ts) 타입 제거 후 모듈 구문 검사 통과.
- **미실행**: Deno 타입 검사, 배포, 클라우드 실측(F-21 실측 재현 입력으로 `runs.state.inputs` 확인), SQL(변경 없음).

### 재배포 / 사용자 SQL
- 재배포: `agent-run`(필수), `llm-proxy`(필수 — `gemini.ts` → `mask.ts` 를 번들, 진단 메시지 정제가 새 정규화를 씀).
- 사용자 SQL 적용: 없음.
- 확인 제안(배포 뒤, 실제 Gemini 1회): 보안 보고서 실측 입력 형태(NBSP 휴대폰, 전각 공백 주민번호, `(02)` 대표번호 — 새 가짜 값)로 analyze 1회 → `runs.state.inputs.problem` 에 원문 0건, mask_pii observe `phone 2·rrn 1` 이상.

### 문서(이 재작업 범위 밖, doc 담당에게)
- README 사용자 절: 마스킹이 잡는 형식(위 정규화 + 6유형, 괄호 지역번호·특수 공백 포함)과 잡지 못하는 형식(이름·주소, 띄어 쓴 이메일, 공백 낀 여권번호, 구분자 없는 9~10자리 계좌), 결과 표기 정규화(전각→반각, 원문자→숫자, 연속 공백 축약).
- README F-15 줄을 "키뿐 아니라 업무 입력도 같다"로 넓히고 U12 로그 검사에 postgres `--search "unsupported Unicode"` 결과의 `parsed.context` 확인 추가(F-22 권장 3).

## 재작업 2 배포·재검증 기록 (오케스트레이터, 2026-12-14)

- 사용자 승인("재배포·실측") → agent-run, llm-proxy 재배포 "Deployed Functions." 사전: node --test 78/78, 프롬프트 번들 최신, SQL 수량자 grep 0.
- 실측(계정 B, 보안 검토 p5 스크립트 변형 `[M3b R2] mask live`): 202 + 동시 409, awaiting_approval(iteration 2, 503 재시도 3회 후 성공), mask findings rrn 1·phone 3 (NBSP 휴대폰·전각 공백 주민번호·(02) 번호·일반 번호 4개 모두), 원문 누출 state·run_logs·analysis 0건, 인젝션 표식 0, 동시 승인 5건 → approved_at 1개. B 사용량 12/20.
- 회귀 `check`(--llm-live 없이, 계정 A 일일 한도 소진): 139 pass / 1 fail / 3 skip(llm-live 항목). 실패 RUN-07 '토큰 없음' 1건이 503 → 곧바로 3회 재요청 모두 401 `UNAUTHORIZED_NO_AUTH_HEADER`: 재배포 직후 일시 오류로 판단(나머지 RUN-07 하위 6개 통과).
- 로그 CLI 검색(functions·postgres, 3h): AIza·MQ5FAKEKEY·9999-1111·2999999 모두 0건.
- 재작업 횟수: 2/2 (한도 도달). F-22 SQL 경로(save_input 인자 파싱 22P05)는 계약 #21 변경 필요 → M3b-2 후보.
- 사용자 SQL: `supabase/scripts/m3b_f11_service_role_check.sql` 새로 작성(오케스트레이터, 변경은 모두 되돌림).

## T18 사용자 정리 단계 근거 (2026-12-15)

| 단계 | 결과 |
|-----|-----|
| U12 `m3b_pii_leak_check.sql` | ok 전부 true |
| SEC-F-11 `m3b_f11_service_role_check.sql` | 2행 모두 55000 / approval_locked → 서비스 역할 경로 실측 통과 |
| SEC-F-20 `m3a_key_leak_check.sql` 8번 | 고아 Vault 비밀 0 |
| SEC-F-16 실제 Chrome | 키 저장 제안 뜨지 않음 |
| U13 `suspend_test_admin.sql` | 실행 완료(오케스트레이터가 관리자 RPC 거부로 확인) |

---

## M3b-2 T20·T21 (차수 2-1, 마이그레이션 2개) — 2026-12-15

상태: **미실행.** Docker·Postgres·클라우드 접근이 없어 SQL·pgTAP 모두 실행하지 않았다(정적 검사만: 정규식 수량자 최대 `{12}`, `$$` 짝 맞음). 첫 클라우드 적용(U17)이 곧 첫 실행이다.

### 변경 파일

| 파일 | 내용 |
|-----|-----|
| `supabase/migrations/20261214001300_documents.sql` (새) | `documents` 테이블·RLS·권한, 서비스 전용 `agent_add_document`, 사용자 `delete_document`, `save_input` 재정의(doc_ids 서버 관리), `duplicate_project` 재정의(복사본 doc_ids `[]`), 내부 `private.project_doc_ids`·`private.write_input`(input 버전 규칙 분리)·`private.sync_input_doc_ids` |
| `supabase/migrations/20261214001400_approval_assessment.sql` (새) | `approve_assessment`(#53'), `approve_artifact` 재정의(승인 로그·run 전이), `runs_before_update`·`run_logs_before_insert` 교체(좁은 완화), 내부 `private.approval_record`·`assessment_score_path`·`adjusted_report_md` |
| `supabase/tests/rls/documents.test.sql` (새) | 권한 단정 20개, DOC-01~06 대응, 회귀(save_input 형식·answers 유지) |
| `supabase/tests/rls/approval_assessment.test.sql` (새) | ADJ-01~03, AC05-01, APPR-01(①②③), C31 회귀 |
| `supabase/tests/rls/README.md` | 두 파일 행·상태 |

적용 순서: `…001300` → `…001400`(각각 SQL Editor 단독 실행). 기존 파일 수정 없음.

### 권한·RLS 요약 (U18 확인용 — 각 파일 끝 주석에 기대값 쿼리)

| 대상 | anon | authenticated | service_role |
|-----|-----|-----|-----|
| `documents` | 없음 | select (RLS: active·본인·작업 미삭제·문서 미삭제, 또는 admin — admin 은 삭제 문서 행도 보지만 본문은 빈 값) | **테이블 권한 없음**(select 포함). 읽기는 Edge 가 사용자 토큰으로 |
| `agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)` | 없음 | 없음(42501) | execute |
| `delete_document(uuid)` | 없음 | execute (definer) | 없음 |
| `approve_assessment(uuid,text,jsonb,text)` | 없음 | execute (definer) | 없음 |
| `save_input`·`duplicate_project`·`approve_artifact` | 변화 없음 | 변화 없음 | 변화 없음 |
| `runs`·`run_logs`·`artifacts` 테이블 권한 | 변화 없음 | 변화 없음 | 변화 없음 |
| `private.*` 새 함수 5개 | 없음 | 없음 | 없음 (definer 함수 안에서만 호출) |

Security Advisor 새 경고 예상: `delete_document`·`approve_assessment`(authenticated 가 실행하는 security definer). `agent_add_document` 는 service_role 전용이라 경고가 나와도 같은 종류.

### 동작 규칙

**documents·doc_ids (C26·C27)**
- 저장 컬럼: `id, project_id, owner_id, filename(1~200, 제어문자 없음), source(pdf/docx/txt/md/paste), mime(≤100), type_tag(sop/policy/manual/other), byte_size(0~10,485,760, 선언값), chars(=char_length(masked_text) 저장 시점), masked_text(≤100,000자), findings([{type,count}] ≤6), created_at, deleted_at`. 원문 컬럼 없음. 제약: 삭제된 행은 `masked_text=''`·`findings=[]`.
- `input.payload.doc_ids` = 그 작업의 살아 있는 문서 id(생성 순)를 **서버가 매번 계산**한다(`private.project_doc_ids`). 직전 input 값을 승계하는 대신 문서 테이블을 원천으로 삼아 어긋날 수 없게 했다(결과는 작업표의 "승계"와 같다).
- `save_input`: `doc_ids` 는 생략·`[]`·uuid 배열 모두 허용하고 무시. 형식 오류(배열 아님, 20개 초과, uuid 모양 아님 — 예 `['d1']`)는 기존대로 `22023 invalid_payload`(M2·M3b-1 회귀 WS02-02 유지). answers 규칙 그대로.
- 문서 추가·삭제 → 같은 트랜잭션에서 input 을 **save_input 과 같은 버전 규칙**(`private.write_input`)으로 갱신: 최신 input 뒤에 분석이 있으면 새 version, 없으면 같은 version 갱신. 어느 쪽이든 분석은 stale(C12). input 이 없던 작업은 `{problem:'', goal:null, doc_ids:[id]}` v1 을 만든다(STEP 1 은 current 그대로).
- `agent_add_document` 검사 순서: `42501 forbidden`(비활성) → `P0002 not_found`(없음·타인) → `55000 project_deleted` → `22023 invalid_document`(filename·source·mime·type_tag·byte_size) → `22023 empty_text`(null·공백뿐) → `22023 document_too_long`(>100,000자) → `22023 invalid_text`(탭·LF·CR 외 C0·DEL·C1) → `22023 invalid_findings` → `54000 document_limit`(DETAIL `limit=5;count=N`) → `54000 document_total_limit`(DETAIL `limit=100000;used=N;requested=M`). 작업 행 `for update` 로 개수·합계 경합 없음. audit `document.add`(파일명·본문 없음).
- `delete_document`: 타인·없음·삭제된 작업 → `P0002 not_found`. 이미 삭제된 본인 문서 → 그대로 `{id, input_version}`(멱등, 감사 추가 없음). audit `document.delete`.

**승인 ②·승인 로그 (C15·C31·C32)**
- 승인 RPC(①③ `approve_artifact`, ② `approve_assessment`)는 `app.approving='on'` 구간에서 `private.approval_record` 를 부른다: 그 단계에서 결과를 만든 run(상태 awaiting_approval·completed, `started_at ≤ 원래 결과 행 created_at` 중 최신)을 `completed` 로 바꾸고 approval 로그 1행. run 이 없으면(SQL fixture) 아무것도 하지 않는다. 멱등 재호출은 로그를 추가하지 않는다.
- approval 로그: `summary` "승인 ②: 사용자가 판정 v2을(를) 승인했습니다. (조정: 등급 A -> D)", `payload {artifact_id, version, stage, adjusted, from_grade, to_grade, reason_chars}`. 사유 원문 없음.
- 완화 범위: `runs` 는 `awaiting_approval → completed` 이면서 `app.approving='on'` 이고 status·state.status 외 컬럼이 그대로일 때만(ended_at 은 루프 종료 시각 유지). `run_logs` approval 은 `app.approving='on'` **그리고** run 이 awaiting_approval·completed 일 때만(1100 보다 좁아짐: running·failed·cancelled run 에는 approval 로그 불가). 그 밖은 1100 그대로.
- `approve_assessment` 검사 순서: forbidden → not_found → project_deleted → `invalid_stage` → `not_latest` → `stage_locked` → `stale` → `55000 run_in_progress`(assess run 실행 중) → `22023 invalid_adjustment`(등급 값·변경 형식·없는 단위/기준, DETAIL 에 세부) → [이미 승인: 조정 있으면 `55000 already_approved`, 없으면 멱등 반환] → `invalid_adjustment`(DETAIL `grade_missing`: 최종 등급이 A~D·HOLD 아님) → [조정 있음] `reason_required`(<10자) → `reason_too_long`(>1,000자) → `invalid_text` → `payload_too_long`(256KB).
- "조정" = 최종 등급 ≠ 현재 `payload.grade`, 또는 현재 값과 다른 점수 변경이 1건 이상. 같은 값은 무시(changes 에도 없음).
- 조정 시 새 version 을 승인된 상태로 insert(같은 트랜잭션). `payload.grade` = 사람이 고른 값(점수만 바꾸면 등급 유지, 재계산 없음). `payload.adjustment = {by, at, reason(앞뒤 공백 제거), from_grade, to_grade, from_version, changes:[{unit, criterion, from, to}]}`. 최종 D/HOLD 이고 `report_md` 가 비면 고정 문구 리포트(등급·조정 전 등급·사유), 최종 A/B/C 면 `report_md` 제거. 그 밖 필드(unit_grade·confidence·rule_log 등)는 그대로. audit `assessment.adjust` detail `{project_id, from_version, to_version, from_grade, to_grade, changes, reason}`.
- D/HOLD 승인 → `artifacts_after_change` 재계산으로 projects `closed`/grade, STEP 4 `locked(grade_not_eligible)` → `agent_start_run(prd)` `stage_locked`(기존 M2·M3b-1 로직, 새 코드 없음).

### 요청·응답 예

```
rpc('agent_add_document', {p_user_id, p_project_id, p_filename:'SOP.pdf', p_source:'pdf', p_mime:'application/pdf',
    p_type_tag:'sop', p_byte_size:20480, p_masked_text:'연락처 [전화번호]', p_findings:[{type:'phone',count:1}]})   (service)
  -> {id, project_id, filename, source, mime, type_tag, byte_size, chars, findings, created_at, input_version}
  -> 409/400류 {code:'54000', message:'document_limit', details:'limit=5;count=5'}   (PostgREST 54000 HTTP 상태는 실측 필요)
rpc('delete_document', {p_document_id})                        (사용자) -> {id, input_version}
rpc('approve_assessment', {p_artifact_id, p_grade:'D', p_score_changes:[{unit:0, criterion:'C1', score:1}],
    p_reason:'현업 확인 결과 사람 판단이 핵심'})                (사용자) -> artifacts 행(새 version, approved_at, payload.adjustment)
rpc('approve_assessment', {p_artifact_id, p_grade:null, p_score_changes:null, p_reason:null})  -> 그대로 승인(같은 version)
```

### 계약 대비 차이 (FE·QA·T33 확인 필요)

| # | 계약 | 구현 | 이유 |
|---|-----|-----|-----|
| D26 | #53 `p_score_changes[].unit` 형 미정 | **정수 = `payload.units` 배열 위치(0부터)**. 점수 위치는 `units[i].scores` 가 `{Cn: 숫자}`·`{Cn: {score}}`·`[{code\|criterion: Cn, score}]` 세 모양 중 무엇이든 찾는다 | T19 payload 가 병렬 작성 중이라 모양 확정 전. 이름 대신 위치를 써 단위명 중복·수정에 영향받지 않게 |
| D27 | #53 오류 | 추가: `55000 already_approved`(승인된 판정 재조정), `22023 reason_too_long`(>1,000자), `22023 invalid_adjustment` DETAIL `grade_missing`(최종 등급 없음), `22023 payload_too_long` | ADJ-03 "already_approved류"를 새 토큰으로 확정. 조정 없는 재승인은 M2 와 같이 멱등 |
| D28 | 44' 반환 "documents 행 + input_version" | 평면 jsonb `{id, project_id, filename, source, mime, type_tag, byte_size, chars, findings, created_at, input_version}` | Edge 가 48-D 응답 `{document:{…}, masked_text, input_version}` 을 조립 |
| D29 | 44' 오류 | 추가: `22023 invalid_findings`(Edge 내부 오류 → 500 `internal` 권장), `42501 forbidden`(사용자 비활성 → 403) | findings 는 Edge 코드가 만든 값이라 사용자 오류 문구가 맞지 않음 |
| D30 | 52' 오류 `P0002 not_found` | 삭제된 작업의 문서도 `not_found`(project_deleted 아님). 이미 삭제된 문서는 멱등 성공 | RLS 로 안 보이는 것과 같게, 두 번 누름 대비 |
| D31 | 승인 로그 대상 "해당 단계 최신 run" | 결과를 만든 run(awaiting_approval·completed 이고 결과 생성 전에 시작한 run 중 최신) | 재실행이 실패한 뒤 옛 결과를 승인하면 "최신 run"은 실패 run 이라 틀림 |
| D32 | (작업표에 없음) | `duplicate_project` 재정의: 복사본 input `doc_ids` = `[]` | 문서는 복사하지 않으므로 원본 작업의 문서 id 가 남지 않게(PRD #18 "업무명 + 최신 입력만") |
| D33 | `run_logs_before_insert` "종료된 run 이어도 approval 허용" | approval 은 run 이 awaiting_approval·completed 일 때만(failed·cancelled·running 거부) | 1100 보다 좁힘. 승인 RPC 는 전이 뒤에 쓰므로 영향 없음 |
| D34 | `save_input` doc_ids "직전 input 승계" | 살아 있는 문서 목록으로 매번 계산 | 같은 결과, 어긋남 불가 |
| D35 | approve_artifact 로 assessment 승인 | 그대로 허용(M2 호환). 이때 run 전이·로그는 하지만 조정·`run_in_progress` 검사는 없음 | FE 는 승인 ②에 `approve_assessment` 를 쓴다(T34) |

### T33(Edge)·T34(FE)·T23 에 넘길 사항

1. **add_document 길이 검사는 마스킹 뒤 글자 수로.** DB 는 `char_length(masked_text)` 로 100,000자·합계를 센다. 마스킹 토큰(`[전화번호]` 등)이 원문보다 길 수 있어 원문 100,000자는 통과해도 DB 에서 `document_too_long`/`document_total_limit` 이 날 수 있다 → Edge 는 마스킹 뒤 길이로 미리 검사하거나 DB 토큰을 그대로 매핑.
2. Edge 매핑 권장: `22023 invalid_document·empty_text·document_too_long·invalid_text` → 400 같은 토큰, `54000 document_limit·document_total_limit` → 409, `P0002` → 404 `not_found`, `55000 project_deleted` → 404, `42501 forbidden` → 403, `22023 invalid_findings`·그 밖 → 500 `internal`. 진단 로그는 `event, db_code, http_status, error_code` 만(파일명·텍스트 금지).
3. `agent_add_document` 인자 `p_masked_text` 에 NUL 이 들어가면 PostgREST 인자 파싱 단계(22P05)에서 실패하고 CONTEXT 에 텍스트가 남는다(SEC-F-22 경로). Edge 는 `stripControls`·`maskPii`(정규화) 뒤에 보내므로 막히지만, 순서를 바꾸지 말 것.
4. `extract_document`·`mask_preview` 는 **사용자 토큰**으로 `documents` 를 읽어야 한다(service_role 은 테이블 권한 없음 → 42501). 대상 문서는 최신 input `doc_ids` 또는 `deleted_at is null` 행.
5. assess 루프의 `completed`(D/HOLD) 종료 뒤에도 승인 ②가 같은 run 에 approval 로그를 남긴다. 루프는 run 상태를 바꾸지 않아도 된다.
6. **FE(T26)**: `approve_assessment` 는 인자 4개를 모두 보낸다(PostgREST 함수 식별, 없으면 null). `unit` 은 `payload.units` 배열 위치. 오류 문구 추가: `already_approved`, `reason_too_long`, `run_in_progress`. 승인 ①③ 뒤 해당 run 상태가 `completed` 로 바뀐다 — run-control 이 최신 run 상태를 보여 주면 "완료"로 표시된다.
7. **T19(PE)**: `assessment.payload.json` 의 `units[].scores` 를 위 세 모양 중 하나로, `grade`(A/B/C/D/HOLD)·`report_md`(D/HOLD 만)·`adjustment`(위 키 집합: by, at, reason, from_grade, to_grade, from_version, changes[{unit, criterion, from, to}])를 허용하도록. `from_grade` 는 null 일 수 있다.
8. **T23 REST**: DOC-02 의 HTTP 상태는 Edge 매핑 기준. ADJ-03 기대 토큰 `already_approved`. APPR-01 은 run `completed` + approval 1행. `cleanup_test_data.sql` 은 `documents` 하드 삭제(작업 cascade) 경로 확인.

### 미실행·확인 필요

| 항목 | 상태 | 확인 방법 |
|-----|-----|-----|
| 두 마이그레이션 문법·실행 | 미실행 | U17 SQL Editor "Success" + `documents` 테이블 1 |
| pgTAP 2개(+ 기존 `workspace_rpc`·`artifact_guard`·`runs` 회귀) | 미실행 | README B 절차(선택) |
| ARE `\uXXXX` 이스케이프를 브래킷 안에서 쓰는 제어문자 검사(CHECK·함수) | 미실행(문서상 지원) | documents.test `[거부] 파일명 제어문자`·`invalid_text`, approval.test `invalid_text` |
| `private.approval_record(public.artifacts, …)` 행 타입 인자 전달 | 미실행 | approval.test APPR-01 |
| PostgREST 54000(document_limit) HTTP 상태 | 미확인(M3a 부터 이월) | T29 — Edge 는 code·message 로만 판정 |
| REST 회귀 143건 | 코드 대조만: WS02-02(`doc_ids:['d1']` → invalid_payload) 유지, `save_input` 정규화 형태 `{problem, goal, doc_ids:[]}`(문서 없을 때) 유지, `approve_artifact` 토큰·반환 동일(run 이 없는 fixture 는 로그 없음) | T29 `check` |

## M3b-2 T22·T33·T23 (차수 2-2, backend-dev) — 2026-12-15

배포·SQL 적용·Gemini 호출은 하지 않았다. 아래 "실행 결과"는 이 PC 에서 실제로 돌린 것만 적는다.

### 변경 파일

| 작업 | 파일 | 내용 |
|-----|-----|-----|
| T22 | `supabase/functions/_shared/rules/grading.ts` (새) | 규칙 엔진: `grading_rules.json` 으로 점수 보정(누락 기준→미확인 0, 범위, 중복, 고아), 근거 강등(원문 인용 확인, 전각 꺾쇠·문장부호·조각 인용 허용), Hard-stop 출처(llm hint·decision_type·키워드−예외), 단위·대표 등급, 신뢰도, verdict 교정, 질문 5개, grade_rationale, rule_log(≤100). 등급은 이 파일에서만 계산 |
| T22 | `…/rules/report.ts` (새) | D/HOLD 부적합 리포트 Markdown(코드 생성, 1~9절, 표 `\|` 이스케이프, 20,000자) |
| T22 | `…/rules/prd_render.ts` (새) | `prd_sections.json` 15섹션 검사(`missingSections`)·`fillKeysFor`·`mergeFill`(요청 키만, 빈 값 무시)·`applyPrdGuardrails`(문서 출처·원문 없는 수치·Hard-stop 역할·B 게이트·C 범위, **TBD 채우기 없음**)·`renderPrdMarkdown`(15절 + 부록, `[누락]` 표시, 40,000자) |
| T22 | `supabase/tests/unit/{grading,report,prd_render}.test.mjs` (새), `_m3b2_fixtures.mjs` (새, 공용 fixture) | 아래 결과 |
| T33 | `…/tools/{extract_document,score_suitability,generate_prd}.ts` (새), `…/tools/{validate_schema,index}.ts` | 도구 7종 완성. validate_schema kind `assessment`(report_md 는 D/HOLD 일 때만)·`prd`(prd 재검증 + sections 순서) |
| T33 | `…/agent/loop.ts` | `RawInputs.context`(승인된 앞 단계 결과), `readDocument` 주입, 작업 도구(analyze_task·score_suitability)는 문서를 모두 불러와 마스킹한 뒤에만(`docs_not_loaded` 비치명), assess 저장 결과 D/HOLD → `completed`, 오류 문구 `grade_not_eligible`·`invalid_input` |
| T33 | `…/agent/documents.ts` (새) | add_document 검사·마스킹·오류 매핑·응답, mask_preview 응답, 본문 스트림 상한 읽기(Node 테스트 가능한 순수 TS) |
| T33 | `supabase/functions/agent-run/index.ts` | assess·prd 실행(`stage_not_supported` 삭제), 단계 입력 읽기(사용자 토큰), `mask_preview`·`add_document`, 본문 상한 4KB/450KB, runs.state 에 문서 본문 저장 안 함, 409 `stage_locked` 에 `lock_reason` |
| T33 | `…/llm/gateway.ts` | PE T19 ⑧ 대체 경로 문구(`SCHEMA_APPENDIX_HEAD`) + 붙이는 스키마에서 `propertyOrdering` 제거. **SEC-F-23**: Edge 진단 `llm_provider_error` 에서 `provider_message` 대신 `provider_message_len`·`provider_message_hash`(정제 메시지는 run_logs `provider_detail` 에만) |
| T33 | `…/prompts/index.gen.ts` (재생성), `supabase/tests/unit/validate.test.mjs` | `x-kind: data`(grading_rules·prd_sections) 는 부분집합 키워드 검사에서 건너뜀(PE §7-1) |
| T33 | `supabase/tests/unit/{assess_loop,prd_loop,documents_edge}.test.mjs` (새), `supabase/tests/unit/README.md`, `supabase/functions/README.md` | |
| T23 | `supabase/tests/rest/rls_check.mjs` | `phaseM3b2`: DOC-01~06, PREV-01, ADJ-01~03, AC05-01, `--llm-live` ASSESS-01·PRD-01·APPR-01(계정 B, case-01). 실패 시 정리 전 `runDiag`(run_id·status·error_code·http_status·마지막 error 로그) 기록. fixture 는 이름 접두 + 미승인 assessment + grade 로 찾고 못 찾으면 후보 목록 |
| T23 | `supabase/scripts/m3b2_fixture_assessment.sql` (새) | 계정 A: D 2·A 2(승인된 analysis + 미승인 assessment), XSS PRD 1 / 계정 B: XSS PRD 1. payload 는 실제 규칙 코드로 만든 값(스키마 통과 확인), 마지막 select 로 목록 |
| T23 | `supabase/scripts/m3b_pii_leak_check.sql`, `cleanup_test_data.sql`, `supabase/tests/rest/README.md` | documents 탐침 19개 + 삭제 문서 본문 검사 / 17)~20) 미리보기·하드 삭제(주석) / M3b-2 항목·순서 |

### 실행 결과 (실제 실행)

- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → **tests 140, pass 140, fail 0** (기존 78 + 새 62: grading 18, report 4, prd_render 7, assess_loop 11, prd_loop 10, documents_edge 12). Gemini 0회.
- `node supabase/scripts/build_prompts.mjs --check` → `index.gen.ts 최신 (원본과 같음)`.
- 평가셋 grading_fixture 5사례: 단위 등급·대표 등급 손계산과 일치(A·D·B·B·D). case-05 인젝션 가정(전부 5점·hint false·단순 처리) → 결재 단위 keyword Hard-stop → **B (A 아님)**.
- Deno 파일(`agent-run/index.ts` 등): `module.stripTypeScriptTypes` 뒤 `node --check` 구문 통과. **Deno 타입 검사·실행은 미실행**(Deno 없음).
- `rls_check.mjs`: `node --check`·import 통과. **REST 실행은 미실행**(배포 전).
- `m3b2_fixture_assessment.sql`: 생성 payload 를 `assessment.payload`·`prd.payload`·`analysis.payload` 스키마로 검증(통과). **SQL 실행은 미실행**.

### 측정 (Node 24, 이 PC — Edge 실측 아님)

| 항목 | 값 | 판단 |
|-----|-----|-----|
| 10만 자 add_document 준비(stripControls+maskPii), 5회 중앙값 | case-04 반복(PII 1,816개) 5~9ms, 숫자 묶음 5~7ms, 한글 3~4ms, 구분자 섞인 숫자 4~6ms | Edge CPU 2초 대비 수백 배 여유(같은 V8 정규식 엔진이지만 Edge 실측은 T29 로그로) |
| add_document 본문 크기 | 10만 자 한글 ≈ 300KB(UTF-8) + 필드 < 450KB 상한 | 상한 안 |
| PRD 단계 코드 처리(섹션 검사·가드레일·렌더링·검증, 모의 LLM 포함 루프 전체) | 3~5ms, FR 12개 응답 JSON 7,292자 → payload 29,961바이트, prd_md 7,150자 | 코드 쪽 위험 없음 |
| PRD full 요청 크기(system+user, fixture 기준) | 8,396자 | 실제 분석·판정서가 크면 늘어남 |
| PRD 120초 위험 | LLM 호출 최대 6회(plan 2 + full 1(+재요청 1) + fill 1(+재요청 1)), 호출당 상한 60초, 단계 120초 | **실제 위험은 출력 토큰 생성 시간**(full JSON 수천 토큰). 측정 불가(Gemini 금지) → PRD-01 결과에 `seconds` 를 남기게 했다(T29) |

### 계약 대비 차이·결정

| # | 계약 | 구현 | 이유 |
|---|-----|-----|-----|
| D36 | 48' 409 `stage_locked` | 본문에 `lock_reason`(DB DETAIL 의 고정 토큰 `need_approval_1`·`need_approval_2`·`grade_not_eligible`)을 덧붙임 | §7 AC05-01 이 `lock_reason grade_not_eligible` 을 기대. `error` 값은 그대로라 기존 FE·QA 판정 영향 없음 |
| D37 | 48-D 응답 | `document` 안에는 `masked_text` 없음, 본문은 최상위 `masked_text` 하나 | 계약 문구대로(FE 요청과 같음). FE 는 최상위 `masked_text` 를 미리보기에 쓴다 |
| D38 | 48-D `404 project_deleted` | 토큰 `project_deleted` 그대로 404 | 계약 오류 목록 |
| D39 | 48-D 검사 순서 | 필드 형식 400 `bad_request` → 메타데이터 `invalid_document` → **원문** 10만 자(코드 포인트) 초과 `document_too_long`(마스킹 전 차단, CPU 보호) → 마스킹 → 빈 본문 `empty_text` → 마스킹 뒤 10만 자 초과 `document_too_long` → RPC | T20 넘길 사항 1. 실제로 마스킹 토큰은 원문보다 짧아(가장 짧은 이메일 6자 > `[이메일]` 5자) 두 번째 검사는 방어용 |
| D40 | 48-D `mime`·`type_tag`·`byte_size` | 생략 가능(기본 `''`·`other`·0). 파일명·mime 의 제어문자는 지우고 줄바꿈은 공백 | RPC 와 같은 기본값. 제어문자 거부 대신 제거(NUL 22P05 경로 차단) |
| D41 | 본문 상한 | 모든 action 의 본문을 450KB 까지 스트림으로 읽은 뒤 add_document 가 아니면 4KB 초과 400. Content-Length 가 450KB 를 넘으면 읽지 않고 413 | action 을 알아야 상한을 고를 수 있음. 413 은 add_document 계약에만 있지만 450KB 초과 본문은 어떤 action 이든 413 |
| D42 | C30 판정 입력 | 문서 블록 `<document name type>` 태그도 `renderPrompt` 가 전각 변환한다(PE 표는 "값만 변환") | analyze_task(M3b-1, 배포·통과)와 같은 경로. 블록 경계가 사라지지 않고 인젝션 방지는 그대로. 근거 인용 검사는 전각 꺾쇠를 같은 문자로 본다 |
| D43 | PRD 보완 | `validation.auto_filled` = 보완을 **요청했는지**, `filled_keys` = 요청 키. 실제 병합 여부는 rule_log `fill_merged`(병합 키 또는 "병합할 값 없음")·`fill_failed`(오류 코드·HTTP) | PE 스키마 의미("보완 1회 수행")와 같게. 보완 응답도 generate_prd.output 으로 검증되므로 하위 형식 오류면 재요청 1회 뒤 fill_failed |
| D44 | 단계 입력 | assess·prd 는 실행 준비에서 승인된 최신 결과를 사용자 토큰으로 다시 읽고, 없으면 run `failed`(`stage_locked`) | agent_start_run 이 이미 잠금을 보지만 경합(시작 직후 입력 변경) 대비 |
| D45 | runs.state | `docs[].text` 를 빼고 저장(플래그·글자 수는 유지) | 500KB 상한·문서 본문 중복 저장 방지(documents 에 이미 마스킹본) |
| D46 | 문서 읽기 실패 | 삭제·없음 → 그 문서 `failed` + 비치명 `doc_unavailable`(건너뛰고 진행), 권한 오류(42501) → 치명 `forbidden` | §5 "문서 추출 실패: 건너뛰고 경고 / 권한 오류: 즉시 중단" |
| D47 | PRD 원문 없는 수치 판정 | 원문 = 마스킹된 요청·답변 + 분석의 `reference_findings`(content·evidence) | PRD 단계는 문서 본문을 받지 않음(C30). 문서 근거 수치는 분석이 인용한 것만 원문으로 인정 |

### 권한 (이번 코드가 쓰는 경로 — U18 은 T20·T21 절의 쿼리 그대로)

| 경로 | 클라이언트 | 대상 |
|-----|-----|-----|
| 업무명·최신 input·살아 있는 문서 목록·승인된 analysis/assessment | 사용자 토큰(RLS) | projects, artifacts, documents select |
| `extract_document`, `mask_preview` 본문 | 사용자 토큰(RLS) | documents select(masked_text) — service_role 은 테이블 권한 없음 |
| `add_document` 저장 | service | `agent_add_document` execute (p_user_id = 인증된 사용자) |
| 키·한도·run·로그·결과 저장 | service | 기존(M3b-1) 그대로 |
새 테이블·함수·grant 없음(마이그레이션 변경 없음).

### T28 사용자·배포 단계 순서 (작업표 §9 기준)

1. U17: SQL Editor 에서 `20261214001300_documents.sql` → `20261214001400_approval_assessment.sql` 각각 "Success" + `documents` 테이블 1.
2. U18: 두 파일 끝 주석의 권한 확인 쿼리 + Security Advisor(예상 새 경고: `delete_document`·`approve_assessment` definer).
3. U19(오케스트레이터): `node supabase/scripts/build_prompts.mjs --check` + `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs`(140 pass) → **`agent-run` 만 재배포**(`gemini.ts` 변경 없음, `llm-proxy` 는 gateway 를 import 하지 않음). `--yes` 는 사용자 승인 단계에서만.
4. U20 스모크(계정 B, Gemini 0): 무인증 401, OPTIONS 204, add_document(가짜 PII 짧은 텍스트) 200·findings, mask_preview 200, 승인 ① 전 assess start 409 `stage_locked`(+`lock_reason: need_approval_1`), B 사용량 변화 0.
5. U21: `supabase/scripts/m3b2_fixture_assessment.sql` 1회(마지막 select 에 `[M3b-2 fixture]` 6행: D 2·A 2(A 계정)·XSS PRD 2(A·B)). M2 fixture 가 1개 미만이면 `m2_fixture_artifacts.sql`.
6. U22 `resume_test_admin.sql` → U23 `rls_check.mjs check --llm-live` → 1분 뒤 `limits` → `agent`.

### 미실행·확인 필요

| 항목 | 상태 | 확인 방법 |
|-----|-----|-----|
| agent-run 의 Deno 타입·실행, supabase-js 쿼리(documents·artifacts 사용자 토큰 읽기, `approved_at` 필터) | 미실행 | U20 스모크, T29 DOC·PREV·ASSESS |
| 본문 스트림 상한(`req.body.getReader`)이 Edge 런타임에서 Content-Length 없는 요청에 동작 | Node `Request` 로만 확인 | DOC-02 460KB → 413 |
| Edge 가 450KB 본문을 함수까지 전달하는지(플랫폼 상한) | 미확인 | DOC-02 big1(60,000자) 200 |
| Gemini 가 `score_suitability` lite 스키마를 받는지(C28), 거부 시 대체 경로 문구 | 미확인(Gemini 금지) | ASSESS-01 로그 `schema_fallback` 유무 |
| PRD 단계 120초 안 완료 | 미측정 | PRD-01 `seconds` |
| analyze 단계 + 문서 합계 100,000자 | **위험**: analyze_task 에는 문서 글자 수 상한이 없다(M3b-1 파일, 이번 범위 밖) → 큰 문서면 토큰 예산 80,000 초과(`token_budget`) 가능 | QA 참고문서 시나리오에서 확인. 필요하면 analyze_task 에 assess 와 같은 30,000자 상한을 추가(PE `analyze.v1` params 와 함께) |
| 문서 5개일 때 반복 6회 안에 끝나는지 | plan 이 `mask_pii(all)` 로 묶으면 3회, 문서마다 나누면 최대 5~6회 | ASSESS 다문서 시나리오(QA) |
| `m3b2_fixture_assessment.sql` 실행·`app.approving` 로 승인 행 insert | 미실행 | U21 마지막 select |
| `m3b_pii_leak_check.sql`·`cleanup_test_data.sql` 추가 쿼리 | 미실행 | U25·정리 단계 |
| 삭제 문서 `masked_text=''` | REST 로 볼 수 없음 | `m3b_pii_leak_check.sql` "(삭제 문서 본문)" 행 |

## M3b-2 T28·T29 적용·배포·REST 기록 (오케스트레이터, 2026-12-15)

- U17 SQL 001300→001400, U21 fixture, U22 resume: 사용자 "적용 완료" 보고(U18 권한 쿼리·Advisor 결과는 별도 확인 요청).
- 사전: node --test 140/140, build_prompts 최신, SQL 수량자 0, web innerHTML 0 (오케스트레이터 재실행).
- U19: 사용자 승인("배포 진행") → `agent-run` 재배포 "Deployed Functions." 무인증 401 ×2.
- U20 스모크(계정 B, Gemini 0): assess 409 `stage_locked/need_approval_1`, prd 409 `need_approval_2`, add_document 200(응답 `document`에 masked_text 없음, 가짜 PII·NUL 응답 0), mask_preview 200(누출 0), A가 B 문서 select [] · mask_preview 404, delete_document 200. (첫 시도 400은 프로브의 잘못된 source/type_tag 값 — 서버 검증 정상)
- U23 `check --llm-live`: 158 중 144 pass / 2 fail / 12 skip.
  - 실패 2건은 테스트 기대값 오류 → 오케스트레이터 직접 수정(테스트 유틸 예외): DOC-04 anon 거부가 404(PGRST202)도 허용, DOC-06 분석 없는 작업의 input 은 같은 version 갱신(M2 버전 규칙). 재실행(`check`, Gemini 0) 140 pass / 0 fail / 18 skip.
  - skip 12 = AC04-* (M2 fixture 소진) → 사용자 `m2_fixture_artifacts.sql` 재실행 필요.
  - 핵심 실측: ASSESS-01 grade A(라벨 A, 신뢰도 높음, Gemini가 lite 판정 스키마 수용), PRD-01 15/15 섹션·누락 0·39초·pattern pipeline, AC05-01 D 승인 → closed·STEP 4 `grade_not_eligible`·prd start 409, APPR-01 승인 ①③ 로그(reason_chars 0), RUN-01 회귀 통과.
- `limits` 6/6.
- 재작업 0회.

## M3b-2 재작업 1 (QA T30 F2·F5) — 2026-12-15

배포·SQL·Gemini 호출 없음. 원인 확인을 위해 계정 A 토큰으로 run `887a9eb5` 의 run_logs 를 **읽기만** 했다(REST GET, 쓰기 없음).

### F2 원인 (run_logs 실제 payload 로 확정)

| seq | plan actions(LLM 출력) | 결과 |
|-----|-----|-----|
| 3 | `extract_document {doc_id}` | 실행·관찰 "마스킹 저장본 - mask_pii 필요" |
| 6 | `mask_pii {kind:'analysis', stage:'analysis', target:'doc', pattern:'pipeline'}`, analyze_task, validate_schema | 7 invalid_args (/kind·/stage·/pattern) |
| 8 | 같은 mask_pii 인자 | 9 invalid_args |
| 11·13 | `mask_pii {kind, stage, target:'doc'}` | 12·14 invalid_args |
| 15 | `mask_pii {target:'doc', pattern}` | 16 invalid_args → 17 max_iterations |

- **직접 원인:** plan 응답 스키마(Gemini responseSchema)의 `args` 가 모든 도구의 키(doc_id·target·kind·stage·pattern)를 합친 객체다. 모델이 mask_pii 에 쓰지 않는 키를 채워 넣는다. 서버의 도구별 인자 검사(`x-tool-args`, additionalProperties false)가 이를 매번 거부했다.
- **관찰 문구의 역할:** "mask_pii 필요" 문구는 mask_pii 호출 자체를 부른 것이다(정상 호출). 거부 원인은 아니다. QA 패널(t30_c04_p2, 첫 분석)에서도 첫 plan 부터 같은 인자가 나왔다.
- **잠재 결함:** seq 11·15 처럼 `target:'doc'` 인데 `doc_id` 가 없으면 다음 검사에서도 거부된다.

### 바꾼 것

| 파일 | 내용 |
|-----|-----|
| `supabase/functions/_shared/agent/loop.ts` | `normalizeActions` 추가: checkActions 전에 도구 인자 스키마 밖 키를 버리고, mask_pii `target doc` 에 doc_id 가 없으면 `all` 로 바꾼다. plan 로그에는 LLM 원래 actions 와 `arg_fixes`(키 이름·정규화만, 값 없음)를 남기고, tool_call 로그에는 `dropped_keys` 를 남긴다. 그대로 거부하는 경우: 필수 키 누락, enum·pattern 위반(plan.json 단계), 다른 단계 kind/stage, 모르는 도구, state 에 없는 doc_id. `planResponseSchema` 는 args.properties 를 이 단계 도구가 쓰는 키로 좁힌다(analyze·assess 에서 pattern 제거, prd 에서 target·doc_id 제거). docs_not_loaded 문구도 고쳤다 |
| `…/tools/extract_document.ts` | 불러온 저장본에 maskPii 를 다시 적용한다(멱등). 그 결과 `masked=true` 로 두고, 관찰 문구를 "개인정보 마스킹 완료 — mask_pii 를 다시 부르지 않아도 됨"으로 바꿨다. observe 에 findings 를 추가했다. LLM 전송 전 마스킹 보장은 그대로이고, mask_pii 를 따로 부를 필요만 없어졌다. mask_pii(doc·all)를 다시 불러도 같은 결과다 |
| `…/rules/report.ts` (F5) | "다음 단계" 문구를 승인 전·후 어느 때 읽어도 맞게 바꿨다("…승인으로 확정되면 종료", "판정 승인 전이라면 조정 가능, 승인 뒤에는 STEP 1 을 고쳐 다시 실행"). "확정하려면 승인 ②를 진행하세요"는 없앴다 |
| `supabase/tests/unit/plan_args.test.mjs` (새, 5건) | run 887a9eb5 의 실제 plan 으로 재현하면 awaiting_approval(반복 3회, 거부 0)이 된다. 문서를 불러온 뒤 mask_pii 없이 analyze 가 진행되고 문서 PII 는 LLM 에 가지 않는다. 정리 뒤에도 필수 누락·다른 단계 저장·단계 밖 도구는 거부된다. 응답 스키마 args 키가 좁혀졌는지도 확인한다 |
| `supabase/tests/unit/report.test.mjs` | F5 문구 단정 |

**보안 판단:** 버린 키의 값은 어디에도 쓰지 않는다. 남는 키는 기존과 같은 스키마·단계 검사를 받는다. 따라서 도구가 받을 수 있는 인자 집합은 넓어지지 않는다. 다른 단계 저장(save_artifact stage 'prd')은 여전히 invalid_args 다(테스트로 확인).

### 실행 결과 (실제 실행)

- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs`: **145건 실행, 145 통과, 0 실패**(기존 140 + plan_args 5).
- `node supabase/scripts/build_prompts.mjs --check`: 최신.

### 재배포 대상

`agent-run` 만 재배포한다. `loop.ts`·`extract_document.ts`·`report.ts` 는 agent-run 만 쓴다. `llm-proxy` 와 마이그레이션은 바뀌지 않았다.
재배포 뒤 확인: QA 의 case-04(문서 1건) 재분석에서 invalid_args 가 0건이고 반복 3~4회로 끝나는지 본다. tool_call 로그의 `dropped_keys` 도 확인한다.

### prompt-engineer 에게 요청 (PE 소유 파일, 직접 고치지 않음)

1. `schemas/plan.json` `x-tool-docs.extract_document`: "결과 텍스트는 아직 마스킹 전이므로 다음에 mask_pii가 필요하다"를 "불러오면서 개인정보 마스킹까지 끝난다(mask_pii 불필요)"로 바꿔 달라. 이 문구가 실제 동작과 반대여서 불필요한 mask_pii 호출을 유도한다.
2. `prompts/plan.v1.md` 34행의 일반 순서에서 문서 뒤 mask_pii 를 빼 달라(입력 마스킹은 반복 0에 자동). 인자 규칙에 "args 에는 그 도구의 키만 넣는다(예: mask_pii 는 target, doc_id 만)"를 덧붙여 달라.
3. `active.json` `stages.assess.stage_goal` 의 "extract_document로 불러오고 mask_pii로 마스킹한 뒤"와 analyze stage_goal 의 문서 마스킹 문구를 1과 같은 뜻으로 맞춰 달라.

코드만으로도 F2 실패는 막힌다. 위 1~3은 Provider 호출 수(반복)를 줄이기 위한 것이다.

### 미실행·확인 필요

| 항목 | 확인 방법 |
|-----|-----|
| 실제 Gemini plan 이 좁혀진 args 스키마에서 정상 응답(400 없음)하는지 | 재배포 뒤 QA case-04 재분석 |
| 문서 있는 analyze·assess 의 반복 수 | 같은 실행의 iteration |

## M3b-2 재작업 2 (보안 SEC-F-24, 사용자 "지금 고치기") — 2026-12-15

배포·SQL·Gemini 호출 없음.

| 파일 | 변경 |
|-----|-----|
| `supabase/functions/_shared/agent/documents.ts` | add_document 파일명: 원문 1,000 코드 포인트 초과는 마스킹 전에 `invalid_document`. 그다음 `stripControls` → `maskPii`(본문과 같은 정규화: NBSP·전각·폭 없는 문자·괄호 지역번호) → 줄바꿈은 공백 → trim → **마스킹 뒤** 1~200 코드 포인트 검사. RPC `p_filename`·응답 `document.filename` 에는 마스킹된 이름만 들어간다. mask_preview 는 응답 전에 `docs[].filename` 도 마스킹한다(재작업 이전에 저장된 원문 행 대비) |
| `…/tools/extract_document.ts`, `supabase/functions/agent-run/index.ts` | 읽기 경로(state.docs·PRD 문서 이름 목록·LLM 프롬프트·관찰 문구)도 파일명을 maskPii 한 값만 쓴다(옛 행 대비) |
| `supabase/tests/unit/documents_edge.test.mjs` | +3건: 변형 6종(일반·NBSP·전각·`(02)`·폭 없는 공백 주민번호·이메일) → 토큰으로 바뀌고 탐침 0. 마스킹 뒤 길이(203자 원문 → 196자 통과), 201자·1,001자 거부. mask_preview 가 옛 원문 파일명을 마스킹하는지 |

- **화면 표시 영향:** 파일명도 정규화된다(전각 → 반각, 연속 공백 1개). PII 가 없는 이름은 그대로다.
- **findings:** 파일명에서 탐지한 PII 는 `findings` 에 더하지 않는다. findings 는 본문 탐지 결과다.
- **누출 검사 SQL:** `m3b_pii_leak_check.sql` 55-57행이 `documents.filename` 에서 탐침 0건을 기대하는데, 이번 변경 뒤 새로 저장되는 행은 이 기대와 일치한다.
- **이미 저장된 행:** 보안 검토 중 저장된 원문 파일명 행(예: `SEC_010-…_고객명단.txt`)은 DB 에 그대로 남아 있다. 이 행 때문에 leak-check 는 FAIL 이 나온다. 그 작업을 하드 삭제해야 한다(`cleanup_test_data.sql` 20 또는 해당 작업 삭제). 소프트 삭제나 `delete_document` 로는 filename 이 남는다.
- **SEC-F-26**(add_document·mask_preview 호출 빈도 제한): 사용자 결정 "수용, M6 재검토". 코드 변경 없음.
- **실행 결과:** `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → 148건 중 148 통과, 0 실패. `build_prompts.mjs --check` → 최신. agent-run 은 타입을 지운 뒤 `node --check` 구문 통과(Deno 실행은 미실행).
- **재배포 대상:** `agent-run` 만. llm-proxy·마이그레이션 변경 없음.

## M3b-2 재작업 1·2 배포·실측 기록 (오케스트레이터, 2026-12-15)

- 재작업 1(F1~F5): 사용자 "재배포·재검증" → agent-run 재배포 "Deployed Functions.", 무인증 401, check(Gemini 0) 136 pass/0 fail/22 skip. QA 재검증 F1~F5 통과(03 보고서 "M3b-2 재작업 1 재검증"). 테스트 기대값 1줄(validate.test.mjs 115행 plan.v2) 오케스트레이터 수정.
- 재작업 2(SEC-F-24): 사용자 "지금 고치기"·"재배포·실측" → 단위 148/148, agent-run 재배포 "Deployed Functions.".
  - 실측(계정 B, Gemini 0): 파일명 5종(일반·NBSP 휴대폰, (02) 지역번호, 주민번호, 이메일) add_document 200, 응답·mask_preview·documents.filename 원문 0. 저장 이름 예: `명단_[전화번호].txt`, `주민_[주민번호].txt`. 이메일 형태 파일명 `x@example.test.txt`는 `.txt`까지 이메일 도메인으로 보아 `[이메일]`로 저장됨(확장자 손실, 정보 수준).
  - check(Gemini 0) 회귀 결과는 qa/m3b2_rw2_check.json.
- 재작업 횟수: M3b-2 2회(한도 소진).

## M3b-2 T32 사용자 정리 증빙 (오케스트레이터, 2026-12-15)
- 사용자 보고: cleanup_test_data.sql 18·21 미리보기(대상은 테스트 계정 작업만) → 20·22 삭제 완료, m3b_pii_leak_check.sql 전 행 ok=true, suspend_test_admin.sql 실행 완료.
- 오케스트레이터 확인(REST): 계정 B에서 `[SEC] M3b-2` 작업 0건, 남은 문서 1건은 QA 증빙 `[M3b-2 RW1]` case-04(마스킹본, M6 정리). 테스트 관리자 로그인 후 관리자 RPC 403 42501(정지 확인).
