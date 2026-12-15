# M7 backend-dev 변경 — 최소 MCP 서버 (PRD §16.2)

## 변경 파일
| 파일 | 내용 |
|-----|-----|
| `mcp/server.mjs` (새) | 의존성 없는 stdio MCP 서버(JSON-RPC 2.0, 줄 단위). initialize(2025-06-18·2025-03-26·2024-11-05 중 요청 버전, 모르면 최신)·notifications(응답 없음)·ping·tools/list·tools/call. -32601 메서드, -32602 도구 이름, -32700 파싱, -32600 잘못된 요청·1MB 초과 줄 |
| `mcp/README.md` (새) | 설치 없음, `.mcp.json`·Claude Desktop 설정 예시, 도구 표, 규칙 요약, 보안 |
| `.mcp.json` (새) | `{"mcpServers":{"mq5-rules":{"command":"node","args":["mcp/server.mjs"]}}}` |
| `supabase/tests/unit/mcp_server.test.mjs` (새) | 12개 시험 |

다른 파일 수정 없음(규칙 코드·스키마·테스트 README 그대로).

## 규칙 재사용
- `grading.ts`: `RULES`·`CODES`·`hardStopSources`·`unitGrade`·`taskGrade`·`confidenceOf`·`ruleLogger` import. `grade_task` 는 `gradeAssessment` 의 단위·대표 부분 순서(누락 기준 미확인 0 → Hard-stop 출처 → 단위 등급·cap → 대표 등급 → 신뢰도)를 같은 함수로 조합. 원문 인용 강등은 원문 입력이 없어 하지 않음(README 명시).
- `prd_render.ts`: `PRD_SECTIONS`·`missingSections`·`missingSectionTitles`·`fillKeysFor`.
- `schema/validate.ts`: 도구 inputSchema 검증에 재사용(서비스와 같은 부분집합 검증기).
- 평가셋 case-01~05 fixture 를 MCP `grade_task` 와 서비스 `gradeAssessment` 에 넣어 대표 등급·신뢰도·단위 등급·Hard-stop 일치 확인.

## 도구 요청·응답 예시
`tools/call` `{"name":"grade_task","arguments":{"units":[{"name":"송장 금액 대조","hard_stop":false,"scores":[{"code":"C1","score":5,"status":"확인"}, …C8]}]}}`
→ `result.structuredContent`: `{"rules_version":"grading.v1","grade":"A","grade_label":"A. Agent 수행 가능","grade_rule":"A 단위 비율 1.00 ≥ 0.75, B·D 단위 없음","prd_eligible":true,"confidence":"높음","metrics":{…},"units":[{"unit_grade":"A","hard_stop":false,"hard_stop_source":[],"capped":false,"rule":"…",…}],"rule_log":[]}`, `content[0].text` 는 같은 JSON 문자열, `isError:false`.
- 잘못된 인자: `{"content":[{"type":"text","text":"잘못된 인자: /units/0/scores/0/code enum …"}],"isError":true}`
- `check_prd` `{"prd":{…scope 비움…},"grade":"B"}` → `{"complete":false,"missing_sections":["2. 범위",…],"missing":[{"no":2,"key":"scope","title":"범위","path":"scope.in_scope"},…],"fill_keys":["scope",…],"sections":[…]}`

## 보안
네트워크·파일 쓰기·하위 프로세스·환경 변수·Deno 사용 0(서버 + import 규칙 모듈 정적 검사 시험). 입력 상한: 줄 1MB, 문자열 20,000자, 깊이 12, 값 5,000개, 단위 30개, 이름 200자. stdout 은 프로토콜만(시험에서 모든 stdout 줄 JSON 파싱), 내부 오류 스택은 stderr, 응답엔 "내부 오류"만. RLS·DB·Vault 변경 없음.

## 실행·확인 (실행함)
- `node --test --test-timeout=15000 supabase/tests/unit/mcp_server.test.mjs` → 12/12 통과
- `node --test --test-timeout=15000 supabase/tests/unit/*.test.mjs` → 160/160 통과(기존 148 + 12)
- 수동 파이프(initialize·tools/list·grade_task·미지 메서드) 확인. Claude Code/Desktop 실제 연결은 미실행(사용자 단계: 루트에서 Claude Code 열고 `/mcp` 확인).
