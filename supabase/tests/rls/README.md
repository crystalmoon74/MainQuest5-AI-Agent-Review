# RLS pgTAP 테스트

| 파일 | 대상 마이그레이션 | 주요 확인 |
|-----|----------------|---------|
| `auth_core.test.sql` | `20261214000100_auth_core.sql` | 가입 트리거 검증(AC-01 서버 측), metadata 권한 상승 무시, departments anon/user/admin 범위, profiles 컬럼 권한 |
| `audit_admin.test.sql` | `20261214000200_audit_admin.sql` | admin_update_profile 허용/거부·감사 로그, record_login, audit_logs 직접 쓰기 거부·변경 금지 |
| `projects.test.sql` | `20261214000300_projects.sql` | AC-08(A→B 조회 0건·수정 0행·B 명의 생성 거부), AC-02(pending 생성 거부), admin 읽기 전용 |
| `artifacts.test.sql` | `20261214000400_artifacts.sql` | artifacts 제약·직접 쓰기 거부(관리자 포함)·RLS(타인·삭제 작업 0건), `project_step_states` 상태·잠금 사유·not_found·forbidden, 재계산(draft/analyzed/judged/prd_final/closed), 승인만 바뀌면 updated_at 유지, stale 계산 |
| `llm_settings.test.sql` | `20261214000600_llm_settings.sql` | AC-13(테이블 직접 접근 anon·일반·관리자 42501), 관리자 RPC 허용·거부(일반·pending·정지 관리자 forbidden), 입력 검증 토큰, key_masked만 응답·키 원문 없음, 활성 1개·멱등·활성 삭제 거부, 공지(anon 포함), 서비스 RPC 권한·복호화·10초 간격·결과 기록, 키 교체(옛 Vault 비밀 삭제·last_test 초기화), 삭제(Vault 비밀 삭제), 감사 행위·detail 에 키 없음 |
| `project_limits.test.sql` | `20261214000700_project_limits.sql` | 1분 30건(31번째·복제 거부, 소프트 삭제 포함 집계, 다른 사용자 무관), 삭제되지 않은 작업 200개(201번째·복제 거부, 소프트 삭제 뒤 허용, 서비스 권한도 적용), 트리거 함수 권한 |
| `workspace_rpc.test.sql` | `20261214000500_workspace_rpc.sql` | `save_input` 검증·버전 규칙, `approve_artifact` 검사 순서(invalid_stage·not_latest·stage_locked·stale)·멱등, `duplicate_project`, 소프트 삭제 가드(now() 강제·되살리기 금지·감사 1건), 함수 권한·search_path |
| `documents.test.sql` | `20261214001300_documents.sql` | documents 권한 단정(service_role 4동작 false), RLS(타인·삭제 문서·admin), `agent_add_document` 형식·한도(6번째·합계 100,001자)·타인 작업·authenticated 42501, doc_ids 서버 관리(save_input), `delete_document`, 분석 뒤 문서 추가 -> input 새 version·stale, 복사본 doc_ids [] |
| `approval_assessment.test.sql` | `20261214001400_approval_assessment.sql` | `approve_assessment` 거부(사유·형식·run_in_progress·타인·already_approved)·조정(새 version 승인·adjustment·report_md·closed/D·STEP 4 grade_not_eligible·prd stage_locked)·조정 없음, 승인 ①②③ run completed + approval 로그(사유 원문 없음), 완화 회귀(service_role approval 위조·종료 run 일반 로그·직접 전이 거부) |

각 파일은 `begin; ... rollback;` 한 트랜잭션이다. 고정 UUID와 `pgtap-*@example.test` 이메일로 임시 데이터를 만들고 끝에서 되돌린다.

## 실행 방법

### A. 로컬 (Docker 필요 — 현재 환경에서는 불가)

```
supabase start
supabase test db
```

### B. 클라우드 SQL Editor (수동)

1. Dashboard → Database → Extensions 에서 `pgtap` 활성화가 필요할 수 있다. (파일 안의 `create extension if not exists pgtap with schema extensions;` 가 트랜잭션 안에서 만들고 롤백하므로 보통은 불필요)
2. SQL Editor 새 쿼리에 테스트 파일 전체를 붙여 넣는다.
3. 파일 끝의 두 줄 `select * from finish();` / `rollback;` 을 지우고 `supabase/scripts/pgtap_sql_editor_report.sql` 내용을 붙여 넣는다.
4. 실행하면 `[pgTAP] total=N failed=M ...` 오류 메시지로 결과가 나온다. 이 오류로 전체가 롤백된다. `failed=0` 이면 통과.

마이그레이션이 모두 적용된 뒤에 실행한다(M2 파일은 5개 모두 필요).

## 상태

2026-12-14 작성. **미실행** (Docker·클라우드 프로젝트 없음). M1-T5에서 SQL Editor로 실행하고 결과를 `_workspace/M1/02_backend-dev_changes.md`에 기록한다.

2026-12-14 M2-T1·T2: `artifacts.test.sql`, `workspace_rpc.test.sql` 추가. **미실행**(Docker 없음, SQL Editor 수동 실행은 선택).

2026-12-14 M3a-T1·T2: `llm_settings.test.sql`, `project_limits.test.sql` 추가. **미실행**(Docker 없음, SQL Editor 수동 실행은 선택). `llm_settings.test.sql`은 Vault 확장이 있는 DB가 필요하고, 트랜잭션 안에서 기존 활성 설정을 잠시 해제했다가 rollback으로 되돌린다.

2026-12-15 M3b-2 T20·T21: `documents.test.sql`, `approval_assessment.test.sql` 추가. **미실행**(Docker 없음). `approval_assessment.test.sql`은 Vault 확장이 필요하고 기존 활성 설정을 트랜잭션 안에서만 해제한다.
