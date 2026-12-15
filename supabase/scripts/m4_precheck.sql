-- =============================================================================
-- M4 사전 점검 (클라우드 SQL Editor, 읽기만 — U1·U18). 20261214001500 적용 전에 실행해 결과 1행을 보고한다.
--
-- SQL Editor 는 마지막 문장의 결과만 보여 주므로 모든 값을 한 행으로 모았다. 기대값은 오른쪽 주석.
--   sessions_exists ~ login_trigger_free : 1500 의 auth.sessions 로그인 감사 트리거(C2)를 걸 수 있는지.
--     can_trigger_sessions 가 false 이면 1500 을 적용하지 말고 보고한다(트리거 생성이 42501 로 실패하고 1500 전체가 롤백됨).
--     sessions_cols 가 3 이 아니면 Auth 스키마가 바뀐 것이다(1500 트리거가 new.user_id·new.aal 을 읽음).
--   svc_sel ~ svc_appr2 : M3b-2 의 U18 권한 확인(1300·1400 끝 주석과 같은 쿼리). 아직 보고되지 않은 항목.
--   admin_select_policies : 관리자 분기가 남은 업무 테이블 select 정책 수. 1600 전 5, 1600 후 0.
--   applied_1500 / applied_1600 : 이미 적용했는지(다시 적용해도 되지만 순서 확인용).
-- =============================================================================
select
  to_regclass('auth.sessions') is not null                                                         as sessions_exists,      -- true
  (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = to_regclass('auth.sessions'))  as sessions_owner,       -- 참고(보통 supabase_auth_admin)
  current_user                                                                                     as run_as,               -- 참고(보통 postgres)
  has_table_privilege(current_user, to_regclass('auth.sessions')::oid, 'TRIGGER')                  as can_trigger_sessions, -- true
  (select count(*)::int from pg_attribute a
    where a.attrelid = to_regclass('auth.sessions') and a.attnum > 0 and not a.attisdropped
      and a.attname in ('id', 'user_id', 'aal'))                                                   as sessions_cols,        -- 3
  (select coalesce(string_agg(t.tgname, ', ' order by t.tgname), '(없음)') from pg_trigger t
    where t.tgrelid = to_regclass('auth.sessions') and not t.tgisinternal)                         as sessions_triggers,    -- 참고: 1500 전 (없음), 후 mq5_audit_login_on_session
  not exists (select 1 from pg_trigger t
               where t.tgrelid = to_regclass('auth.sessions') and not t.tgisinternal
                 and t.tgname <> 'mq5_audit_login_on_session')                                     as login_trigger_free,   -- true (다른 사용자 트리거가 있으면 보고)
  (select coalesce(string_agg(t.tgname, ', ' order by t.tgname), '(없음)') from pg_trigger t
    where t.tgrelid = to_regclass('auth.users') and not t.tgisinternal)                            as users_triggers,       -- 참고: 기존 2개(M1 가입 처리), 1500 은 바꾸지 않음
  has_function_privilege(current_user, 'pg_catalog.set_config(text,text,boolean)', 'execute')      as can_set_config,       -- true (스크립트 사유 app.audit_reason)
  -- U18 (1300)
  has_table_privilege('service_role', 'public.documents', 'select')                                as svc_sel,              -- false
  has_table_privilege('service_role', 'public.documents', 'insert')                                as svc_ins,              -- false
  has_table_privilege('service_role', 'public.documents', 'update')                                as svc_upd,              -- false
  has_table_privilege('service_role', 'public.documents', 'delete')                                as svc_del,              -- false
  has_function_privilege('authenticated', 'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute') as auth_add, -- false
  has_function_privilege('service_role',  'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute') as svc_add,  -- true
  -- U18 (1400)
  has_function_privilege('service_role', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute') as svc_appr2,       -- false
  -- M4 적용 상태
  (select count(*)::int from pg_policies
    where schemaname = 'public' and cmd = 'SELECT'
      and tablename in ('projects', 'artifacts', 'runs', 'run_logs', 'documents')
      and qual like '%is_admin%')                                                                  as admin_select_policies, -- 1600 전 5, 후 0
  to_regprocedure('public.profiles_audit_after_update()') is not null                              as applied_1500,         -- 1500 전 false
  to_regprocedure('public.admin_ops_summary(integer)') is not null                                 as applied_1600,         -- 1600 전 false
  (select count(*)::int from public.profiles where role = 'admin' and status = 'active')            as active_admins;        -- 참고(테스트 관리자가 정지돼 있으면 실제 관리자 수)
