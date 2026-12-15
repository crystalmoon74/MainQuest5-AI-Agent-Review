---
name: mq5-dev-orchestrator
description: "AI Agent 전환 검토 서비스(MainQuest 5) 개발 하네스의 오케스트레이터. 마일스톤(M1~M7) 단위로 planner → frontend-dev/backend-dev/prompt-engineer → qa-verifier → security-reviewer → doc-writer 순서를 조율한다. 'M1 시작해줘', '다음 마일스톤 진행', '로그인 기능 개발', '관리자 LLM 설정 구현', '에이전트 루프 구현', '평가 돌려줘', '보안 감사', '배포 준비' 같은 개발 요청과, 'M2 다시 실행', 'QA 실패 항목만 재작업', '이전 결과를 바탕으로 수정·보완', '문서만 다시 갱신' 같은 후속 요청에 사용한다. 하네스 자체의 구성 변경은 harness 스킬, 회고·피드백 반영은 evolve 스킬을 쓴다."
---

# MainQuest 5 개발 오케스트레이터

PRD: `MainQuest_5_PRD_v2.md` · 진행 현황: `docs/PROGRESS.md` · 중간 산출물: `_workspace/{M}/`

## 실행 모드: 혼합

| 단계 | 실행 모드 | 선택 이유 |
|-----|---------|---------|
| 1. 계획 | 서브에이전트 위임 (planner) | 결과(작업표) 한 번만 받으면 되고, 다음 단계 전에 **사용자 승인**이 필요하다 |
| 2. 구현 | 서브에이전트 위임, 소유 파일이 겹치지 않는 작업은 한 메시지에서 병렬 호출 | 개발자끼리 대화할 필요 없이 API 계약(작업표)으로 연결된다 |
| 3. 검증 | 생성·검증 패턴, 서브에이전트 위임 (qa-verifier → 실패 시 담당 개발자 재호출, 최대 2회) | 판정 기준(AC)이 객관적이고 재작업 범위가 좁다 |
| 4. 보안 | 마일스톤 검토: 서브에이전트(security-reviewer 1명) / 최종 감사(M6): **워크플로 조율** — 관점 A~F 팬아웃 + 발견 항목별 적대적 검증 | 최종 감사는 관점 목록과 검증 규칙을 코드로 정할 수 있고, 재현 가능해야 한다 |
| 5. 문서 | 서브에이전트 위임 (doc-writer) | 산출물 정리만 하면 된다 |

지속형 에이전트(SendMessage 협업)는 쓰지 않는다. 단계 사이에 사람 확인이 들어가고 작업 단위가 작아 대화 맥락을 유지할 이점이 적기 때문이다.

예외 하나: 병렬 구현 중 한 에이전트가 끝나며 아직 작업 중인 다른 에이전트에게 요청(계약 보완 등)을 남기면, 오케스트레이터가 그 요청을 SendMessage로 바로 전달하고 "반영 여부를 changes에 적으라"고 지시한다. 완료 뒤 재작업 라운드를 한 번 줄일 수 있다(M2: 요청 5건 중계). 에이전트끼리 직접 대화시키지는 않는다.

## 마감 모드 (2026-12-15 사용자 요청, M4 이후 기본)

마감이 가까워 사용량 한도로 자주 중단되면 아래처럼 줄인다. 품질 기준(AC 판정, 비밀값·PII 원칙)은 바꾸지 않고 **반복 확인과 보고 비용**만 줄인다.

| 항목 | 기본 절차 | 마감 모드 |
|---|---|---|
| REST·CLI 검증 | 에이전트 또는 오케스트레이터 | 오케스트레이터가 직접 실행(에이전트 호출 없음) |
| QA | 모듈마다 qa-verifier | 마일스톤당 1회, REST로 못 보는 화면만. REST 재실행 금지. 모델 `sonnet` |
| 보안 | 마일스톤마다 security-reviewer + M6 워크플로(약 20 agent) | 마일스톤 검토는 M6 한 번으로 합침. M6도 워크플로 대신 security-reviewer 1명(실측은 고위험 변경만) |
| 재작업 한도 | 2회 | 1회. 낮음·정보 등급은 고치지 않고 잔여로 기록 |
| 문서 | 마일스톤마다 doc-writer | PROGRESS 행은 오케스트레이터가 갱신, doc-writer는 마지막에 1회(모델 `sonnet`) |
| 회고(evolve) | 마일스톤마다 | 마지막에 1회 |
| 에이전트 보고 | 간결히 | 15줄 이내. 파일 경로·수치·미확인만 |
| AC 기록 | qa-verifier가 acceptance.md 갱신 | QA를 거치지 않은 AC(REST·CLI 직접 검증)는 오케스트레이터가 근거 파일과 함께 acceptance.md 행을 바로 갱신한다 — M4 AC-14가 통과했는데 행이 "미검증"으로 남아 문서끼리 어긋났다 |
| 공개 배포 | — | 푸시 전: 저장소에 들어갈 파일에서 실제 이메일·비밀값 grep(경로만 출력), 사람만 확인 가능한 화면 캡처는 제외, 사용하는 GitHub 액션의 최신 주 버전 확인 — M6에서 bootstrap 스크립트의 실제 이메일이 차단 항목이 됐고 Pages 업로드 액션 구버전으로 1회 실패했다 |

## 에이전트 구성

| 에이전트 | subagent_type | 주요 스킬 | 산출물 |
|---------|--------------|---------|-------|
| planner | planner | milestone-planning | `_workspace/{M}/01_planner_tasks.md`, `docs/PROGRESS.md` |
| frontend-dev | frontend-dev | frontend-conventions | `web/`, `02_frontend-dev_changes.md` |
| backend-dev | backend-dev | supabase-backend, runtime-agent-loop | `supabase/`, `02_backend-dev_changes.md` |
| prompt-engineer | prompt-engineer | prompt-eval, runtime-agent-loop | prompts/schemas/eval, `02_prompt-engineer_changes.md`, `docs/evaluation.md` |
| qa-verifier | qa-verifier | acceptance-testing | `03_qa-verifier_report.md`, `docs/acceptance.md` |
| security-reviewer | security-reviewer | mq5-security-audit | `04_security-reviewer_findings.md`, `docs/SECURITY_REVIEW.md` |
| doc-writer | doc-writer | docs-sync | README, CHANGELOG, `05_doc-writer_summary.md` |

에이전트 프롬프트에는 항상 ① 마일스톤 ID ② 맡은 작업 ID ③ 읽을 파일 경로 ④ 쓸 파일 경로 ⑤ 사용할 스킬 파일 경로("`.claude/skills/{skill}/SKILL.md`를 Read로 읽고 따른다")를 넣는다. 서브에이전트에는 Skill 도구가 없어서 스킬 이름만 주면 따를 수 없다(M1에서 확인).

## 작업 절차

### 0단계: 기존 작업 확인

1. `docs/PROGRESS.md`에서 대상 마일스톤과 상태를 확인한다. 사용자가 마일스톤을 말하지 않았으면 "진행" 상태인 것, 없으면 다음 "대기" 마일스톤을 고른다.
2. `_workspace/{M}/`를 확인한다.
   - 없음 → 1단계부터.
   - 있고 일부 재작업 요청(예: "QA 실패만") → 해당 단계·에이전트만 다시 호출하고 이전 산출물 경로를 넘긴다.
   - 있고 마일스톤 범위 자체가 바뀜 → `_workspace/{M}_{YYYYMMDD-HHMM}/`로 옮긴 뒤 새로 시작.

### 1단계: 계획 (planner)

- `Agent(subagent_type: "planner")`로 작업표를 만든다.
- **사용자 승인 지점:** 작업표 요약(작업 수, 담당, 대상 AC, 확인 필요 사항, PRD 변경 제안)을 보여 주고 승인을 받는다. 승인 없이 구현으로 넘어가지 않는다.

### 2단계: 구현

- 작업표의 선행 관계 순서대로 호출한다. 같은 차수에서 소유 파일이 겹치지 않는 작업은 **한 메시지에 병렬 Agent 호출**로 보낸다.
- M3처럼 prompt-engineer 산출물(프롬프트·스키마)이 백엔드 루프의 입력이면 prompt-engineer를 먼저 끝낸다.
- 완료 알림을 기다린다. 결과를 예측해 다음 단계로 넘어가지 않는다.

### 3단계: 검증 (qa-verifier)

- 모듈(작업 묶음)이 끝날 때마다 qa-verifier를 호출한다.
- 실패 항목은 담당 에이전트를 보고서의 실패 항목 경로와 함께 다시 호출한다. **재작업은 최대 2회.** 그래도 실패하면 멈추고 사용자에게 실패 내용과 선택지를 보고한다(같은 원인 반복은 지시가 아니라 설계 문제일 가능성이 높다).

### 4단계: 보안

- 인증·RLS·LLM 설정·에이전트 루프가 바뀐 마일스톤(M1, M3, M4)은 security-reviewer 1명으로 변경분을 검토한다. 높음 등급 발견은 3단계처럼 재작업한다.
- **M6 최종 감사**는 아래 워크플로를 쓴다. 이 스킬을 사용자가 불러와 "보안 감사"를 요청한 것을 Workflow 사용 동의로 본다. 기본 규모: 관점 6개 × 검토 1 + 발견 항목당 검증 1(최대 약 20회 agent 호출).

```javascript
export const meta = {
  name: 'mq5-security-audit',
  description: '관점 A~F별 보안 검토 후 발견 항목마다 적대적 검증',
  phases: [{ title: '검토' }, { title: '검증' }],
}
const FINDINGS = { type: 'object', required: ['findings'], properties: { findings: { type: 'array', items: {
  type: 'object', required: ['title', 'severity', 'location', 'evidence', 'owner'], properties: {
    title: { type: 'string' }, severity: { type: 'string', enum: ['높음', '중간', '낮음', '정보'] },
    location: { type: 'string' }, evidence: { type: 'string' }, owner: { type: 'string' } } } } } }
const VERDICT = { type: 'object', required: ['status', 'reason'], properties: {
  status: { type: 'string', enum: ['confirmed', 'refuted', 'uncertain'] }, reason: { type: 'string' } } }

const results = await pipeline(
  args.dimensions,   // [{key:'A', focus:'인증·권한'}, ... {key:'F', focus:'배포 설정'}]
  d => agent(`.claude/skills/mq5-security-audit/SKILL.md 를 Read로 읽고 관점 ${d.key}(${d.focus})만 점검하라. 근거 없는 추측은 넣지 않는다.`,
    { label: `검토:${d.key}`, phase: '검토', agentType: 'security-reviewer', schema: FINDINGS }),
  review => parallel((review?.findings ?? []).map(f => () =>
    agent(`다음 발견 항목을 반박해 보라. 이미 막혀 있거나 재현되지 않으면 refuted, 재현되면 confirmed: ${JSON.stringify(f)}`,
      { label: `검증:${f.location}`, phase: '검증', agentType: 'security-reviewer', schema: VERDICT })
      .then(v => ({ ...f, verdict: v }))))
)
const all = results.flat().filter(Boolean)
const confirmed = all.filter(f => f.verdict?.status === 'confirmed')
log(`발견 ${all.length}건 중 confirmed ${confirmed.length}건, 제외 ${all.length - confirmed.length}건`)
return { confirmed, excluded: all.filter(f => f.verdict?.status !== 'confirmed') }
```

- 반환값으로 security-reviewer(단일 호출)가 `docs/SECURITY_REVIEW.md`를 작성한다. 제외 항목도 "검토 후 제외"에 남긴다.

### 5단계: 문서 (doc-writer)

- QA·보안 보고서가 나온 뒤 재작업이 생겼으면, doc-writer보다 먼저 그 보고서 담당(qa-verifier·security-reviewer)을 SendMessage로 불러 원래 기록은 두고 "검토 후 갱신" 절을 덧붙이게 한다. 순서를 거꾸로 하면 문서가 검토 시점 상태(예: 조치 전 "잔여")로 남는다(M3b-1).

- 마일스톤 산출물을 README·CHANGELOG·PROGRESS에 반영한다.
- 마일스톤을 "완료"로 닫기 전에 `오케스트레이터+사용자` 작업의 모든 단계(정리 단계 포함)에 완료 근거가 있는지 확인한다. 없으면 사용자에게 그 단계만 요청하고, 문서에는 "사용자 조치 대기"로 남긴다.
- 사용자에게 보고: 완료 작업, 통과/실패/미검증 AC, 보안 발견, 다음 마일스톤.

## 데이터 전달

- 파일 기반: `_workspace/{M}/{단계번호}_{agent}_{artifact}.md`. 최종 산출물만 `web/`, `supabase/`, `docs/`, `eval/`에 둔다. `_workspace/`는 지우지 않는다(사후 검증과 evolve 회고 자료).
- scratch(임시 스크립트)는 에이전트별 하위 폴더(`scratchpad/{agent}/`)를 쓰고 다른 에이전트의 파일을 덮어쓰지 않는다. 공용 헬퍼를 고쳐 쓰면 다른 쪽 스크립트가 깨진다(M3b-2 `sec/lib.mjs`).
- 새 접두사(`[SEC] …`, `[QA] …` 등)로 테스트 리소스를 만드는 에이전트는 `cleanup_test_data.sql`에 미리보기·삭제 절을 함께 추가하고 보고에 적는다. 소프트 삭제는 파일명 같은 메타데이터를 지우지 않으므로 PII가 들어간 테스트 리소스는 하드 삭제 대상이다(M3b-2 `[SEC]` 작업이 정리 범위 밖이었음).
- M6 워크플로만 구조화 반환값을 쓰고, 결과를 `_workspace/M6/04_security_workflow_result.json`에 저장한다.

## 오류 처리

| 상황 | 대응 |
|-----|-----|
| 에이전트 실패 | 1회 재호출. 다시 실패하면 해당 작업 없이 진행하고 보고서에 누락을 적는다 |
| 사용량 한도·인증 만료·권한 거부 | 재시도하지 않는다. 부분 산출물을 직접 열어 진행 정도를 확인하고 사용자에게 보고(한도 해제 시각 포함). 해제되면 새 에이전트를 띄우지 말고 **SendMessage로 중단된 에이전트를 이어 실행**한다(맥락·부분 파일이 남아 있어 그대로 완료된다, M3b-1 T1~T5). 해제를 오래 기다려야 할 때만 `_workspace/{M}/BLOCKED.md`에 기록 |
| Provider·플랫폼 5xx(Gemini 503, 배포 직후 첫 요청 등) | 같은 호출을 1회 다시 실행해 재현 여부부터 본다. 재현되지 않으면 일시 오류로 기록만 하고 재작업으로 세지 않는다. 재현되면 아래 진단 행으로 간다(M3b-1: 503 두 번 모두 재실행으로 해소, 코드 결함 아님) |
| Gemini 무료 티어 한도 | prompt-engineer 평가·QA 실행을 멈추고 진행 건수를 기록. 추정값으로 채우지 않는다 |
| 클라우드 적용·배포 중 오류, 또는 화면에 일반 오류 문구만 보임 | **재작업을 맡기기 전에 진단 정보부터 확보한다**: 테스트 계정으로 같은 호출을 REST로 재현해 SQLSTATE·HTTP 상태·오류 토큰을 받고, Edge Function이면 `supabase logs`로 이벤트·`db_code`를 본다. 진단 없이 추정만으로 맡기면 재작업 한 번을 날린다(M3a 재작업 2: 키 선택을 의심했으나 실제 원인은 테이블 권한). 재작업 지시에는 확보한 오류 코드와 재현 방법을 그대로 넣는다. 테스트가 정리(소프트 삭제)로 증거를 가렸으면 사용자 SQL로 읽기 전용 조회를 하되, 쿼리를 쓰기 전에 마이그레이션의 컬럼명을 확인한다(M3b-1에서 컬럼명 오류로 왕복 1회 낭비) |
| QA 재작업 2회 초과 (클라우드 적용 중 재작업 포함) | 멈추고 사용자 결정 요청. 원인이 확정됐고 수정 범위가 좁으면 그 근거를 함께 보고해 사용자가 추가 1회를 판단하게 한다 |
| 산출물 충돌(changes는 완료, QA는 실패) | QA 결과를 따르고 충돌을 보고서에 남긴다 |
| 에이전트가 판단 근거를 남기지 않고 멈춤 | 오케스트레이터는 확인한 사실만 채우고 판단은 추측해 쓰지 않는다 |
| 검증 중 테스트 유틸·설정의 작은 결함(1~2줄, 제품 동작과 무관) | 오케스트레이터가 직접 고치고 해당 changes 파일과 harness_notes에 원인·수정·재실행 결과를 적는다. 재작업 루프(재호출·재검증)를 돌리면 비용이 결함 크기보다 크다. 제품 코드(web/·migrations/·functions/) 결함은 이 예외에 해당하지 않는다 |
| 워크플로 일부 agent() null | `.filter(Boolean)`로 제외하고 제외 건수를 log·보고서에 적는다 |

## 테스트 시나리오

### 정상 흐름
1. 사용자: "M1 시작해줘" → 0단계에서 `_workspace/M1/` 없음 확인.
2. planner가 작업표 작성(작업 크기 기준 "파일 1~5개"를 따르면 마일스톤당 대략 10~13개: M1 12개, M2 13개) → 사용자 승인.
3. backend-dev(마이그레이션·RLS)와 frontend-dev(로그인·가입 화면) 병렬 실행.
4. qa-verifier: AC-01, 02, 08 통과 → security-reviewer: 높음 0건 → doc-writer 문서 갱신.
5. 기대 결과: `docs/PROGRESS.md`의 M1 "완료", `docs/acceptance.md`에 3건 통과 기록.

### 오류 흐름
1. M3 qa-verifier가 AC-12 실패 보고(`admin-llm` 오류 응답에 Provider 오류 본문이 그대로 노출).
2. backend-dev를 실패 항목 경로와 함께 재호출 → 수정 → qa 재검증 통과.
3. 같은 실패가 2회 반복되면 멈추고 사용자에게 보고. 보고서에 "AC-12 재작업 2회" 기록.

### 후속 요청 흐름
1. 사용자: "M2 QA 실패한 것만 다시 해줘" → `_workspace/M2/03_qa-verifier_report.md`의 실패 항목만 담당 에이전트에 재배정 → qa 회귀 확인 → doc-writer 갱신.
