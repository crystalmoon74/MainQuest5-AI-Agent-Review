-- =============================================================================
-- M4-T1  감사 트리거: profiles·departments·로그인(auth.sessions) + admin_update_profile·record_login 재정의
--   트리거  #64 profiles_audit_after_update   (after update on public.profiles)   -> profile.update / profile.self_update
--           #65 departments_audit             (after insert/update on public.departments) -> department.create / department.update
--           #66 mq5_audit_login_on_session    (after insert on auth.sessions)     -> auth.login (실패해도 로그인은 진행)
--   재정의  #62 admin_update_profile(p_user_id, p_status, p_role) — 수동 감사 insert 제거(트리거가 기록). 검사 순서·오류 토큰·반환 동일
--           #67 record_login()                 — 기록하지 않음(no-op). 시그니처·권한·비로그인 오류 동일
-- 근거: PRD v2.5 §5.1 AUTH-04, §5.5 ADM-01·02·05, §12 SEC-08, _workspace/M4/01_planner_tasks.md 판단 2·3, 계약 #62·#64~#67,
--       _workspace/M1/04 SEC-F-06(로그인 감사가 클라이언트 호출에 의존, profiles 역할·상태 변경 트리거 없음), SEC-F-10(본인 부서 변경 기록 없음)
-- 선행: 0100 ~ 1400. U1(supabase/scripts/m4_precheck.sql)에서 auth.sessions 트리거 권한이 true 인지 먼저 확인한다.
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행. 다음에 20261214001600_admin_views.sql.
--       SQL Editor 는 여러 문장을 한 트랜잭션으로 실행하므로, auth.sessions 트리거를 만들 권한이 없으면 파일 전체가 적용되지 않는다.
--       이 파일은 적용 후 수정하지 않는다. 로그인 장애 시 되돌리기는 supabase/scripts/m4_rollback_login_audit.sql.
-- 규칙: 함수는 모두 security definer·search_path = '' 이고 객체를 스키마로 한정한다(트리거 함수 포함 — audit_logs 쓰기 권한 때문).
--       트리거 함수는 EXECUTE 를 public·anon·authenticated·service_role 모두에서 회수한다(트리거로만 실행된다).
--
-- 감사 detail 규칙 (비밀값·업무 내용 없음)
--   profile.update      : {before:{바뀐 칸}, after:{바뀐 칸}, via, reason?}  — role·status 가 바뀌었거나, 본인이 아닌 쪽(RPC·SQL Editor)이 바꿈
--   profile.self_update : {before:{바뀐 칸}, after:{바뀐 칸}, via:'self'}    — 본인이 name·department_id 만 바꿈 (SEC-F-10)
--     대상 칸: role, status, department_id, name. 이름은 값 그대로(관리 메타데이터). email·updated_at·consent_at 은 대상 아님.
--     via: auth.uid() 없음 -> 'sql_editor', auth.uid() = 대상 -> 'self', 그 밖 -> 'rpc'(관리자 RPC 만 타인 행을 바꿀 수 있다)
--     reason: 트랜잭션 로컬 설정 app.audit_reason 이 있으면(운영 스크립트가 set_config 로 넘김) 제어문자를 공백으로 바꿔 200자까지
--     바뀐 칸이 없으면(같은 값으로 update) 기록하지 않는다.
--   department.create   : {before:null, after:{name, active}}
--   department.update   : {before:{바뀐 칸}, after:{바뀐 칸}}  (name·active, 바뀐 칸이 없으면 기록 안 함)
--   auth.login          : {status, aal, via:'session'}  actor = target = user_id. IP·User-Agent 는 개인정보라 넣지 않는다.
--     새 세션 = 새 로그인(비밀번호·복구 링크·가입 직후 자동 로그인). 토큰 갱신은 세션 행을 update 하므로 기록되지 않는다.
--     60초 중복 억제는 없다(세션 생성은 GoTrue 만 하므로 클라이언트가 반복 호출로 기록을 채울 수 없다).
--     로그인 감사가 실패해도 로그인을 막지 않는다: 예외를 삼키고 Postgres 로그에 SQLSTATE 만 담은 경고 1줄.
--   profiles·departments 감사는 실패하면 그 변경 전체가 실패한다(기록 없는 권한 변경이 더 나쁘다).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. 선행 확인
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.audit_logs') is null or to_regclass('public.profiles') is null
     or to_regclass('public.departments') is null then
    raise exception '20261214000100·0200 을 먼저 적용하세요.';
  end if;
  if to_regclass('public.documents') is null then
    raise exception '20261214001300·1400 을 먼저 적용하세요.';
  end if;
  if to_regclass('auth.sessions') is null then
    raise exception 'auth.sessions 테이블이 없습니다. m4_precheck.sql 결과를 확인하고 C2 대안을 결정하세요.';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. #64 profiles 감사 (after update)
-- -----------------------------------------------------------------------------
create or replace function public.profiles_audit_after_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_cols   constant text[] := array['role', 'status', 'department_id', 'name'];
  v_col    text;
  v_old    jsonb := to_jsonb(old);
  v_new    jsonb := to_jsonb(new);
  v_before jsonb := '{}'::jsonb;
  v_after  jsonb := '{}'::jsonb;
  v_via    text;
  v_action text;
  v_reason text;
  v_detail jsonb;
begin
  foreach v_col in array v_cols loop
    if (v_old -> v_col) is distinct from (v_new -> v_col) then
      v_before := v_before || jsonb_build_object(v_col, v_old -> v_col);
      v_after  := v_after  || jsonb_build_object(v_col, v_new -> v_col);
    end if;
  end loop;

  if v_before = '{}'::jsonb then
    return null;
  end if;

  if v_actor is null then
    v_via := 'sql_editor';
  elsif v_actor = new.user_id then
    v_via := 'self';
  else
    v_via := 'rpc';
  end if;

  if v_via = 'self' and not (v_before ? 'role' or v_before ? 'status') then
    v_action := 'profile.self_update';
  else
    v_action := 'profile.update';
  end if;

  v_detail := jsonb_build_object('before', v_before, 'after', v_after, 'via', v_via);

  v_reason := nullif(btrim(coalesce(current_setting('app.audit_reason', true), '')), '');
  if v_reason is not null then
    v_detail := v_detail || jsonb_build_object(
      'reason', left(btrim(regexp_replace(v_reason, '[[:cntrl:]]+', ' ', 'g')), 200));
  end if;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_actor, v_action, new.user_id::text, v_detail);

  return null;
end;
$$;

revoke execute on function public.profiles_audit_after_update() from public, anon, authenticated, service_role;

drop trigger if exists profiles_audit_after_update on public.profiles;
create trigger profiles_audit_after_update
  after update on public.profiles
  for each row execute function public.profiles_audit_after_update();

-- -----------------------------------------------------------------------------
-- 2. #65 departments 감사 (after insert / update) — ADM-02
-- -----------------------------------------------------------------------------
create or replace function public.departments_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_before jsonb := '{}'::jsonb;
  v_after  jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'department.create', new.id::text,
            jsonb_build_object('before', null,
                               'after', jsonb_build_object('name', new.name, 'active', new.active)));
    return null;
  end if;

  if new.name is distinct from old.name then
    v_before := v_before || jsonb_build_object('name', old.name);
    v_after  := v_after  || jsonb_build_object('name', new.name);
  end if;
  if new.active is distinct from old.active then
    v_before := v_before || jsonb_build_object('active', old.active);
    v_after  := v_after  || jsonb_build_object('active', new.active);
  end if;

  if v_before = '{}'::jsonb then
    return null;
  end if;

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_actor, 'department.update', new.id::text,
          jsonb_build_object('before', v_before, 'after', v_after));
  return null;
end;
$$;

revoke execute on function public.departments_audit() from public, anon, authenticated, service_role;

drop trigger if exists departments_audit on public.departments;
create trigger departments_audit
  after insert or update on public.departments
  for each row execute function public.departments_audit();

-- -----------------------------------------------------------------------------
-- 3. #66 로그인 감사 (after insert on auth.sessions) — SEC-F-06 ②
--    GoTrue(supabase_auth_admin)의 세션 insert 안에서 실행된다. 함수 소유자(postgres) 권한으로 audit_logs 에 쓴다.
--    어떤 오류도 밖으로 내보내지 않는다(로그인 우선). 실패는 SQLSTATE 만 담은 경고 1줄(사용자 id·값 없음).
-- -----------------------------------------------------------------------------
create or replace function public.audit_auth_session_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  begin
    select p.status into v_status
      from public.profiles p
     where p.user_id = new.user_id;

    insert into public.audit_logs (actor_id, action, target, detail)
    values (new.user_id, 'auth.login', new.user_id::text,
            jsonb_build_object('status', v_status, 'aal', new.aal::text, 'via', 'session'));
  exception when others then
    raise warning 'mq5_login_audit_failed sqlstate=%', sqlstate;
  end;
  return null;
end;
$$;

revoke execute on function public.audit_auth_session_created() from public, anon, authenticated, service_role;

drop trigger if exists mq5_audit_login_on_session on auth.sessions;
create trigger mq5_audit_login_on_session
  after insert on auth.sessions
  for each row execute function public.audit_auth_session_created();

-- -----------------------------------------------------------------------------
-- 4. #62 admin_update_profile 재정의 — 0200 과 같고 감사 insert 만 뺐다(profiles 트리거가 via:'rpc' 로 기록).
--    차이: 값이 같은 갱신(예: active -> active)은 바뀐 칸이 없어 감사 행이 생기지 않는다(0200 은 남겼다).
-- -----------------------------------------------------------------------------
create or replace function public.admin_update_profile(
  p_user_id uuid,
  p_status  text default null,
  p_role    text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_before public.profiles%rowtype;
  v_after  public.profiles%rowtype;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_user_id is null or (p_status is null and p_role is null) then
    raise exception 'invalid_value' using errcode = '22023';
  end if;
  if p_status is not null and p_status not in ('pending', 'active', 'suspended') then
    raise exception 'invalid_value' using errcode = '22023';
  end if;
  if p_role is not null and p_role not in ('user', 'admin') then
    raise exception 'invalid_value' using errcode = '22023';
  end if;

  if p_user_id = v_actor and p_role is not null then
    raise exception 'cannot_change_own_role' using errcode = '42501';
  end if;
  if p_user_id = v_actor and p_status is not null then
    raise exception 'cannot_change_own_status' using errcode = '42501';
  end if;

  select * into v_before
  from public.profiles
  where user_id = p_user_id
  for update;

  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  update public.profiles
     set status = coalesce(p_status, status),
         role   = coalesce(p_role, role)
   where user_id = p_user_id
  returning * into v_after;

  return v_after;
end;
$$;

revoke execute on function public.admin_update_profile(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.admin_update_profile(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. #67 record_login 재정의 — 기록하지 않음. 프런트가 그대로 불러도 같은 로그인이 2건이 되지 않게.
--    비로그인 호출 오류(42501 not_authenticated)·권한은 0200 과 같다.
-- -----------------------------------------------------------------------------
create or replace function public.record_login()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  -- M4: 로그인 기록은 auth.sessions 트리거(mq5_audit_login_on_session)가 남긴다.
  return;
end;
$$;

revoke execute on function public.record_login() from public, anon, authenticated;
grant  execute on function public.record_login() to authenticated;

notify pgrst, 'reload schema';

-- 적용 확인 (SQL Editor, 읽기만 — U2). 기대값은 주석 오른쪽.
--   select (select count(*) from pg_trigger
--            where not tgisinternal
--              and ((tgrelid = 'public.profiles'::regclass    and tgname = 'profiles_audit_after_update')
--                or (tgrelid = 'public.departments'::regclass and tgname = 'departments_audit')
--                or (tgrelid = 'auth.sessions'::regclass      and tgname = 'mq5_audit_login_on_session')))   as new_triggers,     -- 3
--          has_function_privilege('authenticated', 'public.audit_auth_session_created()', 'execute')         as auth_login_fn,    -- false
--          has_function_privilege('service_role',  'public.audit_auth_session_created()', 'execute')         as svc_login_fn,     -- false
--          has_function_privilege('authenticated', 'public.profiles_audit_after_update()', 'execute')        as auth_prof_fn,     -- false
--          has_function_privilege('authenticated', 'public.record_login()', 'execute')                       as auth_record_login,-- true
--          has_function_privilege('authenticated', 'public.admin_update_profile(uuid,text,text)', 'execute') as auth_admin_upd;   -- true
