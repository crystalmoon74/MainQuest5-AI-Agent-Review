---
name: supabase-backend
description: "Supabase 백엔드 작성 규칙: 디렉터리 구조, 마이그레이션, 테이블별 RLS 정책과 거부 테스트, Vault에 LLM API 키 저장, llm-proxy Provider 어댑터(Gemini 우선, Claude·OpenAI 확장), 레이트 리밋, 감사 로그, 로컬 실행·배포. supabase/ 아래 SQL이나 Edge Function을 작성·수정할 때 사용한다. 에이전트 루프 동작 규칙은 runtime-agent-loop 스킬을 함께 본다."
---

# Supabase 백엔드 작성 규칙

## 1. 디렉터리

```
supabase/
├── config.toml
├── migrations/              # YYYYMMDDHHMMSS_{설명}.sql, 추가만 한다
├── seed.sql                 # 부서 초기 데이터, 테스트 계정(로컬 전용)
├── tests/rls/*.sql          # RLS 거부·허용 테스트
└── functions/
    ├── agent-run/index.ts   # 에이전트 루프 (runtime-agent-loop)
    ├── llm-proxy/index.ts   # 활성 설정 조회 → 어댑터 호출 (내부 전용)
    ├── admin-llm/index.ts   # 관리자 LLM 설정 저장·연결 테스트
    └── _shared/
        ├── providers/{gemini,claude,openai}.ts   # 공통 인터페이스 generate(req): {text, tokens}
        ├── tools/*.ts       # 도구 7종
        ├── rules/grading.ts # C1~C8 합산, Hard-stop
        ├── prompts/         # prompt-engineer 소유
        └── schemas/         # prompt-engineer 소유
```

## 2. 테이블과 RLS (PRD §9)

모든 테이블은 `alter table ... enable row level security;`로 시작한다. 정책을 만들 때마다 `tests/rls/`에 "허용되어야 할 요청"과 "거부되어야 할 요청"을 하나씩 적는다.

| 테이블 | select | insert/update | 비고 |
|-------|--------|---------------|------|
| departments | 로그인 사용자 | admin | 가입 화면용으로 anon select 허용 여부는 active만 |
| profiles | 본인, admin | 본인(name, department만), admin(role, status) | role 자기 변경 금지 |
| projects / artifacts / runs / run_logs | owner, admin | owner (run_logs는 서비스 역할만 insert) | admin 열람 시 audit_logs 기록 |
| llm_settings | admin | admin (단, key 원문 컬럼 없음) | key는 Vault |
| audit_logs | admin | 서비스 역할만 insert, update/delete 정책 없음 | |

- `is_admin()` SQL 함수를 `security definer`로 만들어 정책에서 재사용한다. 정책마다 서브쿼리를 반복하면 실수로 빠뜨리기 쉽다.
- **새 테이블마다 service_role 권한을 명시한다.** 이 프로젝트(Supabase 클라우드)는 새 테이블에 service_role 기본 권한이 자동으로 붙지 않는다. Edge Function이 읽거나 쓰는 테이블은 필요한 컬럼·동작만 `grant ... to service_role`하고, 쓰지 않으면 "service_role 접근 없음"을 주석으로 남긴다. pgTAP에 `has_table_privilege`/`has_column_privilege` 단정을 함께 넣는다(M3a: profiles 권한 누락으로 llm-proxy 42501).
- **SQL 정규식 수량자는 255 이하.** Postgres는 `{m,n}`의 n이 255(RE_DUP_MAX)를 넘으면 실행 시 2201B 오류를 낸다. 길이 제한은 정규식 대신 `char_length(...) between a and b`로 쓴다(M3a: 키 검사 `{20,512}`). JS·PCRE에서는 맞는 문법이라 눈 검토로는 놓치기 쉽다.
- 가입 승인제(AUTH-02): `profiles.status = 'active'`가 아니면 projects 등 업무 테이블 정책이 모두 거부되게 한다. 화면에서 막는 것만으로는 API 직접 호출을 막지 못한다.

## 3. LLM 설정과 Vault (FR-LLM)

- (M3a 구현 기준) 관리자 RPC(`admin_create_llm_setting` 등, SECURITY DEFINER)가 `vault.create_secret()`으로 저장하고 `key_secret_id`·`key_hint`만 남긴다. 교체는 `update_secret` 대신 새 비밀 생성 → id 교체 → 옛 비밀 삭제. `llm_settings`는 테이블 직접 권한이 없고(관리자 포함) RPC로만 접근한다.
- 키 복호화는 service_role 전용 RPC `llm_claim_test` 한 곳뿐이고, Edge Function `llm-proxy`만 호출한다.
- `admin-llm`의 응답, 오류 메시지, 로그 어디에도 키 원문이 들어가지 않는지 확인한다. 연결 테스트 실패 메시지도 Provider 오류 본문을 그대로 돌려주지 말고 상태 코드와 요약만 준다(오류 본문에 키 일부가 섞이는 Provider가 있다).
- 배너용 공개 RPC `get_llm_notice()`가 `{active, tier}`만 돌려준다(anon 포함).
- Edge Function 실패 로그에는 처음부터 값 없이 진단 코드만 남긴다: `event`, PostgREST `error.code`(db_code), HTTP 상태, 키 출처 라벨. 키·토큰·사용자 id·요청 본문은 넣지 않는다. 코드가 없으면 클라우드에서 원인을 확정할 수 없다(M3a 재작업 2).

## 4. Provider 어댑터

```ts
interface LlmProvider {
  generate(req: {model: string; system: string; messages: Msg[]; jsonSchema?: object; maxTokens: number}):
    Promise<{text: string; tokens: {input: number; output: number}; raw_status: number}>;
}
```
- MVP는 `gemini.ts`만 실제 구현하고 나머지는 같은 인터페이스의 골격만 둔다.
- Gemini 키는 쿼리 문자열이 아니라 `x-goog-api-key` 헤더로 보낸다. URL에 키가 들어가면 접근 로그에 남는다.
- Provider 구조화 출력 스키마(`responseSchema`)는 최소로 둔다: 허용 목록 키만, 개수(`maxItems`)·범위(`minimum`/`maximum`)·`pattern` 같은 제약은 빼고 서버 검증기가 최종 검사한다. 복잡한 스키마는 Provider가 400으로 거부한다(M3b-1 재작업 1: 속성 40·객체 배열 6인 analyze 스키마 400, 속성 9인 plan 200).
- Provider 4xx는 처음부터 정제한 상세(`status`, 메시지 앞부분 — 키·URL·입력 조각 제거)를 진단 로그에 남긴다. 없으면 400의 원인을 추정으로만 다루게 된다.

## 5. 레이트 리밋 (LLM-07)

- 호출 전 `llm_usage(user_id, date, count)`를 원자적으로 증가시키고 사용자별 일일 한도를 넘으면 429와 한국어 안내 메시지를 돌려준다.
- 분당 한도(RPM)는 전체 기준으로 확인하고, 넘으면 짧게 대기 후 1회만 다시 시도한다.

## 6. 로컬 실행과 배포

이 개발 환경에는 Docker·Postgres·Deno가 없다. 실제 실행은 클라우드에서 한다.
- 마이그레이션: 사용자가 SQL Editor에 파일째 붙여 실행(파일은 단독 실행 가능하게). 적용 직후 오케스트레이터가 REST로 실제 호출해 확인한다. 쓰지 않은 SQL은 첫 실행이 곧 테스트다.
- Edge Function 배포: `npx --yes supabase@3.6.0 functions deploy {name} --remote=<project-ref> --use-api` (사용자가 자기 터미널에서 `login` 1회). CLI가 에이전트 실행을 감지하면 원격 변경에 확인을 요구한다 — **사용자가 승인한 배포 단계에서만 `--yes`를 붙인다.** 시크릿은 `secrets set NAME=... --remote=<ref> --yes`.
- 로그: `npx --yes supabase@3.6.0 logs --remote=<ref> --service postgres|functions --search <단어> --since 1h --output-format json` (읽기 전용, 출력에서 ref를 가린다). 서비스 이름은 CLI 버전에 따라 바뀐다(3.6.0에서 `edge_function` → `functions`). `LogsInputError`가 나면 `logs sources --remote=<ref>`로 이름을 확인한다.
- REST 검증 스크립트(`rls_check.mjs`) 규칙:
  - 실패 항목은 정리(소프트 삭제·설정 복구) **전에** 진단 필드(run_id, status, error_code, http_status, 오류 로그 요약)를 결과 JSON에 남긴다. 정리 뒤에는 테스트 계정이 RLS 때문에 그 행을 못 보고, 진단에 사용자 SQL 왕복이 든다(M3b-1 RUN-01).
  - 거부·버전 같은 기대값은 추정이 아니라 근거에서 끌어온다. 권한 거부는 플랫폼이 실제로 내는 코드 집합으로 단정한다(예: anon이 권한 없는 함수를 부르면 PostgREST가 함수를 숨겨 404 PGRST202, 토큰 있는 사용자는 403 42501) — 어느 값이 정상인지 근거를 주석에 적는다. 버전·상태 전이는 기존 규칙(예: 분석이 없으면 input을 같은 버전에서 갱신)에서 기대값을 만든다(M3b-2에서 기대값 오류 2건).
  - 사용자가 관리자 화면에서 만든 리소스(설정 등)를 찾을 때 표시 이름 정확 일치에 기대지 않는다. 모델명 등 구별 속성으로 찾고, 못 찾으면 SKIP 이유에 실제 후보(이름·속성, 비밀값 제외)를 출력한다. 사람은 이름을 다르게 적는다(M3b-1 AC-10 설정).
- 실행하지 못한 명령은 changes 파일에 "미실행"으로 적는다.
- `.env`, `supabase/.env.local`은 커밋하지 않는다. 예시는 `.env.example`에 자리표시자로만 둔다.
