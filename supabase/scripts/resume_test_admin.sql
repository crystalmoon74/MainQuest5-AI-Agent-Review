-- =============================================================================
-- 테스트 관리자 재활성화 (클라우드 SQL Editor, 검증 직전에만 실행 — SEC-F-01)
--
-- 순서: 이 파일 -> node supabase/tests/rest/rls_check.mjs check -> supabase/scripts/suspend_test_admin.sql
-- 검증이 끝나면 반드시 suspend_test_admin.sql 로 다시 정지한다. 켜 둔 채로 두지 않는다.
-- role = 'admin' 인 테스트 관리자만 active 로 바꾼다(다른 role 이면 activate_test_users.sql 을 먼저 실행).
-- 이메일은 .env.example 기본값(TEST_EMAIL_PREFIX=mq5test, TEST_EMAIL_DOMAIN=example.test) 기준이다.
-- M4(20261214001500) 적용 뒤 사용: 감사 로그는 profiles 트리거가 profile.update (actor_id = null, via = sql_editor,
--   reason) 으로 남긴다. M4 이전의 profile.resume_test_admin 직접 기록은 없앴다(이중 기록 방지).
-- =============================================================================
do $$
declare
  v_email text := 'mq5test-admin@example.test';   -- .env 의 {TEST_EMAIL_PREFIX}-admin@{TEST_EMAIL_DOMAIN}
  r       record;
  n       int := 0;
begin
  -- 20261214001500 적용 뒤 사용: 감사 행은 profiles 트리거가 profile.update(via sql_editor, reason)로 남긴다(직접 insert 하지 않음)
  if to_regprocedure('public.profiles_audit_after_update()') is null then
    raise exception '20261214001500_audit_triggers.sql 을 먼저 적용하세요 (감사 트리거 없음)';
  end if;
  perform set_config('app.audit_reason', 'rls_check 검증 직전 재활성화 (끝나면 suspend_test_admin.sql)', true);
  for r in
    select p.user_id, p.role, p.status
      from public.profiles p
     where lower(p.email) = lower(btrim(v_email))
  loop
    n := n + 1;
    if r.role <> 'admin' then
      raise exception '테스트 관리자 role 이 admin 이 아닙니다(%). activate_test_users.sql 을 먼저 실행하세요.', r.role;
    end if;
    if r.status = 'active' then
      raise notice '이미 active 입니다: %', v_email;
      continue;
    end if;

    update public.profiles set status = 'active' where user_id = r.user_id;
  end loop;

  if n = 0 then
    raise exception '테스트 관리자 프로필이 없습니다: % (v_email 을 .env 값에 맞추세요)', v_email;
  end if;
end;
$$;

select email, role, status, updated_at
from public.profiles
where lower(email) like 'mq5test-%' or role = 'admin'
order by role, email;
