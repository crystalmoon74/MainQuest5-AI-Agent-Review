-- =============================================================================
-- 첫 관리자 부트스트랩 (클라우드, 작업표 C7)
--
-- 순서: 1) 앱(또는 rls_check.mjs)으로 정상 가입 -> profiles 가 pending/user 로 생김
--       2) 아래 v_email 을 그 계정 이메일로 바꾼다
--       3) Supabase Dashboard -> SQL Editor 에서 실행 (서비스 권한)
-- 이 SQL 은 RPC 로 노출하지 않는다. 이후 승인·역할 변경은 관리자 화면(사용자 관리) 또는 admin_update_profile() 로 한다.
-- M4(20261214001500) 적용 뒤 사용: 감사 로그는 profiles 트리거가 profile.update (actor_id = null, via = sql_editor,
--   reason) 으로 남긴다. M4 이전의 profile.bootstrap_admin 직접 기록은 없앴다(이중 기록 방지).
-- =============================================================================
do $$
declare
  v_email  text := 'admin@example.com';   -- <- 관리자 계정 이메일로 바꾼다
  v_uid    uuid;
  v_before jsonb;
begin
  if v_email is null or v_email like '<%' then
    raise exception 'v_email 자리표시자를 실제 관리자 이메일로 바꾼 뒤 실행하세요';
  end if;
  -- 20261214001500 적용 뒤 사용: 감사 행은 profiles 트리거가 profile.update(via sql_editor, reason)로 남긴다(직접 insert 하지 않음)
  if to_regprocedure('public.profiles_audit_after_update()') is null then
    raise exception '20261214001500_audit_triggers.sql 을 먼저 적용하세요 (감사 트리거 없음)';
  end if;
  perform set_config('app.audit_reason', 'bootstrap_admin: 첫 관리자 지정', true);

  select p.user_id, jsonb_build_object('role', p.role, 'status', p.status)
    into v_uid, v_before
    from public.profiles p
   where lower(p.email) = lower(btrim(v_email));

  if v_uid is null then
    raise exception '해당 이메일의 profiles 행이 없습니다. 먼저 앱에서 가입하세요: %', v_email;
  end if;

  update public.profiles
     set role = 'admin', status = 'active'
   where user_id = v_uid;
end;
$$;

select user_id, email, role, status, updated_at
from public.profiles
where role = 'admin'
order by updated_at desc;
