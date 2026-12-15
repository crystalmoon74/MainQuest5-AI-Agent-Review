-- =============================================================================
-- pgTAP: 20261214000700_project_limits.sql  (SEC-F-12, 계약 #37)
--   1분 30건 생성 상한(31번째 거부, 복제도 거부), 삭제되지 않은 작업 200개 상한(소프트 삭제하면 다시 허용),
--   트리거 함수 권한·search_path
-- 실행: supabase test db (로컬, Docker 필요) 또는 SQL Editor 수동 실행(tests/rls/README.md)
-- 전체가 한 트랜잭션이며 마지막에 rollback 하므로 데이터가 남지 않는다.
-- 참고: 한 트랜잭션 안에서는 now() 가 고정이므로 이 트랜잭션에서 만든 작업은 모두 "최근 60초" 로 센다.
--       200개 상한은 created_at 을 1시간 전으로 넣은 작업(서비스 권한)으로 채워 속도 상한과 분리한다.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.departments (id, name, active) values
  ('f0f0f0f0-0000-4000-8000-0000000007d1', 'pgtap-limit-부서', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values
  ('a1a1a1a1-0000-4000-8000-0000000007a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-limit-a@example.test',
   '{"name":"상한 A","department_id":"f0f0f0f0-0000-4000-8000-0000000007d1","consent":true}', '{}', now(), now()),
  ('b2b2b2b2-0000-4000-8000-0000000007b2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'pgtap-limit-b@example.test',
   '{"name":"상한 B","department_id":"f0f0f0f0-0000-4000-8000-0000000007d1","consent":true}', '{}', now(), now());

update public.profiles set status = 'active'
 where user_id in ('a1a1a1a1-0000-4000-8000-0000000007a1', 'b2b2b2b2-0000-4000-8000-0000000007b2');

-- ---------------------------------------------------------------------------
-- 함수 권한·설정
-- ---------------------------------------------------------------------------
select is(has_function_privilege('authenticated', 'public.projects_enforce_limits()', 'execute'), false, '상한 트리거 함수: authenticated EXECUTE 없음');
select is(has_function_privilege('anon', 'public.projects_enforce_limits()', 'execute'), false, '상한 트리거 함수: anon EXECUTE 없음');
select ok((select p.prosecdef and array_to_string(p.proconfig, ',') like '%search_path=""%'
             from pg_proc p where p.oid = 'public.projects_enforce_limits()'::regprocedure),
  '상한 트리거 함수: security definer + search_path 고정');
select is((select count(*)::int from pg_trigger t
            where t.tgrelid = 'public.projects'::regclass and t.tgname = 'projects_enforce_limits' and not t.tgisinternal), 1,
  'projects before insert 트리거 존재');

-- ---------------------------------------------------------------------------
-- 1분 30건 (A): 30건까지 허용, 31번째 거부, 복제도 거부
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-0000-4000-8000-0000000007a1","role":"authenticated"}', true);

select lives_ok($$
  do $b$
  begin
    for i in 1..30 loop
      insert into public.projects (task_name) values ('[pgtap limit] A ' || i);
    end loop;
  end;
  $b$
$$, '[허용] A 가 1분 안에 작업 30건 생성');
select is((select count(*)::int from public.projects where owner_id = 'a1a1a1a1-0000-4000-8000-0000000007a1'), 30, 'A 작업 30건');

select throws_ok($$insert into public.projects (task_name) values ('[pgtap limit] A 31')$$,
  '54000', 'project_rate_limited', '[거부] 31번째 생성 -> project_rate_limited');
select throws_ok(format($$select public.duplicate_project(%L::uuid)$$,
    (select id from public.projects where owner_id = 'a1a1a1a1-0000-4000-8000-0000000007a1' order by task_name limit 1)),
  '54000', 'project_rate_limited', '[거부] 상한 도달 뒤 복제도 거부');

-- 소프트 삭제해도 "최근 생성 수"에는 남는다 (삭제 포함)
update public.projects set deleted_at = now()
 where id = (select id from public.projects where owner_id = 'a1a1a1a1-0000-4000-8000-0000000007a1' order by task_name limit 1);
select throws_ok($$insert into public.projects (task_name) values ('[pgtap limit] A 31b')$$,
  '54000', 'project_rate_limited', '[거부] 소프트 삭제 후에도 1분 상한 유지 (삭제 포함 집계)');
reset role;

-- 다른 사용자(B)는 영향 없음
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-0000000007b2","role":"authenticated"}', true);
select lives_ok($$insert into public.projects (task_name) values ('[pgtap limit] B 1')$$, '[허용] B 는 A 의 상한과 무관');
reset role;

-- ---------------------------------------------------------------------------
-- 삭제되지 않은 작업 200개 (B): 1시간 전 작업 198개 + 지금 1개(위) = 199 -> 1개 더 허용 -> 201번째 거부
-- ---------------------------------------------------------------------------
insert into public.projects (owner_id, task_name, created_at)
select 'b2b2b2b2-0000-4000-8000-0000000007b2', '[pgtap limit] B old ' || g, now() - interval '1 hour'
  from generate_series(1, 198) g;
select is((select count(*)::int from public.projects where owner_id = 'b2b2b2b2-0000-4000-8000-0000000007b2' and deleted_at is null), 199,
  'B 삭제되지 않은 작업 199개');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"b2b2b2b2-0000-4000-8000-0000000007b2","role":"authenticated"}', true);
select lives_ok($$insert into public.projects (task_name) values ('[pgtap limit] B 200')$$, '[허용] 200번째 작업 (상한 직전)');
select throws_ok($$insert into public.projects (task_name) values ('[pgtap limit] B 201')$$,
  '54000', 'project_limit_reached', '[거부] 201번째 작업 -> project_limit_reached');
select throws_ok(format($$select public.duplicate_project(%L::uuid)$$,
    (select id from public.projects where owner_id = 'b2b2b2b2-0000-4000-8000-0000000007b2' and deleted_at is null order by task_name limit 1)),
  '54000', 'project_limit_reached', '[거부] 200개 상태에서 복제 -> project_limit_reached');

update public.projects set deleted_at = now()
 where id = (select id from public.projects where owner_id = 'b2b2b2b2-0000-4000-8000-0000000007b2' and deleted_at is null order by task_name limit 1);
select lives_ok($$insert into public.projects (task_name) values ('[pgtap limit] B 200b')$$, '[허용] 1개 소프트 삭제 후 다시 생성 가능');
reset role;

-- 서비스 권한(SQL Editor)도 같은 규칙
select throws_ok($$insert into public.projects (owner_id, task_name) values ('b2b2b2b2-0000-4000-8000-0000000007b2', '[pgtap limit] B svc')$$,
  '54000', 'project_limit_reached', '[거부] 서비스 권한 insert 도 상한 적용');

select * from finish();
rollback;
