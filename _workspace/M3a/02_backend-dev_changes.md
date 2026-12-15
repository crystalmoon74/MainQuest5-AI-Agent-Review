# M3a backend-dev 변경 기록 (T1~T4)

작성: backend-dev · 2026-12-14 · 범위: M3a-T1, T2, T3, T4. **T9~T11·T14(클라우드 적용·배포·실행)는 하지 않음** — 오케스트레이터+사용자 몫(아래 "T9", "T11" 절은 비워 둠).

> 실행 상태 요약
> - SQL(마이그레이션 2개·pgTAP 2개·스크립트 3개)은 **전부 미실행**(Postgres·Docker·SQL 파서 없음). 눈 검토와 `$$`·괄호 짝 기계 검사만 했다.
> - Edge Function TS는 **Deno·Supabase 런타임에서 미실행**. Node 24 `stripTypeScriptTypes`로 타입을 지운 뒤 `node --check` 구문 통과, 스크래치 모의 하네스(Deno·supabase-js·fetch 흉내)로 상태 코드 경로 20개 통과·키가 URL·로그·응답·기록 인자에 없음을 확인했다. 판정 근거가 아니다.
> - `rls_check.mjs`는 `node --check` 통과, 스크래치 모의 서버로 `phaseM3a`(활성 있음 43/43, 활성 없음 SKIP 6)·`phaseLimits`(3/3)의 코드 경로와 결과 문자열에 가짜 키가 없음만 확인했다. **실제 Supabase 대상 미실행.**
> - CLI: `npx --yes supabase@3.6.0 --version`, `functions deploy --help`, `login --help`, `secrets set --help`만 실행했다(스크래치 폴더, 배포·로그인 없음).

## 1. 변경 파일

| 파일 | 작업 | 내용 |
|-----|-----|-----|
| `supabase/migrations/20261214000600_llm_settings.sql` | T1 (신규) | `llm_settings` 테이블·제약·부분 유일 인덱스, RLS(정책 없음)·권한, before update 트리거, 감사 트리거, private 도우미 6개, 관리자 RPC 6개(#26~#31), `get_llm_notice`(#32), `llm_claim_test`·`llm_record_test`(#34) |
| `supabase/tests/rls/llm_settings.test.sql` | T1 (신규) | pgTAP 105개 단언 (미실행) |
| `supabase/migrations/20261214000700_project_limits.sql` | T2 (신규) | `projects_enforce_limits` before insert 트리거(200개·1분 30건), 인덱스 `projects_owner_created_idx` |
| `supabase/tests/rls/project_limits.test.sql` | T2 (신규) | pgTAP 16개 단언 (미실행) |
| `supabase/scripts/usage_top.sql` | T2 (신규) | 사용자별 작업 수·artifacts 바이트 상위 20 (읽기 전용) |
| `supabase/functions/_shared/llm/{types,index,gemini,claude,openai}.ts` | T3 (신규) | 어댑터 인터페이스·레지스트리·Gemini 실구현·Claude/OpenAI 자리 |
| `supabase/functions/_shared/{cors,auth}.ts` | T3 (신규) | CORS(`ALLOWED_ORIGINS`), 서비스 클라이언트·관리자 확인 |
| `supabase/functions/llm-proxy/index.ts` | T3 (신규) | 계약 #33 `action: 'test'` |
| `supabase/functions/README.md` | T3 (신규) | 구조·비밀값 규칙·CLI 배포(버전 고정)·대시보드 대안·상태 |
| `supabase/config.toml` | T3 (추가) | `[functions.llm-proxy] verify_jwt = true` |
| `supabase/tests/rest/rls_check.mjs` | T4 (수정) | M3a 43건, `limits` 하위 명령, `--llm-live`, `http()`가 `Date` 헤더 반환. M1·M2 85건 코드는 그대로 |
| `supabase/tests/rest/README.md` | T4 (수정) | M3a·limits 절, 표 행 추가 |
| `supabase/scripts/m3a_key_leak_check.sql` | T4 (신규) | 계약 #38 누출 검사 표 1개(12행) |
| `supabase/scripts/cleanup_test_data.sql` | T4 (추가) | 6)~10) 테스트 LLM 설정·고아 Vault 비밀·limits 작업 미리보기·삭제(주석) |
| `supabase/tests/rls/README.md` | T1·T2 (표 2행·상태 1줄 추가) | 작업표 소유 목록에는 없지만 pgTAP 파일 목록 문서라 같이 고쳤다(내용 추가만) |

M1·M2 마이그레이션(`…0100~0500`)은 고치지 않았다.

## 2. 작업별 요약

### T1 `llm_settings` + Vault + 감사 + RPC

- **테이블**: 계약 "llm_settings 컬럼" 그대로. 제약: 이름(앞뒤 공백 없음, 1~100자, `lower(name)` 유일), provider 3종, model 정규식, `stage_models`(객체, 키 analyze/assess/prd, 값 model 형식 — `jsonb_path_exists`로 check), tier, `key_hint` 4자, rpm 1~1000, 일일 1~1,000,000, 사용자별 1~일일, **활성이면 키 필수**, 지연 0~600000, `last_test_error` 허용 코드만. **활성 1개**: `unique index … ((true)) where is_active`.
- **권한**: `revoke all … from public, anon, authenticated`, service_role만 select/insert/update/delete. RLS enable + 정책 없음 → anon 401·authenticated(관리자 포함) 403 `42501`(AC-13).
- **before update 트리거**(invoker): id·created_at 변경 금지(`55000 llm_setting_immutable_column`), provider 변경 금지(`22023 invalid_provider`, SQL Editor 포함), 키(`key_secret_id`/`key_hint`) 변경 시 `last_test_*` null, `last_test_*`·`updated_*`만 바뀌면 `updated_at`·`updated_by` 유지(연결 테스트가 목록 순서를 흔들지 않게).
- **감사 트리거**(after, definer): create / update(바뀐 설정 칸 before·after) / key_rotate `{key_changed:true}` / activate `{previous_active_id}` / **deactivate `{}`** / delete `{name, provider, model, tier}`. `last_test_*`만 바뀐 update는 기록하지 않음. actor = `auth.uid()`(SQL Editor면 null). 키·`key_hint`·`key_secret_id`는 어디에도 넣지 않는다.
- **키 경로**: 키 원문은 #27·#29 인자로만 들어와 `vault.create_secret(key, 'llm_setting_<id>_<시각>', '…')` → 변수 null. 오류는 고정 토큰만(키 값을 `raise`·notice에 넣지 않음). 복호화는 `llm_claim_test`(service_role 전용) 한 곳.
- **RPC 반환 형태**(프런트 `oneRow` 분기용): #26 jsonb **배열**, #27~#30 jsonb **객체**(#26 행), #31 `{id}` 객체, #32 `{active, tier}` 객체, #34 claim 객체 / record void. 모든 행 객체는 `private.llm_setting_json()` 한 곳에서 만들며 `key_secret_id`·`key_hint`가 없다.
- **동시성**: 활성 지정·삭제는 같은 트랜잭션 advisory lock으로 직렬화(동시 활성화 때 부분 유일 인덱스 23505 방지). 연결 테스트 claim은 행 `for update` 후 10초 검사 → 동시 요청 2개 중 하나만 통과.

### T2 SEC-F-12 작업 수 상한

- `projects_enforce_limits()` before insert(definer, `search_path=''`): 소유자 단위 `pg_advisory_xact_lock` → 삭제되지 않은 작업 ≥ 200 → `54000 project_limit_reached`, 최근 60초 생성(삭제 포함) ≥ 30 → `54000 project_rate_limited`. 상한 값은 함수 첫 세 줄 상수. REST 생성(#15)·`duplicate_project`(#18)·서비스 역할·SQL Editor 모두 적용.
- 동시 insert 경합: 소유자 advisory lock 뒤 각 count 문장이 새 스냅샷을 보므로 동시 요청이 같은 개수를 보고 함께 통과하지 못한다.
- `usage_top.sql`: ① 사용자별 작업 수(상한 대비 %), 소프트 삭제 수, 24시간 생성 수 ② 사용자별 artifacts 저장량(TOAST 뒤 크기·JSON 텍스트 바이트·최대 payload). 두 select를 하나씩 골라 실행.
- `save_input` 바이트 상한(권장 ②)은 작업표 C15대로 문서화만.

### T3 Edge Function `llm-proxy` + 어댑터

- 흐름: CORS(허용 목록 밖 Origin → 403, Origin 없는 서버 요청은 통과) → OPTIONS 204 → POST 외 405 → `requireAdmin`(Bearer → `auth.getUser` → 서비스 클라이언트로 `profiles.role/status`, `user_metadata` 안 씀) → 본문 4KB 이하·`action:'test'`·uuid 검사 400 → `llm_claim_test` → 어댑터 → `llm_record_test` → 응답.
- Gemini: URL 고정 `…/v1beta/models/{encodeURIComponent(model)}:generateContent`, 헤더 `x-goog-api-key`, 본문 "ping"·`maxOutputTokens:16`, `redirect:'error'`, 15초 AbortController. 200 → 성공(본문 버림). 401/403 → invalid_key, 400 → 본문의 `details[].reason`이 `API_KEY_*`이거나 message에 "api key"면 invalid_key 아니면 provider_error(본문은 메모리 분류에만, 최대 32KB), 404 → model_not_found, 429 → rate_limited, 그 밖 → provider_error, 예외 → timeout/network.
- 로그: `{"fn":"llm-proxy","event":…,"setting_id":…,"provider":…,"ok":…,"error_code":…,"provider_status":…,"latency_ms":…}` 형태만. 예외는 이름만.
- 환경 변수: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`(없으면 기본 제공 `SUPABASE_SECRET_KEYS` JSON의 `default` — C12), `ALLOWED_ORIGINS`.
- supabase-js는 `npm:@supabase/supabase-js@2.120.0`(프런트 CSP와 같은 버전, `npm view`로 존재 확인).

### T4 검증 도구

- `rls_check.mjs check`: M1·M2 뒤에 `phaseM3a` 43건. 가짜 키 4개(`MQ5FAKEKEY-`+32자, 끝 4자리가 이름·모델·시각과 겹치지 않게 생성)는 `SECRETS`에 넣어 결과 파일에 섞이면 저장 중단. `finally`에서 `[rls_check M3a]` 설정 삭제·원래 활성 복구(`M3A-CLEANUP`). 상세 ID·순서는 `supabase/tests/rest/README.md` "M3a" 절.
- `rls_check.mjs limits`: 계정 B, 서버 `Date` 헤더 기준 최근 60초 생성이 있으면 최대 65초 대기 → 31회 생성 → F12-01·02 → 소프트 삭제(F12-03).
- 외부 호출: `check` 1회당 가짜 키 Gemini 호출 1회(우리 한도 소비 없음) + `--llm-live` 실제 호출 1회 → 계획(상한 8회) 안.
- `m3a_key_leak_check.sql`: 결과 표 1개 12행(llm_settings 행·audit detail·vault 암호문·pg_stat_statements에 접두어 0, 감사 detail에 키 칸 이름 0, Vault 복호화 일치 건수(값 출력 없음), 키 계열 컬럼 0, 고아 Vault 비밀 0, Vault 없는 설정 0, 남은 테스트 설정, 활성 1).
- `cleanup_test_data.sql` 6)~10).

## 3. API 계약 대비 차이

| # | 항목 | 계약 | 구현 | 이유 |
|---|-----|-----|-----|-----|
| D1 | #29 키 교체 | `vault.update_secret` | **새 비밀 생성 → `key_secret_id` 교체 → 옛 비밀 삭제** | 끝 4자리가 같은 키로 바꿔도 `key_secret_id`가 바뀌어 감사 트리거가 항상 `key_rotate`를 남긴다(트리거는 호출 쪽 협조에 기대지 않음). 옛 암호문이 Vault에 남지 않는다. 응답·오류 토큰은 계약과 같다 |
| D2 | #36 감사 action | create/update/key_rotate/activate/delete | + **`llm_setting.deactivate` `{}`** | 활성 해제를 SQL Editor로 단독 수행해도 기록되게. 활성 지정 RPC는 해제 1건 + 활성 1건을 남긴다. `previous_active_id`는 계약대로 |
| D3 | #28 인자 | provider 없음 | 선택 인자 **`p_provider`**(기본 null) 추가: 현재 값과 다르면 `22023 invalid_provider` / 그 밖 인자는 **null이면 현재 값 유지** | AC12-07 "provider 변경 시도"가 PostgREST `PGRST202`(함수 없음)가 아니라 토큰으로 거부되게. 프런트가 모든 칸을 보내도 동작 같음 |
| D4 | #27 기본값·키 정리 | 기본값 10/250/20 | 인자가 null이어도 기본값 적용, tier null → free. 키는 **앞뒤 공백·탭·줄바꿈을 떼고** 검사·저장, 형식은 ASCII 출력 문자(공백·제어문자 제외) 20~512자 | 붙여넣기 줄바꿈 오류 방지. 비ASCII 키는 실존하지 않아 형식 오류로 둔다 |
| D5 | `stage_models` | 키 3종, 값 model 형식 | 값이 null·빈 문자열이면 **빼고 저장** | 프런트 접이식 3칸을 비워 보내도 오류가 나지 않게 |
| D6 | 이름 유일 | 유일 | **대소문자 무시 유일**(`lower(name)`) | 목록에서 구별이 어려운 이름 방지 |
| D7 | #33 오류 | 400/401/403/404/405/429/500 | + **409 `no_key`**(키 없는 설정, 정상 경로에서는 안 생김), 허용 출처 밖 Origin → **403 `forbidden`**(ACAO 없음) | 방어 경로. 프런트 표에 `no_key` 문구가 이미 있다 |
| D8 | #34 throttle | `55000 test_throttled` | 같음 + DETAIL `retry_after=<초>` → 함수가 `retry_after` 본문·`Retry-After` 헤더로 변환 | 남은 초 안내 |
| D9 | `llm_record_test` | - | 허용 외 `p_error` → `provider_error`, 지연 0~600000 고정, 없는 id → `P0002` | 자유 문자열 저장 금지 |
| D10 | 배포 명령 | `functions deploy … --project-ref <ref> --use-api` | CLI 3.6.0은 **`--remote=<project-ref>`** | `functions deploy --help` 확인 결과(3.x 플래그). `--use-api`는 그대로 있음 |

예상 HTTP 상태(PostgREST 매핑, T9·T11에서 확인): `22023` → 400, `23505` → 409, `P0002` → 500(M2 T9 확인값), `55000` → 500, `54000` → 500(미확인), `42501` → 401(anon)/403. 프런트·rls_check는 HTTP 상태가 아니라 `code`+`message` 토큰으로 판정한다.

## 4. 프런트 요청 반영 (`_workspace/M3a/02_frontend-dev_changes.md` §5)

| 요청 | 반영 | 근거 |
|-----|-----|-----|
| 1. RPC 오류 `message`=토큰, 이름 중복은 `duplicate_name` 토큰 | **반영(처음부터)** | 모든 RPC가 `raise exception '<토큰>' using errcode=…`. 이름 중복은 사전 검사 + insert/update의 `unique_violation`을 잡아 `23505 duplicate_name`으로 다시 냄. 활성 부분 인덱스 위반은 advisory lock으로 RPC 경로에서는 생기지 않음 |
| 2. #26에 `key_secret_id`·`key_hint` 없음 | **반영** | 응답 행은 `private.llm_setting_json()`만 만들며 `key_masked`만 포함. rls_check M3A-00·AC12-01·02, pgTAP에서 검사 |
| 3. #32 활성 없음 `{active:false, tier:null}`, active면 tier 있음 | **반영** | tier는 not null 컬럼 |
| 4. #33 `{error}` 본문, 429 `retry_after`(정수), 4xx·5xx에도 CORS, Allow-Headers 4종 | **반영** | 모든 응답에 `cors.headers` 부착(OPTIONS 포함). Allow-Headers: `authorization, x-client-info, apikey, content-type` + `x-supabase-client-*` 4종. 예외: 허용 목록 밖 Origin의 403은 ACAO를 붙이지 않는다(의도) |
| 5. `p_api_key`, `p_stage_models: {}` | **반영** | 인자 이름 같음, `{}` 허용 |
| 6. 반환 형태 기록 | **반영** | §2 T1 "RPC 반환 형태". 실제 응답은 T9에서 확인 |

## 5. 사용자 단계 순서 (U1~U14, 작업표 체크리스트에 맞춤)

`<project-ref>`는 오케스트레이터가 채운다. 키·토큰·비밀번호는 채팅·파일에 붙이지 않는다.

| # | 수행자 | 단계 |
|---|------|-----|
| U1 | 사용자 (SQL Editor) | `select extname, extversion from pg_extension where extname = 'supabase_vault';` → 1행. 없으면 Database → Extensions에서 `supabase_vault` 켜기 (0600 파일 첫 블록도 없으면 안내 오류로 멈춘다) |
| U2 | 사용자 (SQL Editor) | `supabase/migrations/20261214000600_llm_settings.sql` 전체 실행 → `…0700_project_limits.sql` 전체 실행 → `select count(*) from information_schema.tables where table_name='llm_settings';` = 1 |
| U3 | 사용자 (대시보드) | Advisors → Security Advisor. 예상 새 항목: `llm_settings` "RLS enabled, no policy"(의도), authenticated가 실행 가능한 definer 함수(관리자 RPC 6개), anon이 실행 가능한 definer 함수(`get_llm_notice`, 의도). 그 밖 새 경고가 있으면 보고 |
| U4 | 사용자 (자기 터미널) | `npx --yes supabase@3.6.0 login` (브라우저 인증) |
| U5 | 오케스트레이터 (프로젝트 루트) | `npx --yes supabase@3.6.0 functions deploy llm-proxy --remote=<project-ref> --use-api` → 출력에서 배포 함수 줄 기록. 실패 시 대안: 대시보드 Edge Functions → Via Editor에 `llm-proxy/index.ts` + `_shared/cors.ts`, `_shared/auth.ts`, `_shared/llm/*.ts` 5개를 같은 경로 구조로 붙여넣기(사용자), "Enforce JWT verification" 켜기 |
| U6 | 사용자 또는 오케스트레이터 | `ALLOWED_ORIGINS` = `http://localhost:5173,http://127.0.0.1:5173` (대시보드 Edge Functions → Secrets, 또는 `npx --yes supabase@3.6.0 secrets set ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173 --remote=<project-ref>`). 스모크(오케스트레이터): `supabase/functions/README.md` 4번의 `curl` 2줄 → `401`, `204` |
| U6b | 사용자 (SQL Editor) | `supabase/scripts/m2_fixture_artifacts.sql` 1회 → 마지막 select에 fixture 3개 STEP 2 `current` |
| U7 | 사용자 | 본인 이메일로 앱 가입(pending) → `supabase/scripts/bootstrap_admin.sql`의 `v_email` 교체 후 실행 → 본인 `admin/active` 확인 |
| U8 | 사용자 (앱) | 본인 관리자로 로그인 → `#/admin/llm` → 설정 생성(Gemini, free, AI Studio에서 확인한 한도) + 키 입력(AI Studio에서 직접 복사) → 목록에 `••••xxxx` 보임 |
| U9 | 사용자 (앱) | 연결 테스트 1회 → "성공 · N ms" → 활성으로 지정 → 작업 목록에서 배너 확인 (**Gemini 실제 호출 1회**) |
| U10 | 사용자 (SQL Editor) | `supabase/scripts/resume_test_admin.sql` → 테스트 관리자 `active` |
| U11 | 오케스트레이터 | `node supabase/tests/rest/rls_check.mjs check --llm-live --out _workspace/M3a/qa/rls_check_result.json` (M1·M2 85 + M3a 43 = 128건 예상, skipped 0, **Gemini 실제 호출 1회**) → 1분 뒤 `node supabase/tests/rest/rls_check.mjs limits --out _workspace/M3a/qa/limits_result.json` (3건 + 로그인 1) → 각 종료 코드 0. 테스트 관리자는 T14까지 active 유지 |
| U12 | 사용자 (SQL Editor) | `supabase/scripts/m3a_key_leak_check.sql` 전체 실행 → `ok` 모두 true, 5번(실제 AIza) ≥ 1, 6·10번은 QA 정리 뒤 0 |
| U13 | 사용자 (대시보드 Logs) | Edge Functions(llm-proxy)·Postgres 로그에서 `MQ5FAKEKEY`, `AIza` 검색 → 0건 (검색 기간 명시) |
| U14 | 사용자 (SQL Editor) | 실제 설정 활성 확인 `select public.get_llm_notice();` → `{"active": true, "tier": "free"}` → `supabase/scripts/suspend_test_admin.sql` → 테스트 관리자 `suspended` |

## 6. 미실행·미검증 항목

| 항목 | 상태 | 확인 시점·방법 |
|-----|-----|-----|
| 마이그레이션 0600·0700 적용 | 미실행 | U2. 특히 볼 곳: `jsonb_path_exists` check 제약의 jsonpath(`like_regex`) 문법, `vault.create_secret`/`delete from vault.secrets`/`vault.decrypted_secrets`를 `postgres` 소유 definer 함수에서 쓸 권한, `private.llm_setting_json(public.llm_settings)` 행 인자 호출 |
| pgTAP `llm_settings.test.sql`(105), `project_limits.test.sql`(16) | 미실행 | 선택(SQL Editor 수동, `tests/rls/README.md`). `set local role service_role` 전환과 임시 테이블 권한은 실제 확인 필요 |
| `llm-proxy` 배포·Deno 실행 | 미실행 | U5·U6·U11. 볼 곳: `npm:` 지정자 `--use-api` 번들링, `verify_jwt=true`에서 사용자 토큰 통과 여부(C11), `SUPABASE_SERVICE_ROLE_KEY` 존재 여부(C12) |
| Gemini 실제 응답 분류 | 미확인 | U9(실제 키 200), U11 AC12-03(가짜 키 → 400 `API_KEY_INVALID` → `invalid_key` 기대). 다르게 분류되면 `gemini.ts` 매핑만 고친다 |
| PostgREST HTTP 매핑(`23505`→409, `54000`→500) | 미확인 | U11 결과 `actual.status` |
| `rls_check.mjs` M3a·limits 실제 대상 | 미실행 | U11. 모의 서버 결과는 코드 경로 확인용 |
| `m3a_key_leak_check.sql`·`cleanup_test_data.sql` 추가분·`usage_top.sql` | 미실행 | U12 / 필요 시 |
| Postgres 로그에 키가 남지 않음 | 설계상 근거만 | PostgREST는 RPC 인자를 바인딩 파라미터로 보내고, 오류 로그 파라미터 출력은 기본 꺼짐(`log_parameter_max_length_on_error=0`). U13에서 로그 검색으로 확인 |

### 잔여 위험 (보안 검토 참고)

- 키 교체(#29)는 `last_test_at`을 초기화하므로 관리자는 교체 직후 10초 간격과 상관없이 다시 시험할 수 있다(관리자 전용, C7 범위).
- `llm_claim_test`와 `llm_record_test` 사이에 키가 교체되면 옛 키의 시험 결과가 새 키 행에 기록될 수 있다(드문 경합, 결과 표시만 영향).
- `llm_claim_test` 응답(키 원문)은 PostgREST → Edge Function 구간(Supabase 내부 HTTPS)을 지난다. 서비스 역할만 호출할 수 있다.
- `limits` 1회당 `project.delete` 감사 30건이 남는다(변경 금지 테이블).

## T9. 클라우드 적용·배포 결과 (오케스트레이터+사용자 기록)

| 단계 | 결과 (2026-12-14) |
|-----|-----|
| U1 Vault 확장 | 사용자 확인 완료 보고 |
| U2 마이그레이션 0600·0700 | 사용자 SQL Editor 적용, 오류 없음 보고 |
| U3 Security Advisor | 사용자 확인 완료 보고(새 예상 외 경고 보고 없음) |
| U4 CLI 로그인 | 사용자 터미널에서 완료 (종료 코드 0) |
| U5 배포 | 오케스트레이터: `supabase@3.6.0 functions deploy llm-proxy --remote=<ref> --use-api` — 1차는 CLI의 에이전트 모드 확인 요구(HostedMutationConsentRequiredError)로 변경 없음 → 사용자 승인된 단계이므로 `--yes` 추가 재실행 → "Deployed Functions." 자산 8개 업로드 |
| U6 ALLOWED_ORIGINS | 오케스트레이터 `secrets set` 완료 (localhost:5173, 127.0.0.1:5173) |
| U6 스모크 | OPTIONS 204 + ACAO `http://localhost:5173`; POST 무인증 401 `unauthorized`; anon 키를 Bearer로 401; `get_llm_notice` anon 200 `{"tier": null, "active": false}` |


## T11. REST 검증 결과 (오케스트레이터 기록)

(비어 있음)

## 재작업 1 (정규식 반복 상한)

**증상**: 관리자 LLM 설정 생성 실패. REST 재현(가짜 키) `admin_create_llm_setting` → 400 `{"code":"2201B","message":"invalid regular expression: invalid repetition count(s)"}`. 같은 함수를 쓰는 `admin_rotate_llm_key`(#29)도 같은 오류가 난다.

**원인**: `private.llm_clean_api_key`의 `'^[!-~]{20,512}$'`. Postgres 정규식(Spencer ARE)의 반복 횟수 상한은 255(`RE_DUP_MAX`)이고, 512는 컴파일 단계에서 2201B로 거부된다. 키 값과 무관하게 함수가 호출될 때마다 실패한다(null 입력 제외).

**수정 파일**

| 파일 | 변경 |
|-----|-----|
| `supabase/migrations/20261214000800_llm_key_regex_fix.sql` (신규) | `private.llm_clean_api_key(text)` 재정의 + 기존 revoke 유지 |
| `supabase/migrations/20261214000600_llm_settings.sql` | 같은 함수 본문을 동일 형태로 수정 + 함수 위 주석 1줄 ("2026-12-14 20261214000800 에서 수정"). 이미 클라우드에 적용된 파일이지만 새 환경 재발 방지를 위해 지시에 따라 수정 |
| `supabase/tests/rls/llm_settings.test.sql` | 512·513 경계 단정이 없어 2개 추가(`private.llm_clean_api_key` 직접 호출, postgres 역할 구간). `no_plan()`이라 계획 수 변경 없음. 설정 행을 만들지 않아 뒤쪽 감사·목록 개수 단정에 영향 없음 |

**적용 SQL** (SQL Editor에 `20261214000800_llm_key_regex_fix.sql` 파일 전체 붙여넣기, 재실행 안전):

```sql
create or replace function private.llm_clean_api_key(p text)
returns text language sql immutable set search_path = ''
as $$
  select case
           when p is null then null
           when btrim(p, E' \t\r\n') ~ '^[!-~]+$'
                and char_length(btrim(p, E' \t\r\n')) between 20 and 512 then btrim(p, E' \t\r\n')
           else null
         end;
$$;
revoke execute on function private.llm_clean_api_key(text) from public, anon, authenticated;
```

의미는 이전 의도와 같다: 앞뒤 공백·탭·CR·LF 제거 후 인쇄 가능 ASCII(`!`~`~`, 공백 제외)만, 길이 20~512. 시그니처·immutable·search_path·권한 동일.

**같은 유형 grep 결과**: `supabase/` 전체에서 `\{\d*,?\d{3,}\}`, `\{\d{3,},?\d*\}` 검색. SQL·pgTAP에는 수정한 0600:372 한 곳뿐이었다(수정 후 0건). 그 밖의 일치는 `supabase/functions/_shared/auth.ts:53`의 `{10,4096}` 하나인데, JavaScript(V8) 정규식이라 255 상한이 없어 해당 없음. 0600의 다른 반복(`{0,99}` 등)은 상한 이내.

**검증 상태**: 미실행. 이 환경에 psql·supabase CLI·Docker가 없다. 확인 방법: (1) 클라우드 SQL Editor에서 0800 적용 → (2) `select private.llm_clean_api_key(repeat('A',512)) is not null, private.llm_clean_api_key(repeat('A',513)) is null, private.llm_clean_api_key('short') is null;` 가 `true,true,true` → (3) 관리자 화면/REST로 설정 생성 재시도 → (4) 가능하면 `llm_settings.test.sql` 전체 실행.

**모의 검사에서 못 잡은 이유**: 이 함수는 Postgres 없이 눈으로만 검토했고, REST 모의 서버·정적 검사는 SQL 정규식을 실제 Postgres 엔진으로 컴파일하지 않는다. `{20,512}`는 JS·PCRE 등에서는 유효한 문법이라 눈 검토로는 Postgres 고유 상한(255)을 알아채기 어려웠다. pgTAP에도 키 길이 경계 단정이 없어(짧은 키·공백 키만) 실행했더라도 생성 성공 단정에서 처음 드러났을 것이다.

**재발 방지 제안**: SQL 정규식 수량자 `{m,n}`에서 n>255를 금지하는 grep 검사(`\{\d*,?\d{3,}\}` on `supabase/**/*.sql`)를 QA 정적 점검 목록에 추가하고, 길이 제한은 정규식 대신 `char_length`로 쓴다.

### 재작업 1 클라우드 확인 (오케스트레이터, 2026-12-14)
- 사용자 U8 시도 중 화면 일반 오류 → 테스트 관리자 resume(U10 선행) → REST 재현: `admin_create_llm_setting` 400 `2201B invalid regular expression: invalid repetition count(s)`
- 사용자 0800 적용 → 같은 호출(가짜 키) 200, 응답에 `key_masked: ••••0000`만, `key_secret_id`·`key_hint`·원문 없음 → 확인용 설정 삭제 200 → 목록 `[]`

## 재작업 2 (서비스 키 선택)

**증상**: 관리자 화면 연결 테스트 → `llm-proxy` 500 `{"error":"internal"}`. 가짜 키 설정으로 REST 재현도 동일.

**근거**: `supabase logs --remote`에 `{"fn":"llm-proxy","event":"auth_lookup_failed"}`만 반복 → `_shared/auth.ts` `requireAdmin`의 `getUser`는 통과, 서비스 클라이언트의 `profiles` select가 error. 프로젝트는 새 API 키 체계(`sb_publishable_…`)인데 `serviceKey()`가 레거시 `SUPABASE_SERVICE_ROLE_KEY`(JWT)를 먼저 골랐다. 레거시 키가 비활성화된 프로젝트에서는 PostgREST가 이 키를 거부한다고 추정(확정은 아래 진단 로그로). `profiles`의 service_role 권한은 M1에서 revoke하지 않았으므로 권한 문제는 아닐 가능성이 높다.

**수정** (응답 형태·계약 변경 없음):
- `supabase/functions/_shared/auth.ts`
  - `serviceKey()` 우선순위: `SUPABASE_SECRET_KEYS`(JSON, `default` 우선, 없으면 첫 비어 있지 않은 문자열) → 레거시 `SUPABASE_SERVICE_ROLE_KEY`. 파싱 실패 시 레거시로 내려감. 둘 다 없으면 `ConfigError('service_key_missing')`(기존과 동일).
  - 가정(코드 주석에 기록): 호스팅 Edge Function 런타임이 새 키 체계 프로젝트에 `SUPABASE_SECRET_KEYS`를 `{"default":"sb_secret_..."}` 형태로 기본 주입한다. 이번 작업에서 현재 공식 문서를 확인하지 못했다.
  - `serviceKeySource()` 추가: 키 출처 라벨 `'secret_keys' | 'legacy' | null`만 반환(값 아님).
  - `AdminCheck` 실패 형에 선택 필드 `diag: { db_code, http_status }` 추가(로그 전용, 응답에 넣지 않음). `profiles` select 실패 시 PostgREST `error.code`와 HTTP status만 담는다.
- `supabase/functions/llm-proxy/index.ts`
  - `auth_lookup_failed` 로그에 `db_code`, `http_status`, `key_source` 추가.
  - `claim_failed`, `record_failed`에 `http_status`, `key_source` 추가. `unhandled`에 `key_source` 추가.
  - 키 값·토큰·사용자 id는 어떤 로그에도 없다(기존 `setting_id`만 유지).

**확인**: `node:module.stripTypeScriptTypes`로 타입 제거 후 `node --check` 두 파일 통과. Deno 타입 검사·실행은 하지 않음.

**미검증**:
- 실제 런타임의 `SUPABASE_SECRET_KEYS` 존재·형태(가정). 재배포 후 실패 로그의 `key_source`가 `legacy`로 나오면 이 변수가 주입되지 않은 것이다 → 대시보드에서 레거시 키 재활성화 또는 별도 대안 필요.
- supabase-js 2.120.0이 `sb_secret_…` 키(JWT 아님)를 `apikey`/`Authorization` 헤더로 보낼 때 게이트웨이가 서비스 역할로 인식하는지. 재배포 후 같은 500이 나오면 `auth_lookup_failed`의 `db_code`/`http_status`/`key_source`로 판단한다(예: 401 + `secret_keys` → 키 전달 방식 문제, 42501 → 권한 문제).
- 정황상 의문점: 레거시 키가 비활성이라면 `getUser`도 실패했어야 할 수 있다. Auth 서버와 PostgREST의 키 검증 차이로 보이나 확인하지 못했다. 진단 로그로 원인을 확정할 것.
- 마이그레이션 변경 없음.

**재배포 명령** (오케스트레이터 실행):
```
npx --yes supabase@3.6.0 functions deploy llm-proxy --remote=<project-ref> --use-api --yes
```
배포 후 확인: 연결 테스트(가짜 키) → 200 `{ ok:false, error_code:'invalid_key', ... }` 기대. 실패하면 `supabase logs --remote`에서 `auth_lookup_failed`의 `db_code`·`http_status`·`key_source` 확인.

### 재작업 2 클라우드 확인 (오케스트레이터, 2026-12-14)
- 재배포 "Deployed Functions." → 가짜 키 설정 연결 테스트 여전히 500 `internal` (확인용 설정 삭제 200)
- 진단 로그: `auth_lookup_failed` `db_code:"42501"`, `http_status:403`, `key_source:"secret_keys"` → **키 선택은 정상, 원인은 service_role에 `public.profiles` SELECT 권한 없음**. M2(artifacts)·M3a(llm_settings)는 service_role에 명시 grant가 있으나 M1 profiles에는 없음(이 프로젝트는 새 테이블에 service_role 기본 권한이 자동으로 붙지 않는 것으로 보임)
- 재작업 2는 원인 진단에 기여(로그 필드). 실제 수정은 profiles grant 필요 → 재작업 한도(2회) 도달로 사용자 결정 요청

## 재작업 3 (service_role profiles 권한)

**원인**: `_shared/auth.ts` `requireAdmin`이 서비스 클라이언트로 `profiles.select('role,status').eq('user_id', …)`를 호출할 때 PostgREST가 `42501`(HTTP 403)을 돌려준다. M1 `20261214000100_auth_core.sql`은 profiles에 anon·authenticated 권한만 다뤘고 service_role에는 grant가 없다. M2 artifacts(`20261214000400` 349행)·M3a llm_settings(`20261214000600` 108행)는 service_role에 명시 grant가 있어 동작한다. 이 클라우드 프로젝트는 public 새 테이블에 service_role 기본 권한이 자동으로 붙지 않는 것으로 보인다(로컬 `supabase start` 기본값과 다를 수 있음).

**근거**: 재작업 2 진단 로그 `auth_lookup_failed` `db_code:"42501"`, `http_status:403`, `key_source:"secret_keys"` (키 선택은 정상, `getUser`는 통과 → 권한 문제로 확정).

**수정**
| 파일 | 내용 |
| --- | --- |
| `supabase/migrations/20261214000900_service_role_profiles_grant.sql` (신규) | `grant select (user_id, role, status) on table public.profiles to service_role;` 한 줄. 멱등(재실행해도 오류·변화 없음). SQL Editor에 파일째 실행 |
| `supabase/tests/rls/llm_settings.test.sql` | `finish()` 직전에 단정 1개 추가: service_role의 `user_id`·`role`·`status` 컬럼 SELECT 가능 (`has_column_privilege`). **미실행** |

- 컬럼 단위를 고른 이유: 현재 서비스 역할로 profiles를 읽는 코드는 `requireAdmin` 한 곳뿐이고 조회 컬럼(role, status)과 필터 컬럼(user_id, WHERE에도 SELECT 권한 필요)만 쓴다. `email`·`name`·`department_id` 같은 개인정보 컬럼은 서비스 키로도 읽히지 않게 둔다. 이후 다른 컬럼이 필요하면 새 마이그레이션으로 추가한다.
- 쓰기 권한·RLS 정책은 추가하지 않는다(service_role은 BYPASSRLS).
- Edge Function 코드 변경 없음, 재배포 불필요(권한만 바뀜). pgTAP에 `email` 불가 단정은 넣지 않았다: 로컬 기본 권한에 따라 환경마다 결과가 달라지기 때문.

**확인 SQL** (적용 후 SQL Editor, 앞 3개 true 기대. 4번째는 클라우드에서 false 기대):
```sql
select has_column_privilege('service_role', 'public.profiles', 'user_id', 'select') as user_id_ok,
       has_column_privilege('service_role', 'public.profiles', 'role',    'select') as role_ok,
       has_column_privilege('service_role', 'public.profiles', 'status',  'select') as status_ok,
       has_column_privilege('service_role', 'public.profiles', 'email',   'select') as email_exposed;
```
그다음 가짜 키 설정 연결 테스트 → 200 `{ ok:false, error_code:'invalid_key', … }` 기대. 여전히 500이면 로그의 `db_code`를 다시 본다.

**M3b에서 필요할 grant 후보 (지금은 grant하지 않음)** — PRD §6(`agent-run` 루프·`run_logs` 기록, §6.1 `runs.state`), §7 구성(agent-run·llm-proxy가 Postgres 접근)과 M3a 작업표 "M3b로 미룸"(runs·run_logs, agent-run, 한도 적용, LLM-10) 기준:
| 테이블 | 예상 service_role 접근 | 후보 권한 | 비고 |
| --- | --- | --- | --- |
| `projects` (M1) | agent-run이 실행 대상 작업의 소유자·삭제 여부 확인, 상태 갱신 가능성 | `select` (필요 컬럼 단위), 상태 갱신을 함수에서 직접 하면 `update(<컬럼>)` | 상태 갱신이 `recompute_project_status()` RPC 경유면 select만 |
| `artifacts` (M2) | 산출물 읽기·저장 | 이미 select/insert/update/delete 있음 | 추가 불필요 |
| `audit_logs` (M1) | 실행 시작·실패 감사를 Edge Function에서 직접 insert할 경우 | `insert` | definer RPC로 기록하면 불필요. 감사 변조 방지상 RPC 경유 권장 |
| `departments` (M1) | 현재 계획상 접근 없음 | 없음 | 부서별 통계는 M4 관리자 화면(authenticated) |
| `profiles` (M1) | 재작업 3 컬럼(user_id, role, status)으로 충분할 것으로 예상 | 필요 시 컬럼 추가 | |
| `runs`·`run_logs` (M3b 신규) | agent-run이 생성·기록 | 각 마이그레이션에서 명시 grant | 아래 재발 방지 참고 |

**재발 방지 제안**
- 새 테이블 마이그레이션 템플릿(supabase-backend 스킬)에 "권한 블록" 고정 항목 추가: `revoke all … from anon, authenticated` 다음 줄에 **service_role grant 필요 여부를 반드시 명시**(필요하면 최소 권한 grant, 불필요하면 `-- service_role: 접근 없음` 주석). 이 프로젝트는 기본 권한이 자동으로 붙지 않는다고 가정한다.
- Edge Function이 새로 `.from('<table>')`을 쓰면 changes 파일에 "service_role 필요 권한" 표를 두고, pgTAP에 `has_table_privilege`/`has_column_privilege` 허용 단정을 같이 추가한다.
- 로컬 `supabase start`는 기본 권한이 달라 이 결함을 못 잡을 수 있으므로, 클라우드 적용 직후 확인 SQL(위와 같은 has_*_privilege)을 T9류 단계 체크리스트에 넣는다.

**미실행**: 마이그레이션·pgTAP 모두 실행하지 않았다(로컬 Supabase·클라우드 접근 없음). 클라우드 적용은 오케스트레이터+사용자가 SQL Editor로 한다.

### 재작업 3 클라우드 확인 (오케스트레이터, 2026-12-14)
- 사용자 0900 적용 → 가짜 키 설정 연결 테스트 **200 `{ok:false, error_code:"invalid_key", latency_ms:180}`**, 설정 행에 `last_test_ok=false, last_test_error=invalid_key` 기록 → 확인용 설정 삭제 200
- 전체 경로(관리자 확인 → claim(Vault 복호화) → Gemini 호출 → 분류 → record) 동작 확인. Gemini 가짜 키 거부는 쿼터 소모 없음

## T11. REST 검증 결과 (오케스트레이터 기록)

1차 (2026-12-14): `rls_check check --llm-live` → 종료 코드 0, **total 128 / passed 122 / failed 0 / skipped 6**. 결과 `_workspace/M3a/qa/rls_check_result.json`
- SKIP 6건(AC12-06, AC16-02·03, LLM06-01~03) 사유: "활성 설정 없음". 실제 설정은 `last_test_ok=true`(연결 테스트 성공)이나 `is_active=false`, `get_llm_notice` = `{active:false}`. 감사 로그에 `llm_setting.activate` 기록 0건 → 활성 지정이 실제로 일어나지 않음. 사용자 확인 요청
- Gemini 실제 호출: 이 실행에서는 0회(AC12-06 SKIP). 가짜 키 호출은 쿼터 무관

2차 (사용자 활성 지정 후): `get_llm_notice` = `{tier:"free", active:true}` → `rls_check check --llm-live` 종료 코드 0, **128/128 통과, skipped 0** (AC12-06 실제 Gemini 연결 성공, AC16-02·03 paid 전환·원래 설정 복구, LLM06-01~03). 실행 후 활성 설정 복구 확인.
`rls_check limits` (1분 대기 후) 종료 코드 0, **4/4 통과** (SEC-F-12: 31번째 생성 거부, 상한 도달 뒤 복제 거부, 생성분 30개 소프트 삭제). 실행 후 `get_llm_notice` = `{free, active:true}` 유지.
Gemini 실제 호출 누계: 사용자 연결 테스트(성공 1 + 이전 실패 시도들은 함수 500으로 Gemini 미도달) + AC12-06 1회 → 계획 상한(8회) 안.
M2 fixture: check 2회로 2개 소비 → 1개 남음(UI QA용).

## T14 사전 (오케스트레이터, 2026-12-14 09:53Z)
- U13 일부: CLI `logs --service postgres|edge_function --search AIza|MQ5FAKEKEY --since 3h` → 4조합 모두 0건(event_message 검색 기준). parsed.context 전수 검색은 로그 API SQL 샌드박스 제약으로 실패 → 보안 검토(SEC-F-15)의 재현 1건(가짜 키, 09:45:45Z)은 event_message 검색에 안 잡히는 필드에 있음. 사용자 대시보드 확인 필요
- 보안 보고서의 "10:30Z까지 전수 검사" 표기는 실제 시각(09:53Z)과 맞지 않음 → 검토 범위를 "검토 실행 시점까지"로 해석
- T14 사용자 완료 보고 (2026-12-14): ①브라우저 비밀번호 저장 확인·정리 ②m3a_key_leak_check.sql ok 전부 확인 ③0900 권한 확인(user_id·role·status true, email false) ④get_llm_notice free·active 확인 후 suspend_test_admin.sql 실행. 오케스트레이터는 결과값을 직접 보지 않음(사용자 보고 기준)
