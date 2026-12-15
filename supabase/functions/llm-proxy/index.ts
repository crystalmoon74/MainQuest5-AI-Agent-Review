// =============================================================================
// Edge Function llm-proxy — 계약 #33 (M3a: action 'test' 연결 테스트만. 'generate' 는 M3b)
//
// 요청: POST { action: 'test', setting_id: '<uuid>' }  (Authorization: Bearer <관리자 access token>)
// 응답: 200 { ok: true,  provider, model, latency_ms }
//       200 { ok: false, error_code, latency_ms }   error_code: invalid_key | model_not_found | rate_limited |
//                                                     provider_error | timeout | network | provider_not_implemented
//       400 bad_request / 401 unauthorized / 403 forbidden / 404 not_found / 405 method_not_allowed
//       409 no_key(키 없는 설정 — 정상 경로에서는 생기지 않음) / 429 test_throttled + retry_after / 500 internal
//       M3b-T8(SEC-F-17, 20261214001200): 429 test_daily_limit + reset_at(관리자별 일일 30회) /
//       429 daily_limit + reset_at(설정 키의 전체 일일 한도) / 429 rate_limited + retry_after(분당 한도) /
//       403 forbidden(llm_claim_test 가 관리자 아님으로 거부 — 인증 직후 정지된 경우)
//       오류 본문은 { error: '<토큰>' } (429 는 retry_after 또는 reset_at 추가)만. Provider 응답 본문·키는 어디에도 없다.
//
// 흐름: CORS -> 메서드 -> 관리자 인증(auth.getUser + profiles) -> 본문 검증
//       -> llm_claim_test(서비스 역할: p_admin_id 전달, 10초 간격(last_claim_at)·한도 소비(kind test)·키 복호화)
//       -> 어댑터 testConnection
//       -> llm_record_test(결과 기록) -> 응답
// 로그: 이벤트 이름·오류 코드·HTTP 상태·지연(ms)·setting_id 만. 요청 본문·키·토큰·Provider 응답 본문 금지.
// 환경 변수: SUPABASE_URL, SUPABASE_SECRET_KEYS -> SUPABASE_SERVICE_ROLE_KEY(기본 제공, 앞쪽 우선), ALLOWED_ORIGINS(CORS, 비밀값 아님)
// 진단 로그의 key_source 는 키 출처 라벨('secret_keys'|'legacy')만이며 키 값이 아니다.
// =============================================================================
import { corsFor, jsonResponse } from '../_shared/cors.ts';
import { requireAdmin, serviceClient, serviceKeySource } from '../_shared/auth.ts';
import { getProvider, type TestConnectionResult } from '../_shared/llm/index.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 4096;
const DEFAULT_RETRY_AFTER = 10;

type LogFields = Record<string, string | number | boolean | null>;

function log(fields: LogFields): void {
  console.log(JSON.stringify({ fn: 'llm-proxy', ...fields }));
}

async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) return null;
  let text: string;
  try {
    text = await req.text();
  } catch {
    return null;
  }
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function resetAtFrom(details: unknown): string | null {
  if (typeof details !== 'string') return null;
  const m = /reset_at=([0-9T:+\-]{10,32})/.exec(details);
  return m ? m[1] : null;
}

function retryAfterFrom(details: unknown): number {
  if (typeof details === 'string') {
    const m = /retry_after=(\d{1,3})/.exec(details);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 60) return n;
    }
  }
  return DEFAULT_RETRY_AFTER;
}

async function handleTest(settingId: string, adminId: string, cors: Record<string, string>): Promise<Response> {
  const client = serviceClient();

  const claim = await client.rpc('llm_claim_test', { p_setting_id: settingId, p_admin_id: adminId });
  if (claim.error) {
    const code = claim.error.code ?? null;
    const token = claim.error.message;
    if (code === 'P0002') return jsonResponse(404, { error: 'not_found' }, cors);
    if (code === '42501') return jsonResponse(403, { error: 'forbidden' }, cors);
    if (code === '54000' && (token === 'test_daily_limit' || token === 'daily_limit')) {
      const resetAt = resetAtFrom(claim.error.details);
      log({ event: token, setting_id: settingId });
      return jsonResponse(429, { error: token, reset_at: resetAt }, cors);
    }
    if (code === '54000' && token === 'rate_limited') {
      const retryAfter = retryAfterFrom(claim.error.details);
      log({ event: 'rate_limited', setting_id: settingId, retry_after: retryAfter });
      return jsonResponse(429, { error: 'rate_limited', retry_after: retryAfter }, { ...cors, 'Retry-After': String(retryAfter) });
    }
    if (code === '55000' && token === 'test_throttled') {
      const retryAfter = retryAfterFrom(claim.error.details);
      log({ event: 'test_throttled', setting_id: settingId, retry_after: retryAfter });
      return jsonResponse(429, { error: 'test_throttled', retry_after: retryAfter }, { ...cors, 'Retry-After': String(retryAfter) });
    }
    if (code === '55000' && token === 'no_key') return jsonResponse(409, { error: 'no_key' }, cors);
    log({
      event: 'claim_failed', setting_id: settingId, db_code: code, http_status: claim.status ?? null,
      error_code: typeof token === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(token) ? token : null, key_source: serviceKeySource(),
    });
    return jsonResponse(500, { error: 'internal' }, cors);
  }

  const claimed = claim.data as Record<string, unknown> | null;
  const providerId = claimed && typeof claimed.provider === 'string' ? claimed.provider : null;
  const model = claimed && typeof claimed.model === 'string' ? claimed.model : null;
  let apiKey = claimed && typeof claimed.api_key === 'string' ? claimed.api_key : null;
  if (claimed) claimed.api_key = null; // 이후 실수로 claimed 를 로그·응답에 넣어도 키가 없게
  if (!providerId || !model || !apiKey) {
    apiKey = null;
    log({ event: 'claim_shape_invalid', setting_id: settingId });
    return jsonResponse(500, { error: 'internal' }, cors);
  }

  const provider = getProvider(providerId);
  let result: TestConnectionResult;
  if (!provider) {
    result = { ok: false, latencyMs: 0, errorCode: 'provider_not_implemented' };
  } else {
    try {
      result = await provider.testConnection({ model, apiKey });
    } catch {
      result = { ok: false, latencyMs: 0, errorCode: 'provider_error' };
    }
  }
  apiKey = null;

  const errorCode = result.ok ? null : (result.errorCode ?? 'provider_error');
  const latencyMs = Math.max(0, Math.round(result.latencyMs));

  const rec = await client.rpc('llm_record_test', {
    p_setting_id: settingId,
    p_ok: result.ok,
    p_latency_ms: latencyMs,
    p_error: errorCode,
  });
  if (rec.error) {
    log({ event: 'record_failed', setting_id: settingId, db_code: rec.error.code ?? null, http_status: rec.status ?? null, key_source: serviceKeySource() });
  }

  log({
    event: 'test',
    setting_id: settingId,
    provider: providerId,
    ok: result.ok,
    error_code: errorCode,
    provider_status: result.httpStatus ?? null,
    latency_ms: latencyMs,
  });

  if (result.ok) {
    return jsonResponse(200, { ok: true, provider: providerId, model, latency_ms: latencyMs }, cors);
  }
  return jsonResponse(200, { ok: false, error_code: errorCode, latency_ms: latencyMs }, cors);
}

Deno.serve(async (req: Request): Promise<Response> => {
  const cors = corsFor(req);
  if (cors.rejected) return jsonResponse(403, { error: 'forbidden' }, cors.headers);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors.headers });
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'method_not_allowed' }, { ...cors.headers, Allow: 'POST, OPTIONS' });
  }

  try {
    const client = serviceClient();
    const auth = await requireAdmin(req, client);
    if (!auth.ok) {
      if (auth.status === 500) {
        log({
          event: 'auth_lookup_failed',
          db_code: auth.diag?.db_code ?? null,
          http_status: auth.diag?.http_status ?? null,
          key_source: serviceKeySource(),
        });
      }
      return jsonResponse(auth.status, { error: auth.error }, cors.headers);
    }

    const body = await readJsonBody(req);
    const action = body?.action;
    const settingId = body?.setting_id;
    if (action !== 'test' || typeof settingId !== 'string' || !UUID_RE.test(settingId)) {
      return jsonResponse(400, { error: 'bad_request' }, cors.headers);
    }

    return await handleTest(settingId.toLowerCase(), auth.userId, cors.headers);
  } catch (e) {
    // 예외 메시지는 쓰지 않는다(요청·설정 정보가 섞일 수 있음). 이름만.
    log({ event: 'unhandled', error_name: e instanceof Error ? e.name : 'unknown', key_source: serviceKeySource() });
    return jsonResponse(500, { error: 'internal' }, cors.headers);
  }
});
