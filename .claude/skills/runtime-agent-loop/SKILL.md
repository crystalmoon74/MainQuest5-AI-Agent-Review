---
name: runtime-agent-loop
description: "서비스 안에서 동작하는 에이전트 루프(agent-run Edge Function)의 규격: 계획→도구 호출→결과 관찰→다음 행동, state 구조, 도구 7종 입출력 스키마, 종료 조건, 실패 처리, 권한 최소화, 실행 로그 기록. 에이전트 루프·도구·runs/run_logs 코드를 작성·수정·검증할 때 사용한다. Claude Code 개발 하네스(.claude/agents) 자체를 다루는 작업에는 쓰지 않는다."
---

# 런타임 에이전트 루프 규격

이 스킬은 PRD §6을 구현 가능한 규칙으로 옮긴 것이다. 평가 문항 2번(도구 연결)과 3번(에이전트 루프)의 채점 근거가 되므로 규격을 임의로 줄이지 않는다. 바꿔야 하면 planner에게 "PRD 변경 제안"으로 올린다.

## 1. 루프 구조

```
while (true):
  plan    = LLM(현재 state + 단계 목표 + 사용 가능한 도구 목록) → {"tool": "...", "args": {...}, "reason": "..."}
  log("plan", plan)
  result  = tools[plan.tool](plan.args)        # 서버 함수, 권한 범위 안에서만
  log("tool_call" / "observe", result)
  state   = reduce(state, plan, result)         # DB runs.state 저장 (매 반복)
  verdict = checkTermination(state)             # 아래 3절
  if verdict != "continue": break
```

- **단계(stage) 하나 = 루프 하나.** `analyze` → (승인 ①) → `assess` → (승인 ②) → `prd` → (승인 ③). 승인은 루프 밖에서 사람이 한다. 루프가 다음 단계로 스스로 넘어가지 않는 이유는, 승인 지점이 평가 문항 4번의 핵심이기 때문이다.
- `plan` 응답은 JSON 스키마(`schemas/plan.json`)로 검증한다. 목록에 없는 도구 이름이 오면 실행하지 않고 오류로 기록한다.
- 매 반복 후 state를 저장해야 Edge Function 시간 제한이나 오류로 끊겨도 `run_id`로 이어서 실행할 수 있다.

## 2. state

```json
{
  "run_id": "uuid", "project_id": "uuid",
  "stage": "analyze | assess | prd | done",
  "status": "running | awaiting_approval | completed | failed | cancelled",
  "iteration": 0,
  "llm": {"setting_id": "uuid", "provider": "gemini", "model": "..."},
  "inputs": {"task_name": "", "problem": "", "goal": "", "docs": ["doc_id"]},
  "artifacts": {"analysis": null, "assessment": null, "prd_md": null},
  "pending_questions": [],
  "tool_history": [{"tool": "", "args_hash": "", "ok": true}],
  "errors": []
}
```

`llm`은 실행 시작 시점의 활성 설정을 고정해 담는다. 실행 도중 관리자가 설정을 바꿔도 진행 중 실행은 기존 설정을 유지한다 (LLM-06).

## 3. 종료 조건

| 조건 | status | 비고 |
|------|--------|------|
| 현재 단계 산출물이 `validate_schema` 통과 | `awaiting_approval` | 정상 종료 |
| assess 결과 등급 D 또는 보류 | `completed` | 부적합 리포트 저장, PRD 단계 없음 |
| 단계당 반복 6회 도달 | `failed` | 사유: max_iterations |
| 단계당 토큰 예산 초과 또는 120초 초과 | `failed` | 부분 결과 저장 |
| 같은 도구+같은 인자(args_hash) 2회 연속 | `failed` | 사유: loop_stall |
| 사용자 취소 | `cancelled` | |

## 4. 도구 7종

입출력 JSON 스키마는 `supabase/functions/_shared/schemas/{tool}.input.json`, `{tool}.output.json`에 둔다 (prompt-engineer 작성). 요약은 다음과 같다.

| 도구 | 입력 | 출력 | 권한 |
|------|------|------|------|
| `extract_document` | `{doc_id}` | `{text, char_count, type_tag}` | 요청자 소유 문서만 (사용자 토큰으로 조회) |
| `mask_pii` | `{text}` | `{masked_text, findings:[{type,count}]}` | 계산만 |
| `analyze_task` | `{task_name, problem, goal?, doc_texts[]}` | `{as_is[], problems[], goals[], tags{}, questions[]}` | llm-proxy 호출만 |
| `score_suitability` | `{analysis}` | `{units:[{name, scores{C1..C8}, hard_stop, grade, rationale}]}` | llm-proxy 호출 + 규칙 엔진 |
| `generate_prd` | `{analysis, assessment, pattern?}` | `{prd_md, sections[]}` | llm-proxy 호출만 |
| `validate_schema` | `{kind, payload}` | `{valid, missing[], errors[]}` | 계산만 |
| `save_artifact` | `{project_id, stage, payload}` | `{version}` | 요청자 project에만 쓰기 (RLS) |

- `mask_pii`는 LLM으로 텍스트를 보내는 모든 도구보다 먼저 실행되어야 한다. 코드로 강제한다: `analyze_task` 등은 `masked: true` 표시가 없는 텍스트를 거부한다.
- plan 단계가 LLM에 주는 응답 스키마의 `args`는 **그 단계 도구들이 실제로 쓰는 키로만** 좁힌다. 모든 도구의 키를 한 객체로 합치면 모델이 쓰지 않는 키를 채우고, 서버의 도구별 엄격 검사가 매번 거부해 반복 한도로 끝난다(M3b-2 F2). 서버는 도구 인자 스키마 밖의 키를 버리고 키 이름만 로그에 남기되, 필수 키 누락·enum 위반·다른 단계 값·소유하지 않은 id는 그대로 거부한다. 버리는 것만으로는 허용 범위가 넓어지지 않는다.
- 도구 설명(`x-tool-docs`)과 관찰 문구는 실제 동작과 같게 유지한다. "다음에 X가 필요" 같은 문구가 바뀐 동작과 어긋나면 모델이 불필요한 호출을 반복한다. 도구 동작을 바꾸는 쪽은 해당 문구 위치를 prompt-engineer에 인계한다.
- `score_suitability`의 `grade`와 `hard_stop`은 LLM이 아니라 `rules/grading.ts`가 계산한다. LLM은 항목별 점수와 근거만 낸다.

## 5. 실패 처리

| 실패 | 처리 |
|------|------|
| LLM 429 / 5xx / 네트워크 | 1s→2s→4s 백오프, 최대 3회. 429가 무료 티어 일일 한도이면 재시도하지 않는다(재시도해도 같은 결과) |
| JSON 파싱·스키마 불일치 | 오류 메시지를 넣어 1회 재요청 → 실패 시 원문 저장, 사람에게 표시 |
| 문서 추출 실패 | 해당 문서 건너뛰고 경고, 붙여넣기 안내 |
| 권한 오류(RLS) | 즉시 중단, 재시도 없음, audit_logs 기록 |

## 6. 실행 로그 (run_logs)

반복마다 `seq`를 증가시키며 `type ∈ {plan, tool_call, observe, approval, error}`, `payload`, `latency_ms`, `tokens`를 기록한다.
- payload에는 **마스킹된 텍스트만** 넣는다. 원문 PII나 API 키가 로그에 들어가면 관리자 화면을 통해 노출된다.
- PII 탐지기는 매칭 전에 정규화한다(NFKC, `\p{Cf}` 제거, `\p{Zs}`·탭 → 공백, NUL·제어문자 제거). 단위 테스트에는 평가셋의 정상 표기뿐 아니라 적대적 변형(NBSP·전각 공백·보이지 않는 문자·괄호 지역번호·`/` 구분)과 오탐 경계값(날짜·금액·버전)을 처음부터 넣는다. 정상 표기만 시험하면 실제 문서·붙여넣기에서 흔한 표기가 빠져 LLM에 원문이 간다(M3b-1 SEC-F-21, 보안 실측에서 처음 발견).
- 마스킹 대상은 "본문"이 아니라 **저장되거나 LLM·응답으로 나가는 사용자 입력 문자열 전부**다. 파일명·제목·태그 같은 메타데이터도 같은 정규화·마스킹을 거친 뒤 저장하고, 길이 검사는 마스킹 뒤 값으로 한다. 작업표에서 저장 필드 목록으로 빠진 것이 없는지 확인한다(M3b-2 SEC-F-24: 본문만 마스킹하고 파일명은 원문 저장). 메타데이터는 소프트 삭제·문서 삭제 뒤에도 남는 경우가 많다.
- 프런트의 실행 로그 패널은 이 테이블을 시간순으로 보여 준다.

## 7. 권한 최소화 점검

- 브라우저 → `agent-run`: 사용자 JWT 필수. 함수 안에서 사용자 토큰으로 만든 클라이언트로 DB에 접근해 RLS가 적용되게 한다.
- 서비스 역할 키는 `llm-proxy`의 Vault 조회와 `run_logs` 기록에만 쓴다.
- 에이전트 도구 목록에 웹 접근, 파일 삭제, 다른 사용자 조회 도구를 추가하지 않는다.
