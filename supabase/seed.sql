-- =============================================================================
-- !!! 로컬 전용 (supabase db reset 시 자동 적용) — 클라우드에서 실행하지 않는다 !!!
--
-- 실행 방지 가드 (SEC-F-07): 같은 세션에서 mq5.allow_local_seed = 'on' 이 켜져 있지 않으면
-- 아래 0번 블록이 예외를 던져 아무것도 만들지 않는다. 또 auth.users 에 local-%@example.test
-- 이외의 사용자가 하나라도 있으면(= 실제 사용자가 있는 프로젝트) 중단한다.
--   - supabase db reset: config.toml [db.seed] 가 supabase/seed/local_seed_enable.sql 을 먼저 실행해
--     같은 연결에서 플래그를 켠다(미실행: CLI 가 seed 파일들을 한 세션에서 실행하는지 로컬 스택으로 확인 필요).
--   - 수동(로컬 psql):  psql "<로컬 DB URL>" -c "set mq5.allow_local_seed = 'on'" -f supabase/seed.sql
-- 클라우드 SQL Editor 에 이 파일을 붙여넣으면 가드에 걸려 실패한다. 플래그를 직접 켜서 우회하지 않는다.
--
-- 클라우드 프로젝트에는 supabase/seed/departments.sql 만 적용하고, 테스트 계정은
-- supabase/tests/rest/rls_check.mjs 로 가입 후 supabase/scripts/activate_test_users.sql 로
-- 활성화한다. 이 파일은 auth.users 에 직접 행을 넣으므로 GoTrue 버전에 따라 로그인이
-- 안 될 수 있다(미실행: 로컬 스택 없음).
--
-- 테스트 계정 비밀번호: 저장소에 적지 않는다.
--   같은 세션에 mq5.local_seed_password (20자 이상) 를 설정하면 그 값을, 없으면 무작위 값(로그인 불가)을 쓴다.
--   예: psql "<로컬 DB URL>" -c "set mq5.allow_local_seed = 'on'" -c "set mq5.local_seed_password = '<로컬 전용 값>'" -f supabase/seed.sql
--   local-a@example.test       active  user
--   local-b@example.test       active  user
--   local-admin@example.test   active  admin
--   local-pending@example.test pending user
-- =============================================================================

-- 0. 실행 방지 가드 (반드시 파일 맨 앞)
do $$
begin
  if coalesce(current_setting('mq5.allow_local_seed', true), '') <> 'on' then
    raise exception 'seed.sql 은 로컬 전용입니다. mq5.allow_local_seed 가 켜져 있지 않아 중단합니다 (SEC-F-07). 클라우드에는 supabase/seed/departments.sql 만 적용하세요.';
  end if;
  if exists (select 1 from auth.users u where lower(coalesce(u.email, '')) not like 'local-%@example.test') then
    raise exception 'auth.users 에 로컬 seed 계정이 아닌 사용자가 있습니다. 공유·운영 DB 로 보고 seed.sql 을 중단합니다 (SEC-F-07).';
  end if;
end;
$$;

-- 1. 부서 (supabase/seed/departments.sql 과 같은 값)
insert into public.departments (name, active) values
  ('경영지원팀', true),
  ('인사팀', true),
  ('재무회계팀', true),
  ('영업팀', true),
  ('마케팅팀', true),
  ('고객지원팀', true),
  ('IT운영팀', true),
  ('품질관리팀', true)
on conflict (name) do nothing;

-- 2. 테스트 계정 (가입 트리거 handle_new_user 가 profiles 를 pending/user 로 만든다)
do $$
declare
  v_dept uuid;
  v_pw   text := nullif(current_setting('mq5.local_seed_password', true), '');
  r      record;
begin
  -- 가드 재확인 (블록 단위로 잘라 실행해도 막히게)
  if coalesce(current_setting('mq5.allow_local_seed', true), '') <> 'on' then
    raise exception 'seed.sql 은 로컬 전용입니다 (SEC-F-07).';
  end if;
  if v_pw is null then
    v_pw := encode(extensions.gen_random_bytes(24), 'base64');   -- 로그인 불가 무작위 값
    raise notice 'mq5.local_seed_password 가 없어 로컬 seed 계정에 무작위 비밀번호를 넣었습니다(로그인 불가).';
  elsif char_length(v_pw) < 20 then
    raise exception 'mq5.local_seed_password 는 20자 이상이어야 합니다.';
  end if;

  select d.id into v_dept from public.departments d where d.name = '경영지원팀';

  for r in
    select * from (values
      ('00000000-0000-4000-8000-0000000000a1'::uuid, 'local-a@example.test',       '로컬사용자A'),
      ('00000000-0000-4000-8000-0000000000b2'::uuid, 'local-b@example.test',       '로컬사용자B'),
      ('00000000-0000-4000-8000-0000000000ad'::uuid, 'local-admin@example.test',   '로컬관리자'),
      ('00000000-0000-4000-8000-0000000000c3'::uuid, 'local-pending@example.test', '로컬대기자')
    ) as t(id, email, name)
  loop
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change, email_change_token_new
    ) values (
      '00000000-0000-0000-0000-000000000000', r.id, 'authenticated', 'authenticated', r.email,
      extensions.crypt(v_pw, extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('name', r.name, 'department_id', v_dept, 'consent', true),
      now(), now(), '', '', '', ''
    )
    on conflict (id) do nothing;

    insert into auth.identities (
      id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), r.id, r.id::text, 'email',
      jsonb_build_object('sub', r.id::text, 'email', r.email, 'email_verified', true),
      now(), now(), now()
    )
    on conflict do nothing;
  end loop;
end;
$$;

-- 3. 상태·역할 (서비스 권한 직접 갱신, 로컬 전용 — 가드를 다시 확인한다)
do $$
begin
  if coalesce(current_setting('mq5.allow_local_seed', true), '') <> 'on' then
    raise exception 'seed.sql 은 로컬 전용입니다 (SEC-F-07).';
  end if;

  update public.profiles set status = 'active'
  where user_id in ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2');

  update public.profiles set role = 'admin', status = 'active'
  where user_id = '00000000-0000-4000-8000-0000000000ad';

  insert into public.audit_logs (actor_id, action, target, detail)
  values (null, 'seed.local_accounts', null, '{"note":"local seed only"}'::jsonb);
end;
$$;
