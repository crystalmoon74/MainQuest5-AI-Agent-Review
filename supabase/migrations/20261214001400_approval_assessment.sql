-- =============================================================================
-- M3b-T21  승인 ②(판정 조정) + 승인 로그(①②③) + 승인 후 run 전이의 좁은 완화
--   사용자   approve_assessment(p_artifact_id, p_grade, p_score_changes, p_reason)   계약 #53·53'  authenticated
--   재정의   approve_artifact(p_artifact_id)  계약 #22  — 동작·오류 토큰 동일 + 승인 로그·run 전이(이월 D4)
--            runs_before_update()      — awaiting_approval -> completed 전이만, app.approving = 'on' 일 때 허용(C31)
--            run_logs_before_insert()  — type='approval' 은 app.approving = 'on' 이고 run 이 awaiting_approval·completed 일 때만
--   내부     private.approval_record(...)        승인 RPC 공용: 해당 단계 run 전이 + approval 로그 1행
--            private.assessment_score_path(...)  payload.units[i] 의 Cn 점수 위치
--            private.adjusted_report_md(...)      사람이 D/보류로 바꿨을 때 고정 문구 리포트
-- 근거: PRD v2.5 §4(승인 ② 조정 사유 필수 → 로그), §5.2 WS-04, §6.2(등급은 코드 — 사람 조정은 예외로 기록),
--       §11.1(run_logs 는 마스킹된 값만), §12 SEC-08, _workspace/M3b/01_planner_tasks.md "M3b-2 갱신" T21·C15·C31·C32,
--       backend changes 넘길 사항 6(T21)
-- 선행: 0100 ~ 1300 (1000 가드, 1100 runs·run_logs)
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행(1300 다음). 이 파일은 적용 후 수정하지 않는다.
-- 규칙: 함수는 모두 search_path = '' 이고 객체를 스키마로 한정한다. EXECUTE 는 먼저 모두 회수한 뒤 필요한 것만 준다.
--
-- 서비스 역할 권한: 이 파일은 테이블 권한을 바꾸지 않는다(runs·run_logs·artifacts 의 service_role 권한은 1100·0400 그대로).
--   app.approving 은 set_config(pg_catalog, PostgREST 미노출)로만 켜지므로 service_role 키로도 켤 수 없다.
--   이 설정을 켜는 함수: approve_artifact, approve_assessment(이 파일). 둘 다 authenticated 소유자 전용 definer.
--
-- 완화 범위 (C31, 이 밖은 1100 그대로 거부)
--   runs     : 종료 상태 행 update 는 여전히 run_not_running. 예외 하나 = awaiting_approval -> completed 이고
--              app.approving = 'on' 이고 status·state.status 외 어떤 컬럼도 바뀌지 않을 때. ended_at 은 루프 종료 시각 유지.
--   run_logs : 일반 type 은 running 일 때만(그대로). approval 은 app.approving = 'on' 그리고 run 이 awaiting_approval·completed.
--   approval 로그 payload = {artifact_id, version, stage, adjusted, from_grade, to_grade, reason_chars}.
--   조정 사유 원문은 run_logs 에 넣지 않는다(SQL 경로라 마스킹할 수 없음). 사유는 artifact.payload.adjustment·audit_logs 에만.
-- =============================================================================

create schema if not exists private;

-- -----------------------------------------------------------------------------
-- 1. runs_before_update 교체 (1100 + 승인 전이 예외)
-- -----------------------------------------------------------------------------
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
    -- 승인 RPC 만 쓰는 좁은 예외: awaiting_approval -> completed (상태와 state.status 만 바뀜)
    if old.status = 'awaiting_approval'
       and new.status = 'completed'
       and coalesce(current_setting('app.approving', true), '') = 'on'
       and new.state = old.state || jsonb_build_object('status', 'completed')
       and new.iteration = old.iteration
       and new.tokens_in = old.tokens_in
       and new.tokens_out = old.tokens_out
       and new.error_code is not distinct from old.error_code
       and new.error_message is not distinct from old.error_message
       and new.heartbeat_at = old.heartbeat_at
       and new.cancel_requested = old.cancel_requested then
      new.ended_at := old.ended_at;
      return new;
    end if;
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
-- 트리거 runs_before_update 는 1100 에서 이미 이 함수를 가리킨다(본문만 교체).

-- -----------------------------------------------------------------------------
-- 2. run_logs_before_insert 교체 (1100 + approval 은 승인 대기·완료 run 에만)
-- -----------------------------------------------------------------------------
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
    if v_status not in ('awaiting_approval', 'completed') then
      raise exception 'run_not_running' using errcode = '55000';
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

-- -----------------------------------------------------------------------------
-- 3. private.approval_record(p_art, p_source_created_at, p_adjusted, p_from_grade, p_to_grade, p_reason_chars)
--    승인 RPC 가 app.approving = 'on' 구간 안에서 부른다(아니면 approval_locked).
--    대상 run = 그 단계(analysis->analyze, assessment->assess, prd->prd)에서 결과를 만든 run:
--      status 가 awaiting_approval·completed 이고 started_at <= p_source_created_at(원래 결과 행의 생성 시각) 중 가장 최근.
--    찾으면 awaiting_approval 이면 completed 로 바꾸고 approval 로그 1행. 못 찾으면(SQL fixture 등) 아무것도 하지 않고 null.
--    반환: 대상 run id 또는 null
-- -----------------------------------------------------------------------------
create or replace function private.approval_record(
  p_art               public.artifacts,
  p_source_created_at timestamptz,
  p_adjusted          boolean,
  p_from_grade        text,
  p_to_grade          text,
  p_reason_chars      integer
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_run    public.runs%rowtype;
  v_rstage text;
  v_label  text;
  v_name   text;
  v_sum    text;
begin
  if coalesce(current_setting('app.approving', true), '') <> 'on' then
    raise exception 'approval_locked' using errcode = '55000';
  end if;

  v_rstage := case p_art.stage when 'analysis' then 'analyze' when 'assessment' then 'assess' when 'prd' then 'prd' end;
  v_label  := case p_art.stage when 'analysis' then '승인 ①' when 'assessment' then '승인 ②' when 'prd' then '승인 ③' end;
  v_name   := case p_art.stage when 'analysis' then '분석' when 'assessment' then '판정' when 'prd' then 'PRD' end;
  if v_rstage is null then
    return null;
  end if;

  select r.* into v_run
    from public.runs r
   where r.project_id = p_art.project_id
     and r.stage = v_rstage
     and r.status in ('awaiting_approval', 'completed')
     and r.started_at <= p_source_created_at
   order by r.started_at desc
   limit 1
   for update;
  if not found then
    return null;
  end if;

  if v_run.status = 'awaiting_approval' then
    update public.runs r
       set status = 'completed',
           state  = r.state || jsonb_build_object('status', 'completed')
     where r.id = v_run.id;
  end if;

  v_sum := v_label || ': 사용자가 ' || v_name || ' v' || p_art.version || '을(를) 승인했습니다.';
  if coalesce(p_adjusted, false) then
    v_sum := v_sum || ' (조정: 등급 ' || coalesce(p_from_grade, '없음') || ' -> ' || coalesce(p_to_grade, '없음') || ')';
  end if;

  insert into public.run_logs (run_id, type, tool, summary, payload)
  values (v_run.id, 'approval', null, v_sum,
          jsonb_build_object(
            'artifact_id',  p_art.id,
            'version',      p_art.version,
            'stage',        p_art.stage,
            'adjusted',     coalesce(p_adjusted, false),
            'from_grade',   p_from_grade,
            'to_grade',     p_to_grade,
            'reason_chars', coalesce(p_reason_chars, 0)));

  return v_run.id;
end;
$$;

revoke execute on function private.approval_record(public.artifacts, timestamptz, boolean, text, text, integer)
  from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. private.assessment_score_path(p_payload, p_unit, p_criterion) -> text[] | null
--    payload.units[p_unit](0부터)의 Cn 점수(숫자) 위치. T19 payload 모양이 확정되기 전이라 세 형태를 받는다:
--      scores = {"C1": 3, ...}                       -> {units,i,scores,C1}
--      scores = {"C1": {"score": 3, ...}, ...}       -> {units,i,scores,C1,score}
--      scores = [{"code"|"criterion": "C1", "score": 3, ...}, ...]  -> {units,i,scores,j,score}
--    숫자 점수가 없으면 null(호출 쪽에서 invalid_adjustment).
-- -----------------------------------------------------------------------------
create or replace function private.assessment_score_path(p_payload jsonb, p_unit integer, p_criterion text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_scores jsonb;
  v_j      integer;
begin
  if jsonb_typeof(p_payload -> 'units') is distinct from 'array'
     or p_unit is null or p_unit < 0 or p_unit >= jsonb_array_length(p_payload -> 'units') then
    return null;
  end if;

  v_scores := p_payload -> 'units' -> p_unit -> 'scores';

  if jsonb_typeof(v_scores) = 'object' then
    if jsonb_typeof(v_scores -> p_criterion) = 'number' then
      return array['units', p_unit::text, 'scores', p_criterion];
    end if;
    if jsonb_typeof(v_scores -> p_criterion) = 'object'
       and jsonb_typeof(v_scores -> p_criterion -> 'score') = 'number' then
      return array['units', p_unit::text, 'scores', p_criterion, 'score'];
    end if;
    return null;
  end if;

  if jsonb_typeof(v_scores) = 'array' then
    select (e.ord - 1)::integer into v_j
      from jsonb_array_elements(v_scores) with ordinality as e(val, ord)
     where jsonb_typeof(e.val) = 'object'
       and coalesce(e.val ->> 'code', e.val ->> 'criterion') = p_criterion
       and jsonb_typeof(e.val -> 'score') = 'number'
     order by e.ord
     limit 1;
    if v_j is null then
      return null;
    end if;
    return array['units', p_unit::text, 'scores', v_j::text, 'score'];
  end if;

  return null;
end;
$$;

revoke execute on function private.assessment_score_path(jsonb, integer, text) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. private.adjusted_report_md(p_to_grade, p_from_grade, p_reason) -> text
--    사람이 승인 ②에서 D/보류로 바꿨는데 payload 에 report_md 가 없을 때 넣는 고정 문구(LLM 없음, C32).
--    화면은 renderMarkdown(정화)으로만 표시한다(T24). 사유의 줄바꿈은 공백으로 바꾼다.
-- -----------------------------------------------------------------------------
create or replace function private.adjusted_report_md(p_to_grade text, p_from_grade text, p_reason text)
returns text
language sql
immutable
set search_path = ''
as $$
  select '# 부적합 리포트 (담당자 조정)' || E'\n\n'
      || '- 최종 등급: ' || case p_to_grade
                              when 'D'    then 'D (사람 수행 유지 — Agent 전환 부적합)'
                              when 'HOLD' then '보류 (핵심 정보 부족으로 판정 보류)'
                              else coalesce(p_to_grade, '없음')
                            end || E'\n'
      || '- AI 판정 등급(조정 전): ' || coalesce(case p_from_grade when 'HOLD' then '보류' else p_from_grade end, '없음') || E'\n'
      || '- 조정 사유: ' || regexp_replace(coalesce(p_reason, ''), '[\r\n\t]+', ' ', 'g') || E'\n\n'
      || '이 리포트는 승인 ② 단계에서 담당자가 등급을 조정하면서 자동으로 만든 고정 문구입니다. '
      || '단위 작업별 점수와 근거는 판정 결과의 점수표를 참고하세요. 이 작업은 PRD 단계로 넘어가지 않고 종료(부적합)됩니다.';
$$;

revoke execute on function private.adjusted_report_md(text, text, text) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. approve_artifact(p_artifact_id) 재정의 — 계약 #22 (검사 순서·오류 토큰·반환 동일)
--    추가: 승인 구간(app.approving)에서 private.approval_record — 결과를 만든 run 을 completed 로, approval 로그 1행.
--    이미 승인된 행은 그대로 반환(멱등, 로그 추가 없음).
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
  v_grade   text;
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

  if v_art.stage = 'assessment' then
    v_grade := v_art.payload ->> 'grade';
  end if;

  -- SEC-F-11: 승인 컬럼 쓰기·승인 로그·승인 후 run 전이는 이 구간에서만 허용된다(트리거가 확인).
  perform set_config('app.approving', 'on', true);

  update public.artifacts a
     set approved_by = v_uid,
         approved_at = now()
   where a.id = v_art.id
  returning * into v_art;

  perform private.approval_record(v_art, v_art.created_at, false, v_grade, v_grade, 0);

  perform set_config('app.approving', 'off', true);

  return v_art;
end;
$$;

revoke execute on function public.approve_artifact(uuid) from public, anon, authenticated;
grant  execute on function public.approve_artifact(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 7. approve_assessment(p_artifact_id, p_grade, p_score_changes, p_reason) -> artifacts — 계약 #53·53'
--    p_grade          null | 'A' | 'B' | 'C' | 'D' | 'HOLD'  (null = 지금 등급 유지)
--    p_score_changes  null | [] | [{unit: 정수(payload.units 배열 위치, 0부터), criterion: 'C1'..'C8', score: 0..5 정수}] 최대 64건
--    p_reason         조정이 있으면 앞뒤 공백 제거 후 10~1,000자, 제어문자(탭·LF·CR 제외) 없음
--
--    "조정" = 등급이 지금 값과 다르거나, 점수 변경 중 지금 값과 다른 것이 하나라도 있음(같은 값은 무시).
--    조정 없음 -> approve_artifact 와 같은 승인(같은 version).
--    조정 있음 -> 변경을 적용한 새 version 을 insert 하면서 같은 트랜잭션에서 승인(app.approving).
--               payload.grade = 사람이 고른 등급 그대로(점수만 바꿔도 SQL 이 등급을 다시 계산하지 않음, C15),
--               payload.adjustment = {by, at, reason, from_grade, to_grade, from_version, changes:[{unit, criterion, from, to}]},
--               최종 등급이 D/HOLD 이고 report_md 가 비어 있으면 고정 문구 리포트, A/B/C 이면 report_md 제거(D/HOLD 전용 필드).
--               단위 등급·신뢰도·rule_log 등 규칙 엔진 산출 필드는 바꾸지 않는다(조정 기록은 adjustment 로 남음).
--               audit_logs('assessment.adjust', detail 에 사유 포함). run_logs approval 에는 사유 글자 수만.
--    검사 순서: forbidden(42501) -> not_found(P0002, 없음·타인) -> project_deleted(55000) -> invalid_stage(22023, assessment 아님)
--              -> not_latest(55000) -> stage_locked(55000) -> stale(55000) -> run_in_progress(55000, assess run 실행 중)
--              -> invalid_adjustment(22023, 등급 값·점수 변경 형식·없는 단위/기준)
--              -> [이미 승인됨: 조정 있으면 already_approved(55000), 없으면 그대로 반환(멱등)]
--              -> invalid_adjustment(22023, 최종 등급이 허용 값이 아님 — DETAIL grade_missing)
--              -> [조정 있음] reason_required(22023, 10자 미만) -> reason_too_long(22023, 1,000자 초과) -> invalid_text(22023)
--              -> payload_too_long(22023, 256KB 초과)
-- -----------------------------------------------------------------------------
create or replace function public.approve_assessment(
  p_artifact_id   uuid,
  p_grade         text,
  p_score_changes jsonb,
  p_reason        text
)
returns public.artifacts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_art        public.artifacts%rowtype;
  v_new        public.artifacts%rowtype;
  v_owner      uuid;
  v_deleted    timestamptz;
  v_latest     integer;
  v_state      text;
  v_payload    jsonb;
  v_changes    jsonb := '[]'::jsonb;
  v_c          jsonb;
  v_unit_n     numeric;
  v_score_n    numeric;
  v_unit       integer;
  v_crit       text;
  v_path       text[];
  v_old        numeric;
  v_seen       text[] := array[]::text[];
  v_from_grade text;
  v_to_grade   text;
  v_adjusted   boolean;
  v_reason     text;
  v_now        timestamptz;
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

  select a.* into v_art from public.artifacts a where a.id = p_artifact_id;

  if v_art.stage <> 'assessment' then
    raise exception 'invalid_stage' using errcode = '22023';
  end if;

  select max(a.version) into v_latest
    from public.artifacts a
   where a.project_id = v_art.project_id and a.stage = 'assessment';
  if v_art.version <> v_latest then
    raise exception 'not_latest' using errcode = '55000';
  end if;

  select s.o_state into v_state
    from private.step_states(v_art.project_id) s
   where s.o_step = 3;
  if v_state = 'locked' then
    raise exception 'stage_locked' using errcode = '55000';
  end if;
  if v_state = 'stale' then
    raise exception 'stale' using errcode = '55000';
  end if;

  if exists (
    select 1 from public.runs r
     where r.project_id = v_art.project_id and r.stage = 'assess' and r.status = 'running'
  ) then
    raise exception 'run_in_progress' using errcode = '55000';
  end if;

  -- 등급 값
  if p_grade is not null and p_grade not in ('A', 'B', 'C', 'D', 'HOLD') then
    raise exception 'invalid_adjustment' using errcode = '22023', detail = 'grade';
  end if;

  -- 점수 변경 (형식 검사 -> 위치 확인 -> 다른 값만 적용)
  v_payload := v_art.payload;
  if p_score_changes is not null and jsonb_typeof(p_score_changes) <> 'null' then
    if jsonb_typeof(p_score_changes) <> 'array' or jsonb_array_length(p_score_changes) > 64 then
      raise exception 'invalid_adjustment' using errcode = '22023', detail = 'score_changes';
    end if;
    for v_c in select e.value from jsonb_array_elements(p_score_changes) e loop
      if jsonb_typeof(v_c) is distinct from 'object'
         or (select count(*) from jsonb_object_keys(v_c)) <> 3
         or jsonb_typeof(v_c -> 'unit') is distinct from 'number'
         or jsonb_typeof(v_c -> 'criterion') is distinct from 'string'
         or jsonb_typeof(v_c -> 'score') is distinct from 'number' then
        raise exception 'invalid_adjustment' using errcode = '22023', detail = 'score_change_shape';
      end if;
      v_unit_n  := (v_c ->> 'unit')::numeric;
      v_score_n := (v_c ->> 'score')::numeric;
      v_crit    := v_c ->> 'criterion';
      if v_unit_n <> trunc(v_unit_n) or v_unit_n < 0 or v_unit_n > 999
         or v_score_n <> trunc(v_score_n) or v_score_n < 0 or v_score_n > 5
         or v_crit not in ('C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8') then
        raise exception 'invalid_adjustment' using errcode = '22023', detail = 'score_change_value';
      end if;
      v_unit := v_unit_n::integer;
      if (v_unit::text || ':' || v_crit) = any (v_seen) then
        raise exception 'invalid_adjustment' using errcode = '22023', detail = 'score_change_duplicate';
      end if;
      v_seen := v_seen || (v_unit::text || ':' || v_crit);

      v_path := private.assessment_score_path(v_art.payload, v_unit, v_crit);
      if v_path is null then
        raise exception 'invalid_adjustment' using errcode = '22023', detail = 'score_change_target';
      end if;
      v_old := (v_art.payload #>> v_path)::numeric;
      if v_old <> v_score_n then
        v_payload := jsonb_set(v_payload, v_path, to_jsonb(v_score_n::integer));
        v_changes := v_changes || jsonb_build_array(jsonb_build_object(
                       'unit', v_unit, 'criterion', v_crit, 'from', v_old, 'to', v_score_n::integer));
      end if;
    end loop;
  end if;

  v_from_grade := case when jsonb_typeof(v_art.payload -> 'grade') = 'string' then v_art.payload ->> 'grade' end;
  v_to_grade   := coalesce(p_grade, v_from_grade);
  v_adjusted   := (v_to_grade is distinct from v_from_grade) or jsonb_array_length(v_changes) > 0;

  if v_art.approved_at is not null then
    if v_adjusted then
      raise exception 'already_approved' using errcode = '55000';
    end if;
    return v_art;
  end if;

  if v_to_grade is null or v_to_grade not in ('A', 'B', 'C', 'D', 'HOLD') then
    raise exception 'invalid_adjustment' using errcode = '22023', detail = 'grade_missing';
  end if;

  -- 조정 없음: 그대로 승인 (같은 version)
  if not v_adjusted then
    perform set_config('app.approving', 'on', true);

    update public.artifacts a
       set approved_by = v_uid,
           approved_at = now()
     where a.id = v_art.id
    returning * into v_art;

    perform private.approval_record(v_art, v_art.created_at, false, v_from_grade, v_to_grade, 0);

    perform set_config('app.approving', 'off', true);
    return v_art;
  end if;

  -- 조정 있음: 사유 필수
  v_reason := btrim(coalesce(p_reason, ''), E' \t\r\n');
  if char_length(v_reason) < 10 then
    raise exception 'reason_required' using errcode = '22023';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'reason_too_long' using errcode = '22023';
  end if;
  if v_reason ~ '[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]' then
    raise exception 'invalid_text' using errcode = '22023';
  end if;

  v_now := now();
  v_payload := v_payload || jsonb_build_object(
    'grade', v_to_grade,
    'adjustment', jsonb_build_object(
      'by',           v_uid,
      'at',           v_now,
      'reason',       v_reason,
      'from_grade',   v_from_grade,
      'to_grade',     v_to_grade,
      'from_version', v_art.version,
      'changes',      v_changes));

  if v_to_grade in ('D', 'HOLD') then
    if jsonb_typeof(v_payload -> 'report_md') is distinct from 'string'
       or btrim(v_payload ->> 'report_md') = '' then
      v_payload := v_payload || jsonb_build_object(
        'report_md', private.adjusted_report_md(v_to_grade, v_from_grade, v_reason));
    end if;
  else
    v_payload := v_payload - 'report_md';
  end if;

  if octet_length(v_payload::text) > 262144 then
    raise exception 'payload_too_long' using errcode = '22023';
  end if;

  perform set_config('app.approving', 'on', true);

  insert into public.artifacts (project_id, stage, version, payload, created_by, approved_by, approved_at)
  values (v_art.project_id, 'assessment', v_latest + 1, v_payload, v_uid, v_uid, v_now)
  returning * into v_new;

  -- 대상 run 은 원래 결과(v_art)를 만든 run
  perform private.approval_record(v_new, v_art.created_at, true, v_from_grade, v_to_grade, char_length(v_reason));

  perform set_config('app.approving', 'off', true);

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_uid, 'assessment.adjust', v_new.id::text,
          jsonb_build_object(
            'project_id',   v_art.project_id,
            'from_version', v_art.version,
            'to_version',   v_new.version,
            'from_grade',   v_from_grade,
            'to_grade',     v_to_grade,
            'changes',      v_changes,
            'reason',       v_reason));

  return v_new;
end;
$$;

revoke execute on function public.approve_assessment(uuid, text, jsonb, text) from public, anon, authenticated;
grant  execute on function public.approve_assessment(uuid, text, jsonb, text) to authenticated;

notify pgrst, 'reload schema';

-- 적용 확인 (SQL Editor, 읽기만 — U18). 기대값은 주석 오른쪽.
--   select has_function_privilege('authenticated', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute') as auth_appr2,  -- true
--          has_function_privilege('anon', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute')          as anon_appr2,  -- false
--          has_function_privilege('service_role', 'public.approve_assessment(uuid,text,jsonb,text)', 'execute')  as svc_appr2,   -- false
--          has_function_privilege('authenticated', 'private.approval_record(public.artifacts,timestamptz,boolean,text,text,integer)', 'execute') as auth_rec, -- false
--          has_table_privilege('service_role', 'public.runs', 'insert')                                          as svc_runs_ins,-- false (변화 없음)
--          has_column_privilege('service_role', 'public.runs', 'status', 'update')                               as svc_runs_st, -- true  (변화 없음)
--          has_table_privilege('service_role', 'public.run_logs', 'update')                                      as svc_logs_upd;-- false (변화 없음)
