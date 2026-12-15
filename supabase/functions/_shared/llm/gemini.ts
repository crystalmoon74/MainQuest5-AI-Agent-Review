// =============================================================================
// Gemini 어댑터 (Google AI Studio 키) — M3a: 연결 테스트, M3b-T7: generate(구조화 생성)
//   POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
//   키: x-goog-api-key 헤더 (URL 쿼리 ?key= 금지 — 접근 로그·오류 메시지에 URL 이 찍혀도 키가 없게)
//   본문: "ping" 한 줄, maxOutputTokens 작게. HTTP 200 이면 성공(사고 모델은 본문이 비어도 성공).
//   15초 제한, 리다이렉트 따라가지 않음(redirect: 'error').
//   오류 응답 본문은 분류(키 오류인지)에만 메모리에서 쓰고, 원문을 반환·로그·예외에 넣지 않는다.
//   (재작업 1) generate 의 4xx 는 error.status 와 정제한 error.message 앞 200자만 providerDetail 로 돌려준다.
// =============================================================================
import {
  MODEL_PATTERN,
  TEST_TIMEOUT_MS,
  type GenerateErrorCode,
  type GenerateInput,
  type GenerateResult,
  type LlmErrorCode,
  type LlmProvider,
  type ProviderDetail,
  type TestConnectionInput,
  type TestConnectionResult,
} from './types.ts';
import { isMaskedText, maskPii } from '../pii/mask.ts';

const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';
const MAX_ERROR_BODY_BYTES = 32 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function elapsed(started: number): number {
  return Math.max(1, Math.round(performance.now() - started));
}

/** 응답 본문을 최대 maxBytes 까지만 읽는다(나머지는 버림). 실패하면 빈 문자열. */
async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    return '';
  } finally {
    try { await reader.cancel(); } catch { /* 무시 */ }
  }
  const buf = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.byteLength - off);
    if (take <= 0) break;
    buf.set(c.subarray(0, take), off);
    off += take;
  }
  return new TextDecoder().decode(buf);
}

function parseErrorObject(text: string): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    const err = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>).error : null;
    return err && typeof err === 'object' && !Array.isArray(err) ? (err as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function keyProblemIn(e: Record<string, unknown> | null): boolean {
  if (!e) return false;
  const details = Array.isArray(e.details) ? e.details : [];
  for (const d of details) {
    const reason = d && typeof d === 'object' ? (d as Record<string, unknown>).reason : null;
    if (typeof reason === 'string' && /^API_KEY_/.test(reason)) return true;
  }
  return typeof e.message === 'string' && /api key/i.test(e.message);
}

function dailyQuotaIn(e: Record<string, unknown> | null): boolean {
  const details = e && Array.isArray(e.details) ? (e.details as unknown[]) : [];
  for (const d of details) {
    const violations = d && typeof d === 'object' ? (d as Record<string, unknown>).violations : null;
    if (!Array.isArray(violations)) continue;
    for (const v of violations) {
      if (!v || typeof v !== 'object') continue;
      const id = `${(v as Record<string, unknown>).quotaId ?? ''} ${(v as Record<string, unknown>).quotaMetric ?? ''}`;
      if (/per ?day|perday|per_day/i.test(id)) return true;
    }
  }
  return false;
}

/** Google API 오류 본문에서 "키 문제인지"만 판정한다. 본문 내용은 밖으로 내보내지 않는다. */
async function isKeyProblem(res: Response): Promise<boolean> {
  return keyProblemIn(parseErrorObject(await readLimited(res, MAX_ERROR_BODY_BYTES)));
}

async function classifyFailure(res: Response): Promise<LlmErrorCode> {
  const s = res.status;
  if (s === 401 || s === 403) {
    try { await res.body?.cancel(); } catch { /* 무시 */ }
    return 'invalid_key';
  }
  if (s === 400) return (await isKeyProblem(res)) ? 'invalid_key' : 'provider_error';
  try { await res.body?.cancel(); } catch { /* 무시 */ }
  if (s === 404) return 'model_not_found';
  if (s === 429) return 'rate_limited';
  return 'provider_error';
}

// -----------------------------------------------------------------------------
// M3b-1 재작업 1: Provider 4xx 진단 정제
//   error.message 를 그대로 내보내지 않는다. 순서: 앞 1,000자만 -> URL 제거 -> 따옴표 안 값은 식별자·필드 경로
//   모양(영문·숫자·_ . [ ] , 80자 이하)일 때만 남기고 나머지 '…' -> 키 패턴(AIza…, 32자 이상 토큰) 가림 ->
//   비ASCII 를 '?' 로(입력 텍스트는 한국어라 원문 조각이 남지 않게) -> 제어문자·공백 정리 -> PII 마스킹 -> 200자.
// -----------------------------------------------------------------------------
export const PROVIDER_MESSAGE_MAX = 200;
const STATUS_RE = /^[A-Z][A-Z_]{0,39}$/;
/** 스키마가 아닌 다른 요청 필드를 지목하는 메시지(대체 경로를 쓰지 않음) */
const NON_SCHEMA_FIELD_RE = /thinking|temperature|max_?output|maxOutputTokens|top_?[pk]|candidate_?count|contents|system_?instruction|api.?key|safety|location|billing|model/i;
const SCHEMA_RE = /schema|too many states|property_?ordering|response_?mime/i;

export function sanitizeProviderMessage(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '') return '';
  let t = raw.slice(0, 1000);
  t = t.replace(/\bhttps?:\/\/\S+/gi, '[url]');
  t = t.replace(/"([^"]{0,200})"|'([^']{0,200})'/g, (_m, d: string | undefined, q: string | undefined) => {
    const inner = d ?? q ?? '';
    const quote = d !== undefined ? '"' : "'";
    return /^[A-Za-z0-9_.\[\],]{1,80}$/.test(inner) ? `${quote}${inner}${quote}` : `${quote}…${quote}`;
  });
  t = t.replace(/AIza[0-9A-Za-z_-]{6,}/g, '[redacted]');
  t = t.replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]');
  t = t.replace(/\s+/g, ' ');
  t = t.replace(/[^\x20-\x7E…]/g, '?').replace(/\?{2,}/g, '?').trim();
  t = maskPii(t).masked_text;
  return t.length > PROVIDER_MESSAGE_MAX ? t.slice(0, PROVIDER_MESSAGE_MAX - 1) + '…' : t;
}

/** 오류 본문(문자열) -> 정제된 진단. 본문이 JSON 오류 객체가 아니면 status 'UNKNOWN', message '' */
export function providerDetailFrom(text: string): ProviderDetail {
  const e = parseErrorObject(text);
  const rawStatus = e && typeof e.status === 'string' ? e.status : '';
  const status = STATUS_RE.test(rawStatus) ? rawStatus : 'UNKNOWN';
  const rawMessage = e && typeof e.message === 'string' ? e.message : '';
  // 판정은 정제 전 메시지로 하되(메모리 안에서만), 밖으로는 정제본만 나간다
  const schemaSuspect = status === 'INVALID_ARGUMENT' && (SCHEMA_RE.test(rawMessage) || !NON_SCHEMA_FIELD_RE.test(rawMessage));
  return { status, message: sanitizeProviderMessage(rawMessage), schema_suspect: schemaSuspect };
}

/** generate 용 오류 분류: 본문을 1회 읽어 코드와 정제 진단을 함께 만든다. 429 일일 쿼터는 quota_exhausted(C7) */
async function classifyGenerateFailure(res: Response): Promise<{ code: GenerateErrorCode; detail?: ProviderDetail }> {
  const s = res.status;
  const text = await readLimited(res, MAX_ERROR_BODY_BYTES);
  const e = parseErrorObject(text);
  let code: GenerateErrorCode;
  if (s === 401 || s === 403) code = 'invalid_key';
  else if (s === 400) code = keyProblemIn(e) ? 'invalid_key' : 'provider_error';
  else if (s === 404) code = 'model_not_found';
  else if (s === 429) code = dailyQuotaIn(e) ? 'quota_exhausted' : 'rate_limited';
  else code = 'provider_error';
  if (s >= 400 && s < 500) return { code, detail: providerDetailFrom(text) };
  return { code };
}

/** 모델별 사고 설정. 잘못된 조합은 400 provider_error 가 되므로 확실한 계열만 넣고 나머지는 Provider 기본값. */
export function thinkingConfigFor(model: string, thinking: GenerateInput['thinking']): Record<string, unknown> | null {
  if (thinking !== 'low') return null;
  if (/^gemini-2\.5-pro/i.test(model)) return { thinkingBudget: 128 };
  if (/^gemini-2\.5-flash/i.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-3/i.test(model)) return { thinkingLevel: 'low' };
  return null;
}

/** 요청 본문 (단위 테스트에서 모양 확인용으로 내보냄). 키는 여기 없다(헤더로만). */
export function buildGenerateBody(input: GenerateInput): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: input.maxTokens };
  if (typeof input.temperature === 'number') generationConfig.temperature = input.temperature;
  if (input.responseSchema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = input.responseSchema;
  } else if (input.jsonMode) {
    // 재작업 1 대체 경로: 스키마 없이 JSON 출력만 요구(형식은 서버 검증기가 최종 검사)
    generationConfig.responseMimeType = 'application/json';
  }
  const tc = thinkingConfigFor(input.model, input.thinking);
  if (tc) generationConfig.thinkingConfig = tc;
  return {
    systemInstruction: { parts: [{ text: input.system }] },
    contents: input.messages.map((m) => ({ role: m.role, parts: [{ text: m.content.text }] })),
    generationConfig,
  };
}

function parseGenerateResponse(text: string): { text: string; input: number; output: number; finishReason: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const root = parsed as Record<string, unknown>;
  const cands = Array.isArray(root.candidates) ? root.candidates : [];
  const first = cands[0] && typeof cands[0] === 'object' ? (cands[0] as Record<string, unknown>) : null;
  const content = first && first.content && typeof first.content === 'object' ? (first.content as Record<string, unknown>) : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  let out = '';
  for (const p of parts) {
    if (p && typeof p === 'object' && (p as Record<string, unknown>).thought !== true && typeof (p as Record<string, unknown>).text === 'string') {
      out += (p as Record<string, unknown>).text as string;
    }
  }
  const usage = root.usageMetadata && typeof root.usageMetadata === 'object' ? (root.usageMetadata as Record<string, unknown>) : {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  return {
    text: out,
    input: num(usage.promptTokenCount),
    output: num(usage.candidatesTokenCount) + num(usage.thoughtsTokenCount),
    finishReason: first && typeof first.finishReason === 'string' ? first.finishReason.slice(0, 40) : null,
  };
}

export const gemini: LlmProvider = {
  id: 'gemini',

  async testConnection({ model, apiKey, signal }: TestConnectionInput): Promise<TestConnectionResult> {
    if (!MODEL_PATTERN.test(model)) {
      // DB 제약으로 막혀 있어 정상 경로에서는 오지 않는다(방어). 호출하지 않는다.
      return { ok: false, latencyMs: 0, errorCode: 'model_not_found' };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TEST_TIMEOUT_MS);
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    const url = GEMINI_MODELS_URL + encodeURIComponent(model) + ':generateContent';
    const started = performance.now();
    try {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
            generationConfig: { maxOutputTokens: 16, temperature: 0 },
          }),
          redirect: 'error',
          signal: controller.signal,
        });
      } catch {
        // 예외 객체·메시지는 쓰지 않는다(요청 정보가 섞일 수 있음)
        return { ok: false, latencyMs: elapsed(started), errorCode: timedOut ? 'timeout' : 'network' };
      }
      const latencyMs = elapsed(started);
      if (res.ok) {
        try { await res.body?.cancel(); } catch { /* 무시 */ }
        return { ok: true, latencyMs, httpStatus: res.status };
      }
      const errorCode = await classifyFailure(res);
      return { ok: false, latencyMs, errorCode, httpStatus: res.status };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  },

  async generate(input: GenerateInput): Promise<GenerateResult> {
    // 강제 지점 ①(어댑터 쪽 재확인): 마스킹 표식이 없는 메시지는 보내지 않는다.
    if (!Array.isArray(input.messages) || input.messages.length === 0 || !input.messages.every((m) => isMaskedText(m?.content))) {
      return { ok: false, latencyMs: 0, errorCode: 'pii_unmasked' };
    }
    if (!MODEL_PATTERN.test(input.model)) return { ok: false, latencyMs: 0, errorCode: 'model_not_found' };

    const controller = new AbortController();
    let timedOut = false;
    let outerAborted = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, input.timeoutMs));
    const onOuterAbort = () => { outerAborted = true; controller.abort(); };
    const signal = input.signal;
    if (signal) {
      if (signal.aborted) onOuterAbort();
      else signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    const url = GEMINI_MODELS_URL + encodeURIComponent(input.model) + ':generateContent';
    const started = performance.now();
    try {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': input.apiKey },
          body: JSON.stringify(buildGenerateBody(input)),
          redirect: 'error',
          signal: controller.signal,
        });
      } catch {
        return { ok: false, latencyMs: elapsed(started), errorCode: outerAborted ? 'cancelled' : timedOut ? 'timeout' : 'network' };
      }
      if (!res.ok) {
        const f = await classifyGenerateFailure(res);
        const out: GenerateResult = { ok: false, latencyMs: elapsed(started), errorCode: f.code, httpStatus: res.status };
        if (f.detail) out.providerDetail = f.detail;
        return out;
      }
      const body = await readLimited(res, MAX_RESPONSE_BYTES);
      const latencyMs = elapsed(started);
      if (!body) {
        return { ok: false, latencyMs, errorCode: outerAborted ? 'cancelled' : timedOut ? 'timeout' : 'network', httpStatus: res.status };
      }
      const parsed = parseGenerateResponse(body);
      if (!parsed) return { ok: false, latencyMs, errorCode: 'provider_error', httpStatus: res.status };
      return {
        ok: true,
        text: parsed.text,
        tokens: { input: parsed.input, output: parsed.output },
        rawStatus: res.status,
        latencyMs,
        finishReason: parsed.finishReason,
      };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  },
};
