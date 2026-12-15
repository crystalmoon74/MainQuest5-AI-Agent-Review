# M6 QA 보고서 (배포 URL 화면 재확인) — 2026-12-15
## 요약: 통과 9 / 실패 0 / 미검증 3 (Gemini 호출 0, 새 실행 버튼 클릭 0, 가입 제출 0)
환경: https://crystalmoon74.github.io/MainQuest5-AI-Agent-Review/ (GitHub Pages) + M4와 같은 Supabase, headless Edge CDP 실시간, 계정 A. 스크린샷 `_workspace/M6/qa/m6_01~07_*.png`(로컬만).
| 항목 | 결과 | 근거 |
|---|---|---|
| 가입 화면 열기 | 통과 | #/signup 필드 email·password·password2·name·department·consent, 제출 안 함. m6_01 |
| 로그인(계정 A)·free 배너 | 통과 | 로그인 후 #/projects, 배너 문구 표시. m6_02 |
| 작업 목록 | 통과 | 124행 표시. m6_03 |
| 작업(M3b-2 QA case-01 PRD확정) STEP 1~5 | 통과 | 전 단계 열림·잠금 문구 없음, STEP 2 실행 로그 패널(모델 gemini · gemini-3.5-flash-lite, 반복 4회, mask_pii→plan→tool_call/observe 행). m6_04_step1~5 |
| STEP 5 MD·HTML 다운로드 | 통과 | `..._PRD_v1.md` 14,289 B, `..._PRD_v1.html` 19,036 B 저장 확인. m6_07 |
| 콘솔 오류·CSP 위반 | 통과 | Log/Runtime/console 이벤트 0건(로그인~로그아웃 전체) |
| 실패한 네트워크 요청 | 통과 | 리소스 타이밍 status>=400 0건. 호스트 3개뿐: Pages, cdn.jsdelivr.net(supabase-js, SRI 고정·CSP 허용), 프로젝트 Supabase |
| #/admin·/admin/users·/admin/llm 차단 | 통과 | 모두 #/projects로 복귀 + "관리자만 볼 수 있습니다", admin RPC·llm-proxy 요청 0. m6_05 |
| 로그아웃 | 통과 | #/login 복귀. m6_06 |
| 새 실행 429 문구 | 미검증 | 지시대로 실행 버튼 미클릭(완료 작업 STEP 2에는 "실행 취소" 버튼만 보임, 의도 확인 안 함) |
| 일반 작업 B·admin 화면 | 미검증 | 범위 밖(admin 화면은 M4 로컬 웹 기준) |
| 이전 대비 차이 | 참고 | 로컬 web/index.html의 connect-src는 `https://*.supabase.co` 그대로, 배포본만 좁혀짐(오케스트레이터 확인). 이번엔 배포본 CSP를 위반 이벤트 0으로만 확인, 헤더 텍스트 재확인 안 함 |
