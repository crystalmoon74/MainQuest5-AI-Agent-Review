// =============================================================================
// CORS (Edge Function 공용)
//   허용 출처: 환경 변수 ALLOWED_ORIGINS(쉼표 구분, 정확히 일치). 비어 있으면 로컬 개발 출처만.
//   '*' 는 쓰지 않는다(값에 들어 있어도 무시). ALLOWED_ORIGINS 는 비밀값이 아니다.
//   - Origin 헤더가 없는 요청(서버·CLI·rls_check.mjs)은 CORS 대상이 아니므로 통과시키고 인증으로 판정한다.
//   - Origin 이 허용 목록에 없으면 함수가 403 으로 바로 끝낸다(연결 테스트 같은 부수 효과 없이).
// =============================================================================

const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

const ALLOW_HEADERS = [
  'authorization',
  'x-client-info',
  'apikey',
  'content-type',
  'x-supabase-client-platform',
  'x-supabase-client-platform-version',
  'x-supabase-client-runtime',
  'x-supabase-client-runtime-version',
].join(', ');

function allowedOrigins(): string[] {
  const raw = Deno.env.get('ALLOWED_ORIGINS') ?? '';
  const list = raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s !== '' && s !== '*' && /^https?:\/\/[^\s/]+$/i.test(s));
  return list.length > 0 ? list : DEFAULT_ORIGINS;
}

export interface CorsResult {
  /** 응답에 붙일 헤더 (허용된 Origin 이면 ACAO 포함) */
  headers: Record<string, string>;
  /** Origin 헤더가 있고 허용 목록에 없음 */
  rejected: boolean;
}

export function corsFor(req: Request): CorsResult {
  const origin = req.headers.get('origin');
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (!origin) return { headers, rejected: false };
  if (!allowedOrigins().includes(origin)) return { headers, rejected: true };
  headers['Access-Control-Allow-Origin'] = origin;
  headers['Access-Control-Allow-Headers'] = ALLOW_HEADERS;
  headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
  headers['Access-Control-Max-Age'] = '600';
  return { headers, rejected: false };
}

/** JSON 응답. 본문은 호출하는 쪽이 정한 고정 형태만 넣는다(Provider 본문·키 금지). */
export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
