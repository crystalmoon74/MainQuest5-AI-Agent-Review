# M3a frontend-dev 변경 내역: M3a-T5, T6, T7, T8

작성: frontend-dev · 2026-12-14 · 근거: `_workspace/M3a/01_planner_tasks.md`(작업표, 계약 #26~#38, 오류 토큰 표, C5·C6·C9, 사용자 결정), PRD v2.4 §5.6·§10·§12 SEC-05, `docs/design/t10_*.png`(기준 화면), `.claude/skills/frontend-conventions/SKILL.md`

목(mock) 응답 없음. `// TODO(mock)` 없음. 모든 M3a 호출은 계약 표대로 작성한 실제 supabase-js 호출이다(RPC는 `rpc()`, 연결 테스트는 `functions.invoke('llm-proxy', …)`). 백엔드(…0600·…0700, `llm-proxy`)가 클라우드에 적용되기 전이라 **관리자 화면의 실제 서버 동작은 확인하지 못했다**(§6). 화면 동작은 임시 하네스(가짜 ctx)로 확인했고 하네스는 삭제했다.

## 1. 변경 파일

| 파일 | 작업 | 내용 |
|-----|-----|-----|
| `web/js/api.js` | T5 | 계약 #26~#33 래퍼 8개(`listLlmSettings`, `createLlmSetting`, `updateLlmSetting`, `rotateLlmKey`, `activateLlmSetting`, `deleteLlmSetting`, `getLlmNotice`, `testLlmConnection`) + `LLM_TOKEN_MESSAGES`(오류 토큰 표) + `llmErrorMessage()`·`throttledMessage()` + `hasClient()`. #37 토큰(`project_limit_reached`·`project_rate_limited`)을 M2 `TOKEN_MESSAGES`에 추가(작업 생성·복제 화면은 그대로 이 문구를 보인다) |
| `web/js/router.js` | T6 | `ADMIN_ROUTES`(Map, `/admin/llm` → `llm`), `ADMIN_HOME`. `#/admin/llm` → `{name:'admin', section:'llm'}`, `#/admin` → `{name:'admin', section:null}`(첫 관리자 화면으로) |
| `web/js/main.js` | T6·T7 | ① 관리자 분기: active이고 `role==='admin'`일 때만 `ADMIN_VIEWS[section]`. 아니면 `#/projects` + "관리자만 볼 수 있습니다". 비로그인·pending·suspended는 기존 규칙(`#/login`·`#/pending`)이 먼저 걸린다 ② **무료 티어 배너 앱 셸**: 최상위 창일 때만 `body` 맨 앞에 배너 1개 설치(`#app` 밖이라 화면이 바뀌어도 남음). 부팅(클라이언트 생성 직후) + 라우트 전환마다 `getLlmNotice()`(성공 결과만 30초 캐시, 8초 시간 초과), `ctx.refreshNotice({force})` 제공 ③ 설정 오류·클라이언트 생성 실패 화면에서도 배너 표시(fail-safe) |
| `web/js/components/topbar.js` | T6 | 관리자(role=admin AND status=active)에게만 "관리자" 링크(→ `#/admin/llm`). 관리자 화면에서는 `aria-current="page"` |
| `web/js/admin/nav.js` (새 파일) | T6 | 관리자 하위 메뉴. `ADMIN_NAV` 배열(항목 1개 "LLM 설정"), `createAdminNav(activePath)`, `isAdminProfile(profile)`. M4는 배열에 항목만 추가 |
| `web/index.html` | T6 | CSP `script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/`(경로 고정, SEC-F-04 일부). 주석 보강 |
| `web/js/components/banner.js` | T7 | 앱 셸용으로 다시 씀. 고정 문구 "무료 티어 사용 중 — 기밀·개인정보 입력 금지", 닫기 없음, `role="region"` + `aria-label="무료 티어 경고"`, `set(visible, reason)`. QA 확인용 `data-notice` = `pending`/`free`/`paid`/`none`/`error` |
| `web/js/projects/list.js`, `web/js/workspace/workspace.js` | T7 | 화면별 배너 자리(`createBanner`) 제거 |
| `web/js/admin/llm.js` (새 파일) | T8 | `#/admin/llm` 화면(목록·행 동작·활성 요약·확인 대화상자) |
| `web/js/admin/llm-form.js` (새 파일) | T8 | 생성·수정 폼, API Key 교체 대화상자, Provider·모델 상수(C9) |
| `web/css/app.css` | T7·T8 | 배너(`--warn` 배경 + `--text` 글자, sticky, 프레임 안 숨김), 관리자 레이아웃(좌측 240px 메뉴 + 중앙 카드, T10 기준 화면의 사이드바·카드 모양), 설정 행 카드·배지(활성·무료·유료)·`key-mask`·폼 그리드·라디오, 760px 이하 1열 |

## 2. 호출하는 API와 기대 응답 (계약 대비)

| 계약 # | api.js 함수 | 호출 | 화면 처리 |
|-------|-----------|-----|---------|
| 26 | `listLlmSettings()` | `rpc('admin_list_llm_settings')` | 행마다 계약 #26 열만 골라 화면에 넘김(화이트리스트). `key_masked`가 `••••`+0~4자 형식이 아니면 `••••`로만 표시. `forbidden` → 목록 화면으로 + "관리자만 볼 수 있습니다" |
| 27 | `createLlmSetting({name, provider, model, stageModels, tier, rpm, dailyLimit, perUserDailyLimit, apiKey})` | `rpc('admin_create_llm_setting', { p_name, p_provider, p_model, p_stage_models, p_tier, p_rpm, p_daily_limit, p_per_user_daily_limit, p_api_key })` | 성공: "…설정을 만들었습니다 (API Key ••••abcd). 연결 테스트를 실행한 뒤 활성으로 지정하세요." → 목록 다시 읽기, 새 행의 "연결 테스트"에 포커스 |
| 28 | `updateLlmSetting({id, name, model, stageModels, tier, rpm, dailyLimit, perUserDailyLimit})` | `rpc('admin_update_llm_setting', { p_id, p_name, p_model, p_stage_models, p_tier, p_rpm, p_daily_limit, p_per_user_daily_limit })` | 성공 안내 → 목록 다시 읽기. 활성 행이면 `refreshNotice({force:true})` |
| 29 | `rotateLlmKey(id, apiKey)` | `rpc('admin_rotate_llm_key', { p_id, p_api_key })` | 성공: "…API Key를 교체했습니다 (••••wxyz). 연결 테스트를 다시 실행해 주세요." |
| 30 | `activateLlmSetting(id)` | `rpc('admin_activate_llm_setting', { p_id })` | 성공 → `refreshNotice({force:true})` + 목록 다시 읽기 |
| 31 | `deleteLlmSetting(id)` | `rpc('admin_delete_llm_setting', { p_id })` | 응답 `{id}`(없으면 요청 id). 활성 행은 버튼 비활성 + 화면에서도 막음 |
| 32 | `getLlmNotice()` | `rpc('get_llm_notice')` | `{active:boolean, tier:'free'|'paid'|null}`만 읽음. 형태 검사(active가 boolean이 아님, tier가 다른 값, active=true인데 tier=null) 실패 → 오류 → 배너 표시 |
| 33 | `testLlmConnection(settingId)` | `functions.invoke('llm-proxy', { body: { action: 'test', setting_id } })` | 200 `{ok:true}` → "성공 · N ms" / 200 `{ok:false, error_code}` → "실패 — {오류표 문구} (N ms)" / 4xx·5xx는 본문 `{error}` 토큰으로 문구 선택. `test_throttled` → "(N초 뒤)" + 그 행의 버튼을 N초(본문 `retry_after`, 없으면 `Retry-After` 헤더, 둘 다 없으면 10초) 비활성 |
| 37 | (기존 `createProject`, `duplicateProject`) | 변화 없음 | `project_limit_reached`·`project_rate_limited` 문구 |
| 35·36·38 | (화면에서 호출하지 않음) | | |

### 오류 정규화 (`normalizeLlmError`)
1. `error.message`가 `LLM_TOKEN_MESSAGES` 키와 **정확히 같으면** 그 문구, `code`=토큰.
2. 아니면 SQLSTATE: `P0002`→`not_found`("설정을 찾을 수 없습니다. 새로고침해 주세요"), `42501`→`forbidden`("관리자만 사용할 수 있습니다"), `23505`→`duplicate_name`.
3. 네트워크 → `network_error`(M1 네트워크 문구). 그 밖 → 일반 문구. HTTP 상태로는 분기하지 않는다(Edge Function 오류는 본문 토큰이 없을 때만 401/403/404/429 상태로 보조 분기).
4. `last_test_error`·`error_code`는 `llmErrorMessage()`로만 문구화하고, 모르는 값은 "연결 테스트에 실패했습니다 (알 수 없는 오류)" — 서버 문자열을 그대로 보이지 않는다.

### 키 원문 취급 (SEC-01, LLM-03)
- 키는 `createLlmSetting`·`rotateLlmKey`의 인자로만 들어가 그 호출의 rpc 인자로만 쓰인다. 모듈 변수·반환값·오류 객체에 넣지 않는다.
- 이 두 함수가 실패하면 원문 오류 객체를 콘솔에 찍지 않고 `{code, message}`만 찍는다. message에서 키 문자열은 `[REDACTED]`로 지우고 200자로 자른다(details·hint는 찍지 않음).
- Edge Function 오류는 `{name, status, token}`만 찍는다(본문 원문 없음).
- 입력칸(`llm-form.js`): `type="password"`, `autocomplete="off"`, `spellcheck="false"`, `autocapitalize="off"`, `autocorrect="off"`, `name`·`value` 속성 없음, 비밀번호 관리자 무시 힌트(`data-lpignore`, `data-1p-ignore`, `data-form-type="other"`). **제출 순간 값을 지역 변수로 읽고 칸을 바로 비운다**(화면 검증 실패·서버 실패·성공 모두). 교체 대화상자는 닫힐 때(취소·Esc 포함)도 비운다.

### 계약과의 차이 (backend 영향 없음, 기록만)
1. **RPC 반환 형태를 둘 다 받는다**: #27~#31·#32가 객체(composite/jsonb)든 배열(setof)이든 첫 행을 쓴다(`oneRow`). #26이 객체 1개로 오면 배열 1개로 감싼다.
2. **#26 응답 화이트리스트**: 계약 열 외의 칸(`key_secret_id`, `key_hint` 등)이 섞여 와도 화면으로 넘기지 않는다. 다만 **네트워크 응답 본문에는 그대로 남으므로** 서버가 보내지 않아야 한다(AC12-01 REST 검사 대상).
3. **#31 응답이 비어도 성공으로 본다**(요청 id를 돌려줌).
4. **화면 검증은 서버와 같은 기준**(이름 1~100자, 모델 정규식, 단계별 모델 3키, RPM 1~1000, 일일 1~1,000,000, 사용자별 ≤ 일일, 키 20~512자·공백/제어문자 불가). 최종 판정은 서버 토큰.
5. **Provider·모델 선택**: 화면은 `gemini`만 고를 수 있고 Claude·OpenAI는 "(준비 중)" 비활성. 수정 폼은 Provider를 바꾸지 않는다(#28에 `p_provider` 없음).
6. **토큰 표 밖의 공통 토큰 문구**를 화면용으로 정했다: `forbidden`("관리자만 사용할 수 있습니다"), `not_found`("설정을 찾을 수 없습니다…"), `bad_request`·`method_not_allowed`, `internal`. Edge Function이 404인데 본문 토큰이 없으면(함수 미배포) "연결 테스트 기능을 찾을 수 없습니다. Edge Function 배포 상태를 확인해 주세요".
7. **키 입력칸 `autocomplete`**: 작업표 T8은 `new-password`, 오케스트레이터 지시는 `off`. **지시대로 `off`**로 했다. `off`는 Chrome 계열이 비밀번호 칸에서 무시할 수 있어 저장된 로그인 비밀번호가 자동 입력될 여지가 있다(같은 폼에 아이디 칸이 없어 가능성은 낮고, 들어가도 서버 형식 검사 대상). `new-password`는 자동 입력은 막지만 "강력한 비밀번호 제안"이 뜬다. 보안 검토에서 바꾸라고 하면 `llm-form.js`의 `keyInput()` 한 줄만 바꾸면 된다.

## 3. 화면별 확인 경로와 기대 동작

준비: `python -m http.server -d web 5173 --bind 127.0.0.1` → `http://localhost:5173/`. ★ = T9(백엔드 적용) 뒤에만 확인 가능, ◆ = 관리자(실제 관리자 T10 / 테스트 관리자 T11~T14) 필요.

### 라우팅·관리자 가드 (T6)

| # | 경로·조작 | 기대 동작 |
|---|---------|---------|
| G1 | 일반 사용자 A로 로그인 → 주소창 `#/admin/llm` | `#/projects`로 이동 + 빨간 안내 "관리자만 볼 수 있습니다". `admin_list_llm_settings`·`llm-proxy` 요청 0건. 상단바에 "관리자" 링크 없음 |
| G2 | A로 `#/admin` | G1과 같음 |
| G3 | 비로그인 `#/admin/llm` | `#/login` |
| G4 | pending·suspended 계정 `#/admin/llm` | `#/pending` |
| G5 ◆ | 관리자(admin·active) 로그인 | 상단바 이름 왼쪽에 "관리자" 버튼. 누르면 `#/admin/llm`, 버튼이 강조(`aria-current="page"`) |
| G6 ◆ | 관리자 `#/admin` | `#/admin/llm`으로 바뀜 |
| G7 ★ | 화면 가드를 우회해 일반 사용자 토큰으로 #26~#31 호출 | 서버 `42501 forbidden`(REST AC13-04). 화면은 이 오류를 받으면 목록으로 보낸다 |
| G8 | 페이지 소스 CSP | `script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/` — supabase-js 정상 로드, 콘솔에 CSP 위반 0건 |

### 무료 티어 배너 (T7) — AC-16

| # | 조작 | 기대 동작 |
|---|-----|---------|
| B1 | 아무 화면 | 배너는 `body`의 첫 요소 `.app-banner` 1개(`#app` 밖). `role="region"`, `aria-label="무료 티어 경고"`, 문구 "⚠ 무료 티어 사용 중 — 기밀·개인정보 입력 금지", 닫기 버튼 없음, 스크롤해도 맨 위 고정 |
| B2 ★ | 활성 설정 tier=free | 로그인·가입·재설정·승인 대기·작업 목록·작업 화면·관리자 화면 7곳 모두 배너 보임(`data-notice="free"`) |
| B3 ★ | 활성 설정 tier=paid → 새로고침 | 배너 없음(`hidden`, `data-notice="paid"`) |
| B4 ★ | 활성 설정 없음 | 배너 없음(`data-notice="none"`) |
| B5 | `get_llm_notice` 조회 실패(네트워크 차단·5xx·RPC 없음·형태 이상·8초 초과) | 배너 보임(`data-notice="error"`). 실패는 캐시하지 않아 다음 라우트 전환 때 다시 읽는다 |
| B6 | 라우트 전환을 30초 안에 여러 번 | 성공 결과가 있으면 `rpc/get_llm_notice` 추가 요청 없음 |
| B7 ◆★ | 관리자 화면에서 활성 지정·활성 설정 tier 변경 | 새로고침 없이 배너가 바로 바뀜(`refreshNotice({force:true})`) |
| B8 | 다른 출처 iframe 안 | 배너 없음(만들지 않음, `get_llm_notice` 요청도 없음). "새 창에서 열어 주세요"만 보임 |

### 관리자 LLM 설정 `#/admin/llm` (T8) — AC-12 (모두 ◆★)

| # | 조작 | 기대 동작 |
|---|-----|---------|
| L1 | 화면 열기 | 좌측 "관리자" 메뉴("LLM 설정" 강조, "← 내 작업으로"), 중앙 머리 카드(제목·설명·"새 설정 추가"), 활성 요약(활성 있으면 "활성 설정: 이름 (Google Gemini · 모델 · 무료 티어)" + free면 배너 안내 / 없으면 경고 "활성 설정이 없습니다…"), "설정 목록" 카드 |
| L2 | 목록 행 | 이름, 활성 배지·티어 배지, Provider, 모델, 단계별 모델(있을 때), API Key `••••abcd`, 호출 한도 "분당 N회 · 일일 N회 · 사용자별 일일 N회", 연결 테스트("✓ 성공 · 812ms · 시각" / "✕ 실패 · 사유 · 시각" / "아직 시험하지 않음"), 마지막 변경(이름·시각). 활성 행은 테두리 강조, "활성으로 지정" 없음, "삭제" 비활성(이유 툴팁·스크린리더 설명) |
| L3 | "새 설정 추가" | 폼: 설정 이름, Provider(Google Gemini / Anthropic Claude (준비 중) 비활성 / OpenAI (준비 중) 비활성), 모델(gemini-2.5-flash · gemini-2.5-flash-lite · gemini-2.5-pro · 직접 입력…), 단계별 모델(접힘, 3칸, 목록 제안), 티어 라디오(기본 무료 + 배너 안내 / 유료 선택 시 약관 확인 안내), 한도 10 / 250 / 20, API Key(비밀번호 칸) |
| L4 | **AC-12** 가짜 키 `MQ5FAKEKEY-…`로 저장 | 저장 누르는 순간 키 칸이 비워짐. 성공 안내에 `••••`+끝 4자리, 새 행의 "연결 테스트"에 포커스. 개발자 도구 Elements·Console·Application(localStorage·sessionStorage)·URL에 `MQ5FAKEKEY` 0건. Network에서는 `rpc/admin_create_llm_setting` **요청 본문에만** 있음 |
| L5 | 모델 "직접 입력"에 `../x` + 키 입력 후 저장 | 요청 없음. 모델 칸 오류 "모델 이름 형식이 올바르지 않습니다…", 키 칸 오류 "보안을 위해 API Key 칸을 비웠습니다. 다른 항목을 고친 뒤 다시 입력해 주세요", 키 칸 비어 있음 |
| L6 | 이미 있는 이름으로 저장 | 서버 `duplicate_name` → 폼 위 "같은 이름의 설정이 이미 있습니다 (보안을 위해 API Key 칸을 비웠습니다. 다시 입력해 주세요)", 이름 칸 오류·포커스, 키 칸 비어 있음 |
| L7 | 사용자별 일일 > 일일 | 화면 오류(요청 없음). 서버까지 가면 `invalid_limit` 문구가 사용자별 칸에 |
| L8 | "연결 테스트" | 버튼 "시험 중…" 비활성 + 행 안내 "연결 테스트 중… (최대 15초)" → 실제 키면 "성공 · N ms", 가짜 키면 "실패 — API Key가 올바르지 않습니다. 키를 교체한 뒤 다시 시험해 주세요 (N ms)". 목록을 다시 읽어 마지막 연결 테스트 칸도 갱신. 앱 멈춤 없음 |
| L9 | 10초 안에 같은 설정 재시험 | 노란 안내 "같은 설정은 10초에 한 번만 시험할 수 있습니다 (N초 뒤)", 버튼이 N초 비활성 후 다시 켜짐 |
| L10 | "활성으로 지정" | 확인 대화상자(처음 포커스 **취소**): 이름·Provider·모델·티어, 현재 활성 설정이 비활성으로 바뀐다는 안내, free면 배너 표시 / paid면 배너 사라짐 안내, 연결 테스트 성공 기록이 없으면 빨간 경고. 확인 → 성공 안내, 배너 즉시 갱신(B7), 목록에서 활성 배지 이동 |
| L11 | "키 교체" | ① 확인 대화상자 "API Key를 교체할까요?"(처음 포커스 **취소**, 현재 `••••abcd`, 활성이면 경고) → "계속" ② "API Key 교체" 대화상자(새 키 비밀번호 칸에 포커스). 짧은 키 → 칸 비움 + 형식 오류. 올바른 키 → 칸 비움 → 저장 → 대화상자 닫힘, "…교체했습니다 (••••새4자리)…", 행의 마스킹 값 바뀜·연결 테스트 칸 "아직 시험하지 않음". Esc·취소로 닫아도 칸 비움 |
| L12 | "수정" | 같은 폼, 값 채워짐. Provider 비활성 + "만든 뒤 바꿀 수 없습니다", **API Key 칸 없음**(현재 `••••abcd`와 "키 교체로만 바꿀 수 있습니다" 안내), 단계별 모델이 있으면 펼쳐짐. 저장 → 안내, 활성 행이면 배너 갱신 |
| L13 | 비활성 행 "삭제" | 확인 대화상자(처음 포커스 **취소**, "설정과 저장된 API Key가 함께 삭제") → 삭제 → 안내, 목록에서 사라짐 |
| L14 | 활성 행 "삭제" | 버튼 비활성. (서버 우회 시 `setting_active` 문구) |
| L15 | 설정 이름에 `<img src=x onerror=alert(1)>` | 글자 그대로 보이고 `img` 요소 0개(SEC-03) |
| L16 | 관리자 권한이 서버에서 사라진 상태(예: 다른 탭에서 suspend)로 목록 읽기·연결 테스트 | `forbidden` → `#/projects` + "관리자만 볼 수 있습니다" |

### T10 기준 화면 대비 (오케스트레이터용)
- 관리자 화면은 작업 화면과 같은 틀(상단바, 좌측 240px 흰 사이드 메뉴 + `accent-weak` 현재 항목, 중앙 흰 카드·`--radius`·`--shadow`)을 쓴다. 미리 찍은 하네스 화면(앱 코드 아님): `C:\Users\cryst\AppData\Local\Temp\claude\s\466858343931\scratchpad\m3a\admin_list.png`, `admin_form_create.png`, `admin_form_edit.png`, `admin_activate_dialog.png`, `admin_rotate_dialog.png`, `admin_test_fail.png`, `admin_final.png`. 실제 클라우드 화면: `a_projects_banner.png`, `a_workspace_banner.png`, `a_admin_blocked.png`, `anon_login_banner.png`, `pending_banner.png`, `paid_hidden_login.png`(같은 폴더). T10에서 실제 화면으로 다시 찍을 것.

## 4. 이미 확인한 것

- `node --check`(.mjs 복사본): `web/config.js`, `web/js/**/*.js` **29개 모두 통과**.
- 정적 검사 `grep -rnE "innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|eval\(|new Function|user_metadata|TODO\(mock\)" web/js` → **0건**. `style=` 0건(CSP). `console.log/info/debug/warn` 0건. `console.*(… apiKey|p_api_key|input.value …)` 0건. 저장소 `web/`에서 `AIza`·`MQ5FAKEKEY` 0건.
- 배너 대비: `--warn #b7791f` 배경 + `--text #1f1e1c` 글자 = **4.58:1**(AA 통과). 흰 글자는 3.64:1이라 바꿨다.
- 헤드리스 Edge(CDP), **실제 클라우드(M2 스키마, M3a 미적용)**:
  - 배너: 비로그인 `#/login`·`#/signup`·`#/reset`, A의 `#/projects`·작업 화면, pending 계정 `#/pending` 모두 배너 1개(`body` 첫 요소, `#app` 밖) 표시 — `get_llm_notice`가 아직 없어 404 → **C6 fail-safe로 표시**(`data-notice="error"`). 로그아웃 뒤에도 표시.
  - **C6 규칙**(CDP Fetch로 `get_llm_notice` 응답만 바꿔 새로고침): paid → 숨김, `{active:false}` → 숨김, free → 표시, 형태 이상(`active:'yes'`) → 표시, 요청 차단 → 표시, HTTP 500 → 표시, 추가 칸이 있는 배열 응답(paid) → 숨김(active·tier만 읽음). 성공 뒤 라우트 전환 2회 → 추가 요청 0회(30초 캐시).
  - **관리자 가드**: A(`mq5test-a@example.test`)로 `#/admin/llm`·`#/admin` → `#/projects` + "관리자만 볼 수 있습니다", 관리자 RPC·`llm-proxy` 요청 0건, "관리자" 링크 없음. pending 계정 `#/admin/llm` → `#/pending`.
  - 클릭재킹: 5174 출처 iframe 안 → 배너 0개, `get_llm_notice` 요청 0건, 프레임 안내만.
  - CSP 경로 고정 후 supabase-js 로드 정상, CSP 위반 로그 0건, 예외 0건.
  - **M1·M2 회귀**: A 로그인 → 목록 10건 → 작업 STEP 1(사이드바 5개) → active 계정 `#/pending` → `#/projects` → 로그아웃 → `#/login`.
  - api.js 오류 경로(실제 네트워크): `getLlmNotice`·`listLlmSettings`·`createLlmSetting`(RPC 없음, PGRST202) → 일반 문구, `testLlmConnection`(함수 미배포) → `network_error`. **콘솔에 가짜 키 0건**(키를 쓴 호출의 실패 로그가 `{code, message}`만 남김).
- 임시 하네스(`web/__uitest/`, 가짜 ctx, **확인 후 삭제함**)로 `admin/llm.js`를 그려 확인: L2 목록·마스킹·활성 행 삭제 비활성·L15 XSS(`img` 0개), L3 폼 기본값·Provider 비활성 표시·모델 목록, 키 칸 속성(`type=password`, `autocomplete=off`, `spellcheck=false`, `value`·`name` 속성 없음), L5(요청 0회·키 칸 비움), L6(서버 오류 후 키 칸 비움), 생성 성공(단계별 모델·paid 전달, 새 행 연결 테스트 버튼 포커스), L8 진행 중 비활성·성공·실패 문구, L9 throttled 문구·3초 비활성 후 복구, L10 대화상자 포커스 "취소"·`refreshNotice` 1회·활성 이동, L11 확인(포커스 "취소") → 키 대화상자(키 칸 포커스)·짧은 키 비움·교체 후 마스킹 갱신, L12 수정 폼(키 칸 없음·Provider 비활성·단계별 펼침), L13 삭제(포커스 "취소"). 매 단계 `document.documentElement.outerHTML`·모든 input 값·localStorage·sessionStorage·URL·콘솔에서 `MQ5FAKEKEY` **0건**. 확인 중 만든 실제 서버 데이터 없음.

## 5. 백엔드 요청·확인 사항 (backend-dev / 오케스트레이터)

1. **RPC 오류는 `message`=토큰 그대로**(`raise exception 'duplicate_name' using errcode='23505'` 등). 화면은 message가 토큰과 정확히 같을 때만 토큰 문구를 쓴다. 특히 `23505`는 이름 유일 위반을 토큰으로 바꿔 주지 않으면 SQLSTATE 대체로 `duplicate_name` 문구가 나가는데, 다른 유일 위반(예: 활성 부분 인덱스)도 같은 문구가 되므로 **반드시 토큰으로** 보내 주기 바람.
2. **#26 응답에 `key_secret_id`·`key_hint`를 넣지 말 것**. 화면은 걸러 내지만 네트워크 본문에는 남는다.
3. **#32 응답**: 활성 없음은 `{active:false, tier:null}`. `active:true`인데 `tier:null`이면 화면은 형태 이상으로 보고 배너를 표시한다.
4. **#33 Edge Function**: 오류 본문은 `{ "error": "<토큰>" }`, 429는 `retry_after`(초, 정수) 포함 권장(없으면 `Retry-After` 헤더, 둘 다 없으면 화면은 10초). **CORS**: `functions.invoke`는 `authorization`, `apikey`, `content-type`, `x-client-info` 헤더를 보내므로 preflight 응답 `Access-Control-Allow-Headers`에 이 넷이 있어야 하고, **오류 응답(4xx·5xx)에도 CORS 헤더**가 있어야 화면이 토큰을 읽는다(없으면 `network_error`로 보임). `ALLOWED_ORIGINS`에 실제 접속 출처(`http://localhost:5173`, `http://127.0.0.1:5173`)가 모두 있어야 한다.
5. **#27·#29 인자 이름**: `p_api_key`. #27 `p_stage_models`는 빈 객체 `{}`도 보낸다(단계별 미입력).
6. T9 기록에 #26~#32 실제 반환 형태(객체/배열)를 남겨 주면 `oneRow` 분기를 정리할 수 있다.

## 6. 미검증 항목·잔여 위험

- ★◆ 항목 전부: 백엔드(…0600·…0700·`llm-proxy`) 미적용, 테스트 관리자 suspended. 관리자 화면의 실제 RPC·Edge Function 왕복(생성·키 교체·활성·삭제·연결 테스트 성공/실패/throttled), 실제 응답 형태, CORS, AC-12 네트워크 본문 검사, AC-16 7곳 실제 free 배너는 **T10(사용자)·T12(QA)**에서 확인.
- B7(관리자 화면에서 활성 지정 직후 배너 갱신)은 하네스에서 `refreshNotice` 호출만 확인했다. 실제 배너 전환은 T12.
- 배너는 첫 조회 결과가 오기 전(보통 수백 ms) 숨김 상태로 시작한다. 이 짧은 틈에는 배너가 없다(paid 사용 시 깜빡임을 피하려는 선택). 조회가 8초를 넘으면 표시.
- 다른 탭에서 활성 설정이 바뀌면 이 탭의 배너는 다음 라우트 전환(30초 캐시 만료 뒤) 또는 새로고침 때 바뀐다.
- `.notice--warn`(M1부터, `--warn` 글자 on `--warn-weak`)은 대비 3.25:1로 AA 미달이다. 관리자 화면 안내에도 쓰인다. 토큰 전체에 영향이 있어 이번에 바꾸지 않았다 — 별도 결정 필요.
- 키 입력칸 `autocomplete="off"` 선택의 한계(§2 차이 7).
- 브라우저 메모리: 입력칸을 비워도 JS 문자열은 가비지 컬렉션 전까지 메모리에 남을 수 있다(브라우저 JS의 한계). 지역 변수에만 두고 참조를 바로 끊는다.
- 모바일 폭(760px 이하) 관리자 화면은 CSS만 작성했고 실제 화면으로는 확인하지 않았다.
