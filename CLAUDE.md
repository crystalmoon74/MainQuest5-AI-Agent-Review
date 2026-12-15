## 하네스: AI Agent 전환 검토 서비스 개발 (MainQuest 5)

**목표:** PRD(`MainQuest_5_PRD_v2.md`)의 마일스톤을 계획 → 구현 → 검증 → 보안 → 문서 순서로 개발하고, 결과를 수용 기준으로 확인한다.

**호출 조건:** 이 서비스의 기능 개발·마일스톤 진행·QA·평가·보안 감사·문서 갱신 요청이면 `mq5-dev-orchestrator` 스킬을 사용한다. 하네스 구성 변경은 `harness`, 회고·피드백 반영은 `evolve` 스킬을 사용한다. 단순 질문에는 직접 답해도 된다.

**변경 이력:**
| 날짜 | 변경 내용 | 대상 | 사유 |
| --- | --- | --- | --- |
| 2026-12-14 | Harness v2로 처음 구성 (에이전트 7, 스킬 8 + 오케스트레이터) | 전체 | M0 |
| 2026-12-14 | M1·M2 회고 반영 6건: 스킬을 SKILL.md 경로 Read로 지시, 사용자 직접 작업은 담당 `오케스트레이터+사용자`+완료 근거·마일스톤 닫기 전 확인, 소모성 테스트 데이터 사용량 계획, 작은 테스트 유틸 결함 직접 수정 예외, 작업 중 에이전트 요청 중계, 작업 수 예상치·M3a/M3b 메모 | skills/mq5-dev-orchestrator, skills/milestone-planning | `_workspace/M1/harness_notes.md` 관찰(Skill 도구 부재, T5 수행자 불일치, U-05 정지 기록 누락, fixture 소진, jsonEq 직접 수정, 요청 5건 중계) |
| 2026-12-14 | M3a 회고 반영: 재작업 전 진단 정보(SQLSTATE·HTTP·db_code) 확보 규칙, 클라우드 적용 중 재작업도 한도 포함·근거 보고, 새 테이블 service_role grant 명시+pgTAP 단정, SQL 정규식 수량자 ≤255·길이는 char_length, Edge Function 진단 로그 필드, CLI `--yes`는 승인된 배포 단계만, 실제 환경(Docker 없음·SQL Editor·CLI 배포·logs)으로 스킬 동기화, QA 정적 검사에 수량자 grep | skills/mq5-dev-orchestrator, skills/supabase-backend, skills/acceptance-testing | M3a 재작업 3회(정규식 상한, 서비스 키 추정 오류, service_role profiles 권한)와 CLI 확인 요구. supabase-backend가 초기 설계(admin-llm 함수, update_secret, /config/public, 로컬 스택)에 머물러 실제 구현과 어긋남 |
| 2026-12-15 | M3b-1 회고 반영: 사용량 한도 중단은 SendMessage로 기존 에이전트 재개, Provider·플랫폼 5xx는 1회 재실행으로 재현 확인 후 판정(재작업 미산입), 진단 SQL은 컬럼명 확인 후, 재작업 후 QA·보안 보고서 "검토 후 갱신"을 doc-writer 전에, REST 테스트는 정리 전 진단 필드 기록·사용자 생성 리소스는 구별 속성으로 탐색, CLI 로그 서비스명 `functions`·`logs sources`, Provider responseSchema 최소화+4xx 정제 상세, PII 탐지 정규화+적대적 변형 테스트, 사용자 단계 식별 값 확인, 한도를 사용자 체감 단위로 환산 | skills/mq5-dev-orchestrator, skills/supabase-backend, skills/runtime-agent-loop, skills/milestone-planning | `_workspace/M1/harness_notes.md` M3b-1 관찰 9건(한도 중단 2, 503 두 번, AC-10 설정 이름 불일치, 진단 SQL 왕복, CLI LogsInputError, responseSchema 400, SEC-F-21 마스킹 우회, SECURITY_REVIEW 갱신 순서, 한도 단위) |
| 2026-12-15 | M3b-2 회고 반영: plan 응답 스키마를 단계 도구 키로 좁히고 범위 밖 키는 버리고 기록·도구 설명을 실제 동작과 일치, 마스킹을 메타데이터(파일명 등)까지, 렌더러 내용 보존 시험(범위 `~` 등), 테스트 기대값은 플랫폼 실제 거부 코드·기존 규칙에서 도출·활성 프롬프트 버전 하드코딩 금지, scratch 에이전트별 폴더, 새 테스트 접두사는 정리 SQL 절 동반, 워커 화면 CDP 실시간 검증·미관찰 방어 경로 표기 | skills/runtime-agent-loop, skills/frontend-conventions, skills/supabase-backend, skills/prompt-eval, skills/acceptance-testing, skills/mq5-dev-orchestrator | `_workspace/M1/harness_notes.md` M3b-2 관찰 8건(F2 invalid_args 반복, SEC-F-24 파일명 원문, F1 `~` 취소선, 테스트 기대값 오류 3건, scratch 헬퍼 덮어쓰기, `[SEC]` 정리 누락, pdf.js 워커 headless 멈춤) |
| 2026-12-15 | 마감 모드 추가: 검증은 오케스트레이터 직접 실행, QA는 마일스톤당 1회(화면만, sonnet), 마일스톤 보안 검토를 M6 단일 검토로 통합(워크플로 대신 1명), 재작업 한도 1회·낮음/정보는 잔여 기록, doc-writer·evolve는 마지막 1회, 에이전트 보고 15줄 | skills/mq5-dev-orchestrator | 사용자 요청: 내일 마감, 사용량 한도로 중단이 잦아 QA 등을 축소해 시간·토큰 단축 |
| 2026-12-15 | M5~M7 회고 반영(evolve 5차): 새 러너 1건 시범 실행·같은 키 세팅 순차 실행·러너 출력 ref 가림, 마감 모드에 QA 없이 검증한 AC의 acceptance.md 직접 갱신·공개 배포 전 이메일/캡처/액션 버전 점검 | skills/prompt-eval, skills/mq5-dev-orchestrator | `_workspace/M1/harness_notes.md` M5~M7 관찰 6건(project_201 전체 실패, rate_limited 4건, ref 출력, 관리자 이메일 차단, Pages 액션 v3 실패, AC-14 행 불일치) |
