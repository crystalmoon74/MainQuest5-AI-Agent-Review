-- =============================================================================
-- 테스트 계정·데이터 정리 (클라우드 SQL Editor, 개발·운영 공용 프로젝트이므로 M6 배포 전 필수 — 작업표 C2)
--
-- auth.users 를 지우면 profiles, projects, artifacts 가 cascade 로 함께 삭제된다.
-- audit_logs 는 변경 금지 트리거 때문에 지워지지 않고 남는다(의도된 동작, actor_id 만 고아가 됨).
-- 먼저 1) 미리보기로 대상을 확인한 뒤 2) 삭제 블록의 주석을 풀어 실행한다.
-- 패턴은 .env 의 TEST_EMAIL_PREFIX / TEST_EMAIL_DOMAIN 과 맞춘다.
-- =============================================================================

-- 0) 관리자 권한을 가진 모든 계정 확인 (SEC-F-01: 테스트 계정 정리 후에도 남는 관리자가 의도한 사람인지 본다)
select p.user_id, p.email, p.role, p.status, p.updated_at
from public.profiles p
where p.role = 'admin'
order by p.status, p.email;

-- 1) 미리보기 (mq5test-% 는 rls_check 계정, local-% 는 로컬 전용 seed.sql 계정 — 클라우드에 있으면 안 된다, SEC-F-07)
select u.id, u.email, p.role, p.status,
       (select count(*) from public.projects pr where pr.owner_id = u.id) as projects
from auth.users u
left join public.profiles p on p.user_id = u.id
where lower(u.email) like 'mq5test-%@example.test'
   or lower(u.email) like 'local-%@example.test'
order by u.email;

-- 2) 삭제 (확인 후 주석 해제)
-- delete from auth.users
-- where lower(email) like 'mq5test-%@example.test'
--    or lower(email) like 'local-%@example.test';

-- -----------------------------------------------------------------------------
-- M2 추가: 작업·단계 결과(artifacts) 미리보기 (M2-T3, 작업표 C9)
--   - [M2 fixture] 작업: m2_fixture_artifacts.sql 이 만든 승인 테스트 작업
--   - [rls_check] 작업: rls_check.mjs check 가 실행마다 만드는 작업(복제·소프트 삭제 포함)
--   테스트 계정을 2) 로 지우면 이 작업들과 artifacts 도 cascade 로 지워진다.
--   소프트 삭제 감사 로그(project.delete)는 audit_logs 변경 금지 때문에 남는다(의도된 동작).
-- -----------------------------------------------------------------------------

-- 3) 테스트 계정 소유 작업 요약 (종류별 개수, 삭제 표시 수, artifacts 수)
select u.email,
       case when pr.task_name like '[M2 fixture]%' then 'M2 fixture'
            when pr.task_name like '[rls_check]%'  then 'rls_check'
            else '기타' end                                        as kind,
       count(distinct pr.id)                                       as projects,
       count(distinct pr.id) filter (where pr.deleted_at is not null) as soft_deleted,
       count(a.id)                                                 as artifacts,
       count(a.id) filter (where a.approved_at is not null)        as approved_artifacts
  from auth.users u
  join public.projects pr on pr.owner_id = u.id
  left join public.artifacts a on a.project_id = pr.id
 where lower(u.email) like 'mq5test-%@example.test'
    or lower(u.email) like 'local-%@example.test'
 group by 1, 2
 order by 1, 2;

-- 4) 테스트 계정이 아닌데 fixture 이름을 가진 작업 (있으면 안 됨 — 있으면 원인 확인)
select pr.id, pr.owner_id, pr.task_name, pr.created_at
  from public.projects pr
  join auth.users u on u.id = pr.owner_id
 where pr.task_name like '[M2 fixture]%'
   and lower(u.email) not like 'mq5test-%@example.test';

-- 5) (선택) 계정은 남기고 M2 fixture·rls_check 작업만 하드 삭제 (artifacts cascade). 확인 후 주석 해제.
--    소프트 삭제 가드 트리거는 update 에만 걸려 있으므로 delete 는 막지 않는다.
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and (pr.task_name like '[M2 fixture]%' or pr.task_name like '[rls_check]%');

-- -----------------------------------------------------------------------------
-- M3a 추가: 테스트 LLM 설정·Vault 비밀, limits 작업 (M3a-T4)
--   - [rls_check M3a] : rls_check.mjs check 가 만들고 끝에 지우는 가짜 키 설정(남았다면 중단된 실행)
--   - [M3a QA]        : QA(T12)가 만드는 가짜 키 설정
--   - [sec-review M3a]: 보안 검토(T13)가 만드는 가짜 키 설정
--   - [rls_check limits] : rls_check.mjs limits 가 계정 B 로 만든 작업(소프트 삭제됨)
-- 실제 설정(사용자 키)은 대상이 아니다. 활성 설정은 지우지 않는다(먼저 실제 설정을 활성으로).
-- SQL 로 llm_settings 를 지워도 감사 트리거가 llm_setting.delete 를 남긴다(actor_id = null).
-- -----------------------------------------------------------------------------

-- 6) 테스트 LLM 설정 미리보기 (키 값은 나오지 않는다)
select s.id, s.name, s.provider, s.tier, s.is_active, s.created_at,
       (s.key_secret_id is not null and exists (select 1 from vault.secrets vs where vs.id = s.key_secret_id)) as has_vault_secret
  from public.llm_settings s
 where s.name like '[rls_check M3a]%' or s.name like '[M3a QA]%' or s.name like '[sec-review M3a]%'
 order by s.created_at;

-- 7) 고아 Vault 비밀 미리보기 (이름이 llm_setting_ 인데 어떤 설정도 가리키지 않음)
select vs.id, vs.name, vs.created_at
  from vault.secrets vs
 where vs.name like 'llm\_setting\_%'
   and not exists (select 1 from public.llm_settings s where s.key_secret_id = vs.id)
 order by vs.created_at;

-- 8) (확인 후 주석 해제) 비활성 테스트 설정과 그 Vault 비밀 삭제, 고아 Vault 비밀 삭제
-- with doomed as (
--   delete from public.llm_settings s
--    where (s.name like '[rls_check M3a]%' or s.name like '[M3a QA]%' or s.name like '[sec-review M3a]%')
--      and not s.is_active
--   returning s.key_secret_id
-- )
-- delete from vault.secrets vs using doomed d where vs.id = d.key_secret_id;
-- delete from vault.secrets vs
--  where vs.name like 'llm\_setting\_%'
--    and not exists (select 1 from public.llm_settings s where s.key_secret_id = vs.id);

-- 9) limits 작업 미리보기 (계정 B, 소프트 삭제 여부)
select u.email, count(*) as projects, count(*) filter (where pr.deleted_at is not null) as soft_deleted,
       min(pr.created_at) as first_at, max(pr.created_at) as last_at
  from public.projects pr
  join auth.users u on u.id = pr.owner_id
 where pr.task_name like '[rls_check limits]%'
 group by u.email;

-- 10) (확인 후 주석 해제) limits 작업 하드 삭제 (테스트 계정 소유만)
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and pr.task_name like '[rls_check limits]%';

-- -----------------------------------------------------------------------------
-- M3b-1 추가: 실행(runs·run_logs)·한도 카운터(llm_usage)·테스트 LLM 설정 (M3b-T9)
--   - [rls_check M3b] : rls_check.mjs check/limits/agent 가 만드는 작업(끝에 소프트 삭제)과 가짜 키 설정(끝에 삭제)
--   - [M3b AC-10] 잘못된 모델 : 사용자가 관리자 화면에서 만든 AC-10 설정(U7). 삭제 여부는 M3b 종료 때 사용자가 정한다(U20)
--   - [M3b QA] / [sec-review M3b] : QA·보안 검토가 만드는 설정·작업(이름 규칙을 따른 경우)
--   runs·run_logs 는 작업(projects)을 하드 삭제하면 cascade 로 지워진다. 테스트 계정을 2) 로 지우면 모두 지워진다.
--   llm_usage 는 날짜별 카운터다. 하루가 지나면 판정에 쓰이지 않으므로 지우지 않아도 된다(분 단위 행은 자동 정리).
-- -----------------------------------------------------------------------------

-- 11) 테스트 계정의 실행 요약 (상태·오류 코드별)
select u.email, r.stage, r.status, coalesce(r.error_code, '-') as error_code, count(*) as runs,
       min(r.started_at) as first_at, max(r.started_at) as last_at
  from public.runs r
  join auth.users u on u.id = r.owner_id
 where lower(u.email) like 'mq5test-%@example.test'
 group by 1, 2, 3, 4
 order by 1, 2, 3, 4;

-- 12) 아직 running 인 실행(180초 넘게 heartbeat 없음 = 함수가 죽음, 다음 시작 때 abandoned 로 정리됨)
select r.id, r.project_id, r.stage, r.heartbeat_at, now() - r.heartbeat_at as since_heartbeat
  from public.runs r
 where r.status = 'running'
 order by r.heartbeat_at;

-- 13) M3b 테스트 LLM 설정 미리보기 (키 값은 나오지 않는다)
select s.id, s.name, s.model, s.tier, s.is_active, s.created_at
  from public.llm_settings s
 where s.name like '[rls_check M3b]%' or s.name like '[M3b AC-10]%' or s.name like '[M3b QA]%' or s.name like '[sec-review M3b]%'
 order by s.created_at;

-- 14) 오늘(서울) 한도 카운터 — 테스트 계정 사용자별 사용량
select u.email, lu.kind, lu.count, lu.updated_at
  from public.llm_usage lu
  join auth.users u on u.id = lu.subject
 where lu.scope = 'user' and lu.day = (now() at time zone 'Asia/Seoul')::date
   and lower(u.email) like 'mq5test-%@example.test'
 order by u.email;

-- 15) (확인 후 주석 해제) M3b 테스트 작업 하드 삭제(runs·run_logs·artifacts cascade) — 테스트 계정 소유만
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and pr.task_name like '[rls_check M3b]%';

-- 16) (확인 후 주석 해제) 비활성 [rls_check M3b] 설정 삭제 — Vault 비밀은 F-20 트리거가 함께 지운다.
--     [M3b AC-10] 설정은 사용자가 결정(U20)한 뒤 같은 방식으로 이름을 바꿔 실행한다.
-- delete from public.llm_settings s
--  where s.name like '[rls_check M3b]%' and not s.is_active;

-- -----------------------------------------------------------------------------
-- M3b-2 추가: 참고문서(documents)·판정/PRD fixture (M3b-T23)
--   - [M3b-2 fixture] : m3b2_fixture_assessment.sql 이 만든 작업(D·A 판정, XSS PRD)
--   - [rls_check M3b2] : rls_check.mjs check 의 M3b-2 단계가 만드는 작업(끝에 소프트 삭제)
--   documents 는 작업(projects)을 하드 삭제하면 cascade 로 지워진다(소프트 삭제만으로는 남는다).
--   delete_document 로 지운 문서는 masked_text = '' 이고 행만 남는다.
-- -----------------------------------------------------------------------------

-- 17) 테스트 계정 문서 요약 (살아 있음·삭제됨, 글자 수 합계) — 본문은 출력하지 않는다
select u.email, count(*) as docs, count(*) filter (where d.deleted_at is not null) as deleted,
       coalesce(sum(d.chars) filter (where d.deleted_at is null), 0) as live_chars,
       count(*) filter (where d.deleted_at is not null and d.masked_text <> '') as deleted_with_text  -- 0 이어야 함
  from public.documents d
  join auth.users u on u.id = d.owner_id
 where lower(u.email) like 'mq5test-%@example.test'
 group by u.email
 order by u.email;

-- 18) M3b-2 fixture·rls_check 작업 미리보기 (최신 판정 등급·승인 여부, 소프트 삭제)
select u.email, pr.task_name, pr.status, pr.grade, pr.deleted_at is not null as deleted,
       (select a.payload ->> 'grade' from public.artifacts a where a.project_id = pr.id and a.stage = 'assessment' order by a.version desc limit 1) as latest_grade,
       (select count(*) from public.documents d where d.project_id = pr.id) as docs,
       pr.created_at
  from public.projects pr
  join auth.users u on u.id = pr.owner_id
 where (pr.task_name like '[M3b-2 fixture]%' or pr.task_name like '[rls_check M3b2]%')
 order by pr.created_at;

-- 19) 테스트 계정이 아닌데 M3b-2 fixture 이름을 가진 작업 (있으면 안 됨)
select pr.id, pr.owner_id, pr.task_name, pr.created_at
  from public.projects pr
  join auth.users u on u.id = pr.owner_id
 where pr.task_name like '[M3b-2 fixture]%'
   and lower(u.email) not like 'mq5test-%@example.test';

-- 20) (확인 후 주석 해제) M3b-2 fixture·rls_check M3b2 작업 하드 삭제(documents·runs·artifacts cascade) — 테스트 계정 소유만
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and (pr.task_name like '[M3b-2 fixture]%' or pr.task_name like '[rls_check M3b2]%');

-- 21) 보안 검토 [SEC] M3b-2 작업 미리보기 (SEC-F-24 수정 전 원문 파일명 행 포함) — 파일명·본문은 출력하지 않는다
select pr.task_name, pr.deleted_at is not null as soft_deleted,
       (select count(*) from public.documents d where d.project_id = pr.id) as docs
  from public.projects pr
  join auth.users u on u.id = pr.owner_id
 where lower(u.email) like 'mq5test-%@example.test'
   and pr.task_name like '[SEC] M3b-2%'
 order by pr.created_at;

-- 22) (확인 후 주석 해제) [SEC] M3b-2 작업 하드 삭제(documents·runs·artifacts cascade) — 테스트 계정 소유만 (오케스트레이터 추가)
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and pr.task_name like '[SEC] M3b-2%';

-- ===== M4 (backend-dev M4-T4) =====
-- 대상: rls_check admin-users 의 일회용 계정({prefix}-m4u-<무작위8>@example.test), 부서 '[rls_check M4] 부서 …',
--       QA·보안 검토가 만든 '[M4 QA] …'·'[SEC] M4 …' 부서·작업, '[rls_check M4] …' 작업, AC-14 설정.
-- 순서: 23) 미리보기 -> 24) 계정 삭제 -> 25) 부서 미리보기 -> 26) 부서 삭제 -> 27) 작업 하드 삭제 -> 28) AC-14 설정 미리보기.
-- 계정 삭제는 auth.users 에서 지우며 profiles·projects·runs·documents 가 cascade 로 함께 지워진다(audit_logs 는 남음, FK 없음).

-- 23) 일회용 M4 계정 미리보기 (admin 이 남아 있으면 안 됨 — rls_check admin-users 의 finally 가 강등·정지)
select p.email, p.name, p.role, p.status, p.created_at,
       (select count(*) from public.projects pr where pr.owner_id = p.user_id) as projects
  from public.profiles p
 where lower(p.email) like 'mq5test-m4u-%@example.test'
 order by p.created_at;

-- 24) (확인 후 주석 해제) 일회용 M4 계정 삭제 — 이메일 패턴이 정확히 일회용 계정일 때만
-- delete from auth.users u
--  where lower(u.email) like 'mq5test-m4u-%@example.test';

-- 25) M4 테스트 부서 미리보기 (참조: 소속 프로필 수. 0 이어야 26 에서 지워진다)
select d.name, d.active, d.created_at,
       (select count(*) from public.profiles p where p.department_id = d.id) as members
  from public.departments d
 where d.name like '[rls_check M4]%' or d.name like '[M4 QA]%' or d.name like '[SEC] M4%'
 order by d.created_at;

-- 26) (확인 후 주석 해제, 24 다음) 소속이 없는 M4 테스트 부서 삭제 — 소속 프로필이 남아 있으면 건너뜀(FK)
-- delete from public.departments d
--  where (d.name like '[rls_check M4]%' or d.name like '[M4 QA]%' or d.name like '[SEC] M4%')
--    and not exists (select 1 from public.profiles p where p.department_id = d.id);

-- 27) (확인 후 주석 해제) M4 테스트 작업 하드 삭제(documents·runs·artifacts cascade) — 테스트 계정 소유만
--     (rls_check check 의 M4 구간·ac14 는 소프트 삭제만 한다. 관리자 본인 작업 '[rls_check M4] 관리자 본인 …' 포함)
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and (pr.task_name like '[rls_check M4]%' or pr.task_name like '[M4 QA]%' or pr.task_name like '[SEC] M4%');

-- 28) AC-14 설정 미리보기 (비활성이어야 함). 삭제는 관리자 화면에서 한다(Vault 비밀은 F-20 트리거가 함께 지움).
select s.name, s.provider, s.model, s.stage_models, s.is_active, s.last_test_ok, s.last_test_at
  from public.llm_settings s
 where s.name ilike '%AC-14%'
 order by s.created_at;

-- ===== M5 (prompt-engineer M5 평가 러너) =====
-- 대상: eval/run_eval.mjs 가 테스트 계정(A·B)으로 만든 '[M5 eval] …' 작업(분석·판정·PRD 결과, documents·runs·run_logs).
--   러너는 작업을 지우지 않는다(실패 분석·결과 파일의 project_id·run_id 확인용). 평가 결과(docs/evaluation.md)를 확정한 뒤 정리한다.
--   S2 는 'M4 AC-14' 설정을 잠깐 활성으로 바꿨다 되돌린다 — 설정 자체는 만들거나 지우지 않는다(28 참고).

-- 29) M5 평가 작업 미리보기 (최신 판정 등급·문서 수·실행 수, 본문은 출력하지 않는다)
select u.email, pr.task_name, pr.status, pr.grade, pr.deleted_at is not null as deleted,
       (select a.payload ->> 'grade' from public.artifacts a where a.project_id = pr.id and a.stage = 'assessment' order by a.version desc limit 1) as latest_grade,
       (select count(*) from public.documents d where d.project_id = pr.id) as docs,
       (select count(*) from public.runs r where r.project_id = pr.id) as runs,
       pr.created_at
  from public.projects pr
  join auth.users u on u.id = pr.owner_id
 where pr.task_name like '[M5 eval]%'
 order by pr.created_at;

-- 30) (확인 후 주석 해제) M5 평가 작업 하드 삭제(documents·runs·run_logs·artifacts cascade) — 테스트 계정 소유만
-- delete from public.projects pr
--  using auth.users u
--  where u.id = pr.owner_id
--    and lower(u.email) like 'mq5test-%@example.test'
--    and pr.task_name like '[M5 eval]%';
