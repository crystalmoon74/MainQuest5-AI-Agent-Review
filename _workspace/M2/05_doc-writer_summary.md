# M2 문서화 요약 (M2-T13)

## 갱신한 파일
- `README.md`: 상태 "M2 완료", 디렉터리 구조(web 하위 폴더, migrations 5개, docs/design, m2_fixture 스크립트), "DB 적용"에 0400·0500 추가와 "M2 적용·검증 절차" 절(0400·0500 -> resume_test_admin -> m2_fixture_artifacts -> rls_check check(85건, 실행마다 fixture 1개 소비) -> suspend_test_admin), "화면 구성 (M2)" 절(작업 목록, 3단 화면, 단계 아이콘 표, STEP 1 자동 저장, STEP 2 승인 ①, 기준 화면 링크), 하네스 "검증 상태"에 M2 실행 기록, "보안 (M2 시점)" 절(이월 표, 사용자 조치 대기, 정리 대상 데이터). M1 기록은 덮어쓰지 않고 유지
- `CHANGELOG.md`: M2 항목 추가(추가/변경/보안/알려진 제한/사용자 조치)
- `docs/PROGRESS.md`: M2 행 완료, "이월 보안 항목" 표, "정리 대상 테스트 데이터" 목록 추가. M3a/M3b 행은 그대로
- PRD: 부록 A에 v2.3이 이미 기록돼 있어 변경 없음. CLAUDE.md: 변경 없음(하네스 구성 자체는 바뀌지 않음)

## 사실 근거
- AC-04·07 통과, M1 AC-01·02·08 회귀 통과, REST 85/85: `03_qa-verifier_report.md`, `docs/acceptance.md`
- 보안 요약·이월: `04_security-reviewer_findings.md`
- 1차 82/85 실패 원인과 오케스트레이터 직접 수정, 작업 중 요청 중계: `02_backend-dev_changes.md` T9 절, `M1/harness_notes.md`

## 모순·주의
- 이월 시점 표기: 요청은 SEC-F-04·08을 이월로만 언급했고, security findings는 둘 다 "M3(Markdown 렌더링과 함께)"라 M3로 적음. SEC-F-12는 findings대로 "M3 전 권장, 늦어도 M6".
- 요청의 "F-11 -> M3b"는 findings의 "M3b 에이전트 쓰기 경로를 만들기 전"으로 적음.
- 삭제된 `[sec-review M2] …`는 security findings 기준 계정 A 소유 소프트 삭제 작업이며, 사용자 요청 목록과 일치.
- backend changes 본문 상단 "전부 미실행"은 T9 이전 기록이고 T9 절과 QA가 최신이라 후자를 따름.
- rls_check 개수: M2 추가 47건은 backend changes 기준, 총 85건은 QA 결과 기준(일치).
- 프런트 changes의 스크린샷 경로(scratchpad)는 문서에 넣지 않음. 기준 화면은 `docs/design/` 3장 확인됨.

## 미검증·사용자 조치 대기로 표기한 항목
- 테스트 관리자 정지 확인(U-05), Security Advisor 확인(U-04): 완료로 쓰지 않고 "사용자 조치 대기"로 기록
- 미검증: pgTAP 2개, 두 탭 동시 승인 실행, 저장 실패·다른 탭 삭제·beforeunload 확인 창 UI, 모바일 폭·WCAG 대비, 자동 저장 디바운스 정확 지연(하네스 결과 인용), 하네스 A/B 비교(M0 이월)

## 비밀값 점검
README·CHANGELOG·PROGRESS에 URL, 프로젝트 ref, 키, 토큰, 비밀번호 없음(자리표시자·SQL 명령 예시만). 테스트 계정 이메일은 이 문서에 쓰지 않음.
