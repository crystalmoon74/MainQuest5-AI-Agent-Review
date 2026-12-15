-- =============================================================================
-- M4 로그인 감사 되돌리기 (클라우드 SQL Editor, 문제가 생겼을 때만 — C2)
--
-- 20261214001500 의 auth.sessions 트리거(mq5_audit_login_on_session)를 빼고, M1(20261214000200)의
-- record_login() 을 그대로 되살린다(본인 1건, 60초 이내 반복 호출은 기록 안 함). 프런트는 로그인 뒤
-- record_login 을 계속 호출하므로 로그인 감사는 끊기지 않는다(호출 경로 기록으로 돌아감).
-- 언제 쓰나: 로그인 오류·지연이 이 트리거 때문으로 보일 때, Auth 업그레이드로 auth.sessions 가 바뀌었을 때.
--   트리거 함수는 오류를 삼켜 로그인을 막지 않게 만들었지만(경고 'mq5_login_audit_failed'), 확신이 없으면 이 파일로 뺀다.
-- 영향: profiles·departments 감사 트리거(#64·#65)와 관리자 열람(1600)은 그대로 둔다.
--   rls_check F06-01(세션 트리거 기록)은 실패, F06-02(record_login no-op)는 "기록 +1" 로 바뀐다 — 되돌린 상태에서는 정상.
-- 다시 켜려면 20261214001500_audit_triggers.sql 을 파일 전체 다시 실행한다(멱등).
-- SQL Editor 는 파일 전체를 한 트랜잭션으로 실행하므로 중간 실패 시 아무것도 바뀌지 않는다.
-- =============================================================================
drop trigger if exists mq5_audit_login_on_session on auth.sessions;
drop function if exists public.audit_auth_session_created();

create or replace function public.record_login()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_status text;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.audit_logs a
    where a.actor_id = v_uid
      and a.action = 'auth.login'
      and a.at > now() - interval '60 seconds'
  ) then
    return;
  end if;

  select p.status into v_status
  from public.profiles p
  where p.user_id = v_uid;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_uid, 'auth.login', v_uid::text, jsonb_build_object('status', v_status));
end;
$$;

revoke execute on function public.record_login() from public, anon, authenticated;
grant  execute on function public.record_login() to authenticated;

notify pgrst, 'reload schema';

-- 확인: 트리거 0, 함수 없음, record_login 권한(authenticated true, anon false)
select
  (select count(*)::int from pg_trigger t
    where t.tgrelid = to_regclass('auth.sessions') and t.tgname = 'mq5_audit_login_on_session') as login_trigger, -- 0
  to_regprocedure('public.audit_auth_session_created()') is null                                as fn_dropped,    -- true
  has_function_privilege('authenticated', 'public.record_login()', 'execute')                     as auth_exec,     -- true
  has_function_privilege('anon', 'public.record_login()', 'execute')                              as anon_exec;     -- false
