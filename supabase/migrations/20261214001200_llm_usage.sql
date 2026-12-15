-- =============================================================================
-- M3b-T5  LLM 호출 한도(LLM-07, SEC-06, AC-15) + SEC-F-17 + SEC-F-20
--   테이블   llm_usage(day, scope, subject, bucket, kind, count)  — API 역할·service_role 직접 권한 없음
--   서비스   #47 llm_consume(p_user_id, p_run_id, p_setting_id, p_kind) -> {ok, reason?, retry_after?, reset_at?, limit?, used?}
--   사용자   #50 get_my_llm_usage() -> {used, limit, reset_at, active}
--   교체     private.llm_check_start_quota (0011 의 자리 함수를 실제 검사로) -> agent_start_run 이 사용
--   F-17     llm_settings.last_claim_at 추가, llm_settings_before_update 무시 목록에 추가,
--            llm_claim_test 재정의: 시그니처 (p_setting_id uuid, p_admin_id uuid default null),
--            간격 검사는 greatest(last_claim_at, last_test_at)(키 교체로 지워지지 않음), kind='test' 로 한도 소비,
--            관리자별 일일 연결 테스트 30회(54000 test_daily_limit)
--   F-20     llm_settings after delete 트리거가 Vault 비밀도 삭제(RPC·SQL Editor 공통)
-- 근거: PRD v2.5 §5.6 LLM-07, §12 SEC-06, §9 llm_usage, 작업표 판단 7·C6·C8, 계약 #47·#50·테이블 표,
--       _workspace/M3a/04_security-reviewer_findings.md SEC-F-17·SEC-F-20
-- 선행: 0100 ~ 1100. Postgres 15 이상(unique nulls not distinct) — 아래 0번 확인.
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행. 이 파일은 적용 후 수정하지 않는다.
--
-- 카운터 규칙 (날짜 경계 Asia/Seoul 자정, Provider HTTP 요청 1건 = 1, 재시도도 1건 — C6)
--   scope        subject       bucket            kind            한도(설정 값)
--   user         사용자 id      null              generate        per_user_daily_limit (사용자·날짜 단위, 설정과 무관 — C8)
--   admin_test   관리자 id      null              test            30/일 (상수 c_admin_test_daily)
--   global       설정 id        null              generate+test   daily_limit (설정=키 단위. Provider 쿼터가 키 단위이므로)
--   minute       설정 id        분 시작 시각       generate+test   rpm
--   (계약 표는 subject 를 "uuid null"로만 적었다. global·minute 의 subject 를 설정 id 로 정했다 — changes 참고)
--   한도를 넘으면 증가하지 않고 {ok:false} 를 돌려준다(예외 아님). 모든 소비는 전역 advisory lock 으로 직렬화.
--
-- 권한 요약
--   llm_usage: anon·authenticated·service_role 모두 테이블 권한 없음, RLS 켜고 정책 없음.
--   -- service_role: 접근 없음 (llm_consume·get_my_llm_usage·llm_claim_test 등 definer 함수만 읽고 쓴다)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. 선행 확인
-- -----------------------------------------------------------------------------
do $$
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'Postgres 15 이상이 필요합니다(unique nulls not distinct). 현재 %', current_setting('server_version');
  end if;
  if to_regclass('public.runs') is null then
    raise exception '20261214001100_runs.sql 을 먼저 적용하세요.';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 1. llm_usage
-- -----------------------------------------------------------------------------
create table public.llm_usage (
  id          bigint      generated always as identity primary key,
  day         date        not null,
  scope       text        not null,
  subject     uuid,
  bucket      timestamptz,
  kind        text        not null,
  count       integer     not null default 0,
  updated_at  timestamptz not null default now(),
  constraint llm_usage_scope_chk  check (scope in ('user', 'global', 'minute', 'admin_test')),
  constraint llm_usage_kind_chk   check (kind in ('generate', 'test')),
  constraint llm_usage_count_chk  check (count >= 0),
  constraint llm_usage_bucket_chk check ((scope = 'minute') = (bucket is not null)),
  constraint llm_usage_key unique nulls not distinct (day, scope, subject, bucket, kind)
);

comment on table public.llm_usage is
  'LLM 호출 카운터(LLM-07). 직접 권한 없음(service_role 포함). llm_consume 이 원자 증가, get_my_llm_usage 가 본인 값만 조회.';

alter table public.llm_usage enable row level security;
-- 정책 없음(의도). anon·authenticated 권한 없음.
revoke all on table public.llm_usage from public, anon, authenticated, service_role;
-- service_role: 접근 없음 (definer 함수만)

-- -----------------------------------------------------------------------------
-- 2. 내부 도우미
-- -----------------------------------------------------------------------------
create or replace function private.llm_seoul_day(p_ts timestamptz)
returns date
language sql
stable
set search_path = ''
as $$
  select (p_ts at time zone 'Asia/Seoul')::date;
$$;

-- 그 날의 다음 자정(서울) — 'YYYY-MM-DDT00:00:00+09:00'
create or replace function private.llm_reset_at_text(p_day date)
returns text
language sql
immutable
set search_path = ''
as $$
  select to_char((p_day + 1)::timestamp, 'YYYY-MM-DD') || 'T00:00:00+09:00';
$$;

create or replace function private.llm_usage_get(
  p_day date, p_scope text, p_subject uuid, p_bucket timestamptz, p_kinds text[]
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(u.count), 0)::integer
    from public.llm_usage u
   where u.day = p_day
     and u.scope = p_scope
     and u.subject is not distinct from p_subject
     and u.bucket is not distinct from p_bucket
     and u.kind = any (p_kinds);
$$;

create or replace function private.llm_usage_bump(
  p_day date, p_scope text, p_subject uuid, p_bucket timestamptz, p_kind text
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.llm_usage as u (day, scope, subject, bucket, kind, count)
  values (p_day, p_scope, p_subject, p_bucket, p_kind, 1)
  on conflict on constraint llm_usage_key
  do update set count = u.count + 1, updated_at = now();
$$;

revoke execute on function private.llm_seoul_day(timestamptz) from public, anon, authenticated;
revoke execute on function private.llm_reset_at_text(date) from public, anon, authenticated;
revoke execute on function private.llm_usage_get(date, text, uuid, timestamptz, text[]) from public, anon, authenticated, service_role;
revoke execute on function private.llm_usage_bump(date, text, uuid, timestamptz, text) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. #47 llm_consume(p_user_id, p_run_id, p_setting_id, p_kind)  — service_role 만
--    Provider HTTP 요청 직전마다 1회 호출(재시도 포함, C6).
--    generate: p_user_id(실행 소유자)·p_run_id(running) 필수, run 의 setting_id 와 p_setting_id 가 같아야 함
--    test:     p_user_id = 관리자 id(null 이면 "미상" 한 묶음으로 같은 30회 한도), p_run_id 는 null
--    검사 순서(첫 실패에서 멈추고 증가하지 않음):
--      generate: user_daily_limit -> daily_limit -> rate_limited
--      test:     test_daily_limit -> daily_limit -> rate_limited
--    반환: 성공 {ok:true, used, limit, reset_at}
--          실패 {ok:false, reason, reset_at, limit?, used?} / rate_limited 는 {ok:false, reason, retry_after(1~60)}
--    오류(예외): invalid_kind·invalid_value(22023) / setting_missing(55000) / not_found(P0002) / run_not_running(55000)
-- -----------------------------------------------------------------------------
create or replace function public.llm_consume(
  p_user_id    uuid,
  p_run_id     uuid,
  p_setting_id uuid,
  p_kind       text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_admin_test_daily constant integer := 30;
  v_now    timestamptz := clock_timestamp();
  v_day    date;
  v_bucket timestamptz;
  v_reset  text;
  v_set    public.llm_settings%rowtype;
  v_run    public.runs%rowtype;
  v_scope  text;
  v_limit  integer;
  v_used   integer;
  v_global integer;
  v_minute integer;
  v_retry  integer;
begin
  if p_kind is null or p_kind not in ('generate', 'test') then
    raise exception 'invalid_kind' using errcode = '22023';
  end if;
  if p_kind = 'generate' and (p_user_id is null or p_run_id is null) then
    raise exception 'invalid_value' using errcode = '22023';
  end if;
  if p_kind = 'test' and p_run_id is not null then
    raise exception 'invalid_value' using errcode = '22023';
  end if;

  select * into v_set from public.llm_settings s where s.id = p_setting_id;
  if not found then
    raise exception 'setting_missing' using errcode = '55000';
  end if;

  if p_run_id is not null then
    select * into v_run from public.runs r where r.id = p_run_id;
    if not found then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    if v_run.status <> 'running' then
      raise exception 'run_not_running' using errcode = '55000';
    end if;
    if v_run.owner_id <> p_user_id or v_run.setting_id is distinct from p_setting_id then
      raise exception 'invalid_value' using errcode = '22023';
    end if;
  end if;

  -- 모든 소비를 직렬화(동시 요청이 같은 값을 보고 함께 통과하는 경합 방지). 트랜잭션 끝에서 풀린다.
  perform pg_advisory_xact_lock(hashtextextended('mq5.llm_usage', 0));

  v_day    := private.llm_seoul_day(v_now);
  v_bucket := date_trunc('minute', v_now);
  v_reset  := private.llm_reset_at_text(v_day);

  if p_kind = 'generate' then
    v_scope := 'user';
    v_limit := v_set.per_user_daily_limit;
    v_used  := private.llm_usage_get(v_day, 'user', p_user_id, null, array['generate']);
    if v_used >= v_limit then
      return jsonb_build_object('ok', false, 'reason', 'user_daily_limit', 'reset_at', v_reset, 'limit', v_limit, 'used', v_used);
    end if;
  else
    v_scope := 'admin_test';
    v_limit := c_admin_test_daily;
    v_used  := private.llm_usage_get(v_day, 'admin_test', p_user_id, null, array['test']);
    if v_used >= v_limit then
      return jsonb_build_object('ok', false, 'reason', 'test_daily_limit', 'reset_at', v_reset, 'limit', v_limit, 'used', v_used);
    end if;
  end if;

  v_global := private.llm_usage_get(v_day, 'global', v_set.id, null, array['generate', 'test']);
  if v_global >= v_set.daily_limit then
    return jsonb_build_object('ok', false, 'reason', 'daily_limit', 'reset_at', v_reset);
  end if;

  v_minute := private.llm_usage_get(v_day, 'minute', v_set.id, v_bucket, array['generate', 'test']);
  if v_minute >= v_set.rpm then
    v_retry := least(60, greatest(1, ceil(extract(epoch from (v_bucket + interval '1 minute' - v_now)))::integer));
    return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retry_after', v_retry);
  end if;

  perform private.llm_usage_bump(v_day, v_scope,   p_user_id, null,     p_kind);
  perform private.llm_usage_bump(v_day, 'global',  v_set.id,  null,     p_kind);
  perform private.llm_usage_bump(v_day, 'minute',  v_set.id,  v_bucket, p_kind);

  -- 지난 분 단위 행 정리(가끔만, 이틀 전 것)
  if random() < 0.02 then
    delete from public.llm_usage u where u.scope = 'minute' and u.day < v_day - 1;
  end if;

  return jsonb_build_object('ok', true, 'used', v_used + 1, 'limit', v_limit, 'reset_at', v_reset);
end;
$$;

revoke execute on function public.llm_consume(uuid, uuid, uuid, text) from public, anon, authenticated;
grant  execute on function public.llm_consume(uuid, uuid, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- 4. 실행 시작 전 한도 검사 (0011 자리 함수 교체). agent_start_run(definer) 안에서만 호출.
--    남은 사용자 일일 한도가 0이면 54000 user_daily_limit, DETAIL 'reset_at=<서울 자정>;limit=<n>;used=<n>'
--    설정(키)의 전체 일일 한도가 0이면 54000 daily_limit, DETAIL 'reset_at=<서울 자정>'
-- -----------------------------------------------------------------------------
create or replace function private.llm_check_start_quota(p_user_id uuid, p_setting public.llm_settings)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day   date := private.llm_seoul_day(clock_timestamp());
  v_reset text;
  v_used  integer;
  v_glob  integer;
begin
  v_reset := private.llm_reset_at_text(v_day);
  v_used  := private.llm_usage_get(v_day, 'user', p_user_id, null, array['generate']);
  if v_used >= p_setting.per_user_daily_limit then
    raise exception 'user_daily_limit' using errcode = '54000',
      detail = format('reset_at=%s;limit=%s;used=%s', v_reset, p_setting.per_user_daily_limit, v_used);
  end if;
  v_glob := private.llm_usage_get(v_day, 'global', p_setting.id, null, array['generate', 'test']);
  if v_glob >= p_setting.daily_limit then
    raise exception 'daily_limit' using errcode = '54000', detail = 'reset_at=' || v_reset;
  end if;
end;
$$;

revoke execute on function private.llm_check_start_quota(uuid, public.llm_settings) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. #50 get_my_llm_usage() -> {used, limit, reset_at, active}  (authenticated, 본인 값만)
--    limit 은 활성 설정의 per_user_daily_limit, 활성 설정이 없으면 null·active false.
-- -----------------------------------------------------------------------------
create or replace function public.get_my_llm_usage()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_day   date := private.llm_seoul_day(clock_timestamp());
  v_limit integer;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select s.per_user_daily_limit into v_limit from public.llm_settings s where s.is_active limit 1;

  return jsonb_build_object(
    'used',     private.llm_usage_get(v_day, 'user', v_uid, null, array['generate']),
    'limit',    v_limit,
    'reset_at', private.llm_reset_at_text(v_day),
    'active',   v_limit is not null);
end;
$$;

revoke execute on function public.get_my_llm_usage() from public, anon, authenticated;
grant  execute on function public.get_my_llm_usage() to authenticated;

-- -----------------------------------------------------------------------------
-- 6. SEC-F-17: last_claim_at + llm_settings_before_update(무시 목록) + llm_claim_test 재정의
-- -----------------------------------------------------------------------------
alter table public.llm_settings add column if not exists last_claim_at timestamptz;
comment on column public.llm_settings.last_claim_at is
  '마지막 연결 테스트 시작 시각(F-17). 키 교체로 지워지지 않으며 10초 간격 검사에 쓴다. 응답에 내보내지 않는다.';

-- 0600 과 같고 v_ignore 에 last_claim_at 만 추가(연결 테스트가 updated_at·updated_by 를 바꾸지 않게)
create or replace function public.llm_settings_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ignore constant text[] := array['last_test_at', 'last_test_ok', 'last_test_latency_ms', 'last_test_error',
                                    'last_claim_at', 'updated_at', 'updated_by'];
begin
  if new.id is distinct from old.id or new.created_at is distinct from old.created_at then
    raise exception 'llm_setting_immutable_column' using errcode = '55000';
  end if;
  if new.provider is distinct from old.provider then
    raise exception 'invalid_provider' using errcode = '22023';
  end if;

  if new.key_secret_id is distinct from old.key_secret_id
     or new.key_hint is distinct from old.key_hint then
    new.last_test_at         := null;
    new.last_test_ok         := null;
    new.last_test_latency_ms := null;
    new.last_test_error      := null;
  end if;

  if (to_jsonb(new) - v_ignore) is distinct from (to_jsonb(old) - v_ignore) then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  end if;
  return new;
end;
$$;

revoke execute on function public.llm_settings_before_update() from public, anon, authenticated;

-- 시그니처가 바뀌므로 옛 함수를 지운다(같은 이름 오버로드가 남으면 PostgREST 호출이 모호해진다 PGRST203).
-- 배포된 llm-proxy(M3a)는 {p_setting_id} 만 보내므로 p_admin_id 기본값 null 로 계속 동작한다(관리자 미상 묶음 30회).
drop function if exists public.llm_claim_test(uuid);

--   llm_claim_test(p_setting_id, p_admin_id) -> {provider, model, api_key}  (service_role 만)
--   검사 순서: forbidden(42501, p_admin_id 가 active admin 이 아님) -> not_found(P0002)
--             -> test_throttled(55000, DETAIL retry_after=, greatest(last_claim_at, last_test_at) 기준 10초)
--             -> no_key(55000) -> 한도: test_daily_limit(54000, DETAIL reset_at=) / daily_limit(54000, DETAIL reset_at=)
--                / rate_limited(54000, DETAIL retry_after=) -> 복호화 -> last_test_at·last_claim_at = now()
create or replace function public.llm_claim_test(p_setting_id uuid, p_admin_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cur  public.llm_settings%rowtype;
  v_key  text;
  v_wait integer;
  v_last timestamptz;
  v_use  jsonb;
begin
  if p_admin_id is not null and not exists (
    select 1 from public.profiles pr
     where pr.user_id = p_admin_id and pr.role = 'admin' and pr.status = 'active'
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_cur from public.llm_settings s where s.id = p_setting_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  v_last := greatest(v_cur.last_claim_at, v_cur.last_test_at);
  if v_last is not null and v_last > now() - interval '10 seconds' then
    v_wait := greatest(1, ceil(extract(epoch from (v_last + interval '10 seconds' - now())))::integer);
    raise exception 'test_throttled' using errcode = '55000', detail = 'retry_after=' || v_wait::text;
  end if;

  if v_cur.key_secret_id is null
     or not exists (select 1 from vault.secrets vs where vs.id = v_cur.key_secret_id) then
    raise exception 'no_key' using errcode = '55000';
  end if;

  v_use := public.llm_consume(p_admin_id, null, v_cur.id, 'test');
  if not coalesce((v_use ->> 'ok')::boolean, false) then
    if v_use ->> 'reason' = 'rate_limited' then
      raise exception 'rate_limited' using errcode = '54000', detail = 'retry_after=' || (v_use ->> 'retry_after');
    elsif v_use ->> 'reason' = 'daily_limit' then
      raise exception 'daily_limit' using errcode = '54000', detail = 'reset_at=' || (v_use ->> 'reset_at');
    else
      raise exception 'test_daily_limit' using errcode = '54000', detail = 'reset_at=' || (v_use ->> 'reset_at');
    end if;
  end if;

  select ds.decrypted_secret into v_key from vault.decrypted_secrets ds where ds.id = v_cur.key_secret_id;
  if v_key is null then
    raise exception 'no_key' using errcode = '55000';
  end if;

  update public.llm_settings s set last_test_at = now(), last_claim_at = now() where s.id = v_cur.id;

  return jsonb_build_object('provider', v_cur.provider, 'model', v_cur.model, 'api_key', v_key);
end;
$$;

revoke execute on function public.llm_claim_test(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.llm_claim_test(uuid, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 7. SEC-F-20: 행 삭제 시 Vault 비밀도 삭제 (admin_delete_llm_setting 의 삭제와 겹쳐도 무해 — 이미 없으면 0행)
-- -----------------------------------------------------------------------------
create or replace function public.llm_settings_vault_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.key_secret_id is not null then
    delete from vault.secrets vs where vs.id = old.key_secret_id;
  end if;
  return null;
end;
$$;

revoke execute on function public.llm_settings_vault_cleanup() from public, anon, authenticated;

drop trigger if exists llm_settings_vault_cleanup on public.llm_settings;
create trigger llm_settings_vault_cleanup
  after delete on public.llm_settings
  for each row execute function public.llm_settings_vault_cleanup();

notify pgrst, 'reload schema';

-- 적용 확인 (SQL Editor, 읽기만 — U3). 기대값은 주석 오른쪽.
--   select has_table_privilege('service_role', 'public.llm_usage', 'select')                     as usage_sel_srv,   -- false
--          has_table_privilege('authenticated', 'public.llm_usage', 'select')                    as usage_sel_auth,  -- false
--          has_function_privilege('service_role', 'public.llm_consume(uuid,uuid,uuid,text)', 'execute') as consume_srv, -- true
--          has_function_privilege('authenticated', 'public.llm_consume(uuid,uuid,uuid,text)', 'execute') as consume_auth, -- false
--          has_function_privilege('authenticated', 'public.get_my_llm_usage()', 'execute')     as my_usage_auth,   -- true
--          has_function_privilege('anon', 'public.get_my_llm_usage()', 'execute')              as my_usage_anon,   -- false
--          has_function_privilege('service_role', 'public.llm_claim_test(uuid,uuid)', 'execute') as claim_srv,     -- true
--          to_regprocedure('public.llm_claim_test(uuid)') is null                               as old_claim_gone;  -- true
