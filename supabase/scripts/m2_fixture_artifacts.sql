-- =============================================================================
-- M2 테스트 데이터(fixture): 테스트 계정 A 에 "분석 결과(미승인)"가 있는 작업 N개 생성 — 계약 #25
-- (클라우드 SQL Editor 전용, 서비스 권한. 브라우저·REST 에는 artifacts 쓰기 권한이 없다)
--
-- 용도: AC-04 "승인 ① 전 STEP 3 잠김 -> 승인 후 열림"을 데이터 기반으로 확인한다.
--       분석 결과는 M3 에이전트(서비스 역할)가 쓸 자리이므로 M2 에서는 이 스크립트로 넣는다.
-- 선행: 마이그레이션 20261214000400_artifacts.sql, 20261214000500_workspace_rpc.sql 적용,
--       테스트 계정 A 가 active (rls_check.mjs signup + activate_test_users.sql).
-- 실행: v_email·v_count 를 확인한 뒤 파일 전체 실행. 다시 실행하면 번호를 이어서 새 작업 N개를 더 만든다
--       (승인한 fixture 는 다시 "승인 전" 상태로 쓸 수 없으므로, QA·rls_check 가 더 필요하면 다시 실행).
--       rls_check.mjs check 는 실행할 때마다 승인 전 fixture 1개를 소비한다.
-- 가드: 이메일이 'mq5test-%@example.test' 패턴이 아니거나, 프로필이 없거나, active 가 아니거나,
--       role 이 user 가 아니면 아무것도 만들지 않고 중단한다(실제 사용자·관리자 계정 보호).
--       .env 의 TEST_EMAIL_PREFIX/DOMAIN 을 바꿨더라도 이 가드 패턴은 바꾸지 않는다(계약 #25).
-- 정리: supabase/scripts/cleanup_test_data.sql (M6 배포 전 필수, 작업표 C9)
-- =============================================================================
do $$
declare
  v_email  text := 'mq5test-a@example.test';   -- 테스트 계정 A ({TEST_EMAIL_PREFIX}-a@{TEST_EMAIL_DOMAIN})
  v_count  int  := 3;                          -- 만들 작업 수 (1~10)
  v_uid    uuid;
  v_role   text;
  v_status text;
  v_base   int;
  v_pid    uuid;
  i        int;
begin
  v_email := lower(btrim(coalesce(v_email, '')));

  -- 가드 1: 테스트 이메일 패턴 (와일드카드 문자 자체는 금지)
  if v_email !~ '^mq5test-[a-z0-9._-]+@example\.test$' then
    raise exception '[중단] 테스트 계정 이메일(mq5test-*@example.test)이 아닙니다: %', v_email;
  end if;
  if v_count is null or v_count < 1 or v_count > 10 then
    raise exception '[중단] v_count 는 1~10 이어야 합니다: %', v_count;
  end if;

  -- 가드 2: 프로필·auth.users 이메일 일치, active, role user
  select p.user_id, p.role, p.status
    into v_uid, v_role, v_status
    from public.profiles p
    join auth.users u on u.id = p.user_id
   where lower(p.email) = v_email
     and lower(u.email) = v_email;
  if v_uid is null then
    raise exception '[중단] 테스트 계정 프로필이 없습니다: % (rls_check.mjs signup 먼저)', v_email;
  end if;
  if v_status <> 'active' then
    raise exception '[중단] 테스트 계정이 active 가 아닙니다(%): activate_test_users.sql 먼저', v_status;
  end if;
  if v_role <> 'user' then
    raise exception '[중단] role 이 user 가 아닙니다(%). 관리자 계정에는 fixture 를 넣지 않습니다.', v_role;
  end if;

  -- 번호 이어 붙이기 (삭제된 것 포함해 센다)
  select count(*) into v_base
    from public.projects pr
   where pr.owner_id = v_uid
     and pr.task_name like '[M2 fixture] 승인 테스트 %';

  for i in 1 .. v_count loop
    insert into public.projects (owner_id, task_name)
    values (v_uid, format('[M2 fixture] 승인 테스트 %s', v_base + i))
    returning id into v_pid;

    -- STEP 1 입력 (save_input 이 저장하는 정규화 형태와 같게)
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (
      v_pid, 'input', 1,
      jsonb_build_object(
        'problem', format('[M2 fixture %s] 월말 실적 보고서를 담당자가 3개 시스템에서 수기로 내려받아 엑셀로 합치고 있어 매달 2일이 걸리고 오류가 잦다.', v_base + i),
        'goal',    '보고서 취합을 자동화해 반나절 이내로 줄이고 싶다.',
        'doc_ids', '[]'::jsonb),
      v_uid);

    -- STEP 2 분석 결과 (미승인, 서비스 역할이 쓴 것과 같은 조건: created_by null)
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (
      v_pid, 'analysis', 1,
      jsonb_build_object(
        'fixture',   true,
        'as_is',     jsonb_build_array('3개 시스템에서 월말 실적 파일을 수기로 내려받음', '엑셀에서 수작업으로 병합·검산'),
        'problems',  jsonb_build_array('작업 시간 과다(월 2일)', '수기 병합으로 인한 오류'),
        'goals',     jsonb_build_array('취합 시간 반나절 이내', '병합 오류 0건'),
        'questions', '[]'::jsonb),
      null);
  end loop;

  raise notice '[완료] % 에 fixture 작업 %개 생성 (번호 %~%)', v_email, v_count, v_base + 1, v_base + v_count;
end;
$$;

-- 확인: fixture 작업과 STEP 2·3 상태 (승인 전이면 STEP 2 current, STEP 3 locked/need_approval_1)
select pr.task_name, pr.status, pr.deleted_at is not null as deleted,
       s2.o_state as step2, s3.o_state as step3, s3.o_lock_reason as step3_reason, pr.created_at
  from public.projects pr
  join public.profiles p on p.user_id = pr.owner_id
  left join lateral private.step_states(pr.id) s2 on s2.o_step = 2
  left join lateral private.step_states(pr.id) s3 on s3.o_step = 3
 where lower(p.email) like 'mq5test-%@example.test'
   and pr.task_name like '[M2 fixture]%'
 order by pr.created_at;
