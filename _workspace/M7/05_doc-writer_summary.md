# M4~M7 doc-writer 요약 (마감 모드 최종 1회, 2026-12-15)

## 갱신한 문서
- `README.md`: 배포 URL·저장소 머리, 상태 문구(M0~M7 완료), 디렉터리 구조(mcp/·.mcp.json·workflows·eval), 신규 절 "배포(GitHub Pages + Supabase)"·"MCP 서버"·"평가 결과"·"평가 문항 ↔ 증빙 매핑", "보안(M6 최종)" 절, 하네스 절에 마감 모드·M4~M7 검증 상태. Confirm email·ALLOWED_ORIGINS 안내 갱신.
- `CHANGELOG.md`: M4·M5·M6·M7 항목 추가.
- `docs/PROGRESS.md`: M6·M7 "완료".
- `supabase/tests/unit/README.md`: mcp_server 행.

## 사실 기준
- 통과로 쓴 것: M4 AC-09·14 / M6 배포 화면 QA 9 / M7 단위 160/160·stdio 직접 호출. 사용자 보고 항목(Confirm email 켜짐 `mailer_autoconfirm=false`, Auth URL 설정)은 "사용자 보고"로 표기.
- 미검증으로 쓴 것: pgTAP 전부, 모바일 폭, MCP 클라이언트 연결, Enforce HTTPS, 재설정 메일 도착, 새 실행 429 배포 화면, SEC-F-05.

## 모순·불일치 (수정하지 않음)
1. `docs/acceptance.md`의 AC-14 행이 "미검증"으로 남아 있고 최신 갱신일이 M3b-2입니다. M4 QA·PROGRESS는 AC-14 통과(ac14 3/3)입니다. qa-verifier 소유라 손대지 않았고 README·PROGRESS는 M4 보고서를 따랐습니다.
2. PROGRESS.md "이월 보안 항목"·"M4 이후로 넘길 일"·"정리 대상 테스트 데이터" 절은 M3b-2 시점 기록 그대로입니다(M4~M6에서 닫힌 F-04·06·10·13·25 미반영). M6 최종 판정은 `docs/SECURITY_REVIEW.md` M6 절이 기준입니다.
3. 평가 실패 사례표의 원인·조치는 `docs/evaluation.md` "분석" 절에만 있고 "재발 방지"는 비어 있습니다(재실행 없음).
4. SEC-F-28(탈퇴 삭제 절차)은 backend-dev 스크립트와 README 절이 필요하나 입력에 스크립트가 없어 README에는 "미작성"으로만 적었습니다.
5. README 하단의 이전 마일스톤 보안 절(M3b-2 이하)에는 "M4 예정" 등 옛 문구가 시점 기록으로 남아 있습니다.
