# M3a QA 보고서 — 2026-12-14

환경: Supabase 클라우드(개발 프로젝트, 마이그레이션 0100~0900 + `llm-proxy` 배포본) + 로컬 웹(`127.0.0.1:5173`, 오케스트레이터 소유, 종료하지 않음) + headless Edge 159(CDP, Node 24, 1440x1000, 내가 띄운 포트 9444 인스턴스만 사용 후 종료). 계정: 테스트 관리자(active), A, pending. 비밀번호는 `.env`에서 읽어 입력만 했고 증적에 기록하지 않음(증적 폴더에서 비밀번호·토큰 패턴 0건, `AIza`·`MQ5FAKEKEY`는 "0건" 집계 필드 이름으로만 존재).

`rls_check.mjs`는 다시 실행하지 않았다. REST 판정은 오케스트레이터 결과 `_workspace/M3a/qa/rls_check_result.json`(total 128 / passed 128 / failed 0 / skipped 0), `limits_result.json`(4/4)을 인용한다. UI 판정은 이번에 직접 실행했다.

실제 활성 설정("Gemini API", 사용자 소유)은 수정·키 교체·삭제·활성 전환·연결 테스트 모두 하지 않았다. 관리자 화면 왕복은 `[QA] M3a UI …` 이름의 가짜 키(`MQ5FAKEKEY-` 접두, 실행 시 무작위 생성) 설정으로만 했고 끝에 삭제했다(목록 1개 = 실제 설정만, `get_llm_notice` = `{free, active:true}` 재확인). Gemini 실제 호출 0회(가짜 키 호출은 Google이 거부하며 쿼터를 쓰지 않음).

## 요약: 통과 3 (AC-12, AC-13, AC-16) / 실패 0 / 미검증 0 (AC 단위) + M1·M2 회귀 통과 — 단, 아래 "미검증 세부"와 부가 관찰 3건 참고

| AC | 결과 | 근거(명령·응답·경로) | 실패 시 재현 방법 | 담당 |
|----|-----|------------------|--------------|-----|
| AC-12 관리자 키 입력 → 연결 테스트, 이후 화면·API에는 `••••abcd`만 | **통과** | **UI**(`qa/ac12_ui_result.json` 전 항목 PASS): ① 실제 설정 행 `••••`+끝4자리만, 연결 테스트 칸 "✓ 성공 · 857ms"(REST AC12-06 결과 표시), 활성 행 삭제 버튼 비활성·"활성으로 지정" 없음 `ac12_01`. ② 새 설정 폼: 키 칸 `type=password`, `autocomplete=off`, `spellcheck=false`, `value`·`name` 속성 없음 `ac12_02`. ③ 가짜 키로 저장 → 제출 직후 키 칸 비어 있음, 목록 `••••gLDZ`(끝 4자리), 안내문 "(API Key ••••gLDZ)"에 원문 없음 `ac12_03`. ④ 연결 테스트 → 진행 중 버튼 "시험 중…" 비활성 + "연결 테스트 중… (최대 15초)" → "✕ 실패 · API Key가 올바르지 않습니다. 키를 교체한 뒤 다시 시험해 주세요 (135ms)" = `invalid_key` 매핑, 앱 정상 `ac12_04`. ⑤ 1.5초 안 재시험 → "같은 설정은 10초에 한 번만 시험할 수 있습니다 (9초 뒤)" + 버튼 비활성, 이후 자동으로 다시 활성 `ac12_05`. ⑥ 수정: 키 칸 없음, RPM 7로 변경 반영, 마스킹 유지 `ac12_06`. ⑦ 키 교체: 확인창 "API Key를 교체할까요?"(처음 포커스 "취소") `ac12_07` → 새 키 창(키 칸 포커스), 짧은 키 → 칸 비움 + 거부 `ac12_08`, 올바른 키 → 칸 비움·마스킹 `••••gLDZ`→`••••Ggim`·시험 결과 "아직 시험하지 않음"으로 초기화 `ac12_09`. ⑧ 삭제: 확인창(처음 포커스 "취소") `ac12_10` → 목록에서 사라짐 `ac12_11`. **키 비노출 검사**: 단계마다(생성 직후·시험 후·교체 후·최종) DOM(outerHTML)·모든 input 값·localStorage·sessionStorage·쿠키·URL에서 가짜 키 2개·`MQ5FAKEKEY`·`AIza` **0건**. Edge가 받은 supabase 응답 본문 29개 전체에 가짜 키·`MQ5FAKEKEY`·`AIza`·`key_secret_id`·`key_hint` **0건**. 키 원문이 들어간 요청은 `POST rpc/admin_create_llm_setting` 1건, `POST rpc/admin_rotate_llm_key` 1건뿐(요청 본문), URL·다른 요청 0건. 콘솔 2줄(브라우저 429 리소스 로그, `[api:testLlmConnection] Object`)에 키 0건. **REST**(rls_check_result.json, 모두 pass): AC12-01(생성→목록 `key_masked`=`••••`+끝4, `key_secret_id` 없음), 02(교체: 마스킹 변경·`last_test_*` null·새·옛 키 0회), 03(가짜 키 test → 200 `{ok:false,error_code:'invalid_key'}`), 04(429 `test_throttled`, `retry_after:10`), 05(일반 사용자·pending 403, 토큰 없음 401), 06(실제 키 연결 성공 `gemini-3.5-flash-lite` 857ms), 07a~k(입력 검증 토큰 11종), 08(감사 8건, detail에 키·끝4자리·`key_secret_id` 없음), 09a~d(400/404/405), 10, 11 | - | - |
| AC-13 일반 사용자 토큰으로 `llm_settings` 조회 → 거부 | **통과** | **REST 11건 인용**(rls_check_result.json): AC13-01 A GET → 403 `42501 permission denied for table llm_settings`, 02 anon → 401 `42501`, 03 관리자 직접 조회도 403 `42501`, 04a·04b A·pending가 관리자 RPC 6개 호출 → 모두 `403 42501 forbidden`, 05a·05b·05c 서비스 전용 RPC(`llm_claim_test`·`llm_record_test`)를 A·관리자·anon이 호출 → 403/403/401 `42501`, 06a·06b A·관리자 직접 POST/PATCH/DELETE 403 `42501`, 07 A의 `llm_setting.*` 감사 조회 0건. **UI**(`qa/ac16_ac13_ui_result.json`): A가 `#/admin/llm` 직접 입력 → `#/projects` + "관리자만 볼 수 있습니다", 상단바 "관리자" 링크 없음, 그 사이 `rpc/admin_*`·`llm-proxy` 요청 0건 `qa/ac13_01_user_admin_llm_blocked.png`. `#/admin` → `#/projects`. pending가 `#/admin/llm` → `#/pending` | - | - |
| AC-16 tier=free 활성 시 모든 사용자 화면 배너 | **통과** | 실제 활성(free) 상태에서 8곳 모두 배너 1개(`body` 첫 요소, `#app` 밖, 맨 위 고정 top=0·높이 39px, `role=region`, `aria-label=무료 티어 경고`, 닫기 버튼 없음, `data-notice=free`), 문구 **"⚠ 무료 티어 사용 중 — 기밀·개인정보 입력 금지"**(PRD LLM-08 문구와 일치): 로그인 `ac16_01_login_banner.png`, 가입 `ac16_02_signup_banner.png`, 비밀번호 재설정 `ac16_03_reset_banner.png`, 일반 사용자 작업 목록 `ac16_04_user_projects_banner.png`, 일반 사용자 작업 화면 STEP 1 `ac16_05_user_workspace_banner.png`, 관리자 작업 목록 `ac16_06_admin_projects_banner.png`, 관리자 화면 `ac16_07_admin_llm_banner.png`, 승인 대기 `ac16_08_pending_banner.png`. **조회 실패 fail-safe**: `*get_llm_notice*` 요청 차단 후 새로고침 → 배너 표시(`data-notice=error`) `ac16_09_notice_fail_safe.png`. **REST**(rls_check_result.json): AC16-01(anon·A·관리자 응답 동일, 키는 `active`·`tier`만), AC16-02(가짜 키 paid 설정 활성 → `{active:true,tier:'paid'}`), AC16-03(원래 설정 복구 → `{free, active:true}`), LLM06-01(활성 행 정확히 1), LLM06-02(활성 삭제 `55000 setting_active`), LLM06-03. 이번 QA 종료 시 `get_llm_notice` = `{tier:free, active:true}` | - | - |

### 미검증 세부 (AC 판정에는 영향 없음, 사유 명시)

| 항목 | 사유 |
|-----|-----|
| paid 활성 상태의 화면에서 배너 사라짐(UI), 관리자 화면에서 "활성으로 지정" 직후 배너 즉시 갱신(B7) | 실제 활성 설정을 건드리지 않는 제약. 가짜 설정 활성 전환 UI는 생략(지시). 서버 쪽은 REST AC16-02·03으로, 프런트 판정 규칙(paid → 숨김, active:false → 숨김, 형태 이상 → 표시)은 frontend-dev의 CDP Fetch 확인에 의존 — 내가 독립 재현하지 않음 |
| 실제 키 연결 테스트 UI 왕복(성공 "성공 · N ms" 클릭 실행) | 연결 테스트 금지 제약. 성공 상태 렌더링은 실제 설정 행의 "✓ 성공 · 857ms · 18:26"으로 확인했고, 실제 호출 성공은 REST AC12-06(857ms)을 인용 |
| 활성 지정·키 교체 확인창 중 "활성으로 지정" 대화상자(L10), 사용자 지정 모델 입력 오류(L5·L6) 등 폼 검증 세부 | 이번 UI 범위 밖(frontend-dev 하네스 확인 있음, 실제 서버 대상 미실행). AC 판정 항목 아님 |
| 모바일 폭 레이아웃, 접근성 도구 점검 | 미실행 |
| pgTAP(`llm_settings.test.sql`, `project_limits.test.sql`) | 실행 환경 없음. REST 결과로 대체(C14) |
| Edge Function·Postgres 로그에 키 없음 | 대시보드 접근 불가 → T14(U13) 몫 |

## M1·M2 회귀

| 항목 | 결과 | 근거 |
|-----|-----|-----|
| REST 회귀 M1 38 + M2 47 + M3a 43 = 128건 | 통과 | rls_check_result.json 128/128, skipped 0 (AC-01·02·04·07·08 포함). `limits` 4/4(F12-01: 30개 생성 후 31번째 `54000 project_rate_limited`, F12-02 복제 거부, F12-03 소프트 삭제 30건) |
| AC-01·02 UI | 통과 | pending 로그인 → `#/pending`, 가입 화면 표시, 승인 대기 화면 `ac16_08`, pending가 `#/admin/llm` 시도 → `#/pending`. (AC-01 가입 제출 차단 UI는 이번에 재실행하지 않음 — REST AC-01 1건 pass와 M2 UI 결과) |
| AC-04·07 UI | 부분 확인 | A의 작업 목록 17건 표시, 작업 STEP 1 사이드바 5개 `✓ ↻ 🔒 🔒 🔒`(재실행 필요 ↻·잠금 문구) 및 입력 3칸 표시. 승인·잠금 전환과 재로그인 데이터 동일성은 이번에 UI로 재실행하지 않음(REST AC04 12건·AC07 5건 pass) |
| 로그인·로그아웃·active 계정 `#/pending` 접근 | 통과 | 로그인 후 `#/projects`, `#/pending` → `#/projects`, 로그아웃 → `#/login` (`qa/reg_m1_list.png`) |
| 관리자 로그인 | 통과 | 관리자 상단바 "관리자" 링크, `#/admin/llm` 열림 `ac16_07` |

## 정적 검사 결과

| 검사 | 결과 |
|-----|-----|
| `grep innerHTML web/js` (render.js 제외) | 0건 통과. `outerHTML|insertAdjacentHTML|document.write|eval(|new Function` 0건 |
| 비밀값 `AIza[…]{20,}|sk-…|service_role` (web/ docs/ README.md) | 5건 매치, 모두 비밀값 아님(config.js 주석 2, main.js 비밀 키 거부 조건·안내 2, README 안내 1) — M2와 같음. 실제 키 값 0건. 통과 |
| `TODO(mock)` web/js | 0건 통과 |
| `localStorage|sessionStorage` web/js | 0건 통과 |
| `user_metadata` web/js | 0건. Edge Function에는 `_shared/auth.ts:12` 주석에서 "쓰지 않는다"는 설명뿐, 코드 사용 0건 |
| `style=` 속성(web/js, CSP 영향) | 0건 |
| **SQL 정규식 수량자 `{m,n}` n>255** (`supabase/**/*.sql`, `\{[0-9]*,?[0-9]{3,}\}`) | 코드 0건 통과. 매치 2건은 모두 설명 주석(`…0600:362`, `…0800:5`, 정규식을 `+` + `char_length`로 바꾼 사연). 재작업 1 재발 없음 |
| Edge Function `?key=`·`console.log(body)`·키 로그 | `?key=` 0건(주석 2줄은 금지 설명). `console.log`는 `llm-proxy/index.ts:30` 한 곳, 필드 JSON(`fn,event,setting_id,provider,ok,error_code,provider_status,latency_ms`)만, 본문·키 없음 |
| 웹·문서·증적 비밀값 스캔 | `web/ docs/ README.md CHANGELOG.md _workspace/M3a/qa/`에서 `AIza`+20자 이상 0건, 가짜 키 원문(`MQ5FAKEKEY-`+8자 이상) 0건(보고서·계획·테스트 코드의 접두어 언급과 `rls_check.mjs`의 생성 코드·`m3a_key_leak_check.sql`의 접두어 검색만 존재). 증적 폴더에 토큰(`eyJ`·`access_token`·`refresh_token`)·테스트 비밀번호 0건 |
| `console.*` 키 인자 | `api.js`의 `console.error` 호출은 `[api:ctx]` + 오류 객체이며, 키를 쓴 호출은 `normalizeLlmError`에서 `{code, message}`만(키 지움, 200자). `console.log/info/debug/warn` 0건. 실행 중 콘솔 키 0건 |
| CSP | `script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`, 페이지·로그인·관리자 화면 모두 정상 로드(CSP 위반 로그 없음, 콘솔 항목은 429 리소스 로그와 `testLlmConnection` 오류 로그 2줄) |

## 경계면 불일치

대조: `web/js/api.js`(#26~#33 래퍼) ↔ backend changes §2 "RPC 반환 형태"·D1~D10 ↔ 이번 UI 실행에서 Edge가 받은 응답 본문 29건 ↔ rls_check_result.json.

| 호출 | 프런트가 읽는 것 | 실제 응답 | 판정 |
|-----|--------------|---------|-----|
| #26 `admin_list_llm_settings` | 배열, 행의 `key_masked`·`last_test_*`·`is_active` 등 | 배열(M3A-00: rows 1, active 1), `key_secret_id`·`key_hint` 없음. UI 6회 호출 정상 렌더 | 일치 |
| #27 `admin_create_llm_setting` | 객체 1개의 `name`·`key_masked`·`id` | 객체(AC12-01). UI 안내문에 `name`·`key_masked` 정상 | 일치 |
| #28 update(RPC `p_provider` 선택 인자 추가, D3) | 객체 | UI에서 RPM 변경 정상 반영, 활성 여부 무관 | 일치(계약 외 선택 인자, 프런트 영향 없음) |
| #29 `admin_rotate_llm_key` | 객체 `key_masked`, `last_test_*` null | UI에서 마스킹 갱신·시험 결과 초기화 | 일치 |
| #31 `admin_delete_llm_setting` | `{id}` | UI 삭제 정상, REST AC12-11 `{id}` | 일치 |
| #32 `get_llm_notice` | `{active, tier}` | `{"tier":"free","active":true}`(키 순서 다름, 무관) | 일치 |
| #33 `llm-proxy` 200 `{ok:false,error_code,latency_ms}` | 오류 코드 → 한국어 문구 | `invalid_key` → "API Key가 올바르지 않습니다…(135ms)" | 일치 |
| #33 429 | 본문 `error`, `retry_after` | `{error:'test_throttled', retry_after:10}`, 화면 "(9초 뒤)" + 버튼 비활성 후 복구 | 일치 |
| 오류 형태 | `message`=토큰 정확 일치 시 문구 | `22023`·`23505`·`55000`·`42501`은 토큰 message, 직접 테이블 거부만 `permission denied …`(SQLSTATE 매핑) | 일치 |

불일치 없음.

## 부가 관찰 (실패 아님, 판단은 오케스트레이터)

1. **임시 안내 잔존(경미)** — 관리자 화면에서 재시험으로 `test_throttled` 안내 "(9초 뒤)"가 뜬 뒤, 같은 행을 "수정" 저장하면 목록은 다시 읽는데 행 안내가 "같은 설정은 10초에 한 번만 시험할 수 있습니다 (9초 뒤)"로 남아 있다(키 교체 후에는 사라짐). 버튼은 이미 다시 활성이라 실제 동작 영향은 없고 안내 문구만 낡음. 재현: 가짜 설정 → 연결 테스트 2번 연속 클릭 → "수정" → RPM 변경 저장 → 행 안내 확인. 담당 frontend-dev(`web/js/admin/llm.js`의 `rowNotes` 정리). 우선순위 낮음.
2. **`.notice--warn` 대비 3.25:1(AA 미달)** — frontend-dev changes에서 이미 보고된 M1부터의 토큰. 관리자 화면 "활성 설정" 안내 상자에도 쓰임(`ac16_07`의 옅은 주황 상자). 별도 결정 필요.
3. **키 입력칸 `autocomplete="off"`** — 계획은 `new-password`, 지시로 `off`로 변경(frontend-dev 차이 7). 이번 실행에서 저장된 비밀번호 자동 입력은 관찰되지 않음(headless라 브라우저 비밀번호 관리자 미동작, 실제 Chrome 계열 동작은 미검증). 보안 검토(T13) 확인 대상.

## T14 사전 확인 — `supabase/scripts/m3a_key_leak_check.sql` (SQL Editor 전용, 내가 실행하지 않음)

실행할 항목(파일 전체 붙여넣기 → Run → 마지막 표 `no, item, found, expected, ok`에서 `ok` 열 모두 true):

| 번호 | 확인 | 기대 | 이번 QA와의 관계 |
|-----|-----|-----|---------------|
| 1 | `llm_settings` 행 JSON에 `MQ5FAKEKEY`·`AIza` | 0 | QA 설정은 삭제됨 |
| 2·2b | `audit_logs.detail` 전체·llm 항목에 키·`key_secret_id` 같은 칸 이름 | 0 | QA가 create·update·key_rotate·delete 감사 4건 추가함(연결 테스트는 감사 제외) |
| 3 | `vault.secrets.secret`(암호문)에 평문 키 접두어 | 0 | |
| 4 | Vault 복호화 일치 건수(값 미출력) | 1 이상(실제 설정) | 암호화 저장 확인 |
| 5 | `llm_settings` 컬럼에 키 계열 칸 | 0 | |
| 6 | 고아 Vault 비밀 | 0 | QA가 만든 가짜 키 비밀 2개(생성 1 + 교체 1, 교체 시 옛 것은 삭제) 모두 정리됐는지 여기서 확인. 0이 아니면 `llm_setting_` 이름 비밀 목록(파일 하단 select)으로 확인 |
| 7 | Vault 비밀 없는 설정 | 0 | |
| 8 | 남은 테스트 설정(`[rls_check M3a]`·`[M3a QA]`·`[sec-review M3a]` 등 접두) | 0 | **주의**: 이번 QA 설정 접두는 `[QA] M3a UI …`이며 삭제 확인함(목록 1개). 8번 검색 패턴에 `[QA]`가 없으면 잡히지 않으니 `llm_settings` 이름 목록으로도 눈으로 확인 |
| 9 | 활성 설정 수 | 1 | |
| 10 | `pg_stat_statements` 문장 | 0(확장 없으면 건너뜀) | |

추가로 U13(대시보드 Logs에서 `MQ5FAKEKEY`·`AIza` 검색, Edge Functions·Postgres, 검색 기간 명시: 2026-12-14 하루 전체)과 U14(`select public.get_llm_notice();` → `{"active": true, "tier": "free"}` 확인 후 `suspend_test_admin.sql`)가 이어진다. **테스트 관리자는 아직 active** — 보안 검토(T13)가 끝날 때까지 유지.

## 남긴 테스트 데이터

- LLM 설정·Vault 비밀: 없음(`[QA] M3a UI rFZczr` 설정은 UI에서 삭제, 목록이 실제 설정 1개만 남은 것을 UI로 확인. Vault 비밀은 U12 6번으로 확인 필요).
- 감사 로그: `llm_setting.create/update/key_rotate/delete` 4건 추가(변경 금지 테이블이라 남음).
- 연결 테스트: 가짜 키로 `llm-proxy` 2회(1회 200 invalid_key, 1회 429). 실제 Gemini 호출 0회.
- 작업·사용자 데이터 생성 없음(A·pending·관리자는 읽기만, 로그인·로그아웃만 수행). 모든 계정 로그아웃 상태로 종료. 내가 띄운 Edge(포트 9444)는 종료했고 웹 서버(5173)는 그대로 둠(HTTP 200 확인).
- 테스트 관리자: active 유지(T14까지).

## 증적 파일

`C:\AIAgent\MainQuest_5_Harness\_workspace\M3a\qa\` — `ac12_01~11_*.png`, `ac12_ui_result.json`, `ac13_01_user_admin_llm_blocked.png`, `ac16_01~09_*.png`, `ac16_ac13_ui_result.json`, `reg_m1_list.png`. (REST 인용 원본: `rls_check_result.json`, `limits_result.json`, `rls_check_stdout.txt`, `limits_stdout.txt`.)

## 회귀 확인 (이전 실패 항목)

이전 QA 실패 항목 없음(M1·M2 모두 실패 0). 재작업 1~3(정규식 반복 상한, 서비스 키 선택, `profiles` service_role grant)이 반영된 상태에서 이번 UI 왕복에서 생성·키 교체·연결 테스트(가짜 키 → 200 invalid_key) 모두 정상 동작함을 확인했다(`2201B`·`internal 500` 재현 없음).
