-- =============================================================================
-- M3b-T4  runs · run_logs + 실행 RPC
--   테이블   runs (실행 1건 = 단계 1개 루프), run_logs (반복별 plan/tool_call/observe/error/approval)
--   사용자   #43 cancel_run(p_run_id)                                   authenticated
--   서비스   #44 agent_start_run(p_user_id, p_project_id, p_stage, p_prompt_version)   service_role 만
--            #45 agent_save_artifact(p_run_id, p_stage, p_payload)                       service_role 만
--            #46 agent_finish_run(p_run_id, p_status, p_error_code, p_error_message, p_audit_action)
--            #47 llm_claim_for_run(p_run_id)  -> {provider, model, api_key}  (키 복호화 경로 2번째, Edge 전용)
--   내부     private.llm_check_start_quota(...)  — 이 파일에서는 "검사 없음" 자리, 20261214001200 이 실제 검사로 교체
-- 근거: PRD v2.5 §6.1·6.3·6.4, §9, §5.6 LLM-06·LLM-10, §11.1, §12 SEC-02·07, runtime-agent-loop 스킬 §2·3·6·7,
--       _workspace/M3b/01_planner_tasks.md 판단 6·7, 계약 #43~#49, 테이블 표
-- 선행: 0100 ~ 1000 (llm_settings 0600, Vault 확장)
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행. 다음에 20261214001200_llm_usage.sql 을 적용해야 한도 검사가 켜진다.
--       이 파일은 적용 후 수정하지 않는다.
--
-- 권한 요약 (evolve 2차 규칙: 새 테이블마다 service_role 블록 명시)
--   runs     anon 없음 / authenticated select(RLS: 소유 작업 & active, 또는 admin)
--            service_role select + update(status, state, iteration, tokens_in, tokens_out, error_code,
--                                         error_message, heartbeat_at, ended_at) — insert·delete 없음(생성은 agent_start_run 만),
--                                         cancel_requested·식별 컬럼 update 없음(cancel_run 만)
--   run_logs anon 없음 / authenticated select(RLS: runs 경유)
--            service_role select + insert(run_id, seq, type, tool, summary, payload, latency_ms, tokens_in, tokens_out)
--                                         — update·delete 없음
--   (계약 표 대비 차이: runs 의 service_role insert 를 주지 않았다. Edge 는 agent_start_run 으로만 만든다.)
--
-- 상태 규칙
--   running -> awaiting_approval | completed | failed | cancelled 만. 종료 상태(running 이 아닌 모든 값)의 행은
--   어떤 update 도 거부(55000 run_not_running). ended_at 은 트리거가 정한다.
--   run_logs 는 run 이 running 일 때만 insert(55000 run_not_running). 단 type='approval' 은 승인 RPC 가 켠
--   app.approving = 'on' 일 때만 허용되고 run 상태와 무관(55000 approval_locked) — service_role 이 승인 로그를 위조하지 못하게.
--   seq 를 비워 보내면 트리거가 (그 run 의 최대 seq + 1)을 넣는다(run 행 잠금으로 직렬화).
-- =============================================================================

create schema if not exists private;

-- -----------------------------------------------------------------------------
-- 1. runs
--    setting_id 는 FK 를 두지 않는다: 설정을 지워도 실행 기록(LLM-10)은 남아야 한다.
-- -----------------------------------------------------------------------------
create table public.runs (
  id                uuid        primary key default gen_random_uuid(),
  project_id        uuid        not null references public.projects (id) on delete cascade,
  owner_id          uuid        not null references auth.users (id) on delete cascade,
  stage             text        not null,
  status            text        not null default 'running',
  state             jsonb       not null default '{}'::jsonb,
  setting_id        uuid,
  provider          text        not null,
  model             text        not null,
  prompt_version    text,
  iteration         integer     not null default 0,
  tokens_in         integer     not null default 0,
  tokens_out        integer     not null default 0,
  error_code        text,
  error_message     text,
  cancel_requested  boolean     not null default false,
  heartbeat_at      timestamptz not null default now(),
  started_at        timestamptz not null default clock_timestamp(),
  ended_at          timestamptz,
  constraint runs_stage_chk      check (stage in ('analyze', 'assess', 'prd')),
  constraint runs_status_chk     check (status in ('running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  constraint runs_state_chk      check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 524288),
  constraint runs_provider_chk   check (provider in ('gemini', 'claude', 'openai')),
  constraint runs_model_chk      check (model ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  constraint runs_prompt_ver_chk check (prompt_version is null
                                        or (char_length(prompt_version) between 1 and 100
                                            and prompt_version ~ '^[A-Za-z0-9][A-Za-z0-9._:+-]*$')),
  constraint runs_iteration_chk  check (iteration between 0 and 1000),
  constraint runs_tokens_chk     check (tokens_in >= 0 and tokens_out >= 0),
  constraint runs_error_code_chk check (error_code is null
                                        or (char_length(error_code) <= 64 and error_code ~ '^[a-z][a-z0-9_]*$')),
  constraint runs_error_msg_chk  check (error_message is null or char_length(error_message) <= 200),
  constraint runs_ended_chk      check ((status = 'running') = (ended_at is null))
);

comment on table public.runs is
  '에이전트 실행(단계 1개 = 루프 1개). state 에는 마스킹된 입력만. 생성은 agent_start_run, 종료는 agent_finish_run, '
  '취소 요청은 cancel_run 만. 사용자는 읽기만.';
comment on column public.runs.setting_id is '실행 시작 시점 활성 llm_settings.id 스냅샷(LLM-06·10). FK 없음.';

-- 프로젝트당 running 1개 (RUN-04)
create unique index runs_one_running_per_project on public.runs (project_id) where status = 'running';
-- 계약 #49 최신 run 조회
create index runs_project_stage_started_idx on public.runs (project_id, stage, started_at desc);
create index runs_owner_idx on public.runs (owner_id);

alter table public.runs enable row level security;

-- 상태 전이·불변 컬럼 (invoker)
create or replace function public.runs_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.project_id is distinct from old.project_id
     or new.owner_id is distinct from old.owner_id
     or new.stage is distinct from old.stage
     or new.setting_id is distinct from old.setting_id
     or new.provider is distinct from old.provider
     or new.model is distinct from old.model
     or new.prompt_version is distinct from old.prompt_version
     or new.started_at is distinct from old.started_at
     or (old.cancel_requested and not new.cancel_requested) then
    raise exception 'run_immutable_column' using errcode = '55000';
  end if;

  if old.status <> 'running' then
    raise exception 'run_not_running' using errcode = '55000';
  end if;

  if new.iteration < old.iteration or new.tokens_in < old.tokens_in or new.tokens_out < old.tokens_out then
    raise exception 'invalid_run_update' using errcode = '22023';
  end if;

  if new.status = 'running' then
    new.ended_at := null;
  else
    new.ended_at := clock_timestamp();
  end if;
  return new;
end;
$$;

revoke execute on function public.runs_before_update() from public, anon, authenticated;

create trigger runs_before_update
  before update on public.runs
  for each row execute function public.runs_before_update();

-- -----------------------------------------------------------------------------
-- 2. run_logs
-- -----------------------------------------------------------------------------
create table public.run_logs (
  id          bigint      generated always as identity primary key,
  run_id      uuid        not null references public.runs (id) on delete cascade,
  seq         integer     not null,
  type        text        not null,
  tool        text,
  summary     text        not null default '',
  payload     jsonb       not null default '{}'::jsonb,
  latency_ms  integer,
  tokens_in   integer     not null default 0,
  tokens_out  integer     not null default 0,
  created_at  timestamptz not null default clock_timestamp(),
  constraint run_logs_seq_chk     check (seq >= 1),
  constraint run_logs_type_chk    check (type in ('plan', 'tool_call', 'observe', 'error', 'approval')),
  constraint run_logs_tool_chk    check (tool is null or (char_length(tool) <= 64 and tool ~ '^[a-z][a-z0-9_]*$')),
  constraint run_logs_summary_chk check (char_length(summary) <= 300),
  constraint run_logs_payload_chk check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 16384),
  constraint run_logs_latency_chk check (latency_ms is null or latency_ms between 0 and 600000),
  constraint run_logs_tokens_chk  check (tokens_in >= 0 and tokens_out >= 0),
  constraint run_logs_run_seq_key unique (run_id, seq)
);

comment on table public.run_logs is
  '실행 로그(§11.1). payload 는 마스킹된 값만(≤16KB). 쓰기는 service_role insert(running 일 때만)·승인 RPC(approval). 수정 불가.';

alter table public.run_logs enable row level security;

-- insert 가드: running 확인, approval 위조 방지, seq 자동 부여, created_at 서버 시각 (definer: runs 행 잠금)
create or replace function public.run_logs_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  select r.status into v_status
    from public.runs r
   where r.id = new.run_id
   for no key update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if new.type = 'approval' then
    if coalesce(current_setting('app.approving', true), '') <> 'on' then
      raise exception 'approval_locked' using errcode = '55000';
    end if;
  elsif v_status <> 'running' then
    raise exception 'run_not_running' using errcode = '55000';
  end if;

  if new.seq is null then
    select coalesce(max(l.seq), 0) + 1 into new.seq
      from public.run_logs l
     where l.run_id = new.run_id;
  end if;
  new.created_at := clock_timestamp();
  return new;
end;
$$;

revoke execute on function public.run_logs_before_insert() from public, anon, authenticated;

create trigger run_logs_before_insert
  before insert on public.run_logs
  for each row execute function public.run_logs_before_insert();

-- 수정 금지 (삭제는 runs·projects cascade 정리를 위해 막지 않는다. API 역할에는 delete 권한이 없다)
create or replace function public.run_logs_block_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'run_log_immutable' using errcode = '55000';
end;
$$;

revoke execute on function public.run_logs_block_update() from public, anon, authenticated;

create trigger run_logs_block_update
  before update on public.run_logs
  for each row execute function public.run_logs_block_update();

-- -----------------------------------------------------------------------------
-- 3. 테이블 권한
-- -----------------------------------------------------------------------------
revoke all on table public.runs from public, anon, authenticated, service_role;
grant select on table public.runs to authenticated;
-- service_role: Edge Function(agent-run) 이 진행 상태·state·heartbeat 를 갱신하고 cancel_requested 를 읽는다.
grant select on table public.runs to service_role;
grant update (status, state, iteration, tokens_in, tokens_out, error_code, error_message, heartbeat_at, ended_at)
  on table public.runs to service_role;
-- service_role insert·delete 없음 / cancel_requested·식별 컬럼 update 없음

revoke all on table public.run_logs from public, anon, authenticated, service_role;
grant select on table public.run_logs to authenticated;
-- service_role: Edge Function 의 logger 가 기록한다(id 는 identity, created_at 은 트리거).
grant select on table public.run_logs to service_role;
grant insert (run_id, seq, type, tool, summary, payload, latency_ms, tokens_in, tokens_out)
  on table public.run_logs to service_role;
-- service_role update·delete 없음

-- -----------------------------------------------------------------------------
-- 4. RLS (authenticated 읽기만. service_role 은 BYPASSRLS)
-- -----------------------------------------------------------------------------
create policy runs_select_owner_or_admin
  on public.runs for select
  to authenticated
  using (
    (
      (select public.is_active_user())
      and owner_id = (select auth.uid())
      and exists (
        select 1 from public.projects p
         where p.id = project_id
           and p.owner_id = (select auth.uid())
           and p.deleted_at is null
      )
    )
    or (select public.is_admin())
  );

create policy run_logs_select_owner_or_admin
  on public.run_logs for select
  to authenticated
  using (
    (
      (select public.is_active_user())
      and exists (
        select 1
          from public.runs r
          join public.projects p on p.id = r.project_id
         where r.id = run_id
           and r.owner_id = (select auth.uid())
           and p.owner_id = (select auth.uid())
           and p.deleted_at is null
      )
    )
    or (select public.is_admin())
  );

-- -----------------------------------------------------------------------------
-- 5. 내부 도우미
-- -----------------------------------------------------------------------------
-- run stage -> 단계 번호(private.step_states 의 o_step), 결과 stage, 앞 단계 결과 stage
create or replace function private.run_stage_step(p_stage text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_stage when 'analyze' then 2 when 'assess' then 3 when 'prd' then 4 end;
$$;

create or replace function private.run_artifact_stage(p_stage text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_stage when 'analyze' then 'analysis' when 'assess' then 'assessment' when 'prd' then 'prd' end;
$$;

create or replace function private.run_prev_artifact_stage(p_stage text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_stage when 'analyze' then 'input' when 'assess' then 'analysis' when 'prd' then 'assessment' end;
$$;

revoke execute on function private.run_stage_step(text) from public, anon, authenticated;
revoke execute on function private.run_artifact_stage(text) from public, anon, authenticated;
revoke execute on function private.run_prev_artifact_stage(text) from public, anon, authenticated;

-- 실행 시작 전 한도 검사 자리. 20261214001200_llm_usage.sql 이 같은 시그니처로 실제 검사(user_daily_limit·daily_limit)로 교체한다.
-- 이 파일만 적용된 상태에서는 검사하지 않는다.
create or replace function private.llm_check_start_quota(p_user_id uuid, p_setting public.llm_settings)
returns void
language plpgsql
set search_path = ''
as $$
begin
  return;
end;
$$;

revoke execute on function private.llm_check_start_quota(uuid, public.llm_settings) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. #44 agent_start_run(p_user_id, p_project_id, p_stage, p_prompt_version) -> runs 행
--    Edge Function(agent-run) 이 사용자 토큰을 검증한 뒤 그 사용자 id 로 호출한다(service_role 만 EXECUTE).
--    검사 순서: invalid_stage(22023) -> invalid_prompt_version(22023) -> forbidden(42501, 비활성)
--              -> not_found(P0002, 없음·타인) -> project_deleted(55000)
--              -> [heartbeat 180초 지난 running 은 failed(abandoned) 로 정리]
--              -> run_in_progress(55000) -> stale_input(55000, 앞 단계가 stale) -> stage_locked(55000, DETAIL lock_reason=)
--              -> no_active_setting(55000) -> user_daily_limit·daily_limit(54000, 0012 적용 후) -> 생성
--    LLM-06: 활성 설정의 id·provider·model(단계별 모델이 있으면 그 값)을 runs 와 state.llm 에 고정한다.
-- -----------------------------------------------------------------------------
create or replace function public.agent_start_run(
  p_user_id        uuid,
  p_project_id     uuid,
  p_stage          text,
  p_prompt_version text
)
returns public.runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proj   public.projects%rowtype;
  v_set    public.llm_settings%rowtype;
  v_run    public.runs%rowtype;
  v_id     uuid := gen_random_uuid();
  v_step   integer;
  v_state  text;
  v_reason text;
  v_prev   text;
  v_model  text;
  v_stale  record;
begin
  if p_stage is null or p_stage not in ('analyze', 'assess', 'prd') then
    raise exception 'invalid_stage' using errcode = '22023';
  end if;
  if p_prompt_version is not null
     and (char_length(p_prompt_version) < 1 or char_length(p_prompt_version) > 100
          or p_prompt_version !~ '^[A-Za-z0-9][A-Za-z0-9._:+-]*$') then
    raise exception 'invalid_prompt_version' using errcode = '22023';
  end if;

  if p_user_id is null or not exists (
    select 1 from public.profiles pr where pr.user_id = p_user_id and pr.status = 'active'
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_proj
    from public.projects p
   where p.id = p_project_id
     and p.owner_id = p_user_id
   for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_proj.deleted_at is not null then
    raise exception 'project_deleted' using errcode = '55000';
  end if;

  -- 함수가 죽어 running 으로 남은 실행 정리 (예약 작업 없이, C4)
  for v_stale in
    select r.id from public.runs r
     where r.project_id = v_proj.id
       and r.status = 'running'
       and r.heartbeat_at < now() - interval '180 seconds'
  loop
    insert into public.run_logs (run_id, type, summary, payload)
    values (v_stale.id, 'error', '응답 없이 180초가 지나 실행을 정리했습니다.',
            jsonb_build_object('error_code', 'abandoned'));
    update public.runs r
       set status = 'failed',
           error_code = 'abandoned',
           error_message = '실행이 응답 없이 중단되어 정리했습니다. 다시 시도해 주세요.',
           state = r.state || jsonb_build_object('status', 'failed')
     where r.id = v_stale.id;
  end loop;

  if exists (select 1 from public.runs r where r.project_id = v_proj.id and r.status = 'running') then
    raise exception 'run_in_progress' using errcode = '55000';
  end if;

  v_step := private.run_stage_step(p_stage);
  select s.o_state, s.o_lock_reason into v_state, v_reason
    from private.step_states(v_proj.id) s where s.o_step = v_step;
  select s.o_state into v_prev
    from private.step_states(v_proj.id) s where s.o_step = v_step - 1;

  if v_prev = 'stale' then
    raise exception 'stale_input' using errcode = '55000';
  end if;
  if v_state = 'locked' then
    raise exception 'stage_locked' using errcode = '55000', detail = 'lock_reason=' || coalesce(v_reason, '');
  end if;

  select * into v_set from public.llm_settings s where s.is_active limit 1;
  if not found then
    raise exception 'no_active_setting' using errcode = '55000';
  end if;

  perform private.llm_check_start_quota(p_user_id, v_set);

  v_model := coalesce(nullif(v_set.stage_models ->> p_stage, ''), v_set.model);

  begin
    insert into public.runs (
      id, project_id, owner_id, stage, status, state,
      setting_id, provider, model, prompt_version)
    values (
      v_id, v_proj.id, p_user_id, p_stage, 'running',
      jsonb_build_object(
        'run_id', v_id, 'project_id', v_proj.id, 'stage', p_stage,
        'status', 'running', 'iteration', 0,
        'llm', jsonb_build_object('setting_id', v_set.id, 'provider', v_set.provider, 'model', v_model),
        'inputs', '{}'::jsonb,
        'artifacts', jsonb_build_object('analysis', null, 'assessment', null, 'prd_md', null),
        'pending_questions', '[]'::jsonb,
        'tool_history', '[]'::jsonb,
        'errors', '[]'::jsonb),
      v_set.id, v_set.provider, v_model, p_prompt_version)
    returning * into v_run;
  exception when unique_violation then
    raise exception 'run_in_progress' using errcode = '55000';
  end;

  return v_run;
end;
$$;

revoke execute on function public.agent_start_run(uuid, uuid, text, text) from public, anon, authenticated;
grant  execute on function public.agent_start_run(uuid, uuid, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 7. #45 agent_save_artifact(p_run_id, p_stage, p_payload) -> {artifact_id, version}
--    항상 새 version insert (승인 없음, created_by null = 에이전트가 만든 결과). 기존 행 update 경로 없음(SEC-F-11).
--    p_stage 는 run 단계 이름(analyze/assess/prd) 또는 결과 이름(analysis/assessment/prd) 둘 다 받는다.
--    검사 순서: not_found(P0002) -> run_not_running(55000, running 아님 또는 취소 요청됨) -> stage_mismatch(55000)
--              -> invalid_payload(22023, 객체 아님) -> payload_too_long(22023, 256KB 초과)
--              -> project_deleted(55000) -> stale_input(55000, 실행 시작 뒤 앞 단계 결과가 바뀜)
--              -> stage_locked(55000, 앞 단계 승인이 풀림)
-- -----------------------------------------------------------------------------
create or replace function public.agent_save_artifact(
  p_run_id  uuid,
  p_stage   text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run      public.runs%rowtype;
  v_proj     public.projects%rowtype;
  v_astage   text;
  v_prev_upd timestamptz;
  v_state    text;
  v_version  integer;
  v_id       uuid;
begin
  select * into v_run from public.runs r where r.id = p_run_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_run.status <> 'running' or v_run.cancel_requested then
    raise exception 'run_not_running' using errcode = '55000';
  end if;

  v_astage := private.run_artifact_stage(v_run.stage);
  if p_stage is null or p_stage not in (v_run.stage, v_astage) then
    raise exception 'stage_mismatch' using errcode = '55000';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  if octet_length(p_payload::text) > 262144 then
    raise exception 'payload_too_long' using errcode = '22023';
  end if;

  select * into v_proj from public.projects p where p.id = v_run.project_id for update;
  if not found or v_proj.deleted_at is not null then
    raise exception 'project_deleted' using errcode = '55000';
  end if;

  select a.updated_at into v_prev_upd
    from public.artifacts a
   where a.project_id = v_proj.id and a.stage = private.run_prev_artifact_stage(v_run.stage)
   order by a.version desc
   limit 1;
  if v_prev_upd is null or v_prev_upd > v_run.started_at then
    raise exception 'stale_input' using errcode = '55000';
  end if;

  select s.o_state into v_state
    from private.step_states(v_proj.id) s
   where s.o_step = private.run_stage_step(v_run.stage);
  if v_state = 'locked' then
    raise exception 'stage_locked' using errcode = '55000';
  end if;

  select coalesce(max(a.version), 0) + 1 into v_version
    from public.artifacts a
   where a.project_id = v_proj.id and a.stage = v_astage;

  insert into public.artifacts (project_id, stage, version, payload, created_by)
  values (v_proj.id, v_astage, v_version, p_payload, null)
  returning id into v_id;

  return jsonb_build_object('artifact_id', v_id, 'version', v_version);
end;
$$;

revoke execute on function public.agent_save_artifact(uuid, text, jsonb) from public, anon, authenticated;
grant  execute on function public.agent_save_artifact(uuid, text, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- 8. #46 agent_finish_run(p_run_id, p_status, p_error_code, p_error_message, p_audit_action) -> runs 행
--    p_status: awaiting_approval | completed | failed | cancelled (그 밖 22023 invalid_status)
--    p_error_code: 형식(^[a-z][a-z0-9_]*$, ≤64)이 아니면 'internal' 로 바꾼다(자유 문자열 저장 금지)
--    p_error_message: 제어문자를 공백으로 바꾸고 200자로 자른다
--    p_audit_action: null 이 아니면 ^run\.[a-z_]+$ (≤60) 여야 하며(22023 invalid_value), audit_logs 1건
--                    actor_id = run 소유자, target = run id, detail {project_id, stage, error_code} (§6.3 권한 오류)
--    종료된 run 을 다시 종료하면 55000 run_not_running.
-- -----------------------------------------------------------------------------
create or replace function public.agent_finish_run(
  p_run_id        uuid,
  p_status        text,
  p_error_code    text,
  p_error_message text,
  p_audit_action  text
)
returns public.runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run  public.runs%rowtype;
  v_code text;
  v_msg  text;
begin
  if p_status is null or p_status not in ('awaiting_approval', 'completed', 'failed', 'cancelled') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if p_audit_action is not null
     and (char_length(p_audit_action) > 60 or p_audit_action !~ '^run\.[a-z_]+$') then
    raise exception 'invalid_value' using errcode = '22023';
  end if;

  select * into v_run from public.runs r where r.id = p_run_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_run.status <> 'running' then
    raise exception 'run_not_running' using errcode = '55000';
  end if;

  v_code := case
              when p_error_code is null then null
              when char_length(p_error_code) <= 64 and p_error_code ~ '^[a-z][a-z0-9_]*$' then p_error_code
              else 'internal'
            end;
  v_msg := case
             when p_error_message is null then null
             else left(btrim(regexp_replace(p_error_message, '[[:cntrl:]]+', ' ', 'g')), 200)
           end;

  update public.runs r
     set status        = p_status,
         error_code    = v_code,
         error_message = nullif(v_msg, ''),
         state         = r.state || jsonb_build_object('status', p_status)
   where r.id = v_run.id
  returning * into v_run;

  if p_audit_action is not null then
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_run.owner_id, p_audit_action, v_run.id::text,
            jsonb_build_object('project_id', v_run.project_id, 'stage', v_run.stage, 'error_code', v_code));
  end if;

  return v_run;
end;
$$;

revoke execute on function public.agent_finish_run(uuid, text, text, text, text) from public, anon, authenticated;
grant  execute on function public.agent_finish_run(uuid, text, text, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 9. #47 llm_claim_for_run(p_run_id) -> {provider, model, api_key}
--    그 실행에 고정된 설정(runs.setting_id)의 키를 Vault 에서 복호화한다(LLM-06: 활성 설정이 바뀌어도 유지).
--    provider·model 은 runs 의 스냅샷 값. 키 원문은 이 응답에만 있고 raise·로그·감사에 넣지 않는다.
--    오류: not_found(P0002) / run_not_running(55000) / setting_missing(55000, 설정 삭제됨) / no_key(55000)
--    한도 소비(llm_consume)는 하지 않는다 — Edge 가 Provider 요청 직전마다 따로 부른다(C6).
-- -----------------------------------------------------------------------------
create or replace function public.llm_claim_for_run(p_run_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.runs%rowtype;
  v_set public.llm_settings%rowtype;
  v_key text;
begin
  select * into v_run from public.runs r where r.id = p_run_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_run.status <> 'running' then
    raise exception 'run_not_running' using errcode = '55000';
  end if;

  select * into v_set from public.llm_settings s where s.id = v_run.setting_id;
  if not found then
    raise exception 'setting_missing' using errcode = '55000';
  end if;
  if v_set.key_secret_id is null then
    raise exception 'no_key' using errcode = '55000';
  end if;
  select ds.decrypted_secret into v_key from vault.decrypted_secrets ds where ds.id = v_set.key_secret_id;
  if v_key is null then
    raise exception 'no_key' using errcode = '55000';
  end if;

  return jsonb_build_object('provider', v_run.provider, 'model', v_run.model, 'api_key', v_key);
end;
$$;

revoke execute on function public.llm_claim_for_run(uuid) from public, anon, authenticated;
grant  execute on function public.llm_claim_for_run(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 10. #43 cancel_run(p_run_id) -> runs 행  (authenticated, 소유자만)
--     running 이면 cancel_requested = true (루프가 다음 plan·act 전에 확인하고 cancelled 로 끝낸다).
--     heartbeat 가 180초 지난 running(함수가 이미 죽음)은 바로 cancelled 로 끝낸다.
--     이미 끝난 run 이면 그대로 반환(멱등).
--     오류: forbidden(42501, 비로그인·비활성) / not_found(P0002, 없음·타인·삭제된 작업)
-- -----------------------------------------------------------------------------
create or replace function public.cancel_run(p_run_id uuid)
returns public.runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_run public.runs%rowtype;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select r.* into v_run
    from public.runs r
    join public.projects p on p.id = r.project_id
   where r.id = p_run_id
     and r.owner_id = v_uid
     and p.owner_id = v_uid
     and p.deleted_at is null
   for update of r;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if v_run.status <> 'running' then
    return v_run;
  end if;

  if v_run.heartbeat_at < now() - interval '180 seconds' then
    update public.runs r
       set cancel_requested = true,
           status = 'cancelled',
           state = r.state || jsonb_build_object('status', 'cancelled')
     where r.id = v_run.id
    returning * into v_run;
  elsif not v_run.cancel_requested then
    update public.runs r
       set cancel_requested = true
     where r.id = v_run.id
    returning * into v_run;
  end if;

  return v_run;
end;
$$;

revoke execute on function public.cancel_run(uuid) from public, anon, authenticated;
grant  execute on function public.cancel_run(uuid) to authenticated;

notify pgrst, 'reload schema';

-- 적용 확인 (SQL Editor, 읽기만 — U3). 기대값은 주석 오른쪽.
--   select has_table_privilege('service_role', 'public.runs', 'select')                       as runs_sel,      -- true
--          has_table_privilege('service_role', 'public.runs', 'insert')                       as runs_ins,      -- false
--          has_column_privilege('service_role', 'public.runs', 'state', 'update')             as runs_upd_state,-- true
--          has_column_privilege('service_role', 'public.runs', 'cancel_requested', 'update')  as runs_upd_cancel,-- false
--          has_table_privilege('service_role', 'public.run_logs', 'select')                   as logs_sel,      -- true
--          has_column_privilege('service_role', 'public.run_logs', 'payload', 'insert')       as logs_ins,      -- true
--          has_table_privilege('service_role', 'public.run_logs', 'update')                   as logs_upd,      -- false
--          has_table_privilege('authenticated', 'public.run_logs', 'insert')                  as auth_logs_ins; -- false
