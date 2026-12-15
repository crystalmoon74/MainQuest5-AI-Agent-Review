---
name: docs-sync
description: "프로젝트 문서 구조와 갱신 규칙: README(소개·구조·로컬 실행·배포·하네스 구성·런타임 에이전트), CHANGELOG, docs/PROGRESS.md, PRD 변경 이력, CLAUDE.md 하네스 변경 이력. 마일스톤 종료 후 문서 반영, README 정리, 변경 이력 기록 요청 시 사용한다."
---

# 문서 동기화

## 1. 문서 지도

| 문서 | 내용 | 갱신 시점 |
|-----|-----|---------|
| `README.md` | 아래 2절 구조 | 마일스톤 종료 |
| `MainQuest_5_PRD_v2.md` | 요구사항 (부록 A 변경 이력) | PRD 변경 승인 시 |
| `CHANGELOG.md` | 날짜별 사용자 관점 변경 | 마일스톤 종료 |
| `docs/PROGRESS.md` | 마일스톤 현황표 | planner·doc-writer |
| `docs/acceptance.md` | AC별 검증 결과 | qa-verifier |
| `docs/evaluation.md` | 세팅 비교표·실패 사례표 | prompt-engineer |
| `docs/SECURITY_REVIEW.md` | 보안 검토 | security-reviewer |
| `CLAUDE.md` | 하네스 호출 조건 + 하네스 변경 이력만 | 하네스 변경 시 |

## 2. README 구조

```markdown
# AI Agent 전환 검토 Assistant
소개 2~3줄, 배포 URL, 스크린샷
## 주요 기능
## 아키텍처 (PRD §8 그림 요약)
## 디렉터리 구조
## 로컬 실행 (Supabase 로컬 → 함수 → 웹)
## 배포 (GitHub Pages + Supabase)
## 관리자 초기 설정 (부서 CSV, LLM 설정 — 키는 관리자 화면에서 입력)
## 런타임 에이전트 (루프·도구·종료 조건 요약 → runtime-agent-loop 스킬 링크)
## 개발 하네스 구성
   - 사용한 메타스킬: revfactory/harness v2 (Apache-2.0)
   - 에이전트 표 (이름·역할·모델·주요 스킬)
   - 스킬 표 (이름·용도·사용 에이전트)
   - 오케스트레이션 흐름 그림과 실행 모드 선택 이유
   - 실행 방법 (호출 문구), 회고·evolve 이력
## 평가 결과 (evaluation.md 요약 링크)
## 보안 (SECURITY_REVIEW.md 링크)
## 라이선스·출처
```

## 3. 작성 규칙

- QA에서 "통과"한 기능만 "동작함"으로 쓴다.
- 비밀값·실제 키·개인정보·내부 URL 금지. 자리표시자 사용.
- 하네스 표는 `.claude/agents/`, `.claude/skills/`의 실제 파일과 대조해 쓴다. 파일 목록과 README가 다르면 평가자가 혼란스러워한다.
- 이전 마일스톤 기록은 덮어쓰지 않고 추가한다.
