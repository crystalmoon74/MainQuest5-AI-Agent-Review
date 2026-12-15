# M6 최종 보안 검토 (마감 모드, 검토자 1명) — M4 변경분 포함

- 검토일: 2026-12-15 05:20Z~05:45Z (`date -u`) / 대상: git 미사용 — 마이그레이션 `0100~1600`, Edge `agent-run`·`llm-proxy` 현재 배포본, `web/` 현재본
- 범위: SEC-01~10, LLM-03/04/08/09 최종 판정 + M4(`…001500` 감사 트리거, `…001600` 관리자 열람 RPC·정책 교체, `web/js/admin/*`, CSV) + **배포 준비 점검**(저장소 비밀값·개인정보, CSP·CORS·Auth URL)
- 방법: 코드·설정 정독, 저장소 반영 대상 파일 스캔(.gitignore 적용, 값 출력 없이 경로·건수만), 클라우드 실측(계정 A·B, Gemini 0, 쓰기 0), QA 증빙 인용. 적대적 검증은 자체 반박 시도로 대신했다(별도 인스턴스 미실시). 테스트 관리자는 정지 상태 그대로 두었다.

## 1. 실행한 확인과 결과

### 1.1 저장소 반영 대상 스캔
- 대상 목록: 스크래치 bare repo로 `git --work-tree=<루트> ls-files -o --exclude-standard` → 475개 파일. `.env`·`web/config.local.js`·`supabase/.temp/`·`.claude/settings.local.json`(없음)은 제외됨을 확인.
- Node 스캐너(값을 출력하지 않고 경로·건수만): `.env`의 TEST_PASSWORD·DB 비밀번호·anon 키 문자열 일치, `AIza…`, `sk-…`, `sb_secret_…`, JWT(역할 디코드), `postgres://user:pw@`, `Bearer` 토큰, 이메일 도메인 분포.
- 결과
  | 항목 | 건수 | 비고 |
  |---|---|---|
  | TEST_PASSWORD 값, DB 비밀번호, anon 키 값 | 0 | |
  | `AIza`·`sk-`·`sb_secret_`·JWT(service_role 포함 모든 역할)·Bearer·DB URL 비밀번호 | 0 | |
  | 프로젝트 ref | 26 | 전부 `_workspace/M1~M4/qa/*.json·*.txt`(REST 결과의 target_host 등) |
  | 테스트 도메인 이메일(`.test` 예약 도메인) | 60여 파일 | 가짜 계정, 실제 사람 아님 |
  | **실제 개인 이메일** | 1 텍스트 파일 + PNG 2개 이상 | `supabase/scripts/bootstrap_admin.sql:13`, `_workspace/M4/qa/t14_01_users.png`, `t14_02_users_approve_dialog.png`(실제 관리자 이름·이메일이 화면에 보임) → SEC-F-27 |
  | `.env.example` | 자리표시자만 | |
  | `MainQuest_5.docx`(압축 해제 후 스캔)·`reference/legacy` | 이메일·키 0 | |
- 이 스캔은 PNG 안의 글자를 읽지 못한다. PNG는 M4 t14_01·02·04·09만 눈으로 확인했다(01·02에서 발견, 04·09는 테스트 계정만). 나머지 PNG(M1~M3b 약 40개)는 미검증이다.

### 1.2 클라우드 실측 (2026-12-15T05:43:53Z, 계정 A·B, Gemini 0)
| 시도 | 결과 |
|---|---|
| A 로그인·B 로그인(로그인 감사 트리거가 있는 상태) | 200·200 (트리거가 로그인을 막지 않음) |
| A 토큰으로 `admin_list_projects`·`admin_view_project`·`admin_view_run`·`admin_ops_summary`·`admin_update_profile` | 5개 모두 403 42501 forbidden |
| anon으로 같은 5개 | 5개 모두 401 42501 permission denied |
| A의 `projects`·`runs`·`documents`를 B 소유로 직접 조회 | 200 [] ×3 |
| A가 전체 페이징으로 읽은 `artifacts` 100행·`run_logs` 316행 중 A 소유가 아닌 행 | 0·0 (B 프로젝트·run 소속 0) |
| A `audit_logs` 조회 / 직접 insert | 200 [] / 403 |
| A 본인 profiles `role=admin` PATCH | 403 42501 |
| `agent-run`·`llm-proxy` OPTIONS, Origin `https://example.github.io` | 403, ACAO 없음 (둘 다) |
| 같은 요청, Origin `http://localhost:5173` | 204, ACAO 있음 (둘 다) → 현재 `ALLOWED_ORIGINS`는 로컬 출처만 |
| `/auth/v1/settings` | `mailer_autoconfirm=true`(Confirm email 꺼짐), `disable_signup=false`, 익명 로그인 false |

### 1.3 QA 증빙 인용 (관리자 계정은 정지 상태라 재실행하지 않음)
- `_workspace/M4/qa/m4_check.json`(2026-12-15T04:54:35Z, 171/171): AC09-01~05(관리자 RPC 200, 직후 `admin.view_project`·`admin.view_run` 감사 정확히 +1, detail은 owner_id·project_id만, CSV purpose 감사, 비관리자·pending 403·anon 401), F13-01~04(관리자 토큰 직접 조회 B 데이터 [] ×4, `mask_preview` 404, `project_step_states` P0002), F06-01(B가 `/auth/v1/token`만으로 로그인 → `auth.login` +1, detail {status, aal, via} IP·UA 없음), F06-02(`record_login` no-op, 이중 기록 없음).
- `_workspace/M4/qa/m4_admin_users.json`(04:54:44Z, 21/21): ADM01-01~08(본인 역할·상태 변경 거부, 비관리자 거부, 감사), ADM02-01~03(부서 감사), F10-01(본인 부서 변경 `profile.self_update`).

## 2. 발견 항목 (신규)

### SEC-F-27: 실제 관리자의 이메일·이름이 공개될 저장소 파일에 들어 있다
- 관점: B, E / 관련 요구: SEC-01(저장소 위생), §11.1 개인정보
- 심각도: 중간 (공개 저장소에 올리는 순간 노출. 관리자 계정 식별자 → 표적 피싱·비밀번호 대입 대상. SEC-F-02·F-05와 겹치면 위험이 커짐)
- 위치: `supabase/scripts/bootstrap_admin.sql:13`(`v_email` 기본값이 실제 개인 메일 주소), `_workspace/M4/qa/t14_01_users.png`, `_workspace/M4/qa/t14_02_users_approve_dialog.png`(사용자 목록 행에 실제 이름·이메일). 값은 이 보고서에 옮기지 않았다.
- 근거: 1.1 스캔(`.test`가 아닌 개인 메일 도메인 1건, 지역부 8자, 자리표시자 패턴 아님), PNG 육안 확인. 다른 텍스트·JSON 파일에는 같은 이름·이메일 0건.
- 공격 시나리오: GitHub Pages(무료 플랜은 공개 저장소)에 저장소를 올리면 누구나 관리자 이메일을 얻어 로그인 대입·피싱·사칭 가입(F-02)에 쓴다.
- 권장 조치: ① `bootstrap_admin.sql`의 값을 `'admin@example.com'` 같은 자리표시자로 되돌리기 ② `_workspace/**/qa/*.png` 중 실제 계정이 보이는 캡처 삭제 또는 가림(M1~M3b PNG 전체 육안 확인 포함) ③ 가장 안전한 방법: Pages에는 `web/`만 배포하고 `_workspace/`·`supabase/scripts/`는 공개 저장소에 넣지 않기(배포 전용 저장소 또는 Actions 아티팩트)
- 담당: backend-dev(①), 오케스트레이터+사용자(②③, 저장소 구성 결정)
- 상태: 신규 — **배포 차단 항목**

### SEC-F-28: 사용자 탈퇴 시 삭제 절차가 없다 (SEC-09 뒷부분)
- 관점: E / 관련 요구: SEC-09
- 심각도: 낮음
- 위치: README·`docs/`·`supabase/scripts/`·마이그레이션에 "탈퇴" 0건(`grep -rln 탈퇴`). 작업 소프트 삭제·정리 SQL(`cleanup_test_data.sql`)은 테스트 계정 전용
- 공격 시나리오: 퇴사·탈퇴자의 업무 입력(원문 input artifact 포함)·감사 대상 데이터가 무기한 남음
- 권장 조치: 운영 절차 문서 1절 + 관리자용 SQL(대상 user_id의 projects·artifacts·documents·runs·run_logs 하드 삭제, profiles 정지·익명화, `auth.users` 삭제는 대시보드). 감사 로그는 변경 금지 정책상 남김을 명시
- 담당: backend-dev(스크립트), doc-writer(README)
- 상태: 신규 (파일럿 전 문서화로 충분)

### SEC-F-29: 본인 이름·부서 변경과 로그인 감사에 빈도 상한이 없어 감사 로그가 커질 수 있다
- 관점: D / 관련 요구: SEC-08, SEC-06
- 심각도: 정보
- 위치: `supabase/migrations/20261214001500_audit_triggers.sql:57-117`(바뀐 칸이 있으면 매번 `profile.self_update`), `:174-196`(세션마다 `auth.login`)
- 근거: 코드. 활성 사용자는 `profiles` name을 반복 PATCH할 수 있고, 로그인은 GoTrue 레이트 리밋만 적용
- 공격 시나리오: 활성 사용자 스크립트로 감사 행을 대량 생성 → 관리자 운영 화면의 최근 감사 로그가 묻힘, 무료 티어 DB 용량 소모
- 권장 조치(선택): SEC-F-26과 함께 수용 기록, 또는 운영 화면 감사 로그에 action 필터
- 담당: backend-dev
- 상태: 신규 — 수용 제안(F-26과 같은 근거: 승인된 사내 사용자만 가능)

## 3. 이월 항목 판정 (M4·M6)

| ID | 판정 | 근거 |
|---|---|---|
| SEC-F-06 (낮음) | **조치 완료** | `auth.sessions` 트리거(1500:174-205)로 클라이언트 협조 없이 기록(F06-01), `record_login` no-op(F06-02), profiles 역할·상태 변경은 트리거(`via` rpc/self/sql_editor). 트리거 함수 EXECUTE 회수, 감사 실패 시 profiles 변경 전체 실패. 로그인 감사 실패는 경고만(로그인 우선) — 설계 수용 |
| SEC-F-10 (정보) | **조치 완료** | 본인 name·department_id 변경 `profile.self_update`(F10-01) |
| SEC-F-13 (낮음) | **조치 완료** | 1600:50-124 다섯 테이블 select에서 관리자 분기 제거(`pg_policies` 정의 확인, 실측 F13-01·03, 본 검토 A 교차 0). 관리자 열람은 감사 RPC 4개만, 감사는 반환 전 같은 트랜잭션. `mask_preview` 404(F13-02). 남은 관리자 직접 읽기는 profiles·departments·audit_logs(메타데이터, C11 결정) |
| SEC-F-25 (정보) | **조치 완료** | STEP 5 안내 문구(QA t14_11·12) |
| SEC-F-22 (낮음) | 잔여 수용 유지 | 변경 없음. REST 직접 호출만 해당(C25 (a)) |
| SEC-F-26 (정보) | 잔여 수용 유지 | 변경 없음 |
| SEC-F-15 (낮음) | 잔여 수용 유지 | README 문서화, 키 경로 uuid 인자 |
| SEC-F-19 (정보) | 잔여 수용 유지 | README 주의, 운영 점검 조회는 배포 후 |
| SEC-F-02 (중간) | **잔여 — 배포 전 조치** | 실측 `mailer_autoconfirm=true`(05:43Z) |
| SEC-F-04 (낮음) | **잔여 — 배포 전 조치** | `web/index.html:20` `connect-src https://*.supabase.co wss://*.supabase.co` |
| SEC-F-05 (낮음) | 미검증 — 확인 방법: 대시보드 Auth > Providers > Email의 최소 길이·문자 요구, Leaked password protection. `/auth/v1/settings`는 노출하지 않음 |
| SEC-F-14 (정보) | **잔여 — 배포 전 결정** | `<user>.github.io`의 모든 프로젝트 페이지가 같은 출처라 localStorage 세션을 공유 |

## 4. M4 변경분 코드 검토 요지 (발견 없음)
- `admin_*` 4개: security definer·`search_path=''`, 첫 줄 `is_admin()`(role admin+active), EXECUTE는 authenticated만(service_role·anon 회수), 필터 문자열은 정규식·목록 검사 후 `strpos`(동적 SQL 없음), 수량자 ≤255. 문서 본문·findings 미반환. `admin_ops_summary`는 업무 내용 없음(STABLE, 감사 없음 — 판단 5).
- `admin_view_project`는 input artifact payload(사용자가 입력한 원문, 마스킹 전)를 관리자에게 돌려준다 — ADM-03 허용 기능이며 열람마다 감사됨. 수용(아래 잔여 위험).
- `admin_list_projects` 감사 detail의 `query`에 관리자가 입력한 검색어가 남는다(관리자 전용 audit_logs). 정보, 수용.
- `web/js/admin/*`: innerHTML류 0건, `h()`·textContent·`renderMarkdown`만. CSV: `= + - @ \t \r` 시작 셀 `'` 접두, 제어문자 제거 후 재검사, RFC 4180 인용(로컬 Node 9개 입력 확인).
- 감사 트리거: 트리거 함수 EXECUTE 회수(직접 호출 불가), `app.audit_reason`은 PostgREST로 사용자가 설정할 수 없음(사용자 RPC 중 set_config 호출 0).

## 5. 검토 후 제외 (X-76~X-86)
| ID | 가설 | 제외 이유 |
|---|---|---|
| X-76 | 비관리자·anon의 관리자 RPC 호출 | 1.2 실측 403/401 ×5 |
| X-77 | 정책 교체 뒤 타인 데이터 직접 읽기 | 1.2 A 교차 0, F13-01 |
| X-78 | 감사 없이 관리자가 업무 데이터 열람 | F13-01~04, 남은 경로는 감사 RPC뿐 |
| X-79 | 감사 행 위조·직접 insert | 403, 트리거 함수 EXECUTE 회수 |
| X-80 | 역할 자기 상승(PATCH·RPC) | 403 42501, ADM01-01 |
| X-81 | 로그인 감사 트리거가 로그인 장애 유발 | 예외 삼킴(1500:184-193), A·B 로그인 200 |
| X-82 | `record_login` 반복으로 로그인 기록 위조·이중 기록 | no-op, F06-02 |
| X-83 | `admin_list_projects` 검색어 SQL 주입·ReDoS | 바인딩 변수·`strpos`, 정규식 없음 |
| X-84 | CSV 앞 공백·전각 `＝`·`|` 시작 셀 수식 실행 | Excel·스프레드시트가 이 형태를 수식으로 실행한다는 재현 근거 없음(앞 공백 셀은 문자열). 실측 불가로 정보 수준에서도 올리지 않음 |
| X-85 | QA JSON의 프로젝트 ref 공개 위험 | 배포 시 `web/config.js`에 같은 ref·anon 키가 공개되어야 동작하므로 추가 노출 없음. 보호는 RLS·RPC 권한(위 실측)에 의존 |
| X-86 | `eval/run_eval.mjs`의 비밀값 출력 | service_role 키 감지 시 중단, 토큰·비밀번호 `[REDACTED]` 치환(165-168, 194-195) |

## 6. 배포 전 조치 목록 (GitHub Pages)
1. **[차단] SEC-F-27**: `bootstrap_admin.sql:13` 자리표시자로, 실제 계정이 보이는 PNG 삭제·가림(M1~M3b PNG 육안 확인). 공개 저장소에는 `web/`만 두는 구성 권장 — 오케스트레이터+사용자, backend-dev
2. **[차단] SEC-F-02**: 대시보드 Auth > Providers > Email "Confirm email" 켜기(SMTP 확인), 가능하면 사내 도메인 제한. 확인: `/auth/v1/settings`의 `mailer_autoconfirm=false` — 사용자
3. **CORS**: Edge Secrets `ALLOWED_ORIGINS=https://<계정>.github.io`(경로 없이, 사용자 지정 도메인이면 그 출처). 운영에서는 localhost 두 출처 제거. 확인: Pages 출처 OPTIONS 204+ACAO, 임의 출처 403 — 사용자(값은 비밀 아님)
4. **Auth URL**: Site URL = `https://<계정>.github.io/<저장소>/`, Redirect URLs = 같은 경로 `/**`(비밀번호 재설정 링크). localhost 항목은 운영에서 제거 — 사용자
5. **CSP(SEC-F-04)**: `web/index.html:20`의 `connect-src`를 `https://<ref>.supabase.co wss://<ref>.supabase.co`로 좁히기. `script-src`의 jsdelivr 경로·SRI 유지 — frontend-dev
6. **config**: 배포본 `web/config.js`에 URL·anon(publishable) 키만. `sb_secret_`·service_role 금지(main.js가 감지 시 중단). 배포 후 번들에서 `sb_secret_`·`AIza` 0건 재확인 — frontend-dev
7. **SEC-F-14**: 같은 계정에 다른 Pages 사이트가 있으면 사용자 지정 도메인 또는 전용 계정·조직 사용 — 사용자 결정
8. **SEC-F-05**: 대시보드 비밀번호 최소 길이·문자 요구·유출 비밀번호 차단 확인 — 사용자
9. **테스트 데이터·계정**: `cleanup_test_data.sql`(M3b-2·M4 QA 행 포함) 실행, 테스트 관리자 정지 유지 확인, 운영 전환 시 테스트 계정 4개+일회용 `mq5test-m4u-` 정지 또는 삭제, 실제 관리자는 `.env` TEST_PASSWORD와 다른 비밀번호 — 사용자
10. **SEC-F-28**: 탈퇴 삭제 절차 README·SQL — backend-dev, doc-writer
11. **HTTPS**: Pages 설정 "Enforce HTTPS" 켜기 — 사용자

## 오케스트레이터 배포 전 조치 기록 (2026-12-15)
- SEC-F-27: `bootstrap_admin.sql` 13행 실제 관리자 이메일 → `admin@example.com` 자리표시자. 그 이메일로 저장소 전체 재검색 0건. 화면 캡처(`_workspace/**/qa/**/*.png`, `docs/design/*.png`)는 .gitignore로 공개 저장소에서 제외(육안 미검증 PNG 포함).
- 공개 대상 364파일(git add, .gitignore 적용) 재스캔: TEST_PASSWORD 값 0, anon 키 값 0, `AIza…`(30+)·`sb_secret_…`·`sk-…`·JWT 0, 실제 사용자 이메일 0. `.env`·`config.local.js`·PNG 제외 확인.
- CSP F-04: Pages 워크플로가 배포 때 `connect-src`를 프로젝트 호스트로 좁힘(`.github/workflows/pages.yml`). config 공개값은 저장소 Variables에서 배포 때만 주입.
