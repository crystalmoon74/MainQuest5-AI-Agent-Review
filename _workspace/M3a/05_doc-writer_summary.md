# M3a 문서화 요약 (M3a-T15)

## 갱신한 파일
- `README.md`: 상태 "M3a 완료", 디렉터리 구조(migrations 0600~0900, functions/, web/js/admin/, 새 스크립트), "DB 적용" 7~10번과 "M3a 적용 순서" 절(Vault 확인, 0600->0700->0800->0900, 0900 권한 확인 SQL, Advisor 예상 항목, REST·limits, 누출 확인 SQL), "Edge Function 배포 (M3a)" 절(`npx --yes supabase@3.6.0 login`, `functions deploy llm-proxy --remote=YOUR_PROJECT_REF --use-api`, 에이전트 실행 시 `--yes`, `secrets set ALLOWED_ORIGINS`, 스모크, 대시보드 대안은 미실행 표기), "관리자 LLM 설정 (M3a)" 절(관리자 등록 -> #/admin/llm -> 생성·키 입력(쓰기 전용·마스킹) -> 연결 테스트 -> 활성 지정 -> 배너 -> 키 교체·유료 전환)과 무료 티어 주의(SEC-05, SEC-F-19), 하네스 "검증 상태"에 M3a 실행 기록, "보안 (M3a 시점)" 절. M1·M2 기록은 덮어쓰지 않음
- `CHANGELOG.md`: M3a 항목(추가/변경/수정 0800·0900/보안/알려진 제한/사용자 조치)
- `docs/PROGRESS.md`: M3a 행 완료(AC-12·13·16, M1·M2 회귀), 이월 보안 표(SEC-F-12 조치 완료, F-04 부분, 신규 F-15~F-20), 정리 대상 데이터(M3a 추가분 + M2 분 구분)
- PRD: 부록 A에 v2.4가 이미 기록돼 있어 변경 없음. CLAUDE.md: 변경 없음(하네스 구성 자체는 바뀌지 않음, 에이전트 7·스킬 표 그대로)

## 사실 근거
- AC-12·13·16 통과, M1·M2 회귀 통과, REST 128/128, limits 4/4: `03_qa-verifier_report.md`, `docs/acceptance.md`, `02_backend-dev_changes.md` T11 절
- 재작업 1~3 원인·수정·클라우드 확인: `02_backend-dev_changes.md` 재작업 절
- 보안 발견 F-15~F-20, 이월 상태: `04_security-reviewer_findings.md`
- 하네스 관찰(CLI `--yes`, 재작업 한도 초과, 회고 규칙 첫 적용): `_workspace/M1/harness_notes.md` M3a 행과 요청 내용

## 모순·주의
- backend changes 상단의 "전부 미실행"과 T9~T11 절: 상단은 구현 시점 기록이고 T9·T11 및 QA가 최신이라 후자를 따름.
- 보안 보고서의 "10:30Z까지 전수 검사" 표기는 실제 시각(09:53Z)과 맞지 않는다고 오케스트레이터가 정정함(T14 사전 기록). 문서에는 시각을 쓰지 않고 "CLI event_message 검색 0건, parsed.context 전수 검색은 미확인"으로 적음.
- README 배포 절은 작업표의 `--project-ref` 대신 CLI 3.6.0 실제 플래그 `--remote=<project-ref>`(backend changes D10)로 적음.
- 작업표의 `autocomplete="new-password"` 대신 구현은 `off`(frontend 차이 7). README에는 속성 값을 쓰지 않고 SEC-F-16으로만 언급.
- F-16 관련 "브라우저 비밀번호 저장 확인·정리"는 사용자 보고뿐이고 제안이 실제로 떴는지·무엇을 지웠는지는 기록이 없어 "사용자 보고, 동작 미검증"으로 둠.
- 활성 설정 삭제 방지·누출 SQL 8번 대상 패턴에 `[QA]` 접두가 없을 수 있다는 QA 메모는 사용자가 누출 SQL을 실행했다는 보고만 있어 문서에는 "Vault 고아 여부는 사용자가 누출 SQL로 확인(사용자 보고)"으로 적음.

## 미검증·사용자 보고만 있는 항목
- 사용자 보고(직접 결과를 보지 못함): Vault 확장·0600~0900 적용, Security Advisor, CLI 로그인, 실제 관리자 부트스트랩·키 입력·연결 테스트·활성 지정, 누출 확인 SQL, 0900 권한 확인(user_id·role·status true, email false), 브라우저 비밀번호 저장 확인·정리, 테스트 관리자 정지
- 미검증: pgTAP 2개, paid 활성 시 배너 숨김 UI, 활성 지정 직후 배너 즉시 갱신 UI, 실제 브라우저 키 저장 제안, 대시보드 Logs `parsed.context` 검색(U13), 모바일 폭, 대시보드 편집기 배포 대안
- QA 부가 관찰 3건(throttled 안내 잔존, `.notice--warn` 대비 3.25:1, autocomplete=off)은 CHANGELOG 알려진 제한에 일부 기재(autocomplete는 SEC-F-16으로)

## 비밀값 점검
README·CHANGELOG·PROGRESS에 URL, 프로젝트 ref(자리표시자 `YOUR_PROJECT_REF`), 키, 토큰, 비밀번호, 이메일 없음. 가짜 키는 접두어 `MQ5FAKEKEY`·`AIza`만 언급하지 않음(문서에 키 형태 문자열 없음). 끝 4자리 예시는 `••••abcd` 자리표시자만 사용.
