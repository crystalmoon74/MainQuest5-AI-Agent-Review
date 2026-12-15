# mq5-rules MCP 서버

AI Agent 전환 검토 서비스의 **C1~C8 판정 규칙 엔진**과 **PRD 필수 섹션 템플릿**을 MCP 도구로 노출하는 로컬 stdio 서버다 (PRD §16.2, M7).
서비스의 Edge Function이 쓰는 규칙 코드(`supabase/functions/_shared/rules/grading.ts`, `prd_render.ts`)와 규칙 데이터(`grading_rules.json`, `prd_sections.json` → `prompts/index.gen.ts`)를 그대로 import 하므로, 서비스와 같은 입력이면 같은 등급이 나온다(규칙 복제 없음).

## 설치

설치할 것이 없다. **Node.js 24 이상**(내장 TypeScript 타입 제거로 `.ts` 를 바로 import)만 있으면 된다. npm 패키지·빌드 없음.

```
node mcp/server.mjs        # stdin/stdout 줄 단위 JSON-RPC 2.0. 시작 로그는 stderr 에 한 줄
```

## 연결

### Claude Code

프로젝트 루트의 `.mcp.json`(이미 포함):

```json
{
  "mcpServers": {
    "mq5-rules": { "command": "node", "args": ["mcp/server.mjs"] }
  }
}
```

프로젝트 루트에서 Claude Code를 열면 `mq5-rules` 서버 사용 승인을 묻는다. `/mcp` 로 연결 상태를 본다.

### Claude Desktop

`claude_desktop_config.json`(Windows: `%APPDATA%\Claude\claude_desktop_config.json`, macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`)에 **절대 경로**로 넣는다:

```json
{
  "mcpServers": {
    "mq5-rules": {
      "command": "node",
      "args": ["C:\\AIAgent\\MainQuest_5_Harness\\mcp\\server.mjs"]
    }
  }
}
```

Desktop 을 다시 시작하면 도구 4개가 보인다. `node` 가 PATH 에 없으면 `command` 에 node 실행 파일의 절대 경로를 쓴다.

## 도구

| 도구 | 입력 | 출력 |
|-----|-----|-----|
| `get_grading_rules` | 없음 | 기준 C1~C8(이름·높음·낮음), 점수 척도, 상태, Hard-stop 기준·키워드·예외·판별식, 등급 정의·라벨, 단위·대표 등급 계산식(formula), 신뢰도 규칙, `rules_version` |
| `grade_task` | `units[]`: `{ name, hard_stop(bool), decision_type?, scores[]: { code C1~C8, score 0~5, status 확인·추정·미확인 } }` (단위 30개까지) | `grade`(A/B/C/D/HOLD)·`grade_rule`·`confidence`(높음·중간·낮음)·`prd_eligible`·`metrics`, 단위별 `unit_grade`·`avg`·`min`·`hard_stop`·`hard_stop_source`(input·decision_type·keyword)·`capped`·`rule`, `rule_log` |
| `get_prd_template` | `grade?` (A/B/C/D/HOLD) | PRD 15개 필수 섹션(번호·키·제목·설명·검사 경로·`when_grade`), 아키텍처 패턴, 등급별 `prd_focus` |
| `check_prd` | `prd`(PRD 객체), `grade` | `complete`, `missing_sections`(예: `2. 범위`), `missing[]`(섹션 제목·검사 경로), `fill_keys`, 섹션별 `present` |

규칙 요약:
- 점수는 1~5(5가 Agent 에 유리), 판단할 정보가 없으면 `status: 미확인` + `score: 0`. 빠진 기준은 미확인 0으로 채우고 `rule_log` 에 `missing_criterion` 을 남긴다. 같은 기준 중복, 미확인이 아닌데 0점은 오류.
- Hard-stop = 입력 `hard_stop` ∨ `decision_type` 이 Hard-stop 유형 ∨ (이름에 키워드 ∧ 예외 키워드 없음). 입력이 false 여도 키워드가 맞으면 Hard-stop. Hard-stop 단위가 A 조건이면 B 로 낮춘다.
- 서비스는 원문 인용이 확인되지 않는 `확인` 점수를 `추정` 으로 강등한 뒤 계산한다. 이 도구는 원문을 받지 않으므로 입력 status 를 그대로 쓴다.

오류 처리: 인자가 스키마(`additionalProperties: false`, enum, 범위)나 의미 규칙에 맞지 않으면 `tools/call` 결과가 `isError: true` 와 사유 문장이다. 알 수 없는 도구는 JSON-RPC `-32602`, 알 수 없는 메서드는 `-32601`, JSON 파싱 실패는 `-32700`.

## 보안

- **읽기 전용·순수 계산**: 네트워크(fetch·http·net), 파일 쓰기, 하위 프로세스, 환경 변수 읽기가 없다. Supabase·Gemini·API 키·DB 를 쓰지 않는다(단위 테스트의 정적 검사가 서버와 import 하는 규칙 모듈을 확인).
- 입력 상한: 요청 한 줄 1MB, 문자열 20,000자, 객체 깊이 12, 값 5,000개, 단위 30개. 넘으면 `isError`.
- stdout 에는 JSON-RPC 메시지만 쓰고, 로그·내부 오류 스택은 stderr 로만 낸다(클라이언트 응답에는 "내부 오류" 문구만).
- 입력 내용은 저장·전송하지 않는다. 다만 클라이언트(Claude)가 도구 입력·출력을 대화에 남기므로 실제 개인정보는 넣지 않는다.

## 테스트

```
node --test --test-timeout=15000 supabase/tests/unit/mcp_server.test.mjs
```

서버를 하위 프로세스로 띄워 initialize → tools/list(4개) → grade_task(A·Hard-stop D·Hard-stop cap·평가셋 case-01~05 가 서비스 `gradeAssessment` 와 같은지) → get_prd_template → check_prd(누락) → 잘못된 인자 isError → -32601·-32602·-32700 → 정적 네트워크 검사 순으로 확인한다.
