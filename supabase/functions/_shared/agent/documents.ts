// =============================================================================
// agent-run 의 문서 동작(계약 48-D add_document, 48-P mask_preview)과 본문 읽기 — 순수 TS (Node 단위 테스트 대상)
//   Deno 전용 API·DB 클라이언트를 쓰지 않는다. agent-run/index.ts 가 인증·DB 호출을 하고 이 모듈은 검사·마스킹·응답 모양만 맡는다.
//
// add_document (원문은 이 함수의 메모리에만, 저장·로그 없음 — SEC-09):
//   필드 검사 -> stripControls(파일명·mime·본문) -> 원문 코드 포인트 > 100,000 이면 document_too_long(마스킹 전 차단, CPU 보호)
//   -> maskPii(본문) -> 마스킹 뒤 빈 본문 empty_text, 마스킹 뒤 > 100,000 document_too_long(토큰이 원문보다 길 수 있음)
//   -> RPC 인자(p_masked_text·p_findings). NUL·제어문자는 RPC 전에 지워 Postgres 22P05(CONTEXT 에 본문 조각) 경로를 막는다(SEC-F-22).
// mask_preview: 최신 input + 살아 있는 문서의 masked_text 를 다시 maskPii(멱등) 해 보여 준다. 저장·LLM·한도 소비 없음.
// =============================================================================
import { maskPii, mergeFindings, stripControls, type PiiFinding } from '../pii/mask.ts';
import { maskInputs, type RawInputs } from './loop.ts';

export const START_BODY_MAX = 4096;
export const ADD_DOCUMENT_BODY_MAX = 450 * 1024;
export const DOC_CHARS_MAX = 100000;
export const DOC_BYTES_MAX = 10485760;
export const FILENAME_RAW_MAX = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCES = new Set(['pdf', 'docx', 'txt', 'md', 'paste']);
const TYPE_TAGS = new Set(['sop', 'policy', 'manual', 'other']);

export type Fail = { ok: false; status: number; error: string };

// -----------------------------------------------------------------------------
// 본문 읽기: 스트림으로 cap 바이트까지만 읽는다(Content-Length 를 믿지 않음)
// -----------------------------------------------------------------------------
export async function readBodyCapped(req: Request, cap: number): Promise<{ ok: true; text: string } | { ok: false; reason: 'too_large' | 'read_error' }> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(len) && len > cap) return { ok: false, reason: 'too_large' };
  if (!req.body) return { ok: true, text: '' };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        try { await reader.cancel(); } catch { /* 무시 */ }
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'read_error' };
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buf) };
  } catch {
    return { ok: false, reason: 'read_error' };
  }
}

export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** action 별 본문 상한. 먼저 450KB 까지 읽고, add_document 가 아니면 4KB 를 넘었는지 본다 */
export function bodyLimitError(action: unknown, bytes: number): Fail | null {
  if (action === 'add_document') return bytes > ADD_DOCUMENT_BODY_MAX ? { ok: false, status: 413, error: 'payload_too_large' } : null;
  return bytes > START_BODY_MAX ? { ok: false, status: 400, error: 'bad_request' } : null;
}

// -----------------------------------------------------------------------------
// add_document
// -----------------------------------------------------------------------------
export interface AddDocumentPrepared {
  ok: true;
  project_id: string;
  rpc: {
    p_project_id: string; p_filename: string; p_source: string; p_mime: string; p_type_tag: string;
    p_byte_size: number; p_masked_text: string; p_findings: PiiFinding[];
  };
  masked_text: string;
}

const cps = (s: string) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

export function prepareAddDocument(body: Record<string, unknown>): AddDocumentPrepared | Fail {
  const bad = (error = 'bad_request'): Fail => ({ ok: false, status: 400, error });
  const { project_id, filename, source, mime, type_tag, byte_size, text } = body;
  if (typeof project_id !== 'string' || !UUID_RE.test(project_id)) return bad();
  if (typeof filename !== 'string' || typeof source !== 'string' || typeof text !== 'string') return bad();
  if (mime !== undefined && mime !== null && typeof mime !== 'string') return bad();
  if (type_tag !== undefined && type_tag !== null && typeof type_tag !== 'string') return bad();
  if (byte_size !== undefined && byte_size !== null && typeof byte_size !== 'number') return bad();

  // SEC-F-24(재작업 2): 파일명도 본문과 같은 maskPii(stripControls·정규화 포함)를 거친 값만 저장·응답한다.
  // 원문 파일명이 지나치게 길면 마스킹 전에 거부(CPU 보호), 길이 상한(200)은 마스킹 뒤 값으로 검사
  if (cps(filename) > FILENAME_RAW_MAX) return bad('invalid_document');
  const name = maskPii(stripControls(filename).replace(/\n/g, ' ')).masked_text.replace(/\n/g, ' ').trim();
  const mimeClean = stripControls(typeof mime === 'string' ? mime : '').replace(/\n/g, ' ').trim();
  const tag = typeof type_tag === 'string' && type_tag !== '' ? type_tag : 'other';
  const size = typeof byte_size === 'number' ? byte_size : 0;
  if (cps(name) < 1 || cps(name) > 200 || !SOURCES.has(source) || cps(mimeClean) > 100 || !TYPE_TAGS.has(tag)
    || !Number.isInteger(size) || size < 0 || size > DOC_BYTES_MAX) {
    return bad('invalid_document');
  }
  // 마스킹 전 길이 차단(CPU 보호): 원문이 이미 상한을 넘으면 마스킹하지 않는다
  if (cps(text) > DOC_CHARS_MAX) return bad('document_too_long');

  const m = maskPii(text); // 안에서 stripControls(NUL·제어문자·짝 없는 서로게이트 제거) + 정규화
  const masked = m.masked_text;
  if (masked.replace(/[ \t\r\n]/g, '') === '') return bad('empty_text');
  if (cps(masked) > DOC_CHARS_MAX) return bad('document_too_long');

  const pid = project_id.toLowerCase();
  return {
    ok: true,
    project_id: pid,
    rpc: {
      p_project_id: pid, p_filename: name, p_source: source, p_mime: mimeClean, p_type_tag: tag,
      p_byte_size: size, p_masked_text: masked, p_findings: m.findings,
    },
    masked_text: masked,
  };
}

/** agent_add_document 오류 -> HTTP (backend changes D29). 예상 밖은 500 internal */
export function addDocumentError(code: string | null, token: string): Fail {
  if (code === '22023' && ['invalid_document', 'empty_text', 'document_too_long', 'invalid_text'].includes(token)) {
    return { ok: false, status: 400, error: token };
  }
  if (code === '54000' && (token === 'document_limit' || token === 'document_total_limit')) return { ok: false, status: 409, error: token };
  if (code === 'P0002') return { ok: false, status: 404, error: 'not_found' };
  if (code === '55000' && token === 'project_deleted') return { ok: false, status: 404, error: 'project_deleted' };
  if (code === '42501') return { ok: false, status: 403, error: 'forbidden' };
  return { ok: false, status: 500, error: 'internal' };
}

/** 200 응답. document 안에는 masked_text 를 넣지 않는다(본문은 최상위 masked_text 하나만 — 계약 48-D) */
export function addDocumentResponse(row: Record<string, unknown>, maskedText: string): Record<string, unknown> {
  return {
    document: {
      id: row.id, filename: row.filename, source: row.source, mime: row.mime, type_tag: row.type_tag,
      byte_size: row.byte_size, chars: row.chars, findings: row.findings, created_at: row.created_at,
    },
    masked_text: maskedText,
    input_version: row.input_version,
  };
}

// -----------------------------------------------------------------------------
// mask_preview
// -----------------------------------------------------------------------------
export interface StoredDoc {
  id: string;
  filename: string;
  type_tag: string;
  masked_text: string;
  findings: unknown;
}

function toFindingList(v: unknown): PiiFinding[] {
  if (!Array.isArray(v)) return [];
  return v.filter((f) => f && typeof f === 'object' && typeof (f as PiiFinding).type === 'string' && Number.isInteger((f as PiiFinding).count))
    .map((f) => ({ type: (f as PiiFinding).type, count: (f as PiiFinding).count }));
}

const sumFindings = (l: PiiFinding[]) => l.reduce((n, f) => n + f.count, 0);

export function buildMaskPreview(raw: RawInputs, docs: StoredDoc[]): Record<string, unknown> {
  const mi = maskInputs(raw);
  const outDocs = docs.map((d) => {
    // 저장본은 이미 마스킹됨. 규칙이 바뀌었을 때를 대비해 한 번 더(멱등). 표시 findings = 업로드 때 탐지 + 이번 추가 탐지
    const again = maskPii(d.masked_text ?? '');
    return {
      // 재작업 2 이전에 저장된 행의 파일명은 원문일 수 있어 응답 전에 마스킹(SEC-F-24)
      id: d.id, filename: maskPii(d.filename ?? '').masked_text, type_tag: d.type_tag, masked_text: again.masked_text,
      findings: mergeFindings(toFindingList(d.findings), again.findings),
    };
  });
  return {
    input: {
      task_name: mi.task_name, problem: mi.problem, goal: mi.goal,
      answers: mi.answers.map((a) => ({ question_id: a.question_id, question: a.question, answer: a.answer })),
      findings: mi.findings,
    },
    docs: outDocs,
    total_findings: sumFindings(mi.findings) + outDocs.reduce((n, d) => n + sumFindings(d.findings), 0),
  };
}
