# 진행 현황

PRD: [MainQuest_5_PRD_v2.md](../MainQuest_5_PRD_v2.md) §15

| 마일스톤 | 상태 | 대상 AC | 통과 AC | 비고 |
|---------|-----|--------|--------|-----|
| M0 하네스 구성 | 완료 | - | - | 2026-12-14. 에이전트 7, 스킬 9(오케스트레이터 포함). 실행 A/B 테스트는 M1 실행 때 함께 수행 예정 |
| M1 Supabase 스키마·RLS·Auth, 로그인/가입 | 완료 | AC-01, 02, 08 | AC-01, AC-02, AC-08 | 2026-12-14. 실제 Supabase 클라우드 + 로컬 웹, REST 38/38, headless Edge UI 확인. 보안: 높음 1건(SEC-F-01) 재작업 1회로 조치 완료, 중간 1건(SEC-F-02 Confirm email) M6 이월, 낮음·정보 이월. 사용자 남은 작업: 테스트 관리자 정지(suspend_test_admin.sql), 실제 관리자 부트스트랩, Auth 비밀번호 정책 강화. 미검증: 비밀번호 재설정 메일, 가입 UI 정상 제출, pgTAP |
| M2 사이드바 단계 UI, 작업 저장 | 완료 | AC-04, 07 | AC-04, AC-07 (M1 AC-01·02·08 회귀 통과) | 2026-12-14. 작업 13개(`_workspace/M2/01_planner_tasks.md`), PRD v2.3 반영. 실제 Supabase 클라우드 + 로컬 웹, REST 85/85(M1 38건 포함), headless Edge UI 확인. 보안: 높음·중간 0건, 낮음 3·정보 1 신규(아래 이월 표), SEC-F-03(클릭재킹) 조치 완료, SEC-F-06 중 삭제 감사 조치 완료. 사용자 조치 완료(2026-12-14): 테스트 관리자 정지 확인(U-05), Security Advisor 확인(U-04). 미검증: pgTAP 2개, 두 탭 동시 승인 실행, 저장 실패·다른 탭 삭제·`beforeunload` 확인 창 UI, 모바일 폭 |
| M3a 관리자 LLM 설정 (Vault, 연결 테스트, 무료 티어 배너) | 완료 | AC-12, 13, 16 | AC-12, AC-13, AC-16 (M1·M2 회귀 통과) | 2026-12-14. 작업 15개(`_workspace/M3a/01_planner_tasks.md`), PRD v2.4(P6) 반영. 실제 Supabase 클라우드 + 배포된 Edge Function `llm-proxy` + 로컬 웹, REST 128/128(M1 38 + M2 47 + M3a 43, skipped 0), `limits` 4/4, headless Edge UI 확인. 재작업 3회(정규식 반복 상한 0800, 서비스 키 선택 진단 로그, service_role의 profiles 컬럼 권한 0900) — 모두 첫 클라우드 실행에서만 드러남, 2회 한도 도달 후 사용자 승인으로 3회차. 보안: 높음·중간 0건, 낮음 3(F-15, F-16, F-17)·정보 3(F-18~20) 신규, SEC-F-12 조치 완료, SEC-F-04 부분 조치. 사용자 조치 완료(2026-12-14, 사용자 보고): 실제 관리자 부트스트랩·실제 Gemini 키 입력·활성 지정, 누출 확인 SQL, 테스트 관리자 정지. 미검증: pgTAP 2개(`llm_settings`, `project_limits`), paid 활성 상태의 배너 숨김 UI, 활성 지정 직후 배너 즉시 갱신 UI, 실제 브라우저의 키 저장 제안 동작, 대시보드 Logs의 `parsed.context` 검색, 모바일 폭 |
| M3b-1 에이전트 루프·도구·로그·한도·STEP 2 실행 | 완료 (AC-10 화면 실측은 보류) | AC-03, 10, 15 | AC-03, AC-15 통과, AC-10은 REST 통과·화면 미검증 (M1·M2·M3a 회귀 통과) | 2026-12-14~15. M3b 분할 결정(P7, PRD v2.5). 작업표 `_workspace/M3b/01_planner_tasks.md`(M3b-1은 T1~T18). 실제 Supabase 클라우드 + 배포된 `agent-run`·`llm-proxy` + 로컬 웹. REST check 143/143(llm-live), `agent` 2/2, `limits` 6/6, 단위 테스트 78/78. 재작업 2회(한도 2회, 모두 사용): 1) analyze의 responseSchema가 Gemini 400 -> 스키마 단순화와 스키마 없는 1회 대체 요청, `provider_detail` 진단 추가, 2) SEC-F-21 마스킹 우회 -> NFKC 등 정규화·전화 규칙 보강. Gemini 503 일시 오류는 재시도 로직으로 처리됨(코드 결함 아님). 오케스트레이터 직접 수정 1건(`rls_check.mjs`의 AC-10 설정 이름 매칭). 보안: 높음 0·중간 1(F-21, 조치·실측 완료)·낮음 1(F-22, 아래)·정보 1(F-23), 이월 F-11·16·17·18·20 닫힘. 미검증: pgTAP(이번 마이그레이션 4개 포함 전부), 재분석 실행과 승인 ① 이후 화면(AC-03 후속), 실행 취소·PII 사례 화면 실행, 실제 서버 run의 재시도·실패 화면(AC-10), 모바일 폭 |
| M3b-2 업로드·마스킹·판정·PRD·승인 ②③·다운로드 | 완료 | AC-05, 06 | AC-05, AC-06 통과. M3b-1 이월 AC-03 후속·AC-10 화면 실측 통과 (M1~M3b-1 회귀 통과) | 2026-12-15. 작업표 `_workspace/M3b/01_planner_tasks.md` "M3b-2 갱신" 절(16작업, T19~T34). 사용자 결정: C23 사용자별 일일 한도 50, C24 AC-10 화면 실측 실시, C25 F-22는 화면·Edge 정리 + REST 직접 호출 위험 수용. 실제 Supabase 클라우드 + 재배포된 `agent-run` + 로컬 웹. REST check 158항목(재작업 전 144 통과, 실패 2건은 테스트 기대값 오류로 수정 후 140/0/18 건너뜀), `limits` 6/6, 단위 148/148. **재작업 2회(한도 2회, 모두 사용)**: 1) QA 발견 F1~F5(F2 참고문서 분석의 계획 인자 오류 -> `plan.v2`·인자 정리, F1 `~` 취소선, F3 UTC 시각, F4 종료 작업 STEP 5, F5 리포트 문구) 재검증 통과, 2) 보안 SEC-F-24(파일명 마스킹) 조치·실측. **보안: 높음·중간 0**, 낮음 1(F-24 조치 완료)·정보 2(F-25 잔여, F-26 수용·M6). Gemini 호출: QA 41 + 재검증 13 + 보안 8(계정 A·B 사용자별 한도 50). 오케스트레이터 직접 수정: REST 기대값 2건·단위 테스트 기대값 1줄. 미검증: pgTAP 전부(마이그레이션 2개 포함), 암호 PDF, 100,001자·합계 초과의 화면 문구, 서버 실행의 인자 정리 로그(`arg_fixes`·`dropped_keys`), 모바일 폭. 사용자 정리 완료(2026-12-15): `cleanup_test_data.sql` 20·22 삭제, `m3b_pii_leak_check.sql` 전 행 ok, `suspend_test_admin.sql` 실행 — 오케스트레이터 확인: `[SEC] M3b-2` 작업 0건, 테스트 관리자 RPC 403. QA 증빙 작업(`[M3b-2 QA]`·`[M3b-2 RW1]`)은 M6 정리 |
| M4 관리자 페이지 | 완료 | AC-09, 14 | AC-09, AC-14 통과 (M1~M3b-2 회귀 통과) | 2026-12-15 작업표 `_workspace/M4/01_planner_tasks.md`(17작업) 승인. 이월 SEC-F-06 잔여·F-10·F-13·F-25 포함. 사용자 결정: C1~C12 모두 (a)(C2 `auth.sessions` 트리거, C4 일회용 계정 `mq5test-m4u-`), P12 반영 → PRD v2.6 **마감 모드** 진행. REST: check --llm-live 171/171(skip 0), admin-users 21/21, ac14 3/3(계정 B, gemini-3.6-flash, 활성 복구 확인). 화면 QA(sonnet) 통과 10·실패 0·미검증 2(CSV 수식 이스케이프는 단위 테스트만, 승인 후 profile 감사 행은 REST 근거). 재작업 0. 보안 검토는 M6 단일 검토로 통합(마감 모드). 낮음 잔여: 관리자 로그인 직후 착지 #/projects, 관리자 상세 STEP 2 키·값 표시. |
| M5 평가셋 실행, 비교표·실패 사례표 | 완료 | - | - | 2026-12-15 마감 모드. 평가셋 5건(라벨 A·D·B·B·D 확정) × S1(3.5-flash-lite+문서) 3/5·S2(3.6-flash) 0/5(호출 60초 상한 초과)·S3(문서 없음) 4/5, S1 PRD 2건 15/15. `docs/evaluation.md` 비교표·실패 사례표·분석. 러너 `eval/run_eval.mjs`(오케스트레이터 수정 2줄: insert 응답 헤더, ref 출력 가림). 정리: 사용자별 한도 원복(50·60), `[M5 eval]` 작업은 실패 분석용 유지(M6 정리) |
| M6 최종 보안 감사, GitHub Pages 배포, 배포 URL 재확인 | 완료 (테스트 데이터 정리는 사용자 대기) | - | - | 2026-12-15 마감 모드. 보안 1명 검토: 높음 0, 차단 2건 모두 해소 — F-27 이메일 노출 조치 완료, F-02 Confirm email 켜짐(`mailer_autoconfirm=false`, 사용자 보고). Auth Site URL·Redirect URL 설정 완료(사용자 보고). 공개 저장소 crystalmoon74/MainQuest5-AI-Agent-Review, Pages https://crystalmoon74.github.io/MainQuest5-AI-Agent-Review/ (Actions, config·CSP 배포 때 주입). ALLOWED_ORIGINS에 Pages 출처 추가(204/타 출처 403). 배포 URL 화면 QA 통과 9·실패 0·미검증 3. 잔여: F-05 미검증, F-14 결정 대기, F-28 탈퇴 삭제 절차 미작성, 낮음·정보 수용(F-15·22·19·26·29). 남은 일: 테스트 데이터 정리 SQL 사용자 실행 대기 |
| M7 확장: MCP 서버 | 완료 | - | - | 2026-12-15 마감 모드. `mcp/server.mjs`(도구 4개: get_grading_rules·grade_task·get_prd_template·check_prd), `.mcp.json`, `mcp/README.md`. 단위 테스트 160/160(기존 148 + MCP 12). 직접 stdio 호출로 tools/list 4개·grade_task 등급 A 확인. 평가셋 case-01~05에서 서비스 `gradeAssessment`와 일치. 미검증: Claude Code·Desktop 클라이언트 연결(사용자 단계 `/mcp`) |

## 이월 보안 항목 (M3b-2 종료 시점, 2026-12-15)

근거: `_workspace/M3b/04_security-reviewer_findings.md`("M3b-2 보안 검토"와 "검토 후 갱신"; 이전 기록은 `_workspace/M3a/`, `_workspace/M2/`). 보고서 `docs/SECURITY_REVIEW.md`는 마일스톤별 절로 쌓고 M6에서 정리합니다. **M3b-2에서 바뀐 항목은 이 표 아래 "M3b-2 변동"에 모았고, 표 본문은 M3b-1 종료 시점 기록이라 "M3b-2 변동"이 우선합니다.** 표에서 **닫힘**으로 표시한 항목은 해당 마일스톤에서 조치·확인한 것입니다.

M3b-2 변동 (2026-12-15):

| ID | 심각도 | 상태 | 시점 |
|----|-------|-----|-----|
| SEC-F-24 | 낮음 (신규) | **닫힘**: 참고문서 파일명을 마스킹한 뒤 저장(재작업 2, 변형 5종 실측, 1,001자 거부). 옛 원문 파일명 행은 사용자 정리 SQL 22번으로 하드 삭제 완료(2026-12-15) | 완료 |
| SEC-F-25 | 정보 (신규) | 잔여: `.md` 다운로드 파일에 LLM 출력의 원문 HTML이 그대로 들어감. STEP 5에 안내 문구 추가 예정 | M4 프런트 |
| SEC-F-26 | 정보 (신규) | **수용(사용자 결정)**: `add_document`·`mask_preview` 호출 빈도 제한 없음 | M6 재검토 |
| SEC-F-22 | 낮음 | **잔여 수용(C25 (a))**: UI·Edge 경로는 제어문자 제거(`api.js` 공통), REST 직접 호출 경로만 재현됨 | M6 재검토 |
| SEC-F-23 | 정보 | **닫힘**: Edge 로그는 오류 메시지의 길이·해시만 남김, 정제 메시지는 `run_logs.provider_detail`(작업 소유자 열람)에만 | 완료 |
| SEC-F-08 | 정보 | **닫힘**: `safeLinkUrl`(절대 http·https·mailto), `rel="noopener noreferrer nofollow"` | 완료 |
| SEC-F-04 | 낮음 | Markdown 라이브러리 경로 고정 **닫힘**(자기 출처 vendor, sha384 5/5, CSP는 `worker-src 'self'`만 추가). `connect-src`를 프로젝트 ref로 좁히기는 남음 | M6 |
| SEC-F-13 | 낮음 | 범위 재확대: `documents`(삭제 행 포함)와 관리자 토큰의 `mask_preview`(임의 작업의 마스킹된 입력·문서 열람)도 감사 없이 가능. 관리자 삭제 문서·`mask_preview` 열람 감사 포함해 M4에서 처리 | M4 |
| SEC-F-21 | 중간 | 닫힘 유지(문서 경로 회귀 통과) | 완료 |
| (잔여 위험) | - | 문서 내용이 단위 분해·점수를 움직여 등급이 바뀔 수 있음(코드 가드·승인 ② 사람 검토가 통제). 조정 사유 원문은 SQL 경로라 마스킹하지 않고 artifact·감사 로그에 남음(화면 안내) | - |

아래 표는 M3b-1 종료 시점 기록입니다.

| ID | 심각도 | 내용 | 이월 시점 |
|----|-------|-----|---------|
| SEC-F-02 | 중간 | Confirm email 꺼짐(타인 메일 사칭 가입 가능) | M6 |
| SEC-F-04 | 낮음 (부분 조치) | CSP: `script-src`를 supabase-js 파일 경로까지 고정 완료(M3a). 남은 것: `connect-src`를 프로젝트 ref로 좁히기(M6), Markdown 라이브러리 경로 고정(M3b-2, 라이브러리가 아직 없음) | M3b-2 / M6 |
| SEC-F-05 | 낮음 | 서버 비밀번호 정책 | M6 |
| SEC-F-06 | 낮음 | 삭제 감사는 M2에서 트리거로 조치 완료. 로그인 감사, profiles 역할·상태 변경 트리거는 남음 | M4 |
| SEC-F-08 | 정보 | `safeUrl` (링크 렌더링). 링크 렌더링이 아직 없어 M3b-1에서 해당 없음 | M3b-2 |
| SEC-F-10 | 정보 | M1 이월분 | M4 |
| SEC-F-11 | 낮음 | **닫힘 (M3b-1)**: 승인 행 payload·승인 컬럼 변경은 승인 함수만 가능(마이그레이션 `…001000`). 사용자 경로·`app.approving` 위조·동시 승인 5건은 보안 검토가 실측, 서비스 역할 경로는 사용자가 `m3b_f11_service_role_check.sql`로 확인(2행 모두 `55000 approval_locked`, 2026-12-15 사용자 보고) | 완료 |
| SEC-F-12 | 낮음 | **조치 완료 (M3a, 2026-12-14)**: 사용자별 삭제되지 않은 작업 200개, 1분 생성 30건 상한(DB 트리거). 동시 insert 40건 시험에서 정확히 30건만 생성, `limits` 4/4. 잔여: `save_input` 바이트 상한은 문서화만(행당 약 100KB x 200개, 사용자당 약 20MB) | 완료 |
| SEC-F-13 | 낮음 (범위 확대) | 관리자의 artifacts 직접 읽기에 열람 감사가 남지 않음. M3b-1부터 `runs`·`run_logs`(마스킹된 업무 내용)도 관리자가 감사 없이 읽음(실측) | M4 |
| SEC-F-14 | 정보 | GitHub Pages 같은 출처 문제(프레임 가드 범위 밖) | M6 (호스팅 결정) |
| SEC-F-15 | 낮음 | Postgres 오류 로그의 CONTEXT에 RPC 요청 본문(키 원문)이 남는 경로. Postgres만 거부하는 값(NUL 이스케이프 등)에서 발생. M3b-1 재점검: 새 키 경로(`llm_claim_for_run`)는 uuid 인자뿐이라 해당 없음, 로그 키 접두어 0건. 잔여는 문서화(README). 같은 메커니즘이 업무 입력으로 넓어진 것이 SEC-F-22 | 잔여 |
| SEC-F-16 | 낮음 | **닫힘 (M3b-1)**: 키 칸을 `type=text` + 가림 CSS, `<form>` 없음. 실제 Chrome에서 키 저장 제안이 뜨지 않음(사용자 확인, 2026-12-15). 브라우저가 제안하면 "안 함" 선택 | 완료 |
| SEC-F-17 | 낮음 | **닫힘 (M3b-1)**: 연결 테스트 간격을 `last_claim_at`으로 검사(키 교체로 지워지지 않음, 교체 직후 429 `test_throttled` 실측), 관리자별 하루 30회. 잔여: 설정 여러 개의 병렬 시험은 30회 안에서 수용 | 완료 |
| SEC-F-18 | 정보 | **닫힘 (M3b-1)**: 배너가 표시 상태로 시작 | 완료 |
| SEC-F-19 | 정보 (신규) | tier는 관리자가 고르는 값이라 무료 키에 `paid`를 붙이면 배너가 사라짐 | README에 주의 기재(M3a), 운영 점검 조회는 M6 |
| SEC-F-20 | 정보 | **닫힘 (M3b-1)**: 삭제 트리거가 Vault 비밀을 함께 지움. `m3a_key_leak_check.sql` 8번(고아 Vault 비밀) = 0(사용자 확인, 2026-12-15) | 완료 |
| SEC-F-21 | 중간 | **닫힘 (M3b-1 재작업 2)**: 마스킹이 NBSP·전각 공백·괄호 지역번호 등을 놓침. NFKC·형식 문자 제거·전화 규칙 보강. 클라우드 실측(계정 B)에서 우회 입력 4개 모두 마스킹, 원문 누출 0. 단위 테스트 78/78 | 완료 |
| SEC-F-22 | 낮음 (부분 조치) | 요청 JSON의 `\u0000`이 Postgres 오류 로그 CONTEXT에 직전 입력 약 50자를 남김. Edge 쓰기 경로(`runs.state`·`run_logs`·`agent_save_artifact`)는 조치 완료. `save_input`은 PostgREST가 인자 변환 단계에서 거부해 SQL로 막을 수 없고 계약 #21 변경(인자를 단일 json으로)이 필요. 화면은 `stripControlChars`로 막아 UI 사용으로는 발생하지 않음 | M3b-2 (api.js 공통 정리, save_input 인자 형태 결정) |
| SEC-F-23 | 정보 (신규) | `provider_detail` 정제가 따옴표 밖 ASCII 문장·32자 미만 토큰을 그대로 둠(실측한 Gemini 오류 메시지 7건은 고정 문구) | 아무 때나 (영문 문서가 들어오는 M3b-2에서 재검토) |

M3 시작 전에 닫을 것: 테스트 관리자 정지 확인(U-05), Security Advisor 확인(U-04) — **2026-12-14 사용자 확인 완료**.

M3a 종료 시 운영 조건: 테스트 관리자는 정지 상태여야 합니다(SEC-F-01). 사용자 보고(2026-12-14)로 `suspend_test_admin.sql` 실행과 활성 설정(free) 확인을 마쳤습니다.

M3b-1 종료 시 운영 조건: 테스트 관리자는 정지 상태입니다(사용자가 `suspend_test_admin.sql` 실행, 오케스트레이터가 관리자 RPC 거부로 확인, 2026-12-15). 실제 활성 설정은 "Gemini API"(free)입니다.

## 사용자 결정·작업 대기 (M3b-2 종료 시점)

M3b-1 때의 결정 대기 두 항목은 해소됐습니다(사용자별 일일 한도 50으로 변경, AC-10 화면 실측 통과).

| 항목 | 내용 |
|-----|-----|
| U15 평가셋 라벨 | `eval/cases/case-01~05.json`의 기대 등급은 초안(`label_status: draft`)입니다. case-04는 초안 라벨 B인데 실제 모델 판정은 A였습니다. 라벨을 B로 유지할지 A로 바꿀지 사람이 확정해야 합니다. 바꾸면 `grading_fixture` 손계산도 다시 해야 합니다 |
| C29 등급 계산식 확인 | `grading_rules.json`의 `grading.v1`(단위·대표 등급 경계, 미확인 비율 보류 0.75)은 사용자 확인을 받지 않았습니다. 경계에 걸린 사례(case-02·05의 D 비율 0.5)는 M5 평가에서 다시 봅니다 |
| U18 권한 쿼리 결과 | `…001300`·`…001400` 끝 주석 쿼리 실행 결과(`svc_sel/ins/upd/del`·`auth_add` = false, `svc_add` = true, `svc_appr2` = false)를 사용자가 보고해야 서비스 역할 무권한이 실측으로 닫힙니다 |
| M2 fixture 재실행 | `m2_fixture_artifacts.sql` 재실행(승인 테스트 fixture 소진으로 AC-04 REST 12건이 건너뜀) |
| 정리 SQL 순서 | `cleanup_test_data.sql` 20·22번 → `m3b_pii_leak_check.sql`(원문 파일명 행이 지워진 뒤라야 파일명 항목이 통과) → `suspend_test_admin.sql`(마지막, 테스트 관리자 정지) |

## M4 이후로 넘길 일

- **M4**: SEC-F-13(관리자의 `artifacts`·`runs`·`run_logs`·삭제된 `documents` 직접 읽기와 `mask_preview` 열람 감사), SEC-F-25 `.md` 다운로드 안내 문구(프런트), SEC-F-06 중 로그인 감사·profiles 역할·상태 변경 트리거.
- **M5 평가**: 분석 단계 문서 글자 수 상한이 없음(판정 단계만 합계 30,000자) → 토큰 예산 위험이라 평가에서 검토. 라벨 확정(U15), 등급 계산식 경계 확인, 등급 분포(C·보류 사례 없음) 보강, `grading.v2` 필요 여부.
- **M6**: SEC-F-22 수용 재검토(REST 직접 호출), SEC-F-26 빈도 제한, SEC-F-04 `connect-src` 좁히기, 사용자별 일일 한도 재결정(파일럿 인원 기준), 테스트 데이터 정리(아래 목록).
- **실서버 관찰 대기**: plan 인자 정리의 `arg_fixes`·`dropped_keys` 로그는 모델이 깨끗한 인자를 내서 실서버에서 한 번도 나타나지 않았습니다(단위 테스트로만 확인). 모델이 잘못된 인자를 낼 때 관찰합니다.

## 정리 대상 테스트 데이터 (M6 배포 전 `supabase/scripts/cleanup_test_data.sql`)

M2·M3a·M3b-1·M3b-2 검증으로 클라우드 개발 프로젝트에 남은 테스트 계정 소유 데이터입니다. **M3b-2 분의 상세 목록은 M6 정리 때 확정합니다**(이 마일스톤 QA·보안이 계정 A·B에 만든 `[M3b-2 …]`·`[SEC] M3b-2 …` 접두 작업과 문서, `[M3b-2 fixture]` 작업. 자세한 이름은 `_workspace/M3b/03_qa-verifier_report.md`·`04_security-reviewer_findings.md` M3b-2 절). 보안 검토의 원문 파일명 행은 정리 SQL(`cleanup_test_data.sql`)로 하드 삭제해야 합니다. 변경 금지 정책상 감사 로그와 Postgres 오류 로그 1건(무해 표식)은 남습니다.

M3b-1 추가분:
- 계정 A: `[M3b QA] 주간 판매 실적…`(분석 v1, 답변 저장으로 재실행 필요 상태)
- 계정 B: `[SEC] M3b nul`, `[SEC] M3b live`, `[M3b R2] mask live`(모두 소프트 삭제, run·분석 v1 포함, 가짜 개인정보 값 포함)
- `rls_check`가 만든 작업들(`agent` 하위 명령 포함, 소프트 삭제)
- 사용자가 만든 AC-10 설정 `M3b AC-10`(비활성): 삭제 여부는 사용자가 결정합니다. 화면 실측 전에는 지우지 않는 것이 좋습니다.
- `llm_usage` 카운터는 날짜·분 단위로 자연 소멸하고, 감사 로그(`llm_setting.*`, `project.delete`)는 변경 금지 정책상 남습니다. 보안 검토가 만든 Postgres 오류 로그 1건(가짜 값)은 삭제할 수 없고 보존 기간 뒤 사라집니다.

M3a 추가분:
- 계정 B의 `[SEC] M3a race 0~29` 작업 30개(소프트 삭제 상태, 보안 검토의 동시 insert 시험)
- `limits` 하위 명령이 만든 작업 30개(소프트 삭제 상태, 실행할 때마다 추가됨)
- `limits`·보안 시험이 남긴 `project.delete` 감사 로그는 변경 금지 정책상 남습니다.
- 남은 M2 fixture 1개(`[M2 fixture] 승인 테스트 n`, rls_check 2회 실행 후 미소비분)
- QA·보안 검토·진단용 가짜 LLM 설정은 모두 삭제했습니다. Vault 고아 비밀 여부는 사용자가 누출 확인 SQL(`m3a_key_leak_check.sql`)로 확인했습니다(사용자 보고, 결과 값은 직접 보지 못함). 실제 설정 1개(관리자 소유, 활성)는 정리 대상이 아닙니다.

M2 분:

- 소프트 삭제된 작업: `[M2 FE check] 월말 정산 취합`, `[M2 QA] AC-07 확인 …`, `승인 테스트 1 (복사본)`, `[sec-review M2] …`
- rls_check가 만든 작업들(`[rls_check]` 계열)
- `[M2 fixture] 승인 테스트 1~3` 작업 3개와 그 artifacts
- 삭제 감사 로그(`project.delete`)는 변경 금지 정책상 남습니다.
