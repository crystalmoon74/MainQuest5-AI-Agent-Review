# M3a 보안 검토 (변경분) — M3a-T13

- 검토일: 2026-12-14 / 검토자: security-reviewer
- 범위: `supabase/migrations/20261214000600~0900`, `supabase/functions/**`(llm-proxy, `_shared/auth.ts`·`cors.ts`·`llm/*`), `supabase/config.toml`, `supabase/scripts/m3a_key_leak_check.sql`·`usage_top.sql`·`cleanup_test_data.sql`, `web/**`(index.html CSP, main.js, router.js, api.js, admin/*, components/banner.js·topbar.js), 재작업 1~3, T9·T11 기록
- 방법: 코드 정독(관점 A~F) + 클라우드 실측(테스트 계정 admin·a·b·pending, 스크래치 스크립트 `fetch`) + `npx --yes supabase@3.6.0 logs --remote=<ref>`(읽기 전용) 로그 전수 검사
- 지킨 제약: 실제 활성 설정("Gemini API")은 조회만 했다(수정·교체·삭제·활성 전환·연결 테스트 0회). **실제 Gemini 호출 0회**. 가짜 키 설정 `[SEC] M3a conc` 1개(`MQ5FAKEKEY-`+무작위 32자, tier=paid, 비활성)를 만들어 쓰고 삭제했다 → 목록은 실제 설정 1개만, `get_llm_notice` = `{tier:free, active:true}` 확인. 가짜 키 Gemini 호출 1회(동시성 시험 중 통과한 1건, Google이 400으로 거부 → 쿼터 무관). `rls_check.mjs` 실행 안 함. 비밀번호는 `.env`에서 읽어 입력만 했고 출력하지 않았다. 계정 A의 `user_metadata.role`을 시험용으로 `admin`으로 바꿨다가 `null`로 되돌렸다(확인 E8f).
- 적대적 검증: 같은 유형의 별도 인스턴스 검증은 실시하지 않았다. 각 항목에 자체 반박 시도와 그 결과를 적었고, 반박에 실패한 것만 "발견"에 올렸다.

## 요약: 높음 0 · 중간 0 · 낮음 3 · 정보 3 — 모두 신규. 이월 SEC-F-12 조치 완료(잔여 1), SEC-F-04 부분 조치

| ID | 심각도 | 제목 | 담당 | 시점 제안 |
|----|-----|-----|-----|-----|
| SEC-F-15 | 낮음 | Postgres 오류 로그 CONTEXT에 RPC 요청 본문(키 원문)이 남는 경로 | backend-dev | M3a 문서화 / T14 절차 반영 |
| SEC-F-16 | 낮음 (동작 미검증) | API Key 칸이 `type=password`라 브라우저 비밀번호 관리자가 키를 저장할 수 있음 | frontend-dev | M3b 전 |
| SEC-F-17 | 낮음 | 연결 테스트 10초 간격이 "설정 단위"라 키 교체·설정 여러 개로 우회되고, 관리자 단위 상한이 없음 | backend-dev | M3b (LLM-07 한도 적용과 함께) |
| SEC-F-18 | 정보 | 배너가 첫 조회 응답 전(최대 8초) 숨김으로 시작 | frontend-dev | M3b |
| SEC-F-19 | 정보 | tier는 관리자가 고르는 값이라 무료 키에 `paid`를 붙이면 배너가 사라짐 | backend-dev / doc-writer | M3a 문서화, M6 운영 점검 |
| SEC-F-20 | 정보 | SQL Editor로 `llm_settings` 행을 직접 지우면 Vault 비밀이 남음(고아) | backend-dev | M3b 이후 아무 때나 |

## 점검표 (변경분 기준)

| 항목 | 결과 | 근거 |
|-----|-----|-----|
| SEC-01 키가 응답에 없음 | 통과 | C1 생성 응답 키 목록 19개에 `key_secret_id`·`key_hint`·원문 없음, `key_masked`만. 응답 전체 문자열에 `MQ5FAKEKEY` 0회. K1~K5 오류 응답 5종(형식 오류·NUL·정수 형식·없는 인자 PGRST202·일반 사용자) 모두 키 0회 — PGRST202도 인자 **이름**만 나열. llm-proxy 응답 7종 모두 `{error}` 토큰 또는 `{ok,error_code,latency_ms}`만 |
| SEC-01 키가 감사 detail에 없음 | 통과 | C5 `audit_logs?target=eq.<id>` → `llm_setting.create` detail에 이름·provider·model·tier·한도만. 가짜 키·끝 4자리·`key_secret_id`·`key_hint` 0회. 트리거 코드 `…0600:173-244`도 키 칸을 쓰지 않음 |
| SEC-01 키가 Edge Function 로그에 없음 | 통과 | `functions` 로그 08:00~10:30Z 전체 28건 형태 요약: `{fn,event,setting_id,provider,ok,error_code,provider_status,latency_ms}`(test 11), `{fn,event,setting_id,retry_after}`(throttled 8), `{fn,event}`(auth_lookup_failed 14, 재작업 2 이전 배포본), `{fn,event,db_code,http_status,key_source}`(1, 값 `42501`/`403`/`secret_keys`), 그 밖은 `booted`·`shutdown`. 재작업 2 진단 필드에 키·토큰·사용자 id 없음 |
| SEC-01 키가 게이트웨이(function-edge)·PostgREST·Auth 로그에 없음 | 통과 | `function-edge`는 플랫폼이 JWT를 `payload.subject/session_id/signature_prefix(6자)`로, apikey를 `prefix`·`hash`로만 남김(전체 토큰 0건). `postgrest`·`edge`·`auth` 서비스 `--search MQ5FAKEKEY/AIza` 24시간 0건 |
| SEC-01 키가 Postgres 로그에 없음 | **조건부 — SEC-F-15** | 오류 로그의 `parsed.query`는 PostgREST 바인딩(`SELECT $1 AS json_data …`)이라 값 없음, `parameters:`·`duration:` 로그 24시간 0건(파라미터 로깅 꺼짐). 단, JSON 변환 오류의 `parsed.context`에는 본문 일부가 남는다(재현 K2) |
| LLM-04 복호화 경로 | 통과 | `vault.decrypted_secrets` 읽기는 `llm_claim_test`(…0600:792) 한 곳. EXECUTE는 service_role만(:803-804). C3 관리자 토큰 → 403 `42501 permission denied for function llm_claim_test`(AC13-05와 일치) |
| definer 함수 search_path·EXECUTE | 통과 | 0600 함수 16개 모두 `set search_path = ''`(definer 11개 포함), 0700 트리거 함수도 같음. private 도우미 6개는 anon·authenticated EXECUTE 회수. 관리자 RPC는 `authenticated`만, `get_llm_notice`만 anon 허용 |
| `llm_settings` 직접 접근 | 통과 | 권한 회수 + RLS 정책 없음(…0600:104-108). REST AC13-01~03·06 인용(403/401 `42501`) |
| Vault 고아 비밀 | 통과(RPC 경로) / 정보(SQL 경로, SEC-F-20) | 생성 실패 → 같은 트랜잭션 롤백(:484-495), 키 교체 → 새 비밀 생성 후 옛 비밀 삭제(:621-633), 삭제 → 행·비밀 함께(:722-726). C6 삭제 200 뒤 목록 1개. Vault 행 실제 삭제 여부는 T14 누출 검사 8번으로 확인 |
| service_role 컬럼 grant(0900) 최소성 | 통과 | `grant select (user_id, role, status)`만(:107). 코드에서 서비스 키로 읽는 profiles 칸은 `requireAdmin`의 `role,status` + 필터 `user_id`(auth.ts:270-274)뿐. 쓰기·`email`·`name` 없음. `email` 미부여 여부는 사용자 SQL 확인 필요(아래 T14 전 확인 4) |
| llm-proxy 인증 | 통과 | E4 토큰 없음 401, E5 서명 변조 401(게이트웨이 `UNAUTHORIZED_ASYMMETRIC_JWT`), E5b `alg=none` + `user_metadata.role=admin` 위조 401, E6 일반 사용자 403, E7 pending 403, **E8 A가 자기 `user_metadata.role='admin'`으로 바꾼 새 토큰 → llm-proxy 403, `admin_list_llm_settings` 403 `forbidden`**(auth.ts는 `profiles`만 봄). `verify_jwt = true`(config.toml:156) + 함수 안 `auth.getUser` 이중 |
| CORS | 통과 | E1 허용 밖 Origin OPTIONS → 403, ACAO 없음 / E2 관리자 토큰 + 허용 밖 Origin POST → 403(연결 테스트 미실행) / E2b `Origin: null` → 403 / E3 허용 Origin OPTIONS 204, ACAO 정확히 그 출처, `Allow-Credentials` 없음. `*`는 설정값에 있어도 무시(cors.ts:317) |
| SSRF | 통과 | Provider 기본 URL 상수(gemini.ts:18), 모델은 DB check(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)·RPC·어댑터 3중 검사 + `encodeURIComponent`, `redirect:'error'`. C4 `x/../../evil.com#` → 400 `invalid_model`. 첫 글자가 영숫자라 `..` 단독 세그먼트 불가 |
| 본문 크기·형식 | 통과 | E10 5KB → 400, E11 uuid 아님 400, E12 `action:'generate'` 400, E13 없는 uuid 404, E14 깨진 JSON 400, E9 GET 405. 인증이 본문 읽기보다 먼저(index.ts:143-156)라 비관리자는 본문을 보내도 읽지 않음 |
| 연결 테스트 남용 | 통과(설정 단위) / 낮음(SEC-F-17) | **C2 같은 설정에 동시 6건 → 200 1건 + 429 `test_throttled` 5건**(행 `for update` 후 시각 검사, …0600:779-797). Gemini 호출은 1회만 발생 |
| `get_llm_notice` 정보 노출 | 통과 | N1 anon → `{"tier":"free","active":true}` 두 칸만(:738-754). 배너 문구와 같은 정보 |
| SEC-F-12 상한 우회 | 통과 | **L1 계정 B 동시 insert 40건 → 201 30건 + `project_rate_limited` 10건**(소유자 advisory lock, …0700:36). 복제 우회는 T11 `limits` F12-02 인용. `created_at`은 insert 권한 없음(…0300:44), 되살리기는 M2 가드(…0500:32-37), 하드 삭제는 정책 없음 → 개수 세기 우회 경로 없음. 만든 30건은 바로 소프트 삭제(L2 30/30) |
| 키 입력칸 | 통과(앱 쪽) / 낮음(SEC-F-16, 브라우저 쪽) | 값은 제출 순간 지역 변수로 읽고 칸을 비움(llm-form.js:371-372, 468-469), 닫을 때도 비움(:505). `name`·`value` 속성 없음, 저장소 사용 0건. 키를 쓴 호출의 오류 로그는 `{code, message(키 지움, 200자)}`만(api.js:648-652). 화면이 제어문자(`\p{Cc}`)를 막아 SEC-F-15 경로를 UI에서는 못 탄다(llm-form.js:61) |
| CSP 변경 | 통과(부분 조치) | `script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`(index.html:16) + SRI(:30). 남은 것: `connect-src https://*.supabase.co`(M6), Markdown 라이브러리(M3b) |
| 배너 fail-safe | 통과 / 정보(SEC-F-18) | 조회 오류·형태 이상·8초 초과 → 표시(main.js:72-121), 설정 오류·클라이언트 생성 실패 화면도 표시(:501, :513). 닫기 없음. QA `ac16_09`(요청 차단 → 표시) 인용 |
| 관리자 화면 가드 | 통과 | 화면 가드(main.js:406-418)는 보조, 서버 `is_admin()`이 role=admin AND status=active 확인(…0100:103-116) |

## 발견 항목

### SEC-F-15: Postgres 오류 로그 CONTEXT에 RPC 요청 본문(키 원문)이 남는 경로
- 관점: B / 관련 요구: SEC-01, LLM-03
- 심각도: 낮음
- 위치: PostgREST가 RPC 본문을 `json_to_record($1)`로 넘기는 구조(로그 `parsed.query` 참고) — 우리 코드가 아니라 Postgres JSON 오류 보고 방식. 영향 받는 함수: `admin_create_llm_setting`, `admin_rotate_llm_key`(`p_api_key` 인자)
- 근거:
  - 요청: 테스트 관리자 토큰으로 `POST /rest/v1/rpc/admin_create_llm_setting`, `p_api_key = <가짜 키> + "\u0000x"`(JSON 이스케이프) → 응답 400 `{"code":"22P05","details":"\\u0000 cannot be converted to text.","message":"unsupported Unicode escape sequence"}` — **응답에는 키 없음**.
  - 로그: `supabase logs --remote=<ref> --service postgres --from 2026-12-14T09:30:00Z --to …10:30:00Z` 전체 레코드 검사 → 1건 일치. 2026-12-14T09:45:45.578Z, `event_message = "unsupported Unicode escape sequence"`, **`parsed.context = "JSON data, line 1: ...MQ5FAKEKEY-<32자 전부>\u0000..."`** (가짜 키 43자 전체가 평문으로 남음, 이 보고서에는 가림).
  - 같은 창의 다른 오류(K3 정수 형식 오류 `"notanint"`, `invalid_api_key_format` 등)에는 키 없음. `parsed.query`는 `$1`만이고 `parameters:` 로그 0건 → 일반 오류·정상 호출에서는 남지 않는다.
  - `--search MQ5FAKEKEY`는 `event_message`만 찾는 것으로 보인다: 같은 기간 `--search` 결과는 0건이었고 전체 레코드 검사에서만 잡혔다.
- 공격 시나리오: 공격이라기보다 사고 경로. 관리자(또는 관리자 토큰을 쓰는 스크립트)가 키 뒤에 NUL 이스케이프가 붙은 JSON을 보내면(약 50자 안에서 변환 오류가 나면) 실제 키가 Postgres 로그에 평문으로 남는다. 로그는 대시보드 접근 권한이 있는 프로젝트 구성원과 로그 보존 기간 동안 열람 가능하다. 화면(`llm-form.js:61`)은 제어문자를 막아 이 요청을 만들지 않으므로 UI 사용만으로는 발생하지 않는다. PostgREST가 JSON 문법 오류는 먼저 거르므로(E14류) 남는 경로는 Postgres만 거부하는 값(`\u0000`)뿐이다.
- 반박 시도: (a) "UI가 막으니 무해" → REST 직접 호출에서는 재현됐고, M3b 이후 다른 클라이언트·스크립트가 같은 RPC를 쓸 수 있어 완전 반박 실패. (b) "로그는 내부" → SEC-01은 "로그에 비밀값 없음"을 요구하므로 요구 위반 경로가 존재. **confirmed(낮음)** — 발생 조건이 좁고 관리자 본인 행위가 필요해 중간이 아님.
- 권장 조치:
  1. (backend-dev, M3a 문서) `supabase/functions/README.md` 또는 `tests/rest/README.md`의 비밀값 규칙에 "키를 RPC로 보낼 때 제어문자를 넣지 않는다(서버 거부 전에 Postgres 로그 CONTEXT에 남음)"를 적고, T14 U13 절차를 "대시보드 검색창이 아니라 **CLI 전체 레코드 검사**(`parsed.context` 포함)"로 바꾼다(아래 T14 확인 2).
  2. (backend-dev, 선택) 근본 대안: 키 입력 RPC의 인자를 `text` 대신 Base64 같은 ASCII 인코딩으로 받거나, 키 저장을 Edge Function 경유(JSON을 Deno에서 검증 후 서비스 역할로 RPC)로 옮기면 Postgres가 원문 JSON을 볼 일이 없다. 현재 위험 크기로는 1번(문서·절차)만으로 수용 가능하다고 판단.
- 담당: backend-dev
- 상태: 신규. **이 보안 검토가 만든 로그 1건(가짜 키, 09:45:45Z)이 Postgres 로그에 남아 있다 — 실제 키 아님, 삭제 불가, 보존 기간이 지나면 사라짐.**

### SEC-F-16: API Key 칸이 `type=password`라 브라우저 비밀번호 관리자가 키를 저장할 수 있음
- 관점: B / 관련 요구: SEC-01, LLM-03
- 심각도: 낮음 (실제 브라우저 동작 미검증)
- 위치: `web/js/admin/llm-form.js:66-79`(`type: 'password'`, `autocomplete: 'off'`), 폼 `:256`, 교체 대화상자 `:444`
- 근거: 코드 확인. QA는 headless라 비밀번호 관리자 동작을 볼 수 없었다(`03_qa-verifier_report.md` 부가 관찰 3). Chromium 계열은 비밀번호 칸의 `autocomplete="off"`를 저장 제안 판단에 쓰지 않는 것으로 알려져 있다(근거: 공개 동작 설명, 이번에 실측 안 함). 앱은 제출 순간 칸을 비우지만, 브라우저가 입력 중 값을 먼저 기억해 두는지는 확인하지 못했다.
- `autocomplete` 판단(off vs new-password): **`off` 유지가 맞다.** `new-password`는 "이 사이트의 새 비밀번호"라는 명시 신호라 저장 제안과 강력한 비밀번호 생성 제안을 오히려 확실히 띄운다(엉뚱한 생성값이 키 칸에 들어가는 실수도 생김). `off`는 적어도 그 신호를 주지 않고, 1Password·LastPass 무시 힌트(`data-1p-ignore`, `data-lpignore`)가 이미 있다.
- 공격 시나리오: 관리자가 "비밀번호 저장"을 누르면 Gemini 키가 브라우저 비밀번호 관리자(계정 동기화 시 개인 Google 계정)에 `localhost:5173` 항목으로 저장된다. 그 브라우저 프로필·동기화 계정에 접근하는 사람이 키를 얻는다. 서버 쪽 Vault 보호를 우회하는 사본이 생긴다.
- 반박 시도: "저장하려면 관리자가 직접 눌러야 한다" → 맞다. 그래서 중간이 아니라 낮음. 하지만 저장 제안 창 자체가 뜨는지 확인 못 했고, 제안이 뜨면 습관적으로 누를 수 있다. **confirmed(낮음, 미검증 부분 있음)**
- 권장 조치: (frontend-dev, M3b 전) ① 실제 Chrome·Edge에서 가짜 키로 저장 → 저장 제안이 뜨는지 확인해 changes에 기록. ② 뜨면: 키 칸을 `type="text"` + CSS `-webkit-text-security: disc`(app.css, CSP `style-src 'self'` 안에서 가능)로 바꾸고 `<form>` 제출 대신 버튼 클릭 처리로 바꿔 비밀번호 칸 휴리스틱을 피한다. 화면 표시(가림)는 유지된다. ③ README 관리자 절에 "브라우저가 키 저장을 제안하면 '안 함'을 누를 것" 한 줄.
- 담당: frontend-dev
- 상태: 신규. **사용자 확인 필요**(아래 T14 전 확인 3: T10에서 실제 키를 넣을 때 저장 제안이 떴는지)

### SEC-F-17: 연결 테스트 10초 간격이 설정 단위라 우회되고, 관리자 단위 상한이 없음
- 관점: D / 관련 요구: SEC-06, LLM-07 (작업표 C7)
- 심각도: 낮음
- 위치: `supabase/migrations/20261214000600_llm_settings.sql:133-139`(키가 바뀌면 `last_test_at := null`), `:784-787`(설정 행 기준 10초 검사), `supabase/functions/llm-proxy/index.ts`(관리자·전역 단위 카운터 없음)
- 근거: 코드 확인 + C2(같은 설정 동시 6건 → 1건만 통과, 설정 단위 직렬화는 확실). 우회 두 경로는 코드로 확정되며 실측하지 않았다(실측하려면 실제 키나 추가 Gemini 호출이 필요해 제약상 생략): ① `admin_rotate_llm_key`가 `last_test_at`을 null로 만들어 교체 직후 바로 재시험 가능(backend changes "잔여 위험" 1번에도 기록) ② 같은 실제 키로 설정 N개를 만들면 N개를 동시에 시험할 수 있다.
- 공격 시나리오: 관리자 세션 토큰을 얻은 공격자(또는 실수하는 자동화)가 실제 키로 설정을 여러 개 만들고 반복 시험해 무료 티어 일일 한도를 소진 → 그날 모든 사용자의 LLM 실행이 `rate_limited`(가용성). 관리자만 가능하므로 키 노출은 없다.
- 반박 시도: "관리자는 신뢰 주체" → 신뢰 주체의 탈취·실수 대비가 SEC-06 취지. 다만 관리자 권한이면 키 교체·활성 변경 등 더 큰 일도 가능하므로 낮음. **confirmed(낮음)**
- 권장 조치: (backend-dev, M3b) LLM-07 한도 적용 때 연결 테스트도 **활성 키 기준 전역 카운터**(예: 분당 3회·일 20회)에 넣는다. 키 교체가 `last_test_at`을 지우는 대신 별도 `last_claim_at`을 두어 간격 검사에 쓴다.
- 담당: backend-dev
- 상태: 신규 (M3b)

### SEC-F-18: 배너가 첫 조회 응답 전에는 숨김으로 시작
- 관점: E / 관련 요구: SEC-05 ②, LLM-08
- 심각도: 정보
- 위치: `web/js/components/banner.js:18`(`hidden: true`, `data-notice=pending`), `web/js/main.js:98-115`(8초 시간 초과 뒤에만 오류 표시)
- 근거: 코드 확인. frontend changes §6에 "짧은 틈"으로 기록돼 있음. 응답이 느리면(최대 8초) 그동안 free 환경에서도 배너가 없다.
- 공격 시나리오: 없음(사용자 실수 경로). 느린 네트워크에서 화면이 먼저 그려지고 사용자가 입력을 시작할 수 있다. M3b부터 실제 업무 문서 붙여넣기가 생기면 의미가 커진다.
- 권장 조치: (frontend-dev, M3b) 마지막 성공 결과를 메모리 외 저장소에 두지 않는 원칙은 유지하되, 첫 조회 전 상태를 "표시"로 시작하고 paid·활성 없음 응답이 오면 숨기는 방식(깜빡임은 paid 환경에서만, 즉 실제 문서를 다뤄도 되는 상태에서만 생김)을 검토. 또는 8초 → 2초.
- 담당: frontend-dev
- 상태: 신규

### SEC-F-19: tier는 관리자가 고르는 값이라 무료 키에 `paid`를 붙이면 배너가 사라짐
- 관점: E / 관련 요구: SEC-05 ②④, LLM-08
- 심각도: 정보
- 위치: `…0600:52`(`tier` 컬럼), `admin_update_llm_setting`(:561, tier 변경 가능)
- 근거: 코드 확인. 서버가 키의 실제 결제 등급을 확인할 방법은 없다(Gemini API는 키로 등급을 알려 주지 않음). 완화: tier 변경은 감사 트리거가 `llm_setting.update` `{before:{tier}, after:{tier}}`로 남긴다(:211-222) — C5에서 감사가 실제로 남는 것 확인(create).
- 공격 시나리오: 관리자가 착오로(또는 배너를 없애려고) 무료 키 설정에 `paid`를 고르면 모든 사용자에게 경고가 사라진 채 기밀 문서가 무료 티어로 전송된다(SEC-05 위험 수용 조건 ② 무력화).
- 권장 조치: (doc-writer, M3a T15) README 관리자 절 "유료 전환(SEC-05 ④)"에 "유료 결제를 마친 키로 교체한 뒤에만 tier를 유료로 바꾼다, 변경은 감사 로그에 남는다"를 적는다. (backend-dev, M6) 운영 점검 스크립트에 `llm_setting.update` 중 tier가 free→paid로 바뀐 기록 조회를 추가.
- 담당: doc-writer / backend-dev
- 상태: 신규

### SEC-F-20: SQL Editor로 `llm_settings` 행을 직접 지우면 Vault 비밀이 남음
- 관점: B / 관련 요구: LLM-04
- 심각도: 정보
- 위치: `…0600:248-250`(after delete 트리거는 감사만), Vault 정리는 `admin_delete_llm_setting`(:724-726) 안에만 있음
- 근거: 코드 확인. 고아 비밀은 이름이 `llm_setting_<id>_<시각>`이라 `m3a_key_leak_check.sql` 8번과 `cleanup_test_data.sql` 7)이 찾는다.
- 공격 시나리오: 없음(운영 실수). 지운 줄 알았던 키 암호문이 Vault에 남는다. Vault 접근 권한자만 볼 수 있으므로 노출 범위는 넓지 않다.
- 권장 조치: (backend-dev, 선택) after delete 트리거에서 `old.key_secret_id`의 Vault 비밀도 지우게 하면 RPC·SQL Editor 모두 같은 규칙(SEC-F-06 교훈 "호출 쪽 협조에 기대지 않음")이 된다.
- 담당: backend-dev
- 상태: 신규

## 이월 항목 상태

| ID | 이전 | 현재 | 근거 |
|----|-----|-----|-----|
| SEC-F-12 (낮음) | M3 전 | **조치 완료 (2026-12-14 확인)** — 잔여: `save_input` 바이트 상한은 문서화만(작업표 C15) | 0700 트리거: 활성 작업 200개·1분 30건, 소유자 advisory lock. L1 동시 40건 → 정확히 30건 생성, T11 `limits` 4/4(복제 거부 포함). `created_at` 지정·되살리기·하드 삭제 우회 경로 없음(위 점검표). 행당 약 100KB × 200개 = 사용자당 약 20MB 상한이 생김 |
| SEC-F-04 (낮음) | M3 | **부분 조치** — `script-src` 경로 고정 완료. 남은 것: `connect-src`를 프로젝트 ref로 좁히기(M6), Markdown 라이브러리 경로(M3b) | index.html:16, SRI :30 |
| SEC-F-01 (M1, 높음 → 조치 완료) | 조치 완료 | **운영 조건 유지 필요** — 테스트 관리자가 지금 active(T11~T14 창). T14 U14에서 suspend해야 조치 상태로 돌아감 | 이번 검토에서 테스트 관리자 로그인 성공(logins admin:true) |
| SEC-F-02 (중간) | M6 | 이월 유지 | 변경 없음 |
| SEC-F-05 (낮음) | M6 | 이월 유지 | 변경 없음 |
| SEC-F-06 (낮음) | 일부 M4 | 이월 유지. M3a 새 객체(`llm_settings`)는 처음부터 트리거 감사로 만들어져 원칙을 따름 | …0600:173-250 |
| SEC-F-08 (정보) | M3 | M3b로 이월 유지 | 링크 렌더링 없음 |
| SEC-F-10 (정보) | M4 | 이월 유지 | |
| SEC-F-11 (낮음) | M3b | 이월 유지 (에이전트 쓰기 경로 전) | |
| SEC-F-13 (낮음) | M4 | 이월 유지 | |
| SEC-F-14 (정보) | M6 | 이월 유지 | |

## 검토 후 제외한 항목 (다시 조사하지 않기 위해 남김)

| # | 가설 | 판정 | 근거 |
|---|-----|-----|-----|
| X-30 | PostgREST 오류 메시지가 키를 되돌려 줌(형식 오류·타입 오류·PGRST202 "인자 목록") | 막혀 있음 | K1·K3·K4 응답 키 0회. PGRST202는 인자 이름만 |
| X-31 | Postgres 오류·느린 쿼리 로그에 바인딩 파라미터가 찍힘 | 무해(현재 설정) | `parameters:`·`duration:` 24시간 0건, 오류 로그 `parsed.query`는 `$1`. 남는 경로는 SEC-F-15(CONTEXT)뿐 |
| X-32 | `user_metadata.role=admin`으로 관리자 우회 | 막혀 있음 | E8: A가 자기 metadata를 admin으로 바꾼 새 토큰 → llm-proxy 403, 관리자 RPC 403. 되돌림 확인 |
| X-33 | 위조·변조 JWT(`alg=none`, 서명 변조)로 llm-proxy 통과 | 막혀 있음 | E5·E5b 게이트웨이 401(`verify_jwt=true`) |
| X-34 | 허용 밖 출처(악성 사이트)에서 관리자 브라우저로 연결 테스트 유발(CSRF류) | 막혀 있음 | E2: 관리자 토큰을 실어도 Origin 불일치면 403, 부수 효과 전 종료. 토큰은 쿠키가 아니라 헤더라 자동 첨부도 없음 |
| X-35 | 모델 이름으로 다른 호스트·경로 호출(SSRF) | 막혀 있음 | C4 400 `invalid_model`, 호스트 상수, `redirect:'error'` |
| X-36 | 동시 요청으로 10초 간격 우회 | 막혀 있음 | C2 6건 중 1건만 통과 |
| X-37 | 동시 insert로 1분 30건 상한 우회 | 막혀 있음 | L1 40건 중 30건만 |
| X-38 | 관리자·anon이 `llm_claim_test`로 키 복호화 | 막혀 있음 | C3 403, REST AC13-05 |
| X-39 | `get_llm_notice`로 provider·모델·한도 등 유출 | 막혀 있음 | N1 두 칸만 |
| X-40 | 재작업 2 진단 로그(`db_code`,`http_status`,`key_source`)에 비밀값 | 무해 | 실제 로그 값 `42501`/`403`/`secret_keys` — 라벨만 |
| X-41 | 게이트웨이 로그에 사용자 토큰·apikey 전체 저장 | 무해(플랫폼 처리) | `signature_prefix` 6자, apikey `prefix`·`hash`만 |
| X-42 | 0900 grant가 개인정보 칸까지 서비스 키에 열어 줌 | 막혀 있음(코드) | 컬럼 3개만 grant. 클라우드 실제 권한 표는 사용자 SQL로 확인(T14 전 확인 4) |
| X-43 | 본문 크기 제한 우회(chunked, content-length 거짓) | 무해 | 본문은 관리자 인증 뒤에만 읽음. 읽은 뒤 4KB 재검사(index.ts:42). 거짓 content-length 시험은 클라이언트 쪽에서 요청이 성립하지 않아 판정 불가 → 관리자 전용 경로라 추가 조사 불필요 |
| X-44 | 감사 트리거 우회(서비스 역할·SQL Editor) | 막혀 있음(코드) | after 트리거라 모든 경로 기록, SQL Editor면 actor null(cleanup 주석과 일치) |
| X-45 | 키 교체 시 옛 키 암호문이 Vault에 남음 | 막혀 있음(코드) | 새 비밀 생성 후 옛 비밀 삭제(…0600:621-633). 실제 행 수는 T14 8번 |

## T14 전에 사용자가 볼 것

1. **로그 검색 순서와 자기 일치 주의.** 이 프로젝트 Postgres는 SQL Editor의 DDL 문장을 통째로 로그에 남긴다(근거: 마이그레이션 0600·0800 실행이 `LOG statement: -- ====…` 레코드로 남아 있음). `m3a_key_leak_check.sql`은 `create temp table`이 있어 **실행하면 그 스크립트 본문(`MQ5FAKEKEY`, `AIza` 문자열 포함)이 Postgres 로그에 남는다.** 그래서 U13(로그 검색)을 U12(누출 SQL)보다 **먼저** 하거나, U13 결과 중 `statement: -- … M3a 키 누출 검사`로 시작하는 레코드는 자기 일치로 빼고 판정한다. 같은 이유로 누출 SQL 12번(`pg_stat_statements`)이 0이 아니면 `select left(query, 80) from extensions.pg_stat_statements where query like '%AIza%' or query like '%MQ5FAKEKEY%';`로 누출 검사 자기 문장인지 먼저 본다.
2. **Postgres 로그 검색은 대시보드 검색창만으로 부족할 수 있다(SEC-F-15).** 키가 `event_message`가 아니라 `parsed.context`에 남는 경우가 있다. 이 검토에서 CLI로 2026-12-14 00:00Z~10:30Z의 postgres·functions 로그 **전체 레코드**를 검사한 결과, 일치는 **1건뿐이며 이 보안 검토가 의도적으로 만든 가짜 키(09:45:45Z, "unsupported Unicode escape sequence")** 다. 실제 키(`AIza`) 일치 0건. U13에서 이 1건이 보이면 정상이다. 10:30Z 이후 구간만 추가로 보면 된다.
3. **T10에서 실제 키를 넣을 때 브라우저가 "비밀번호 저장"을 제안했는지(SEC-F-16).** 저장했다면 브라우저 설정 → 비밀번호 관리자에서 `localhost:5173`/`127.0.0.1:5173` 항목을 지운다. 기억이 없으면 같은 화면에서 가짜 키로 새 설정을 만들어 제안 여부만 보고 그 설정을 지운다.
4. **0900 권한 확인 SQL**(backend changes 재작업 3의 4열 쿼리): `email_exposed`가 **false**인지. true면 이 프로젝트에 service_role 기본 권한이 따로 있다는 뜻이라 0900 주석의 "최소 권한" 전제가 틀린다 → backend-dev에 알림.
5. 누출 SQL 8번(고아 Vault 비밀)이 0인지 — QA·rls_check·이 검토가 만들고 지운 가짜 설정들의 Vault 행이 실제로 지워졌는지의 유일한 확인이다. 0이 아니면 `cleanup_test_data.sql` 7)로 목록을 보고 판단.
6. 남은 테스트 설정·작업: 이 검토가 만든 설정 `[SEC] M3a conc`는 삭제 완료(목록 = 실제 설정 1개). 계정 B에 `[SEC] M3a race 0~29` 작업 30개가 **소프트 삭제 상태**로 남아 있고 감사 `project.delete` 30건이 생겼다(변경 금지 테이블, 의도된 동작). 지우려면 `cleanup_test_data.sql`의 limits 절과 같은 방식으로 이름 접두 `[SEC] M3a race`를 대상으로 한다. 누출 SQL 10번 패턴(`[sec-review M3a]%`)과 이름이 달라 10번에는 잡히지 않는다(이미 삭제했으므로 영향 없음).
7. 마지막으로 `get_llm_notice` = `{active:true, tier:free}` 확인 → `suspend_test_admin.sql`(SEC-F-01 운영 조건 복귀). 이 검토 종료 시점 값은 `{tier:free, active:true}`였다.

## 재검토 계획

- M3b: SEC-F-16(실제 브라우저 확인 결과), F-17(한도 적용과 함께), F-18, F-11·F-08, `agent-run`이 `llm_get_active_config` 등 새 복호화 경로를 만들 때 SEC-F-15와 같은 "키가 SQL 인자·JSON으로 지나가는 곳" 재점검, 새 테이블의 service_role 권한 블록(재작업 3 재발 방지안) 확인.
- M6: SEC-F-19 운영 점검, F-02·F-05·F-14, CSP `connect-src` 고정.
