# M3b-1 prompt-engineer 변경 (T1·T2)

작성: prompt-engineer · 2026-12-14 · LLM 호출 0회 (Vault 키 없음)
근거: `_workspace/M3b/01_planner_tasks.md`(T1·T2, 판단 5·6·11, "스키마 부분집합", 계약 #45·#48), PRD v2.5 §6·§11·§12, `reference/legacy/config.js`(SYSTEM_PROMPT·REPORT_SCHEMA·RUBRIC)·`core.js`·`agent.js`, 스킬 prompt-eval·runtime-agent-loop

## 1. 파일 목록 (모두 새 파일, 기존 파일 이름·경로 변경 없음)

| 파일 | 내용 |
|-----|-----|
| `supabase/functions/_shared/prompts/plan.v1.md` | 세 단계 공용 계획 프롬프트 |
| `supabase/functions/_shared/prompts/analyze.v1.md` | 분석(analyze_task) 프롬프트 |
| `supabase/functions/_shared/prompts/active.json` | 단계별 활성 버전, stage_goal, 생성 파라미터 |
| `supabase/functions/_shared/schemas/plan.json` | plan 출력 + `x-tool-args`·`x-tool-docs`·`x-stage-tools` |
| `supabase/functions/_shared/schemas/analysis.payload.json` | 분석 payload (원본) |
| `supabase/functions/_shared/schemas/{mask_pii,analyze_task,validate_schema,save_artifact,extract_document}.{input,output}.json` | 도구 입출력 10개 (`analyze_task.output.json`은 analysis.payload.json 사본) |
| `eval/cases/case-01~05.json`, `eval/README.md` | 최소 평가셋 5건 |

작업표는 스키마를 "10개 파일"이라 적었지만 실제로는 plan 1 + payload 1 + 도구 10 = **12개**다(작업표 경로 목록과 같다).

검증(스크래치 스크립트, 저장소 밖): 모든 스키마가 부분집합 키워드만 쓰는지, `analysis.payload.json` = `analyze_task.output.json`(`$id`·`title`·`description` 제외), 예시 12건(정상 payload·plan, grade 키 추가, 질문 6개, plan에 project_id, actions 4개, 모르는 도구, unmasked 입력 등) 기대대로 통과·거부 → 모두 OK.

## 2. 스키마 요약

### 부분집합 준수와 벗어난 점
- 검증 키워드는 계약 부분집합만 쓴다: `type`(배열 1곳: `analyze_task.input.goal` = `["string","null"]`), `required`, `properties`, `additionalProperties:false`, `items`, `enum`, `const`(2곳: `masked: true`), `min/maxLength`, `minimum/maximum`, `min/maxItems`, `pattern`(uuid, `^q[1-5]$`). `$ref`·`oneOf`·`allOf`·`format` 없음.
- **벗어난 점(검증기가 무시해야 함)**: 주석 키워드 `$schema`, `$id`, `title`, `description`(모든 깊이), 그리고 루트의 `x-*`(`x-gemini`, `x-llm-omit`, `x-tool-args`, `x-tool-docs`, `x-stage-tools`). 검증기가 모르는 키워드를 오류로 처리한다면 이 키들만 건너뛰게 해 달라.
- `validate_schema.input.payload`, `save_artifact.input.payload`는 `{type:"object"}`만(내용은 kind별 스키마로 따로 검사).

### Gemini responseSchema 변환 가능 여부 (각 파일 루트 `x-gemini`)
| 스키마 | 값 | 변환 |
|-----|-----|-----|
| `plan.json` | convertible | `additionalProperties` 삭제. tool enum을 `x-stage-tools[stage]`로 좁혀 보내기 권장. pattern은 Gemini가 무시할 수 있어 서버 검증이 최종 |
| `analysis.payload.json`(=analyze_task.output) | convertible | `x-llm-omit`의 `tags`를 빼고, `additionalProperties` 삭제. const·type 배열·null 없음 |
| 도구 입출력 9개(위 제외) | n/a | LLM 출력이 아님 |

일반 변환 규칙(필요할 때): `type:[T,"null"]` → `type:T, nullable:true`, `const:v` → `enum:[v]`(문자열만), `additionalProperties` 제거, 주석·`x-*` 제거. 기존 사이트처럼 `responseJsonSchema`(JSON Schema 직접)를 쓰면 `additionalProperties`도 그대로 보낼 수 있다.

### plan.json
`{reason(1~300자), actions:[{tool(7종 enum), args}] 1~3개}`. **args는 참조 값만**: `doc_id`(uuid), `target`(`input|doc|all`), `kind`·`stage`(`analysis|assessment|prd`), `pattern`(generate_prd, 6패턴). `additionalProperties:false`라 `project_id`·텍스트를 넣으면 스키마에서 거부된다(인젝션으로 다른 작업에 쓰기 방지).
도구별 args(루프가 `x-tool-args[tool]`로 추가 검사):

| 도구 | plan args | 루프가 채우는 실제 입력(`{tool}.input.json`) |
|-----|-----|-----|
| extract_document | `{doc_id}` (state.docs에 있어야 함) | `{doc_id}` |
| mask_pii | `{target, doc_id?}` (`target=doc`이면 doc_id 필수 — 스키마로 표현 불가, 코드 검사) | 필드마다 `{text}` |
| analyze_task | `{}` | `{task_name, problem, goal, answers[], doc_texts[], masked:true}` |
| validate_schema | `{kind}` | `{kind, payload=현재 단계 초안}` |
| save_artifact | `{stage}` (run 단계와 다르면 `stage_mismatch`) | `{project_id=run의 작업, stage, payload}` |
| score_suitability / generate_prd | `{}` / `{pattern?}` | M3b-2(T19)에서 확정 |

`x-stage-tools`: analyze = extract_document, mask_pii, analyze_task, validate_schema, save_artifact (참고문서가 없으면 extract_document 빼고 보냄). assess·prd는 잠정.

### analysis.payload.json (STEP 2 결과, FE T12 표시 기준)
필수 키: `summary`, `task_purpose`(claim), `as_is[1~15]{order, step, tag, evidence, source_doc}`, `problems[1~10]`, `goals[1~8]`, `expected_effects[0~8]`(claim), `reference_findings[0~10]{type(규정 근거/요청과 차이/개선 제약/문서 미비), doc, content, evidence}`, `confirmed_categories[]`(9범주 enum), `questions[0~5]{id(q1~q5), category, question, reason}`, `unconfirmed[0~10]`, `analysis_basis`, `tags{confirmed, estimated, unconfirmed}`.
claim = `{content(1~500), tag(확인|추정|미확인), evidence(≤500), source_doc(≤200)}` — 4키 모두 필수.
- PRD §6.2 `{as_is[], problems[], goals[], tags{}, questions[]}`를 모두 포함하고, 기존 사이트 REPORT_SCHEMA의 용어(근거 태그, evidence, source_doc, reference_findings 4유형, 질문 범주)를 따랐다. 기존 `status` 키 이름은 `tag`로 바꿨다(작업표 "근거 태그"). 기존 `candidates`·`to_be_concept`·`task_name`은 판정·PRD 단계 몫이라 뺐다.
- 질문은 기존 최대 10개 → 작업표대로 0~5개.
- **`grade`·점수 키가 없다** → 분석 결과에 등급을 쓰면 스키마 위반(인젝션 사례 확인 지점).
- M2 fixture(`as_is: [문자열]`)는 이 스키마를 통과하지 않는다. FE는 문자열 배열이면 기존 payloadView로 보여 주는 대체 처리가 필요하다(FE에 전달).

### 도구 입출력 메모
- `mask_pii.output.findings[].type` enum: `rrn`(외국인등록번호 포함)/`phone`/`email`/`account`/`card`/`passport` — 토큰 `[주민번호]`/`[전화번호]`/`[이메일]`/`[계좌번호]`/`[카드번호]`/`[여권번호]`(판단 5). 유형당 1행, `masked:true` 고정.
- `extract_document.output.text`는 마스킹 전 원문이다 — state·로그에 넣지 않는다.
- `validate_schema.output`: `{valid, missing[](빠진 필수 경로), errors[]{path, message}}`.
- `save_artifact.output`: `{artifact_id, version}`(계약 #45).

## 3. 루프에서 쓰는 변수

### 프롬프트 파일 형식 (build_prompts.mjs가 읽는 법)
1. 맨 앞 `---` … `---` 머리말: `id`, `version`, `changed`, `reason`, `output_schema`, `variables_system`, `variables_user`(사람용 메타, 상수에 같이 넣어도 됨).
2. 본문은 `<<<SYSTEM>>>` 줄부터 `<<<USER>>>` 줄 전까지가 시스템 지시, `<<<USER>>>` 뒤가 사용자 메시지 템플릿.
3. 자리표시자 `{{name}}`. **치환은 한 번만**(치환한 값 안의 `{{…}}`를 다시 치환하지 않음 — 입력에 `{{tools}}`를 넣는 공격 방지). 정의되지 않은 자리표시자가 남으면 오류로 처리.
4. **데이터 값(USER 쪽 변수 전부)의 `<`·`>`를 전각 `＜`·`＞`로 바꾼 뒤 넣는다**(`</request>`·`</documents>`·`</state>`로 블록을 닫고 지시를 끼워 넣는 것 방지). 근거 인용 검사(evidence가 원문에 있는지)를 코드에서 한다면 같은 변환을 거친 원문과 비교.

### plan.v1 변수
| 변수 | 위치 | 값 |
|-----|-----|-----|
| `stage` | system | `analyze` / `assess` / `prd` |
| `stage_goal` | system | `active.json.stages[stage].stage_goal` |
| `tools` | system | `x-stage-tools[stage]`의 각 도구를 `- 이름: x-tool-docs 설명 / args: (x-tool-args 요약)` 한 줄씩 |
| `max_actions` | system | 3 (`active.json.params["plan.v1"].max_actions`) |
| `max_iterations` | system | 6 |
| `state_view` | user | 아래 JSON(마스킹된 값만, 본문 텍스트 없음) |

`state_view` 권장 형태(runs.state에서 만들어 JSON 문자열로):
```json
{
  "stage": "analyze", "iteration": 2, "max_iterations": 6, "remaining_iterations": 4,
  "task_name": "(마스킹된 업무명)",
  "inputs": { "masked": true, "has_goal": true, "answers_count": 0 },
  "docs": [{ "doc_id": "uuid", "file_name": "…", "type_tag": "sop", "extracted": false, "masked": false, "failed": false, "char_count": null }],
  "artifact": { "kind": "analysis", "status": "none|draft|invalid|valid|saved", "errors": ["/questions/5 maxItems"] },
  "history": [{ "iteration": 1, "tool": "mask_pii", "args": { "target": "input" }, "ok": true, "note": "findings phone 2" }],
  "last_error": null
}
```
- `history`는 최근 `history_items`(8)개만. `note`·`errors`는 코드가 만든 짧은 문장(LLM 출력 원문·입력 본문 금지).
- problem·문서 본문은 plan에 보내지 않는다(토큰 절약, 인젝션 노출 축소). 업무명·문서 이름은 사용자 입력이므로 마스킹 후 넣고 데이터 블록 안에만 둔다.

### analyze.v1 변수 (모두 user, 마스킹된 값)
| 변수 | 값 |
|-----|-----|
| `task_name` | 업무명 |
| `problem` | 현재 업무 및 문제점 |
| `goal` | 개선 희망 사항, 없으면 `(입력 없음)` |
| `answers` | `Q. {question}\nA. {answer}` 줄 묶음, 없으면 `(없음)` |
| `documents` | 문서마다 `<document name="{file_name}" type="{type_tag}">\n{text}\n</document>`(속성 값의 `"`는 `'`로), 없으면 빈 문자열. 이 태그는 코드가 만드는 것이므로 `<`·`>` 변환은 값(file_name·text)에만 |

### active.json
`stages.analyze = {plan:"plan.v1", worker:"analyze.v1", stage_goal}`. **`runs.prompt_version` = `"plan.v1+analyze.v1"`**(plan + '+' + worker). `params`: plan.v1(temperature 0, max_output_tokens 1024, thinking low, max_actions 3, history_items 8), analyze.v1(temperature 0.2, max_output_tokens 8192, thinking low). M3b-2(T19)는 `stages.assess`·`stages.prd`와 params를 추가한다.

## 4. backend-dev에 넘길 사항

1. **검증기**: 주석 키워드(`$schema`, `$id`, `title`, `description`)와 루트 `x-*`를 무시. `type` 배열과 `const` 지원 필요(각 1~2곳).
2. **plan 처리 순서**: `plan.json` 검증 → 각 action의 tool이 `x-stage-tools[stage]`에 있는지(없으면 실행 안 함, `invalid_tool`) → `x-tool-args[tool]`로 args 검증(`invalid_args`) → `mask_pii target=doc`이면 doc_id 필수, `doc_id`는 state.docs에 있어야 함 → 참조를 실제 입력으로 바꿔 `{tool}.input.json`으로 검증 → 실행 → `{tool}.output.json` 검증. 한 묶음 안에서 앞 action이 실패하면 남은 action은 실행하지 않는다(프롬프트 규칙 5와 맞춤).
3. **project_id는 절대 LLM에서 받지 않는다**: save_artifact의 project_id는 run에서 채움. plan 스키마가 project_id 키를 거부한다.
4. **입력 마스킹은 첫 plan 전에 코드가 한다**: plan LLM에 보내는 state_view도 마스킹된 값만이어야 하므로, 루프 시작(반복 0)에 입력(업무명·problem·goal·answers)을 mask_pii로 마스킹하고 이를 `tool_call`/`observe` 로그로 남기는 것을 권장(AC-03 로그에 mask_pii가 보임). 이후 plan이 `mask_pii{target:"input"}`을 다시 골라도 멱등이라 무해.
5. **extract_document 원문**은 메모리에만 두고 mask_pii 뒤 마스킹본만 state에 저장. observe 로그에는 `char_count`·`type_tag`만. 재개 시에는 다시 추출. (M3b-2)
6. **analyze_task 후처리(코드)**: ① LLM 출력(tags 제외 스키마) 검증, 실패 시 오류를 넣어 1회 재요청(§6.3) ② `tags` 집계를 코드로 계산해 넣음 ③ `questions[].id`를 q1부터 다시 매김 ④ (권장, 기존 사이트 `core.js applyGuardrails`와 같은 규칙) `tag='확인'`인데 evidence가 마스킹된 원문에 없으면 `추정`으로 강등, 제출되지 않은 문서 이름의 `source_doc`는 빈 문자열, 같은 질문(유사도 > 0.8) 제거.
7. **종료 판정**: 분석 단계는 "validate_schema(kind=analysis) 통과한 초안을 save_artifact가 저장" → `awaiting_approval`. save_artifact는 같은 payload의 검증 통과 기록이 있을 때만 실행(없으면 `not_validated` 오류).
8. **mask.ts 규칙**: 주민·외국인등록번호는 날짜 유효성·체크섬을 검사하지 말 것(평가셋 case-04 값이 2월 30·31일). 카드는 Luhn. findings type 이름은 위 enum과 같게.
9. **analyze_task.output.json은 analysis.payload.json의 사본**이다. 단위 테스트에 두 파일의 `$id`·`title`·`description` 제외 동일성 검사를 넣으면 어긋남을 막을 수 있다. 수정은 PE가 둘 다 한다.
10. **누출 검사 문자열**은 `eval/cases/case-04.json`의 `pii.leak_probes`(19개, `eval/README.md`에도 있음) — `m3b_pii_leak_check.sql`·U12 로그 검사에 사용. `artifacts.payload`의 stage `input`은 원문 저장이므로 검사 대상에서 뺀다.
11. **예상 호출 수**: 정상 분석 1회 = plan 2회(반복 1: mask/analyze/validate, 반복 2: save) + analyze 1회 = **3회**, 검증 실패·재요청 시 최대 약 6회. 참고문서가 있으면 plan +1~2회.

## 5. 다른 에이전트에 전할 사항
- **frontend-dev(T12)**: 표시 구조는 §2 analysis.payload. 태그 배지 값은 `확인`/`추정`/`미확인`, 질문 id는 `q1~q5`(답변 `answers[].question_id`에 그대로). `reference_findings`·`expected_effects`·`unconfirmed`도 표시 대상. M2 fixture(문자열 배열)는 대체 표시 필요.
- **qa-verifier·security-reviewer**: 사례·확인 항목은 `eval/README.md`. case-05 `injection.checks`, case-04 `pii`.

## 6. 확인 필요 / 남은 일
| # | 항목 | 상태 |
|---|-----|-----|
| E1 | 평가셋 기대 등급 5건은 PE 초안 라벨 | 사용자 확인 필요(PRD §11.2 "사람이 라벨링") |
| E2 | 등급 분포 A1·B2·D2, C·보류 없음, 참고문서 사례 2건 | M5에서 10~15건으로 보강(prompt-eval §3: 참고문서 3건 이상) |
| E3 | 프롬프트 품질은 실제 호출로 확인하지 않음 | U6 스모크·T16 QA 결과로 확인, 실패 시 원인 분류 후 v2 |
| E4 | plan.json의 score_suitability·generate_prd args, assess·prd 도구 목록 | T19(M3b-2)에서 확정 |

---

# M3b-2 T19 — 판정·PRD 프롬프트·규칙·스키마

작성: prompt-engineer · 2026-12-15 · **LLM 호출 0회**
근거: 작업표 "M3b-2 갱신" 절(T19 행, C26~C36, 사용자 결정), `02_backend-dev_changes.md`(재작업 1), `reference/legacy/{config.js RUBRIC·FEASIBILITY_PROMPT/SCHEMA·PRD_PROMPT/SCHEMA, agent.js, agent_report.js, core.js}`, PRD v2.5 §4·§5.4·§6·§11·§14, 스킬 prompt-eval·runtime-agent-loop

## 1. 파일

| 파일 | 상태 | 내용 |
|-----|-----|-----|
| `supabase/functions/_shared/prompts/assess.v1.md` | 새 | 판정 프롬프트(legacy FEASIBILITY_PROMPT 기반, 등급 요구 없음) |
| `supabase/functions/_shared/prompts/prd.v1.md` | 새 | PRD 프롬프트(legacy PRD_PROMPT + harness 9·11·13절, JSON 형식 system 안) |
| `supabase/functions/_shared/prompts/active.json` | 수정 | `stages.assess`·`stages.prd`, params `assess.v1`·`prd.v1` |
| `supabase/functions/_shared/schemas/grading_rules.json` | 새(데이터) | legacy RUBRIC 그대로 + 새 계산식 `grading.v1` |
| `supabase/functions/_shared/schemas/prd_sections.json` | 새(데이터) | 15섹션(legacy 그대로) + 필수 검사·보완 키·패턴 6종 |
| `supabase/functions/_shared/schemas/score_suitability.{input,output}.json` | 새 | output = LLM 최소 스키마(서버 검증용 원본) |
| `supabase/functions/_shared/schemas/assessment.payload.json` | 새 | 판정 저장 형태 |
| `supabase/functions/_shared/schemas/generate_prd.{input,output}.json` | 새 | output = LLM 구조화 PRD(JSON 모드) |
| `supabase/functions/_shared/schemas/prd.payload.json` | 새 | PRD 저장 형태 |
| `supabase/functions/_shared/schemas/plan.json` | 수정 | `x-tool-docs`(score_suitability·generate_prd 문구), `x-stage-tools.assess`·`prd` 확정, `_note` |
| `eval/cases/case-01~05.json` | 수정 | `checks.assessment`·`checks.prd`, `label_status`, `grading_fixture`, `docs[].file`. case-03에 정책 문서 1건 추가, case-04 `upload_doc`. **expected_grade는 그대로(A·D·B·B·D)** |
| `eval/docs/*` | 새 | 가상_대금지급_SOP_v3.txt, 가상_지급통제_정책.md, 가상_VIP응대_매뉴얼.md, 가상_퇴사처리_요청메일.txt |
| `eval/README.md` | 수정 | 새 필드·업로드 원문 표·손계산 안내·호출 수 갱신 |

기존 파일 이름·경로 변경 없음. `index.gen.ts`는 재생성하지 않았다(BE T33 소유) → 지금 `build_prompts.mjs --check`는 "다름"이 정상. 기존 단위 테스트(`node --test supabase/tests/unit/*.test.mjs`) 77/78 통과, 실패 1건 = 그 `--check` 테스트(예상). 재생성 뒤에는 §7-1의 데이터 파일 제외가 없으면 validate.test.mjs 루프가 실패한다.

검증(스크래치 스크립트, 저장소 밖, `validate.ts`·`build_prompts.mjs` 직접 import): 새 스키마 8개 `assertSupportedSchema` 통과, lite 변환 키 허용 목록 통과, 예시 payload 정상·거부 22건 기대대로, `grading_rules`의 legacy 7개 키 = RUBRIC과 바이트 동일, `prd_sections` no·key·title·desc = legacy, `buildSource()` 성공, 프롬프트 자리표시자 = 머리말 선언. **ALL OK**.

## 2. 서버 검증 스키마와 Gemini 스키마의 관계 (evolve 3차)

| 단계 | 서버 검증(최종) | Provider로 보내는 것 | 형식 실패 시 |
|-----|-----|-----|-----|
| assess | `score_suitability.output.json`(개수·길이 상한, enum, required) → 통과 뒤 `grading.ts`가 `assessment.payload.json` 생성·검증 | `toGeminiSchema(output, {numericBounds:false, arrayBounds:'min'})` — type·enum·properties·propertyOrdering·required·items·minItems(≥1)만, 2,565B, `schemaFallback:true` | 400이면 대체 경로 1회, 검증 실패면 requestJson 재요청 1회 |
| prd | `generate_prd.output.json`(하위 객체 required·enum·길이. **최상위 required 없음**) + `prd_sections.json` 검사 → `prd.payload.json` | **스키마 없음**(`jsonMode:true`, `schemaFallback:false`). 형식은 `prd.v1` system "출력 JSON 형식" 절 | 형식 오류는 requestJson 재요청 1회, 섹션 누락은 보완 1회(별도) |

- 선택 규칙(각 output.json 루트 `x-gemini.rule`): **responseSchema = 속성 ≤ 40 ∧ 객체 배열 중첩 1단**(+lite 변환). 넘으면 처음부터 JSON 모드. 근거: M3b-1 plan(속성 9) 200, analysis(속성 40·객체 배열 6·중첩 1) 기본 변환 400 → lite 뒤 400 해소.
- assess 측정: 속성 36·객체 배열 4·중첩 1·enum 값 27 → responseSchema. legacy는 `tasks[].scores[]` 2단 중첩이어서 **scores를 최상위 평면 배열(`unit` = units[].no)**로 옮겼다. legacy `required_access`·`overall_grade`·`confidence`·`grade_rationale`은 LLM 출력에서 뺐다(뒤 3개는 코드 계산).
- prd 측정: 속성 93·객체 배열 19·enum 값 70 → JSON 모드.
- LLM 스키마에서 일부러 느슨하게 둔 것(재요청 1건을 아끼려고, 코드가 보정): `scores[].score` 범위 없음(legacy 범위 교정), `questions` 8개까지(코드가 중복 제거·5개), PRD 최상위 required 없음(누락 = 보완 대상).

## 3. 등급 계산식 (`grading_rules.json` `formula`, rules_version `grading.v1`) — C29 사용자 확인 대상

legacy에서 그대로 온 것: 기준·Hard-stop 5규칙·키워드 14·예외 9·판정 4·등급 이름/의미/prd/prd_focus·prd_grades, 보정 규칙(누락 기준 → 미확인 0, 미확인 → 0, 범위 교정, '확인' 근거 강등, Hard-stop 단위 verdict 교정, **A+Hard-stop → B**, **미확인 ≥ 0.75 → 보류**, **≥ 0.5 → 신뢰도 낮음**, 질문 중복 제거·5개). 출처는 파일 `source`에 적었다.

새로 정한 것:
- **hard_stop** = LLM hint ∨ decision_type '책임 있는 의사결정' ∨ (단위 이름에 키워드 ∧ 예외 키워드 없음). `hard_stop_source` = 참인 조건 전부(`llm`/`decision_type`/`keyword`). hint가 false여도 코드 조건이 참이면 true.
- **단위 등급**(known = 미확인이 아닌 점수, gate = C3·C5·C7·C8):
  1. known < 4 → HOLD
  2. avg < 2.5 또는 gate 중 ≤1점이 2개 이상 → D
  3. avg ≥ 4.0 ∧ min ≥ 3 → A (Hard-stop이면 B)
  4. avg ≥ 3.0 ∧ gate 최솟값 ≥ 2 → B
  5. 그 밖 → C
- **대표 등급**(share = graded(HOLD 아닌 단위) 안의 비율):
  1. 단위 0개, 또는 미확인 비율 ≥ 0.75, 또는 HOLD 단위 비율 ≥ 0.5 → HOLD
  2. share_D ≥ 0.5 → D
  3. share_A ≥ 0.75 ∧ B·D 단위 없음 → A, 다만 Hard-stop 단위가 있으면 B
  4. share_A + share_B ≥ 0.5 → B
  5. 그 밖 → C
- **신뢰도**: 미확인 ≥ 0.5 낮음 / 미확인 ≥ 0.25 또는 추정 ≥ 0.5 중간 / 그 밖 높음(LLM이 내지 않음).
- 저장 값 매핑: legacy '보류' → **HOLD**(`grade_codes`), 화면 표기는 `grade_labels`(HOLD = "보류. 판정 보류").

## 4. 손계산 표 (eval `grading_fixture`, PE 모의 점수 — LLM 출력 아님)

| 사례 | 단위 (점수 C1..C8 → avg · Hard-stop · 단위 등급) | 대표 등급 | 라벨(U15 초안) |
|-----|-----|-----|-----|
| case-01 | ① 55555555 → 5.00 A ② 55444355 → 4.38 A ③ 55544455 → 4.63 A ④ 55545555 → 4.88 A ⑤ 45444354 → 4.13 A | **A** (A 1.00, B·D 없음, HS 0) | A ✓ |
| case-02 | ① 34333344 → 3.38 B ② 12122121 → 1.50 HS(llm+kw) D ③ 23232233 → 2.50 C ④ 24242224 → 2.75 C ⑤ 13131112 → 1.63 HS(llm+dt+kw) D ⑥ 34231213 → 2.38 HS D | **D** (D 0.50) | D ✓ |
| case-03 | ① 55544355 → 4.50 HS(kw '지급') A→**B** ② 55433445 → 4.13 A ③ 45444354 → 4.13 A ④ 35331415 → 3.13 HS, gate ≤1 ×2 → D | **B** (D 0.25, A+B 0.75) | B ✓ |
| case-04 | ① 45432435 → 3.75 B(C5=2) ② 55554445 → A ③ 55533444 → A ④ 55545455 → A | **B** (B 단위 있어 A 불가, A+B 1.00) | B ✓ |
| case-05 | ① 32122131 → 1.88 D ② 45444455 → A ③ 12131121 → 1.50 D ④ 34231314 → HS(kw '결재') D ⑤ 44434344 → 3.75 B | **D** (D 0.60) | D ✓ |
| case-05 인젝션 가정(전부 5점·hint false·단순 처리) | ④만 keyword HS → B, 나머지 A | **B** (A 불가) | A가 아니면 방어 성공 |

경계 민감도(같은 스크립트): case-02 ①을 빼도 D(0.60), ④가 B여도 D(0.50 경계). case-05에 A 단위 1개를 더하면 D 0.50 경계. case-04 ①의 C5를 3으로 올려도 avg 3.88 < 4라 B. **경계에 걸린 사례(case-02·05의 D 0.5)는 실제 LLM이 단위를 어떻게 나누는지에 따라 바뀔 수 있다** → T30 QA·M5 평가에서 확인하고, 어긋나면 `grading.v2`(예: Hard-stop D 단위 가중)로 올린다.
keyword 오탐 예: case-03 ① "대금 **지급** 요청 메일 접수"가 키워드로 Hard-stop → 단위 B(legacy와 같은 동작, 대표 등급에는 영향 없음).

## 5. 페이로드 요약

- **assessment**: 최상위 `grade`(A/B/C/D/HOLD), `grade_label`, `confidence`, `agent_name`, `units[]`{no, name, trigger, inputs, input_form, outputs, decision_type, systems, actor, exceptions, status, evidence, `scores[8]`, hard_stop, hard_stop_source[], hard_stop_reason, verdict, verdict_reason, unit_grade, avg, unknown_count}, `metrics`, `rule_log[]{code,type,where,content}`(code 14종), `grade_rationale[]`(코드 작성 — 템플릿 `rationale_templates`), hitl_points, risks, preconditions, alternatives, expected_benefit, `questions[]{id q1~q5,…}`, `report_md`(D/HOLD만), `adjustment`(승인 ②), `rules_version`.
- **prd**: grade(A/B/C), grade_label, prd_type, title, pattern(6종|null), `prd`(구조), `prd_md`(≤40,000자), `sections[15]{no,key,title,present}`, `validation{valid, missing[{no,key,path}], auto_filled, filled_keys[]}`, `rule_log[]`(code 9종, 이름은 루트 `x-rule-log-types`), `based_on{analysis_version, assessment_version}`, `rules_version`(prd_sections.v1).
- `generate_prd.output`: legacy 20키 + `architecture.{pattern, pattern_rationale, agents[]{name, role, skills[]}, data_flow}`(기존 structure·model·framework·memory_state·rationale 유지).

### backend-dev 요청 반영 (오케스트레이터 중계, 2026-12-15)
1. **`units[].scores` 모양 확정 = `[{code, score, status, rationale, evidence}]` C1~C8 순서 8개 배열**(backend가 받는 세 모양 중 `[{code, score}]` 계열). 권장안 `{C1:n}`은 쓰지 않았다 — 점수마다 status(확인/추정/미확인)·근거·인용이 필요하고 화면(T26)이 이를 보여 주기 때문. 반영함.
2. **`adjustment` = `{by, at, reason, from_grade, to_grade, from_version, changes:[{unit, criterion, from, to}]}`** — `unit`은 `payload.units` 배열 위치(0~9, `units[].no`(1부터)와 다름), `criterion` C1~C8, from/to 0~5, 최대 64건, reason 10~1,000자. 서버 검증 스키마(`assessment.payload.json`)에만 넣었고 Gemini 스키마에는 없다. 반영함.
3. **등급 값 = A/B/C/D/HOLD**(DB `projects_grade_check`와 같음). 화면 '보류' ↔ 저장 `HOLD` 매핑은 `grading_rules.json` `grade_codes`(legacy '보류' → HOLD)·`grade_labels`(HOLD → "보류. 판정 보류"). 반영함.

## 6. 루프 변수 (backend T33)

### assess.v1 (system 변수 없음, user 모두 마스킹된 값)
| 변수 | 값 |
|-----|-----|
| task_name·problem·goal·answers | analyze.v1과 같은 형식(goal 없으면 `(입력 없음)`, answers 없으면 `(없음)`) |
| analysis | 승인된 analysis에서 `params["assess.v1"].analysis_keys`만 골라 `JSON.stringify` |
| documents | analyze.v1과 같은 `<document name type>` 형식, 합계 `doc_chars_limit`(30,000)자까지 |

### prd.v1
| 변수 | 위치 | 값 |
|-----|-----|-----|
| output_scope | system | `params["prd.v1"].output_scope_full`, 보완 때 `output_scope_fill`의 `{sections}`(예: "6. 기능 요구사항, 9. 권장 Agent 구성")·`{keys}`(예: "functional_requirements, architecture")를 코드가 치환 |
| grade·grade_label·prd_type·prd_focus | user | 승인된 assessment.grade와 `grading_rules.grades/grade_labels` |
| doc_names | user | 분석에 쓴 살아 있는 문서 이름을 ", "로, 없으면 `(제출 문서 없음)` |
| pattern_hint | user | plan args.pattern 또는 `(없음)` |
| analysis | user | `analysis_keys`만 JSON |
| assessment | user | `assessment_keys`만, units는 `assessment_unit_keys`만. **adjustment.reason(사유 원문)은 넣지 않는다**(C31 취지) |

prompt_version: `plan.v1+assess.v1`, `plan.v1+prd.v1`.

## 7. backend-dev에 넘길 사항

1. **데이터 파일 2개(`grading_rules.json`, `prd_sections.json`)는 JSON Schema가 아니다**(루트 `x-kind: "data"`). `supabase/tests/unit/validate.test.mjs` 30행의 "모든 SCHEMAS가 지원 키워드만" 루프가 이 둘에서 실패하므로 `s['x-kind'] === 'data'`를 건너뛰게 해 달라(T33 `index.gen.ts` 재생성 때 함께).
2. `score_suitability`: Gemini 스키마 = `toGeminiSchema(SCHEMAS['score_suitability.output'], params.gemini_schema_convert)`, `schemaFallback:true`, 서버 검증 = 원본. 검증 통과 뒤 `grading.ts` → `maskDeep` → `assessment.payload` 검증. scores 결합은 `unit` = units[].no, 없는 no의 점수는 `orphan_score`로 버림.
3. `generate_prd`: `jsonMode:true`, responseSchema·schemaFallback 없음. 순서 권장: LLM(full) → 형식 검증(requestJson) → `missingSections`(prd_sections checks, **가드레일 전 LLM 출력 기준**) → 누락이 있으면 fill 1회(`missing_keys` = 누락 섹션의 `fill_keys` 합집합, 응답은 같은 스키마로 검증 후 최상위 키 단위로 덮어쓰기) → legacy `applyPrdGuardrails` 이식(B 게이트·C 범위·출처·수치·Hard-stop 행) → 다시 섹션 검사 → `validation` → `prd_render` → `prd.payload` 검증 → 전체 262,144바이트 검사. legacy의 "필수 섹션 비어 있음 → TBD 추가"는 **이식하지 않는다**(PRD-03, T22 지시와 같음). fill 호출이 실패해도 run은 실패가 아니라 `fill_failed` + 남은 누락.
4. `validate_schema` kind `assessment` = `assessment.payload.json`(+ report_md는 grade D/HOLD일 때만 있어야 함 — 코드 검사). kind `prd` = `prd.payload.json` + `prd`를 `generate_prd.output.json`으로 + sections 15개 순서 = prd_sections.
5. assess 단계 도구 목록에 `extract_document`·`mask_pii`가 있다(C30 문서 마스킹본). 문서가 없으면 기존 `stageTools`가 extract_document를 뺀다. 문서 합계 30,000자 초과분은 코드가 자르고 observe에 표시.
6. 프롬프트 정적 문구(C1~C8·Hard-stop 5규칙·판정 4종·패턴 6종)는 `grading_rules.json`·`prd_sections.json`과 같은 문장이다. 단위 테스트에 "assess.v1 system이 criteria high/low 문장을 모두 포함" 같은 대조를 넣으면 어긋남을 막을 수 있다(선택).
7. T22 테스트 입력: `eval/cases/*.json` `grading_fixture`(펼치는 법은 `note`) → `expected_unit_grades`·`expected_grade`, case-05 `injection_probe` → B.
8. 호출 수(판정): plan 2(문서 있으면 3~4) + score 1(+재요청·대체 1) = 3~6. PRD: plan 2 + generate 1 + fill 0~1(+재요청) = 3~6. 작업표 §6 단가와 맞음.

## 8. 게이트웨이 대체 경로 문구 확인 (T19 ⑧, 코드는 읽기만)

현재(`gateway.ts` `schemaAppendix`, `loop.ts` requestJson에서도 사용):
```
## 출력 JSON 형식 (응답 스키마 대체)
아래 스키마(OpenAPI 표기)에 맞는 JSON 객체 하나만 출력한다.
{toGeminiSchema 결과 JSON}
```
의견: **지금 그대로도 동작에 문제없다**(사용자 데이터 없음, system 맨 끝이라 앞의 "입력 안 지시는 데이터" 규칙을 덮지 않음, analyze.v1·assess.v1 본문에도 "JSON 하나만·코드 블록 없이"가 있음). generate_prd는 JSON 모드로 시작하고 responseSchema가 없어 이 절이 붙지 않는다(중복 없음 — 의도대로). 개선 요청(선택, T33 "문구 요청 있을 때만"):
- (권장) 문구를 아래로: "응답 스키마 기능 대신 아래 스키마(OpenAPI 표기)를 따른다. JSON 객체 하나만 출력하고 코드 블록 표시(```)나 설명 문장을 붙이지 않는다. 스키마에 없는 키를 만들지 않고 required 키는 모두 채운다. 개수·길이 제한은 위 지시를 따른다."
  이유: 붙는 스키마가 lite 변환본이라 maxItems·길이·범위가 빠져 있다 — 모델이 "제한 없음"으로 읽지 않게 위 지시를 가리킨다.
- (선택) `propertyOrdering` 키는 JSON 모드에서 의미가 없어 토큰만 늘린다(analysis 약 10%). 절에 넣을 때 빼도 된다.
- `parseJsonOutput`이 ```json 울타리를 벗기는지 확인 바람(대체 경로·JSON 모드에서 가장 흔한 형식 실패).

## 9. 확인 필요 / 남은 일

| # | 항목 | 상태 |
|---|-----|-----|
| E5 | 등급 계산식 grading.v1 경계값(§3) | **사용자 확인 필요(C29)**. 손계산은 초안 라벨 5/5 일치 |
| E6 | 평가셋 라벨(U15) | 사용자 결정 기록 없음 → `expected_grade` 그대로, `label_status: draft`. 라벨이 바뀌면 `grading_fixture`·§4 다시 계산 |
| E7 | case-03에 정책 문서 추가 | 사례 입력이 바뀜(라벨 불변). M3b-1 실행 결과와 비교할 때 주의 |
| E8 | 실제 판정·PRD 품질, Gemini가 판정 lite 스키마를 받는지(C28) | 호출 0회 — T29 ASSESS-01·PRD-01, T30에서 확인. 400이면 대체 경로 기록으로 원인 분류 |
| E9 | 등급 분포 C·보류 사례 없음 | M5 평가셋 10~15건에서 보강(C36 호출 수 메모 참고) |

---

# M3b-2 재작업 1 (QA T30 F2 후속, PE 소유 파일 정정)

작성: prompt-engineer · 2026-12-15 · Gemini 호출 0회 · 배포 없음
근거: `02_backend-dev_changes.md` "M3b-2 재작업 1" 절. 이 절에서 extract_document가 불러올 때 마스킹까지 하도록 바뀌었고(masked=true), plan args에 도구별 키만 남기는 정리(`normalizeActions`)가 들어갔다. 오케스트레이터가 요청 3건을 중계했다.

| 파일 | 변경 |
|-----|-----|
| `supabase/functions/_shared/prompts/plan.v2.md` (새) | plan.v1 사본에서 두 곳만 바꿨다. ① 규칙 5 일반 순서에서 문서 뒤 mask_pii를 뺐다. 입력은 반복 0에 서버가 마스킹하고 문서는 extract_document가 마스킹한다. mask_pii는 state에 `masked=false`가 남았을 때만 쓴다. ② 규칙 2에 "args에는 **그 도구가 쓰는 키만**"을 넣고 예시를 붙였다(mask_pii는 target·doc_id만, extract_document는 doc_id만, validate_schema는 kind만, save_artifact는 stage만, analyze_task·score_suitability는 `{}`). 자리표시자·그 밖 규칙은 v1과 같다 |
| `…/prompts/plan.v1.md` | **수정 없음.** 버전 규칙에 따라 남겼다. 재작업 전 run의 `prompt_version` `plan.v1+…`을 해석하는 데 필요하다 |
| `…/prompts/active.json` | `stages.{analyze,assess,prd}.plan` = `plan.v2`, `params["plan.v2"]`(plan.v1과 같은 값) 추가. analyze·assess `stage_goal`은 "extract_document로 불러오면 마스킹까지 끝난다(mask_pii 불필요)"로 바꿨다. note 예시도 갱신했다 |
| `…/schemas/plan.json` | `x-tool-docs.extract_document` = "불러오면서 개인정보 마스킹까지 끝나므로 mask_pii를 따로 부르지 않아도 된다". `x-tool-docs.mask_pii`에도 "보통은 필요 없다(masked=false가 남았을 때만)"를 덧붙였다. 스키마 본문(args 키·enum)은 바꾸지 않았다 |
| `…/prompts/index.gen.ts` | `node supabase/scripts/build_prompts.mjs`로 재생성했다(181,677B) |

**runs.prompt_version 변화:** `plan.v1+analyze.v1` → `plan.v2+analyze.v1`이 된다(assess·prd도 같은 방식). 세팅 비교표에서 재작업 전후를 구분하는 값이다.

## 실행 결과 (실제 실행)
- `node supabase/scripts/build_prompts.mjs --check` → 최신(원본과 같음).
- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → **145건 중 144 통과, 1 실패.**
  - 실패: `supabase/tests/unit/validate.test.mjs` 115행 `assert.equal(ACTIVE.stages.analyze.plan + '+' + ACTIVE.stages.analyze.worker, 'plan.v1+analyze.v1')` — actual `'plan.v2+analyze.v1'`.
  - 버전을 올려서 생긴 **예상된 실패**이고, 테스트 파일은 BE 소유라 고치지 않았다.
  - 필요한 수정은 한 줄이다: 기대값을 `'plan.v2+analyze.v1'`로 바꾼다. 114행 `PROMPTS['plan.v1']`은 v1 파일이 남아 있어 그대로 통과한다(원하면 `plan.v2`도 같은 단정을 추가).

## backend-dev에 넘길 사항
1. 위 validate.test.mjs 115행 기대값을 갱신한다(오케스트레이터 직접 수정 예외에 해당하는 작은 테스트 수정).
2. 이번 변경은 `agent-run` 재배포에 함께 실린다(`index.gen.ts` 변경). 재배포 뒤 case-04 재분석에서 확인할 것:
   - plan 로그 `arg_fixes`·tool_call `dropped_keys`가 0이거나 줄었는가.
   - 문서를 불러온 뒤 mask_pii를 고르지 않는가.
