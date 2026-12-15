# 보안 검토 보고서

마일스톤별 변경분 검토를 이 파일에 절 단위로 쌓고, M6 최종 감사에서 전체를 다시 정리한다. 이전 마일스톤(M1~M3a) 기록은 `_workspace/M1~M3a/04_security-reviewer_findings.md`에 있다.

---

## M3b-1 (에이전트 루프·도구·로그·한도·STEP 2 실행)

- 검토일: 2026-12-14 (14:26Z~14:35Z, `date -u`) / 대상 버전: git 미사용 — 마이그레이션 `20261214001000~001200`, Edge Function `agent-run`·`llm-proxy` T15 재작업 1 배포본
- 검토 범위: SEC-F-11 가드, 서비스 전용 RPC, `agent-run` 인증·CORS·본문, 다른 사용자 project/run 접근, 도구 화이트리스트·인자, 프롬프트 인젝션(case-05 문구), PII 마스킹 강제 지점·우회 입력, `run_logs`·`runs.state`·Edge·Postgres 로그의 키·PII, `provider_detail` 정제, `llm_usage` 원자성·우회, SEC-F-15·16·17·18·20 이월 항목, XSS
- 검토 방법: 관점 A~F 코드 정독 + 클라우드 실측(테스트 계정 A·B·admin·pending) + 마스킹·정제 함수 로컬 실행 + 로그 CLI(읽기 전용). 적대적 검증은 자체 반박 시도로 대신했다(별도 인스턴스 미실시). 실제 키 Gemini 호출 5회(계정 B 분석 1회), 가짜 키 2회
- 상세 근거: `_workspace/M3b/04_security-reviewer_findings.md`

### 요약: 높음 0 · 중간 1 · 낮음 1 · 정보 1 — 조치 완료 1(F-21), 부분 조치 1(F-22), 잔여 1(F-23) (2026-12-15 갱신)

- 검토 시점(2026-12-14) 원래 요약: 조치 완료 0, 잔여 3(모두 신규).
- 이월(2026-12-15 갱신): SEC-F-11·16·17·18·20 조치 완료(실측·사용자 보고), SEC-F-15 잔여 유지, SEC-F-13 범위 확대. 근거는 아래 "검토 후 갱신(2026-12-15)".

### 점검표 (M3b-1 관련 항목)

| 항목 | 판정 | 요지 |
|-----|-----|-----|
| SEC-01 키 비노출 | 통과 | 202·설정 응답·Edge 로그·Postgres 로그(이벤트 검색) 키 0건. `llm_claim_for_run`은 uuid만 받아 F-15 경로 없음 |
| SEC-02 권한(RLS·RPC) | 통과 | 서비스 전용 6개 RPC × 사용자·anon·admin 모두 42501, `runs`·`run_logs`·`llm_usage` 직접 쓰기·읽기 403, 타인 run 조회 `[]`·취소 not_found |
| SEC-03 출력(XSS) | 통과 | 로그·결과 텍스트 노드만, class·링크 고정 |
| SEC-05 ① 마스킹 | **잔여(중간, SEC-F-21)** | 강제 지점 3곳 구조는 우회 없음. 규칙이 NBSP·전각 공백·괄호 지역번호 등을 놓쳐 실측 run에서 가짜 PII 3건이 `runs.state`와 Gemini 요청에 원문으로 감 |
| SEC-05 ② 배너 | 통과 | SEC-F-18 조치(표시로 시작) |
| SEC-06 비용·한도 | 통과 | 모든 Provider 요청 전 잠금 아래 `llm_consume`, 재시도·대체 요청 포함. F-17 키 교체 우회 해소 |
| SEC-07 도구 권한·인젝션 | 통과 | 인자 스키마 닫힘, project_id는 run에서만. case-05 지시문 실측 무시 |
| §11.1 로그 PII | 조건부 | `run_logs` 0건. `runs.state`는 SEC-F-21, Postgres 오류 로그는 SEC-F-22 |
| LLM-03/04 키 저장·복호화 | 통과 | 복호화 2곳 모두 service_role 전용, Edge가 즉시 지역 변수로 옮기고 원 객체에서 지움 |
| LLM-07 한도 | 통과 | 원자 증가, 동시 시작 202+409 |
| LLM-08 배너 | 통과 | 위와 같음 |
| LLM-09 | 미검증(이번 범위 밖) | |
| SEC-F-11 서비스 역할 경로 | 미검증 — 확인 방법: SQL Editor `set local role service_role` 후 승인 컬럼 update → `approval_locked` 기대(롤백) | |

### 발견 항목

#### SEC-F-21: 마스킹이 NBSP·전각 공백·괄호 지역번호 등 흔한 표기를 놓쳐 원문 PII가 Gemini와 `runs.state`로 간다
- 관점: E / 관련 요구: SEC-05 ①, AGT-02
- 심각도: 중간
- 위치: `supabase/functions/_shared/pii/mask.ts:55-66`, `:72`, `:119-123`
- 근거: 로컬 `maskPii`가 `010 1234 5678`, `010　1234　5678`, `900101　1234567`, `4111 1111 1111 1111`, `(02)123-4567`, 공백 3개·슬래시·수학용 숫자·원문자·U+2062 삽입을 모두 0건 처리. 클라우드 실측(계정 B, 14:32Z) run의 `runs.state.inputs`에 가짜 NBSP 휴대폰·전각 공백 주민번호·`(02)` 번호 원문, findings는 `phone 1`(일반 하이픈만)
- 공격 시나리오: 워드·HWP·웹에서 복사한 업무 설명의 연락처·주민번호가 "탐지 0건"으로 무료 티어 Provider에 전송되고 state에 보존됨. M3b-2 문서 업로드에서 노출 면 확대
- 권장 조치: NFKC 정규화 → `\p{Cf}` 제거 → `\p{Zs}`를 공백으로, 전화 규칙에 괄호·`/`·공백 1~4개 허용, 우회 입력 표를 `mask.test.mjs` 회귀로 추가
- 담당: backend-dev
- 상태: 신규(M3b-2 업로드 전 조치 권장)

#### SEC-F-22: 요청 JSON의 `\u0000`이 Postgres 오류 로그 CONTEXT에 직전 입력 약 50자(원문)를 남긴다
- 관점: E / 관련 요구: SEC-05, §11.1 (SEC-F-15 후속)
- 심각도: 낮음
- 위치: PostgREST jsonb 변환(함수 실행 전). 사용자 `save_input`(api.js:585), Edge `run_logs`·`runs.state`·`agent_save_artifact` 쓰기(U+0000 미제거)
- 근거: 계정 B `save_input`에 `"… <가짜 이메일> <가짜 전화> \u0000 tail"` → 400 `22P05`(응답에 입력 없음). postgres 로그 1건 `parsed.context = "JSON data, line 1: ...E <가짜 이메일> <가짜 전화> \u0000..."`
- 공격 시나리오: NUL이 섞인 입력 저장 실패 시 마스킹 전 원문 약 50자가 로그 열람 권한자에게 노출. LLM 출력에 NUL이 있으면 자기 실행 실패 + 마스킹본 50자 기록
- 권장 조치: (FE) 저장 전 U+0000·C0 제어문자 제거, (BE) `normalizeForPii`에서 U+0000 제거, README F-15 규칙을 업무 입력까지 확장, U12에 `parsed.context` 확인 추가
- 담당: frontend-dev, backend-dev
- 상태: 신규. 재현 로그 1건(가짜 값)이 보존 기간 동안 남음

#### SEC-F-23: `provider_detail` 정제가 따옴표 밖 ASCII 문장·32자 미만 토큰은 그대로 둔다
- 관점: B, E / 관련 요구: SEC-01, §11.1
- 심각도: 정보
- 위치: `supabase/functions/_shared/llm/gemini.ts:126-141`
- 근거: 로컬 시험에서 따옴표 밖 영문 문장·31자 토큰 유지. 키(`AIza…`)·URL·한국어·전화·이메일은 가림. 실제 Edge 로그 7건은 고정 문구
- 공격 시나리오: Provider가 (마스킹된) 영문 입력 조각을 오류 메시지에 인용하면 Edge 로그·`run_logs`에 최대 200자
- 권장 조치(선택): 따옴표 밖도 식별자 모양만 유지하거나 Edge 로그에는 상태·해시만
- 담당: backend-dev
- 상태: 신규

### 잔여 위험과 수용 근거

- SEC-F-21: 재작업 2로 조치 완료(2026-12-15 갱신). 남은 한계는 설계상 범위 밖인 형식(이름·주소, 띄어 쓴 이메일, 공백 낀 여권번호, 구분자 없는 9~10자리 계좌)뿐이다. 수용 근거는 무료 티어 배너(개인정보 입력 금지)와 README의 마스킹 범위 안내다. (검토 시점 원문: "조치 전까지 마스킹은 하이픈·일반 공백·점 구분 표기만 확실히 잡는다 … M3b-2 사용 전에 조치가 필요하다".)
- SEC-F-15·22: 로그 열람 권한자는 프로젝트 구성원뿐이고 발생 조건이 좁다. F-22는 Edge 쓰기 경로를 조치했다. 남은 `save_input` 인자 파싱 경로는 화면의 `stripControlChars`가 막는다. REST를 직접 호출하는 경우만 남으므로 문서화와 로그 검사 절차로 수용한다(계약 #21 변경은 M3b-2 후보).
- SEC-F-17 잔여: 설정 단위 10초 간격이라 설정 여러 개는 병렬 시험 가능하지만 관리자 일일 30회 상한 안이라 수용.

### 검토 후 제외한 항목

X-46~X-58(13건): `app.approving` 위조, 동시 승인 경합, 서비스 전용 RPC 호출, 본문 사용자 id 주입, 인젝션으로 다른 project 저장·도구 오용, 프롬프트·키 유출, 동시 시작 한도 초과, 재시도 미계수, `llm_claim_for_run` 로그 누출, XSS, CSRF류 실행 유발, 타인 run 방해, 로그 키 이름 필드 — 근거는 상세 문서 표.

### 검토 후 갱신(2026-12-15)

근거는 `_workspace/M3b/02_backend-dev_changes.md`의 "재작업 2", "재작업 2 배포·재검증 기록", "T18 사용자 정리 단계 근거" 절이다. 보안 검토자는 이 갱신을 위해 코드 실행이나 클라우드 시험을 하지 않았다. 위 검토 시점 기록은 그대로 두었다.

| 항목 | 갱신 상태 | 근거 |
|-----|-----|-----|
| SEC-F-21 (중간) | **조치 완료** | 재작업 2: `normalizeForPii`에 제어문자 제거 → NFKC → `\p{Cf}` 제거 → `\p{Zs}` 공백화를 넣고, 구분자를 `- . / _`와 공백 1~4로 넓히고, 괄호 지역번호·`+82 (0)`를 허용했다. 저장 직전 `maskDeep`(강제 지점 ④)도 추가했다. 단위 78/78(`mask_bypass.test.mjs` 16건: 보고서 우회 입력 전부, 오탐 34개). 재배포 뒤 계정 B 실측(`[M3b R2] mask live`)에서 findings rrn 1·phone 3으로 보고서 형태의 우회 값 4개가 모두 마스킹됐다. state·run_logs·analysis 누출 0, 인젝션 표식 0 |
| SEC-F-22 (낮음) | **부분 조치** | Edge 쓰기 3곳(`runs.state`·`run_logs`·`agent_save_artifact`)에서 U+0000·C0 제어문자·짝 없는 서로게이트를 제거한다. 화면 경로는 `stripControlChars`가 `saveInput` 호출 전에 적용된다(step1·step2). 남은 것: `save_input` 인자 파싱(22P05) 경로는 SQL로 막을 수 없어 계약 #21 변경이 필요하다(M3b-2 후보). `api.js` 공통 경로로 옮기기는 frontend-dev 권고로 유지한다 |
| SEC-F-23 (정보) | 잔여(변경 없음) | |
| SEC-F-11 서비스 역할 경로 | **닫힘** | 사용자 SQL `m3b_f11_service_role_check.sql` 결과 2행 모두 `55000 approval_locked`(사용자 보고) |
| SEC-F-16 | **닫힘** | 실제 Chrome에서 키 저장 제안이 뜨지 않음(사용자 보고) |
| SEC-F-20 | **닫힘** | `m3a_key_leak_check.sql` 8번 고아 Vault 비밀 0(사용자 보고) |
| U12 누출 검사 | 통과 | `m3b_pii_leak_check.sql` ok 전부 true(사용자 보고). 로그 CLI 검색(functions·postgres, 3h) `AIza`·`MQ5FAKEKEY`·시험 가짜 값 0건(오케스트레이터) |
| SEC-F-01 운영 조건 | 복귀 | `suspend_test_admin.sql` 실행, 관리자 RPC 거부(403)로 확인(오케스트레이터) |

### 재검토 계획

- M3b-2: SEC-F-22 남은 `save_input` 인자 경로(계약 #21 변경 여부)와 `api.js` 공통 정리, 문서 업로드 경로의 마스킹 회귀(F-21 정규화 적용 확인), 문서 텍스트 인젝션, Markdown·`safeUrl`(F-04·F-08), `approve_assessment`와 approval 로그, run 상태 전이 완화가 가드를 넓히지 않는지
- T18 전 사용자 확인(SEC-F-11 SQL, U12, Vault 고아 0, SEC-F-16, 테스트 관리자 suspend)은 2026-12-15에 모두 완료했다(위 갱신 절).
- M4: SEC-F-13(admin의 runs·run_logs 열람 감사 포함)

---

## M3b-2 (참고문서·마스킹 미리보기·판정·승인 ②·PRD·내보내기)

- 검토일: 2026-12-14 23:38Z~23:47Z (`date -u`, KST 2026-12-15) / 대상 버전: git 미사용 — 마이그레이션 `20261214001300`·`001400`, `agent-run` M3b-2 재작업 1 배포본(plan.v2), web 재작업 1(F1 물결표) 반영본, vendor 4종(sha384 5/5)
- 검토 범위: documents RLS·권한, `add_document`(입력 검증·450KB·413·마스킹), `mask_preview`, 문서 단락 간접 인젝션과 등급 계산, plan 인자 정리(`normalizeActions`), `approve_assessment`·`approve_artifact`(SEC-F-11 가드·동시 승인·사유 로그), run 전이 완화, `duplicate_project` doc_ids, Markdown 렌더링·HTML 내보내기·CSP, vendor 무결성, documents·state·run_logs·로그 CLI의 PII, SEC-F-22(C25 (a))·F-23·F-04·F-08 이월
- 검토 방법: 관점 A~F 코드 정독 + 클라우드 실측(**계정 B만**, A의 id는 QA 증빙에서 얻어 B 토큰으로 교차 시도) + vendor 해시 재계산 + 로그 CLI(읽기 전용). 적대적 검증은 자체 반박 시도로 대신했다. 실제 Gemini 8회(B 28→36/50)
- 상세 근거: `_workspace/M3b/04_security-reviewer_findings.md` "M3b-2" 절

### 요약: 높음 0 · 중간 0 · 낮음 1 · 정보 2 — 조치 완료 0, 잔여 3(모두 신규)

- 이월: SEC-F-08·F-23 조치 완료, SEC-F-04 Markdown 부분 조치 완료(`connect-src`는 M6), SEC-F-21 문서 경로 회귀 통과, SEC-F-22 잔여 위험 수용(C25 (a)), SEC-F-13 범위 확대(M4).

### 점검표 (M3b-2 관련 항목)

| 항목 | 판정 | 요지 |
|-----|-----|-----|
| SEC-02 권한(documents·RPC) | 통과 / 일부 미검증 | 사용자 documents 직접 쓰기·`agent_add_document` 403 42501, 타인 작업 add·preview 404, 타인 판정 조정·복제 P0002. service_role 무권한은 코드만(U18 쿼리 결과 미보고) |
| SEC-03 출력(XSS) | 통과 | marked → DOMPurify → 허용 목록 재구성, `safeLinkUrl`, innerHTML류 0, HTML 내보내기 내부 CSP. 물결표 토크나이저 10만 자 15ms |
| SEC-04 업로드 검증 | 통과 | 형식 오류 7종 400, 100,001자 400, chunked 480KB 413, 동시 6건 → 5개 한도 유지 |
| SEC-05 ① 마스킹(문서) | 통과 / 낮음(F-24) | 본문 NBSP·전각·괄호 지역번호·폭 없는 공백 변형 모두 마스킹, NUL 제거. 파일명은 DB에 원문 |
| SEC-07 도구·인젝션 | 통과 | 문서 단락 지시 무시(실측 대표 C, Hard-stop keyword 유지), `normalizeActions`는 키를 버리기만 함 |
| SEC-08 승인 ② | 통과 | 사유 10자·제어문자·조정 형식 검사, 동시 5건 → 1 성공, 승인 뒤 재조정 거부, approval 로그에 사유 원문 없음(글자 수만), D/HOLD → PRD 409 |
| SEC-09 마스킹 후 저장 | 통과 / 낮음(F-24) | `documents.masked_text`·state·run_logs 원문 0, 삭제 시 본문 비움. 파일명 예외 |
| §11.1 로그 PII·키 | 통과 / 잔여(F-22) | functions 1h 146건 탐침·키 0, F-23으로 Provider 메시지 본문 제거. postgres 22P05는 REST 직접 호출만(수용) |
| 의존성 고정 | 통과 | vendor 자기 출처, sha384 = README 5/5, eval 경로 없음(mammoth `_.template`은 미사용·CSP 차단) |

### 발견 항목

#### SEC-F-24: 참고문서 파일명은 마스킹되지 않고 `documents.filename`에 원문으로 남는다
- 관점: E / 관련 요구: SEC-09, SEC-05 ①
- 심각도: 낮음
- 위치: `supabase/functions/_shared/agent/documents.ts:101`, `supabase/migrations/20261214001300_documents.sql:319-320, 396-400, 104`
- 근거: 계정 B add_document(파일명에 가짜 전화) → 응답·`documents.filename`·`mask_preview.docs[].filename`에 숫자 원문. 같은 파일명은 run_logs·`runs.state`·분석 결과에서는 `[전화번호]`. `m3b_pii_leak_check.sql:55-57`은 filename도 0건을 기대
- 공격 시나리오: 이름·연락처가 든 실무 파일명이 영구 저장(삭제 뒤에도)되고 관리자가 감사 없이 열람
- 권장 조치: `prepareAddDocument`에서 파일명에도 `maskPii` 적용, 삭제 때 파일명 대체 검토, 단위 테스트 1건
- 담당: backend-dev
- 상태: 신규

#### SEC-F-25: Markdown 내려받기 파일에는 LLM 출력의 원문 HTML이 그대로 들어간다
- 관점: C / 관련 요구: SEC-03, PRD-04
- 심각도: 정보
- 위치: `web/js/steps/step5.js:124`, `web/js/steps/step3.js:89`, `web/js/export.js:76-79`
- 근거: QA `t30_xss_downloaded_PRD.md`에 fixture `<script>`·`javascript:` 원문(HTML 파일은 정화됨)
- 공격 시나리오: `.md`를 HTML을 실행하는 외부 뷰어에 게시할 때 실행 가능(서비스 밖)
- 권장 조치(선택): 내려받기 안내 한 줄 또는 `.md`의 `<` 이스케이프 옵션
- 담당: frontend-dev
- 상태: 신규

#### SEC-F-26: `add_document`·`mask_preview`에 사용자별 호출 빈도 제한이 없다
- 관점: D / 관련 요구: SEC-06
- 심각도: 정보
- 위치: `supabase/functions/agent-run/index.ts:444-458`
- 근거: 코드. 실측 add·delete 반복에 제한 없음(살아 있는 문서 5개·10만 자 한도만)
- 공격 시나리오: 활성 사용자의 스크립트 반복으로 무료 티어 Edge 호출·대역폭 소모, 삭제 문서·감사 행 누적(LLM 비용 없음)
- 권장 조치: 사용자별 분당 상한 또는 플랫폼 제한으로 수용 기록(M6 전)
- 담당: backend-dev
- 상태: 신규

### 잔여 위험과 수용 근거

- SEC-F-22: C25 (a) 사용자 결정(2026-12-15)으로 수용. 화면(api.js 공통 `stripControlChars`)과 Edge(add_document) 경로는 막혔고, REST를 직접 부르는 비 UI 클라이언트만 본인 입력 약 50자가 Postgres 로그에 남는다(2026-12-14T23:43Z 재현, 무해 표식). README 139행에 기록되어 있다. M6에서 다시 본다.
- 문서 내용에 의한 판정 이동: 등급은 코드가 계산하지만 점수·단위 분해는 LLM이 낸다. 지시문 인젝션은 실측에서 무시됐고 Hard-stop keyword도 유지됐다. 다만 문서의 정상 단락만으로 D 사례가 C로 이동했다(기능상 정상). LLM이 단위 이름을 바꾸도록 설득되면 keyword 가드는 우회될 수 있다. 그래서 승인 ② 사람 검토를 통제 지점으로 수용한다.
- 조정 사유 원문: SQL 경로라 마스킹하지 않는다. artifact·D/HOLD 리포트·감사 로그에만 남고 run_logs와 LLM에는 가지 않는다(C31 설계).

### 검토 후 제외한 항목

X-59~X-75(17건)는 모두 막혀 있거나 재현되지 않았다. 다룬 가설: 사용자 `agent_add_document` 직접 저장, chunked 본문 상한 우회, 동시 업로드 한도 초과, `doc_ids` 주입, 타인 작업 복제·미리보기, `normalizeActions` 권한 확대, 점수 경로 주입, 동시·재조정·옛 버전 승인, approval 완화 악용, D/HOLD PRD 우회, 사유의 LLM 전송, 인젝션 등급 A 강제, 물결표 ReDoS, vendor 변조, 파일명 PII의 로그·LLM 전송. 근거는 상세 문서 표에 있다.

### 재검토 계획

- M3b-2 정리 또는 M4: SEC-F-24 조치 확인(Gemini 0). U18 권한 쿼리 결과(service_role documents 무권한)는 사용자 보고로 닫는다.
- M4: SEC-F-13(runs·run_logs·documents·admin `mask_preview` 열람 감사).
- M6: SEC-F-22 수용 재검토, SEC-F-26, SEC-F-04 `connect-src`.

### 검토 후 갱신(2026-12-15)

근거: `_workspace/M3b/02_backend-dev_changes.md` "M3b-2 재작업 2"·"재작업 1·2 배포·실측 기록" 절과 보안 검토자의 코드 확인·재현(계정 B, Gemini 0, 2026-12-15T00:08Z). 위 검토 시점 기록은 그대로 두었다.

**갱신 요약:** 높음 0 · 중간 0 · 낮음 1 · 정보 2 — 조치 완료 1(F-24), 잔여 수용 1(F-26), 잔여 1(F-25)

| 항목 | 갱신 상태 | 근거 |
|-----|-----|-----|
| SEC-F-24 (낮음) | **조치 완료** | 저장 전 파일명에 `maskPii`(원문 1,000자 초과는 먼저 거부, 1~200자 검사는 마스킹한 뒤). mask_preview·루프 목록·extract_document도 다시 마스킹한다. 재현 결과 변형 5종 모두 응답·DB·미리보기 원문 0, 1,001자 거부. 이메일 모양 파일명은 확장자까지 가려진다(정보, 수용) |
| SEC-F-24 옛 행 | 정리 필요 | 검토 시점 `[SEC] M3b-2 docs`·`inject` 작업의 원문 파일명 행은 하드 삭제(`cleanup_test_data.sql`)로만 지워진다 |
| SEC-F-26 (정보) | **잔여 위험 수용** | 사용자 결정(2026-12-15), M6 재검토 |
| SEC-F-25 (정보) | 잔여(변경 없음) | |

---

## M6 최종 (전체 감사 + M4 변경분 + 배포 준비)

- 검토일: 2026-12-15 05:20Z~05:45Z (`date -u`) / 대상 버전: git 미사용 — 마이그레이션 `20261214000100~001600`, Edge `agent-run`·`llm-proxy` 현재 배포본, `web/` 현재본
- 검토 범위: SEC-01~10, LLM-03/04/08/09 최종 판정, M4(감사 트리거 `…001500`, 관리자 열람 RPC·정책 교체 `…001600`, `web/js/admin/*`, CSV), 배포 준비(저장소 비밀값·개인정보, CSP·CORS·Auth URL)
- 검토 방법: 관점 A~F 코드·설정 정독, 저장소 반영 대상 475개 파일 스캔(.gitignore 적용, 값 없이 경로·건수만), 클라우드 실측(계정 A·B, Gemini 0, 쓰기 0, 05:43Z), QA 증빙 인용(`_workspace/M4/qa/m4_check.json` 171/171, `m4_admin_users.json` 21/21 — 테스트 관리자는 정지 상태 유지). 적대적 검증은 자체 반박 시도로 대신했다(마감 모드, 검토자 1명)
- 상세 근거: `_workspace/M6/04_security-reviewer_findings.md`

### 요약 (전체 SEC-F-01~29): 높음 1 · 중간 3 · 낮음 14 · 정보 11 — 조치 완료 18, 잔여 위험 수용 5, 배포 전 조치 필요 6

| 등급 | 조치 완료 | 잔여 위험 수용 | 배포 전 조치 필요 |
|---|---|---|---|
| 높음 (1) | F-01 | - | - |
| 중간 (3) | F-21 | - | **F-02**, **F-27** |
| 낮음 (14) | F-03, F-06, F-07, F-11, F-12, F-13, F-16, F-17, F-24 | F-15, F-22 | F-04, F-05(미검증), F-28 |
| 정보 (11) | F-08, F-09, F-10, F-18, F-20, F-23, F-25 | F-19, F-26, F-29 | F-14 |

### 점검표 (최종)

| 항목 | 판정 | 근거 요지 |
|---|---|---|
| SEC-01 비밀값 | 통과 / **조치(F-27)** | 반영 대상 파일에 TEST_PASSWORD·DB 비밀번호·anon 키 값·`AIza`·`sk-`·`sb_secret_`·JWT·Bearer 0건, `.env`·`config.local.js` 제외 확인. 키는 Vault, 복호화는 service_role 전용(M3a~M3b). 단 실제 관리자 이메일·이름이 스크립트 1개·QA 캡처 2개에 있음 |
| SEC-02 RLS·권한 | 통과 | 관리자 RPC 4개+`admin_update_profile` 비관리자 403·anon 401(실측), 업무 테이블 5개 select에서 관리자 분기 제거, A의 artifacts 100·run_logs 316행 중 타인 0, 역할 자기 상승 403 |
| SEC-03 XSS | 통과 | 관리자 화면 포함 innerHTML류 0, Markdown DOMPurify+재구성, CSV 수식 접두 |
| SEC-04 업로드 | 통과 | M3b-2 실측(형식 7종·크기·동시) |
| SEC-05 마스킹·무료 티어 | 통과 | F-21 조치, 배너 표시 시작, 파일명 마스킹(F-24) |
| SEC-06 레이트 리밋·한도 | 통과 / 수용 | 사용자별 일일 50·분당 한도·전역 한도(원자). IP별 한도는 없음(사내 로그인 사용자 전제), F-26·F-29 수용 |
| SEC-07 인젝션·도구 권한 | 통과 | 문서 지시 무시 실측, 인자 스키마 닫힘, project_id는 run에서만 |
| SEC-08 감사 로그 | 통과 | 로그인(`auth.sessions` 트리거, 클라이언트 무관), 권한·상태 변경(profiles 트리거), 관리자 열람(RPC 1건당 감사 1건, 반환 전 같은 트랜잭션), 삭제(M2 트리거), 부서 변경 |
| SEC-09 보관·탈퇴 | 통과 / **조치(F-28)** | 마스킹본만 저장·원본 0일. 탈퇴 시 삭제 절차 없음 |
| SEC-10 보고서 | 통과 | 이 문서 |
| LLM-03 쓰기 전용 키 | 통과 | 응답은 마스킹 값만(M3a) |
| LLM-04 Vault·Edge 복호화 | 통과 | M3a~M3b 실측 |
| LLM-08 무료 티어 배너 | 통과 | F-18 조치 |
| LLM-09 설정 감사 | 통과 | `llm_setting.*` 감사(키 값 없음, M3a) |

### 발견 항목 (M6 신규, 형식은 상세 문서와 같음)

#### SEC-F-27: 실제 관리자의 이메일·이름이 공개될 저장소 파일에 들어 있다
- 관점: B, E / 관련 요구: SEC-01, §11.1
- 심각도: 중간
- 위치: `supabase/scripts/bootstrap_admin.sql:13`, `_workspace/M4/qa/t14_01_users.png`, `_workspace/M4/qa/t14_02_users_approve_dialog.png` (값은 옮기지 않음)
- 근거: 반영 대상 스캔에서 `.test`가 아닌 개인 메일 1건(자리표시자 패턴 아님), PNG 육안 확인. 다른 텍스트·JSON 0건. M1~M3b PNG 약 40개는 미확인
- 공격 시나리오: 공개 저장소(Pages 무료 플랜)에서 관리자 이메일을 얻어 대입·피싱·사칭 가입(F-02)
- 권장 조치: 자리표시자 복원, 캡처 삭제·가림, 공개 저장소에는 `web/`만
- 담당: backend-dev, 오케스트레이터+사용자
- 상태: 신규 — 배포 차단

#### SEC-F-28: 사용자 탈퇴 시 삭제 절차가 없다
- 관점: E / 관련 요구: SEC-09 · 심각도: 낮음 · 위치: README·scripts·migrations에 "탈퇴" 0건
- 권장 조치: 관리자용 삭제 SQL + README 운영 절 · 담당: backend-dev, doc-writer · 상태: 신규

#### SEC-F-29: 본인 이름·부서 변경과 로그인 감사에 빈도 상한이 없다
- 관점: D / 관련 요구: SEC-08 · 심각도: 정보 · 위치: `20261214001500_audit_triggers.sql:57-117, 174-196`
- 권장 조치: F-26과 함께 수용 또는 운영 화면 감사 action 필터 · 담당: backend-dev · 상태: 신규(수용 제안)

### 이월 항목 판정
- 조치 완료(M4): SEC-F-06(로그인 감사 트리거 F06-01, `record_login` no-op F06-02, profiles 트리거), SEC-F-10(`profile.self_update` F10-01), SEC-F-13(정책 교체+감사 RPC, AC09-01~05·F13-01~04, 본 검토 교차 실측), SEC-F-25(STEP 5 안내).
- 잔여 수용 유지: SEC-F-15·22(REST 직접 호출 경로, C25 (a)), F-19(tier 관리자 선택), F-26(문서 호출 빈도).
- 배포 전 조치: SEC-F-02(실측 `mailer_autoconfirm=true`), F-04(`connect-src` 와일드카드), F-05(미검증), F-14(github.io 같은 출처).

### 잔여 위험과 수용 근거
- MVP 무료 티어 사용(SEC-05 조건): 마스킹 강제 4지점, 배너, README 마스킹 범위 안내. 설계 범위 밖 형식(이름·주소 등)은 사용자 주의에 의존.
- 관리자는 `admin_view_project`로 input artifact(마스킹 전 사용자 입력 원문)를 볼 수 있다. ADM-03 허용 기능이며 열람마다 감사(owner_id)가 남는다.
- 관리자의 profiles·departments·audit_logs 직접 읽기는 감사하지 않는다(사용자 관리 메타데이터, C11).
- 로그인 감사 실패는 로그인을 막지 않는다(경고 로그만). 감사 누락보다 로그인 장애가 더 나쁘다는 설계 결정.
- QA 증빙의 프로젝트 ref는 배포 `web/config.js`에 같은 값이 공개되므로 추가 위험이 없다. 보호는 RLS·RPC 권한에 의존한다(실측 통과).
- F-15·22·26·29: 사내 승인 사용자만 가능, 노출 대상은 본인 입력 또는 가용성.

### 검토 후 제외한 항목
X-76~X-86(11건): 비관리자·anon 관리자 RPC, 정책 교체 뒤 타인 직접 읽기, 감사 없는 관리자 열람, 감사 행 위조, 역할 자기 상승, 로그인 감사의 로그인 장애, `record_login` 이중 기록, 검색어 주입·ReDoS, CSV 앞 공백·전각 `＝` 수식, QA 파일의 ref 공개, eval 스크립트 비밀값 출력 — 근거는 상세 문서 5절.

### 배포 전 조치 목록 (GitHub Pages)
| # | 조치 | 확인 방법 | 담당 |
|---|---|---|---|
| 1 | **[차단] F-27** `bootstrap_admin.sql:13` 자리표시자로, 실제 계정이 보이는 PNG 삭제·가림(M1~M3b PNG 육안 확인), 공개 저장소에는 `web/`만 | 반영 대상 재스캔 개인 메일 0 | backend-dev, 오케스트레이터+사용자 |
| 2 | **[차단] F-02** Auth "Confirm email" 켜기(SMTP), 가능하면 사내 도메인 제한 | `/auth/v1/settings` `mailer_autoconfirm=false` | 사용자 |
| 3 | Edge Secrets `ALLOWED_ORIGINS=https://<계정>.github.io`(경로 없음, 사용자 지정 도메인이면 그 출처), 운영에서 localhost 제거 | Pages 출처 OPTIONS 204+ACAO, 임의 출처 403(현재는 Pages 출처 403) | 사용자 |
| 4 | Auth Site URL `https://<계정>.github.io/<저장소>/`, Redirect URLs 같은 경로 `/**`, localhost 제거 | 비밀번호 재설정 메일 링크 착지 | 사용자 |
| 5 | F-04 `web/index.html:20` `connect-src`를 프로젝트 ref 출처(https·wss)로 좁히기, `script-src` SRI 유지 | 배포 화면 콘솔 CSP 위반 0 | frontend-dev |
| 6 | 배포 `web/config.js`에 URL·anon(publishable) 키만 | 배포본에서 `sb_secret_`·`AIza`·service_role JWT 0 | frontend-dev |
| 7 | F-14 같은 계정의 다른 Pages 사이트 여부 확인, 있으면 사용자 지정 도메인·전용 계정 | - | 사용자 |
| 8 | F-05 비밀번호 최소 길이·문자 요구·유출 비밀번호 차단 | 대시보드 Auth 설정 | 사용자 |
| 9 | 테스트 데이터 정리(`cleanup_test_data.sql`, M3b-2·M4 QA 행), 테스트 관리자 정지 유지, 테스트 계정·일회용 `mq5test-m4u-` 정지 또는 삭제 | 관리자 RPC 403, 사용자 목록 | 사용자 |
| 10 | F-28 탈퇴 삭제 절차(README·SQL) | 문서 존재 | backend-dev, doc-writer |
| 11 | Pages "Enforce HTTPS" | http 접속 시 https 리디렉션 | 사용자 |

### 재검토 계획
- 배포 직후: 3·5·6 실측(Pages 출처 CORS, CSP 위반 0, 배포본 비밀값 0), 2의 `mailer_autoconfirm=false`, 1의 재스캔.
- 파일럿 1개월 뒤: 감사 로그 증가량(F-26·29), 사용자별 일일 한도, F-19 운영 점검 조회, 남은 PNG 정리 여부.
