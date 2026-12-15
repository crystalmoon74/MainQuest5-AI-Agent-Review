-- =============================================================================
-- M3a-T1  관리자 LLM 설정: llm_settings + Vault + 감사 트리거 + RPC
--   관리자 RPC  #26 admin_list_llm_settings      #27 admin_create_llm_setting
--               #28 admin_update_llm_setting     #29 admin_rotate_llm_key
--               #30 admin_activate_llm_setting   #31 admin_delete_llm_setting
--   공개 RPC    #32 get_llm_notice                (anon·authenticated, 활성 설정의 tier 만)
--   서비스 전용 #34 llm_claim_test, llm_record_test (service_role 만, Edge Function llm-proxy 가 호출)
--   감사        #36 llm_setting.create / update / key_rotate / activate / deactivate / delete (트리거)
-- 근거: PRD v2.4 §5.6(LLM-02,03,04,05,06,07,08,09), §6.4, §9 llm_settings, §12(SEC-01, SEC-02)
--       작업표 _workspace/M3a/01_planner_tasks.md 계약 #26~#36, 판단 1~3·6·7
-- 선행: 20261214000100 ~ 20261214000500, 확장 supabase_vault (Supabase 클라우드 기본 설치)
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행 (또는 npx supabase db push).
--       이 파일은 적용 후 수정하지 않는다. 변경은 새 마이그레이션 파일로 한다.
--
-- 비밀값 규칙 (LLM-03, LLM-04, SEC-01)
--   - 키 원문은 #27·#29 의 함수 인자로만 들어와 곧바로 vault.create_secret 으로 암호화 저장된다.
--   - llm_settings 에는 Vault 비밀 id(key_secret_id)와 끝 4자리(key_hint)만 남는다. 키 원문 컬럼 없음.
--   - 키·끝 4자리·key_secret_id 는 raise 메시지·notice·감사 detail 어디에도 넣지 않는다.
--     오류는 고정 토큰만 쓴다(예: 'invalid_api_key_format').
--   - 복호화(vault.decrypted_secrets 읽기)는 llm_claim_test 한 곳뿐이고, EXECUTE 는 service_role 만 갖는다.
--     관리자도 원문을 읽을 수 없다(§6.4).
--   - llm_settings 테이블에는 anon·authenticated(관리자 포함) 권한이 없다 → 직접 조회는 42501(AC-13).
--     RLS 는 켜 두고 정책은 만들지 않는다(정책 없음 = 전부 거부). Advisor 의 "RLS enabled, no policy"는 의도.
--
-- 키 교체 방식: vault.update_secret 대신 "새 비밀 생성 -> key_secret_id 교체 -> 옛 비밀 삭제"로 한다.
--   key_secret_id 가 매번 바뀌므로 감사 트리거가 끝 4자리가 같은 키로 교체한 경우도 놓치지 않고,
--   옛 키의 암호문도 Vault 에 남지 않는다(계약 #29 대비 차이, changes 문서 참고).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. 선행 확인: Vault 확장
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'supabase_vault') then
    raise exception 'supabase_vault 확장이 없습니다. Dashboard -> Database -> Extensions 에서 supabase_vault 를 켠 뒤 다시 실행하세요.';
  end if;
end;
$$;

create schema if not exists private;

-- -----------------------------------------------------------------------------
-- 1. llm_settings
-- -----------------------------------------------------------------------------
create table public.llm_settings (
  id                    uuid        primary key default gen_random_uuid(),
  name                  text        not null,
  provider              text        not null,
  model                 text        not null,
  stage_models          jsonb       not null default '{}'::jsonb,
  tier                  text        not null default 'free',
  key_secret_id         uuid,
  key_hint              text,
  rpm                   integer     not null default 10,
  daily_limit           integer     not null default 250,
  per_user_daily_limit  integer     not null default 20,
  is_active             boolean     not null default false,
  last_test_at          timestamptz,
  last_test_ok          boolean,
  last_test_latency_ms  integer,
  last_test_error       text,
  updated_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint llm_settings_name_len      check (name = btrim(name) and char_length(name) between 1 and 100),
  constraint llm_settings_provider_chk  check (provider in ('gemini', 'claude', 'openai')),
  -- 슬래시·URL·공백 불가 (Provider URL 경로에 들어가므로 SSRF·경로 조작 방지)
  constraint llm_settings_model_chk     check (model ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  constraint llm_settings_stage_models_chk check (
    jsonb_typeof(stage_models) = 'object'
    and (stage_models - array['analyze', 'assess', 'prd']) = '{}'::jsonb
    and not jsonb_path_exists(
      stage_models,
      '$.* ? (@.type() != "string" || !(@ like_regex "^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$"))'
    )
  ),
  constraint llm_settings_tier_chk      check (tier in ('free', 'paid')),
  constraint llm_settings_key_hint_chk  check (key_hint is null or char_length(key_hint) = 4),
  constraint llm_settings_rpm_chk       check (rpm between 1 and 1000),
  constraint llm_settings_daily_chk     check (daily_limit between 1 and 1000000),
  constraint llm_settings_per_user_chk  check (per_user_daily_limit between 1 and daily_limit),
  constraint llm_settings_active_key_chk check (not is_active or key_secret_id is not null),
  constraint llm_settings_latency_chk   check (last_test_latency_ms is null or last_test_latency_ms between 0 and 600000),
  constraint llm_settings_test_error_chk check (
    last_test_error is null
    or last_test_error in ('invalid_key', 'model_not_found', 'rate_limited', 'provider_error',
                           'timeout', 'network', 'provider_not_implemented')
  )
);

comment on table public.llm_settings is
  '관리자 LLM 설정(FR-LLM). 키 원문 없음 — key_secret_id 는 Vault 비밀 id, key_hint 는 끝 4자리. '
  'anon·authenticated(관리자 포함) 테이블 권한 없음: 관리자는 admin_* RPC, 배너는 get_llm_notice(), '
  '복호화는 llm_claim_test()(service_role)만.';
comment on column public.llm_settings.key_secret_id is 'vault.secrets.id. 어떤 API 응답에도 내보내지 않는다.';
comment on column public.llm_settings.key_hint is '키 끝 4자리. 응답에는 key_masked(••••abcd)로만 나간다.';

-- 이름은 대소문자 구분 없이 유일
create unique index llm_settings_name_lower_key on public.llm_settings (lower(name));
-- 활성 설정은 최대 1개 (LLM-06)
create unique index llm_settings_single_active_key on public.llm_settings ((true)) where is_active;

alter table public.llm_settings enable row level security;
-- 정책 없음(의도): anon·authenticated 는 테이블 권한도 없다. service_role 은 RLS 를 우회한다.

revoke all on table public.llm_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.llm_settings to service_role;

-- -----------------------------------------------------------------------------
-- 2. before update 트리거 (invoker): 불변 컬럼, 키 교체 시 연결 테스트 결과 초기화, updated_at
--    - id·created_at 변경 금지, provider 는 생성 뒤 변경 불가(계약 컬럼 표) — SQL Editor 에도 적용
--    - key_secret_id·key_hint 가 바뀌면 last_test_* 를 null 로 (계약 #29)
--    - updated_at·updated_by 는 "의미 있는 변경"(last_test_*·updated_* 외 컬럼)일 때만 바꾼다.
--      연결 테스트 기록만으로 목록 순서(updated_at desc)가 흔들리지 않게.
-- -----------------------------------------------------------------------------
create or replace function public.llm_settings_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ignore constant text[] := array['last_test_at', 'last_test_ok', 'last_test_latency_ms', 'last_test_error',
                                    'updated_at', 'updated_by'];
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

create trigger llm_settings_before_update
  before update on public.llm_settings
  for each row execute function public.llm_settings_before_update();

-- -----------------------------------------------------------------------------
-- 3. 감사 트리거 (after insert/update/delete, definer) — 계약 #36, LLM-09
--    호출 쪽 협조에 기대지 않는다(SEC-F-06 교훈): RPC·서비스 역할·SQL Editor 변경 모두 기록.
--    actor_id = auth.uid() (SQL Editor 면 null).
--    detail 에는 키·key_hint·key_secret_id 를 넣지 않는다.
--      create     : {name, provider, model, stage_models, tier, rpm, daily_limit, per_user_daily_limit, is_active}
--      update     : {before:{바뀐 칸}, after:{바뀐 칸}}  (대상 칸: name, model, stage_models, tier, rpm,
--                   daily_limit, per_user_daily_limit — 키 관련 칸 제외)
--      key_rotate : {key_changed: true}
--      deactivate : {}                       (다른 설정 활성화에 따른 해제 포함)
--      activate   : {previous_active_id}     (같은 트랜잭션에서 해제된 설정 id, 없으면 null)
--      delete     : {name, provider, model, tier}
--    last_test_*·updated_* 만 바뀐 update(연결 테스트 기록)는 기록하지 않는다.
--    previous_active_id 는 같은 트랜잭션 안의 deactivate 트리거가 트랜잭션 로컬 설정에 남긴 값을 쓴다
--    (after row 트리거는 문장 끝에 실행되므로 "해제 문장 -> 활성 문장" 순서면 항상 채워진다).
-- -----------------------------------------------------------------------------
create or replace function public.llm_settings_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_cols   constant text[] := array['name', 'model', 'stage_models', 'tier', 'rpm', 'daily_limit', 'per_user_daily_limit'];
  v_col    text;
  v_old    jsonb;
  v_new    jsonb;
  v_before jsonb := '{}'::jsonb;
  v_after  jsonb := '{}'::jsonb;
  v_prev   text;
begin
  if tg_op = 'INSERT' then
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'llm_setting.create', new.id::text,
            jsonb_build_object(
              'name', new.name, 'provider', new.provider, 'model', new.model,
              'stage_models', new.stage_models, 'tier', new.tier,
              'rpm', new.rpm, 'daily_limit', new.daily_limit,
              'per_user_daily_limit', new.per_user_daily_limit,
              'is_active', new.is_active));
    return null;
  end if;

  if tg_op = 'DELETE' then
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'llm_setting.delete', old.id::text,
            jsonb_build_object('name', old.name, 'provider', old.provider, 'model', old.model, 'tier', old.tier));
    return null;
  end if;

  -- UPDATE
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  foreach v_col in array v_cols loop
    if (v_old -> v_col) is distinct from (v_new -> v_col) then
      v_before := v_before || jsonb_build_object(v_col, v_old -> v_col);
      v_after  := v_after  || jsonb_build_object(v_col, v_new -> v_col);
    end if;
  end loop;

  if v_before <> '{}'::jsonb then
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'llm_setting.update', new.id::text,
            jsonb_build_object('before', v_before, 'after', v_after));
  end if;

  if new.key_secret_id is distinct from old.key_secret_id
     or new.key_hint is distinct from old.key_hint then
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'llm_setting.key_rotate', new.id::text, jsonb_build_object('key_changed', true));
  end if;

  if old.is_active and not new.is_active then
    perform set_config('mq5.llm_prev_active', old.id::text, true);
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'llm_setting.deactivate', new.id::text, '{}'::jsonb);
  elsif new.is_active and not old.is_active then
    v_prev := nullif(current_setting('mq5.llm_prev_active', true), '');
    perform set_config('mq5.llm_prev_active', '', true);
    insert into public.audit_logs (actor_id, action, target, detail)
    values (v_actor, 'llm_setting.activate', new.id::text,
            jsonb_build_object('previous_active_id', v_prev));
  end if;

  return null;
end;
$$;

revoke execute on function public.llm_settings_audit() from public, anon, authenticated;

create trigger llm_settings_audit
  after insert or update or delete on public.llm_settings
  for each row execute function public.llm_settings_audit();

-- -----------------------------------------------------------------------------
-- 4. 내부 도우미 (private 스키마, API 역할 EXECUTE 없음 — definer RPC 의 소유자만 호출)
-- -----------------------------------------------------------------------------

-- 응답 행(#26): key_secret_id·key_hint 는 내보내지 않고 key_masked 만.
create or replace function private.llm_setting_json(s public.llm_settings)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id',                   s.id,
    'name',                 s.name,
    'provider',             s.provider,
    'model',                s.model,
    'stage_models',         s.stage_models,
    'tier',                 s.tier,
    'key_masked',           case when s.key_hint is null then null else '••••' || s.key_hint end,
    'rpm',                  s.rpm,
    'daily_limit',          s.daily_limit,
    'per_user_daily_limit', s.per_user_daily_limit,
    'is_active',            s.is_active,
    'last_test_at',         s.last_test_at,
    'last_test_ok',         s.last_test_ok,
    'last_test_latency_ms', s.last_test_latency_ms,
    'last_test_error',      s.last_test_error,
    'updated_by',           s.updated_by,
    'updated_by_name',      (select p.name from public.profiles p where p.user_id = s.updated_by),
    'created_at',           s.created_at,
    'updated_at',           s.updated_at
  );
$$;

revoke execute on function private.llm_setting_json(public.llm_settings) from public, anon, authenticated;

-- 단계별 모델 정규화: null·빈 문자열 값은 "지정 안 함"으로 보고 뺀다. 키는 analyze/assess/prd 만.
create or replace function private.llm_normalize_stage_models(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_val jsonb;
  v_txt text;
begin
  if p is null or jsonb_typeof(p) = 'null' then
    return v_out;
  end if;
  if jsonb_typeof(p) <> 'object' then
    raise exception 'invalid_stage_models' using errcode = '22023';
  end if;
  for v_key, v_val in select e.key, e.value from jsonb_each(p) e loop
    if v_key not in ('analyze', 'assess', 'prd') then
      raise exception 'invalid_stage_models' using errcode = '22023';
    end if;
    if jsonb_typeof(v_val) = 'null' then
      continue;
    end if;
    if jsonb_typeof(v_val) <> 'string' then
      raise exception 'invalid_stage_models' using errcode = '22023';
    end if;
    v_txt := btrim(v_val #>> '{}');
    if v_txt = '' then
      continue;
    end if;
    if v_txt !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
      raise exception 'invalid_stage_models' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_txt);
  end loop;
  return v_out;
end;
$$;

revoke execute on function private.llm_normalize_stage_models(jsonb) from public, anon, authenticated;

-- 공통 입력 검증 (#27·#28). 값은 오류 메시지에 넣지 않는다(토큰만).
create or replace function private.llm_validate_config(
  p_name text, p_model text, p_tier text, p_rpm integer, p_daily_limit integer, p_per_user_daily_limit integer
)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_name is null or char_length(p_name) < 1 or char_length(p_name) > 100 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if p_model is null or p_model !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
    raise exception 'invalid_model' using errcode = '22023';
  end if;
  if p_tier is null or p_tier not in ('free', 'paid') then
    raise exception 'invalid_tier' using errcode = '22023';
  end if;
  if p_rpm is null or p_rpm < 1 or p_rpm > 1000
     or p_daily_limit is null or p_daily_limit < 1 or p_daily_limit > 1000000
     or p_per_user_daily_limit is null or p_per_user_daily_limit < 1
     or p_per_user_daily_limit > p_daily_limit then
    raise exception 'invalid_limit' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function private.llm_validate_config(text, text, text, integer, integer, integer) from public, anon, authenticated;

-- 2026-12-14 20261214000800 에서 수정: {20,512} 는 Postgres 정규식 반복 상한(255) 초과 오류(2201B) -> '+' + char_length 검사로 변경.
-- API Key 형식: 앞뒤 공백·줄바꿈은 떼고, 그 결과가 20~512자의 ASCII 출력 문자(공백·제어문자 제외)여야 한다.
-- 형식이 맞으면 정리된 키를, 아니면 null 을 돌려준다(호출 쪽이 invalid_api_key_format 을 낸다).
create or replace function private.llm_clean_api_key(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
           when p is null then null
           when btrim(p, E' \t\r\n') ~ '^[!-~]+$'
                and char_length(btrim(p, E' \t\r\n')) between 20 and 512 then btrim(p, E' \t\r\n')
           else null
         end;
$$;

revoke execute on function private.llm_clean_api_key(text) from public, anon, authenticated;

-- Vault 비밀 이름: 설정 id + 생성 시각(마이크로초). 교체 때마다 새 이름이라 vault 이름 유일 제약과 충돌하지 않는다.
create or replace function private.llm_secret_name(p_id uuid)
returns text
language sql
volatile
set search_path = ''
as $$
  select 'llm_setting_' || p_id::text || '_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
$$;

revoke execute on function private.llm_secret_name(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. #26 admin_list_llm_settings()  — 활성 먼저, 그다음 updated_at desc
-- -----------------------------------------------------------------------------
create or replace function public.admin_list_llm_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  return coalesce(
    (select jsonb_agg(private.llm_setting_json(s) order by s.is_active desc, s.updated_at desc, s.id)
       from public.llm_settings s),
    '[]'::jsonb);
end;
$$;

revoke execute on function public.admin_list_llm_settings() from public, anon, authenticated;
grant  execute on function public.admin_list_llm_settings() to authenticated;

-- -----------------------------------------------------------------------------
-- 6. #27 admin_create_llm_setting(...)  — Vault 비밀 생성 + 행 생성(비활성). 감사는 트리거.
--    검사 순서: forbidden -> invalid_name -> invalid_provider -> invalid_model -> invalid_stage_models
--              -> invalid_tier -> invalid_limit -> invalid_api_key_format -> duplicate_name
--    한도 인자가 null 이면 기본값(10 / 250 / 20), tier 가 null 이면 'free'.
-- -----------------------------------------------------------------------------
create or replace function public.admin_create_llm_setting(
  p_name                  text,
  p_provider              text,
  p_model                 text,
  p_api_key               text,
  p_stage_models          jsonb   default '{}'::jsonb,
  p_tier                  text    default 'free',
  p_rpm                   integer default 10,
  p_daily_limit           integer default 250,
  p_per_user_daily_limit  integer default 20
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_id     uuid := gen_random_uuid();
  v_name   text := btrim(coalesce(p_name, ''));
  v_model  text := btrim(coalesce(p_model, ''));
  v_tier   text := coalesce(p_tier, 'free');
  v_rpm    integer := coalesce(p_rpm, 10);
  v_daily  integer := coalesce(p_daily_limit, 250);
  v_puser  integer := coalesce(p_per_user_daily_limit, 20);
  v_stage  jsonb;
  v_key    text;
  v_hint   text;
  v_secret uuid;
  v_row    public.llm_settings%rowtype;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if char_length(v_name) < 1 or char_length(v_name) > 100 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if p_provider is null or p_provider not in ('gemini', 'claude', 'openai') then
    raise exception 'invalid_provider' using errcode = '22023';
  end if;
  if v_model !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
    raise exception 'invalid_model' using errcode = '22023';
  end if;
  v_stage := private.llm_normalize_stage_models(p_stage_models);
  perform private.llm_validate_config(v_name, v_model, v_tier, v_rpm, v_daily, v_puser);

  v_key := private.llm_clean_api_key(p_api_key);
  if v_key is null then
    raise exception 'invalid_api_key_format' using errcode = '22023';
  end if;

  if exists (select 1 from public.llm_settings s where lower(s.name) = lower(v_name)) then
    raise exception 'duplicate_name' using errcode = '23505';
  end if;

  v_hint   := right(v_key, 4);
  v_secret := vault.create_secret(v_key, private.llm_secret_name(v_id), 'MQ5 LLM API key (llm_settings)');
  v_key    := null;

  begin
    insert into public.llm_settings (
      id, name, provider, model, stage_models, tier, key_secret_id, key_hint,
      rpm, daily_limit, per_user_daily_limit, is_active, updated_by)
    values (
      v_id, v_name, p_provider, v_model, v_stage, v_tier, v_secret, v_hint,
      v_rpm, v_daily, v_puser, false, v_actor)
    returning * into v_row;
  exception when unique_violation then
    -- 동시 생성 경합. 바깥 예외로 트랜잭션 전체(Vault 비밀 포함)가 롤백된다.
    raise exception 'duplicate_name' using errcode = '23505';
  end;

  return private.llm_setting_json(v_row);
end;
$$;

revoke execute on function public.admin_create_llm_setting(text, text, text, text, jsonb, text, integer, integer, integer) from public, anon, authenticated;
grant  execute on function public.admin_create_llm_setting(text, text, text, text, jsonb, text, integer, integer, integer) to authenticated;

-- -----------------------------------------------------------------------------
-- 7. #28 admin_update_llm_setting(...)  — provider·키는 바꾸지 않는다.
--    null 인자는 "현재 값 유지". p_provider 는 변경 시도 거부용(현재 값과 다르면 invalid_provider).
--    검사 순서: forbidden -> not_found -> invalid_provider -> invalid_name -> invalid_model
--              -> invalid_stage_models -> invalid_tier -> invalid_limit -> duplicate_name
-- -----------------------------------------------------------------------------
create or replace function public.admin_update_llm_setting(
  p_id                    uuid,
  p_name                  text    default null,
  p_model                 text    default null,
  p_stage_models          jsonb   default null,
  p_tier                  text    default null,
  p_rpm                   integer default null,
  p_daily_limit           integer default null,
  p_per_user_daily_limit  integer default null,
  p_provider              text    default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_cur   public.llm_settings%rowtype;
  v_row   public.llm_settings%rowtype;
  v_name  text;
  v_model text;
  v_stage jsonb;
  v_tier  text;
  v_rpm   integer;
  v_daily integer;
  v_puser integer;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_cur from public.llm_settings s where s.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if p_provider is not null and p_provider is distinct from v_cur.provider then
    raise exception 'invalid_provider' using errcode = '22023';
  end if;

  v_name  := case when p_name  is null then v_cur.name  else btrim(p_name)  end;
  v_model := case when p_model is null then v_cur.model else btrim(p_model) end;
  if char_length(v_name) < 1 or char_length(v_name) > 100 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if v_model !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
    raise exception 'invalid_model' using errcode = '22023';
  end if;
  v_stage := case when p_stage_models is null then v_cur.stage_models
                  else private.llm_normalize_stage_models(p_stage_models) end;
  v_tier  := coalesce(p_tier, v_cur.tier);
  v_rpm   := coalesce(p_rpm, v_cur.rpm);
  v_daily := coalesce(p_daily_limit, v_cur.daily_limit);
  v_puser := coalesce(p_per_user_daily_limit, v_cur.per_user_daily_limit);
  perform private.llm_validate_config(v_name, v_model, v_tier, v_rpm, v_daily, v_puser);

  if exists (select 1 from public.llm_settings s where lower(s.name) = lower(v_name) and s.id <> v_cur.id) then
    raise exception 'duplicate_name' using errcode = '23505';
  end if;

  begin
    update public.llm_settings s
       set name = v_name, model = v_model, stage_models = v_stage, tier = v_tier,
           rpm = v_rpm, daily_limit = v_daily, per_user_daily_limit = v_puser,
           updated_by = v_actor
     where s.id = v_cur.id
    returning * into v_row;
  exception when unique_violation then
    raise exception 'duplicate_name' using errcode = '23505';
  end;

  return private.llm_setting_json(v_row);
end;
$$;

revoke execute on function public.admin_update_llm_setting(uuid, text, text, jsonb, text, integer, integer, integer, text) from public, anon, authenticated;
grant  execute on function public.admin_update_llm_setting(uuid, text, text, jsonb, text, integer, integer, integer, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 8. #29 admin_rotate_llm_key(p_id, p_api_key)
--    새 Vault 비밀 생성 -> key_secret_id·key_hint 교체(트리거가 last_test_* 초기화·key_rotate 감사) -> 옛 비밀 삭제
--    검사 순서: forbidden -> invalid_api_key_format -> not_found
-- -----------------------------------------------------------------------------
create or replace function public.admin_rotate_llm_key(p_id uuid, p_api_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := auth.uid();
  v_cur    public.llm_settings%rowtype;
  v_row    public.llm_settings%rowtype;
  v_key    text;
  v_secret uuid;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_key := private.llm_clean_api_key(p_api_key);
  if v_key is null then
    raise exception 'invalid_api_key_format' using errcode = '22023';
  end if;

  select * into v_cur from public.llm_settings s where s.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  v_secret := vault.create_secret(v_key, private.llm_secret_name(v_cur.id), 'MQ5 LLM API key (llm_settings)');

  update public.llm_settings s
     set key_secret_id = v_secret,
         key_hint      = right(v_key, 4),
         updated_by    = v_actor
   where s.id = v_cur.id
  returning * into v_row;
  v_key := null;

  if v_cur.key_secret_id is not null then
    delete from vault.secrets vs where vs.id = v_cur.key_secret_id;
  end if;

  return private.llm_setting_json(v_row);
end;
$$;

revoke execute on function public.admin_rotate_llm_key(uuid, text) from public, anon, authenticated;
grant  execute on function public.admin_rotate_llm_key(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 9. #30 admin_activate_llm_setting(p_id)  — 다른 활성 설정은 같은 트랜잭션에서 해제. 멱등.
--    동시 활성화 경합은 트랜잭션 advisory lock 으로 직렬화한다(부분 유일 인덱스 23505 방지).
--    검사 순서: forbidden -> not_found -> (이미 활성이면 그대로 반환) -> no_key
-- -----------------------------------------------------------------------------
create or replace function public.admin_activate_llm_setting(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_cur   public.llm_settings%rowtype;
  v_row   public.llm_settings%rowtype;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mq5.llm_settings.activate', 0));

  select * into v_cur from public.llm_settings s where s.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if v_cur.is_active then
    return private.llm_setting_json(v_cur);
  end if;

  if v_cur.key_secret_id is null
     or not exists (select 1 from vault.secrets vs where vs.id = v_cur.key_secret_id) then
    raise exception 'no_key' using errcode = '55000';
  end if;

  update public.llm_settings s
     set is_active = false, updated_by = v_actor
   where s.is_active and s.id <> v_cur.id;

  update public.llm_settings s
     set is_active = true, updated_by = v_actor
   where s.id = v_cur.id
  returning * into v_row;

  return private.llm_setting_json(v_row);
end;
$$;

revoke execute on function public.admin_activate_llm_setting(uuid) from public, anon, authenticated;
grant  execute on function public.admin_activate_llm_setting(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 10. #31 admin_delete_llm_setting(p_id)  — 활성 설정은 거부. Vault 비밀도 삭제.
--     검사 순서: forbidden -> not_found -> setting_active
-- -----------------------------------------------------------------------------
create or replace function public.admin_delete_llm_setting(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_cur   public.llm_settings%rowtype;
begin
  if v_actor is null or not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mq5.llm_settings.activate', 0));

  select * into v_cur from public.llm_settings s where s.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_cur.is_active then
    raise exception 'setting_active' using errcode = '55000';
  end if;

  delete from public.llm_settings s where s.id = v_cur.id;

  if v_cur.key_secret_id is not null then
    delete from vault.secrets vs where vs.id = v_cur.key_secret_id;
  end if;

  return jsonb_build_object('id', v_cur.id);
end;
$$;

revoke execute on function public.admin_delete_llm_setting(uuid) from public, anon, authenticated;
grant  execute on function public.admin_delete_llm_setting(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 11. #32 get_llm_notice()  — anon·authenticated. 활성 설정의 tier 만 (LLM-08 배너, AC-16)
-- -----------------------------------------------------------------------------
create or replace function public.get_llm_notice()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tier text;
begin
  select s.tier into v_tier from public.llm_settings s where s.is_active limit 1;
  if v_tier is null then
    return jsonb_build_object('active', false, 'tier', null);
  end if;
  return jsonb_build_object('active', true, 'tier', v_tier);
end;
$$;

revoke execute on function public.get_llm_notice() from public, anon, authenticated;
grant  execute on function public.get_llm_notice() to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 12. #34 서비스 전용 RPC (EXECUTE 는 service_role 만. 관리자 포함 authenticated·anon -> 42501)
--   llm_claim_test(p_setting_id) -> { provider, model, api_key }
--     행 잠금 후 같은 설정의 마지막 시험이 10초 안이면 55000 'test_throttled'(DETAIL 'retry_after=<초>').
--     통과하면 last_test_at = now() 로 "시험 시작"을 기록하고 Vault 에서 키를 복호화해 돌려준다.
--     키 원문이 DB 밖으로 나가는 유일한 경로다(Edge Function llm-proxy 전용, LLM-04).
--   llm_record_test(p_setting_id, p_ok, p_latency_ms, p_error) -> void
--     결과 기록. p_error 는 허용 코드가 아니면 'provider_error' 로 바꾼다(자유 문자열 저장 금지).
-- -----------------------------------------------------------------------------
create or replace function public.llm_claim_test(p_setting_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cur  public.llm_settings%rowtype;
  v_key  text;
  v_wait integer;
begin
  select * into v_cur from public.llm_settings s where s.id = p_setting_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  if v_cur.last_test_at is not null and v_cur.last_test_at > now() - interval '10 seconds' then
    v_wait := greatest(1, ceil(extract(epoch from (v_cur.last_test_at + interval '10 seconds' - now())))::integer);
    raise exception 'test_throttled' using errcode = '55000', detail = 'retry_after=' || v_wait::text;
  end if;

  if v_cur.key_secret_id is null then
    raise exception 'no_key' using errcode = '55000';
  end if;
  select ds.decrypted_secret into v_key from vault.decrypted_secrets ds where ds.id = v_cur.key_secret_id;
  if v_key is null then
    raise exception 'no_key' using errcode = '55000';
  end if;

  update public.llm_settings s set last_test_at = now() where s.id = v_cur.id;

  return jsonb_build_object('provider', v_cur.provider, 'model', v_cur.model, 'api_key', v_key);
end;
$$;

revoke execute on function public.llm_claim_test(uuid) from public, anon, authenticated;
grant  execute on function public.llm_claim_test(uuid) to service_role;

create or replace function public.llm_record_test(
  p_setting_id uuid,
  p_ok         boolean,
  p_latency_ms integer,
  p_error      text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_err text;
begin
  if coalesce(p_ok, false) then
    v_err := null;
  elsif p_error in ('invalid_key', 'model_not_found', 'rate_limited', 'provider_error',
                    'timeout', 'network', 'provider_not_implemented') then
    v_err := p_error;
  else
    v_err := 'provider_error';
  end if;

  update public.llm_settings s
     set last_test_ok         = coalesce(p_ok, false),
         last_test_latency_ms = least(greatest(coalesce(p_latency_ms, 0), 0), 600000),
         last_test_error      = v_err,
         last_test_at         = coalesce(s.last_test_at, now())
   where s.id = p_setting_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function public.llm_record_test(uuid, boolean, integer, text) from public, anon, authenticated;
grant  execute on function public.llm_record_test(uuid, boolean, integer, text) to service_role;

notify pgrst, 'reload schema';
