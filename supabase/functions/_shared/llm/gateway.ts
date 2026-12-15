// =============================================================================
// LLM 생성 게이트웨이 (M3b-T7) — agent-run 이 import 해서 쓰는 유일한 생성 경로. 순수 TS(의존성 주입).
//
// 순서 (호출 1건 = generate() 1회, 그 안에서 Provider HTTP 요청은 재시도 포함 최대 4회):
//   1. 강제 지점 ①: 모든 메시지가 MaskedText 이고, system·메시지에 탐지기를 한 번 더 돌려 남은 개인정보가 0 이어야 한다.
//      아니면 pii_unmasked (한도 소비·키 복호화·Provider 호출 없음).
//   2. claim(): llm_claim_for_run(run_id) — 그 실행에 고정된 설정(LLM-06)의 provider·model·키. 키는 이 함수 지역 변수에만.
//   3. 시도마다: consume()(= llm_consume, Provider HTTP 요청 직전마다, 재시도도 1건 — C6)
//        - rate_limited: retry_after(최대 20초) 기다린 뒤 1회만 다시 consume, 그래도 안 되면 rate_limited 로 실패
//        - user_daily_limit / daily_limit: 재시도 없이 그 코드로 실패
//      -> 어댑터 generate (호출당 60초, 남은 단계 시간보다 길지 않게)
//   4. 재시도(C7): model_not_found · rate_limited(분당) · network · provider_error(5xx) 는 1s·2s·4s 최대 3회.
//      invalid_key · quota_exhausted(일일 쿼터 429) · provider_error(4xx) · timeout · provider_not_implemented 는 즉시 실패.
//      재시도마다 run_logs error 1행("재시도 n/3"). 최종 실패 로그는 루프가 실행을 끝내며 남긴다.
// 로그·반환값에 키·Provider 본문·프롬프트 원문을 넣지 않는다. 진단 필드: error_code, http_status, attempt,
//   (재작업 1) provider_detail{status, message(정제 200자), schema_suspect} — 어댑터가 정제한 값만.
// 5. 스키마 대체 경로(재작업 1, req.schemaFallback=true 인 호출만): 400 + INVALID_ARGUMENT + schema_suspect 이면
//    run_logs error 1행을 남기고 responseSchema 없이 JSON 모드(responseMimeType=application/json)로 1회만 다시 요청한다.
//    이때 system 끝에 같은 스키마를 JSON 텍스트로 붙여 형식을 알려 준다. 결과는 호출한 쪽 서버 검증기가 최종 검사.
//    대체 요청도 한도 1건을 소비한다. 다른 4xx(키·쿼터·모델)는 기존대로.
// =============================================================================
import { detectPii, isMaskedText } from '../pii/mask.ts';
import { hash53 } from '../agent/state.ts';
import { GENERATE_TIMEOUT_MS, type GenerateErrorCode, type GenerateResult, type LlmMessage, type LlmProvider, type ProviderDetail } from './types.ts';

export interface LlmRequest {
  /** 로그용 호출 이름: 'plan' 또는 도구 이름 */
  purpose: string;
  system: string;
  messages: LlmMessage[];
  responseSchema?: Record<string, unknown>;
  /** responseSchema 없이 JSON 출력만 요구(대체 경로를 이미 탄 뒤의 재요청에서 씀) */
  jsonMode?: boolean;
  /** 400 INVALID_ARGUMENT(스키마 의심)이면 스키마 없이 JSON 모드로 1회 다시 요청할지 */
  schemaFallback?: boolean;
  temperature?: number;
  maxTokens: number;
  thinking?: 'low' | 'default';
  /** 단계 마감 시각(epoch ms). 이보다 오래 기다리거나 호출하지 않는다 */
  deadline: number;
}

export type LlmCallResult =
  | { ok: true; text: string; tokens: { input: number; output: number }; latencyMs: number; attempts: number; schemaFallback?: boolean }
  | { ok: false; errorCode: string; httpStatus?: number; latencyMs: number; attempts: number; detail?: Record<string, unknown> };

export type ClaimResult =
  | { ok: true; provider: string; model: string; apiKey: string }
  | { ok: false; code: string };

export type ConsumeResult =
  | { ok: true }
  | { ok: false; reason: string; retry_after?: number; reset_at?: string; limit?: number; used?: number }
  | { ok: false; error: string };

export interface GatewayLogEntry {
  type: 'error';
  tool: string | null;
  summary: string;
  payload: Record<string, unknown>;
  latency_ms?: number;
}

export interface GatewayDeps {
  claim(): Promise<ClaimResult>;
  consume(): Promise<ConsumeResult>;
  getProvider(id: string): LlmProvider | null;
  log(entry: GatewayLogEntry): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  isCancelled(): Promise<boolean>;
  /** Edge 진단 로그(console). 값은 코드·상태·정제 메시지만. 없으면 생략 */
  diag?(fields: Record<string, string | number | boolean | null>): void;
}

export const SCHEMA_FALLBACK = 'json_mode_no_schema';

export function isSchemaRejection(r: { ok: boolean; errorCode?: string; httpStatus?: number; providerDetail?: ProviderDetail }): boolean {
  return !r.ok && r.errorCode === 'provider_error' && r.httpStatus === 400 &&
    r.providerDetail?.status === 'INVALID_ARGUMENT' && r.providerDetail.schema_suspect === true;
}

/**
 * 대체 경로에서 system 끝에 붙이는 형식 안내(스키마 JSON). 사용자 입력은 들어가지 않는다.
 * M3b-2 T33: PE 권장 문구(T19 ⑧) 반영 — 붙는 스키마가 lite 변환본이라 개수·길이·범위가 빠져 있으므로 "위 지시"를 가리키고,
 * JSON 모드에서 의미 없는 propertyOrdering 은 빼서 토큰을 줄인다.
 */
export const SCHEMA_APPENDIX_HEAD =
  '\n\n## 출력 JSON 형식 (응답 스키마 대체)\n' +
  '응답 스키마 기능 대신 아래 스키마(OpenAPI 표기)를 따른다. JSON 객체 하나만 출력하고 코드 블록 표시(```)나 설명 문장을 붙이지 않는다. ' +
  '스키마에 없는 키를 만들지 않고 required 키는 모두 채운다. 개수·길이 제한은 위 지시를 따른다.\n';

function withoutOrdering(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutOrdering);
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === 'propertyOrdering') continue;
    out[k] = withoutOrdering(x);
  }
  return out;
}

export function schemaAppendix(schema: Record<string, unknown>): string {
  return SCHEMA_APPENDIX_HEAD + JSON.stringify(withoutOrdering(schema));
}

export const RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];
export const MAX_RATE_WAIT_S = 20;
/** 남은 시간이 이보다 적으면 Provider 를 부르지 않는다 */
const MIN_CALL_MS = 3000;

const RETRYABLE = new Set<string>(['model_not_found', 'rate_limited', 'network']);

export function isRetryable(code: string, httpStatus?: number): boolean {
  if (RETRYABLE.has(code)) return true;
  return code === 'provider_error' && typeof httpStatus === 'number' && httpStatus >= 500;
}

function fail(errorCode: string, attempts: number, latencyMs = 0, httpStatus?: number, detail?: Record<string, unknown>): LlmCallResult {
  const r: LlmCallResult = { ok: false, errorCode, latencyMs, attempts };
  if (typeof httpStatus === 'number') r.httpStatus = httpStatus;
  if (detail) r.detail = detail;
  return r;
}

/** 기다리는 동안 2초마다 취소를 확인한다. 취소되면 false. */
async function waitWithCancel(deps: GatewayDeps, ms: number): Promise<boolean> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(2000, left);
    await deps.sleep(step);
    left -= step;
    if (await deps.isCancelled()) return false;
  }
  return true;
}

export function createGateway(deps: GatewayDeps) {
  async function consumeWithWait(req: LlmRequest): Promise<{ ok: true } | { ok: false; code: string; detail?: Record<string, unknown> }> {
    let waited = false;
    for (;;) {
      let c: ConsumeResult;
      try {
        c = await deps.consume();
      } catch {
        return { ok: false, code: 'internal' };
      }
      if (c.ok) return { ok: true };
      if ('error' in c) return { ok: false, code: c.error };
      if (c.reason === 'rate_limited' && !waited) {
        const waitS = Math.min(MAX_RATE_WAIT_S, Math.max(1, Math.round(c.retry_after ?? 1)));
        if (deps.now() + waitS * 1000 + MIN_CALL_MS > req.deadline) return { ok: false, code: 'timeout' };
        await deps.log({
          type: 'error', tool: req.purpose === 'plan' ? null : req.purpose,
          summary: `분당 호출 한도에 걸려 ${waitS}초 기다린 뒤 다시 시도합니다.`,
          payload: { error_code: 'rate_limited', wait_s: waitS, source: 'llm_usage' },
        });
        if (!(await waitWithCancel(deps, waitS * 1000))) return { ok: false, code: 'cancelled' };
        waited = true;
        continue;
      }
      const detail: Record<string, unknown> = {};
      for (const k of ['retry_after', 'reset_at', 'limit', 'used'] as const) if (c[k] !== undefined) detail[k] = c[k];
      return { ok: false, code: c.reason, detail };
    }
  }

  async function generate(req: LlmRequest): Promise<LlmCallResult> {
    // 1. 강제 지점 ①
    if (!Array.isArray(req.messages) || req.messages.length === 0) return fail('pii_unmasked', 0);
    for (const m of req.messages) {
      if (!isMaskedText(m?.content) || detectPii(m.content.text).length > 0) return fail('pii_unmasked', 0);
    }
    if (detectPii(req.system).length > 0) return fail('pii_unmasked', 0);

    // 2. 키
    let claim: ClaimResult;
    try {
      claim = await deps.claim();
    } catch {
      return fail('internal', 0);
    }
    if (!claim.ok) return fail(claim.code, 0);
    let apiKey: string | null = claim.apiKey;
    const provider = deps.getProvider(claim.provider);
    if (!provider) {
      apiKey = null;
      return fail('provider_not_implemented', 0);
    }

    let attempts = 0;
    let latencyTotal = 0;
    let retry = 0;
    let useSchema = !!req.responseSchema;
    let fellBack = false;
    const tool = req.purpose === 'plan' ? null : req.purpose;
    try {
      for (;;) {
        if (await deps.isCancelled()) return fail('cancelled', attempts, latencyTotal);
        const remaining = req.deadline - deps.now();
        if (remaining < MIN_CALL_MS) return fail('timeout', attempts, latencyTotal);

        // 3. 한도 소비 (재시도·대체 요청도 1건)
        const c = await consumeWithWait(req);
        if (!c.ok) return fail(c.code, attempts, latencyTotal, undefined, c.detail);

        attempts++;
        const timeoutMs = Math.min(GENERATE_TIMEOUT_MS, req.deadline - deps.now());
        if (timeoutMs < MIN_CALL_MS) return fail('timeout', attempts, latencyTotal);
        let r: GenerateResult;
        try {
          r = await provider.generate({
            apiKey: apiKey as string,
            model: claim.model,
            system: fellBack && req.responseSchema ? req.system + schemaAppendix(req.responseSchema) : req.system,
            messages: req.messages,
            responseSchema: useSchema ? req.responseSchema : undefined,
            jsonMode: !useSchema && (fellBack || req.jsonMode === true),
            temperature: req.temperature,
            maxTokens: req.maxTokens,
            thinking: req.thinking,
            timeoutMs,
          });
        } catch {
          r = { ok: false as const, errorCode: 'provider_error' as GenerateErrorCode, latencyMs: 0 };
        }
        latencyTotal += r.latencyMs;
        if (r.ok) {
          const okr: LlmCallResult = { ok: true, text: r.text, tokens: r.tokens, latencyMs: latencyTotal, attempts };
          if (fellBack) okr.schemaFallback = true;
          return okr;
        }

        const pd = r.providerDetail;
        if (pd && deps.diag) {
          try {
            deps.diag({
              event: 'llm_provider_error', purpose: req.purpose.slice(0, 40), error_code: r.errorCode,
              http_status: r.httpStatus ?? null, provider_status: pd.status,
              // SEC-F-23(M3b-2 T33): Edge 로그에는 정제 메시지 원문 대신 길이·해시만. 정제 메시지는 run_logs(provider_detail)에만
              provider_message_len: pd.message.length, provider_message_hash: hash53(pd.message),
              schema_suspect: pd.schema_suspect, call_no: attempts, schema_mode: useSchema ? 'response_schema' : 'json_mode',
            });
          } catch { /* 진단 실패는 무시 */ }
        }
        const detail = pd ? { provider_detail: { ...pd } } : undefined;

        // 5. 스키마 대체 경로 (1회)
        if (req.schemaFallback === true && useSchema && !fellBack && isSchemaRejection(r)) {
          useSchema = false;
          fellBack = true;
          await deps.log({
            type: 'error', tool,
            summary: '응답 스키마 요청이 거부되어(400 INVALID_ARGUMENT) 스키마 없이 JSON 모드로 1회 다시 요청합니다.',
            payload: {
              error_code: r.errorCode, http_status: r.httpStatus ?? null, call_no: attempts,
              fallback: SCHEMA_FALLBACK, provider_detail: { ...(pd as ProviderDetail) },
            },
            latency_ms: r.latencyMs,
          });
          deps.diag?.({ event: 'llm_schema_fallback', purpose: req.purpose.slice(0, 40), call_no: attempts });
          continue;
        }

        // 4. 재시도
        if (!isRetryable(r.errorCode, r.httpStatus) || retry >= RETRY_DELAYS_MS.length) {
          return fail(r.errorCode, attempts, latencyTotal, r.httpStatus, detail);
        }
        const delay = RETRY_DELAYS_MS[retry];
        await deps.log({
          type: 'error', tool,
          summary: `LLM 호출 실패(${r.errorCode}) — ${delay / 1000}초 뒤 재시도 ${retry + 1}/${RETRY_DELAYS_MS.length}`,
          payload: {
            // FE 로그 패널 "재시도 n/3" 배지: attempt = 재시도 번호(1부터), max_attempts = 3. call_no = Provider 요청 순번
            error_code: r.errorCode, http_status: r.httpStatus ?? null, attempt: retry + 1,
            max_attempts: RETRY_DELAYS_MS.length, call_no: attempts, retry_in_ms: delay,
            ...(detail ?? {}),
          },
          latency_ms: r.latencyMs,
        });
        retry++;
        if (deps.now() + delay + MIN_CALL_MS > req.deadline) return fail('timeout', attempts, latencyTotal, r.httpStatus);
        if (!(await waitWithCancel(deps, delay))) return fail('cancelled', attempts, latencyTotal);
      }
    } finally {
      apiKey = null;
    }
  }

  return { generate };
}
