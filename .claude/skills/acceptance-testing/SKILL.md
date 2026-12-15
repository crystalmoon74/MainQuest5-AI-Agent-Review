---
name: acceptance-testing
description: "PRD 수용 기준(AC-01~16)을 실제로 실행해 검증하는 절차: 모듈 완성 시 즉시 검증, 프런트 호출 코드와 백엔드 응답 형태 대조, RLS 거부 테스트, 정적 검사(innerHTML·비밀값·목 응답), 보고서 형식, docs/acceptance.md 갱신. 구현 검증, QA, 회귀 확인, 배포 후 재확인 요청 시 사용한다."
---

# 수용 기준 검증

## 1. 원칙

- **실행해서 확인한 것만 통과.** 실행할 수 없으면 "미검증"과 이유를 적는다. 문서와 평가 증빙(평가 문항 5번)에 그대로 쓰이므로 낙관적으로 적지 않는다.
- **모듈마다 바로 검증한다.** 마일스톤 끝에 몰아서 하면 실패 원인이 여러 작업에 섞인다.
- **워커·비동기 라이브러리 화면(pdf.js 등)은 CDP 실시간 방식으로 본다.** headless `--virtual-time-budget`은 워커 응답을 기다리지 못해 멈춘다(M3b-2).
- **방어 경로가 실서버에서 관찰되지 않으면 "단위 테스트로만 확인"으로 적는다.** 정상 입력에서는 오류 정리·재시도 경로가 안 나타날 수 있다.
- **경계면을 대조한다.** 버그는 주로 프런트가 기대하는 필드와 백엔드가 실제로 돌려주는 필드가 다를 때 생긴다.

## 2. 매번 실행하는 정적 검사

```bash
grep -rn "innerHTML" web/js | grep -v "web/js/render.js"     # 0건이어야 함 (SEC-03)
grep -rnE "AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|service_role" web/ docs/ README.md   # 0건 (SEC-01)
grep -rn "TODO(mock)" web/js                                  # 남아 있으면 해당 화면 AC는 통과 불가
grep -rn "localStorage" web/js                                 # 키 저장 용도면 실패
grep -rnE "\{[0-9]*,?[0-9]{3,}\}" supabase --include=*.sql | grep -vE ":[0-9]+:\s*--"   # n>255 수량자 0건 (Postgres 2201B)
```

## 3. 경계면 대조

1. `02_backend-dev_changes.md`의 응답 예시와 `web/js/api.js`·화면 코드가 읽는 필드를 표로 맞춰 본다.
2. 로컬 함수가 떠 있으면 실제로 요청을 보내 응답을 저장한다(`_workspace/{M}/qa/`).
3. 필드 이름, null 가능성, 오류 형태(`{error:{code,message}}`)가 다르면 실패로 적는다.

## 4. RLS 테스트

- 사용자 A, 사용자 B, admin, pending 사용자 네 계정(로컬 시드)으로 확인한다.
- 최소: A 토큰으로 B의 projects 조회 → 0건 또는 거부(AC-08), 일반 사용자 토큰으로 llm_settings 조회 → 거부(AC-13), pending 사용자 projects insert → 거부(AC-02).
- `supabase test db`가 있으면 그것을 쓰고, 없으면 REST 호출로 확인한다.

## 5. AC 실행 메모

| AC | 확인 방법 요약 |
|----|--------------|
| 01~02 | 가입 폼 제출, pending 로그인 화면 |
| 03 | 실행 후 run_logs에 plan/tool_call/observe 존재 |
| 04 | 승인 전 STEP 3 라우트 접근 시 잠김 |
| 05~06 | 평가셋의 D 사례·A 사례 사용 |
| 07 | 로그아웃→재로그인 후 동일 데이터 |
| 08·13 | RLS 테스트 |
| 09 | admin 열람 후 audit_logs 행 생성 |
| 10 | 존재하지 않는 모델명 설정 후 실행 → 재시도 후 failed, 화면 정상 |
| 11 | 정적 검사 + 네트워크 탭에 키 없음 |
| 12 | admin-llm 저장 후 응답에 key_hint만 |
| 14 | 활성 설정 변경 후 runs.llm 값 |
| 15 | 사용자 일일 한도 1로 낮춰 두 번 실행 |
| 16 | tier=free 활성 시 배너 |

## 6. 보고서 형식 (`_workspace/{M}/03_qa-verifier_report.md`)

```markdown
# {M} QA 보고서 — {날짜}
## 요약: 통과 n / 실패 n / 미검증 n
| AC | 결과 | 근거(명령·응답·경로) | 실패 시 재현 방법 | 담당 |
## 정적 검사 결과
## 경계면 불일치
## 회귀 확인 (이전 실패 항목)
```

마일스톤 종료 시 `docs/acceptance.md`에 AC별 최신 결과와 날짜를 반영한다. 배포 후 재확인(M6)은 "환경: 배포 URL" 열을 따로 둔다.
