-- M3b SEC-F-11 서비스 역할 경로 확인 (SQL Editor 에서 통째로 실행).
-- 모든 변경 시도는 하위 블록 안에서 되돌린다(성공해도 rollback 표식 예외로 취소). 결과는 SQLSTATE·토큰만.
-- 기대: 두 줄 모두 sqlstate 55000, message approval_locked.
create temp table if not exists f11_result(check_name text, target uuid, sqlstate text, message text);
truncate f11_result;
grant insert, select on f11_result to service_role;

do $$
declare
  v_unapproved uuid; v_approved uuid; v_n int; v_state text; v_msg text;
begin
  select id into v_unapproved from public.artifacts where stage = 'analysis' and approved_at is null order by created_at desc limit 1;
  select id into v_approved   from public.artifacts where stage = 'analysis' and approved_at is not null order by created_at desc limit 1;
  perform set_config('role', 'service_role', true);

  -- 1) 미승인 analysis 에 승인 컬럼 직접 쓰기
  begin
    update public.artifacts set approved_at = now() where id = v_unapproved;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'P0001', message = 'f11_rollback:' || v_n;
  exception when others then
    v_state := sqlstate; v_msg := sqlerrm;
    insert into f11_result values ('1 미승인 행 approved_at 직접 쓰기', v_unapproved, v_state, left(v_msg, 80));
  end;

  -- 2) 승인된 analysis 의 payload 변경
  begin
    update public.artifacts set payload = payload || '{"f11_probe": true}'::jsonb where id = v_approved;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'P0001', message = 'f11_rollback:' || v_n;
  exception when others then
    v_state := sqlstate; v_msg := sqlerrm;
    insert into f11_result values ('2 승인 행 payload 변경', v_approved, v_state, left(v_msg, 80));
  end;

  perform set_config('role', 'postgres', true);
end $$;

select check_name, sqlstate, message, (target is not null) as target_found from f11_result order by check_name;
