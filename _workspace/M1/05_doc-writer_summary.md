# M1 문서화 요약 (M1-T11)

## 갱신한 파일
- `README.md`: 상태 문구 "M1 완료", 디렉터리 구조(web/, supabase/ 실제 반영), 절 추가(실행 환경 준비, DB 적용, 로컬 실행, 첫 관리자 만들기, RLS 검증), 하네스 "검증 상태"에 M1 실제 실행 기록, 보안(M1 시점) 절 추가
- `CHANGELOG.md`: 새로 작성 (2026-12-14 M0, M1)
- `docs/PROGRESS.md`: M1 행 완료 처리
- CLAUDE.md, PRD: 변경 없음

## 문서에 반영한 사실 근거
- AC-01·02·08 통과, REST 38/38: 03_qa-verifier_report.md
- 보안 결과와 조치: 04_security-reviewer_findings.md "조치 확인" 절

## 모순·주의
- rest/README.md "상태" 절은 "클라우드 미실행"이라고 적혀 있으나 이후 QA가 실제 실행해 통과함(오래된 문구). 이 문서는 backend-dev 소유라 수정하지 않았음.
- 보안 findings 상단 요약은 "조치 완료 0"이지만 하단 "조치 확인" 절이 최신이라 후자를 따름.
- README 보안 절은 SECURITY_REVIEW.md가 아직 없어 findings 파일로 링크함.
- README에 실제 URL·키·비밀번호는 쓰지 않음(자리표시자 사용).

## 미검증으로 표기한 항목
비밀번호 재설정 메일 수신, 가입 UI 정상 제출, pgTAP, 비활성 부서 소속 사용자 화면, 로컬 `db reset` 시드 가드, 하네스 A/B 비교.
