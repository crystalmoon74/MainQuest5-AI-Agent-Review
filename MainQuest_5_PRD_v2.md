# MainQuest 5 PRD v2 — AI Agent 전환 검토 서비스 (개선 제안본)

> 원본: `MainQuest_5.docx` (v1) · 작성일: 2026-12-14 · 상태: v2.6 (2026-12-15, M4) — 결정 사항 확정(§17), 버전별 변경은 부록 A
> 이 문서는 v1 PRD를 검토하고, 빠진 부분과 모호한 부분을 보완한 제안본입니다. v1의 의도는 그대로 두고, 평가 기준 5개 항목을 모두 충족하도록 구조를 다시 짰습니다.

---

## 0. 검토 요약

### 0.1 v1에서 잘 된 점
- 개발 목적(기존 사이트를 실무용으로 개선)과 핵심 흐름(입력 → AI Agent 전환 검토 → PRD 생성)이 분명합니다.
- 기존 버전의 UX 문제(긴 세로 나열)를 직접 짚고 해결책(왼쪽 단계 메뉴)을 제시했습니다.
- 문서화(PRD, README, 하네스 구성, 보안 검토)를 요구사항에 넣었습니다.

### 0.2 주요 이슈와 개선 방향

| # | 이슈 | 영향 | 개선 방향 (이 문서의 절) |
|---|------|------|------------------|
| 1 | **GitHub Pages는 정적 호스팅**이라 회원가입·로그인·사용자별 저장·관리자 페이지를 혼자서는 구현할 수 없음 | 핵심 기능이 배포 후 동작하지 않음 | BaaS(Supabase 권장) 추가: Auth + DB + 서버 함수 (§8) |
| 2 | 현재 버전은 **Gemini API 키를 브라우저에서 직접 사용**하고 localStorage에 평문 저장 | 기업 사용 시 키 유출·비용 통제 불가 | 서버 측 LLM 프록시(Edge Function)로 키 은닉, 사용자별 호출 한도 (§8, §12) |
| 3 | **하네스의 의미가 두 가지로 섞여 있음**: ① 개발용 Claude Code 하네스(revfactory/harness 메타스킬), ② 서비스 안에서 돌아가는 에이전트 루프 | 평가 2·3번(도구 연결, 에이전트 루프)을 어디서 충족하는지 불분명 | 두 층을 나눠 정의 (§6 런타임 에이전트, §7 개발 하네스) |
| 4 | 평가 기준 1번이 요구하는 **문제·타겟 유저·워크플로 단계·도구 계획·사람 개입 지점**이 PRD 본문에 없음 | 평가 1번 감점 | §2, §4, §6 추가 |
| 5 | **도구 입출력 스키마, 실패 처리, 권한 최소화, 상태 관리, 종료 조건** 미정의 | 평가 2·3번 감점 | §6 추가 |
| 6 | **실행 로그 화면, 세팅별 성능 비교표, 실패 사례표** 계획 없음 | 평가 4번 감점 | §11 추가 |
| 7 | **수용 기준(Acceptance Criteria)** 없음 → 배포 후 "재확인"할 기준이 없음 | 평가 5번 감점 | §14 추가 |
| 8 | 사내 업무 문서를 외부 LLM에 보내는데 **개인정보·기밀 처리 정책**이 없음. 관리자가 사용자 작업을 열람하는 것에 대한 고지도 없음 | 기업 도입 시 보안 심사 통과 어려움 | §12 추가 |
| 9 | "UI는 아티팩트 디자인 적용", "부서, 이름 선택"이 모호 | 구현자마다 해석이 달라짐 | §10, §5 FR-AUTH 구체화 |
| 10 | 오타: "Mian Quest 5" → "Main Quest 5", "README에 기록해 줘" 문장 비문 | 문서 품질 | 본 문서에서 정리 |

---

## 1. 프로젝트 개요

| 항목 | 내용 |
|------|------|
| 프로젝트명 | 내 도메인에서 사용할 에이전틱 워크플로 서비스 — **AI Agent 전환 검토 Assistant** |
| 기반 | 기존 [AI-Business-Improvement-Agent-Design-Assistant](https://crystalmoon74.github.io/AI-Business-Improvement-Agent-Design-Assistant/) (정적 HTML/JS + 브라우저에서 Gemini 직접 호출, 로그인·저장 없음) |
| 목적 | ① 기존 사이트를 **[AI Agent 전환 검토]에 집중**한 기업 실무용 서비스로 개선 ② revfactory/harness 메타스킬로 **개발 하네스**를 구성해 지속적으로 품질을 유지·개선 |
| 교육 과정 | 하네스 엔지니어링 — Main Quest 5 |

---

## 2. 문제 정의, 타겟 유저, 성공 지표

### 2.1 문제
- 현업 부서는 "어떤 업무를 AI Agent로 바꿀 수 있는지" 판단할 기준과 시간이 부족합니다.
- 검토 결과가 개인 PC나 메신저에 흩어져, 조직 차원에서 후보 업무를 모으고 우선순위를 정하기 어렵습니다.
- 기존 도구는 1회성(저장 없음)이고, 사용자마다 API 키를 직접 발급해야 해서 사내 확산이 어렵습니다.

### 2.2 타겟 유저

| 페르소나 | 설명 | 주요 니즈 |
|---------|------|----------|
| 현업 실무자 (Primary) | 반복 업무를 가진 부서 담당자. AI 비전문가 | 쉬운 입력, 근거가 있는 판정, 바로 쓸 수 있는 PRD |
| 부서장 / DX 담당 | 부서 내 후보 업무를 모아 보고 | 부서별 목록, 등급별 필터, 내보내기 |
| 관리자 (Admin) | 서비스 운영자 | 사용자·부서 관리, 작업 열람, 사용량·오류 모니터링 |

### 2.3 성공 지표 (예시 — 파일럿에서 확정)

| 지표 | 목표 |
|------|------|
| 업무 1건 검토~PRD 생성 소요 시간 | 30분 이내 (기존 수작업 대비 50% 이상 단축) |
| 에이전트 실행 성공률 (종료 조건 정상 도달) | 95% 이상 |
| 판정 결과에 대한 사용자 동의율 (승인 단계 "수정 없이 승인") | 70% 이상 |
| 생성 PRD 필수 섹션 충족률 (자동 검증) | 100% |

---

## 3. 범위

### 3.1 포함 (In Scope)
- 회원가입 / 로그인 / 비밀번호 재설정, 역할(사용자·관리자)
- 업무 입력 → 업무 분석 → AI Agent 전환 적합성 판정 → PRD 생성의 단계형 워크플로 (각 단계 사람 승인)
- 사용자별 작업 저장·불러오기·버전 이력
- 관리자 페이지: 사용자 관리, 사용자별 작업 열람, 실행 로그·사용량, **LLM 설정(Provider·모델·API Key)**
- 실행 로그 뷰어, 평가(세팅 비교) 결과 문서
- 로컬 개발 → GitHub Pages 배포
- 개발용 하네스(.claude/agents, skills, 오케스트레이터) 구성과 README 기록
- 보안 검토 보고서

### 3.2 제외 (Out of Scope, v2 이후)
- SSO(사내 AD/Okta) 연동 — 확장 후보로 기록
- 생성된 PRD로 실제 에이전트를 자동 구현하는 기능
- 다국어 UI (한국어 우선)

---

## 4. 사용자 워크플로 (단계와 사람 개입 지점)

왼쪽 메뉴 바의 단계와 1:1로 대응합니다. 🔒 표시는 **사람 승인 지점(HITL)** 으로, 승인 전에는 다음 단계가 잠깁니다.

```
[STEP 1] 업무 입력        업무명 · 현재 업무 및 문제점 · (선택) 개선 희망 사항 · 참고문서
    │
[STEP 2] 업무 분석        AS-IS 프로세스, 문제점, 개선 목표 (확인/추정/미확인 태그)
    │                    + 추가 질문 생성 → 사용자 답변 시 재분석
    🔒 승인 ① 분석 결과 확인·수정
    │
[STEP 3] 전환 적합성 판정  업무 단위별 C1~C8 점수, Hard-stop 규칙, 등급 A/B/C/D/보류 + 근거
    🔒 승인 ② 등급·점수 조정 가능 (조정 사유 필수 입력 → 로그 기록)
    │      D/보류 → 종료 (사유 리포트 저장)
    │
[STEP 4] PRD 생성         harness 메타스킬 기반 템플릿으로 Agent PRD 작성 + 자동 검증
    🔒 승인 ③ 최종 확정 → 버전 고정
    │
[STEP 5] 결과·내보내기     Markdown / HTML 다운로드, 작업 목록에 저장
```

- 모든 단계는 **언제든 되돌아가 수정**할 수 있고, 앞 단계를 고치면 뒤 단계는 "재실행 필요" 상태가 됩니다.
- 각 단계 화면 오른쪽(또는 하단 탭)에 **실행 로그 패널**을 둡니다 (§11).

---

## 5. 기능 요구사항

우선순위: **P0** 필수(평가·MVP), **P1** 권장, **P2** 확장

### 5.1 인증·계정 (FR-AUTH)

| ID | 요구사항 | 우선 |
|----|---------|-----|
| AUTH-01 | 이메일 + 비밀번호 회원가입. **부서(드롭다운, 관리자가 관리하는 부서 마스터에서 선택)**, **이름(직접 입력)** 필수 | P0 |
| AUTH-02 | 가입 후 상태는 `pending`. **관리자 승인 후 사용 가능** (사내 인원만 쓰도록) | P0 |
| AUTH-03 | 로그인 / 로그아웃 / 비밀번호 재설정(메일) | P0 |
| AUTH-04 | 역할: `user`, `admin`. 권한 검사는 **DB 정책(RLS)으로 서버에서 강제**, 화면 숨김만으로 처리하지 않음 | P0 |
| AUTH-05 | 가입 시 개인정보 수집·이용 및 "관리자가 작업 내용을 열람할 수 있음" 고지와 동의 | P0 |
| AUTH-06 | 허용 이메일 도메인 제한(예: 회사 도메인만 가입) — 설정값 | P1 |

### 5.2 작업(Project) 관리 (FR-WS)

| ID | 요구사항 | 우선 |
|----|---------|-----|
| WS-01 | 업무 1건 = 작업 1건. 작업 목록(내 작업)에서 생성·열기·복제·삭제(소프트 삭제) | P0 |
| WS-02 | 단계별 결과 자동 저장, 새로고침·재로그인 후 이어서 진행 | P0 |
| WS-03 | 단계 결과 버전 이력(재실행·수정 시 새 버전), 이전 버전 비교 | P1 |
| WS-04 | 상태 표시: 작성중 / 분석완료 / 판정완료 / PRD확정 / 종료(부적합) | P0 |

### 5.3 에이전트 실행 (FR-AGT) — 상세는 §6

| ID | 요구사항 | 우선 |
|----|---------|-----|
| AGT-01 | 참고문서 업로드(PDF/DOCX/TXT/MD, 최대 5개, 총 100k자) → 텍스트 추출, 유형 태그(SOP/정책·규정/매뉴얼/기타) | P0 |
| AGT-02 | 업로드·입력 텍스트의 **개인정보 자동 탐지·마스킹**(주민번호, 전화, 이메일, 계좌 등) 후 LLM 전송, 마스킹 결과 미리보기 | P0 |
| AGT-03 | 에이전트 루프로 분석·판정·PRD 생성 수행, 단계별 승인 대기 | P0 |
| AGT-04 | 실행 중 진행 상황(현재 단계, 호출 중인 도구) 실시간 표시, 취소 버튼 | P1 |

### 5.4 PRD 생성 (FR-PRD)

| ID | 요구사항 | 우선 |
|----|---------|-----|
| PRD-01 | 등급 A/B/C만 PRD 생성. 섹션 구조는 harness 메타스킬의 설계 관점(에이전트 역할, 스킬, 오케스트레이션 패턴, 데이터 전달, 오류 처리, 검증)을 반영한 템플릿 사용 | P0 |
| PRD-02 | 추천 **아키텍처 패턴**(파이프라인 / 팬아웃·팬인 / 전문가 풀 / 생성-검증 / 감독자 / 계층 위임) 중 하나와 선택 근거 포함 | P0 |
| PRD-03 | 생성 직후 **스키마 검증 도구**로 필수 섹션·필드 누락 검사, 누락 시 자동 보완 1회 후 남은 누락 표시 | P0 |
| PRD-04 | Markdown / HTML 다운로드 | P0 |

### 5.5 관리자 (FR-ADM)

| ID | 요구사항 | 우선 |
|----|---------|-----|
| ADM-01 | 사용자 목록(부서·이름·이메일·상태·가입일), 승인/정지/역할 변경 | P0 |
| ADM-02 | 부서 마스터 관리(추가·수정·비활성) | P0 |
| ADM-03 | 사용자별·부서별 작업 열람(읽기 전용), 등급·상태 필터, CSV 내보내기 | P0 |
| ADM-04 | 실행 로그·오류·LLM 토큰 사용량 대시보드 | P1 |
| ADM-05 | **관리자 열람 행위도 감사 로그에 기록** | P1 |

### 5.6 관리자 — LLM 설정 (FR-LLM)

관리자가 화면에서 **LLM Provider, 모델, API Key**를 입력·관리합니다. 일반 사용자는 키를 입력하지 않습니다.

| ID | 요구사항 | 우선 |
|----|---------|-----|
| LLM-01 | Provider 선택: **Gemini(MVP 기본)**, 확장용으로 Claude, OpenAI 어댑터 구조를 미리 둠 (Provider별 호출부를 어댑터로 분리) | P0 |
| LLM-02 | 모델 선택: Provider별 모델 목록(드롭다운) + 직접 입력. 단계별 모델 지정 가능(예: 분석·판정은 빠른 모델, PRD는 상위 모델) | P0(단일) / P1(단계별) |
| LLM-03 | API Key 입력: **쓰기 전용**. 저장 후 화면·API 응답에는 마스킹 값(`••••abcd`)만 표시, 원문은 다시 내려주지 않음 | P0 |
| LLM-04 | 키는 서버에서 암호화 저장(Supabase Vault). Edge Function만 복호화해 사용, 브라우저로 전달 안 함 | P0 |
| LLM-05 | **연결 테스트** 버튼: 짧은 요청을 보내 성공/실패, 응답 시간 표시 | P0 |
| LLM-06 | 설정 여러 개 저장 후 **활성 설정 1개** 지정. 활성 설정 변경 즉시 다음 실행부터 적용, 진행 중 실행은 기존 설정 유지 | P1 |
| LLM-07 | 호출 한도: 분당 요청 수(RPM)·일일 요청 수·사용자별 일일 한도 입력. 한도 초과 시 대기열 또는 안내 메시지 | P0 |
| LLM-08 | 무료 티어 표시: 설정에 `tier = free | paid` 항목. free일 때 전체 사용자 화면에 **"무료 티어 사용 중 — 기밀·개인정보 입력 금지"** 배너 표시 | P0 |
| LLM-09 | 설정 생성·변경·키 교체·삭제는 감사 로그에 기록(키 값은 기록 안 함) | P0 |
| LLM-10 | 각 실행(`runs`)에 사용한 provider·model·설정 ID를 기록 → §11 세팅 비교표에 바로 활용 | P0 |

---

## 6. 런타임 에이전트 설계 (서비스 안에서 동작)

> 평가 2번(도구 연결)·3번(에이전트 루프)에 해당합니다.

### 6.1 에이전트 루프

```
loop:
  plan      ← LLM이 현재 상태(state)와 목표를 보고 다음 행동(도구 1~3개 묶음 actions[] + 인자)을 JSON으로 결정
  act       ← 도구 호출 (서버 함수)
  observe   ← 결과를 state에 반영, 실행 로그 기록
  decide    ← 종료 조건 검사 → 계속 / 사람 승인 대기 / 종료
```

반복 1회 = plan 1회로 센다(한 plan이 도구 1~3개를 묶어 실행할 수 있음, v2.5).

**상태(state)** — DB `runs.state`에 JSON으로 저장해 중단 후 재개 가능

```json
{
  "run_id": "uuid",
  "project_id": "uuid",
  "stage": "analyze | assess | prd | done",
  "status": "running | awaiting_approval | completed | failed | cancelled",
  "iteration": 3,
  "inputs": { "task_name": "...", "problem": "...", "docs": ["doc_id"] },
  "artifacts": { "analysis": {}, "assessment": {}, "prd_md": "" },
  "pending_questions": [],
  "errors": []
}
```

**종료 조건**

| 조건 | 결과 |
|------|------|
| 현재 단계 산출물이 스키마 검증 통과 | `awaiting_approval` (사람 승인 대기) |
| 판정 등급 D 또는 보류 | `completed` (부적합 리포트) |
| 최대 반복 횟수 도달 (단계당 6회) | `failed` + 사유 표시 |
| 단계당 토큰 예산 초과 / 시간 초과 (120초) | `failed` + 부분 결과 저장 |
| 사용자가 취소 | `cancelled` |

### 6.2 도구 목록 (입출력 스키마)

| 도구 | 설명 | 입력 | 출력 | 권한 |
|------|------|------|------|------|
| `extract_document` | 업로드 파일 텍스트 추출 | `{doc_id}` | `{text, char_count, type_tag}` | 본인 문서만 읽기 |
| `mask_pii` | 개인정보 탐지·마스킹 | `{text}` | `{masked_text, findings:[{type,count}]}` | 계산만, 저장 없음 |
| `analyze_task` | AS-IS·문제점·목표 분석 (LLM, 구조화 출력) | `{task_name, problem, goal?, doc_texts[]}` | `{as_is[], problems[], goals[], tags{}, questions[]}` | LLM 프록시 호출만 |
| `score_suitability` | C1~C8 점수, Hard-stop, 등급 (LLM + 규칙 엔진) | `{analysis}` | `{units:[{name, scores{C1..C8}, hard_stop, grade, rationale}]}` | LLM 프록시 호출만 |
| `generate_prd` | 템플릿 기반 PRD 작성 | `{analysis, assessment, pattern?}` | `{prd_md, sections[]}` | LLM 프록시 호출만 |
| `validate_schema` | 산출물 JSON Schema / PRD 필수 섹션 검사 | `{kind, payload}` | `{valid, missing[], errors[]}` | 계산만 |
| `save_artifact` | 단계 결과 저장(새 버전) | `{project_id, stage, payload}` | `{version}` | 본인 project에만 쓰기 (RLS) |

- 등급 계산의 최종 규칙(Hard-stop, 점수 합산)은 **LLM이 아닌 코드(규칙 엔진)** 로 수행해 재현성을 확보합니다. LLM은 항목별 점수와 근거만 제안합니다.
- 각 도구의 입출력 JSON Schema는 `/schemas/*.json`으로 저장하고 README에 링크합니다.

### 6.3 실패 처리 규칙

| 실패 유형 | 처리 |
|----------|------|
| LLM 429 / 5xx / 네트워크 오류 | 지수 백오프 재시도 최대 3회 (1s, 2s, 4s) → 실패 시 `failed`, "다시 시도" 버튼 |
| LLM 출력 JSON 파싱 실패 / 스키마 불일치 | 오류 내용을 넣어 재요청 1회 → 실패 시 원문 저장 후 사람에게 표시 |
| 문서 추출 실패 (암호화 PDF, 스캔 이미지) | 해당 문서 건너뛰고 경고, 텍스트 붙여넣기 안내 |
| 같은 도구·같은 인자 반복 호출 (루프 정체) | 2회 반복 시 루프 중단, `failed` |
| 권한 오류 (RLS 거부) | 즉시 중단, 재시도 안 함, 감사 로그 기록 |

### 6.4 권한 최소화
- 브라우저는 LLM API 키를 **가지지 않습니다**. 키는 관리자가 LLM 설정 화면(§5.6)에서 입력하고 Vault에 암호화 저장되며, LLM 호출은 서버 함수만 가능합니다. 서버 함수는 로그인 토큰을 검증한 뒤 활성 설정의 키로 호출합니다.
- 키 읽기 권한은 Edge Function(서비스 역할)에만 있고, 관리자 계정도 원문 키를 조회할 수 없습니다(교체만 가능).
- 도구는 위 표의 "권한" 범위만 가집니다 (DB 서비스 키는 서버 함수 안에서만, 사용자 요청은 사용자 토큰으로 RLS 적용).
- 에이전트는 외부 웹 접근, 파일 삭제, 다른 사용자 데이터 접근 도구를 **갖지 않습니다**.

---

## 7. 개발 하네스 구성 (revfactory/harness 메타스킬)

> 하네스는 "서비스를 만들고 유지보수하는 Claude Code 에이전트 팀"입니다. 서비스 안의 에이전트(§6)와 구분합니다.

### 7.1 설치·실행
```
/plugin marketplace add revfactory/harness
/plugin install harness@harness-marketplace
```
→ "하네스 구성해줘"로 시작, 사용 후 "하네스 회고해줘" 또는 `/harness:evolve`로 개선.

### 7.2 제안 에이전트 팀 (harness 실행 시 입력할 도메인 설명의 초안)

| 에이전트 | 역할 | 주요 스킬 |
|---------|------|----------|
| `planner` | PRD·요구사항을 작업 단위로 나누고 수용 기준 연결 | prd-to-tasks |
| `frontend-dev` | 사이드바 단계 UI, 화면, 접근성 | ui-component, artifact-style |
| `backend-dev` | Supabase 스키마·RLS·Edge Function(LLM 프록시, 도구) | db-migration, edge-function |
| `prompt-engineer` | 분석·판정·PRD 프롬프트와 출력 스키마, 평가셋 | prompt-eval |
| `qa-verifier` | 수용 기준 테스트, 회귀 테스트, 실패 사례 수집 | e2e-test, eval-runner |
| `security-reviewer` | OWASP·RLS·키 노출·PII 검토, 보고서 작성 | security-review |
| `doc-writer` | README, PRD, CHANGELOG, 하네스 구성 문서 갱신 | docs-sync |

- **오케스트레이션 패턴**: 기능 개발은 `파이프라인`(planner → dev → qa), 품질 단계는 `생성-검증`(dev ↔ qa-verifier, security-reviewer 적대적 검증)을 섞은 하이브리드.
- **산출물**: `.claude/agents/*.md`, `.claude/skills/<name>/SKILL.md`, 오케스트레이터 스킬, `CLAUDE.md`(트리거 규칙·변경 이력).
- **검증**: harness Phase 6의 with-skill / without-skill 비교 결과를 §11 평가표에 함께 기록.
- **보조 도구**: harness가 만든 스킬 중 자주 쓰는 스킬(예: `prompt-eval`, `security-review`)은 Anthropic 공식 `skill-creator`로 평가 프롬프트를 돌려 트리거 설명과 품질을 다듬습니다. 메타스킬을 여러 개 동시에 설치하면 트리거가 겹치므로, 생성은 harness 하나로만 합니다 (부록 B).

### 7.3 README에 기록할 항목
1. 하네스 디렉터리 구조와 각 파일 설명
2. 에이전트별 역할·입출력·사용 스킬
3. 오케스트레이션 흐름 다이어그램과 선택 이유
4. 실행 방법(트리거 문구), 회고·evolve 이력
5. 런타임 에이전트(§6)와의 관계

---

## 8. 아키텍처와 기술 스택

```
[Browser: GitHub Pages 정적 사이트 (HTML/CSS/JS)]
     │  supabase-js (로그인 토큰)
     ▼
[Supabase]
  ├─ Auth         : 이메일 로그인, 가입 승인 상태
  ├─ Postgres     : profiles, departments, projects, artifacts, runs, run_logs, audit_logs (RLS)
  ├─ Storage      : 사용하지 않음 (참고문서는 브라우저에서 텍스트만 추출해 업로드, 원본 미저장 — v2.5)
  ├─ Vault        : 관리자가 입력한 LLM API Key (암호화)
  └─ Edge Functions: agent-run(루프·도구, 공용 LLM 게이트웨이 모듈로 Provider 호출·마스킹 강제·한도), llm-proxy(관리자 연결 테스트)
                          │
                          ▼
                     [LLM API — 관리자 설정의 Provider/모델]
                      MVP: Gemini 무료 티어 · 이후: Gemini 유료 / Claude / OpenAI
```

- **MVP LLM**: Gemini 무료 티어(Google AI Studio 키). 무료 티어는 분당·일일 호출 한도가 낮으므로(정확한 값은 AI Studio에서 모델별로 확인) LLM-07 한도와 대기열이 필수입니다.

- **왜 Supabase인가**: GitHub Pages를 그대로 쓰면서 인증·DB·서버 함수를 한 곳에서 해결. 무료 티어로 파일럿 가능. (대안: Firebase, Cloudflare Workers + D1)
- 로컬 개발: `supabase start`(로컬 스택) + 정적 서버. 운영: GitHub Pages + Supabase 클라우드 프로젝트.
- 기존 코드(core.js, agent.js의 C1~C8 규칙, 15섹션 PRD 템플릿)는 재사용하고, LLM 호출부만 서버로 이전.
- 배포: GitHub Actions로 main 푸시 시 Pages 배포, Edge Function은 `supabase functions deploy`.

---

## 9. 데이터 모델 (요약)

| 테이블 | 주요 컬럼 | RLS |
|-------|---------|-----|
| `departments` | id, name, active | 모두 읽기, admin만 쓰기 |
| `profiles` | user_id, name, email, department_id, role(user/admin), status(pending/active/suspended), consent_at, created_at, updated_at | 본인 읽기/일부 수정(name, department_id), admin 전체 |
| `projects` | id, owner_id, task_name, status(draft/analyzed/judged/prd_final/closed), grade(A/B/C/D/HOLD), created_at, updated_at, deleted_at | owner 읽기/쓰기. admin은 **감사 기록되는 관리자 RPC로만** 읽기(테이블 직접 읽기는 소유자만, SEC-08·ADM-05, v2.6) |
| `artifacts` | id, project_id, stage(input/analysis/assessment/prd), version, payload(jsonb), approved_by, approved_at, created_by, created_at, updated_at · 유일: (project_id, stage, version) | owner 읽기. admin은 **감사 기록되는 관리자 RPC로만** 읽기(v2.6). **쓰기는 RPC·서비스 역할만** (테이블 직접 쓰기 권한 없음) |
| `runs` | id, project_id, owner_id, stage, state(jsonb), status, setting_id, provider, model, prompt_version, iteration, tokens_in, tokens_out, error_code, cancel_requested, heartbeat_at, started/ended_at | owner 읽기. admin은 **감사 기록되는 관리자 RPC로만** 읽기(v2.6). 쓰기는 서비스 전용 RPC만 |
| `run_logs` | id, run_id, seq, type(plan/tool_call/observe/error/approval), tool, summary, payload(마스킹 후), tokens, latency_ms | owner 읽기. admin은 **감사 기록되는 관리자 RPC로만** 읽기(v2.6). 쓰기는 서비스 전용 RPC만 |
| `documents` | id, project_id, owner_id, filename, mime, chars, masked_text, created_at, deleted_at | owner 읽기. admin은 **감사 기록되는 관리자 RPC로만** 메타데이터 읽기(v2.6). 쓰기는 RPC만. 원본 파일 없음 |
| `llm_usage` | scope(user/global), key, window(day/minute), count | 직접 권한 없음. 서비스 전용 RPC `llm_consume`이 원자 증가 |
| `llm_settings` | id, name, provider, model, stage_models(jsonb), tier(free/paid), key_secret_id(Vault 참조), key_hint(끝 4자리), rpm, daily_limit, per_user_daily_limit, is_active, last_test_at, last_test_ok, last_test_latency_ms, last_test_error, updated_by, created_at, updated_at | **테이블 직접 권한 없음(관리자 포함)** — 관리자는 RPC로만 읽기/쓰기(응답에 마스킹 키만), 키 복호화는 서비스 역할(Edge Function)만. **활성 설정의 tier만** 공개 RPC로 제공(AC-16 배너용). 키 원문 컬럼 없음 |
| `audit_logs` | id, actor_id, action, target, detail(jsonb, 변경 전후 값·비밀값 제외), at | admin 읽기만, 수정·삭제 불가 |

---

## 10. 화면 구성

- **디자인**: "아티팩트 디자인" = Claude Artifact 스타일의 카드형·여백 넉넉한 단일 컬러 액센트 레이아웃으로 정의합니다 (기준 화면 1장을 먼저 만들어 확정 후 전체 적용).
- **레이아웃**: 좌측 사이드바(단계 메뉴 + 단계별 상태 아이콘 ✓/●/🔒) · 중앙 작업 영역 · 우측 접이식 실행 로그 패널.

| 화면 | 주요 요소 |
|------|----------|
| 로그인 / 회원가입 | 이메일, 비밀번호, 이름, 부서 드롭다운, 동의 체크 |
| 내 작업 목록 | 상태·등급 배지, 검색, 새 작업 |
| 작업 화면 STEP 1~5 | §4 단계, 승인 버튼, 이전 단계 이동 |
| 실행 로그 | 시간순 plan → tool_call → observe, 소요 시간·토큰, 오류 강조 |
| 관리자: 사용자 | 승인 대기 목록, 역할·상태 변경 |
| 관리자: 작업 열람 | 부서·사용자·등급 필터, 상세 보기(읽기 전용), CSV |
| 관리자: 운영 | 실행 성공률, 오류 Top, 토큰 사용량 |
| 관리자: LLM 설정 | 설정 목록(활성 표시), Provider·모델 선택, API Key 입력(마스킹), 무료/유료 티어, 호출 한도, 연결 테스트, 활성화 버튼 |

---

## 11. 관찰 가능성과 평가

> 평가 4번에 해당합니다.

### 11.1 실행 로그
- 모든 루프 단계(`plan`, `tool_call`, `observe`, `approval`, `error`)를 `run_logs`에 기록하고 화면에 표시합니다.
- 로그에는 마스킹된 텍스트만 저장합니다 (원문 PII 저장 금지).

### 11.2 평가셋
- 사내 대표 업무 10~15건(익명화)으로 평가셋을 만들고, 각 건에 **기대 등급**을 사람이 미리 라벨링합니다.

### 11.3 세팅 비교표 (템플릿)

| 세팅 | 모델 | 프롬프트 버전 | 참고문서 | 등급 일치율 | PRD 필수섹션 충족 | 평균 소요(초) | 평균 토큰 | 실패율 |
|-----|------|-------------|---------|-----------|----------------|-------------|---------|------|
| A (기준) | gemini-flash | v1 | 없음 | | | | | |
| B | gemini-flash | v1 | 있음 | | | | | |
| C | gemini-pro | v2(규칙 엔진) | 있음 | | | | | |
| D | 하네스 적용 전/후 (개발 생산성) | | | | | | | |

### 11.4 실패 사례표 (템플릿)

| # | 입력 요약 | 증상 | 원인 | 조치 | 재발 방지 |
|---|---------|------|-----|------|---------|
| 1 | | | | | |

---

## 12. 보안·개인정보 요구사항

| ID | 요구사항 |
|----|---------|
| SEC-01 | DB 서비스 키는 서버 환경변수에만, LLM API 키는 관리자 화면 입력 → Vault 암호화 저장(§5.6). 저장소·클라이언트 번들·API 응답·로그에 비밀값 없음 (커밋 전 secret scan) |
| SEC-02 | 모든 테이블 RLS 활성화, 정책 단위 테스트 (다른 사용자 데이터 접근 시도 → 거부 확인) |
| SEC-03 | LLM 출력은 Markdown을 안전하게 렌더링 (sanitize, `innerHTML` 직접 삽입 금지) → XSS 방지 |
| SEC-04 | 업로드 파일 형식·크기 검증, 파일 내용은 텍스트로만 처리 |
| SEC-05 | PII 마스킹 후 LLM 전송. **MVP는 Gemini 무료 티어를 사용**하며, 무료 티어는 입력이 서비스 개선에 쓰일 수 있으므로 아래를 조건으로 위험을 수용함: ① 마스킹 강제(끌 수 없음) ② LLM-08 경고 배너 ③ 파일럿에는 실제 기밀 문서 대신 익명화·가상 데이터 사용 ④ **실제 사내 업무 문서를 다루기 전 유료 티어(또는 Claude 등 데이터 미학습 조건 API)로 전환** — 관리자 LLM 설정에서 키만 교체하면 되도록 설계 |
| SEC-06 | 사용자·IP별 LLM 호출 레이트 리밋, 일일 토큰 한도 |
| SEC-07 | 프롬프트 인젝션 대응: 참고문서는 "데이터"로만 취급하는 시스템 프롬프트, 도구 권한 최소화(§6.4) |
| SEC-08 | 감사 로그: 로그인, 권한 변경, 관리자 열람, 삭제 |
| SEC-09 | 데이터 보관: 추출 텍스트(마스킹 후)만 저장. 원본은 브라우저에서 추출 후 서버에 저장하지 않음(보관 0일, v2.5). 사용자 탈퇴 시 삭제 절차 |
| SEC-10 | 개발 완료 후 `SECURITY_REVIEW.md` 작성: 점검 항목, 결과(통과/조치/잔여 위험), 증적 |

---

## 13. 비기능 요구사항

| 항목 | 기준 |
|------|------|
| 성능 | 단계별 첫 응답 표시 10초 이내, 단계 완료 120초 이내 |
| 가용성 | 파일럿 기간 업무시간 기준 99% |
| 브라우저 | 최신 Chrome / Edge |
| 접근성 | 키보드로 단계 이동 가능, 대비 WCAG AA |
| 비용 | 업무 1건당 LLM 비용 상한 설정, 관리자 화면에서 확인 |

---

## 14. 수용 기준 (Acceptance Criteria)

배포 URL에서 아래 시나리오를 수행하고 결과를 `docs/acceptance.md`에 체크합니다.

| # | 시나리오 | 기대 결과 |
|---|---------|----------|
| AC-01 | 부서 미선택으로 가입 시도 | 가입 불가, 안내 메시지 |
| AC-02 | 가입 → 관리자 승인 전 로그인 | "승인 대기" 화면 |
| AC-03 | 업무 입력 → STEP 2 실행 | 분석 결과 표시, 로그 패널에 plan/tool_call/observe 기록 |
| AC-04 | 승인 ① 전에 STEP 3 클릭 | 잠김 |
| AC-05 | 등급 D 업무 입력 | PRD 단계로 가지 않고 부적합 리포트 저장 |
| AC-06 | 등급 A 업무 → PRD 생성 | 필수 섹션 검증 통과, MD/HTML 다운로드 |
| AC-07 | 로그아웃 후 재로그인 | 작업 목록과 단계 결과 그대로 |
| AC-08 | 사용자 A 토큰으로 사용자 B 작업 API 조회 | 거부 (RLS) |
| AC-09 | 관리자 로그인 → 사용자 B 작업 열람 | 열람 가능, 감사 로그 기록 |
| AC-10 | LLM 오류 주입(잘못된 모델명) | 재시도 후 실패 표시, 앱 멈춤 없음 |
| AC-11 | 개발자 도구로 번들·네트워크 확인 | API 키 노출 없음 |
| AC-12 | 관리자가 LLM 설정에 Gemini 키 입력 → 연결 테스트 | 성공 표시, 이후 화면·API 응답에는 `••••abcd`만 보임 |
| AC-13 | 일반 사용자 토큰으로 `llm_settings` 조회 | 거부 (RLS) |
| AC-14 | 활성 설정을 다른 모델로 변경 후 새 실행 | `runs`에 새 모델 기록, 로그 패널에 모델명 표시 |
| AC-15 | 사용자별 일일 한도 초과 | 실행 차단, 한도 안내 메시지 |
| AC-16 | tier=free 설정 활성 상태 | 모든 사용자 화면에 무료 티어 경고 배너 |

---

## 15. 마일스톤 (제안)

| 단계 | 내용 | 산출물 |
|-----|------|-------|
| M0 | 하네스 구성 (harness 메타스킬) | `.claude/`, CLAUDE.md, README 하네스 절 |
| M1 | Supabase 스키마·RLS·Auth, 로그인/가입 화면 | 마이그레이션, AC-01·02·08 |
| M2 | 사이드바 단계 UI, 작업 저장 | AC-04·07 |
| M3a | 관리자 LLM 설정(Vault, 연결 테스트, 무료 티어 배너) | AC-12·13·16 |
| M3b-1 | Edge Function 에이전트 루프 + 도구 4종 + 실행 로그 + 호출 한도 + STEP 2 실행 | AC-03·10·15 |
| M3b-2 | 참고문서 업로드(브라우저 추출)·PII 마스킹 미리보기 + 판정(C1~C8)·승인 ② + PRD 생성·승인 ③·다운로드 | AC-05·06 |
| M4 | 관리자 페이지 (사용자·부서·작업 열람·운영) | AC-09·14 |
| M5 | 평가셋 실행, 세팅 비교표·실패 사례표 | `docs/evaluation.md` |
| M6 | 보안 검토, GitHub Pages 배포, 수용 기준 재확인 | `SECURITY_REVIEW.md`, `docs/acceptance.md` |
| M7 | 확장 (§16.2) | — |

---

## 16. 평가 기준 대응

### 16.1 매핑표

| 평가 문항 | 이 문서에서 충족하는 곳 | 증빙 산출물 |
|---------|------------------|-----------|
| 1. 자기 도메인 에이전틱 워크플로 기획 | §2 문제·타겟, §4 워크플로·HITL, §6.2 도구 계획 | 본 PRD |
| 2. 도구 연결 (2개 이상, 스키마, 실패 처리, 권한 최소화) | §6.2 도구 7종·스키마, §6.3, §6.4 | `/schemas`, 코드 |
| 3. 에이전트 루프 (계획→호출→관찰→다음 행동, 상태, 종료) | §6.1 | Edge Function, `runs.state` |
| 4. 사람 개입·관찰 가능성·평가 | §4 승인 ①②③, §11 로그·비교표·실패표 | 로그 화면, `docs/evaluation.md` |
| 5. 배포·새로운 시도 | §8 배포, §14 수용 기준, §16.2 확장 | 배포 URL, `docs/acceptance.md` |

### 16.2 확장 시도
- **[확정] MCP 서버 제작**: "C1~C8 판정 규칙 엔진 + PRD 템플릿"을 MCP 도구로 노출 → Claude Desktop/Code에서 바로 호출
- 추가 후보 — **멀티 에이전트**: PRD 생성을 작성자 에이전트 + 검토자 에이전트(생성-검증 패턴)로 분리
- **자동 트리거**: 작업이 PRD 확정되면 부서장에게 메일/Slack 알림, 주간 부서별 후보 업무 요약 자동 생성

---

## 17. 확정 사항 (2026-12-14)

| # | 항목 | 결정 | 반영 위치 |
|---|-----|-----|---------|
| D1 | 백엔드 | **Supabase** (Auth, Postgres+RLS, Vault, Edge Functions) | §8, §9 |
| D2 | LLM | **관리자 화면에서 Provider·모델·API Key 입력·관리**. MVP는 **Gemini 무료 티어**, 이후 유료/Claude/OpenAI로 키 교체만으로 전환 | §5.6, §6.4, §8, SEC-05 |
| D3 | 가입 승인제 | **사용** (관리자 승인 후 이용, AUTH-02를 P0로 상향) | §5.1 |
| D4 | 부서 목록 초기값 | **관리자가 등록** (초기 데이터 CSV 일괄 등록) | ADM-02 |
| D5 | 업로드 원본 보관 | **추출 텍스트만 저장, 원본은 서버에 저장하지 않음**(v2.5: 브라우저 추출. 당초 30일 후 삭제보다 엄격) | SEC-09 |
| D6 | 확장 시도 | **MCP 서버** — C1~C8 판정 규칙 엔진 + PRD 템플릿을 MCP 도구로 노출 | §16.2 |
| D7 | 개발 하네스 메타스킬 | **revfactory/harness 유지 + Anthropic skill-creator 보조 사용** (비교는 부록 B) | §7 |

---

## 부록 A. v1 대비 변경 이력

| 구분 | 변경 |
|-----|-----|
| 추가 | §0 검토 요약, §2 문제·타겟·지표, §3 범위, §4 단계·HITL, §6 런타임 에이전트, §8 아키텍처, §9 데이터 모델, §11 평가, §12 보안, §13 비기능, §14 수용 기준, §15 마일스톤, §16 평가 매핑, §17 결정사항 |
| 구체화 | 하네스 구성(§7), 화면·디자인(§10), 회원가입 필드(AUTH-01), 관리자 기능(FR-ADM) |
| 수정 | "Mian Quest" → "Main Quest", 문장 정리 |
| v2.6 (2026-12-15, M4 계획) | P12 §9 `projects`·`artifacts`·`runs`·`run_logs`·`documents` RLS: "admin 읽기" → admin은 감사 기록되는 관리자 RPC로만 읽기(테이블 직접 읽기는 소유자만). SEC-08 "관리자 열람" 감사를 REST 직접 읽기로 우회할 수 없게 함(보안 이월 SEC-F-13). 머리 상태 표기 갱신 |
| v2.5 (2026-12-14, M3b 계획) | P7 §15 M3b를 M3b-1/M3b-2로 분할. P8 §6.1 plan이 도구 1~3개 묶음, 반복 1회=plan 1회. P9 §8·SEC-09·D5 브라우저 추출·원본 미저장(Storage 미사용). P10 §9 documents·llm_usage 추가, runs·run_logs 컬럼·권한 보완. P11 §8 Edge Functions 역할 문구 |
| v2.4 (2026-12-14, M3a) | §9 llm_settings: 연결 테스트 결과·생성/수정 시각 컬럼 추가, 접근 범위 명시(직접 권한 없음, 관리자 RPC, 활성 tier만 공개) — AC-13 거부와 AC-16 배너가 충돌하지 않도록 |
| v2.3 (2026-12-14, M2) | §9 artifacts 명세 보완(created_by·created_at·updated_at, stage 값, 유일 조건, 쓰기는 RPC·서비스 역할만). §15 M3를 M3a(LLM 설정)·M3b(업로드·루프·도구·로그)로 분할, 참고문서 업로드는 M3b |
| v2.2 (2026-12-14, M1) | §9 데이터 모델 보완: profiles에 email·created_at·updated_at, status 값 명시 / audit_logs.detail / projects updated_at·status·grade 값 명시. Supabase 프로젝트는 개발·운영 하나로 운영 (D1 보완) |
| v2.1 추가 | §5.6 관리자 LLM 설정(FR-LLM), `llm_settings` 테이블, AC-12~16, MVP Gemini 무료 티어 위험 수용 조건(SEC-05), §17 확정 사항, 부록 B |

---

## 부록 B. 메타스킬 비교 (2026-12 조사)

GitHub에서 "에이전트·스킬·오케스트레이션을 만들어 주는" 성격의 프로젝트를 찾아 비교했습니다. 스타 수는 집계 사이트마다 크게 달라 비교 기준에서 제외했습니다.

| 프로젝트 | 성격 | 에이전트 팀 자동 설계 | 스킬 생성 | 평가·개선 루프 | 이 과제 적합도 |
|---------|-----|:---:|:---:|:---:|---|
| [revfactory/harness](https://github.com/revfactory/harness) | 도메인 설명 → 에이전트 팀 + 스킬 + 오케스트레이터 생성 (6가지 아키텍처 패턴, Phase 0~7) | ✅ | ✅ | ✅ (회고, `/harness:evolve`, A/B 테스트) | **높음** — 과제 지정 도구, 목적이 정확히 일치 |
| [anthropics/skills — skill-creator](https://github.com/anthropics/skills/tree/main/skills/skill-creator) | Anthropic 공식. 스킬 1개 생성·수정, 평가 프롬프트로 성능 측정·반복 | ❌ | ✅ | ✅ (eval, 설명 최적화) | **보조로 높음** — 개별 스킬 품질 검증 |
| [obra/superpowers](https://github.com/obra/superpowers) | 스킬 프레임워크 + 개발 방법론(계획, TDD, 디버깅, 리뷰 등 스킬 모음) | ❌ (고정 구성) | 일부 | 방법론 차원 | 중간 — 개발 습관 강화용, 도메인 팀 생성은 안 함 |
| [Yeachan-Heo/oh-my-claudecode](https://github.com/yeachan-heo/oh-my-claudecode) | 팀 중심 멀티 에이전트 오케스트레이션 플러그인 (미리 만든 에이전트로 실행) | ❌ (실행 도구) | ❌ | 일부 | 중간 — 실행 엔진. "하네스 설계"와 목적이 다름 |
| [jessepwj/CCteam-creator](https://github.com/jessepwj/CCteam-creator) | 팀 리드 에이전트가 2~6개 에이전트를 조율, 파일 기반 계획 | 일부 | ❌ | 코드 리뷰·CI 강제 | 낮음~중간 |
| [zircote/claude-team-orchestration](https://github.com/zircote/claude-team-orchestration) | 7가지 오케스트레이션 패턴 제공 플러그인 | ❌ | ❌ | ❌ | 낮음 |

**결론**
- "도메인 → 에이전트 팀 + 스킬 + 오케스트레이션을 설계·생성"하는 **메타스킬로서 revfactory/harness보다 뚜렷하게 나은 대안은 찾지 못했습니다.** 다른 프로젝트는 대부분 미리 만든 에이전트를 실행하는 오케스트레이션 도구이거나, 스킬 1개 단위 도구입니다.
- 따라서 **harness를 주 도구로 유지**하고, 개별 스킬 품질 측정에 **skill-creator를 보조로** 씁니다 (D7).
- superpowers의 계획·TDD·리뷰 스킬은 개발 습관에 도움이 되지만, harness가 만든 스킬과 트리거가 겹칠 수 있어 MVP에서는 도입하지 않고 M7 이후 검토합니다.
