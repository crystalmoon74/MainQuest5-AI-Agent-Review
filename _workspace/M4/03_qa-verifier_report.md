# M4 QA 보고서 (T14 화면) — 2026-12-15
## 요약: 통과 9 / 실패 0 / 미검증 2 (AC-09 화면 범위. REST는 T13 결과 인용, 재실행 안 함. Gemini 호출 0)
환경: 클라우드 + 로컬 웹(127.0.0.1:5173), headless Edge CDP 실시간. 스크린샷: `_workspace/M4/qa/t14_*.png`.
| 항목 | 결과 | 근거 |
|---|---|---|
| 관리자 로그인, 사용자 목록(승인 대기 3 먼저, 본인 행 버튼 없음+이유) | 통과 | t14_01 |
| 승인 대화상자 취소만([M4 QA] 승인 대상) | 통과 | 기본 포커스 "취소", 취소 후 닫힘, profiles/rpc 쓰기 요청 0, 여전히 승인 대기. t14_02 |
| 부서 화면(활성 8·비활성 1, 소속 인원) | 통과 | t14_03 |
| 작업 열람 목록·등급 D 필터 | 통과 | 72건 -> 3건, RPC 인자 p_grade=D, 업무 테이블 직접 select 0. t14_04·05 |
| 상세 1건 | 통과 | "admin.view_project에 기록" 안내, 문서 본문 미표시(masked_text 없음), 편집 버튼 없음. t14_06 |
| 로그 패널 모델명 | 통과 | "모델 gemini · gemini-3.5-flash-lite", 실행 표에도 모델 열. t14_07 |
| CSV 1회 | 통과 | RPC 1회(p_limit 2000, purpose csv), 파일 EF BB BF, CRLF, 헤더·3행. t14_08 |
| 운영 화면 + 감사 확인(AC-09) | 통과 | 카드·Top5·토큰 표, 감사 행 admin.list_projects(limit 2000, 50)·view_project·view_run 생성. t14_09 |
| 계정 A의 #/admin·users·projects·ops | 통과 | 모두 #/projects로 이동, "관리자만 볼 수 있습니다", 상단바 관리자 링크 없음, admin RPC 0. t14_10 |
| STEP 5 SEC-F-25 문구 | 통과 | PRD확정 작업: "…다른 시스템에 게시할 때는 HTML 파일을 쓰세요." / 부적합 리포트: "…내용을 확인한 뒤 게시하세요." t14_11 |
| CSV 수식 이스케이프(`'=` 접두) | 미검증(화면) | 화면 데이터에 `= + - @` 시작 셀이 없어 관찰 불가. frontend-dev Node 단위 5건으로만 확인 |
| 승인 실행 후 감사 행(profile.*) | 미검증 | 지시상 승인 금지. REST T13 admin-users 21/21 인용 |
## 발견 (실패 아님)
1. 관리자 로그인 직후 착지는 #/projects(ADMIN_HOME 아님). 계획과 다르면 main.js 로그인 후 이동 확인(frontend-dev, 낮음).
2. 부서 목록·사용자 필터에 rls_check 잔여 데이터("[rls_check M4] 부서 ...", 비활성) 보임. 정리(U8) 대상.
3. 관리자 STEP 2는 payloadView(키·값 나열)라 작업 화면보다 읽기 불편(frontend-dev 기록 6번과 동일, 선택).
4. 운영 화면 상태별 실행 "실패 16"은 invalid_key 11 등 테스트 이력이며 앱 결함 아님.
