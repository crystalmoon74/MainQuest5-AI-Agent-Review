-- =============================================================================
-- M3b-T3  SEC-F-11 승인 무결성 가드 + save_input 추가 질문 답변(answers) 허용
--   1. artifacts_before_update 교체
--        - 식별 컬럼 변경 금지(M2 와 같음, 55000 artifact_immutable_column)
--        - 승인된 행(old.approved_at not null)의 payload 변경 금지        -> 55000 approval_locked
--        - approved_by / approved_at 변경은 트랜잭션 로컬 설정 app.approving = 'on' 일 때만 -> 그 밖 55000 approval_locked
--        - updated_at 규칙은 M2 와 같음(payload 가 바뀔 때만 갱신)
--   2. artifacts_before_insert 신규: 승인 컬럼을 채운 insert 는 app.approving = 'on' 일 때만 (그 밖 approval_locked)
--   3. approve_artifact 재정의: 승인 update 직전에 app.approving 을 켜고 직후 끈다. 검사 순서·오류 토큰·반환 동일(계약 #22).
--   4. save_input 재정의(계약 #21'): payload 허용 키 problem, goal, doc_ids, answers.
--        answers = [{question_id, question, answer}] 최대 10개. 형식 오류 22023 invalid_payload,
--        question > 1,000자 또는 answer > 2,000자는 22023 payload_too_long(M2 의 problem·goal 과 같은 토큰).
--        answers 키 생략 = 기존 답변 유지, 명시적 [] = 초기화.
--        답변이 비어 있으면 저장 형태에 answers 키를 넣지 않는다 -> M2 로 저장된 입력과 정규화 형태가 같아
--        자동 저장이 같은 내용을 다시 보내도 새 version·stale 이 생기지 않는다(회귀 방지).
--        doc_ids 는 아직 빈 배열만 허용(M3b-2 T20 에서 확장).
-- 근거: _workspace/M2/04_security-reviewer_findings.md SEC-F-11 권장 조치, _workspace/M3b/01_planner_tasks.md 판단 3·C20,
--       PRD v2.5 §4(추가 질문 -> 재분석), §5.3 AGT-03(HITL), §12 SEC-07
-- 선행: 20261214000400_artifacts.sql, 20261214000500_workspace_rpc.sql
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행 (또는 npx supabase db push). 여러 번 실행해도 결과가 같다.
--       이 파일은 적용 후 수정하지 않는다. 변경은 새 마이그레이션 파일로 한다.
-- 규칙: 함수는 모두 search_path = '' 이고 객체를 스키마로 한정한다. EXECUTE 는 먼저 모두 회수한 뒤 필요한 것만 준다.
--
-- app.approving 에 대하여
--   - set_config(..., true) 는 트랜잭션 로컬이다. PostgREST 요청 1건 = 트랜잭션 1개라서 다른 요청으로 새지 않는다.
--   - set_config 는 pg_catalog 함수라 PostgREST(/rpc, 노출 스키마 public 만)로 호출할 수 없다.
--     따라서 service_role 키로도 이 설정을 켤 수 없고, 승인 컬럼을 쓰는 길은 승인 RPC(definer)뿐이다.
--   - SQL Editor(postgres)는 직접 켤 수 있다. 의도적인 운영 행위(예: 테스트 fixture)로 본다.
--   - 이 설정을 켜는 함수: approve_artifact(이 파일), approve_assessment(M3b-2 T21 예정).
-- 서비스 역할 권한: 이 파일은 권한을 바꾸지 않는다(artifacts 의 service_role select/insert/update/delete 는 M2 그대로).
--   에이전트 쓰기는 M3b-T4 의 agent_save_artifact(새 version insert 만)를 쓴다.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. artifacts before update (교체)
-- -----------------------------------------------------------------------------
create or replace function public.artifacts_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id         is distinct from old.id
     or new.project_id is distinct from old.project_id
     or new.stage      is distinct from old.stage
     or new.version    is distinct from old.version
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by then
    raise exception 'artifact_immutable_column' using errcode = '55000';
  end if;

  -- 승인된 내용은 바꿀 수 없다. 바꾸려면 새 version 을 insert 한다(SEC-F-11 ①).
  if old.approved_at is not null and new.payload is distinct from old.payload then
    raise exception 'approval_locked' using errcode = '55000';
  end if;

  -- 승인 컬럼은 승인 RPC 가 켠 트랜잭션 로컬 설정이 있을 때만 바뀐다(SEC-F-11 ②). 서비스 역할 포함.
  if (new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at)
     and coalesce(current_setting('app.approving', true), '') <> 'on' then
    raise exception 'approval_locked' using errcode = '55000';
  end if;

  if new.payload is distinct from old.payload then
    new.updated_at := clock_timestamp();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

revoke execute on function public.artifacts_before_update() from public, anon, authenticated;
-- 트리거 artifacts_before_update 는 M2 에서 이미 이 함수를 가리킨다(함수 본문만 교체).

-- -----------------------------------------------------------------------------
-- 2. artifacts before insert (신규): 승인된 상태로 만드는 insert 금지
-- -----------------------------------------------------------------------------
create or replace function public.artifacts_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.approved_at is not null or new.approved_by is not null)
     and coalesce(current_setting('app.approving', true), '') <> 'on' then
    raise exception 'approval_locked' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke execute on function public.artifacts_before_insert() from public, anon, authenticated;

drop trigger if exists artifacts_before_insert on public.artifacts;
create trigger artifacts_before_insert
  before insert on public.artifacts
  for each row execute function public.artifacts_before_insert();

-- -----------------------------------------------------------------------------
-- 3. approve_artifact(p_artifact_id) 재정의 — 계약 #22 (동작·오류 토큰 동일, app.approving 만 추가)
--    검사 순서: forbidden -> not_found(없음·타인) -> project_deleted -> invalid_stage(input)
--              -> not_latest -> stage_locked -> stale -> (이미 승인됨이면 그대로 반환, 멱등) -> 승인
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

  -- SEC-F-11: 승인 컬럼 쓰기는 이 구간에서만 허용된다(트리거가 확인).
  perform set_config('app.approving', 'on', true);

  update public.artifacts a
     set approved_by = v_uid,
         approved_at = now()
   where a.id = v_art.id
  returning * into v_art;

  perform set_config('app.approving', 'off', true);

  return v_art;
end;
$$;

revoke execute on function public.approve_artifact(uuid) from public, anon, authenticated;
grant  execute on function public.approve_artifact(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. save_input(p_project_id, p_task_name, p_payload) 재정의 — 계약 #21'
--    payload: { problem: string, goal?: string|null, doc_ids?: [], answers?: [{question_id, question, answer}] }
--    answers 규칙
--      - 배열, 최대 10개. 원소는 객체이고 키가 정확히 question_id, question, answer 3개, 값은 모두 문자열
--      - question_id: 앞뒤 공백 제거 후 1~64자, 같은 배열 안에서 중복 금지
--      - question: 1~1,000자 (초과 payload_too_long, 빈 값 invalid_payload)
--      - answer:   0~2,000자 (초과 payload_too_long). 빈 답을 보낼지는 화면이 정한다.
--      - 저장: [{question_id(공백 제거), question, answer}] 순서 유지. 빈 배열이면 answers 키를 넣지 않는다.
--      - answers 키 생략 = 최신 input 의 답변 유지 / 명시적 빈 배열 [] = 답변 초기화 (사용자 결정 2026-12-14)
--    버전 규칙·잠금·오류 순서는 M2 와 같다. 답변을 저장하면 입력이 바뀌므로 분석이 "재실행 필요"가 된다(C20).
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
  v_ans     jsonb;
  v_answers jsonb := '[]'::jsonb;
  v_qid     text;
  v_qids    text[] := array[]::text[];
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
    if v_key not in ('problem', 'goal', 'doc_ids', 'answers') then
      raise exception 'invalid_payload' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_payload -> 'problem') is distinct from 'string' then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  if p_payload ? 'goal' and jsonb_typeof(p_payload -> 'goal') not in ('string', 'null') then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  -- 참고문서 업로드는 M3b-2(T20). 그때까지 doc_ids 는 빈 배열만 허용
  if p_payload ? 'doc_ids'
     and (jsonb_typeof(p_payload -> 'doc_ids') <> 'array'
          or jsonb_array_length(p_payload -> 'doc_ids') <> 0) then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;

  -- 추가 질문 답변 (C20)
  if p_payload ? 'answers' then
    if jsonb_typeof(p_payload -> 'answers') <> 'array'
       or jsonb_array_length(p_payload -> 'answers') > 10 then
      raise exception 'invalid_payload' using errcode = '22023';
    end if;
    for v_ans in select e.value from jsonb_array_elements(p_payload -> 'answers') e loop
      if jsonb_typeof(v_ans) <> 'object'
         or (select count(*) from jsonb_object_keys(v_ans)) <> 3
         or not (v_ans ?& array['question_id', 'question', 'answer'])
         or jsonb_typeof(v_ans -> 'question_id') <> 'string'
         or jsonb_typeof(v_ans -> 'question') <> 'string'
         or jsonb_typeof(v_ans -> 'answer') <> 'string' then
        raise exception 'invalid_payload' using errcode = '22023';
      end if;
      v_qid := btrim(v_ans ->> 'question_id');
      if char_length(v_qid) < 1 or char_length(v_qid) > 64 or v_qid = any (v_qids) then
        raise exception 'invalid_payload' using errcode = '22023';
      end if;
      if btrim(v_ans ->> 'question') = '' then
        raise exception 'invalid_payload' using errcode = '22023';
      end if;
      if char_length(v_ans ->> 'question') > 1000 or char_length(v_ans ->> 'answer') > 2000 then
        raise exception 'payload_too_long' using errcode = '22023';
      end if;
      v_qids    := v_qids || v_qid;
      v_answers := v_answers || jsonb_build_array(jsonb_build_object(
                     'question_id', v_qid,
                     'question',    v_ans ->> 'question',
                     'answer',      v_ans ->> 'answer'));
    end loop;
  end if;

  v_problem := p_payload ->> 'problem';
  v_goal    := p_payload ->> 'goal';     -- JSON null -> SQL null
  if char_length(v_problem) > 20000 or coalesce(char_length(v_goal), 0) > 5000 then
    raise exception 'payload_too_long' using errcode = '22023';
  end if;

  v_payload := jsonb_build_object('problem', v_problem, 'goal', v_goal, 'doc_ids', '[]'::jsonb);
  if jsonb_array_length(v_answers) > 0 then
    v_payload := v_payload || jsonb_build_object('answers', v_answers);
  end if;

  -- 쓰기 (검증이 모두 끝난 뒤)
  if v_name is not null and v_name is distinct from v_proj.task_name then
    update public.projects p set task_name = v_name where p.id = v_proj.id;
  end if;

  select a.* into v_latest
    from public.artifacts a
   where a.project_id = v_proj.id and a.stage = 'input'
   order by a.version desc
   limit 1;

  -- answers 키를 생략하면 최신 입력의 답변을 그대로 유지한다(STEP 1 재저장이 답변을 지우지 않게).
  -- 명시적 빈 배열([])을 보내면 답변을 지운다.
  if not (p_payload ? 'answers')
     and v_latest.id is not null
     and jsonb_typeof(v_latest.payload -> 'answers') = 'array'
     and jsonb_array_length(v_latest.payload -> 'answers') > 0 then
    v_payload := v_payload || jsonb_build_object('answers', v_latest.payload -> 'answers');
  end if;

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

notify pgrst, 'reload schema';

-- 적용 확인 (SQL Editor, 읽기만):
--   select tgname from pg_trigger where tgrelid = 'public.artifacts'::regclass and not tgisinternal order by 1;
--     -> artifacts_after_change, artifacts_before_insert, artifacts_before_update
