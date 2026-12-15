// 해시 라우터 + Supabase 인증 리디렉트 파라미터 처리 (작업표 C8)
//
// 라우트: #/login, #/signup, #/pending, #/reset, #/projects
//         #/p/{uuid}               작업 열기 → 현재 진행 단계로 이동 (M2)
//         #/p/{uuid}/step/{1-5}    작업 단계 화면 (M2)
//         #/admin/users            관리자: 사용자 (M4, 관리자 첫 화면 ADMIN_HOME)
//         #/admin/departments      관리자: 부서 (M4)
//         #/admin/projects         관리자: 작업 열람 목록 (M4)
//         #/admin/projects/{uuid}  관리자: 작업 열람 상세 (M4, uuid 가 아니면 목록으로)
//         #/admin/ops              관리자: 운영 (M4)
//         #/admin/llm              관리자: LLM 설정 (M3a)
//         #/admin                  첫 관리자 화면으로 보낸다
// 인증 리디렉트 형태
//   - PKCE 성공:   <base>?code=XXXX#/reset          (supabase-js 가 초기화 때 code 를 세션으로 교환)
//   - 오류:        <base>?error=...&error_code=...&error_description=...#/reset
//                  또는 <base>#error=...&error_code=...   (해시가 '#/' 로 시작하지 않음)
//   - (implicit 대비) <base>#access_token=...&type=recovery
// 라우터는 화면을 그리기 전에 이 파라미터를 읽어 두고(captureAuthRedirect), 세션 처리가 끝나면 URL 에서 지운다.

export const ROUTES = ['/login', '/signup', '/pending', '/reset', '/projects'];
export const PUBLIC_ROUTES = new Set(['/login', '/signup', '/reset']);

/**
 * 관리자 라우트 (고정 라우트와 별도). path → section. 순서는 관리자 하위 메뉴(admin/nav.js)와 같다.
 * 화면 분기(main.js)는 role=admin AND status=active 일 때만 연다. 실제 권한은 서버 RPC(is_admin)가 강제한다.
 */
export const ADMIN_ROUTES = new Map([
  ['/admin/users', 'users'],
  ['/admin/departments', 'departments'],
  ['/admin/projects', 'projects'],
  ['/admin/ops', 'ops'],
  ['/admin/llm', 'llm'],
]);
/** #/admin 으로 들어오면 갈 첫 관리자 화면 (C10: 승인 대기가 가장 자주 쓰는 일). 상단바 "관리자" 링크도 여기로 간다. */
export const ADMIN_HOME = '/admin/users';
/** 관리자 작업 열람 상세 section 이름 (ADMIN_ROUTES 에는 없는 동적 경로) */
export const ADMIN_PROJECT_SECTION = 'project';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT_RE = /^\/p\/([^/]+)(?:\/step\/([^/]+))?$/;
const ADMIN_PROJECT_RE = /^\/admin\/projects\/([^/]+)$/;

/**
 * 경로 → 라우트 정보.
 *   고정 라우트          → { name: 'login'|'signup'|'pending'|'reset'|'projects', path }
 *   #/p/{uuid}           → { name: 'project', projectId, step: null }
 *   #/p/{uuid}/step/{n}  → { name: 'project', projectId, step: 1..5 }
 *   #/p/{uuid 아님}/...  → { name: 'bad_project' }            (목록으로 보낸다)
 *   #/p/{uuid}/step/{9}  → { name: 'project', projectId, step: null, badStep: true } (진행 단계로 보낸다)
 *   #/admin/llm          → { name: 'admin', section: 'llm', path }   (users·departments·projects·ops 도 같은 형태)
 *   #/admin/projects/{uuid}     → { name: 'admin', section: 'project', projectId, path }
 *   #/admin/projects/{uuid 아님} → { name: 'admin_bad_project' }        (작업 열람 목록으로 보낸다)
 *   #/admin              → { name: 'admin', section: null, path }         (ADMIN_HOME 으로 보낸다)
 *   그 밖                → null
 * @param {string|null} path
 */
export function parseRoute(path) {
  if (path === null || path === undefined) return null;
  if (ROUTES.includes(path)) return { name: path.slice(1), path };
  if (ADMIN_ROUTES.has(path)) return { name: 'admin', section: ADMIN_ROUTES.get(path), path };
  if (path === '/admin') return { name: 'admin', section: null, path };
  const am = ADMIN_PROJECT_RE.exec(path);
  if (am) {
    if (!UUID_RE.test(am[1])) return { name: 'admin_bad_project' };
    return { name: 'admin', section: ADMIN_PROJECT_SECTION, projectId: am[1].toLowerCase(), path };
  }
  const m = PROJECT_RE.exec(path);
  if (!m) return null;
  if (!UUID_RE.test(m[1])) return { name: 'bad_project' };
  const projectId = m[1].toLowerCase();
  if (m[2] === undefined) return { name: 'project', projectId, step: null };
  if (!/^[1-5]$/.test(m[2])) return { name: 'project', projectId, step: null, badStep: true };
  return { name: 'project', projectId, step: Number(m[2]) };
}

/** 작업 화면 경로 */
export function projectPath(projectId, step) {
  return step ? `/p/${projectId}/step/${step}` : `/p/${projectId}`;
}

/** 관리자 작업 열람 상세 경로 */
export function adminProjectPath(projectId) {
  return `/admin/projects/${projectId}`;
}

/** uuid 형식 검사 (api 호출 전 방어) */
export function isUuid(value) {
  return UUID_RE.test(String(value ?? ''));
}

/** 현재 해시에서 경로만 (#/reset?x=1 → /reset). 라우트 형식이 아니면 null. */
export function currentPath() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#/')) return null;
  const path = hash.slice(1).split('?')[0].replace(/\/+$/, '');
  return path || '/';
}

/**
 * 페이지 로드 시점의 인증 리디렉트 정보를 읽는다. supabase-js 클라이언트를 만들기 전에 호출한다.
 * @returns {{ hasCode: boolean, isRecoveryHint: boolean, error: { code: string, description: string }|null, targetPath: string|null, dirty: boolean }}
 */
export function captureAuthRedirect() {
  const url = new URL(window.location.href);
  const query = url.searchParams;
  const hash = url.hash || '';
  const routeHash = hash.startsWith('#/');
  const hashParams = !routeHash && hash.length > 1 ? new URLSearchParams(hash.slice(1)) : new URLSearchParams();

  const pick = (key) => query.get(key) || hashParams.get(key) || '';
  const errCode = pick('error_code') || pick('error');
  const error = errCode ? { code: errCode, description: pick('error_description') } : null;

  const hasCode = query.has('code');
  const targetPath = routeHash ? currentPath() : null;
  const isRecoveryHint = (hasCode && targetPath === '/reset') || hashParams.get('type') === 'recovery';
  const dirty = hasCode || !!error || (!routeHash && hash.length > 1);

  return { hasCode, isRecoveryHint, error, targetPath, dirty };
}

/**
 * URL 에서 인증 파라미터(?code, ?error..., #access_token / #error 해시)를 지우고 라우트 해시만 남긴다.
 * 히스토리를 남기지 않도록 replaceState 를 쓴다.
 * @param {string} path 남길 라우트 경로 (예: '/reset')
 */
export function cleanAuthParams(path) {
  const url = new URL(window.location.href);
  for (const key of ['code', 'error', 'error_code', 'error_description', 'type']) url.searchParams.delete(key);
  const search = url.searchParams.toString();
  const next = `${url.pathname}${search ? `?${search}` : ''}#${path}`;
  window.history.replaceState(window.history.state, '', next);
}

/** 라우트 이동. 같은 경로면 hashchange 가 안 나므로 직접 다시 그린다. */
let routeHandler = null;
export function navigate(path, { replace = false } = {}) {
  const target = `#${path}`;
  if (window.location.hash === target) {
    if (routeHandler) routeHandler(path);
    return;
  }
  if (replace) {
    const url = new URL(window.location.href);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${target}`);
    if (routeHandler) routeHandler(path);
  } else {
    window.location.hash = target;
  }
}

/**
 * 라우터 시작. handler(path) 는 해시가 바뀔 때마다 호출된다 (알 수 없는 해시는 null).
 * @param {(path: string|null) => void} handler
 */
export function startRouter(handler) {
  routeHandler = handler;
  window.addEventListener('hashchange', () => handler(currentPath()));
  handler(currentPath());
}
