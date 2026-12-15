#!/usr/bin/env node
// =============================================================================
// M5 평가 러너 — 세팅 하나로 평가셋 사례를 실제 서비스(agent-run)에 돌려 결과를 eval/results/ 에 누적한다.
//   Node 18+ 내장 fetch 만 사용, npm 의존성 없음. 계정·.env 처리는 supabase/tests/rest/rls_check.mjs 와 같다
//   (SUPABASE_URL·SUPABASE_ANON_KEY·TEST_PASSWORD, TEST_EMAIL_PREFIX/DOMAIN). service_role 키가 들어오면 멈춘다.
//   토큰·비밀번호·키·이메일은 출력·결과 파일에 쓰지 않는다.
//
// 세팅 (M5 사용자 결정):
//   S1  활성 설정 "Gemini API"(gemini-3.5-flash-lite) + 참고문서(사례에 docs 가 있으면 add_document)
//   S2  "M4 AC-14" 설정(gemini-3.6-flash) + 참고문서. 단계 start 직전에만 AC-14 설정을 활성 -> start -> 즉시 원래 활성 복구
//       (rls_check ac14 와 같은 방식: 비활성·gemini·연결 테스트 성공·활성과 다른 모델, 이름에 'AC-14' 우선).
//       실행은 시작 시점 설정을 유지한다(LLM-06). finally 에서 원래 활성 재확인. 테스트 관리자(admin) 로그인 필요.
//   S3  S1 모델, 참고문서 없음(add_document 생략)
//
// 사례 흐름(분석·판정만): 작업 생성('[M5 eval] ' + 업무명) -> save_input -> (문서) -> analyze start/poll -> 승인 ①(approve_artifact)
//   -> assess start/poll -> 판정 결과 기록. 판정 승인 ② 는 하지 않는다(--prd 가 한다).
// --prd (S1 만): S1 결과 파일의 작업에서 승인 ②(approve_assessment 그대로) -> prd start/poll -> 섹션 충족 기록.
//   기본 사례 case-01(A)·case-03(B). 예측 등급이 A/B/C 가 아니면 건너뜀.
//
// 사용법 (프로젝트 루트):
//   node eval/run_eval.mjs --setting S1|S2|S3 [--cases 01,02] [--as A|B] [--resume] [--retry-failed] [--env PATH]
//   node eval/run_eval.mjs --setting S1 --prd [--cases 01,03] [--as A|B] [--resume]
//   node eval/run_eval.mjs --summarize          # eval/results/*.json -> docs/evaluation.md 표(마커 사이) 갱신 + 출력
//   node eval/run_eval.mjs --plan               # Gemini 호출 없이 예상 호출 수만 출력
//
// 결과: eval/results/{setting}_{YYYY-MM-DD}.json (PRD: {setting}-prd_{date}.json, 날짜는 서울 기준).
//   사례 하나가 끝날 때마다 원자적으로 저장. 같은 날짜 파일이 이미 있으면 --resume 이 필요하다(--resume 은 그 세팅의 가장 최근
//   파일을 이어 쓰고, 이미 있는 사례를 건너뜀. --retry-failed 면 outcome=failed 사례만 다시 실행해 교체).
// 재시도·중단:
//   - start 응답 5xx·네트워크 오류, 또는 run 이 provider_error + 마지막 error 로그 http 5xx 로 실패 -> 그 단계만 1회 다시 실행
//     (Gateway 내부 재시도 3회와 별개. 사례 결과에 attempts 기록)
//   - 429 user_daily_limit / daily_limit (start 응답 또는 run error_code) -> 즉시 멈추고 남은 사례를 출력(그 사례는 interrupted 로 기록)
//   - 사례 시작 전 get_my_llm_usage 로 남은 호출이 그 사례 최대 예상치보다 적으면 시작하지 않고 멈춘다(반쯤 돈 사례 방지)
// 종료 코드: 0 완료 / 1 실패 사례 있음 / 2 준비 필요(로그인·관리자·설정) / 3 인자·설정 오류 / 4 한도로 중단 / 5 활성 설정 복구 실패
// =============================================================================

import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile, testPasswordProblem } from '../supabase/tests/rest/rls_check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const CASES_DIR = resolve(HERE, 'cases');
const RESULTS_DIR = resolve(HERE, 'results');
const EVAL_DOC = resolve(ROOT, 'docs', 'evaluation.md');
const ACTIVE_JSON = resolve(ROOT, 'supabase', 'functions', '_shared', 'prompts', 'active.json');

export const PREFIX = '[M5 eval]';
const POLL_MS = { analyze: 240_000, assess: 240_000, prd: 300_000 };
const AC14_NAME_RE = /AC-14/i;

export const SETTINGS = {
  S1: { label: 'S1', desc: '활성 "Gemini API" + 참고문서', model: 'gemini-3.5-flash-lite', docs: true, switchTo: null },
  S2: { label: 'S2', desc: '"M4 AC-14" + 참고문서 (start 때만 활성 전환)', model: 'gemini-3.6-flash', docs: true, switchTo: 'AC-14' },
  S3: { label: 'S3', desc: 'S1 모델, 참고문서 없음', model: 'gemini-3.5-flash-lite', docs: false, switchTo: null },
};

// 단계별 Provider 요청(사용자 일일 카운터) 추정 범위 — M3b QA 실측(_workspace/M3b/03_qa-verifier_report.md "Gemini 사용량")
//   분석: 문서 없음 2~3, 문서 1~3건 4~5 / 판정 2~4 / PRD 3(+보완 1)
export const CALLS = { analyze_nodoc: [2, 3], analyze_doc: [4, 5], assess: [2, 4], prd: [3, 4] };
export const PRD_DEFAULT_CASES = ['case-01', 'case-03'];

// ---------------------------------------------------------------------------
// 인자
// ---------------------------------------------------------------------------
export function parseArgs(argv) {
  const a = { setting: null, cases: null, as: 'A', resume: false, retryFailed: false, prd: false, summarize: false, plan: false, env: resolve(ROOT, '.env') };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--setting') a.setting = String(argv[++i] ?? '').toUpperCase();
    else if (x === '--cases') a.cases = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean).map(normCaseId);
    else if (x === '--as') a.as = String(argv[++i] ?? '').toUpperCase();
    else if (x === '--resume') a.resume = true;
    else if (x === '--retry-failed') { a.retryFailed = true; a.resume = true; }
    else if (x === '--prd') a.prd = true;
    else if (x === '--summarize') a.summarize = true;
    else if (x === '--plan') a.plan = true;
    else if (x === '--env') a.env = resolve(process.cwd(), argv[++i] ?? '');
    else if (x === '-h' || x === '--help') a.help = true;
    else throw new Error(`알 수 없는 인자: ${x}`);
  }
  if (a.help || a.summarize || a.plan) return a;
  if (!SETTINGS[a.setting]) throw new Error('--setting 은 S1·S2·S3 중 하나');
  if (!['A', 'B'].includes(a.as)) throw new Error('--as 는 A 또는 B');
  if (a.prd && a.setting !== 'S1') throw new Error('--prd 는 S1 에서만 실행한다(M5 범위)');
  return a;
}

export function normCaseId(s) {
  const m = /^(?:case-)?0?(\d{1,2})$/i.exec(String(s).trim());
  if (!m) throw new Error(`사례 번호 형식 오류: ${s}`);
  return `case-${m[1].padStart(2, '0')}`;
}

export function loadCases(ids) {
  const all = readdirSync(CASES_DIR).filter((f) => /^case-\d{2}\.json$/.test(f)).sort()
    .map((f) => JSON.parse(readFileSync(resolve(CASES_DIR, f), 'utf8')));
  if (!ids) return all;
  const out = ids.map((id) => all.find((c) => c.id === id));
  const miss = ids.filter((id, i) => !out[i]);
  if (miss.length) throw new Error(`없는 사례: ${miss.join(', ')}`);
  return out;
}

export const seoulDate = (d = new Date()) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
export const gradeCode = (g) => (g === '보류' ? 'HOLD' : g ?? null);

// 사례 하나의 예상 Provider 요청 [최소, 최대]
export function caseCallRange(c, setting, withPrd = false) {
  const doc = SETTINGS[setting].docs && (c.docs ?? []).length > 0;
  const an = doc ? CALLS.analyze_doc : CALLS.analyze_nodoc;
  const r = [an[0] + CALLS.assess[0], an[1] + CALLS.assess[1]];
  if (withPrd) { r[0] += CALLS.prd[0]; r[1] += CALLS.prd[1]; }
  return r;
}

// ---------------------------------------------------------------------------
// .env·HTTP (rls_check 와 같은 규칙)
// ---------------------------------------------------------------------------
function parseEnvFile(path) {
  const out = {};
  for (const raw of readFileSync(path, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    else { const h = val.indexOf(' #'); if (h >= 0) val = val.slice(0, h).trim(); }
    out[key] = val;
  }
  return out;
}
const isPlaceholder = (v) => !v || /^<.*>$/.test(v);
function looksPrivilegedKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  const p = key.split('.');
  if (p.length !== 3) return false;
  try { return JSON.parse(Buffer.from(p[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))?.role === 'service_role'; } catch { return false; }
}
class ConfigError extends Error {}
function loadConfig(envPath) {
  if (!existsSync(envPath)) throw new ConfigError(`.env 파일이 없습니다: ${envPath}`);
  const f = parseEnvFile(envPath);
  const get = (k, d) => process.env[k] ?? f[k] ?? d;
  const cfg = {
    url: String(get('SUPABASE_URL', '')).replace(/\/+$/, ''), anonKey: String(get('SUPABASE_ANON_KEY', '')), password: String(get('TEST_PASSWORD', '')),
    domain: String(get('TEST_EMAIL_DOMAIN', 'example.test')) || 'example.test', prefix: String(get('TEST_EMAIL_PREFIX', 'mq5test')) || 'mq5test',
  };
  if (isPlaceholder(cfg.url) || !/^https?:\/\//.test(cfg.url)) throw new ConfigError('SUPABASE_URL 이 비었거나 형식이 잘못됐습니다.');
  if (isPlaceholder(cfg.anonKey)) throw new ConfigError('SUPABASE_ANON_KEY 가 비었습니다.');
  if (looksPrivilegedKey(cfg.anonKey)) throw new ConfigError('SUPABASE_ANON_KEY 에 service_role/secret 키가 들어 있습니다. 실행을 중단합니다.');
  const pw = testPasswordProblem(cfg.password);
  if (pw) throw new ConfigError(pw);
  return cfg;
}

let CFG;
const SECRETS = new Set();
function redact(text) {
  let t = String(text);
  for (const s of [...SECRETS, CFG?.password, CFG?.anonKey]) if (s && s.length >= 6) t = t.split(s).join('[REDACTED]');
  return t;
}
const say = (...p) => console.log(redact(p.join(' ')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(method, path, { token, body } = {}) {
  const headers = { apikey: CFG.anonKey, Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method === 'POST' && path.startsWith('/rest/v1/') && !path.startsWith('/rest/v1/rpc/')) headers.Prefer = 'return=representation'; // 오케스트레이터 수정: insert 응답에 행 받기
  let res;
  try { res = await fetch(CFG.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); } catch (e) { return { status: 0, data: null, networkError: String(e?.message ?? e) }; }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  return { status: res.status, data };
}
const ok2xx = (s) => s >= 200 && s < 300;
const asObj = (r) => (r?.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : null);
const asRows = (r) => (Array.isArray(r?.data) ? r.data : null);
const errCode = (r) => { const d = asObj(r) ?? {}; return d.error ?? d.code ?? d.error_code ?? (r?.status === 0 ? 'network' : null); };
const brief = (r) => `${r.status} ${errCode(r) ?? ''}`.trim();
const rpc = (name, token, body) => http('POST', `/rest/v1/rpc/${name}`, { token, body });
const fnCall = (token, body) => http('POST', '/functions/v1/agent-run', { token, body });

async function login(email) {
  const r = await http('POST', '/auth/v1/token?grant_type=password', { body: { email, password: CFG.password } });
  if (r.status === 200 && r.data?.access_token) {
    SECRETS.add(r.data.access_token);
    if (r.data.refresh_token) SECRETS.add(r.data.refresh_token);
    return { ok: true, token: r.data.access_token, uid: r.data.user?.id };
  }
  return { ok: false, status: r.status, code: errCode(r) };
}
const accountEmail = (key) => `${CFG.prefix}-${key}@${CFG.domain}`;
async function getProfile(sess) {
  const r = await http('GET', `/rest/v1/profiles?select=role,status&user_id=eq.${sess.uid}`, { token: sess.token });
  return asRows(r)?.[0] ?? null;
}

// ---------------------------------------------------------------------------
// 서비스 호출
// ---------------------------------------------------------------------------
const RUN_COLS = 'id,stage,status,model,prompt_version,iteration,tokens_in,tokens_out,error_code,setting_id,started_at,ended_at';
async function getRun(token, id) {
  return asRows(await http('GET', `/rest/v1/runs?select=${RUN_COLS}&id=eq.${id}`, { token }))?.[0] ?? null;
}
async function lastErrorLog(token, id) {
  const rows = asRows(await http('GET', `/rest/v1/run_logs?select=seq,type,tool,payload,summary&run_id=eq.${id}&type=eq.error&order=seq.desc&limit=1`, { token }));
  const l = rows?.[0];
  return l ? { tool: l.tool ?? null, error_code: l.payload?.error_code ?? null, http_status: l.payload?.http_status ?? null, summary: String(l.summary ?? '').slice(0, 160) } : null;
}
async function pollRun(token, id, maxMs) {
  const until = Date.now() + maxMs;
  let last = null;
  while (Date.now() < until) {
    last = await getRun(token, id);
    if (last && last.status !== 'running') return last;
    await sleep(3000);
  }
  return last;
}
async function latestArtifact(token, pid, stage) {
  return asRows(await http('GET', `/rest/v1/artifacts?select=id,version,payload,approved_at&project_id=eq.${pid}&stage=eq.${stage}&order=version.desc&limit=1`, { token }))?.[0] ?? null;
}
async function usage(token) {
  const o = asObj(await rpc('get_my_llm_usage', token, {}));
  return o && Number.isInteger(o.used) ? { used: o.used, limit: o.limit ?? null } : null;
}

class StopError extends Error {
  constructor(reason, detail) { super(reason); this.reason = reason; this.detail = detail; }
}
const LIMIT_CODES = new Set(['user_daily_limit', 'daily_limit']);
const secs = (r) => (r?.started_at && r?.ended_at ? Math.round((Date.parse(r.ended_at) - Date.parse(r.started_at)) / 100) / 10 : null);

// S2: AC-14 설정 찾기(rls_check ac14 와 같은 구별 속성)
const effModel = (s, stage = 'analyze') => s?.stage_models?.[stage] || s?.model || null;
async function findSwitchTarget(ADM) {
  const rows = asRows(await rpc('admin_list_llm_settings', ADM.token, {}));
  const orig = rows?.find((x) => x.is_active) ?? null;
  const cands = (rows ?? []).filter((x) => !x.is_active && x.provider === 'gemini' && x.last_test_ok === true && orig && effModel(x) !== effModel(orig));
  const named = cands.filter((x) => AC14_NAME_RE.test(x.name ?? ''));
  const target = named.length === 1 ? named[0] : named.length === 0 && cands.length === 1 ? cands[0] : null;
  const shown = (rows ?? []).map((x) => ({ name: x.name, model: x.model, analyze_model: effModel(x), active: x.is_active, last_test_ok: x.last_test_ok }));
  return { orig, target, shown };
}

// 단계 start (S2 면 전환 -> start -> 즉시 복구). 복구 실패는 StopError(restore_failed)
async function startStage(ctx, pid, stage) {
  if (!ctx.switch) return fnCall(ctx.user.token, { action: 'start', project_id: pid, stage });
  const { ADM, orig, target } = ctx.switch;
  const a = await rpc('admin_activate_llm_setting', ADM.token, { p_id: target.id });
  let s = null;
  if (ok2xx(a.status)) s = await fnCall(ctx.user.token, { action: 'start', project_id: pid, stage });
  let b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: orig.id });
  if (!ok2xx(b.status)) { await sleep(1000); b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: orig.id }); }
  if (!ok2xx(b.status)) throw new StopError('restore_failed', { restore: brief(b) });
  if (!ok2xx(a.status)) throw new StopError('switch_failed', { activate: brief(a) });
  return s;
}

// 단계 하나: start -> poll. 5xx 1회 재시도, 한도는 StopError
async function runStage(ctx, pid, stage) {
  const attempts = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let s = await startStage(ctx, pid, stage);
    if (s.status === 429 && errCode(s) === 'rate_limited') {
      const wait = Math.min(60, Number(asObj(s)?.retry_after) || 30);
      say(`    분당 한도 — ${wait}초 뒤 다시 start`);
      await sleep(wait * 1000);
      s = await startStage(ctx, pid, stage);
    }
    if (s.status === 429 && LIMIT_CODES.has(errCode(s))) {
      const d = asObj(s) ?? {};
      throw new StopError(errCode(s), { stage, limit: d.limit ?? null, used: d.used ?? null, reset_at: d.reset_at ?? null });
    }
    const runId = asObj(s)?.run_id ?? null;
    if (s.status !== 202 || !runId) {
      const a = { attempt, start: brief(s), run_id: null, status: 'start_failed', error_code: errCode(s) ?? `http_${s.status}` };
      attempts.push(a);
      if ((s.status === 0 || s.status >= 500) && attempt === 1) { say(`    start ${brief(s)} — 1회 재시도`); await sleep(5000); continue; }
      return { ok: false, attempts, final: a };
    }
    const startModel = asObj(s)?.model ?? null;
    if (startModel && startModel !== ctx.expectModel(stage)) {
      throw new StopError('model_mismatch', { stage, expected: ctx.expectModel(stage), got: startModel, run_id: runId });
    }
    const row = await pollRun(ctx.user.token, runId, POLL_MS[stage]);
    const a = {
      attempt, run_id: runId, status: row?.status ?? null, error_code: row?.error_code ?? (row?.status === 'running' ? 'poll_timeout' : null),
      model: row?.model ?? startModel, prompt_version: row?.prompt_version ?? null, iteration: row?.iteration ?? null,
      tokens_in: row?.tokens_in ?? 0, tokens_out: row?.tokens_out ?? 0, seconds: secs(row), setting_id_match: ctx.switch ? row?.setting_id === ctx.switch.target.id : undefined,
    };
    if (row?.status === 'failed') a.last_error = await lastErrorLog(ctx.user.token, runId);
    attempts.push(a);
    if (LIMIT_CODES.has(a.error_code)) throw new StopError(a.error_code, { stage, run_id: runId, attempts });
    const done = stage === 'assess' ? ['awaiting_approval', 'completed'].includes(a.status) : a.status === 'awaiting_approval';
    if (done) return { ok: true, attempts, final: a };
    const http5xx = Number(a.last_error?.http_status) >= 500;
    if (attempt === 1 && a.status === 'failed' && a.error_code === 'provider_error' && http5xx) {
      say(`    run ${a.error_code}(http ${a.last_error.http_status}) — 1회 재실행`);
      await sleep(10_000);
      continue;
    }
    return { ok: false, attempts, final: a };
  }
  return { ok: false, attempts, final: attempts.at(-1) };
}

const docSource = (name) => (/\.md$/i.test(name) ? 'md' : /\.txt$/i.test(name) ? 'txt' : 'paste');
const docMime = (name) => (/\.md$/i.test(name) ? 'text/markdown' : 'text/plain');

function sumStages(stages) {
  const all = Object.values(stages).flatMap((s) => s?.attempts ?? []);
  return {
    runs: all.filter((a) => a.run_id).length, failed_runs: all.filter((a) => a.status === 'failed' || a.status === 'start_failed').length,
    tokens_in: all.reduce((n, a) => n + (a.tokens_in ?? 0), 0), tokens_out: all.reduce((n, a) => n + (a.tokens_out ?? 0), 0),
    seconds: Math.round(all.reduce((n, a) => n + (a.seconds ?? 0), 0) * 10) / 10, iterations: all.reduce((n, a) => n + (a.iteration ?? 0), 0),
    run_ids: all.map((a) => a.run_id).filter(Boolean),
  };
}

// 사례 하나(분석 -> 승인 ① -> 판정)
async function runCase(ctx, c) {
  const token = ctx.user.token;
  const entry = { case: c.id, title: c.title, expected: gradeCode(c.expected_grade), label_status: c.label_status ?? null, started_at: new Date().toISOString() };
  const u0 = await usage(token);
  const need = caseCallRange(c, ctx.setting)[1];
  if (u0?.limit != null && u0.used + need > u0.limit) throw new StopError('quota_precheck', { used: u0.used, limit: u0.limit, need_max: need });
  const pr = await http('POST', '/rest/v1/projects?select=id', { token, body: { task_name: `${PREFIX} ${c.task_name}`.slice(0, 200) } });
  const pid = asRows(pr)?.[0]?.id ?? null;
  entry.project_id = pid;
  const fail = (code, extra = {}) => Object.assign(entry, { outcome: 'failed', predicted: null, match: false, failure_code: code, ...extra });
  if (!pid) return fail(`project_${brief(pr)}`);
  const si = await rpc('save_input', token, { p_project_id: pid, p_task_name: null, p_payload: { problem: c.problem, goal: c.goal ?? null, doc_ids: [] } });
  if (!ok2xx(si.status)) return fail(`save_input_${brief(si)}`);
  entry.docs_added = 0;
  if (ctx.cfg.docs) {
    for (const d of c.docs ?? []) {
      const r = await fnCall(token, { action: 'add_document', project_id: pid, filename: d.file_name, source: docSource(d.file_name), mime: docMime(d.file_name),
        type_tag: d.type_tag, byte_size: Buffer.byteLength(d.text), text: d.text });
      if (r.status !== 200) return fail(`add_document_${brief(r)}`);
      entry.docs_added++;
    }
  }
  entry.stages = {};
  const finish = async (code) => {
    Object.assign(entry, sumStages(entry.stages));
    const u1 = await usage(token);
    entry.llm_calls = u0 && u1 ? u1.used - u0.used : null;
    entry.finished_at = new Date().toISOString();
    if (code) return fail(code, {});
    return entry;
  };
  try {
    const an = await runStage(ctx, pid, 'analyze');
    entry.stages.analyze = an;
    if (!an.ok) return finish(`analyze:${an.final?.error_code ?? an.final?.status}`);
    const art = await latestArtifact(token, pid, 'analysis');
    const ap = art ? await rpc('approve_artifact', token, { p_artifact_id: art.id }) : null;
    if (!ap || !ok2xx(ap.status)) return finish(`approve1_${ap ? brief(ap) : 'no_analysis'}`);
    const as = await runStage(ctx, pid, 'assess');
    entry.stages.assess = as;
    if (!as.ok) return finish(`assess:${as.final?.error_code ?? as.final?.status}`);
    const sa = await latestArtifact(token, pid, 'assessment');
    const p = sa?.payload ?? {};
    Object.assign(entry, {
      predicted: p.grade ?? null, confidence: p.confidence ?? null, rules_version: p.rules_version ?? null,
      hard_stop: Number(p.metrics?.hard_stop_count ?? 0) > 0, hard_stop_count: p.metrics?.hard_stop_count ?? null,
      units: Array.isArray(p.units) ? p.units.length : null, unit_grades: Array.isArray(p.units) ? p.units.map((u) => u.unit_grade) : null,
      unknown_ratio: p.metrics?.unknown_ratio ?? null, assess_status: as.final.status,
    });
    entry.match = entry.predicted === entry.expected;
    entry.outcome = entry.predicted ? 'ok' : 'failed';
    entry.prompt_version = { analyze: an.final.prompt_version, assess: as.final.prompt_version };
    entry.model = as.final.model ?? an.final.model;
    return finish(entry.predicted ? null : 'no_grade');
  } catch (e) {
    if (e instanceof StopError) { e.partial = { ...entry, ...sumStages(entry.stages) }; }
    throw e;
  }
}

// PRD 하나(S1 결과의 작업에서 승인 ② -> prd)
async function runPrd(ctx, src) {
  const token = ctx.user.token;
  const entry = { case: src.case, title: src.title, source_file: src.file, project_id: src.project_id, grade: src.predicted, started_at: new Date().toISOString() };
  const fail = (code) => Object.assign(entry, { outcome: 'failed', failure_code: code, finished_at: new Date().toISOString() });
  if (!['A', 'B', 'C'].includes(src.predicted)) return Object.assign(entry, { outcome: 'skipped', failure_code: `grade_${src.predicted ?? 'none'}` });
  const u0 = await usage(token);
  if (u0?.limit != null && u0.used + CALLS.prd[1] > u0.limit) throw new StopError('quota_precheck', { used: u0.used, limit: u0.limit, need_max: CALLS.prd[1] });
  const sa = await latestArtifact(token, src.project_id, 'assessment');
  if (!sa) return fail('no_assessment');
  if (!sa.approved_at) {
    const ap = await rpc('approve_assessment', token, { p_artifact_id: sa.id, p_grade: null, p_score_changes: null, p_reason: null });
    if (!ok2xx(ap.status)) return fail(`approve2_${brief(ap)}`);
  }
  const st = await runStage(ctx, src.project_id, 'prd');
  entry.stages = { prd: st };
  Object.assign(entry, sumStages(entry.stages));
  const u1 = await usage(token);
  entry.llm_calls = u0 && u1 ? u1.used - u0.used : null;
  if (!st.ok) return fail(`prd:${st.final?.error_code ?? st.final?.status}`);
  const pp = (await latestArtifact(token, src.project_id, 'prd'))?.payload ?? {};
  const sections = Array.isArray(pp.sections) ? pp.sections : [];
  Object.assign(entry, {
    outcome: 'ok', sections_total: sections.length, sections_present: sections.filter((s) => s.present).length,
    valid: pp.validation?.valid ?? null, missing: (pp.validation?.missing ?? []).map((m) => m.path), auto_filled: pp.validation?.auto_filled ?? null,
    pattern: pp.pattern ?? null, prompt_version: st.final.prompt_version, model: st.final.model, finished_at: new Date().toISOString(),
  });
  return entry;
}

// ---------------------------------------------------------------------------
// 결과 파일
// ---------------------------------------------------------------------------
const resultName = (setting, kind, date) => `${setting}${kind === 'prd' ? '-prd' : ''}_${date}.json`;
function latestResultFile(setting, kind) {
  if (!existsSync(RESULTS_DIR)) return null;
  const re = new RegExp(`^${setting}${kind === 'prd' ? '-prd' : ''}_\\d{4}-\\d{2}-\\d{2}\\.json$`);
  const f = readdirSync(RESULTS_DIR).filter((x) => re.test(x)).sort().at(-1);
  return f ? resolve(RESULTS_DIR, f) : null;
}
function openResults(args, kind) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const today = resolve(RESULTS_DIR, resultName(args.setting, kind, seoulDate()));
  const prev = latestResultFile(args.setting, kind);
  if (args.resume && prev) return { path: prev, data: JSON.parse(readFileSync(prev, 'utf8')) };
  if (existsSync(today)) throw new ConfigError(`${basename(today)} 이 이미 있습니다. 이어서 실행하려면 --resume`);
  const s = SETTINGS[args.setting];
  return { path: today, data: { tool: 'eval/run_eval.mjs', kind, setting: s.label, setting_desc: s.desc, expected_model: s.model, docs: s.docs, created_at: new Date().toISOString(), sessions: [], cases: [], interrupted: [] } };
}
const save = (rf) => atomicWriteFile(rf.path, JSON.stringify(rf.data, null, 2) + '\n');

// ---------------------------------------------------------------------------
// 실행
// ---------------------------------------------------------------------------
async function prepare(args) {
  const user = await login(accountEmail(args.as.toLowerCase()));
  if (!user.ok) { say(`[준비 필요] 계정 ${args.as} 로그인 실패(${user.status} ${user.code ?? ''})`); return null; }
  const cfg = SETTINGS[args.setting];
  const ctx = { setting: args.setting, cfg, user, switch: null, expectModel: () => cfg.model };
  if (cfg.switchTo) {
    const ADM = await login(accountEmail('admin'));
    const prof = ADM.ok ? await getProfile(ADM) : null;
    if (prof?.role !== 'admin' || prof?.status !== 'active') {
      say('[준비 필요] 테스트 관리자 로그인·활성 필요(S2 활성 전환). SQL Editor: resume_test_admin.sql -> 실행 -> suspend_test_admin.sql');
      return null;
    }
    const { orig, target, shown } = await findSwitchTarget(ADM);
    if (!orig || !target) { say('[준비 필요] AC-14 설정을 하나로 찾지 못함:', JSON.stringify(shown)); return null; }
    if (effModel(target) !== cfg.model) { say(`[준비 필요] AC-14 설정 모델 ${effModel(target)} ≠ 기대 ${cfg.model}`); return null; }
    ctx.switch = { ADM, orig, target };
    ctx.expectModel = (stage) => effModel(target, stage);
    say(`S2 전환 대상: '${target.name}'(${effModel(target)}) / 원래 활성: '${orig.name}'(${effModel(orig)})`);
  }
  return ctx;
}

async function verifyRestored(ctx) {
  if (!ctx?.switch) return true;
  const { ADM, orig } = ctx.switch;
  let actives = (asRows(await rpc('admin_list_llm_settings', ADM.token, {})) ?? []).filter((x) => x.is_active);
  if (!(actives.length === 1 && actives[0].id === orig.id)) {
    await rpc('admin_activate_llm_setting', ADM.token, { p_id: orig.id });
    actives = (asRows(await rpc('admin_list_llm_settings', ADM.token, {})) ?? []).filter((x) => x.is_active);
  }
  const ok = actives.length === 1 && actives[0].id === orig.id;
  say(ok ? `원래 활성 설정 '${orig.name}' 확인` : `[중요] 원래 활성 설정 복구 실패 — 관리자 화면에서 '${orig.name}' 을 즉시 활성으로 지정하세요`);
  return ok;
}

function printRemaining(list, why) {
  say(`\n[중단] ${why}. 남은 사례(${list.length}): ${list.join(', ') || '없음'}`);
  say('  한도가 풀린 뒤(서울 자정) 같은 명령에 --resume 을 붙여 이어 실행하세요. 다른 계정이면 --as B.');
}

async function runSetting(args) {
  const kind = args.prd ? 'prd' : 'cases';
  const rf = openResults(args, kind);
  let todo;
  if (args.prd) {
    const srcPath = latestResultFile('S1', 'cases');
    if (!srcPath) throw new ConfigError('S1 결과 파일이 없습니다. 먼저 --setting S1 을 실행하세요.');
    const src = JSON.parse(readFileSync(srcPath, 'utf8'));
    const ids = args.cases ?? PRD_DEFAULT_CASES;
    todo = ids.map((id) => {
      const e = src.cases.find((x) => x.case === id);
      if (!e) throw new ConfigError(`S1 결과에 ${id} 가 없습니다(${basename(srcPath)})`);
      return { ...e, file: `eval/results/${basename(srcPath)}` };
    });
  } else {
    todo = loadCases(args.cases);
  }
  const idOf = (x) => x.case ?? x.id;
  const done = new Map(rf.data.cases.map((e) => [e.case, e]));
  todo = todo.filter((x) => { const e = done.get(idOf(x)); return !e || (args.retryFailed && e.outcome === 'failed'); });
  const est = todo.reduce((r, x) => {
    const k = args.prd ? CALLS.prd : caseCallRange(x, args.setting);
    return [r[0] + k[0], r[1] + k[1]];
  }, [0, 0]);
  say(`세팅 ${args.setting}${args.prd ? ' PRD' : ''} · 계정 ${args.as} · 사례 ${todo.length}건(${todo.map(idOf).join(', ') || '-'}) · 예상 Gemini 호출 ${est[0]}~${est[1]} · 결과 ${basename(rf.path)}`);
  if (!todo.length) { say('실행할 사례가 없습니다(모두 결과 파일에 있음).'); return 0; }

  const ctx = await prepare(args);
  if (!ctx) return 2;
  const sess = { started_at: new Date().toISOString(), account: args.as, cases: todo.map(idOf), stop_reason: null };
  rf.data.sessions.push(sess);
  save(rf);
  let code = 0;
  try {
    for (let i = 0; i < todo.length; i++) {
      const x = todo[i];
      say(`\n== ${idOf(x)} ${x.title ?? ''}`);
      try {
        const e = args.prd ? await runPrd(ctx, x) : await runCase(ctx, x);
        rf.data.cases = rf.data.cases.filter((y) => y.case !== e.case).concat([e]);
        save(rf);
        if (args.prd) say(`   ${e.outcome} 섹션 ${e.sections_present ?? '-'}/${e.sections_total ?? '-'} valid=${e.valid ?? '-'} ${e.failure_code ?? ''} 호출 ${e.llm_calls ?? '?'} ${e.seconds ?? '-'}초`);
        else say(`   기대 ${e.expected} / 예측 ${e.predicted ?? '-'} ${e.match ? '일치' : '불일치'} hard_stop=${e.hard_stop ?? '-'} 반복 ${e.iterations ?? '-'} 토큰 ${e.tokens_in ?? '-'}/${e.tokens_out ?? '-'} ${e.seconds ?? '-'}초 호출 ${e.llm_calls ?? '?'} ${e.failure_code ?? ''}`);
        if (e.outcome === 'failed') code = 1;
      } catch (err) {
        if (!(err instanceof StopError)) throw err;
        rf.data.interrupted.push({ case: idOf(x), at: new Date().toISOString(), reason: err.reason, detail: err.detail ?? null, partial: err.partial ?? null });
        sess.stop_reason = err.reason;
        save(rf);
        printRemaining(todo.slice(i).map(idOf), `${err.reason} ${JSON.stringify(err.detail ?? {})}`);
        code = err.reason === 'restore_failed' ? 5 : ['model_mismatch', 'switch_failed'].includes(err.reason) ? 2 : 4;
        break;
      }
    }
  } finally {
    sess.ended_at = new Date().toISOString();
    const restored = await verifyRestored(ctx);
    if (!restored) { sess.stop_reason = 'restore_failed'; code = 5; }
    save(rf);
  }
  say(`\n결과: ${rf.path}`);
  if (ctx.switch) say('S2 가 끝났으면 SQL Editor 에서 suspend_test_admin.sql 을 실행해 테스트 관리자를 다시 정지하세요.');
  return code;
}

// ---------------------------------------------------------------------------
// 요약 -> docs/evaluation.md (마커 사이 교체)
// ---------------------------------------------------------------------------
const pct = (a, b) => (b ? `${a}/${b} (${Math.round((a / b) * 100)}%)` : '-');
const avg = (xs) => { const v = xs.filter((x) => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const fmt = (n, d = 1) => (n == null ? '-' : Number(n.toFixed(d)).toLocaleString('en-US'));
const INFRA = /user_daily_limit|daily_limit|rate_limited|provider_error|network|poll_timeout|http_5|start_failed|timeout/;

export function loadResults(dir = RESULTS_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^S\d(-prd)?_\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()
    .map((f) => ({ file: `eval/results/${f}`, ...JSON.parse(readFileSync(resolve(dir, f), 'utf8')) }));
}

export function buildSummary(results, activeJson) {
  const byCase = {};
  const prdBy = {};
  const files = {};
  for (const r of results) {
    (files[r.setting] ??= new Set()).add(r.file);
    for (const e of r.cases ?? []) {
      if (r.kind === 'prd') (prdBy[r.setting] ??= {})[e.case] = { ...e, file: r.file };
      else (byCase[r.setting] ??= {})[e.case] = { ...e, file: r.file };
    }
  }
  const pv = activeJson ? `${activeJson.stages.analyze.plan}+${activeJson.stages.analyze.worker} / ${activeJson.stages.assess.worker} / ${activeJson.stages.prd.worker} · grading.v1` : '-';
  const lines = [];
  lines.push('| 세팅 | 모델 | 프롬프트 버전 | 참고문서 | 등급 일치율 | PRD 필수섹션 충족 | 평균 소요(초) | 평균 토큰 | 실패율 | 결과 파일 |');
  lines.push('|-----|------|-------------|---------|-----------|----------------|-------------|---------|------|---------|');
  for (const k of Object.keys(SETTINGS)) {
    const s = SETTINGS[k];
    const cs = Object.values(byCase[k] ?? {});
    const prds = Object.values(prdBy[k] ?? {}).filter((e) => e.outcome !== 'skipped');
    const models = [...new Set(cs.map((e) => e.model).filter(Boolean))].join(', ') || s.model;
    const pvs = [...new Set(cs.flatMap((e) => (e.prompt_version ? [e.prompt_version.analyze, e.prompt_version.assess] : [])).filter(Boolean))].join(', ') || pv;
    const graded = cs.filter((e) => e.predicted);
    const runs = cs.reduce((n, e) => n + (e.runs ?? 0), 0);
    const failedRuns = cs.reduce((n, e) => n + (e.failed_runs ?? 0), 0);
    const prdOk = prds.filter((e) => e.outcome === 'ok');
    const prdCell = prds.length
      ? `valid ${pct(prdOk.filter((e) => e.valid).length, prds.length)} · 섹션 평균 ${fmt(avg(prdOk.map((e) => e.sections_present)))}/15`
      : '-';
    const link = [...(files[k] ?? [])].map((f) => `[${basename(f)}](../${f})`).join(', ') || '-';
    lines.push(`| ${k} | ${models} | ${pvs} | ${s.docs ? '있음(사례 03·05)' : '없음'} | ${cs.length ? `${pct(graded.filter((e) => e.match).length, cs.length)}` : ''} | ${cs.length ? prdCell : ''} | ${cs.length ? fmt(avg(cs.map((e) => e.seconds))) : ''} | ${cs.length ? `${fmt(avg(cs.map((e) => (e.tokens_in ?? 0) + (e.tokens_out ?? 0))), 0)} (in ${fmt(avg(cs.map((e) => e.tokens_in)), 0)} / out ${fmt(avg(cs.map((e) => e.tokens_out)), 0)})` : ''} | ${cs.length ? pct(failedRuns, runs) + ' 실행' : ''} | ${link} |`);
  }
  const caseIds = [...new Set(Object.values(byCase).flatMap((m) => Object.keys(m)))].sort();
  const detail = ['| 사례 | 기대 | ' + Object.keys(SETTINGS).map((k) => `${k} 예측(hard_stop·반복·초·호출)`).join(' | ') + ' |', '|-----|-----|' + Object.keys(SETTINGS).map(() => '------').join('|') + '|'];
  for (const id of caseIds) {
    const exp = Object.values(byCase).map((m) => m[id]?.expected).find(Boolean) ?? '-';
    detail.push(`| ${id} | ${exp} | ` + Object.keys(SETTINGS).map((k) => {
      const e = byCase[k]?.[id];
      if (!e) return '';
      if (!e.predicted) return `실패 \`${e.failure_code}\``;
      return `${e.predicted}${e.match ? '' : ' ✗'} (${e.hard_stop ? 'HS' : '-'}·${e.iterations}·${fmt(e.seconds)}·${e.llm_calls ?? '?'})`;
    }).join(' | ') + ' |');
  }
  const fails = ['| # | 입력 요약 | 증상 | 원인 | 조치 | 재발 방지 |', '|---|---------|------|-----|------|---------|'];
  let n = 0;
  for (const k of Object.keys(SETTINGS)) {
    for (const e of Object.values(byCase[k] ?? {})) {
      if (e.outcome === 'ok' && e.match) continue;
      const sym = e.predicted ? `${k}: 기대 ${e.expected} → 예측 ${e.predicted}${e.hard_stop ? ' (Hard-stop)' : ''}` : `${k}: 실패 \`${e.failure_code}\` (run ${(e.run_ids ?? []).at(-1)?.slice(0, 8) ?? '-'})`;
      const cause = !e.predicted && INFRA.test(e.failure_code ?? '') ? '인프라(한도·네트워크) — 확인 필요' : '(분류 필요)';
      fails.push(`| ${++n} | ${e.case} ${e.title ?? ''} | ${sym} | ${cause} |  |  |`);
    }
    for (const e of Object.values(prdBy[k] ?? {})) {
      if (e.outcome === 'skipped' || (e.outcome === 'ok' && e.valid)) continue;
      const sym = e.outcome === 'ok' ? `${k} PRD: 누락 ${e.missing?.join(', ') || '-'}` : `${k} PRD: 실패 \`${e.failure_code}\``;
      fails.push(`| ${++n} | ${e.case} ${e.title ?? ''} | ${sym} | (분류 필요) |  |  |`);
    }
  }
  if (!n) fails.push('| 1 |  |  |  |  |  |');
  const stops = results.flatMap((r) => (r.interrupted ?? []).map((x) => `- 중단 기록: ${r.setting}${r.kind === 'prd' ? ' PRD' : ''} ${x.case} \`${x.reason}\` ${x.at} (${r.file}) — 결과에 넣지 않음, --resume 으로 다시 실행`));
  if (stops.length) detail.push('', ...stops);
  return { comparison: lines.join('\n'), detail: detail.join('\n'), failures: fails.join('\n') };
}

function replaceBlock(text, name, body) {
  const re = new RegExp(`(<!-- eval:${name}:start -->)[\\s\\S]*?(<!-- eval:${name}:end -->)`);
  if (!re.test(text)) throw new ConfigError(`docs/evaluation.md 에 <!-- eval:${name}:start/end --> 마커가 없습니다`);
  return text.replace(re, `$1\n${body}\n$2`);
}

function summarize() {
  const results = loadResults();
  const active = existsSync(ACTIVE_JSON) ? JSON.parse(readFileSync(ACTIVE_JSON, 'utf8')) : null;
  const s = buildSummary(results, active);
  console.log(`결과 파일 ${results.length}개\n\n${s.comparison}\n\n${s.detail}\n\n${s.failures}`);
  if (!existsSync(EVAL_DOC)) throw new ConfigError('docs/evaluation.md 가 없습니다');
  let t = readFileSync(EVAL_DOC, 'utf8');
  t = replaceBlock(t, 'comparison', s.comparison);
  t = replaceBlock(t, 'detail', s.detail);
  t = replaceBlock(t, 'failures', s.failures);
  atomicWriteFile(EVAL_DOC, t);
  console.log('\ndocs/evaluation.md 갱신. 실패 사례표의 원인·조치·재발 방지는 사람이 채운다(prompt-eval §6).');
  return 0;
}

function printPlan() {
  const cases = loadCases(null);
  let tot = [0, 0];
  for (const k of Object.keys(SETTINGS)) {
    const r = cases.reduce((a, c) => { const x = caseCallRange(c, k); return [a[0] + x[0], a[1] + x[1]]; }, [0, 0]);
    console.log(`${k}: 사례 ${cases.length}건 분석·판정 ${r[0]}~${r[1]}`);
    tot = [tot[0] + r[0], tot[1] + r[1]];
  }
  const p = [CALLS.prd[0] * PRD_DEFAULT_CASES.length, CALLS.prd[1] * PRD_DEFAULT_CASES.length];
  console.log(`S1 --prd: ${PRD_DEFAULT_CASES.join(', ')} ${p[0]}~${p[1]}`);
  console.log(`합계: ${tot[0] + p[0]}~${tot[1] + p[1]} (사용자별 일일 한도 50 — 계정 A·B 또는 날짜로 나눔)`);
  return 0;
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); return 3; }
  if (args.help) { console.log('사용법: node eval/run_eval.mjs --setting S1|S2|S3 [--cases 01,02] [--as A|B] [--resume] [--retry-failed] [--prd] | --summarize | --plan'); return 0; }
  try {
    if (args.summarize) return summarize();
    if (args.plan) return printPlan();
    CFG = loadConfig(args.env);
    say(`대상: <ref>.supabase.co`); // 오케스트레이터 수정: ref 출력 금지
    return await runSetting(args);
  } catch (e) {
    if (e instanceof ConfigError) { console.error(`[설정 오류] ${redact(e.message)}`); return 3; }
    throw e;
  }
}

const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false;
    const norm = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
    return norm(resolve(process.argv[1])) === norm(fileURLToPath(import.meta.url));
  } catch { return false; }
})();

if (invokedDirectly) {
  main().then((code) => process.exit(code ?? 0), (e) => { console.error(`[오류] ${redact(e?.message ?? String(e))}`); process.exit(1); });
}
