// =============================================================================
// Edge Function agent-run — 계약 #48'(start: analyze·assess·prd), 48-P(mask_preview), 48-D(add_document)
//
// 요청: POST, Authorization: Bearer <사용자 access token>
//   { action:'start', project_id, stage:'analyze'|'assess'|'prd' }       본문 ≤ 4KB
//     202 { run_id, status:'running', provider, model }
//     400 bad_request | invalid_stage / 401 / 403 forbidden / 404 not_found / 405
//     409 stage_locked(+lock_reason: DB DETAIL 의 고정 토큰, 예 grade_not_eligible = 승인된 판정 D/HOLD) | stale_input | run_in_progress
//     429 user_daily_limit(+reset_at, limit, used) | daily_limit(+reset_at) | rate_limited / 503 no_active_setting / 500 internal
//   { action:'mask_preview', project_id }                                 본문 ≤ 4KB
//     200 { input:{task_name, problem, goal, answers[], findings}, docs:[{id, filename, type_tag, masked_text, findings}], total_findings }
//     400 bad_request / 401 / 403 / 404 not_found.  저장·LLM·한도 소비 없음
//   { action:'add_document', project_id, filename, source, mime, type_tag, byte_size, text }   본문 ≤ 450KB(넘으면 413)
//     200 { document:{id, filename, source, mime, type_tag, byte_size, chars, findings, created_at}, masked_text, input_version }
//     400 bad_request·invalid_document·empty_text·document_too_long·invalid_text / 401 / 403 / 404 not_found·project_deleted
//     409 document_limit·document_total_limit / 413 payload_too_large / 500 internal
//   본문은 { error, ... } 만.
//
// 흐름(start): CORS -> 메서드 -> 사용자 인증 -> 본문 검사 -> agent_start_run(서비스) -> 202 -> EdgeRuntime.waitUntil(루프)
//   루프 준비(사용자 토큰·RLS): 업무명·최신 input, 살아 있는 문서 목록(analyze·assess — 본문은 extract_document 가 읽음),
//   단계 입력(C30: assess = 승인된 analysis, prd = 승인된 analysis·assessment + 문서 이름만)
// 권한(§6.4): 서비스 키는 llm_claim_for_run·llm_consume·run 상태/로그·agent_save_artifact·agent_add_document 에만.
//   업무 입력·문서·앞 단계 결과 읽기는 사용자 토큰(RLS). documents 는 service_role 에 테이블 권한이 없다(1300).
// 로그(진단): {fn, event, run_id, db_code, http_status, error_code, key_source} 와 상태값·개수만.
//   키·토큰·사용자 id·요청 본문·업무 텍스트·파일명·Provider 본문 금지.
// =============================================================================
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';
import { corsFor, jsonResponse } from '../_shared/cors.ts';
import { requireActiveUser, serviceClient, serviceKeySource, userClient } from '../_shared/auth.ts';
import { getProvider } from '../_shared/llm/index.ts';
import { createGateway, type ClaimResult, type ConsumeResult } from '../_shared/llm/gateway.ts';
import { runLoop, type DocReadResult, type LoopResult, type RawInputs, type SaveArtifactResult, type StageContext } from '../_shared/agent/loop.ts';
import { initState, type DocState, type RunStage, type RunState } from '../_shared/agent/state.ts';
import {
  addDocumentError, addDocumentResponse, ADD_DOCUMENT_BODY_MAX, bodyLimitError, buildMaskPreview, parseJsonObject, prepareAddDocument,
  readBodyCapped, type StoredDoc,
} from '../_shared/agent/documents.ts';
import { createLogger, type RunLogRow } from '../_shared/agent/logger.ts';
import { maskDeep, maskPii } from '../_shared/pii/mask.ts';
import { TOOLS } from '../_shared/tools/index.ts';
import { ACTIVE } from '../_shared/prompts/index.gen.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGES = new Set(['analyze', 'assess', 'prd']);
const MAX_STATE_BYTES = 500 * 1024;
const MAX_DOCS = 5;

type LogFields = Record<string, string | number | boolean | null>;
function log(fields: LogFields): void {
  console.log(JSON.stringify({ fn: 'agent-run', ...fields }));
}

function dbCode(e: unknown): string | null {
  const c = e && typeof e === 'object' ? (e as Record<string, unknown>).code : null;
  return typeof c === 'string' && c !== '' ? c.slice(0, 16) : null;
}
function dbToken(e: unknown): string {
  const m = e && typeof e === 'object' ? (e as Record<string, unknown>).message : null;
  return typeof m === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(m) ? m : '';
}
function dbDetails(e: unknown): string {
  const d = e && typeof e === 'object' ? (e as Record<string, unknown>).details : null;
  return typeof d === 'string' ? d.slice(0, 200) : '';
}
function detailField(details: string, key: string): string | null {
  const m = new RegExp(`(?:^|;)${key}=([^;]{1,64})`).exec(details);
  return m ? m[1] : null;
}

// -----------------------------------------------------------------------------
// agent_start_run 오류 -> HTTP (계약 #48, backend changes D5·D6)
// -----------------------------------------------------------------------------
function startErrorResponse(err: unknown, cors: Record<string, string>): Response {
  const code = dbCode(err);
  const token = dbToken(err);
  const details = dbDetails(err);
  if (code === '55000' && token === 'stage_locked') {
    // DETAIL lock_reason(need_approval_1·need_approval_2·grade_not_eligible) — 고정 토큰일 때만 덧붙인다(화면 안내용)
    const reason = detailField(details, 'lock_reason');
    return jsonResponse(409, reason && /^[a-z][a-z0-9_]{0,39}$/.test(reason) ? { error: token, lock_reason: reason } : { error: token }, cors);
  }
  if (code === '55000' && (token === 'stale_input' || token === 'run_in_progress')) {
    return jsonResponse(409, { error: token }, cors);
  }
  if (code === '55000' && token === 'no_active_setting') return jsonResponse(503, { error: token }, cors);
  if (code === '55000' && token === 'project_deleted') return jsonResponse(404, { error: 'not_found' }, cors);
  if (code === '54000' && token === 'user_daily_limit') {
    const limit = Number(detailField(details, 'limit'));
    const used = Number(detailField(details, 'used'));
    return jsonResponse(429, {
      error: token,
      reset_at: detailField(details, 'reset_at'),
      limit: Number.isFinite(limit) ? limit : null,
      used: Number.isFinite(used) ? used : null,
    }, cors);
  }
  if (code === '54000' && token === 'daily_limit') {
    return jsonResponse(429, { error: token, reset_at: detailField(details, 'reset_at') }, cors);
  }
  if (code === 'P0002') return jsonResponse(404, { error: 'not_found' }, cors);
  if (code === '42501') return jsonResponse(403, { error: 'forbidden' }, cors);
  if (code === '22023' && (token === 'invalid_stage' || token === 'invalid_prompt_version')) {
    return jsonResponse(400, { error: token }, cors);
  }
  log({ event: 'start_failed', db_code: code, error_code: token || null, key_source: serviceKeySource() });
  return jsonResponse(500, { error: 'internal' }, cors);
}

// -----------------------------------------------------------------------------
// 루프 실행 (202 응답 뒤 백그라운드)
// -----------------------------------------------------------------------------
interface RunRow {
  id: string;
  project_id: string;
  owner_id: string;
  stage: RunStage;
  setting_id: string | null;
  provider: string;
  model: string;
  state: unknown;
  started_at: string;
}

type ReadFail = { ok: false; code: string; db_code: string | null };

/** 업무명·최신 input (사용자 토큰). 작업이 없거나 보이지 않으면 not_found */
async function readInputs(uc: SupabaseClient, projectId: string): Promise<{ ok: true; raw: RawInputs } | ReadFail> {
  const proj = await uc.from('projects').select('task_name').eq('id', projectId).is('deleted_at', null).maybeSingle();
  if (proj.error) return { ok: false, code: dbCode(proj.error) === '42501' ? 'forbidden' : 'internal', db_code: dbCode(proj.error) };
  if (!proj.data) return { ok: false, code: 'not_found', db_code: null };
  const inp = await uc.from('artifacts').select('payload').eq('project_id', projectId).eq('stage', 'input')
    .order('version', { ascending: false }).limit(1).maybeSingle();
  if (inp.error) return { ok: false, code: 'internal', db_code: dbCode(inp.error) };
  const p = (inp.data?.payload ?? {}) as Record<string, unknown>;
  const answers = Array.isArray(p.answers) ? (p.answers as Record<string, unknown>[]) : [];
  return {
    ok: true,
    raw: {
      task_name: String(proj.data.task_name ?? ''),
      problem: typeof p.problem === 'string' ? p.problem : '',
      goal: typeof p.goal === 'string' ? p.goal : null,
      answers: answers.slice(0, 10).map((a) => ({
        question_id: String(a?.question_id ?? ''), question: String(a?.question ?? ''), answer: String(a?.answer ?? ''),
      })),
    },
  };
}

/** 살아 있는 문서(사용자 토큰). withText=false 면 본문 없이 목록만 */
async function listDocuments(uc: SupabaseClient, projectId: string, withText: boolean): Promise<{ ok: true; docs: StoredDoc[]; chars: number[] } | ReadFail> {
  const cols = withText ? 'id,filename,type_tag,chars,findings,masked_text' : 'id,filename,type_tag,chars';
  const r = await uc.from('documents').select(cols).eq('project_id', projectId).is('deleted_at', null)
    .order('created_at', { ascending: true }).limit(MAX_DOCS);
  if (r.error) return { ok: false, code: dbCode(r.error) === '42501' ? 'forbidden' : 'internal', db_code: dbCode(r.error) };
  const rows = (Array.isArray(r.data) ? r.data : []) as unknown as Record<string, unknown>[];
  return {
    ok: true,
    docs: rows.map((d) => ({
      // SEC-F-24: 옛 행의 원문 파일명 대비 — state·PRD 문서 이름 목록·LLM 프롬프트에는 마스킹한 이름만
      id: String(d.id), filename: maskPii(String(d.filename ?? '')).masked_text, type_tag: String(d.type_tag ?? 'other'),
      masked_text: typeof d.masked_text === 'string' ? d.masked_text : '', findings: d.findings ?? [],
    })),
    chars: rows.map((d) => (typeof d.chars === 'number' ? d.chars : 0)),
  };
}

/** 승인된 최신 앞 단계 결과(사용자 토큰). 최신 버전이 승인 전이면 없음(시작 RPC 가 이미 잠금을 본다) */
async function readApproved(uc: SupabaseClient, projectId: string, stage: 'analysis' | 'assessment'): Promise<{ ok: true; payload: Record<string, unknown> | null; version: number | null } | ReadFail> {
  const r = await uc.from('artifacts').select('version,payload,approved_at').eq('project_id', projectId).eq('stage', stage)
    .order('version', { ascending: false }).limit(1).maybeSingle();
  if (r.error) return { ok: false, code: 'internal', db_code: dbCode(r.error) };
  if (!r.data || !r.data.approved_at) return { ok: true, payload: null, version: null };
  const p = r.data.payload;
  return { ok: true, payload: p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null, version: Number(r.data.version) };
}

async function readStageContext(uc: SupabaseClient, projectId: string, stage: RunStage, docNames: string[]): Promise<{ ok: true; context: StageContext } | ReadFail> {
  if (stage === 'analyze') return { ok: true, context: {} };
  const an = await readApproved(uc, projectId, 'analysis');
  if (!an.ok) return an;
  if (!an.payload) return { ok: false, code: 'stage_locked', db_code: null };
  const context: StageContext = { analysis: an.payload, analysis_version: an.version };
  if (stage === 'prd') {
    const as = await readApproved(uc, projectId, 'assessment');
    if (!as.ok) return as;
    if (!as.payload) return { ok: false, code: 'stage_locked', db_code: null };
    context.assessment = as.payload;
    context.assessment_version = as.version;
    context.doc_names = docNames;
  }
  return { ok: true, context };
}

/** extract_document 의 읽기(사용자 토큰·RLS). 본문은 메모리로만 돌려준다 */
function documentReader(uc: SupabaseClient, projectId: string): (docId: string) => Promise<DocReadResult> {
  return async (docId: string) => {
    const r = await uc.from('documents').select('id,filename,type_tag,chars,masked_text').eq('id', docId).eq('project_id', projectId)
      .is('deleted_at', null).maybeSingle();
    if (r.error) return { ok: false, code: dbCode(r.error) === '42501' ? 'forbidden' : 'internal', db_code: dbCode(r.error) };
    if (!r.data) return { ok: false, code: 'not_found' };
    const text = typeof r.data.masked_text === 'string' ? r.data.masked_text : '';
    return {
      ok: true, doc_id: String(r.data.id), file_name: String(r.data.filename ?? ''), type_tag: String(r.data.type_tag ?? 'other'),
      text, char_count: [...text].length,
    };
  };
}

function trimState(state: RunState): Record<string, unknown> {
  // 문서 본문은 runs.state 에 남기지 않는다(documents 에 이미 있음, 500KB 상한 보호). 다시 시작하면 extract_document 로 읽는다
  const docs = state.docs.map((d): DocState => {
    const { text: _t, ...rest } = d;
    return rest;
  });
  let s = maskDeep({ ...state, docs }) as unknown as Record<string, unknown>; // 강제 지점 ③
  let json = JSON.stringify(s);
  if (json.length > MAX_STATE_BYTES) {
    s = { ...s, tool_history: (s.tool_history as unknown[]).slice(-20) };
    json = JSON.stringify(s);
  }
  if (json.length > MAX_STATE_BYTES) {
    const d = s.draft as Record<string, unknown> | null;
    s = { ...s, draft: d ? { ...d, payload: null, errors: ['초안이 너무 커 state 에 보관하지 않음'] } : null };
  }
  return s;
}

async function executeRun(run: RunRow, accessToken: string): Promise<void> {
  const svc = serviceClient();
  const runId = run.id;
  const t0 = Date.parse(run.started_at) || Date.now();

  const insertLog = async (row: RunLogRow) => {
    const { error, status } = await svc.from('run_logs').insert(row);
    return error ? { ok: false as const, db_code: dbCode(error), http_status: status ?? null } : { ok: true as const };
  };
  const logger = createLogger(runId, insertLog, (d) => log({ event: 'log_insert_failed', run_id: runId, db_code: d.db_code, http_status: d.http_status }));

  const isCancelled = async (): Promise<boolean> => {
    const { data, error } = await svc.from('runs').select('cancel_requested,status').eq('id', runId).maybeSingle();
    if (error) {
      log({ event: 'cancel_check_failed', run_id: runId, db_code: dbCode(error) });
      return false;
    }
    return !data || data.cancel_requested === true || data.status !== 'running';
  };

  const persist = async (state: RunState): Promise<boolean> => {
    const { data, error, status } = await svc.from('runs').update({
      state: trimState(state),
      iteration: state.iteration,
      tokens_in: state.tokens.input,
      tokens_out: state.tokens.output,
      heartbeat_at: new Date().toISOString(),
    }).eq('id', runId).eq('status', 'running').select('id');
    if (error) {
      log({ event: 'persist_failed', run_id: runId, db_code: dbCode(error), http_status: status ?? null, key_source: serviceKeySource() });
      return dbCode(error) !== '55000';
    }
    return Array.isArray(data) && data.length === 1;
  };

  const claim = async (): Promise<ClaimResult> => {
    const { data, error } = await svc.rpc('llm_claim_for_run', { p_run_id: runId });
    if (error) {
      log({ event: 'claim_failed', run_id: runId, db_code: dbCode(error), error_code: dbToken(error) || null, key_source: serviceKeySource() });
      return { ok: false, code: dbToken(error) || 'internal' };
    }
    const d = data as Record<string, unknown> | null;
    const apiKey = d && typeof d.api_key === 'string' ? d.api_key : null;
    if (d) d.api_key = null;
    if (!d || typeof d.provider !== 'string' || typeof d.model !== 'string' || !apiKey) {
      log({ event: 'claim_shape_invalid', run_id: runId });
      return { ok: false, code: 'internal' };
    }
    return { ok: true, provider: d.provider, model: d.model, apiKey };
  };

  const consume = async (): Promise<ConsumeResult> => {
    const { data, error } = await svc.rpc('llm_consume', {
      p_user_id: run.owner_id, p_run_id: runId, p_setting_id: run.setting_id, p_kind: 'generate',
    });
    if (error) {
      log({ event: 'consume_failed', run_id: runId, db_code: dbCode(error), error_code: dbToken(error) || null });
      return { ok: false, error: dbToken(error) || 'internal' };
    }
    const d = (data ?? {}) as Record<string, unknown>;
    if (d.ok === true) return { ok: true };
    return {
      ok: false,
      reason: typeof d.reason === 'string' ? d.reason : 'internal',
      retry_after: typeof d.retry_after === 'number' ? d.retry_after : undefined,
      reset_at: typeof d.reset_at === 'string' ? d.reset_at : undefined,
      limit: typeof d.limit === 'number' ? d.limit : undefined,
      used: typeof d.used === 'number' ? d.used : undefined,
    };
  };

  const saveArtifact = async (stage: string, payload: Record<string, unknown>): Promise<SaveArtifactResult> => {
    // 강제 지점 ④(재작업 2, SEC-F-21·22): 저장 직전 다시 maskDeep — 멱등이라 검증 통과 초안과 같은 값, 제어문자·NUL 없음
    const { data, error } = await svc.rpc('agent_save_artifact', { p_run_id: runId, p_stage: stage, p_payload: maskDeep(payload) });
    if (error) {
      log({ event: 'save_failed', run_id: runId, db_code: dbCode(error), error_code: dbToken(error) || null });
      return { ok: false, code: dbToken(error) || 'internal', db_code: dbCode(error) };
    }
    const d = (data ?? {}) as Record<string, unknown>;
    return { ok: true, artifact_id: String(d.artifact_id ?? ''), version: Number(d.version ?? 0) };
  };

  const gateway = createGateway({
    claim, consume, getProvider,
    log: logger,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    isCancelled,
    // 재작업 1: Provider 4xx 진단(정제된 status·message 200자, 키·입력 원문 없음)과 스키마 대체 경로를 Edge 로그에
    diag: (f) => log({ ...f, run_id: runId }),
  });

  const finish = async (r: LoopResult) => {
    if (r.gone) {
      log({ event: 'run_gone', run_id: runId });
      return;
    }
    const { error } = await svc.rpc('agent_finish_run', {
      p_run_id: runId, p_status: r.status, p_error_code: r.error_code, p_error_message: r.error_message, p_audit_action: r.audit_action,
    });
    if (error) log({ event: 'finish_failed', run_id: runId, db_code: dbCode(error), error_code: dbToken(error) || null });
    log({ event: 'run_end', run_id: runId, status: r.status, error_code: r.error_code });
  };

  const state = initState(run.state, run);
  try {
    const uc = userClient(accessToken);
    const prepFail = async (f: ReadFail, what: string) => {
      const code = f.code === 'not_found' ? 'forbidden' : f.code;
      log({ event: 'input_read_failed', run_id: runId, db_code: f.db_code, error_code: code, stage: run.stage, what });
      const msg = code === 'forbidden' ? '권한이 없어 실행을 중단했습니다.'
        : code === 'stage_locked' ? '승인된 앞 단계 결과가 없어 실행을 중단했습니다.'
        : '서버 오류로 실행을 중단했습니다. 다시 시도해 주세요.';
      await logger({ type: 'error', tool: null, summary: `실행 준비(${what})에 실패해 중단합니다.`, payload: { error_code: code, final: true } });
      await finish({ status: 'failed', error_code: code, error_message: msg, audit_action: code === 'forbidden' ? 'run.permission_denied' : null });
    };
    const inp = await readInputs(uc, run.project_id);
    if (!inp.ok) return await prepFail(inp, 'input');
    const docs = await listDocuments(uc, run.project_id, false);
    if (!docs.ok) return await prepFail(docs, 'documents');
    const ctx = await readStageContext(uc, run.project_id, run.stage, docs.docs.map((d) => d.filename));
    if (!ctx.ok) return await prepFail(ctx, 'context');
    // 참고문서: analyze·assess 만 본문을 읽는다(prd 는 이름만, C30). 상태 기록에는 본문 없이 목록만
    if (run.stage !== 'prd' && state.docs.length === 0) {
      state.docs = docs.docs.map((d, i) => ({
        doc_id: d.id.toLowerCase(), file_name: d.filename, type_tag: d.type_tag,
        extracted: false, masked: false, failed: false, char_count: docs.chars[i] ?? null,
      }));
    }
    if (run.stage === 'prd') state.docs = [];
    const raw: RawInputs = { ...inp.raw, context: ctx.context };
    const result = await runLoop(state, raw, {
      now: () => Date.now(),
      llm: gateway.generate,
      tools: TOOLS,
      isCancelled,
      persist,
      log: logger,
      saveArtifact,
      readDocument: documentReader(uc, run.project_id),
    }, undefined, t0);
    await finish(result);
  } catch (e) {
    log({ event: 'run_unhandled', run_id: runId, error_name: e instanceof Error ? e.name : 'unknown' });
    await logger({ type: 'error', tool: null, summary: '서버 오류로 실행을 중단했습니다.', payload: { error_code: 'internal', final: true } });
    await finish({ status: 'failed', error_code: 'internal', error_message: '서버 오류로 실행을 중단했습니다. 다시 시도해 주세요.', audit_action: null });
  }
}

// -----------------------------------------------------------------------------
// 48-D add_document: 원문은 이 함수 메모리에만. 마스킹본만 서비스 전용 RPC 로 저장
// -----------------------------------------------------------------------------
async function addDocument(svc: SupabaseClient, userId: string, body: Record<string, unknown>, cors: Record<string, string>): Promise<Response> {
  const prep = prepareAddDocument(body);
  if (!prep.ok) return jsonResponse(prep.status, { error: prep.error }, cors);
  const { data, error, status } = await svc.rpc('agent_add_document', { p_user_id: userId, ...prep.rpc });
  if (error) {
    const f = addDocumentError(dbCode(error), dbToken(error));
    if (f.status === 500) {
      log({ event: 'document_add_failed', db_code: dbCode(error), http_status: status ?? null, error_code: dbToken(error) || null, key_source: serviceKeySource() });
    }
    return jsonResponse(f.status, { error: f.error }, cors);
  }
  const row = (data ?? null) as Record<string, unknown> | null;
  if (!row || typeof row.id !== 'string') {
    log({ event: 'document_add_shape_invalid' });
    return jsonResponse(500, { error: 'internal' }, cors);
  }
  log({ event: 'document_added', chars: typeof row.chars === 'number' ? row.chars : null });
  return jsonResponse(200, addDocumentResponse(row, prep.masked_text), cors);
}

// -----------------------------------------------------------------------------
// 48-P mask_preview: 사용자 토큰으로 읽고 마스킹만(저장·LLM·한도 없음)
// -----------------------------------------------------------------------------
async function maskPreview(token: string, body: Record<string, unknown>, cors: Record<string, string>): Promise<Response> {
  const pidRaw = body.project_id;
  if (typeof pidRaw !== 'string' || !UUID_RE.test(pidRaw)) return jsonResponse(400, { error: 'bad_request' }, cors);
  const pid = pidRaw.toLowerCase();
  const uc = userClient(token);
  const fail = (f: ReadFail) => {
    if (f.code === 'not_found') return jsonResponse(404, { error: 'not_found' }, cors);
    if (f.code === 'forbidden') return jsonResponse(403, { error: 'forbidden' }, cors);
    log({ event: 'preview_read_failed', db_code: f.db_code, error_code: f.code });
    return jsonResponse(500, { error: 'internal' }, cors);
  };
  const inp = await readInputs(uc, pid);
  if (!inp.ok) return fail(inp);
  const docs = await listDocuments(uc, pid, true);
  if (!docs.ok) return fail(docs);
  return jsonResponse(200, buildMaskPreview(inp.raw, docs.docs), cors);
}

// -----------------------------------------------------------------------------
// 진입점
// -----------------------------------------------------------------------------
Deno.serve(async (req: Request): Promise<Response> => {
  const cors = corsFor(req);
  if (cors.rejected) return jsonResponse(403, { error: 'forbidden' }, cors.headers);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors.headers });
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'method_not_allowed' }, { ...cors.headers, Allow: 'POST, OPTIONS' });
  }

  try {
    const svc = serviceClient();
    const auth = await requireActiveUser(req, svc);
    if (!auth.ok) {
      if (auth.status === 500) {
        log({ event: 'auth_lookup_failed', db_code: auth.diag?.db_code ?? null, http_status: auth.diag?.http_status ?? null, key_source: serviceKeySource() });
      }
      return jsonResponse(auth.status, { error: auth.error }, cors.headers);
    }

    // 본문: add_document 상한(450KB)까지만 스트림으로 읽고, 다른 동작은 4KB 를 넘으면 400
    const rb = await readBodyCapped(req, ADD_DOCUMENT_BODY_MAX);
    if (!rb.ok) {
      return rb.reason === 'too_large'
        ? jsonResponse(413, { error: 'payload_too_large' }, cors.headers)
        : jsonResponse(400, { error: 'bad_request' }, cors.headers);
    }
    const body = parseJsonObject(rb.text);
    const action = body?.action;
    const bytes = new TextEncoder().encode(rb.text).byteLength;
    const tooBig = bodyLimitError(action, bytes);
    if (tooBig) return jsonResponse(tooBig.status, { error: tooBig.error }, cors.headers);
    if (!body) return jsonResponse(400, { error: 'bad_request' }, cors.headers);

    if (action === 'add_document') return await addDocument(svc, auth.userId, body, cors.headers);
    if (action === 'mask_preview') return await maskPreview(auth.token, body, cors.headers);

    const projectId = body.project_id;
    const stage = body.stage;
    if (action !== 'start' || typeof projectId !== 'string' || !UUID_RE.test(projectId) || typeof stage !== 'string') {
      return jsonResponse(400, { error: 'bad_request' }, cors.headers);
    }
    if (!STAGES.has(stage)) return jsonResponse(400, { error: 'invalid_stage' }, cors.headers);
    const pid = projectId.toLowerCase();

    const stageCfg = ACTIVE?.stages?.[stage];
    const promptVersion = stageCfg ? `${stageCfg.plan}+${stageCfg.worker}` : null;
    const { data, error } = await svc.rpc('agent_start_run', {
      p_user_id: auth.userId, p_project_id: pid, p_stage: stage, p_prompt_version: promptVersion,
    });
    if (error) return startErrorResponse(error, cors.headers);
    const run = data as RunRow | null;
    if (!run || typeof run.id !== 'string') {
      log({ event: 'start_shape_invalid' });
      return jsonResponse(500, { error: 'internal' }, cors.headers);
    }
    log({ event: 'run_start', run_id: run.id, stage, provider: run.provider, model: run.model });

    const task = executeRun(run, auth.token);
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime && typeof EdgeRuntime.waitUntil === 'function') {
      EdgeRuntime.waitUntil(task);
    } else {
      task.catch(() => {});
    }
    return jsonResponse(202, { run_id: run.id, status: 'running', provider: run.provider, model: run.model }, cors.headers);
  } catch (e) {
    log({ event: 'unhandled', error_name: e instanceof Error ? e.name : 'unknown', key_source: serviceKeySource() });
    return jsonResponse(500, { error: 'internal' }, cors.headers);
  }
});
