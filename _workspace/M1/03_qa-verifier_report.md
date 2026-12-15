# M1 QA 보고서 — 2026-12-14

환경: Supabase 클라우드(개발 프로젝트, 마이그레이션 3개 적용) + 로컬 웹(`python -m http.server -d web 5173`) + headless Edge 159(CDP, Node 24 WebSocket). 비밀번호·토큰·키는 어떤 증적에도 기록하지 않음(`grep eyJ|access_token|refresh_token` 0건 확인).

## 요약: 통과 3 / 실패 0 / 미검증 0 (대상 AC-01, AC-02, AC-08) — 부가 관찰 2건(실패 아님)

| AC | 결과 | 근거(명령·응답·경로) | 실패 시 재현 방법 | 담당 |
|----|-----|------------------|--------------|-----|
| AC-01 부서 미선택 가입 불가 | 통과 | (1) UI: `#/signup`에서 부서 미선택으로 제출 -> "입력 내용을 확인해 주세요." + "부서를 선택해 주세요", 부서 select 포커스, `/auth/v1/signup` 요청 0건(CDP Network). `qa/ui_check_result.json`, `qa/ui_ac01_signup_no_department.png`. 드롭다운은 active 부서 8개(이름순). (2) API 우회: anon 키로 `/auth/v1/signup` 직접 호출 4종(부서 없음 / consent 없음 / 존재하지 않는 부서 / metadata 빈 값) 모두 500 `unexpected_failure`, 세션 없음, 계정 미생성. `qa/ac01_api_bypass_qa.json`. (3) 기존 `rls_check signup` 12/12(우회 5건 차단)는 backend 기록 인용 | - | - |
| AC-02 승인 전 로그인 -> 승인 대기 | 통과 | (1) UI: pending 계정(mq5test-pending) 로그인 -> `#/pending` "승인 대기 중입니다", 이름·이메일·부서(IT운영팀) 표시. 이후 `#/projects` 직접 이동해도 `#/pending`으로 복귀. 요청 순서: token 200 -> rpc/record_login 204 -> profiles 200. `qa/ui_check_result.json`, `qa/ui_ac02_pending_screen.png`. (2) 서버: rls_check 재실행에서 AC02-01(status=pending), AC02-04(pending projects insert 거부), AC02-05(조회 0건), AC02-06/07(본인 status·role 수정 거부), AC02-08(자기 승인 RPC 거부), AC02-02(metadata role/status 무시) 전부 통과. (3) active 계정(mq5test-a) 로그인 -> `#/projects` 상단바(이름·부서·로그아웃) + "작업 목록 화면은 M2 준비 중입니다." `qa/ui_active_projects_placeholder.png`. 목(mock) 없음 | - | - |
| AC-08 A 토큰으로 B 작업 조회 거부 | 통과 | `node supabase/tests/rest/rls_check.mjs check --reuse --out _workspace/M1/qa/rls_check_result_qa.json` -> total=38 passed=38 failed=0, 종료 코드 0. AC08-03(B id 조회 0건), 04(전체 조회에 타인 0건), 05(수정 0행), 06(삭제 0행), 07(B 데이터 보존), 08(owner_id=B insert 거부), 12(anon 거부), 13(B 프로필 0건), 09/10(admin 읽기만 허용, 수정 0행), 11(grade 직접 수정 거부) 전부 통과 | - | - |

rls_check 38건 AC별: AC-01 1, AC-02 5, AC-08 10, ADM-01 4, ADM-02 1, AUTH-04 3, AUTH-05 1, SEC-02 1, SEC-08 7, WS-01 2, setup 3. 모두 통과. 결과 파일: `_workspace/M1/qa/rls_check_result_qa.json`.

미검증(M1 AC 아님, 참고): AUTH-03 비밀번호 재설정 메일 수신·새 비밀번호 설정(F18~F21, 메일 필요), 가입 UI 정상 제출(F8)은 테스트 계정 추가 생성을 피하려 실행하지 않음(rls_check signup 12/12가 서버 측은 증명). pgTAP 미실행(REST로 대체).

## 정적 검사 결과

| 검사 | 결과 |
|-----|-----|
| `grep innerHTML web/js` (render.js 제외) | 0건 통과. `insertAdjacentHTML|outerHTML|document.write|eval(` 도 0건 |
| 비밀값 패턴 `AIza..|sk-..|service_role` (web/ docs/ README.md) | 4건 매치, 모두 비밀값 아님: `web/config.js:3-4` 주석(넣지 말라는 안내), `web/js/main.js:132` 키 거부 조건(`decodeJwtRole(anonKey) === 'service_role'`), `main.js:142` 오류 안내 문구. 실제 키 값 0건. 통과. `web/config.local.js`는 gitignore(.gitignore:10)에 있음 |
| `TODO(mock)` web/js | 0건 통과 |
| `localStorage` web/js 직접 사용 | 0건 통과(supabase-js 내부 사용은 대상 아님) |

## 경계면 불일치

대조한 것: `web/js/api.js` 호출 <-> 마이그레이션 <-> rls_check/브라우저 실제 응답.

| 항목 | 프런트 호출 | 백엔드 실제 | 판정 |
|-----|----------|----------|-----|
| departments select | `select('id,name').eq('active',true).order('name')` (anon) | anon select 권한 + active 정책. UI에서 8개 반환, DEPT-01/02 통과(비활성은 안 보임) | 일치 |
| profiles select + `department:departments(id,name)` 조인 | 본인 행, 컬럼 `user_id,name,email,role,status,consent_at` | authenticated select 전체 컬럼 grant, 본인 행 정책. 조인 대상 departments는 "active 또는 본인 소속" 정책. 실제 UI에서 pending·active 모두 200 + 부서명 표시 | 일치 |
| signUp metadata 키 | `name`, `department_id`, `consent:true` | `handle_new_user()`가 동일 3키만 읽음. 정상 가입 12/12, 우회 4종 차단 | 일치 |
| 가입 거부 오류 | `unexpected_failure`·`http_500` -> "가입 정보(부서·이름·동의)를 확인해 주세요" | 실제 500 `unexpected_failure` "Database error saving new user" (확인) | 일치 |
| record_login RPC | `rpc('record_login')` 로그인 직후 1회 | authenticated EXECUTE, 실제 204. pending 계정에서도 성공(AC02-09). 60초 내 중복은 무시되나 오류 아님 | 일치 |
| 로그인 오류 | `invalid_credentials` | UI에서 틀린 비밀번호 -> "이메일 또는 비밀번호가 올바르지 않습니다" 확인 | 일치 |
| 오류 코드 `42501` 매핑 | "권한이 없습니다" | RLS/컬럼 권한 거부는 403 42501 (rls_check) | 일치 |
| 백엔드 추가 제한 1~7(자기 status 변경 금지, 컬럼 grant 제한, 60초 중복 무시, 정지 사용자 update 0행 등) | M1 화면은 해당 호출 미사용(계약 #6, 11, 12, 13 미사용) | 프런트 영향 없음 | 영향 없음 |

부가 관찰(실패 아님):
1. `departments` 조인이 비활성 부서 소속 사용자에게도 이름을 돌려주도록 되어 있음(백엔드 차이 #5). 프런트는 `department`가 null이어도 처리하는지는 M1에서 비활성 부서 사용자 시나리오로 검증하지 않음(미검증, M4 부서 관리 시 확인 권장).
2. 가입 UI 정상 제출 경로(F8), 재설정 흐름(F18~F21), 정지 계정 화면(F13)은 이번 실행 범위 밖.

## 회귀 확인 (이전 실패 항목)

이전 QA 보고서 없음(M1 첫 검증). backend T5의 38/38 결과를 `--reuse`로 재실행해 동일하게 38/38 통과, 회귀 없음.

## 실행 메모

- 로컬 웹 서버와 headless Edge는 검증 후 종료함(5173 응답 없음 확인).
- UI 자동화 스크립트는 임시 폴더에만 두었고 저장소에 포함하지 않음. 증적: `_workspace/M1/qa/ui_check_result.json`, `ui_*.png` 3장, `ac01_api_bypass_qa.json`, `rls_check_result_qa.json`.
- 테스트 계정 e-mail과 부서명은 증적에 포함되나 비밀번호·토큰은 없음. M6 배포 전 `supabase/scripts/cleanup_test_data.sql` 정리 필요(작업표 C2).
