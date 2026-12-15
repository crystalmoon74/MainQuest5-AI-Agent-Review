// =============================================================================
// run_logs 기록기 (runtime-agent-loop §6, 강제 지점 ②) — 순수 TS, insert 함수 주입
//   - payload 안의 모든 문자열과 summary 를 기록 직전에 마스킹한다(maskDeep).
//   - 키·토큰처럼 보이는 키 이름(api_key, apikey, authorization, token, secret, password)은 값과 함께 버린다.
//   - summary ≤300자, payload ≤16KB(직렬화 바이트). 넘으면 {truncated:true, preview(마스킹, 2,000자)} 로 줄인다.
//   - seq 는 보내지 않는다(DB 트리거가 run 행 잠금으로 max+1 을 넣는다). created_at 도 서버 시각.
//   - 기록 실패는 예외로 던지지 않고 onError 로 진단 코드(db_code·http_status)만 넘긴다.
// =============================================================================
import { maskDeep, maskPii } from '../pii/mask.ts';
import type { LoopLogEntry } from './loop.ts';

export interface RunLogRow {
  run_id: string;
  type: string;
  tool: string | null;
  summary: string;
  payload: Record<string, unknown>;
  latency_ms: number | null;
  tokens_in: number;
  tokens_out: number;
}

export type InsertResult = { ok: true } | { ok: false; db_code: string | null; http_status: number | null };

const SECRET_KEY_RE = /^(api_?key|apikey|authorization|access_?token|refresh_?token|secret|password|x-goog-api-key)$/i;
export const MAX_PAYLOAD_BYTES = 16 * 1024;
export const MAX_SUMMARY = 300;
const TOOL_RE = /^[a-z][a-z0-9_]*$/;

function dropSecrets(v: unknown, depth = 0): unknown {
  if (v === null || typeof v !== 'object' || depth > 20) return v;
  if (Array.isArray(v)) return v.map((x) => dropSecrets(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(k)) continue;
    out[k] = dropSecrets(x, depth + 1);
  }
  return out;
}

function byteLen(s: string): number {
  return new TextEncoder().encode(s).byteLength;
}

export function buildRow(runId: string, e: LoopLogEntry): RunLogRow {
  let summary = maskPii(String(e.summary ?? '')).masked_text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (summary.length > MAX_SUMMARY) summary = summary.slice(0, MAX_SUMMARY - 1) + '…';
  let payload = maskDeep(dropSecrets(e.payload ?? {})) as Record<string, unknown>;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) payload = {};
  let json = JSON.stringify(payload);
  if (byteLen(json) > MAX_PAYLOAD_BYTES) {
    payload = { truncated: true, bytes: byteLen(json), preview: json.slice(0, 2000) };
    json = JSON.stringify(payload);
  }
  const tool = typeof e.tool === 'string' && TOOL_RE.test(e.tool) && e.tool.length <= 64 ? e.tool : null;
  const int = (n: unknown, max: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0);
  return {
    run_id: runId,
    type: e.type,
    tool,
    summary,
    payload,
    latency_ms: typeof e.latency_ms === 'number' ? int(e.latency_ms, 600000) : null,
    tokens_in: int(e.tokens_in, 2_000_000_000),
    tokens_out: int(e.tokens_out, 2_000_000_000),
  };
}

export function createLogger(
  runId: string,
  insert: (row: RunLogRow) => Promise<InsertResult>,
  onError: (diag: { db_code: string | null; http_status: number | null; type: string }) => void,
) {
  return async (e: LoopLogEntry): Promise<void> => {
    const row = buildRow(runId, e);
    let r: InsertResult;
    try {
      r = await insert(row);
    } catch {
      r = { ok: false, db_code: null, http_status: null };
    }
    if (!r.ok) onError({ db_code: r.db_code, http_status: r.http_status, type: row.type });
  };
}
