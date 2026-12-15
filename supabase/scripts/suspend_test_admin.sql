-- =============================================================================
-- 테스트 관리자 정지 (클라우드 SQL Editor, SEC-F-01 조치)
--
-- 개발·운영을 한 프로젝트로 쓰므로 테스트 관리자는 검증할 때만 admin/active 로 둔다.
-- rls_check.mjs check 가 끝나면 바로 이 SQL 을 실행해 status = 'suspended' 로 되돌린다.
--   - is_admin() 은 status = 'active' 인 admin 만 true 를 돌려주므로, 정지된 테스트 관리자는
--     비밀번호가 새더라도 다른 사용자의 프로필·작업·감사 로그를 읽지 못한다.
--   - role 은 'admin' 그대로 둔다(resume_test_admin.sql 로 다시 켜기 위함).
-- 다시 검증할 때: supabase/scripts/resume_test_admin.sql -> rls_check.mjs check -> 이 파일.
-- 이메일은 .env.example 기본값(TEST_EMAIL_PREFIX=mq5test, TEST_EMAIL_DOMAIN=example.test) 기준이다.
-- M4(20261214001500) 적용 뒤 사용: 감사 로그는 profiles 트리거가 profile.update (actor_id = null, via = sql_editor,
--   reason) 으로 남긴다. M4 이전의 profile.suspend_test_admin 직접 기록은 없앴다(이중 기록 방지).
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
  perform set_config('app.audit_reason', 'SEC-F-01: 검증하지 않을 때는 테스트 관리자 정지', true);
  for r in
    select p.user_id, p.role, p.status
      from public.profiles p
     where lower(p.email) = lower(btrim(v_email))
  loop
    n := n + 1;
    if r.status = 'suspended' then
      raise notice '이미 suspended 입니다: %', v_email;
      continue;
    end if;

    update public.profiles set status = 'suspended' where user_id = r.user_id;
  end loop;

  if n = 0 then
    raise exception '테스트 관리자 프로필이 없습니다: % (v_email 을 .env 값에 맞추세요)', v_email;
  end if;
end;
$$;

-- 확인: 테스트 관리자는 suspended, 그리고 활성 관리자 전체 목록(테스트 계정 말고 누가 남았는지)
select email, role, status, updated_at
from public.profiles
where lower(email) like 'mq5test-%' or role = 'admin'
order by role, email;
