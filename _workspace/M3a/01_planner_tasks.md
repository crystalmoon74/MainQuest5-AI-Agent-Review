# M3a 작업 계획: 관리자 LLM 설정 (Vault, 연결 테스트, 무료 티어 배너)

작성: planner · 2026-12-14 · 근거: `MainQuest_5_PRD_v2.md`(v2.3) §5.6 FR-LLM, §6.4, §8, §9 `llm_settings`, §10 관리자: LLM 설정, §12 SEC-01·02·05·06, §14 AC-12·13·16, §15, §17 D1·D2 / `docs/PROGRESS.md` 이월 보안 표 / `_workspace/M1/04`, `_workspace/M2/01·04` / 현재 코드(`supabase/migrations/…0100~0500`, `supabase/scripts/*.sql`, `supabase/tests/rest/*`, `web/index.html`, `web/js/{main,router,api}.js`, `web/js/components/{banner,topbar}.js`, `web/js/projects/list.js`, `web/js/workspace/workspace.js`)

## 범위

- 대상 AC: **AC-12**(관리자가 Gemini 키 입력 → 연결 테스트 성공, 이후 화면·API 응답에는 `••••abcd`만), **AC-13**(일반 사용자 토큰으로 `llm_settings` 조회 → 거부), **AC-16**(tier=free 설정이 활성이면 모든 사용자 화면에 무료 티어 경고 배너)
- 대상 FR: LLM-01(어댑터 구조 + Gemini 구현), LLM-02(단일 모델 P0 + 단계별 모델 저장 칸 P1), LLM-03, LLM-04, LLM-05, LLM-06(활성 1개 지정 부분), LLM-07(한도 **입력·저장**만), LLM-08, LLM-09 / AUTH-04·SEC-01·SEC-02(새 테이블·RPC·Edge Function 권한과 거부 테스트) / SEC-05 ②(배너) / WS-01·SEC-06 취지(SEC-F-12 작업 수 상한, 이월분) / SEC-03(SEC-F-04 중 script-src 경로 고정)
- M3a에서 만드는 서버 객체
  - 테이블 `llm_settings`(테이블 직접 권한 없음, RPC로만 접근), 감사 트리거
  - 관리자 RPC 6개(목록·생성·수정·키 교체·활성 지정·삭제), 공개 RPC `get_llm_notice()`(활성 tier만), 서비스 역할 전용 RPC 2개(연결 테스트 시작·결과 기록)
  - projects 작업 수·생성 속도 상한 트리거(SEC-F-12)
  - **첫 Edge Function** `llm-proxy`(M3a는 `action: 'test'`만) + `supabase/functions/_shared/llm/` Provider 어댑터
- M3a에서 **만들지 않는** 것: `runs`·`run_logs`, 에이전트 루프(`agent-run`), 한도 **적용**(레이트 리밋·대기열, AC-15), 실행별 모델 기록(LLM-10, AC-14), 업로드·마스킹 → 모두 M3b. 관리자 사용자·부서·작업 열람·운영 화면 → M4

### 범위 판단 근거

1. **Vault 쓰기는 SECURITY DEFINER RPC, 복호화는 Edge Function(서비스 역할)만.**
   - 비교: (A) 관리자 RPC(definer, `is_admin()` 확인)가 `vault.create_secret`/`vault.update_secret`/vault 행 삭제와 `llm_settings` 변경·감사를 **한 트랜잭션**에서 처리. (B) Edge Function이 관리자 토큰을 검증한 뒤 서비스 역할로 같은 일을 함.
   - 두 방식 모두 키 원문은 결국 SQL 함수 인자로 DB에 들어간다(경로 길이만 다름). (A)는 홉이 하나 적고(키가 지나는 곳 = 브라우저 → PostgREST → DB), 설정 저장·감사·Vault가 원자적이며, Edge Function 배포가 늦어도 설정 화면·AC-13을 먼저 검증할 수 있다. 그래서 **(A) 채택**.
   - LLM-04 "Edge Function만 복호화": 복호화 함수 `llm_claim_test()`(M3b에서 `llm_get_active_config()` 추가)는 **EXECUTE를 service_role에만** 준다. 관리자 포함 authenticated·anon은 42501(§6.4 "관리자도 원문 조회 불가").
   - 감사(LLM-09)는 RPC 안이 아니라 **`llm_settings` 트리거**에서 남긴다(SEC-F-06 교훈: 호출 쪽 협조에 기대지 않음. SQL Editor 변경도 기록). 키 교체는 `key_secret_id`·`key_hint` 변경으로 감지하되 detail에는 `{key_changed: true}`만 넣고 키·끝 4자리 모두 넣지 않는다.
2. **AC-13은 "빈 배열"이 아니라 명시적 거부(42501)로 만든다.** `llm_settings`는 anon·authenticated(관리자 포함)에 테이블 권한을 주지 않는다. RLS는 켜 두고(SEC-02, 정책 없음 = 전부 거부), 관리자는 RPC로만 읽는다. 장점: 일반 사용자는 REST `GET /rest/v1/llm_settings` → 401/403 `42501`로 **거부가 눈에 보이고**, 관리자에게도 `key_secret_id`(Vault 참조)가 나가지 않는다. Advisor의 "RLS enabled, no policy" 정보 알림은 의도된 것으로 기록(C4).
3. **AC-16 배너는 공개 RPC `get_llm_notice()`로 "활성 설정의 tier"만 읽는다.** `llm_settings`는 일반 사용자에게 거부(AC-13)이므로, definer 함수가 `{ active: boolean, tier: 'free'|'paid'|null }`만 돌려준다(Provider·모델·이름·한도는 노출하지 않음). anon에도 EXECUTE를 줘서 **로그인 전 화면(로그인·가입·재설정)과 승인 대기 화면까지** 배너를 보인다 — 가입 화면도 이름·이메일을 받는 "사용자 화면"이고, "모든 사용자 화면"을 문자 그대로 만족하는 편이 판정 논란이 없다(C5).
   - 배너는 화면별이 아니라 **앱 셸(main.js) 한 곳**에서 그린다(현재 list.js·workspace.js에 각각 있는 자리를 걷어 냄). 새 화면(M3b·M4)이 생겨도 빠지지 않는다.
   - 조회 실패 시 **경고를 보인다(fail-safe)**. 활성 설정이 없으면 LLM 호출 자체가 불가하므로 배너를 숨긴다(C6).
   - 갱신 시점: 부팅 + 라우트 전환마다(30초 캐시), 관리자 화면에서 활성·tier 변경 직후 강제 갱신.
4. **Edge Function 배포: CLI(`npx supabase … functions deploy --use-api`) 권장, 대시보드 편집기는 대안.**

   | 기준 | 대시보드 Edge Functions 편집기 붙여넣기 | `npx supabase@<고정버전> functions deploy llm-proxy --project-ref <ref> --use-api` |
   |----|----|----|
   | 설치 | 없음 | 전역 설치 없음(npx, Node v24 있음). `--use-api`는 서버 쪽 번들링이라 Docker 불필요 |
   | 다중 파일(`_shared/llm/*` 어댑터) | 파일마다 수작업 붙여넣기, 누락 위험 | 저장소 구조 그대로 번들 |
   | 재작업 재배포(QA 실패 시) | 매번 사용자 수작업 | 사용자 로그인 1회 뒤 오케스트레이터가 명령 1줄로 재배포 |
   | 저장소 = 배포본 보장 | 약함(복사 차이) | 강함 |
   | PRD §8 "Edge Function은 `supabase functions deploy`", M6 GitHub Actions 재사용 | 불일치 | 일치 |
   | 비밀값 | 없음 | 개인 액세스 토큰 필요 → **사용자가 자기 터미널에서 `npx supabase login`**(브라우저 인증, 토큰은 CLI 저장소에만, 채팅·파일에 쓰지 않음). `supabase link`는 DB 비밀번호를 묻기 때문에 쓰지 않고 `--project-ref`로 지정 |

   - Edge Function 안에서는 **기본 제공 환경 변수**(`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`)만 쓴다. 서비스 역할 키·DB 비밀번호를 채팅·파일·Secrets 화면에 직접 넣는 단계는 없다. 유일한 추가 설정 `ALLOWED_ORIGINS`(CORS 허용 출처)는 비밀값이 아니다.
   - CLI가 실패하면(npx 차단·로그인 불가) 대시보드 편집기로 전환하고 `_shared` 파일을 함께 붙여 넣는다(T9 절차에 대안 단계 포함).
5. **LLM-01 어댑터: 구조 + Gemini 실구현, Claude·OpenAI는 같은 인터페이스의 자리(미구현 오류).** `_shared/llm/index.ts`(registry) · `gemini.ts`(실구현) · `claude.ts`·`openai.ts`(`provider_not_implemented` 반환). DB는 provider 값 3개를 허용하되 화면 드롭다운은 Claude·OpenAI를 "(준비 중)" 비활성으로 표시. 확인할 키가 없는 Provider의 실제 호출 코드를 넣으면 미검증 코드가 늘어난다. M3b에서 `agent-run`이 같은 `_shared/llm`을 import해 생성 호출을 추가한다.
   - 키는 URL 쿼리(`?key=`)가 아니라 **`x-goog-api-key` 헤더**로 보낸다(네트워크 오류 메시지·로그에 URL이 찍혀도 키가 없게). Provider 기본 URL은 코드에 고정(SSRF 방지, 사용자 입력 URL 없음). Provider 오류 본문은 응답·로그에 그대로 내보내지 않고 오류 코드로만 바꾼다.
6. **LLM-07 한도: M3a는 입력·검증·저장만, 적용은 M3b(AC-15와 함께).** 적용에는 실행 단위 카운터(runs)·사용자별 집계가 필요하고 그 테이블은 M3b에서 생긴다. M3a에서 미리 적용 코드를 만들면 대상 데이터가 없어 검증할 수 없다. 단, **연결 테스트 자체의 남용 방지**(같은 설정 10초 간격)는 M3a에서 만든다(무료 티어 일일 한도 보호).
7. **LLM-06: "설정 여러 개 + 활성 1개"는 M3a(부분 유일 인덱스 + 활성 지정 RPC), "진행 중 실행은 기존 설정 유지"는 M3b**(runs에 설정 ID 스냅샷). 활성 설정 삭제는 거부(`setting_active`) — 다른 설정을 먼저 활성으로 지정해야 한다. 활성 지정에는 키가 있어야 한다(모든 설정은 생성 시 키 필수이므로 항상 만족, 방어적으로 검사).
8. **LLM-09 감사: M3a. LLM-10 runs 모델 기록: M3b**(runs 테이블이 M3b. AC-14는 §15에서 M4 대상).
9. **LLM-02: 단일 모델(P0)은 필수, 단계별 모델(P1)은 `stage_models` 칸 + 선택 입력란 3개(analyze/assess/prd)까지만.** 실제 단계별 사용은 M3b. 모델 목록은 화면 상수(Gemini 2~3개) + "직접 입력", 서버는 형식만 검증(모델 존재는 연결 테스트로 확인).
10. **관리자 화면 범위·라우트**: M3a는 `#/admin/llm` 한 화면과 관리자 공용 하위 메뉴 컴포넌트(`web/js/admin/nav.js`, 항목은 "LLM 설정" 하나)만 만든다. M4는 같은 nav에 `#/admin/users`, `#/admin/projects`, `#/admin/ops` 항목을 **추가**한다(M3a 파일을 다시 쓰지 않고 항목만 늘리도록 nav를 배열 기반으로 만든다). 상단바에는 관리자에게만 "관리자" 링크(→ `#/admin/llm`). 관리자가 아니면 라우트에서 목록으로 돌려보내고 "관리자만 볼 수 있습니다" 안내(서버 RPC도 `forbidden`).
11. **관리자 계정 운용**
    - **실제 Gemini 키 입력은 사용자의 실제 관리자 계정으로 한다.** 이 설정은 운영까지 그대로 쓰이고, 테스트 관리자는 평소 정지 상태여야 하므로(SEC-F-01) 키 소유·교체 주체를 실제 관리자로 둔다. M3a T10에서 사용자가 본인 이메일로 앱 가입 → `bootstrap_admin.sql` → 로그인 → 키 입력. (사용자가 원하지 않으면 대안: 테스트 관리자 resume 창 안에서 입력, C2)
    - **자동 QA·보안 검토는 테스트 관리자**(`mq5test-admin@example.test`)로 한다. resume은 T11 시작 직전, suspend는 T14(보안 검토 끝난 뒤). QA는 실제 설정에 대해 **연결 테스트와 활성 지정 복구만** 하고 수정·키 교체·삭제는 하지 않는다.
12. **이월 보안 항목**
    - **SEC-F-12(작업 수 상한, "M3 전"): M3a에서 조치.** M3b부터 업로드·실행 결과가 붙으면 작업 1건당 저장량이 커진다. projects before insert 트리거(definer)로 사용자별 삭제되지 않은 작업 200개, 1분 생성 30건(삭제 포함) 상한 → `duplicate_project`도 같은 트리거를 지난다. `save_input` 바이트 상한은 기존 함수를 다시 써야 해 문서화만(권장 ② 대안), 운영 점검 조회(권장 ④)는 스크립트로 둔다. 보관 정책(③)은 M6.
    - **SEC-F-04(CSP)**: Edge Function 주소는 `https://<ref>.supabase.co/functions/v1/...`이라 현재 `connect-src https://*.supabase.co`에 이미 포함된다(추가 변경 불필요). M3a에서는 `script-src`를 supabase-js **파일 경로까지 고정**(`https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`)한다(한 줄, 지금 할 수 있음). `connect-src`를 프로젝트 ref로 좁히는 것은 배포 때 config와 함께 생성해야 하므로 M6, Markdown 라이브러리 경로 고정은 M3b.
    - SEC-F-08(safeUrl)·SEC-F-11(승인 뒤 payload 변경): M3b(링크 렌더링·에이전트 쓰기 경로와 함께). SEC-F-06 나머지·F-10·F-13: M4. SEC-F-02·05·14: M6.

### 범위 밖 후보 (만들지 않음)

| 항목 | 이유 / 시점 |
|-----|-----------|
| 한도 적용(RPM·일일·사용자별 차단, 대기열), SEC-06 사용자·IP 레이트 리밋 | 판단 6. M3b(AC-15) |
| `runs`에 provider·model·설정 ID 기록, 진행 중 실행의 설정 유지 | 판단 7·8. M3b(LLM-10), AC-14는 M4 |
| `llm-proxy`의 생성(`generate`) 액션, `agent-run` | M3b |
| Claude·OpenAI 실제 호출 | 판단 5. 키 확보 후(확장) |
| Provider API에서 모델 목록 자동 조회 | PRD는 드롭다운 + 직접 입력만 요구 |
| 연결 테스트 이력 테이블 | 최근 1회 결과만 `llm_settings`에 저장(P6) |
| 관리자 사용자·부서·작업 열람·운영 화면 | M4 |
| CSP `connect-src` 프로젝트 ref 고정, Markdown 렌더링·safeUrl | M6 / M3b |
| 배너 닫기 기능 | SEC-05 ② 조건이라 닫을 수 없게 둔다 |

## 작업

| ID | 작업 | 담당 | 소유 파일 | FR/AC | 선행 | 상태 |
|----|-----|-----|---------|-------|-----|-----|
| M3a-T1 | `llm_settings` + Vault + 감사 + RPC: 테이블(계약 "llm_settings 컬럼"), `provider` check(`gemini`/`claude`/`openai`), `tier` check, 이름 유일, **`is_active` 부분 유일 인덱스**(true인 행 1개), 한도 check. `revoke all … from anon, authenticated`, RLS enable(정책 없음), service_role만 전체. 감사 트리거(after insert/update/delete, definer, 계약 #36 — `last_test_*`만 바뀐 update는 기록 안 함). 관리자 RPC #26~#31(definer, `search_path=''`, `is_admin()` 확인, 키는 `vault.create_secret(key, 'llm_setting_'||id, '…')`/`vault.update_secret`/vault 행 삭제, `key_hint`=끝 4자리, 응답은 `key_masked`만), 공개 RPC #32(anon·authenticated), 서비스 전용 RPC #34(`llm_claim_test`, `llm_record_test`; EXECUTE는 service_role만). 함수 안에서 키를 `raise`·`notice`·감사 detail에 넣지 않는다. pgTAP 허용·거부(AC-13, 비관리자 RPC `forbidden`, service 전용 RPC 42501, 활성 2개 불가, 활성 삭제 거부, 감사 detail에 키·hint 없음) | backend-dev | `supabase/migrations/20261214000600_llm_settings.sql`, `supabase/tests/rls/llm_settings.test.sql` | LLM-02,03,04,06,07(저장),08,09, SEC-01,02 / AC-12, AC-13, AC-16 | - | 대기 |
| M3a-T2 | SEC-F-12 작업 수 상한: projects before insert 트리거(definer, `search_path=''`) — 소유자의 `deleted_at is null` 작업 ≥ 200이면 `54000 project_limit_reached`, 최근 60초 생성(삭제 포함) ≥ 30이면 `54000 project_rate_limited`. 상한 값은 함수 한 곳의 상수. 운영 점검 조회 스크립트(사용자별 작업 수·artifacts payload 바이트 상위 20, 읽기 전용). pgTAP(상한 직전 허용·초과 거부, 복제도 거부) | backend-dev | `supabase/migrations/20261214000700_project_limits.sql`, `supabase/tests/rls/project_limits.test.sql`, `supabase/scripts/usage_top.sql` | WS-01, SEC-06(남용 방지 취지), SEC-F-12 / (AC 없음, 이월 보안) | - | 대기 |
| M3a-T3 | Edge Function `llm-proxy` + 어댑터: `_shared/llm/types.ts`(인터페이스 `testConnection({model, apiKey, signal}) → {ok, latencyMs, errorCode?}`), `index.ts`(provider → 어댑터), `gemini.ts`(`POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`, 헤더 `x-goog-api-key`, 프롬프트 "ping", 작은 `maxOutputTokens`, **HTTP 200이면 성공**(사고 모델은 본문이 비어도 성공), 15초 타임아웃, 상태 코드 → 오류 코드 매핑), `claude.ts`·`openai.ts`(`provider_not_implemented`). `_shared/cors.ts`(`ALLOWED_ORIGINS` 환경 변수, 없으면 `http://localhost:5173,http://127.0.0.1:5173`), `_shared/auth.ts`(Bearer 토큰 → `auth.getUser` → 서비스 클라이언트로 `profiles.role/status` 확인, `user_metadata` 사용 금지). `llm-proxy/index.ts`: 계약 #33. 로그는 오류 코드·HTTP 상태·지연만(요청 본문·키·Provider 응답 본문 금지). `config.toml`에 `[functions.llm-proxy]` 항목. 배포·재배포 절차 README | backend-dev | `supabase/functions/_shared/llm/{types,index,gemini,claude,openai}.ts`, `supabase/functions/_shared/{cors,auth}.ts`, `supabase/functions/llm-proxy/index.ts`, `supabase/functions/README.md`, `supabase/config.toml` | LLM-01, LLM-04, LLM-05, SEC-01, §6.4 / AC-12 | T1(계약만 필요, 병렬 가능) | 대기 |
| M3a-T4 | 검증 도구·스크립트: ① `rls_check.mjs`에 M3a 항목(아래 "QA가 쓸 REST 항목"). 가짜 키는 실행마다 `MQ5FAKEKEY-` + 무작위 32자로 메모리에서 만들고 결과 파일에는 끝 4자리만. 실제 키 연결 테스트는 `--llm-live` 옵션이 있을 때만 1회(활성 설정 대상). 실행 끝에 자기가 만든 `[rls_check M3a]` 설정을 삭제 RPC로 지우고, 원래 활성 설정을 다시 활성으로 복구 ② 새 하위 명령 `limits`(계정 B로 작업 생성 31회 → 31번째 `project_rate_limited` 확인 → 만든 작업 소프트 삭제, 기본 실행에는 포함하지 않음) ③ `m3a_key_leak_check.sql`(SQL Editor 전용, 읽기만: `llm_settings` 행 JSON·`audit_logs.detail`·`vault.secrets.secret`(암호문)에 `MQ5FAKEKEY`·`AIza` 0건, `vault.decrypted_secrets`에는 존재 = 암호화 저장 확인, `llm_settings` 컬럼 목록에 키 원문 칸 없음, orphan vault 비밀 목록) ④ `cleanup_test_data.sql`에 `[rls_check M3a]`·`[M3a QA]`·`[sec-review M3a]` 설정과 그 vault 비밀, `limits` 작업 미리보기·삭제 추가 ⑤ README ⑥ changes 파일(계약 대비 차이, 실제 HTTP 상태는 T11에서 기록) | backend-dev | `supabase/tests/rest/rls_check.mjs`, `supabase/tests/rest/README.md`, `supabase/scripts/m3a_key_leak_check.sql`, `supabase/scripts/cleanup_test_data.sql`, `_workspace/M3a/02_backend-dev_changes.md`(T9·T11 절 제외) | SEC-01, SEC-02, LLM-03, LLM-09 / AC-12, AC-13, AC-16 | T1, T2, T3 | 대기 |
| M3a-T5 | API 래퍼: 계약 #26~#33 함수(`listLlmSettings`, `createLlmSetting`, `updateLlmSetting`, `rotateLlmKey`, `activateLlmSetting`, `deleteLlmSetting`, `getLlmNotice`, `testLlmConnection` — `client.functions.invoke('llm-proxy', …)`), 오류 토큰 표 추가(아래 표, #37 작업 상한 토큰 포함). **키 인자는 RPC 호출에만 쓰고 변수·로그·오류 객체에 남기지 않는다**(`console.*`에 인자 출력 금지) | frontend-dev | `web/js/api.js` | LLM-03,05,06,08, SEC-01 / AC-12, AC-16 | - (계약은 본 문서) | 대기 |
| M3a-T6 | 라우트·관리자 진입·CSP: `router.js`에 `#/admin/llm`(고정 라우트 목록과 별도 `ADMIN_ROUTES`), `main.js` 분기(active + `profile.role==='admin'`만, 아니면 `/projects` + "관리자만 볼 수 있습니다"), `topbar.js`에 관리자 전용 "관리자" 링크, `web/js/admin/nav.js`(배열 기반 하위 메뉴, 항목 1개, M4가 항목 추가). `index.html` CSP `script-src`를 `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`로 고정(SEC-F-04 일부) | frontend-dev | `web/js/router.js`, `web/js/main.js`, `web/js/components/topbar.js`, `web/js/admin/nav.js`, `web/index.html` | AUTH-04(화면 분기), §10, SEC-03 / AC-12 | T5 | 대기 |
| M3a-T7 | 전역 무료 티어 배너: `banner.js`를 앱 셸용으로 바꿈(문구 고정 "무료 티어 사용 중 — 기밀·개인정보 입력 금지", 닫기 없음, `role="region"` + `aria-label`, 대비 AA), `main.js`가 부팅·라우트 전환 때 `getLlmNotice()`(30초 캐시) → free면 표시, paid·활성 없음이면 숨김, **조회 실패면 표시**. 로그인 전 화면·승인 대기·작업 목록·작업 화면·관리자 화면 모두 같은 위치(최상단). 프레임 안(frame-guard)에서는 그리지 않음. `list.js`·`workspace.js`의 화면별 배너 자리 제거. 관리자 화면이 강제 갱신할 수 있게 `ctx.refreshNotice()` 제공 | frontend-dev | `web/js/components/banner.js`, `web/js/main.js`(T6과 같은 에이전트), `web/js/projects/list.js`, `web/js/workspace/workspace.js`, `web/css/app.css` | LLM-08, SEC-05② / AC-16 | T5, T6 | 대기 |
| M3a-T8 | 관리자 LLM 설정 화면 `#/admin/llm`(T10 기준 화면의 카드·토큰 사용): **목록**(이름, Provider, 모델, tier 배지, 키 `••••abcd`, 한도 3개, 활성 배지, 마지막 연결 테스트 결과·지연·시각) + 행 동작(수정, 키 교체, 연결 테스트, 활성으로 지정, 삭제 — 활성 행은 삭제 비활성), 활성 설정이 없으면 안내. **생성/수정 폼**(이름, Provider 드롭다운(Claude·OpenAI "(준비 중)" 비활성), 모델 드롭다운 + 직접 입력, 단계별 모델(선택, 접이식 3칸), tier 라디오(무료/유료, 무료 선택 시 배너 안내 문구), RPM·일일·사용자별 일일 숫자(기본값 계약 #27), API Key는 **생성 때만** 입력칸). **키 입력칸 규칙**: `type="password"`, `autocomplete="new-password"`, `spellcheck="false"`, 미리 채우지 않음, 제출 직후 값 비움(성공·실패 모두), 화면 상태·URL·저장소에 남기지 않음. **키 교체 대화상자**(새 키만 입력). **연결 테스트**: 진행 중 버튼 비활성, 결과 "성공 · 812ms" / 실패 사유 한국어(계약 #33 오류표), `test_throttled`면 남은 초 안내. 활성·tier 변경 뒤 `ctx.refreshNotice()`. 위험 동작(활성 변경·삭제·키 교체)은 확인 대화상자(기본 포커스 취소). 확인 경로·기대 동작을 changes에 기록 | frontend-dev | `web/js/admin/llm.js`, `web/js/admin/llm-form.js`, `web/css/app.css`(T7과 같은 에이전트), `_workspace/M3a/02_frontend-dev_changes.md` | LLM-01(표시),02,03,05,06,07(입력),08 / AC-12, AC-16 | T5, T6 | 대기 |
| M3a-T9 | **클라우드 적용·배포** (사용자 단계는 아래 "사용자 단계 체크리스트" U1~U6): Vault 확장 확인 → 마이그레이션 `…0600` → `…0700` SQL Editor 적용 → Security Advisor 확인 → `npx supabase login`(사용자 터미널) → 오케스트레이터가 `functions deploy llm-proxy --use-api` → `ALLOWED_ORIGINS` 설정 → 비로그인 `OPTIONS`/`POST` 스모크(401) → `m2_fixture_artifacts.sql` 1회(회귀용 fixture 3개). 결과·실제 응답 예시·CLI 버전을 backend changes "T9" 절에 기록 | **오케스트레이터+사용자** | `_workspace/M3a/02_backend-dev_changes.md`(T9 절만), `_workspace/M3a/qa/t9_*.txt` | SEC-01,02, LLM-04 / AC-12, AC-13 | T1~T4 | 대기 |
| M3a-T10 | **실제 관리자 부트스트랩 + 실제 Gemini 키 입력**(U7~U9): 사용자가 본인 이메일로 앱 가입 → `bootstrap_admin.sql` → 로그인 → `#/admin/llm`에서 설정 생성(Gemini, tier free, 한도는 AI Studio에서 확인한 값) + 키 입력(AI Studio에서 직접 복사, **채팅에 붙이지 않음**) → 연결 테스트(실제 호출 1회) → 활성으로 지정 → 배너 표시 확인. 사용자가 화면 피드백(T10 기준 화면 대비)을 주면 frontend-dev 재호출(T8 범위) | **오케스트레이터+사용자** | `_workspace/M3a/qa/t10_user_report.md` | LLM-03,05,06,08 / AC-12, AC-16 | T8, T9 | 대기 |
| M3a-T11 | **REST 검증 실행**(U10~U11): `resume_test_admin.sql` → `rls_check.mjs check --llm-live --out _workspace/M3a/qa/rls_check_result.json`(M1·M2 회귀 + M3a, 실제 키 호출 1회) → 1분 대기 후 `rls_check.mjs limits --out _workspace/M3a/qa/limits_result.json` → 종료 코드 0 확인. **테스트 관리자는 T14까지 active 유지**(QA·보안 검토가 이어서 사용). 결과를 backend changes "T11" 절에 기록 | **오케스트레이터+사용자** | `_workspace/M3a/02_backend-dev_changes.md`(T11 절만), `_workspace/M3a/qa/rls_check_result.json`, `_workspace/M3a/qa/limits_result.json` | SEC-02, SEC-F-12 / AC-12, AC-13, AC-16 | T10 | 대기 |
| M3a-T12 | QA: **AC-12** UI(테스트 관리자로 `#/admin/llm` → 실제 설정 행에 `••••` + 끝 4자리만, 연결 테스트 1회 → "성공 · N ms" / `[M3a QA]` 가짜 키 설정 생성 → 목록 `••••`+끝 4자리 → 연결 테스트 → `invalid_key` 실패 문구, 앱 멈춤 없음 / 키 교체 → hint 바뀜·입력칸 비워짐 / 10초 안 재시험 → `test_throttled` 안내) + **네트워크·저장소 검사**(headless 브라우저 응답 본문 전체와 `localStorage`·`sessionStorage`·DOM에서 `MQ5FAKEKEY`·`AIza` 검색 → 저장 요청 본문 외 0건). **AC-13** REST 결과 인용 + 일반 사용자 UI로 `#/admin/llm` 직접 입력 → 목록으로 이동·안내. **AC-16**: 실제 설정(free) 활성 상태에서 로그인·가입·재설정·승인 대기·작업 목록·작업 화면(STEP 1)·관리자 화면 7곳 배너 스크린샷, `[M3a QA] paid` 설정을 활성 → 새로고침 후 배너 없음 → **실제 설정 다시 활성** → 배너 복귀, 조회 실패 시 배너 표시(네트워크 차단으로 확인). 정적 검사(`innerHTML` 등, `console.*`에 키 인자, `user_metadata`, Edge Function 코드의 `?key=`·`console.log(body)`, 저장소 비밀값 스캔). 경계면 대조(api.js ↔ backend changes). M1·M2 회귀(REST 결과 + 작업 목록·STEP 1 화면 1회). 끝에 자기가 만든 QA 설정 삭제 | qa-verifier | `_workspace/M3a/03_qa-verifier_report.md`, `_workspace/M3a/qa/**`(T9~T11·T14 파일 제외), `docs/acceptance.md` | AC-12, AC-13, AC-16 (+ AC-01·02·04·07·08 회귀) / LLM-03,05,06,08, SEC-01 | T11 | 대기 |
| M3a-T13 | 보안 검토(변경분): Vault 사용(키가 함수 인자 외 어디에도 남지 않는지: 감사 detail·오류 메시지·`raise`·Postgres 로그 문장), service 전용 RPC를 관리자·anon이 호출 가능 여부, definer 함수 `search_path`·EXECUTE, `get_llm_notice`로 tier 외 정보 노출 여부, `llm_settings` 직접 접근, 감사 트리거 우회(SQL Editor 외), Edge Function 인증(토큰 없음·만료·pending·suspended·일반 사용자·`user_metadata.role=admin` 계정), CORS, 오류 응답에 Provider 본문·키 포함 여부, `x-goog-api-key` 사용, SSRF(모델명에 `../`·URL 주입), 연결 테스트 남용(간격 우회·동시 요청), 프런트 키 입력칸(자동완성·저장소·메모리 잔존·로그), CSP 변경 효과, SEC-F-12 상한 우회(동시 insert 경합·복제), 무료 티어 배너 우회(실패 시 표시 확인). 실제 키 호출은 최대 2회 | security-reviewer | `_workspace/M3a/04_security-reviewer_findings.md` | SEC-01,02,03,05,06, LLM-03,04,09 / AC-12, AC-13, AC-16 | T12 | 대기 |
| M3a-T14 | **정리·누출 확인**(U12~U14): `m3a_key_leak_check.sql` 실행(가짜·실제 키 접두어 0건, Vault 암호화 확인, orphan 비밀 0) → Edge Function Logs·Postgres Logs에서 `MQ5FAKEKEY`·`AIza` 검색 0건 → 남은 QA·보안 검토 설정 삭제 확인 → **실제 설정이 활성인지 확인** → `suspend_test_admin.sql` → 관리자 목록 결과 기록 | **오케스트레이터+사용자** | `_workspace/M3a/qa/t14_cleanup_leak_check.md` | SEC-01, LLM-04 / AC-12 | T13 | 대기 |
| M3a-T15 | 문서화: README에 "M3a 적용·Edge Function 배포(CLI/대시보드 대안)·관리자 LLM 설정 사용법·무료 티어 배너·키 교체 절차·유료 전환(SEC-05 ④)" 절, CHANGELOG M3a, PROGRESS M3a 행(통과 AC)·이월 보안 표 갱신(SEC-F-12 조치, F-04 일부) | doc-writer | `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M3a 종료 갱신), `_workspace/M3a/05_doc-writer_summary.md` | (문서) AC-12, 13, 16 결과 반영 | T14 | 대기 |

### 실행 차수 (병렬 가능 묶음)

| 차수 | 작업 | 비고 |
|-----|-----|-----|
| 1 | backend T1~T4 한 호출 ∥ frontend T5~T8 한 호출 | 소유 파일 겹침 없음. 프런트는 계약만 보고 구현(목 데이터 금지, 실제 확인은 T9 뒤). 백엔드는 Deno가 없으면 TS 실행 검증 없이 정적 검토만 하고 changes에 "미실행"으로 기록 |
| 2 | T9(오케스트레이터+사용자) | SQL Editor 2회 + fixture 1회, 사용자 터미널 로그인 1회, 배포는 오케스트레이터 |
| 3 | T10(오케스트레이터+사용자) | 실제 관리자 가입·부트스트랩, 실제 키 입력. 화면 수정 요청 시 frontend-dev 재호출 후 다시 확인 |
| 4 | T11 → T12 → T13 → T14 → T15 | QA 실패 시 담당 재호출(최대 2회). Edge Function 수정이면 오케스트레이터가 재배포(명령 1줄) 후 해당 항목만 재검증 |

### 파일 소유권 요약

- backend-dev: `supabase/migrations/20261214000600_*.sql`, `…0700_*.sql`, `supabase/tests/rls/llm_settings.test.sql`, `supabase/tests/rls/project_limits.test.sql`, `supabase/functions/**`, `supabase/config.toml`, `supabase/scripts/{usage_top,m3a_key_leak_check,cleanup_test_data}.sql`, `supabase/tests/rest/**`, `_workspace/M3a/02_backend-dev_changes.md`(T9·T11 절 제외)
- frontend-dev: `web/**`, `_workspace/M3a/02_frontend-dev_changes.md`
- 오케스트레이터(+사용자): `_workspace/M3a/02_backend-dev_changes.md`의 T9·T11 절, `_workspace/M3a/qa/{t9_*,t10_*,t14_*}`, `_workspace/M3a/qa/rls_check_result.json`, `_workspace/M3a/qa/limits_result.json`
- qa-verifier: `_workspace/M3a/03_*`, `_workspace/M3a/qa/**`(위 오케스트레이터 파일 제외), `docs/acceptance.md`
- security-reviewer: `_workspace/M3a/04_*`
- doc-writer: `README.md`, `CHANGELOG.md`, `docs/PROGRESS.md`(M3a 종료 갱신), `_workspace/M3a/05_*`
- planner: 본 파일, `docs/PROGRESS.md`(M3a 시작 표시만)
- prompt-engineer: M3a 작업 없음(연결 테스트 프롬프트는 고정 "ping". 분석·판정·PRD 프롬프트는 M3b)
- M1·M2 마이그레이션(`…0100~0500`)은 고치지 않는다(추가만).

## 사용자 단계 체크리스트 (완료 근거 칸, milestone-planning §1-6)

에이전트는 대시보드·SQL Editor에 접근할 수 없다. 오케스트레이터가 단계를 안내하고, 사용자 보고나 실행 결과를 "완료 근거"에 적는다. 근거가 빈 단계가 있으면 다음 차수로 넘어가지 않는다.

| # | 작업 | 단계 (수행자) | 완료 근거 (기록할 것) |
|---|-----|------------|-----------------|
| U1 | T9 | Vault 확장 확인 (사용자, SQL Editor): `select extname, extversion from pg_extension where extname = 'supabase_vault';` → 1행. 없으면 Database → Extensions에서 `supabase_vault` 켜기 | 쿼리 결과 1행(버전) |
| U2 | T9 | `…0600_llm_settings.sql` → `…0700_project_limits.sql` 적용 (사용자, SQL Editor) | 각 "Success" 보고 + `select count(*) from information_schema.tables where table_name='llm_settings'` = 1 |
| U3 | T9 | Security Advisor 확인 (사용자): 새 경고가 "authenticated가 실행 가능한 definer 함수"(관리자 RPC 6개·`get_llm_notice`)와 `llm_settings` "RLS enabled no policy"(의도) 외에 없는지 | 경고 목록 요약(사용자 보고) |
| U4 | T9 | 사용자 터미널에서 `npx supabase@<T9에서 정한 버전> login` (브라우저 인증. 토큰을 채팅에 붙이지 않음) | 사용자 보고 "로그인 완료" |
| U5 | T9 | 오케스트레이터가 `npx supabase@<버전> functions deploy llm-proxy --project-ref <ref> --use-api` 실행 → 실패 시 대안: 대시보드 Edge Functions → Deploy new function → Via Editor에 `llm-proxy/index.ts`와 `_shared/**` 붙여넣기(사용자) | CLI 출력의 "Deployed Functions" 줄(ref 외 값 없음) 또는 대시보드 목록 보고 |
| U6 | T9 | `ALLOWED_ORIGINS`를 Edge Functions → Secrets에 `http://localhost:5173,http://127.0.0.1:5173`로 설정(사용자, 비밀값 아님). 스모크: 토큰 없이 POST → 401(오케스트레이터) | 설정 보고 + 스모크 HTTP 상태 |
| U6b | T9 | `m2_fixture_artifacts.sql` 1회 (사용자, SQL Editor) | 마지막 select의 fixture 3개 STEP 2 `current` |
| U7 | T10 | 사용자 본인 이메일로 앱 가입(pending) → `bootstrap_admin.sql`의 `v_email` 교체 후 실행 (사용자) | 마지막 select의 관리자 목록(본인 `admin/active`, 테스트 관리자 `suspended`) |
| U8 | T10 | 본인 관리자로 로그인 → `#/admin/llm` → 설정 생성(Gemini·free·한도) + 키 입력 → 저장 (사용자) | 목록의 `••••xxxx`(끝 4자리는 기록하지 않고 "보임"만) 보고 |
| U9 | T10 | 연결 테스트 1회 → 성공·지연 시간 → 활성으로 지정 → 작업 목록 화면에서 배너 확인 (사용자) | "성공 · N ms", 배너 보임 보고. **Gemini 실제 호출 1회 사용** |
| U10 | T11 | `resume_test_admin.sql` (사용자) | 마지막 select에서 테스트 관리자 `active` |
| U11 | T11 | `rls_check.mjs check --llm-live` → 1분 뒤 `limits` (오케스트레이터) | 요약 줄(passed/failed/skipped), 종료 코드 0. **Gemini 실제 호출 1회 사용** |
| U12 | T14 | `m3a_key_leak_check.sql` (사용자, SQL Editor) | 각 검사 행 0건 / Vault 존재 확인 결과 |
| U13 | T14 | 대시보드 Logs: Edge Functions(llm-proxy)·Postgres에서 `MQ5FAKEKEY`, `AIza` 검색 (사용자) | 각 0건 보고(검색 기간 명시) |
| U14 | T14 | 실제 설정 활성 확인(`get_llm_notice` → free·active) → `suspend_test_admin.sql` (사용자) | suspend 스크립트의 관리자 목록(테스트 관리자 `suspended`) |

## 소모성 테스트 데이터·외부 호출 계획 (milestone-planning §1-7)

| 자원 | 소비자별 사용량 | 재생성·복구 방법 |
|-----|--------------|------------|
| **Gemini 실제 키 호출(무료 티어 일일 한도)** | 사용자 T10 1회 · rls_check `--llm-live` 1회(재실행 시 +1) · QA UI 1회 · 보안 검토 최대 2회 → **합계 5회, 상한 8회** | 재생성 불가(일일 한도). 상한을 넘으면 다음 날로 미룸. 가짜 키·`test_throttled`·인증 거부 경로는 Gemini 한도를 쓰지 않음(가짜 키 호출은 Google이 거부, 우리 한도 소모 없음) |
| 실제 LLM 설정(사용자 키) | QA·보안 검토: 연결 테스트와 활성 지정 복구만. **수정·키 교체·삭제 금지** | 실수로 바뀌면 사용자가 T10 U8을 다시 수행(키 재입력) |
| 활성 설정(전체 사용자 배너에 영향) | rls_check(활성 전환 항목)·QA(AC-16 paid 전환) | 각 소비자가 끝에 실제 설정을 다시 활성. T14 U14에서 최종 확인 |
| 가짜 키 설정 | rls_check 실행당 2~3개(`[rls_check M3a]`), QA 2개(`[M3a QA]`), 보안 1~3개(`[sec-review M3a]`) | 각자 끝에 삭제 RPC로 지움. 남으면 `cleanup_test_data.sql` |
| M2 fixture(승인 전 분석) | rls_check `check` 1회당 1개 — T11 1회 + 재실행 예비 1회 → T9 U6b에서 3개 생성 | 모자라면 `m2_fixture_artifacts.sql` 재실행 |
| 작업 생성 속도 상한(SEC-F-12) | `limits` 1회 = 계정 B로 작업 31회 생성 시도(30개 생성 후 소프트 삭제). 일반 `check`와 1분 간격 | 재실행 가능(1분 대기). 소프트 삭제 작업은 cleanup 대상 |
| 테스트 관리자 active 창 | T11 시작(U10) ~ T14(U14) | 중간에 중단되면 즉시 suspend, 재개 시 다시 resume |

## API 계약 (프런트-백엔드 경계)

M1 #1~#13, M2 #14~#25는 그대로 유효하다. 아래는 M3a에서 추가하는 #26~#38이다.

공통 규칙
- 모든 호출은 `web/js/api.js`를 거친다. `{ data, error }`, `error = { code, message(한국어) }`. RPC 오류는 M2 규칙과 같다(`raise exception '<토큰>' using errcode = '<SQLSTATE>'`, 프런트는 토큰으로 문구를 고르고 HTTP 상태로 분기하지 않음).
- 관리자 RPC는 `is_admin()`(status active인 admin)만. 그 밖(일반 사용자·pending·suspended·테스트 관리자 정지 상태) → `42501 forbidden`. anon → 401.
- **키 원문은 #27·#29의 요청 인자로만 들어간다.** 어떤 응답·오류 메시지·감사 detail에도 키 원문이나 끝 4자리 이상의 부분 문자열이 없다. 응답에는 `key_masked`(`'••••' || 끝 4자리`)만.

### llm_settings 컬럼

| 컬럼 | 형식 | 규칙 |
|-----|-----|-----|
| id | uuid pk | |
| name | text | 1~100자, 유일 |
| provider | text | `gemini`/`claude`/`openai`, 생성 뒤 변경 불가 |
| model | text | `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$` (슬래시·URL 불가) |
| stage_models | jsonb | 기본 `{}`, 키는 `analyze`/`assess`/`prd`만, 값은 model 형식 |
| tier | text | `free`/`paid`, 기본 `free` |
| key_secret_id | uuid | Vault 비밀 id. 어떤 API 응답에도 나가지 않음 |
| key_hint | text | 끝 4자리 (응답에는 `key_masked`로만) |
| rpm | int | 1~1000, 기본 10 |
| daily_limit | int | 1~1,000,000, 기본 250 |
| per_user_daily_limit | int | 1~daily_limit, 기본 20 |
| is_active | boolean | 부분 유일 인덱스(true 1개) |
| last_test_at, last_test_ok, last_test_latency_ms, last_test_error | timestamptz, boolean, int, text | Edge Function(#34)만 기록. 키 교체 시 null로 초기화 |
| updated_by | uuid | 마지막 변경 관리자 |
| created_at, updated_at | timestamptz | |

### 계약 표

| # | 엔드포인트/테이블 | 요청 (supabase-js) | 응답 | 오류 |
|---|----|----|----|----|
| 26 | RPC `admin_list_llm_settings` | `rpc('admin_list_llm_settings')` | `[{ id, name, provider, model, stage_models, tier, key_masked, rpm, daily_limit, per_user_daily_limit, is_active, last_test_at, last_test_ok, last_test_latency_ms, last_test_error, updated_by, updated_by_name, created_at, updated_at }]` 활성 먼저, 그다음 `updated_at desc` | `42501 forbidden` |
| 27 | RPC `admin_create_llm_setting` | `rpc('admin_create_llm_setting', { p_name, p_provider, p_model, p_stage_models: {}, p_tier, p_rpm, p_daily_limit, p_per_user_daily_limit, p_api_key })` | #26 행 1개(`is_active=false`). Vault 비밀 생성, 감사 `llm_setting.create` | `22023 invalid_name`·`invalid_provider`·`invalid_model`·`invalid_stage_models`·`invalid_tier`·`invalid_limit`·`invalid_api_key_format`(20~512자, 공백·제어문자 불가) / `23505 duplicate_name` / `42501 forbidden` |
| 28 | RPC `admin_update_llm_setting` | `rpc('admin_update_llm_setting', { p_id, p_name, p_model, p_stage_models, p_tier, p_rpm, p_daily_limit, p_per_user_daily_limit })` (provider·키 없음) | #26 행. 감사 `llm_setting.update`(바뀐 칸의 before/after, 키 관련 칸 제외) | #27 검증 토큰 / `P0002 not_found` / `42501 forbidden` |
| 29 | RPC `admin_rotate_llm_key` | `rpc('admin_rotate_llm_key', { p_id, p_api_key })` | #26 행(새 `key_masked`, `last_test_*` null). `vault.update_secret`, 감사 `llm_setting.key_rotate` detail `{ key_changed: true }` | `22023 invalid_api_key_format` / `P0002 not_found` / `42501 forbidden` |
| 30 | RPC `admin_activate_llm_setting` | `rpc('admin_activate_llm_setting', { p_id })` | #26 행(`is_active=true`), 다른 행은 같은 트랜잭션에서 false. 이미 활성이면 그대로(멱등). 감사 `llm_setting.activate` detail `{ previous_active_id }` | `55000 no_key` / `P0002 not_found` / `42501 forbidden` |
| 31 | RPC `admin_delete_llm_setting` | `rpc('admin_delete_llm_setting', { p_id })` | `{ id }`. Vault 비밀도 삭제, 감사 `llm_setting.delete` detail `{ name, provider, model, tier }` | `55000 setting_active` / `P0002 not_found` / `42501 forbidden` |
| 32 | RPC `get_llm_notice` | `rpc('get_llm_notice')` — anon·authenticated 모두 | `{ active: boolean, tier: 'free'\|'paid'\|null }` 한 개(활성 없음 → `{active:false, tier:null}`). 그 밖의 정보 없음 | 네트워크·기타 → 프런트는 배너 **표시**(fail-safe) |
| 33 | Edge Function `llm-proxy` | `functions.invoke('llm-proxy', { body: { action: 'test', setting_id } })` (Authorization은 supabase-js가 붙임) | 200 `{ ok: true, provider, model, latency_ms }` / 200 `{ ok: false, error_code, latency_ms }` — `error_code`: `invalid_key`(Provider 400/401/403 키 오류), `model_not_found`(404), `rate_limited`(Provider 429), `provider_error`(5xx·기타), `timeout`(15초), `network`, `provider_not_implemented`. 결과는 #34로 `last_test_*`에 기록 | 400 `bad_request`(action·setting_id 형식) / 401 `unauthorized`(토큰 없음·무효) / 403 `forbidden`(관리자 아님·비활성) / 404 `not_found` / 405 `method_not_allowed` / 429 `test_throttled` + `retry_after`(초, 같은 설정 10초 간격) / 500 `internal`. 본문은 `{ error: '<토큰>' }`만, Provider 응답 본문 없음 |
| 34 | 서비스 전용 RPC `llm_claim_test`, `llm_record_test` | Edge Function이 서비스 역할로 호출. `llm_claim_test(p_setting_id)` → `{ provider, model, api_key }`(행 잠금 후 `last_test_at` 10초 간격 검사·갱신) / `llm_record_test(p_setting_id, p_ok, p_latency_ms, p_error)` | 내부용 | 10초 안 재요청 `55000 test_throttled`. **anon·authenticated(관리자 포함) 호출 → 42501** |
| 35 | `llm_settings` 직접 접근 | `from('llm_settings').select/insert/update/delete` | - | anon 401·authenticated(관리자 포함) 403 `42501`. 화면에서 호출하지 않음 — AC-13 거부 테스트용 |
| 36 | `audit_logs` llm 항목 | 관리자 `from('audit_logs').select('*').like('action','llm_setting.%')` | action `llm_setting.create/update/key_rotate/activate/delete`, `actor_id = auth.uid()`(SQL Editor면 null). detail에 키·`key_hint`·`key_secret_id` 없음 | 일반 사용자 `[]` |
| 37 | projects 생성·복제 상한 | M2 #15 insert, #18 `duplicate_project` | 변화 없음 | `54000 project_limit_reached`(삭제되지 않은 작업 200개) / `54000 project_rate_limited`(1분 30건) |
| 38 | 누출 검사 (SQL Editor 전용) | `m3a_key_leak_check.sql` | 검사별 건수 표. 접두어 `MQ5FAKEKEY`(가짜)·`AIza`(Gemini)로만 검색, 키 전체를 스크립트에 넣지 않음 | - |

### 오류 토큰 → 화면 문구 (api.js 표 추가분)

| 토큰 | 문구 |
|-----|-----|
| `invalid_name` | 설정 이름은 1~100자로 입력해 주세요 |
| `duplicate_name` | 같은 이름의 설정이 이미 있습니다 |
| `invalid_provider` | 지원하지 않는 Provider입니다 |
| `invalid_model` | 모델 이름 형식이 올바르지 않습니다 (영문·숫자·점·밑줄·하이픈) |
| `invalid_stage_models` | 단계별 모델 형식이 올바르지 않습니다 |
| `invalid_tier` | 티어는 무료 또는 유료만 선택할 수 있습니다 |
| `invalid_limit` | 호출 한도 값을 확인해 주세요 (사용자별 일일 한도는 일일 한도 이하) |
| `invalid_api_key_format` | API Key 형식이 올바르지 않습니다 (공백 없이 20자 이상) |
| `no_key` | API Key가 없는 설정은 활성으로 지정할 수 없습니다 |
| `setting_active` | 활성 설정은 삭제할 수 없습니다. 다른 설정을 먼저 활성으로 지정해 주세요 |
| `invalid_key` | API Key가 올바르지 않습니다. 키를 교체한 뒤 다시 시험해 주세요 |
| `model_not_found` | 모델을 찾을 수 없습니다. 모델 이름을 확인해 주세요 |
| `rate_limited` | LLM 제공사의 호출 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요 |
| `provider_error` / `network` / `timeout` | LLM 제공사에 연결하지 못했습니다 (응답 없음·시간 초과) |
| `provider_not_implemented` | 이 Provider는 아직 준비 중입니다 |
| `test_throttled` | 같은 설정은 10초에 한 번만 시험할 수 있습니다 ({retry_after}초 뒤) |
| `unauthorized` | 다시 로그인해 주세요 |
| `project_limit_reached` | 작업은 최대 200개까지 만들 수 있습니다. 쓰지 않는 작업을 삭제해 주세요 |
| `project_rate_limited` | 작업을 너무 빠르게 만들고 있습니다. 1분 뒤 다시 시도해 주세요 |

### QA가 쓸 REST 항목 (T4에서 `rls_check.mjs`에 추가, ID는 예시)

| ID | 확인 | 기대 |
|----|-----|-----|
| AC13-01 | A(일반): `GET /rest/v1/llm_settings` | 403 `42501` |
| AC13-02 | anon: 같은 요청 | 401 |
| AC13-03 | 관리자: 같은 요청(직접 테이블) | 403 `42501` (관리자도 RPC로만) |
| AC13-04 | A·pending: 관리자 RPC #26~#31 | `42501 forbidden` |
| AC13-05 | A·관리자·anon: `rpc/llm_claim_test`, `rpc/llm_record_test` | 403/401 `42501` |
| AC13-06 | A·관리자: `PATCH/POST /rest/v1/llm_settings` | 403 `42501` |
| AC12-01 | 관리자: 가짜 키로 #27 → #26 | 응답 전체(JSON 문자열)에 가짜 키 0회, `key_masked` = `••••` + 끝 4자리, `key_secret_id` 키 없음 |
| AC12-02 | 관리자: #29 키 교체 → #26 | `key_masked` 변경, `last_test_*` null, 응답에 새·옛 키 0회 |
| AC12-03 | 관리자: #33 가짜 키 설정 test | 200 `{ok:false, error_code:'invalid_key'}`, 응답에 키 0회 |
| AC12-04 | 관리자: 10초 안 같은 설정 test 재요청 | 429 `test_throttled` |
| AC12-05 | A(일반)·pending·토큰 없음: #33 | 403 / 403 / 401 |
| AC12-06 | (`--llm-live`) 관리자: 활성 실제 설정 #33 | 200 `{ok:true}`, `latency_ms` > 0, #26의 `last_test_ok=true` |
| AC12-07 | 관리자: 입력 검증(#27 잘못된 모델 `../x`, 짧은 키, provider 변경 시도 #28, 한도 per_user > daily) | 각 토큰 |
| AC12-08 | 관리자: `audit_logs` `llm_setting.*` | create/update/key_rotate/activate/delete 각 1건 이상, detail 문자열에 가짜 키·끝 4자리·`key_secret_id` 0회 |
| AC16-01 | anon·A·관리자: #32 | 세 응답 같음, 키는 `active`·`tier`만 |
| AC16-02 | 관리자: 가짜 키 paid 설정 활성 → #32 | `{active:true, tier:'paid'}` → 원래 활성 설정 복구 → 원래 값 |
| LLM06-01 | 관리자: 활성 지정 후 활성 행 수 | 정확히 1 |
| LLM06-02 | 관리자: 활성 설정 #31 | `55000 setting_active` |
| F12-01 | (`limits`) B: 작업 31회 생성 | 31번째 `54000 project_rate_limited`, 이전 30회 성공 |
| 회귀 | M1 38건 + M2 47건 | 모두 pass(fixture 있음, skipped=0) |

## 사용자 결정 (2026-12-14)

| 항목 | 결정 |
|-----|-----|
| C1 배포 방식 | **CLI** (`npx supabase login` 후 `functions deploy --use-api`) |
| C2 키 입력 관리자 | **실제 관리자 부트스트랩** (T10) |
| P6 llm_settings 명세 | **반영** — PRD v2.4 §9 |
| 나머지 C | 작업표 가정대로 |
| 작업표 전체 | **승인** (2026-12-14). 실행: backend T1~T4 ∥ frontend T5~T8 → T9 → T10 → T11 → T12 → T13 → T14 → T15 |

## 확인 필요 / PRD 변경 제안

### 확인 필요

| # | 항목 | 가정(이대로 진행) |
|---|-----|--------------|
| C1 | Edge Function 배포 방식 | **CLI(`npx supabase@<고정> … --use-api`)**. 사용자가 자기 터미널에서 `npx supabase login` 1회, 배포·재배포는 오케스트레이터. CLI가 막히면 대시보드 편집기로 대체(판단 4) |
| C2 | 실제 Gemini 키를 넣을 관리자 계정 | **사용자 본인 이메일로 실제 관리자를 이번에 부트스트랩**(M1부터 남은 사용자 작업도 함께 닫힘). 원하지 않으면 테스트 관리자 resume 창 안에서 입력하고, M6 전에 실제 관리자로 키를 다시 입력 |
| C3 | Vault 쓰기 경로 | definer RPC(판단 1). Edge Function 경유는 홉만 늘고 보호 수준이 같다 |
| C4 | AC-13 판정 기준 | 일반 사용자 REST 조회가 **403 `42501`**(테이블 권한 없음)이면 "거부"로 본다. RLS도 켜져 있고 정책이 없어 이중으로 막힌다. Advisor "RLS enabled no policy"는 의도로 기록 |
| C5 | 배너 표시 범위 | 로그인 전(로그인·가입·재설정)·승인 대기 포함 **모든 화면**. 활성 tier를 anon에게도 알려 주는 것은 배너 문구와 같은 정보라 추가 노출이 없다고 본다 |
| C6 | 배너 예외 상태 | 활성 설정 없음 → 숨김(LLM 호출 불가). 조회 실패 → 표시(fail-safe) |
| C7 | 연결 테스트 남용 방지 | 같은 설정 10초 간격만(서버 강제). 관리자 전용이라 일일 상한은 두지 않음. 보안 검토에서 부족하다고 보면 M3b 카운터와 함께 보강 |
| C8 | 한도 기본값 | RPM 10, 일일 250, 사용자별 일일 20 — 예시일 뿐이며 사용자가 T10에서 **AI Studio의 해당 모델 무료 한도**를 보고 입력. 적용은 M3b |
| C9 | Gemini 모델 드롭다운 | `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemini-2.5-pro` + 직접 입력. T10에서 사용자가 AI Studio 목록과 다르면 알려 주면 상수만 바꿈 |
| C10 | 작업 수 상한 값 (SEC-F-12) | 사용자별 삭제되지 않은 작업 200개, 1분 30건. 사내 사용량 기준이 있으면 반영 |
| C11 | Edge Function JWT 검증 | 함수 안에서 항상 `auth.getUser`로 검증하고, 게이트웨이 `verify_jwt`는 켠다. 새 API 키 체계에서 게이트웨이가 정상 토큰을 거부하면 `verify_jwt=false`로 바꾸고(함수 자체 검증이 남음) T9에 기록 |
| C12 | `SUPABASE_SERVICE_ROLE_KEY` 기본 환경 변수 | Edge Function 기본 제공값을 쓴다. 프로젝트가 새 비밀 키 체계만 쓰도록 설정돼 이 변수가 비어 있으면 T9에서 확인 후 대안(기본 제공 `SUPABASE_SECRET_KEYS` 등)을 backend-dev가 반영 — 사용자가 키를 복사해 넣는 방식은 쓰지 않는다 |
| C13 | Deno 미설치 | Edge Function TS는 로컬 실행 검증 없이 배포 후 REST로 검증(M2의 "빠른 클라우드 적용으로 실제 실행 검증"과 같은 방식). 사용자가 원하면 Deno 설치 후 `deno check` 추가 |
| C14 | pgTAP 2개(`llm_settings`, `project_limits`) | M2와 같이 실행 환경 없음 → REST로 대체, 미검증으로 기록 |
| C15 | `save_input` 바이트 상한(SEC-F-12 ②) | 기존 함수 재작성 위험 때문에 문서화만. 문자 수 제한으로 행당 최대 약 100KB, 작업 200개 상한과 곱해 사용자당 약 20MB 상한이 생긴다 |

### PRD 변경 제안 (사용자 승인 필요, 경미)

| # | 위치 | 제안 | 이유 |
|---|-----|-----|-----|
| P6 | §9 `llm_settings` | 컬럼에 `last_test_at`, `last_test_ok`, `last_test_latency_ms`, `last_test_error`, `created_at`, `updated_at` 추가. RLS 칸을 "admin만 읽기/쓰기 — **테이블 직접 권한 없이 관리자 RPC로만**(키 원문 컬럼 없음, Vault 참조 id도 응답 제외). 활성 설정의 tier만 공개 RPC로 모든 사용자에게 제공(LLM-08 배너용)"으로 보완 | 연결 테스트 결과 표시(LLM-05)와 10초 간격 검사에 마지막 시험 시각이 필요하다. 배너(AC-16)는 llm_settings를 일반 사용자에게 거부(AC-13)하면서도 tier를 알아야 하므로 공개 범위를 명시해야 PRD 안에서 두 AC가 충돌하지 않는다 |

승인되지 않으면 P6은 구현 내부 명세로만 두고 PRD는 그대로 둔다(동작은 같음). §15 마일스톤 내용은 바꾸지 않는다.
