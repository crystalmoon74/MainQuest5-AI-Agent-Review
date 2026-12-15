// 부트스트랩: 설정 로드 → 인증 리디렉트 파라미터 캡처 → supabase 클라이언트 생성 → 세션 확인 → 라우팅
//
// 화면 분기 (계약 #5)
//   세션 없음                → #/login (공개 화면 #/login, #/signup, #/reset 만 허용)
//   profiles.status=pending  → #/pending (승인 대기)
//   profiles.status=suspended→ #/pending (이용 정지 문구)
//   profiles.status=active   → #/projects, #/p/{id}, #/p/{id}/step/{n} (M2)
//   active + role=admin      → 위 화면 + #/admin/users·departments·projects·projects/{id}·ops (M4), #/admin/llm (M3a).
//                              그 밖의 사용자가 #/admin/... 를 열면
//                              #/projects + "관리자만 볼 수 있습니다". 최종 판정은 서버 RPC(is_admin → 42501 forbidden)
//   프로필 없음(PGRST116)    → 안내 후 로그아웃
//   PASSWORD_RECOVERY        → #/reset (새 비밀번호 입력)
// 화면 분기는 편의 기능이다. 실제 권한은 서버 RLS 가 강제한다 (AUTH-04).
//
// 클릭재킹 방어 (SEC-F-03, SEC-03): index.html 의 #app 은 hidden 으로 시작하고 CSS 도 html.is-top 이 아니면 숨긴다.
// 이 파일은 최상위 창(window.top === window.self)일 때만 #app 을 보이고 앱을 시작한다.
// 프레임 안이면 앱을 시작하지 않고(세션 조회·API 호출 없음) "새 창에서 열기" 안내만 보인다.
// GitHub Pages 는 응답 헤더(frame-ancestors, X-Frame-Options)를 걸 수 없어 이 방식을 쓴다.
//
// 무료 티어 배너 (LLM-08, SEC-05 ② / AC-16, 작업표 C5·C6): 이 파일이 #app 바깥(body 맨 앞)에 한 개만 그린다.
// 로그인 전 화면·승인 대기·작업 목록·작업 화면·관리자 화면 모두 같은 자리. 프레임 안에서는 그리지 않는다.
// 부팅과 라우트 전환마다 get_llm_notice(계약 #32)를 읽는다(30초 캐시). free → 표시, paid·활성 없음 → 숨김,
// 조회 실패·형태 이상·시간 초과 → 표시(fail-safe). 관리자 화면은 활성·tier 변경 뒤 ctx.refreshNotice({ force: true }).
// 첫 응답 전에는 "표시"(pending)로 시작한다(SEC-F-18): 숨김은 paid·활성 없음 응답을 받은 뒤에만 일어난다.

import baseConfig from '../config.js';
import * as api from './api.js';
import { ADMIN_HOME, ADMIN_PROJECT_SECTION, PUBLIC_ROUTES, captureAuthRedirect, cleanAuthParams, currentPath, navigate, parseRoute, startRouter } from './router.js';
import { h, mount, authCard, notice } from './render.js';
import * as loginView from './auth/login.js';
import * as signupView from './auth/signup.js';
import * as pendingView from './auth/pending.js';
import * as resetView from './auth/reset.js';
import * as listView from './projects/list.js';
import * as workspaceView from './workspace/workspace.js';
import * as adminLlmView from './admin/llm.js';
import * as adminUsersView from './admin/users.js';
import * as adminDepartmentsView from './admin/departments.js';
import * as adminProjectsView from './admin/projects.js';
import * as adminProjectView from './admin/project-view.js';
import * as adminOpsView from './admin/ops.js';
import { isAdminProfile } from './admin/nav.js';
import { createBanner } from './components/banner.js';

/** 관리자 화면 모듈 (router.js ADMIN_ROUTES 의 section → 화면). M4 가 항목을 추가한다. */
const ADMIN_VIEWS = {
  users: adminUsersView,
  departments: adminDepartmentsView,
  projects: adminProjectsView,
  [ADMIN_PROJECT_SECTION]: adminProjectView,
  ops: adminOpsView,
  llm: adminLlmView,
};

const app = document.getElementById('app');

const state = {
  /** @type {object|null} supabase 세션 */
  session: null,
  /** @type {object|null} 계약 #5 프로필 */
  profile: null,
  /** 비밀번호 재설정 링크로 들어온 상태 */
  recovery: false,
};

let flash = null;

// ---------------------------------------------------------------------------
// 무료 티어 배너 (앱 셸)
// ---------------------------------------------------------------------------
const NOTICE_TTL_MS = 30000;
const NOTICE_TIMEOUT_MS = 8000;
/** @type {ReturnType<typeof createBanner> | null} 최상위 창에서만 만든다 */
let banner = null;
let noticeCheckedAt = 0; // 마지막 "성공" 조회 시각. 실패는 캐시하지 않아 다음 라우트 전환 때 다시 읽는다.
let noticeSeq = 0;
/** @type {Promise<void> | null} */
let noticeInflight = null;

function installBanner() {
  banner = createBanner(); // 표시 상태(pending)로 만들어진다 — 숨김은 applyNotice 가 응답을 본 뒤에만 (SEC-F-18)
  document.body.insertBefore(banner.el, document.body.firstChild);
}

/** 계약 #32 결과 → 배너 표시 여부 (C6) */
function applyNotice(res) {
  if (!banner) return;
  if (res.error || !res.data) {
    banner.set(true, 'error');
    return;
  }
  const { active, tier } = res.data;
  if (!active) banner.set(false, 'none');
  else if (tier === 'paid') banner.set(false, 'paid');
  else banner.set(true, 'free');
}

/**
 * 공지를 읽어 배너를 갱신한다.
 * @param {{ force?: boolean }} [opts] force: 캐시·진행 중 요청을 무시하고 새로 읽는다(관리자 화면의 활성·tier 변경 직후)
 */
async function refreshNotice({ force = false } = {}) {
  if (!banner) return;
  if (!api.hasClient()) {
    banner.set(true, 'error'); // 설정 오류 등으로 조회할 수 없으면 표시
    return;
  }
  if (!force) {
    if (noticeInflight) return noticeInflight;
    if (noticeCheckedAt && Date.now() - noticeCheckedAt < NOTICE_TTL_MS) return;
  }
  const seq = ++noticeSeq;
  const run = (async () => {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ data: null, error: { code: 'timeout', message: '' } }), NOTICE_TIMEOUT_MS);
    });
    let res;
    try {
      res = await Promise.race([api.getLlmNotice(), timeout]);
    } catch (e) {
      console.error('[notice]', e);
      res = { data: null, error: { code: 'unknown', message: '' } };
    } finally {
      clearTimeout(timer);
    }
    if (seq !== noticeSeq) return; // 더 나중에 시작한 조회가 있으면 그 결과를 쓴다
    applyNotice(res);
    noticeCheckedAt = res.error ? 0 : Date.now();
  })();
  noticeInflight = run;
  try {
    await run;
  } finally {
    if (noticeInflight === run) noticeInflight = null;
  }
}

// ---------------------------------------------------------------------------
// 화면 이탈 가드: 화면(예: STEP 1)이 저장하지 않은 입력을 화면 이동·로그아웃 직전에 저장하게 한다 (WS-02, C6)
// ---------------------------------------------------------------------------
/** @type {{ isDirty: () => boolean, flush: () => Promise<boolean> } | null} */
let leaveGuard = null;
const LEAVE_FLUSH_TIMEOUT_MS = 8000;

/** 현재 가드의 저장을 기다린 뒤 가드를 해제한다. 실패하면 다음 화면에 경고를 남긴다. */
async function runLeaveGuard() {
  const g = leaveGuard;
  leaveGuard = null;
  if (!g) return;
  let ok = true;
  try {
    ok = await Promise.race([
      g.flush(),
      new Promise((resolve) => setTimeout(() => resolve(false), LEAVE_FLUSH_TIMEOUT_MS)),
    ]);
  } catch (e) {
    console.error('[leaveGuard]', e);
    ok = false;
  }
  if (!ok) flash = { type: 'warn', text: '이전 화면의 입력 내용을 저장하지 못했습니다. 해당 단계로 돌아가 내용을 확인해 주세요.' };
}

// ---------------------------------------------------------------------------
// 화면에 넘기는 컨텍스트
// ---------------------------------------------------------------------------
const ctx = {
  state,
  api,
  navigate,

  /** 다음에 그려지는 화면 한 번만 보여 줄 안내 */
  setFlash(type, text) {
    flash = { type, text };
  },
  takeFlash() {
    const f = flash;
    flash = null;
    return f;
  },

  /** 로그인·가입 직후 호출: 프로필을 새로 읽고 상태별 화면으로 이동한다. */
  afterSignIn(session) {
    state.session = session;
    state.profile = null;
    state.recovery = false;
    navigate('/projects', { replace: true });
  },

  /** 프로필을 서버에서 다시 읽는다 (승인 상태 다시 확인 버튼). */
  async reloadProfile() {
    state.profile = null;
    return ensureProfile();
  },

  /** 화면이 이탈 가드를 등록한다 (다음 라우트 전환 때 flush 후 해제됨) */
  setLeaveGuard(guard) {
    leaveGuard = guard;
  },

  async logout(message) {
    await runLeaveGuard();
    await api.signOut();
    state.session = null;
    state.profile = null;
    state.recovery = false;
    if (message) ctx.setFlash(message.type, message.text);
    navigate('/login', { replace: true });
  },

  endRecovery() {
    state.recovery = false;
  },

  /** 무료 티어 배너를 다시 읽는다. 관리자 화면이 활성·tier 변경 직후 { force: true } 로 부른다. */
  refreshNotice(opts) {
    return refreshNotice(opts);
  },
};

// ---------------------------------------------------------------------------
// 설정
// ---------------------------------------------------------------------------

function isPlaceholder(cfg) {
  const url = String(cfg?.SUPABASE_URL ?? '');
  const key = String(cfg?.SUPABASE_ANON_KEY ?? '');
  return !url.trim() || !key.trim() || url.includes('YOUR-PROJECT-REF') || key.includes('YOUR-SUPABASE');
}

function decodeJwtRole(key) {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=')));
    return typeof json.role === 'string' ? json.role : null;
  } catch {
    return null;
  }
}

/**
 * config.js → (자리표시자면) config.local.js 순서로 읽고 검사한다.
 * @returns {Promise<{ url: string, anonKey: string } | { error: 'missing'|'bad_url'|'secret_key' }>}
 */
async function loadConfig() {
  let cfg = { ...baseConfig };
  if (isPlaceholder(cfg)) {
    try {
      const local = await import('../config.local.js');
      cfg = { ...cfg, ...(local.default ?? {}) };
    } catch {
      /* config.local.js 없음 — 아래에서 안내 */
    }
  }
  if (isPlaceholder(cfg)) return { error: 'missing' };

  const url = String(cfg.SUPABASE_URL).trim().replace(/\/+$/, '');
  const anonKey = String(cfg.SUPABASE_ANON_KEY).trim();

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { error: 'bad_url' };
  }
  const isLocalHost = ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocalHost))) return { error: 'bad_url' };

  // 브라우저에 비밀 키가 들어오는 사고를 막는다 (SEC-01).
  if (anonKey.startsWith('sb_secret_') || decodeJwtRole(anonKey) === 'service_role') return { error: 'secret_key' };

  return { url, anonKey };
}

function renderConfigError(kind) {
  const messages = {
    missing: 'Supabase 연결 설정이 비어 있습니다.',
    bad_url: 'SUPABASE_URL 형식이 올바르지 않습니다. https:// 로 시작하는 프로젝트 주소를 넣어 주세요.',
    secret_key:
      '브라우저용 설정에 비밀 키(service_role 또는 sb_secret_)가 들어 있습니다. 즉시 제거하고 anon(publishable) 키로 바꿔 주세요. 이미 노출되었다면 대시보드에서 키를 재발급하세요.',
  };
  document.title = '설정 필요 · AI Agent 전환 검토';
  mount(
    app,
    authCard(
      { title: '설정이 필요합니다', wide: true },
      notice(kind === 'secret_key' ? 'err' : 'warn', messages[kind] ?? messages.missing),
      h(
        'div',
        { class: 'field__hint' },
        h('p', {}, 'web/config.local.js 파일을 만들고 아래처럼 공개값만 넣은 뒤 새로고침하세요. 값은 Supabase 대시보드 > Project Settings > API 에서 확인할 수 있습니다.'),
        h(
          'pre',
          { class: 'consent-box' },
          "export default {\n  SUPABASE_URL: 'https://<project-ref>.supabase.co',\n  SUPABASE_ANON_KEY: '<anon 또는 publishable 키>',\n};",
        ),
      ),
    ),
  );
}

function renderFatal(text) {
  document.title = '오류 · AI Agent 전환 검토';
  mount(
    app,
    authCard(
      { title: '화면을 열 수 없습니다' },
      notice('err', text),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn btn--ghost', type: 'button', onClick: () => window.location.reload() }, '새로고침')),
    ),
  );
}

// ---------------------------------------------------------------------------
// 프로필·라우팅
// ---------------------------------------------------------------------------

async function ensureProfile() {
  if (state.profile) return { data: state.profile, error: null };
  const uid = state.session?.user?.id;
  if (!uid) return { data: null, error: { code: 'no_session', message: '로그인이 필요합니다' } };
  const res = await api.getMyProfile(uid);
  if (res.data) state.profile = res.data;
  return res;
}

function showLoading() {
  mount(app, h('p', { class: 'loading', role: 'status' }, '불러오는 중…'));
}

const TITLES = {
  '/login': '로그인',
  '/signup': '회원가입',
  '/pending': '계정 상태',
  '/reset': '비밀번호 재설정',
  '/projects': '내 작업',
  '/admin/users': '사용자 · 관리자',
  '/admin/departments': '부서 · 관리자',
  '/admin/projects': '작업 열람 · 관리자',
  '/admin/ops': '운영 · 관리자',
  '/admin/llm': 'LLM 설정 · 관리자',
};
/** 동적 경로 제목 (section → 제목) */
const SECTION_TITLES = { [ADMIN_PROJECT_SECTION]: '작업 상세 · 관리자' };

async function renderView(view, path, isStale, params) {
  document.title = `${TITLES[path] ?? SECTION_TITLES[params?.section] ?? '작업'} · AI Agent 전환 검토`;
  const container = h('div', { class: 'view' });
  try {
    await view.render(container, ctx, isStale, params);
  } catch (e) {
    console.error('[render]', e);
    if (!isStale()) renderFatal('화면을 그리는 중 문제가 생겼습니다. 새로고침해 주세요.');
    return;
  }
  if (isStale()) return;
  mount(app, container);
  // 화면이 지정한 포커스 대상(예: 사이드바에서 이동한 경우 그 단계 링크)이 있으면 그쪽, 없으면 제목.
  const target = app.querySelector('[data-autofocus]') || app.querySelector('h1');
  if (target) target.focus({ preventScroll: true });
}

let renderSeq = 0;

async function handleRoute(path) {
  const seq = ++renderSeq;
  const isStale = () => seq !== renderSeq;

  // 무료 티어 배너: 라우트 전환마다(30초 캐시). 화면 그리기를 기다리게 하지 않는다.
  refreshNotice().catch((e) => console.error('[notice]', e));

  // 이전 화면의 저장하지 않은 입력을 먼저 저장한다.
  await runLeaveGuard();
  if (isStale()) return;

  const route = parseRoute(path);
  if (route === null) {
    navigate(state.session ? '/projects' : '/login', { replace: true });
    return;
  }
  if (route.name === 'bad_project') {
    if (state.session) ctx.setFlash('err', '작업을 찾을 수 없습니다');
    navigate(state.session ? '/projects' : '/login', { replace: true });
    return;
  }

  // 재설정 링크로 들어온 경우: #/reset 에서만 새 비밀번호 화면. 다른 화면으로 가면 재설정 모드 종료.
  if (state.recovery) {
    if (path === '/reset') return renderView(resetView, path, isStale);
    state.recovery = false;
  }

  if (!state.session) {
    if (PUBLIC_ROUTES.has(path)) return renderView(viewFor(path), path, isStale);
    navigate('/login', { replace: true });
    return;
  }

  // 로그인 상태: 프로필 status 로 분기
  if (!state.profile) showLoading();
  const res = await ensureProfile();
  if (isStale()) return;

  if (res.error) {
    if (res.error.code === 'PGRST116') {
      await ctx.logout({ type: 'err', text: res.error.message });
      return;
    }
    renderProfileError(res.error.message);
    return;
  }

  const status = state.profile.status;
  if (status !== 'active') {
    if (path !== '/pending') {
      navigate('/pending', { replace: true });
      return;
    }
    return renderView(pendingView, path, isStale);
  }

  if (path === '/projects') return renderView(listView, path, isStale);
  if (route.name === 'project') return renderView(workspaceView, path, isStale, { projectId: route.projectId, step: route.step });
  if (route.name === 'admin_bad_project') {
    // 관리자 작업 열람 상세의 id 가 uuid 가 아님 → 목록으로 (비관리자는 아래 가드와 같은 결과가 되도록 목록 화면이 다시 판단)
    if (isAdminProfile(state.profile)) ctx.setFlash('err', '작업을 찾을 수 없습니다');
    navigate('/admin/projects', { replace: true });
    return;
  }
  if (route.name === 'admin') {
    // 화면 가드(보조): role=admin AND status=active 만. 서버 RPC 가 최종 판정한다.
    if (!isAdminProfile(state.profile)) {
      ctx.setFlash('err', '관리자만 볼 수 있습니다');
      navigate('/projects', { replace: true });
      return;
    }
    const view = route.section ? ADMIN_VIEWS[route.section] : null;
    if (!view) {
      navigate(ADMIN_HOME, { replace: true });
      return;
    }
    return renderView(view, path, isStale, { section: route.section, projectId: route.projectId ?? null });
  }
  if (path === '/reset') return renderView(resetView, path, isStale);
  navigate('/projects', { replace: true });
}

function viewFor(path) {
  switch (path) {
    case '/login':
      return loginView;
    case '/signup':
      return signupView;
    case '/reset':
      return resetView;
    case '/pending':
      return pendingView;
    default:
      return listView;
  }
}

function renderProfileError(message) {
  document.title = '오류 · AI Agent 전환 검토';
  mount(
    app,
    authCard(
      { title: '계정 정보를 불러오지 못했습니다' },
      notice('err', message),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn btn--primary', type: 'button', onClick: () => handleRoute(currentPath()) }, '다시 시도'),
        h('button', { class: 'btn btn--ghost', type: 'button', onClick: () => ctx.logout() }, '로그아웃'),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// 인증 이벤트
// ---------------------------------------------------------------------------

function handleAuthEvent(event, session) {
  switch (event) {
    case 'PASSWORD_RECOVERY':
      state.session = session;
      state.profile = null;
      state.recovery = true;
      if (currentPath() !== '/reset') navigate('/reset', { replace: true });
      break;
    case 'SIGNED_OUT':
      state.session = null;
      state.profile = null;
      state.recovery = false;
      if (!PUBLIC_ROUTES.has(currentPath() ?? '')) navigate('/login', { replace: true });
      break;
    case 'TOKEN_REFRESHED':
    case 'USER_UPDATED':
    case 'SIGNED_IN':
      // 세션 값만 갱신. 화면 이동은 명시적 동작(로그인 버튼 등)에서만 한다.
      if (session) state.session = session;
      break;
    default:
      break;
  }
}

/** 인증 링크 오류 코드 → 안내 문구. URL 의 error_description 원문은 화면에 보이지 않는다(피싱 문구 주입 방지). */
function authRedirectMessage(code) {
  if (code === 'otp_expired' || code === 'access_denied') {
    return '링크가 만료되었거나 이미 사용되었습니다. 다시 요청해 주세요.';
  }
  return '인증 링크를 처리하지 못했습니다. 다시 시도해 주세요.';
}

// ---------------------------------------------------------------------------
// 시작
// ---------------------------------------------------------------------------

async function boot() {
  const cfg = await loadConfig();
  if ('error' in cfg) {
    renderConfigError(cfg.error);
    refreshNotice(); // 클라이언트가 없으므로 배너 표시(fail-safe)
    return;
  }

  // supabase 클라이언트가 URL 을 처리하기 전에 리디렉트 정보를 읽어 둔다.
  const redirect = captureAuthRedirect();

  try {
    api.initClient(cfg);
  } catch (e) {
    console.error('[boot]', e);
    renderFatal('필수 구성 요소를 불러오지 못했습니다. 네트워크 상태를 확인하고 새로고침해 주세요.');
    refreshNotice(); // 클라이언트가 없으므로 배너 표시(fail-safe)
    return;
  }
  api.onAuthChange(handleAuthEvent);
  refreshNotice().catch((e) => console.error('[notice]', e)); // 세션 확인과 동시에 공지 조회 시작

  showLoading();
  const { data, error, initError } = await api.getSession();
  if (error) console.error('[boot] getSession', error);
  state.session = data?.session ?? null;

  if (redirect.isRecoveryHint && state.session) state.recovery = true;

  if (redirect.error) {
    console.error('[boot] auth redirect error', redirect.error);
    ctx.setFlash('err', authRedirectMessage(redirect.error.code));
  } else if ((redirect.hasCode || (initError && redirect.dirty)) && !state.session) {
    ctx.setFlash(
      'err',
      redirect.targetPath === '/reset'
        ? '재설정 링크를 확인하지 못했습니다. 재설정을 요청한 같은 브라우저에서 링크를 열거나, 메일을 다시 요청해 주세요.'
        : '인증 링크를 확인하지 못했습니다. 다시 로그인해 주세요.',
    );
  }

  if (redirect.dirty) {
    const fallback = state.recovery ? '/reset' : state.session ? '/projects' : '/login';
    cleanAuthParams(redirect.targetPath ?? fallback);
  }

  startRouter(handleRoute);
}

// ---------------------------------------------------------------------------
// 브라우저 이탈 (탭 닫기·새로고침·탭 숨김)
// ---------------------------------------------------------------------------
function installUnloadHandlers() {
  window.addEventListener('beforeunload', (ev) => {
    if (leaveGuard && leaveGuard.isDirty()) {
      leaveGuard.flush().catch(() => {});
      ev.preventDefault();
      ev.returnValue = ''; // 브라우저 기본 "나가시겠습니까?" 확인
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && leaveGuard && leaveGuard.isDirty()) {
      leaveGuard.flush().catch((e) => console.error('[leaveGuard]', e));
    }
  });
}

// ---------------------------------------------------------------------------
// 클릭재킹 방어 (SEC-F-03)
// ---------------------------------------------------------------------------
function isTopWindow() {
  try {
    return window.top === window.self;
  } catch {
    return false; // 비교조차 막히면 프레임 안으로 본다
  }
}

function renderFramed() {
  document.title = '새 창에서 열어 주세요 · AI Agent 전환 검토';
  const guard = document.getElementById('frame-guard');
  if (!guard) return;
  mount(
    guard,
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'brand' }, h('span', { class: 'brand__dot', 'aria-hidden': 'true' }), 'AI Agent 전환 검토'),
      h('h1', { class: 'card__title' }, '새 창에서 열어 주세요'),
      h('p', { class: 'card__lead' }, '보안을 위해 이 서비스는 다른 사이트 안(프레임)에서 열리지 않습니다.'),
      h('a', { class: 'btn btn--primary', href: window.location.href, target: '_blank', rel: 'noopener noreferrer' }, '새 창에서 열기'),
    ),
  );
  guard.hidden = false;
}

if (isTopWindow()) {
  document.documentElement.classList.add('is-top');
  installBanner();
  app.hidden = false;
  installUnloadHandlers();
  boot().catch((e) => {
    console.error('[boot]', e);
    renderFatal('화면을 여는 중 문제가 생겼습니다. 새로고침해 주세요.');
  });
} else {
  renderFramed();
}
