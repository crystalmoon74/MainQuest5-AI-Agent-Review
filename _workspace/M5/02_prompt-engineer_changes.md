# M5 prompt-engineer 변경 (평가 실행 준비)

2026-12-15. Gemini 호출 0회. 검증: `node --check eval/run_eval.mjs` 통과, `--plan`·인자 오류(종료 3) 확인, `buildSummary`를 가짜 결과로 오프라인 시험(비교표·사례표·실패표·중단 기록 생성 확인). 실제 실행은 오케스트레이터(자정 뒤).

## 파일

| 파일 | 변경 | 내용 |
|-----|-----|-----|
| `eval/run_eval.mjs` | 새 파일 | 세팅 S1/S2/S3 러너, `--prd`(S1), `--resume`, `--retry-failed`, `--summarize`, `--plan`. `rls_check.mjs`에서 `atomicWriteFile`·`testPasswordProblem`만 import(그 파일은 수정 안 함) |
| `eval/cases/case-01~05.json` | 수정 | `label_status: "confirmed"`, `label_note` 추가, `notes` 머리 "PE 초안 라벨(사용자 확인 필요)" → "사람 라벨(U15 사용자 확정 …)". `expected_grade`·`grading_fixture` 변경 없음(A·D·B·B·D) |
| `eval/README.md` | 수정 | 머리말·라벨 확정 반영, "M5 평가 실행" 절(세팅·흐름·명령·결과 필드·재시도·중단·종료 코드·예상 호출 수) — 옛 "실행 호출 수(참고)" 절 대체 |
| `docs/evaluation.md` | 새 파일 | 평가 조건, §11.3 비교표·사례별 결과·§11.4 실패 사례표 틀(값 비움). `<!-- eval:{comparison,detail,failures}:start/end -->` 마커 사이를 `--summarize`가 교체 |
| `supabase/scripts/cleanup_test_data.sql` | 끝에 추가 | 29) `[M5 eval]` 작업 미리보기, 30) 하드 삭제(주석) |

경로·이름 변경 없음. 프롬프트·스키마·`active.json` 변경 없음(버전 그대로).

## 설계 결정

- E1 S2 전환은 단계 start마다 "AC-14 활성 → start → 즉시 원래 활성"(ac14 방식). 한 사례 전체를 AC-14 활성으로 두지 않아 전체 사용자 영향이 수 초씩만. finally에서 활성 1개 = 원래인지 재확인, 복구 실패는 종료 코드 5.
- E2 start 응답 model ≠ 세팅 기대 모델이면 즉시 멈춤(`model_mismatch`). S1/S3는 "Gemini API"의 `stage_models`가 단계별로 다르면 여기서 멈춘다 — 그때는 SETTINGS.model을 확인.
- E3 PRD는 같은 S1 작업을 이어 쓴다(분석·판정 재호출 없음). 기본 case-01(A)·case-03(B). case-04(B)는 지시의 "2건"에 맞춰 기본에서 뺐고 `--prd --cases 01,03,04`로 넣을 수 있다.
- E4 한도 중단 사례는 `interrupted`에만 기록하고 비교표에 넣지 않는다(추정값 금지). 사전 점검(`quota_precheck`)은 그 사례 최대 예상치 기준.
- E5 실패 사례표의 원인 열은 인프라 코드만 "인프라 — 확인 필요"로 미리 채우고 나머지는 "(분류 필요)". 원인·조치·재발 방지는 `--summarize`를 다시 돌리면 지워지므로 `docs/evaluation.md` "분석" 절에 적는다.
- E6 작업 이름 `[M5 eval] {업무명}` — 접두가 LLM 입력에 들어가지만 세 세팅 공통.

## 인계

- 오케스트레이터: 실행 순서 권장 — 1일차 A: S1 → S1 `--prd`, B: S3 / 2일차: S2(테스트 관리자 resume·suspend). 각 실행 뒤 `--summarize`. 예상 합계 74~121건(사용자별 50/일).
- 참고: 참고문서가 있는 사례는 03·05뿐이라 S1 vs S3 차이는 두 사례에서만 난다. case-04 라벨 B는 M3b 실측 A와 달라 불일치로 잡힐 가능성이 높다(사용자 결정대로 유지).
- 미검증: 실제 서버 대상 실행 전부(로그인·add_document·start/poll·approve·S2 전환·--summarize의 실제 파일 갱신).
