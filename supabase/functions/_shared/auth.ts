// =============================================================================
// Edge Function 인증 공용
//   - 환경 변수는 Supabase 기본 제공 값만 쓴다: SUPABASE_URL, SUPABASE_SECRET_KEYS, SUPABASE_SERVICE_ROLE_KEY
//   - 서비스 키 우선순위 (M3a 재작업 2):
//       1) SUPABASE_SECRET_KEYS (새 API 키 체계, JSON 객체. 'default' 항목 우선, 없으면 첫 문자열 값)
//       2) SUPABASE_SERVICE_ROLE_KEY (레거시 JWT)
//     가정: Supabase 호스팅 Edge Function 런타임은 새 키 체계 프로젝트에서 SUPABASE_SECRET_KEYS 를
//     {"default":"sb_secret_..."} 형태로 기본 주입한다. 이 작업 중 현재 공식 문서를 확인하지 못했으므로
//     형태가 다르면(파싱 실패) 레거시 키로 내려간다. 레거시 키가 비활성화된 프로젝트에서는 레거시 JWT 를
//     PostgREST 가 거부하므로 새 키를 먼저 고른다.
//   - 사용자 판정: Authorization: Bearer <사용자 access token> -> auth.getUser(token) 으로 서명·만료 검증
//     -> 서비스 클라이언트로 profiles.role/status 조회. user_metadata·JWT 클레임의 role 은 쓰지 않는다(SEC-F-09).
//   - 키·토큰 값은 로그·응답·예외 메시지에 넣지 않는다. 진단에는 키 출처 라벨(key_source)만 쓴다.
//   - M3b-T8: requireActiveUser(일반 사용자 포함 active 확인), userClient(사용자 토큰 클라이언트 — RLS 적용).
//     사용자 토큰 클라이언트의 apikey 는 공개 키(SUPABASE_PUBLISHABLE_KEYS 'default' -> SUPABASE_ANON_KEY)다.
// =============================================================================
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

export class ConfigError extends Error {}

export type KeySource = 'secret_keys' | 'legacy';

function pickSecretKey(): string | null {
  // 새 키 체계: JSON 객체 {"default": "sb_secret_..."} 형태(가정, 파일 머리 주석 참고)
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (!raw || raw.trim() === '') return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const pick =
        typeof obj.default === 'string' && obj.default.trim() !== ''
          ? obj.default
          : Object.values(obj).find((v) => typeof v === 'string' && v.trim() !== '');
      if (typeof pick === 'string') return pick.trim();
    }
  } catch {
    // 값 내용은 출력하지 않는다
  }
  return null;
}

function serviceKey(): { key: string; source: KeySource } {
  const secret = pickSecretKey();
  if (secret) return { key: secret, source: 'secret_keys' };
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy && legacy.trim() !== '') return { key: legacy.trim(), source: 'legacy' };
  throw new ConfigError('service_key_missing');
}

let cached: SupabaseClient | null = null;
let cachedSource: KeySource | null = null;

/** 서비스 클라이언트가 쓰는 키의 출처 라벨(값 아님). 클라이언트 생성 전이면 null. 로그 진단용. */
export function serviceKeySource(): KeySource | null {
  return cachedSource;
}

/** 서비스 역할 클라이언트 (RLS 우회). 함수 안에서만 쓰고 응답에 결과를 그대로 넘기지 않는다. */
export function serviceClient(): SupabaseClient {
  if (cached) return cached;
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) throw new ConfigError('supabase_url_missing');
  const { key, source } = serviceKey();
  cachedSource = source;
  cached = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { 'X-Client-Info': 'mq5-edge-function' } },
  });
  return cached;
}

export type AdminCheck =
  | { ok: true; userId: string }
  | {
      ok: false;
      status: 401 | 403 | 500;
      error: 'unauthorized' | 'forbidden' | 'internal';
      /** 500 진단용(로그 전용, 응답에 넣지 않는다): PostgREST 오류 코드와 HTTP 상태. 값·메시지 없음. */
      diag?: { db_code: string | null; http_status: number | null };
    };

function bearerToken(req: Request): string | null {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{10,4096})\s*$/i.exec(h);
  return m ? m[1] : null;
}

/** 요청자가 status=active 인 admin 인지 확인한다. */
export async function requireAdmin(req: Request, client: SupabaseClient): Promise<AdminCheck> {
  const token = bearerToken(req);
  if (!token) return { ok: false, status: 401, error: 'unauthorized' };

  let userId: string | null = null;
  try {
    const { data, error } = await client.auth.getUser(token);
    if (!error && data?.user?.id) userId = data.user.id;
  } catch {
    userId = null;
  }
  if (!userId) return { ok: false, status: 401, error: 'unauthorized' };

  const { data: prof, error: profErr, status: httpStatus } = await client
    .from('profiles')
    .select('role,status')
    .eq('user_id', userId)
    .maybeSingle();
  if (profErr) {
    return {
      ok: false,
      status: 500,
      error: 'internal',
      diag: {
        db_code: typeof profErr.code === 'string' && profErr.code !== '' ? profErr.code : null,
        http_status: typeof httpStatus === 'number' ? httpStatus : null,
      },
    };
  }
  if (!prof || prof.role !== 'admin' || prof.status !== 'active') {
    return { ok: false, status: 403, error: 'forbidden' };
  }
  return { ok: true, userId };
}

// =============================================================================
// M3b-T8: 일반 사용자(active) 확인 + 사용자 토큰 클라이언트
// =============================================================================
export type UserCheck =
  | { ok: true; userId: string; token: string; role: string }
  | {
      ok: false;
      status: 401 | 403 | 500;
      error: 'unauthorized' | 'forbidden' | 'internal';
      diag?: { db_code: string | null; http_status: number | null };
    };

/** 요청자가 status=active 인 사용자(역할 무관)인지 확인한다. 토큰은 반환값에만(로그 금지). */
export async function requireActiveUser(req: Request, client: SupabaseClient): Promise<UserCheck> {
  const token = bearerToken(req);
  if (!token) return { ok: false, status: 401, error: 'unauthorized' };
  let userId: string | null = null;
  try {
    const { data, error } = await client.auth.getUser(token);
    if (!error && data?.user?.id) userId = data.user.id;
  } catch {
    userId = null;
  }
  if (!userId) return { ok: false, status: 401, error: 'unauthorized' };

  const { data: prof, error: profErr, status: httpStatus } = await client
    .from('profiles')
    .select('role,status')
    .eq('user_id', userId)
    .maybeSingle();
  if (profErr) {
    return {
      ok: false, status: 500, error: 'internal',
      diag: {
        db_code: typeof profErr.code === 'string' && profErr.code !== '' ? profErr.code : null,
        http_status: typeof httpStatus === 'number' ? httpStatus : null,
      },
    };
  }
  if (!prof || prof.status !== 'active') return { ok: false, status: 403, error: 'forbidden' };
  return { ok: true, userId, token, role: String(prof.role ?? 'user') };
}

function pickPublishableKey(): string | null {
  const raw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (raw && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const pick = typeof obj.default === 'string' && obj.default.trim() !== ''
          ? obj.default
          : Object.values(obj).find((v) => typeof v === 'string' && v.trim() !== '');
        if (typeof pick === 'string') return pick.trim();
      }
    } catch {
      // 값 내용은 출력하지 않는다
    }
  }
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  return anon && anon.trim() !== '' ? anon.trim() : null;
}

/** 사용자 토큰으로 DB 에 접근하는 클라이언트(RLS 적용, runtime-agent-loop §7). 요청마다 새로 만든다. */
export function userClient(accessToken: string): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) throw new ConfigError('supabase_url_missing');
  const key = pickPublishableKey();
  if (!key) throw new ConfigError('publishable_key_missing');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}`, 'X-Client-Info': 'mq5-edge-function' } },
  });
}
