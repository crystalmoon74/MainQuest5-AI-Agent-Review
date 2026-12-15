-- =============================================================================
-- REST 검증용 테스트 계정 활성화 (클라우드 SQL Editor, 테스트 전용)
--
-- supabase/tests/rest/rls_check.mjs 가 가입시킨 계정 중
--   A, B      -> status = 'active'
--   ADMIN     -> role = 'admin', status = 'active'
--   PENDING   -> 그대로 pending (건드리지 않는다)
-- 아래 이메일은 .env.example 기본값(TEST_EMAIL_PREFIX=mq5test, TEST_EMAIL_DOMAIN=example.test) 기준이다.
-- .env 값을 바꿨다면 rls_check.mjs 가 출력하는 SQL(이메일이 채워진 버전)을 대신 실행한다.
-- M4(20261214001500) 적용 뒤 사용: 감사 로그는 profiles 트리거가 profile.update (actor_id = null, via = sql_editor,
--   reason) 으로 남긴다. M4 이전의 profile.activate_test_user 직접 기록은 없앴다(이중 기록 방지, 계약 #62·#64).
-- M6 배포 전에 supabase/scripts/cleanup_test_data.sql 로 정리한다 (작업표 C2).
-- 검증하지 않을 때는 supabase/scripts/suspend_test_admin.sql 로 테스트 관리자를 정지한다 (SEC-F-01).
-- =============================================================================
do $$
declare
  v_active_emails text[] := array['mq5test-a@example.test', 'mq5test-b@example.test'];
  v_admin_emails  text[] := array['mq5test-admin@example.test'];
  r record;
begin
  -- 20261214001500 적용 뒤 사용: 감사 행은 profiles 트리거가 profile.update(via sql_editor, reason)로 남긴다(직접 insert 하지 않음)
  if to_regprocedure('public.profiles_audit_after_update()') is null then
    raise exception '20261214001500_audit_triggers.sql 을 먼저 적용하세요 (감사 트리거 없음)';
  end if;
  perform set_config('app.audit_reason', 'activate_test_users: rls_check 테스트 계정 활성화', true);
  for r in
    select p.user_id, p.email, p.role, p.status,
           (lower(p.email) = any (select lower(x) from unnest(v_admin_emails) as x)) as make_admin
      from public.profiles p
     where lower(p.email) = any (select lower(x) from unnest(v_active_emails || v_admin_emails) as x)
  loop
    update public.profiles
       set status = 'active',
           role   = case when r.make_admin then 'admin' else role end
     where user_id = r.user_id;
  end loop;
end;
$$;

select email, role, status
from public.profiles
where lower(email) like 'mq5test-%'
order by email;
