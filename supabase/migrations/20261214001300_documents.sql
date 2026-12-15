-- =============================================================================
-- M3b-T20  documents (참고문서, 마스킹 후 텍스트만) + 문서 RPC + save_input doc_ids 서버 관리
--   테이블  documents  — PRD §9·SEC-09: 추출 텍스트는 "마스킹 후"만 저장한다. 원본 파일·원문 텍스트 컬럼 없음(C26).
--   서비스  agent_add_document(p_user_id, p_project_id, p_filename, p_source, p_mime, p_type_tag,
--                              p_byte_size, p_masked_text, p_findings)        계약 44'  service_role 만
--           (Edge agent-run add_document 가 사용자 인증 -> stripControls -> maskPii 를 거친 뒤 호출한다.
--            마스킹 규칙은 TS(mask.ts) 한 곳에만 있으므로 SQL 은 마스킹하지 않고 형식·한도만 검사한다.)
--   사용자  delete_document(p_document_id)                                     계약 52'  authenticated
--   재정의  save_input(p_project_id, p_task_name, p_payload)                   계약 21'' doc_ids 서버 관리(C27)
--           duplicate_project(p_project_id)                                    계약 #18  복사본의 doc_ids 는 [] (문서는 복사하지 않음)
--   내부    private.project_doc_ids(project)  살아 있는 문서 id 목록(생성 순)
--           private.write_input(project, actor, payload)  input 버전 규칙(save_input 에서 분리, 문서 RPC 와 공용)
-- 근거: PRD v2.5 §5.3 AGT-01·02, §9 documents, §12 SEC-02·04·09, D5,
--       _workspace/M3b/01_planner_tasks.md "M3b-2 갱신" T20·F7·F11·C12·C26·C27, 계약 21''·44'·52'·54
-- 선행: 0100 ~ 1200 (특히 0400 artifacts, 0500·1000 save_input, 1100 private 스키마)
-- 적용: SQL Editor 에 파일 전체를 붙여넣어 1회 실행. 다음에 20261214001400_approval_assessment.sql.
--       이 파일은 적용 후 수정하지 않는다. 변경은 새 마이그레이션 파일로 한다.
-- 규칙: 함수는 모두 search_path = '' 이고 객체를 스키마로 한정한다. EXECUTE 는 먼저 모두 회수한 뒤 필요한 것만 준다.
--       정규식 수량자는 255 이하, 길이는 char_length 로 검사한다(evolve 3차).
--
-- 권한 요약 (evolve 2차 규칙: 새 테이블마다 service_role 블록 명시)
--   documents  anon 없음 / authenticated select 만(RLS: active 소유자 & 작업·문서 미삭제, 또는 admin)
--              service_role: 테이블 권한 없음(select 포함). 쓰기는 definer RPC(agent_add_document·delete_document)만,
--              읽기는 Edge 가 사용자 토큰(RLS)으로 한다(extract_document·mask_preview, T33).
--
-- doc_ids 규칙 (C27)
--   input.payload.doc_ids = 그 작업의 살아 있는(deleted_at is null) 문서 id 목록(생성 순). 서버만 정한다.
--   save_input 은 클라이언트 doc_ids 를 형식(uuid 문자열 배열, 20개 이하)만 검사하고 무시한다.
--   문서 추가·삭제는 같은 트랜잭션에서 input 을 save_input 과 같은 버전 규칙으로 고친다
--   (분석이 그 input 뒤에 만들어졌으면 새 version, 아니면 같은 version 갱신) -> 분석은 "재실행 필요"(C12).
-- =============================================================================

create schema if not exists private;

-- -----------------------------------------------------------------------------
-- 1. documents
-- -----------------------------------------------------------------------------
create table public.documents (
  id           uuid        primary key default gen_random_uuid(),
  project_id   uuid        not null references public.projects (id) on delete cascade,
  owner_id     uuid        not null references auth.users (id) on delete cascade,
  filename     text        not null,
  source       text        not null,
  mime         text        not null default '',
  type_tag     text        not null default 'other',
  byte_size    integer     not null default 0,
  chars        integer     not null,
  masked_text  text        not null,
  findings     jsonb       not null default '[]'::jsonb,
  created_at   timestamptz not null default clock_timestamp(),
  deleted_at   timestamptz,
  constraint documents_filename_chk  check (char_length(filename) between 1 and 200
                                           and btrim(filename) <> ''
                                           and filename !~ '[\u0001-\u001F\u007F-\u009F]'),
  constraint documents_source_chk    check (source in ('pdf', 'docx', 'txt', 'md', 'paste')),
  constraint documents_mime_chk      check (char_length(mime) <= 100 and mime !~ '[\u0001-\u001F\u007F-\u009F]'),
  constraint documents_type_tag_chk  check (type_tag in ('sop', 'policy', 'manual', 'other')),
  constraint documents_byte_size_chk check (byte_size between 0 and 10485760),
  constraint documents_chars_chk     check (chars between 0 and 100000),
  constraint documents_text_len_chk  check (char_length(masked_text) <= 100000),
  constraint documents_findings_chk  check (jsonb_typeof(findings) = 'array' and jsonb_array_length(findings) <= 6),
  -- 삭제된 문서는 본문·탐지 결과를 남기지 않는다
  constraint documents_deleted_chk   check (deleted_at is null or (masked_text = '' and findings = '[]'::jsonb))
);

comment on table public.documents is
  '참고문서(AGT-01). masked_text 는 Edge(mask.ts)가 마스킹한 뒤의 텍스트만(SEC-09, 원문·원본 파일 없음). '
  '쓰기는 agent_add_document(service_role 전용 definer)·delete_document(소유자 definer)만. 사용자는 읽기만.';
comment on column public.documents.chars is '저장 시점 masked_text 글자 수(char_length). 삭제 뒤에도 기록으로 남는다.';
comment on column public.documents.byte_size is '브라우저가 알려 준 원본 파일 크기(선언값, 0~10MB). 서버는 원본을 받지 않는다.';
comment on column public.documents.findings is 'mask.ts 탐지 결과 [{type, count}] (유형당 1행, 최대 6). 값은 없음.';

create index documents_project_live_idx on public.documents (project_id, created_at) where deleted_at is null;
create index documents_owner_idx on public.documents (owner_id);

alter table public.documents enable row level security;

-- -----------------------------------------------------------------------------
-- 2. 테이블 권한
-- -----------------------------------------------------------------------------
revoke all on table public.documents from public, anon, authenticated, service_role;
grant select on table public.documents to authenticated;
-- service_role: 접근 없음(의도). Edge 는 사용자 토큰으로 읽고, 쓰기는 아래 definer RPC 로만 한다.
-- authenticated insert/update/delete 없음 -> 직접 쓰기는 42501.

-- -----------------------------------------------------------------------------
-- 3. RLS (authenticated 읽기만)
-- -----------------------------------------------------------------------------
create policy documents_select_owner_or_admin
  on public.documents for select
  to authenticated
  using (
    (
      (select public.is_active_user())
      and owner_id = (select auth.uid())
      and deleted_at is null
      and exists (
        select 1 from public.projects p
         where p.id = project_id
           and p.owner_id = (select auth.uid())
           and p.deleted_at is null
      )
    )
    or (select public.is_admin())
  );

-- -----------------------------------------------------------------------------
-- 4. 내부 도우미
-- -----------------------------------------------------------------------------
-- 살아 있는 문서 id 목록 (input.payload.doc_ids 의 유일한 출처)
create or replace function private.project_doc_ids(p_project_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(d.id::text) order by d.created_at, d.id), '[]'::jsonb)
    from public.documents d
   where d.project_id = p_project_id
     and d.deleted_at is null;
$$;

revoke execute on function private.project_doc_ids(uuid) from public, anon, authenticated, service_role;

-- input 버전 규칙 (M2 save_input 의 규칙을 그대로 분리). 호출하는 쪽이 projects 행 잠금을 잡고 있어야 한다.
--   input 없음                              -> version 1 insert
--   최신 input 과 payload 같음             -> 아무것도 바꾸지 않고 최신 행 반환
--   최신 input 이후(created_at >=) 분석 있음 -> version+1 insert
--   그 밖                                   -> 최신 행 payload 갱신(같은 version, updated_at 갱신)
create or replace function private.write_input(p_project_id uuid, p_actor uuid, p_payload jsonb)
returns public.artifacts
language plpgsql
set search_path = ''
as $$
declare
  v_latest public.artifacts%rowtype;
  v_row    public.artifacts%rowtype;
begin
  select a.* into v_latest
    from public.artifacts a
   where a.project_id = p_project_id and a.stage = 'input'
   order by a.version desc
   limit 1;

  if v_latest.id is null then
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (p_project_id, 'input', 1, p_payload, p_actor)
    returning * into v_row;
  elsif v_latest.payload = p_payload then
    v_row := v_latest;
  elsif exists (
    select 1 from public.artifacts a
     where a.project_id = p_project_id
       and a.stage = 'analysis'
       and a.created_at >= v_latest.created_at
  ) then
    insert into public.artifacts (project_id, stage, version, payload, created_by)
    values (p_project_id, 'input', v_latest.version + 1, p_payload, p_actor)
    returning * into v_row;
  else
    update public.artifacts a
       set payload = p_payload
     where a.id = v_latest.id
    returning * into v_row;
  end if;

  return v_row;
end;
$$;

revoke execute on function private.write_input(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- 최신 input payload 의 doc_ids 만 살아 있는 문서 목록으로 바꿔 다시 쓴다(문서 추가·삭제 공용).
-- input 이 없으면 {problem:'', goal:null, doc_ids:[...]} 로 version 1 을 만든다(STEP 1 은 problem 이 비어 있어 current 그대로).
create or replace function private.sync_input_doc_ids(p_project_id uuid, p_actor uuid)
returns public.artifacts
language plpgsql
set search_path = ''
as $$
declare
  v_payload jsonb;
begin
  select a.payload into v_payload
    from public.artifacts a
   where a.project_id = p_project_id and a.stage = 'input'
   order by a.version desc
   limit 1;

  if v_payload is null then
    v_payload := jsonb_build_object('problem', '', 'goal', null);
  end if;
  v_payload := v_payload || jsonb_build_object('doc_ids', private.project_doc_ids(p_project_id));

  return private.write_input(p_project_id, p_actor, v_payload);
end;
$$;

revoke execute on function private.sync_input_doc_ids(uuid, uuid) from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. 계약 44' agent_add_document(...) -> jsonb  (service_role 전용)
--    반환: {id, project_id, filename, source, mime, type_tag, byte_size, chars, findings, created_at, input_version}
--          (masked_text 는 반환하지 않는다 — Edge 가 이미 갖고 있다)
--    검사 순서:
--      forbidden(42501, 사용자 비활성·없음) -> not_found(P0002, 없음·타인 작업) -> project_deleted(55000)
--      -> invalid_document(22023: filename 1~200·제어문자, source, mime ≤100·제어문자, type_tag, byte_size 0~10MB)
--      -> empty_text(22023, null·공백뿐) -> document_too_long(22023, > 100,000자) -> invalid_text(22023, 제어문자)
--      -> invalid_findings(22023, 형식) -> document_limit(54000, 살아 있는 문서 5개) -> document_total_limit(54000, 합계 > 100,000자)
--      -> insert + input doc_ids 갱신(같은 트랜잭션) + audit_logs('document.add', 파일명·본문 없음)
--    제어문자: masked_text 는 탭·LF·CR 만 허용(mask.ts 정규화 결과), filename·mime 은 모두 거부.
--    동시 호출: projects 행 for update 로 순서를 정한다(개수·합계 검사와 insert 사이 경합 없음).
-- -----------------------------------------------------------------------------
create or replace function public.agent_add_document(
  p_user_id     uuid,
  p_project_id  uuid,
  p_filename    text,
  p_source      text,
  p_mime        text,
  p_type_tag    text,
  p_byte_size   integer,
  p_masked_text text,
  p_findings    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proj     public.projects%rowtype;
  v_doc      public.documents%rowtype;
  v_input    public.artifacts%rowtype;
  v_name     text;
  v_mime     text := coalesce(p_mime, '');
  v_tag      text := coalesce(p_type_tag, 'other');
  v_findings jsonb := coalesce(p_findings, '[]'::jsonb);
  v_f        jsonb;
  v_types    text[] := array[]::text[];
  v_chars    integer;
  v_count    integer;
  v_total    bigint;
begin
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

  -- 메타데이터
  v_name := btrim(coalesce(p_filename, ''));
  if char_length(v_name) < 1 or char_length(v_name) > 200
     or v_name ~ '[\u0001-\u001F\u007F-\u009F]'
     or p_source is null or p_source not in ('pdf', 'docx', 'txt', 'md', 'paste')
     or char_length(v_mime) > 100 or v_mime ~ '[\u0001-\u001F\u007F-\u009F]'
     or v_tag not in ('sop', 'policy', 'manual', 'other')
     or p_byte_size is null or p_byte_size < 0 or p_byte_size > 10485760 then
    raise exception 'invalid_document' using errcode = '22023';
  end if;

  -- 본문 (마스킹 후 텍스트)
  if p_masked_text is null or btrim(p_masked_text, E' \t\r\n') = '' then
    raise exception 'empty_text' using errcode = '22023';
  end if;
  v_chars := char_length(p_masked_text);
  if v_chars > 100000 then
    raise exception 'document_too_long' using errcode = '22023';
  end if;
  if p_masked_text ~ '[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]' then
    raise exception 'invalid_text' using errcode = '22023';
  end if;

  -- 탐지 결과 [{type, count}] : 유형 6종, 유형당 1행, count 1~100000 정수
  if jsonb_typeof(v_findings) is distinct from 'array' or jsonb_array_length(v_findings) > 6 then
    raise exception 'invalid_findings' using errcode = '22023';
  end if;
  for v_f in select e.value from jsonb_array_elements(v_findings) e loop
    -- 숫자 변환은 형식 검사가 끝난 뒤에만 한다(OR 평가 순서에 기대지 않음)
    if jsonb_typeof(v_f) is distinct from 'object'
       or (select count(*) from jsonb_object_keys(v_f)) <> 2
       or jsonb_typeof(v_f -> 'type') is distinct from 'string'
       or jsonb_typeof(v_f -> 'count') is distinct from 'number' then
      raise exception 'invalid_findings' using errcode = '22023';
    end if;
    if (v_f ->> 'type') not in ('rrn', 'phone', 'email', 'account', 'card', 'passport')
       or (v_f ->> 'type') = any (v_types) then
      raise exception 'invalid_findings' using errcode = '22023';
    end if;
    if (v_f ->> 'count')::numeric <> trunc((v_f ->> 'count')::numeric)
       or (v_f ->> 'count')::numeric < 1 or (v_f ->> 'count')::numeric > 100000 then
      raise exception 'invalid_findings' using errcode = '22023';
    end if;
    v_types := v_types || (v_f ->> 'type');
  end loop;

  -- 한도 (C12: 살아 있는 문서 5개, 합계 100,000자)
  select count(*), coalesce(sum(d.chars), 0) into v_count, v_total
    from public.documents d
   where d.project_id = v_proj.id and d.deleted_at is null;
  if v_count >= 5 then
    raise exception 'document_limit' using errcode = '54000', detail = 'limit=5;count=' || v_count;
  end if;
  if v_total + v_chars > 100000 then
    raise exception 'document_total_limit' using errcode = '54000',
      detail = 'limit=100000;used=' || v_total || ';requested=' || v_chars;
  end if;

  insert into public.documents (project_id, owner_id, filename, source, mime, type_tag, byte_size, chars, masked_text, findings)
  values (v_proj.id, p_user_id, v_name, p_source, v_mime, v_tag, p_byte_size, v_chars, p_masked_text, v_findings)
  returning * into v_doc;

  v_input := private.sync_input_doc_ids(v_proj.id, p_user_id);

  insert into public.audit_logs (actor_id, action, target, detail)
  values (p_user_id, 'document.add', v_doc.id::text,
          jsonb_build_object('project_id', v_proj.id, 'chars', v_chars, 'source', p_source, 'input_version', v_input.version));

  return jsonb_build_object(
    'id',            v_doc.id,
    'project_id',    v_doc.project_id,
    'filename',      v_doc.filename,
    'source',        v_doc.source,
    'mime',          v_doc.mime,
    'type_tag',      v_doc.type_tag,
    'byte_size',     v_doc.byte_size,
    'chars',         v_doc.chars,
    'findings',      v_doc.findings,
    'created_at',    v_doc.created_at,
    'input_version', v_input.version);
end;
$$;

revoke execute on function public.agent_add_document(uuid, uuid, text, text, text, text, integer, text, jsonb)
  from public, anon, authenticated;
grant  execute on function public.agent_add_document(uuid, uuid, text, text, text, text, integer, text, jsonb)
  to service_role;

-- -----------------------------------------------------------------------------
-- 6. 계약 52' delete_document(p_document_id) -> jsonb {id, input_version}  (authenticated, 소유자만)
--    deleted_at = now(), masked_text = '', findings = [] (본문을 남기지 않음), input doc_ids 에서 제거(같은 버전 규칙).
--    오류: forbidden(42501) / not_found(P0002: 없음·타인·삭제된 작업). 이미 삭제된 본인 문서는 그대로 반환(멱등).
-- -----------------------------------------------------------------------------
create or replace function public.delete_document(p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_doc     public.documents%rowtype;
  v_deleted timestamptz;
  v_owner   uuid;
  v_input   public.artifacts%rowtype;
  v_ver     integer;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select d.* into v_doc from public.documents d where d.id = p_document_id;
  if v_doc.id is null or v_doc.owner_id <> v_uid then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select p.owner_id, p.deleted_at into v_owner, v_deleted
    from public.projects p
   where p.id = v_doc.project_id
   for update;
  if v_owner is null or v_owner <> v_uid or v_deleted is not null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- 잠금 뒤 다시 읽기(동시 삭제)
  select d.* into v_doc from public.documents d where d.id = p_document_id for update;

  if v_doc.deleted_at is not null then
    select a.version into v_ver
      from public.artifacts a
     where a.project_id = v_doc.project_id and a.stage = 'input'
     order by a.version desc limit 1;
    return jsonb_build_object('id', v_doc.id, 'input_version', v_ver);
  end if;

  update public.documents d
     set deleted_at  = now(),
         masked_text = '',
         findings    = '[]'::jsonb
   where d.id = v_doc.id;

  v_input := private.sync_input_doc_ids(v_doc.project_id, v_uid);

  insert into public.audit_logs (actor_id, action, target, detail)
  values (v_uid, 'document.delete', v_doc.id::text,
          jsonb_build_object('project_id', v_doc.project_id, 'input_version', v_input.version));

  return jsonb_build_object('id', v_doc.id, 'input_version', v_input.version);
end;
$$;

revoke execute on function public.delete_document(uuid) from public, anon, authenticated;
grant  execute on function public.delete_document(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 7. save_input(p_project_id, p_task_name, p_payload) 재정의 — 계약 21''
--    1000 판과 같다. 바뀐 것은 doc_ids 뿐:
--      - 보내도 되고 생략해도 된다. 보내면 형식(배열, 20개 이하, 원소는 uuid 모양 문자열)만 검사하고 값은 무시한다.
--        형식이 틀리면 22023 invalid_payload (M2 회귀 시험의 ['d1'] 도 그대로 거부).
--      - 저장되는 doc_ids = private.project_doc_ids(작업) (살아 있는 문서). 그래서 STEP 1 자동 저장이 문서 연결을 지우지 않는다.
--    answers 규칙(생략 = 유지, [] = 초기화)·버전 규칙·오류 순서는 1000 판과 같다. 버전 규칙은 private.write_input 으로 옮겼다.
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
  v_name    text;
  v_problem text;
  v_goal    text;
  v_payload jsonb;
  v_key     text;
  v_ans     jsonb;
  v_answers jsonb := '[]'::jsonb;
  v_qid     text;
  v_qids    text[] := array[]::text[];
  v_did     jsonb;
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

  -- doc_ids: 형식만 검사하고 값은 무시한다(서버 관리, C27)
  if p_payload ? 'doc_ids' then
    if jsonb_typeof(p_payload -> 'doc_ids') <> 'array'
       or jsonb_array_length(p_payload -> 'doc_ids') > 20 then
      raise exception 'invalid_payload' using errcode = '22023';
    end if;
    for v_did in select e.value from jsonb_array_elements(p_payload -> 'doc_ids') e loop
      if jsonb_typeof(v_did) <> 'string'
         or (v_did #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'invalid_payload' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- 추가 질문 답변 (C20, 1000 판과 같음)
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

  v_payload := jsonb_build_object('problem', v_problem, 'goal', v_goal,
                                  'doc_ids', private.project_doc_ids(v_proj.id));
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

  -- answers 키 생략 = 최신 입력의 답변 유지 / 명시적 [] = 초기화
  if not (p_payload ? 'answers')
     and v_latest.id is not null
     and jsonb_typeof(v_latest.payload -> 'answers') = 'array'
     and jsonb_array_length(v_latest.payload -> 'answers') > 0 then
    v_payload := v_payload || jsonb_build_object('answers', v_latest.payload -> 'answers');
  end if;

  return private.write_input(v_proj.id, v_uid, v_payload);
end;
$$;

revoke execute on function public.save_input(uuid, text, jsonb) from public, anon, authenticated;
grant  execute on function public.save_input(uuid, text, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 8. duplicate_project(p_project_id) 재정의 — 계약 #18
--    0500 판과 같다. 바뀐 것: 복사한 input 의 doc_ids 를 [] 로 바꾼다(문서는 복사하지 않으므로
--    원본 작업의 문서 id 가 새 작업 input 에 남지 않게).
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
    v_payload := v_payload || jsonb_build_object('doc_ids', '[]'::jsonb);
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

-- 적용 확인 (SQL Editor, 읽기만 — U17·U18). 기대값은 주석 오른쪽.
--   select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'documents';  -- 1
--   select (select relrowsecurity from pg_class where oid = 'public.documents'::regclass)            as rls_on,        -- true
--          has_table_privilege('anon', 'public.documents', 'select')                                  as anon_sel,      -- false
--          has_table_privilege('authenticated', 'public.documents', 'select')                         as auth_sel,      -- true
--          has_table_privilege('authenticated', 'public.documents', 'insert')                         as auth_ins,      -- false
--          has_table_privilege('authenticated', 'public.documents', 'update')                         as auth_upd,      -- false
--          has_table_privilege('authenticated', 'public.documents', 'delete')                         as auth_del,      -- false
--          has_table_privilege('service_role', 'public.documents', 'select')                          as svc_sel,       -- false
--          has_table_privilege('service_role', 'public.documents', 'insert')                          as svc_ins,       -- false
--          has_table_privilege('service_role', 'public.documents', 'update')                          as svc_upd,       -- false
--          has_table_privilege('service_role', 'public.documents', 'delete')                          as svc_del,       -- false
--          has_function_privilege('authenticated', 'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute') as auth_add, -- false
--          has_function_privilege('service_role',  'public.agent_add_document(uuid,uuid,text,text,text,text,integer,text,jsonb)', 'execute') as svc_add,  -- true
--          has_function_privilege('authenticated', 'public.delete_document(uuid)', 'execute')        as auth_delete_fn,-- true
--          has_function_privilege('anon', 'public.delete_document(uuid)', 'execute')                 as anon_delete_fn,-- false
--          has_function_privilege('authenticated', 'private.write_input(uuid,uuid,jsonb)', 'execute') as auth_write_in; -- false
