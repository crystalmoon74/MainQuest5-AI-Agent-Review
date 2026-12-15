-- =============================================================================
-- M2-T2  작업 RPC + projects 소프트 삭제 가드·감사
--   save_input()        계약 #21  STEP 1 입력 저장(검증·버전 규칙)
--   approve_artifact()  계약 #22  승인 ①②③ 공통(조정 없는 승인)
--   duplicate_project() 계약 #18  업무명 + 최신 입력만 복사
--   projects_guard_update 트리거  계약 #17  deleted_at 은 null -> now() 만, 되살리기·삭제된 행 수정 금지,
--                                          삭제 시 audit_logs 'project.delete' (SEC-08, SEC-F-06 일부)
-- 근거: PRD v2.3 §5.2(WS-01, WS-02, WS-04), §5.3(AGT-03 승인), §9, §12(SEC-02, SEC-08)
-- 선행: 20261214000400_artifacts.sql
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행 (또는 npx supabase db push).
-- 규칙: definer 함수는 search_path = '' , 객체 스키마 한정, EXECUTE 는 authenticated 만(트리거 함수는 없음).
-- 오류: raise exception '<토큰>' using errcode = '<SQLSTATE>' — 토큰은 작업표 "오류 토큰" 표와 같다.
--       타인 작업·없는 작업은 구별하지 않고 not_found. 본인 작업이 삭제된 경우만 project_deleted
--       (duplicate_project 는 삭제된 원본도 not_found).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. projects 소프트 삭제 가드 (before update, security definer: audit_logs 기록 때문)
--    - 이미 삭제된 행은 어떤 수정도 거부(되살리기 포함): 55000 'project_deleted'
--    - deleted_at 을 값으로 바꾸면 값은 무시하고 now() 로 강제(과거·미래 시각 지정 불가)
--    - 삭제 시 audit_logs 에 project.delete (detail 에는 owner_id 만, 업무명 등 내용은 넣지 않음)
--    서비스 역할·SQL Editor 도 같은 규칙을 따른다. 되살려야 하면 트리거를 일시 비활성화해야 하며,
--    그 자체가 의도적인 운영 행위가 된다. 하드 삭제(auth.users cascade, cleanup)는 대상이 아니다.
-- -----------------------------------------------------------------------------
create or replace function public.projects_guard_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.deleted_at is not null then
    raise exception 'project_deleted' using errcode = '55000';
  end if;

  if new.deleted_at is not null then
    new.deleted_at := now();
    insert into public.audit_logs (actor_id, action, target, detail)
    values (auth.uid(), 'project.delete', old.id::text, jsonb_build_object('owner_id', old.owner_id));
  end if;

  return new;
end;
$$;

revoke execute on function public.projects_guard_update() from public, anon, authenticated;

-- 이름 순서상 projects_set_updated_at 보다 먼저 실행된다(before 트리거는 이름순).
create trigger projects_guard_update
  before update on public.projects
  for each row execute function public.projects_guard_update();

-- -----------------------------------------------------------------------------
-- 2. save_input(p_project_id, p_task_name, p_payload)  — 계약 #21
--    payload: { problem: string, goal?: string|null, doc_ids?: [] } — 그 밖의 키 금지.
--    저장 형태는 항상 { problem, goal(null 가능), doc_ids: [] } 로 정규화한다.
--    버전 규칙:
--      - input 이 없으면 version 1 생성
--      - 최신 input 과 정규화한 payload 가 같으면 아무것도 바꾸지 않고 최신 행 반환
--        (자동 저장이 같은 내용을 다시 보내도 분석이 "재실행 필요"가 되지 않게)
--      - 최신 input 이후(created_at >=)에 만든 analysis 가 있으면 version+1 새 행
--      - 없으면 최신 input 행을 그대로 고침(같은 version, updated_at 갱신)
--    p_task_name 이 null 이 아니면 projects.task_name 도 같은 트랜잭션에서 갱신(앞뒤 공백 제거).
--    같은 작업에 대한 동시 호출은 projects 행 잠금으로 순서를 정한다(나중 저장이 이김).
-- -----------------------------------------------------------------------------
create or replace function public.save_input(
  p_project_id uuid,
  p_task_name  text,
  p_payload    jsonb
)
returns public.artifacts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_proj    public.projects%rowtype;
  v_latest  public.artifacts%rowtype;
  v_row     public.artifacts%rowtype;
  v_name    text;
  v_problem text;
  v_goal    text;
  v_payload jsonb;
  v_key     text;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_proj
    from public.projects p
   where p.id = p_project_id
     and p.owner_id = v_uid
   for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_proj.deleted_at is not null then
    raise exception 'project_deleted' using errcode = '55000';
  end if;

  -- 업무명
  if p_task_name is not null then
    v_name := btrim(p_task_name);
    if char_length(v_name) < 1 or char_length(v_name) > 200 then
      raise exception 'invalid_task_name' using errcode = '22023';
    end if;
  end if;

  -- payload 형식
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_payload) loop
    if v_key not in ('problem', 'goal', 'doc_ids') then
      raise exception 'invalid_payload' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_payload -> 'problem') is distinct from 'string' then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  if p_payload ? 'goal' and jsonb_typeof(p_payload -> 'goal') not in ('string', 'null') then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  -- M2 는 업로드가 없으므로 doc_ids 는 빈 배열만 허용 (M3b 에서 확장)
  if p_payload ? 'doc_ids'
     and (jsonb_typeof(p_payload -> 'doc_ids') <> 'array'
          or jsonb_array_length(p_payload -> 'doc_ids') <> 0) then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;

  v_problem := p_payload ->> 'problem';
  v_goal    := p_payload ->> 'goal';     -- JSON null -> SQL null
  if char_length(v_problem) > 20000 or coalesce(char_length(v_goal), 0) > 5000 then
    raise exception 'payload_too_long' using errcode = '22023';
  end if;

  v_payload := jsonb_build_object('problem', v_problem, 'goal', v_goal, 'doc_ids', '[]'::jsonb);

  -- 쓰기 (검증이 모두 끝난 뒤)
  if v_name is not null and v_name is distinct from v_proj.task_name then
    update public.projects p set task_name = v_name where p.id = v_proj.id;
  end if;

  select a.* into v_latest
    from public.artifacts a
   where a.project_id = v_proj.id and a.stage = 'input'
   order by a.version desc
   limit 1;

  if v_latest.id is null then
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (v_proj.id, 'input', 1, v_payload, v_uid)
    returning * into v_row;
  elsif v_latest.payload = v_payload then
    v_row := v_latest;
  elsif exists (
    select 1 from public.artifacts a
     where a.project_id = v_proj.id
       and a.stage = 'analysis'
       and a.created_at >= v_latest.created_at
  ) then
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (v_proj.id, 'input', v_latest.version + 1, v_payload, v_uid)
    returning * into v_row;
  else
    update public.artifacts a
       set payload = v_payload
     where a.id = v_latest.id
    returning * into v_row;
  end if;

  return v_row;
end;
$$;

revoke execute on function public.save_input(uuid, text, jsonb) from public, anon, authenticated;
grant  execute on function public.save_input(uuid, text, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. approve_artifact(p_artifact_id)  — 계약 #22
--    검사 순서: forbidden -> not_found(없음·타인) -> project_deleted -> invalid_stage(input)
--              -> not_latest -> stage_locked -> stale -> (이미 승인됨이면 그대로 반환, 멱등) -> 승인
--    stale 검사를 멱등 반환보다 먼저 하므로, 승인된 분석이 재실행 필요가 되면 다시 승인해도 stale.
--    두 탭 동시 승인: projects 행 잠금으로 순서를 정하고, 두 번째 호출은 멱등 반환.
--    승인 ②의 등급·점수 조정과 사유 입력은 M3 에서 확장한다(작업표 C2).
-- -----------------------------------------------------------------------------
create or replace function public.approve_artifact(p_artifact_id uuid)
returns public.artifacts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_art     public.artifacts%rowtype;
  v_owner   uuid;
  v_deleted timestamptz;
  v_latest  integer;
  v_step    integer;
  v_state   text;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select a.* into v_art from public.artifacts a where a.id = p_artifact_id;
  if v_art.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select p.owner_id, p.deleted_at into v_owner, v_deleted
    from public.projects p
   where p.id = v_art.project_id
   for update;
  if v_owner is null or v_owner <> v_uid then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_deleted is not null then
    raise exception 'project_deleted' using errcode = '55000';
  end if;

  -- 잠금을 잡은 뒤 다시 읽는다(동시 승인)
  select a.* into v_art from public.artifacts a where a.id = p_artifact_id;

  if v_art.stage = 'input' then
    raise exception 'invalid_stage' using errcode = '22023';
  end if;

  select max(a.version) into v_latest
    from public.artifacts a
   where a.project_id = v_art.project_id and a.stage = v_art.stage;
  if v_art.version <> v_latest then
    raise exception 'not_latest' using errcode = '55000';
  end if;

  v_step := case v_art.stage when 'analysis' then 2 when 'assessment' then 3 when 'prd' then 4 end;
  select s.o_state into v_state
    from private.step_states(v_art.project_id) s
   where s.o_step = v_step;

  if v_state = 'locked' then
    raise exception 'stage_locked' using errcode = '55000';
  end if;
  if v_state = 'stale' then
    raise exception 'stale' using errcode = '55000';
  end if;

  if v_art.approved_at is not null then
    return v_art;
  end if;

  update public.artifacts a
     set approved_by = v_uid,
         approved_at = now()
   where a.id = v_art.id
  returning * into v_art;

  return v_art;
end;
$$;

revoke execute on function public.approve_artifact(uuid) from public, anon, authenticated;
grant  execute on function public.approve_artifact(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. duplicate_project(p_project_id)  — 계약 #18
--    본인 & 삭제되지 않은 작업만. 새 작업 task_name = 원본 + ' (복사본)' (200자를 넘으면 원본 쪽을 자름),
--    원본의 최신 input 만 version 1 로 복사. 분석·판정·PRD·승인은 복사하지 않음 -> status draft.
-- -----------------------------------------------------------------------------
create or replace function public.duplicate_project(p_project_id uuid)
returns public.projects
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_src     public.projects%rowtype;
  v_new     public.projects%rowtype;
  v_payload jsonb;
  v_suffix  constant text := ' (복사본)';
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_src
    from public.projects p
   where p.id = p_project_id
     and p.owner_id = v_uid
     and p.deleted_at is null;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  insert into public.projects (owner_id, task_name)
  values (v_uid, left(v_src.task_name, 200 - char_length(v_suffix)) || v_suffix)
  returning * into v_new;

  select a.payload into v_payload
    from public.artifacts a
   where a.project_id = v_src.id and a.stage = 'input'
   order by a.version desc
   limit 1;

  if v_payload is not null then
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (v_new.id, 'input', 1, v_payload, v_uid);
  end if;

  select * into v_new from public.projects p where p.id = v_new.id;
  return v_new;
end;
$$;

revoke execute on function public.duplicate_project(uuid) from public, anon, authenticated;
grant  execute on function public.duplicate_project(uuid) to authenticated;

notify pgrst, 'reload schema';
