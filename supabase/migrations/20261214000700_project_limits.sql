-- =============================================================================
-- M3a-T2  SEC-F-12 작업 수·생성 속도 상한 (projects before insert 트리거)
--   - 소유자의 삭제되지 않은 작업(deleted_at is null)이 200개 이상이면   54000 'project_limit_reached'
--   - 소유자가 최근 60초 안에 만든 작업(소프트 삭제 포함)이 30개 이상이면 54000 'project_rate_limited'
--   REST 직접 생성(계약 #15)과 duplicate_project(#18)가 모두 이 트리거를 지난다(계약 #37).
--   서비스 역할·SQL Editor insert 도 같은 규칙을 따른다(호출 쪽 협조에 기대지 않음).
-- 근거: _workspace/M2/04_security-reviewer_findings.md SEC-F-12 권장 ①·④, 작업표 판단 12, C10
-- 선행: 20261214000300_projects.sql, 20261214000500_workspace_rpc.sql
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행 (또는 npx supabase db push).
--       이 파일은 적용 후 수정하지 않는다. 상한 값을 바꾸려면 새 마이그레이션에서 함수를 다시 만든다.
-- 동시성: 같은 소유자의 insert 는 트랜잭션 advisory lock 으로 직렬화한다. 동시 요청 여러 개가
--         같은 개수를 보고 함께 통과하는 경합을 막는다. 잠금은 소유자 단위라 다른 사용자끼리는 기다리지 않는다.
-- 참고: save_input 바이트 상한(SEC-F-12 ②)은 기존 함수를 다시 써야 해 문서화만 한다(작업표 C15).
-- =============================================================================

-- 최근 생성 수 계산용 인덱스
create index if not exists projects_owner_created_idx on public.projects (owner_id, created_at desc);

create or replace function public.projects_enforce_limits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- 상한 값은 이 세 줄만 고친다(작업표 C10)
  c_max_active     constant integer  := 200;
  c_max_per_window constant integer  := 30;
  c_window         constant interval := interval '60 seconds';
  v_count integer;
begin
  if new.owner_id is null then
    return new;   -- not null 제약이 따로 거부한다
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mq5.projects.limit:' || new.owner_id::text, 0));

  select count(*) into v_count
    from public.projects p
   where p.owner_id = new.owner_id
     and p.deleted_at is null;
  if v_count >= c_max_active then
    raise exception 'project_limit_reached' using errcode = '54000';
  end if;

  select count(*) into v_count
    from public.projects p
   where p.owner_id = new.owner_id
     and p.created_at > now() - c_window;
  if v_count >= c_max_per_window then
    raise exception 'project_rate_limited' using errcode = '54000';
  end if;

  return new;
end;
$$;

revoke execute on function public.projects_enforce_limits() from public, anon, authenticated;

drop trigger if exists projects_enforce_limits on public.projects;
create trigger projects_enforce_limits
  before insert on public.projects
  for each row execute function public.projects_enforce_limits();

notify pgrst, 'reload schema';
