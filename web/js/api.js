// Supabase 호출 래퍼 — 화면은 이 파일의 함수만 통해 백엔드를 호출한다.
// 계약: _workspace/M1/01_planner_tasks.md "API 계약" 표 (#1, #2, #4, #5, #7, #8, #9, #10)
//       _workspace/M2/01_planner_tasks.md "API 계약" 표 (#14~#22) + "오류 토큰" 표
//       _workspace/M3a/01_planner_tasks.md "API 계약" 표 (#26~#33, #37) + "오류 토큰 → 화면 문구" 표
//       _workspace/M3b/01_planner_tasks.md "API 계약" 표 (#21', #43, #48 start, #49, #50) + "오류 토큰 → 화면 문구" 표
//       _workspace/M3b/01_planner_tasks.md "M3b-2 갱신" §8 (#21'', #48', #48-P, #48-D, #52', #53', #54) + 오류 토큰 추가분
//
// 제어문자(SEC-F-22, C25 (a)): 사용자 텍스트를 보내는 모든 RPC·Edge 호출은 보내기 직전에 text.js 의
// stripControlChars 를 적용한다(saveInput·createProject·signUp 이름·LLM 설정 이름·addDocument·approveAssessment).
//
// 반환 형태: 모든 함수는 { data, error } 를 돌려준다.
//   error = null | { code: string, message: string(한국어) }
//   원문 오류는 console.error 에만 남긴다.
//
// 비밀값 원칙(SEC-01): 이 파일이 쓰는 값은 Supabase URL 과 anon(publishable) 키뿐이다.
// 권한은 서버(RLS·트리거)가 강제한다. 화면 검증은 안내용이다.

import { stripControlChars, stripOrNull } from './text.js';

let client = null;

/**
 * supabase-js 클라이언트 생성. index.html 이 UMD 빌드(window.supabase)를 먼저 로드한다.
 * flowType 'pkce': 인증 리디렉트가 URL 해시(#access_token=...) 대신 ?code= 쿼리로 돌아오게 해
 * 해시 라우터와 충돌하지 않게 한다 (작업표 C8).
 * @param {{ url: string, anonKey: string }} cfg
 */
export function initClient({ url, anonKey }) {
  const lib = window.supabase;
  if (!lib || typeof lib.createClient !== 'function') {
    throw new Error('supabase-js 를 불러오지 못했습니다');
  }
  client = lib.createClient(url, anonKey, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return client;
}

function sb() {
  if (!client) throw new Error('initClient() 가 먼저 호출되어야 합니다');
  return client;
}

/** 클라이언트가 만들어졌는지 (설정 오류 화면에서는 false) */
export function hasClient() {
  return client !== null;
}

/** 앱 기준 주소 (GitHub Pages 하위 경로 배포도 고려해 origin + pathname 사용). */
export function appBaseUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

// ---------------------------------------------------------------------------
// 오류 정규화
// ---------------------------------------------------------------------------

const MSG = {
  network: '네트워크 연결을 확인한 뒤 다시 시도해 주세요',
  rate: '요청이 많습니다. 잠시 후 다시 시도해 주세요',
  unknown: '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요',
};

const CODE_MESSAGES = {
  user_already_exists: '이미 가입된 이메일입니다',
  email_exists: '이미 가입된 이메일입니다',
  weak_password: '비밀번호가 보안 기준을 충족하지 않습니다. 8자 이상으로 영문과 숫자를 섞어 입력해 주세요',
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다',
  email_not_confirmed: '메일 인증 후 로그인해 주세요',
  over_email_send_rate_limit: '잠시 후 다시 시도해 주세요',
  over_request_rate_limit: MSG.rate,
  over_sms_send_rate_limit: MSG.rate,
  same_password: '이전과 다른 비밀번호를 입력해 주세요',
  email_address_invalid: '올바른 이메일 주소를 입력해 주세요',
  validation_failed: '입력값을 확인해 주세요',
  signup_disabled: '현재 회원가입을 받지 않습니다. 관리자에게 문의하세요',
  session_not_found: '로그인 정보가 만료되었습니다. 다시 시도해 주세요',
  session_expired: '로그인 정보가 만료되었습니다. 다시 시도해 주세요',
  user_banned: '이용이 정지된 계정입니다. 관리자에게 문의하세요',
  PGRST116: '계정 정보를 찾을 수 없습니다. 관리자에게 문의하세요',
  42501: '권한이 없습니다',
};

function isNetworkError(raw) {
  if (!raw) return false;
  const name = raw.name || '';
  const msg = String(raw.message || '');
  return (
    name === 'AuthRetryableFetchError' ||
    /Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg) ||
    raw.status === 0
  );
}

/**
 * Supabase(Auth/PostgREST) 원문 오류 → { code, message(한국어) }
 * @param {any} raw
 * @param {string} context 오류가 난 호출 이름 (콘솔 기록·문맥별 문구용)
 * @param {Record<string,string>} [overrides] 이 호출에서만 쓰는 코드별 문구
 */
export function normalizeError(raw, context, overrides = {}) {
  if (!raw) return null;
  console.error(`[api:${context}]`, raw);

  if (isNetworkError(raw)) {
    return { code: 'network', message: overrides.network || MSG.network };
  }
  const code = String(raw.code ?? raw.error_code ?? '') || (raw.status ? `http_${raw.status}` : 'unknown');

  if (overrides[code]) return { code, message: overrides[code] };
  if (CODE_MESSAGES[code]) return { code, message: CODE_MESSAGES[code] };
  if (raw.status === 429) return { code: code || 'rate_limited', message: MSG.rate };
  if (raw.name === 'AuthSessionMissingError') {
    return { code: 'session_missing', message: overrides.session_missing || CODE_MESSAGES.session_not_found };
  }
  return { code, message: overrides.unknown || MSG.unknown };
}

async function guard(context, fn, overrides) {
  try {
    return await fn();
  } catch (e) {
    return { data: null, error: normalizeError(e, context, overrides) };
  }
}

// ---------------------------------------------------------------------------
// 세션
// ---------------------------------------------------------------------------

/**
 * 클라이언트 초기화 완료 대기(리디렉트 ?code= 교환 포함) 후 현재 세션을 돌려준다.
 * @returns {Promise<{ data: { session: object|null }, error: object|null, initError: object|null }>}
 */
export async function getSession() {
  return guard('getSession', async () => {
    const init = await sb().auth.initialize();
    const initError = init?.error ? normalizeError(init.error, 'initialize') : null;
    const { data, error } = await sb().auth.getSession();
    if (error) return { data: { session: null }, error: normalizeError(error, 'getSession'), initError };
    return { data: { session: data.session }, error: null, initError };
  });
}

/**
 * 인증 상태 이벤트 구독 (PASSWORD_RECOVERY, SIGNED_OUT 등).
 * @param {(event: string, session: object|null) => void} cb
 * @returns {() => void} 구독 해제
 */
export function onAuthChange(cb) {
  const { data } = sb().auth.onAuthStateChange((event, session) => {
    // 콜백 안에서 다른 supabase 호출을 await 하면 교착될 수 있어 다음 틱으로 넘긴다.
    setTimeout(() => cb(event, session), 0);
  });
  return () => data.subscription.unsubscribe();
}

// ---------------------------------------------------------------------------
// 계약 #1 departments select (active 만)
// ---------------------------------------------------------------------------

/** @returns {Promise<{ data: Array<{id: string, name: string}>|null, error: object|null }>} */
export async function listDepartments() {
  const overrides = { network: '부서 목록을 불러오지 못했습니다', unknown: '부서 목록을 불러오지 못했습니다' };
  return guard(
    'listDepartments',
    async () => {
      const { data, error } = await sb().from('departments').select('id,name').eq('active', true).order('name');
      if (error) return { data: null, error: normalizeError(error, 'listDepartments', overrides) };
      return { data: data ?? [], error: null };
    },
    overrides,
  );
}

// ---------------------------------------------------------------------------
// 계약 #2 가입
// ---------------------------------------------------------------------------

/**
 * @param {{ email: string, password: string, name: string, departmentId: string }} input
 * @returns {Promise<{ data: { user: object|null, session: object|null, needsEmailConfirm: boolean }|null, error: object|null }>}
 */
export async function signUp({ email, password, name, departmentId }) {
  // 트리거 검증 실패는 GoTrue 가 500 unexpected_failure 로 감싸 상세 사유가 오지 않는다 (계약 #2).
  const overrides = {
    unexpected_failure: '가입 정보(부서·이름·동의)를 확인해 주세요',
    http_500: '가입 정보(부서·이름·동의)를 확인해 주세요',
  };
  return guard(
    'signUp',
    async () => {
      const { data, error } = await sb().auth.signUp({
        email,
        password,
        options: {
          data: { name: stripControlChars(name), department_id: departmentId, consent: true },
          emailRedirectTo: appBaseUrl(),
        },
      });
      if (error) return { data: null, error: normalizeError(error, 'signUp', overrides) };
      return {
        data: { user: data.user, session: data.session, needsEmailConfirm: !data.session },
        error: null,
      };
    },
    overrides,
  );
}

// ---------------------------------------------------------------------------
// 계약 #4 로그인 (+ #7 record_login)
// ---------------------------------------------------------------------------

/**
 * @param {{ email: string, password: string }} input
 * @returns {Promise<{ data: { session: object, user: object }|null, error: object|null }>}
 */
export async function signIn({ email, password }) {
  return guard('signIn', async () => {
    const { data, error } = await sb().auth.signInWithPassword({ email, password });
    if (error) return { data: null, error: normalizeError(error, 'signIn') };
    await recordLogin();
    return { data: { session: data.session, user: data.user }, error: null };
  });
}

/** 계약 #7 — 로그인 직후 1회. 실패해도 로그인 흐름은 계속하고 콘솔에만 남긴다. */
export async function recordLogin() {
  try {
    const { error } = await sb().rpc('record_login');
    if (error) console.error('[api:record_login]', error);
  } catch (e) {
    console.error('[api:record_login]', e);
  }
  return { data: null, error: null };
}

// ---------------------------------------------------------------------------
// 계약 #5 본인 프로필
// ---------------------------------------------------------------------------

/**
 * @param {string} uid auth.users.id
 * @returns {Promise<{ data: { user_id: string, name: string, email: string, role: 'user'|'admin',
 *   status: 'pending'|'active'|'suspended', consent_at: string, department: {id: string, name: string}|null }|null,
 *   error: object|null }>}
 */
export async function getMyProfile(uid) {
  return guard('getMyProfile', async () => {
    const { data, error } = await sb()
      .from('profiles')
      .select('user_id,name,email,role,status,consent_at,department:departments(id,name)')
      .eq('user_id', uid)
      .single();
    if (error) return { data: null, error: normalizeError(error, 'getMyProfile') };
    return { data, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #8 로그아웃
// ---------------------------------------------------------------------------

/** 오류는 무시한다 (계약 #8). 서버 세션 무효화가 실패해도 로컬 세션은 지운다. */
export async function signOut() {
  try {
    const { error } = await sb().auth.signOut();
    if (error) {
      console.error('[api:signOut]', error);
      await sb().auth.signOut({ scope: 'local' });
    }
  } catch (e) {
    console.error('[api:signOut]', e);
  }
  return { data: null, error: null };
}

// ---------------------------------------------------------------------------
// 계약 #9 비밀번호 재설정 요청, #10 새 비밀번호
// ---------------------------------------------------------------------------

/**
 * 존재 여부와 무관하게 같은 안내를 보여 주도록 성공/실패만 돌려준다.
 * @param {string} email
 */
export async function requestPasswordReset(email) {
  return guard('requestPasswordReset', async () => {
    const { error } = await sb().auth.resetPasswordForEmail(email, {
      redirectTo: `${appBaseUrl()}#/reset`,
    });
    if (error) return { data: null, error: normalizeError(error, 'requestPasswordReset') };
    return { data: {}, error: null };
  });
}

/**
 * PASSWORD_RECOVERY 세션에서 새 비밀번호 설정.
 * @param {string} password
 */
export async function updatePassword(password) {
  const overrides = {
    session_missing: '재설정 링크가 만료되었거나 올바르지 않습니다. 재설정 메일을 다시 요청해 주세요',
    session_not_found: '재설정 링크가 만료되었거나 올바르지 않습니다. 재설정 메일을 다시 요청해 주세요',
  };
  return guard(
    'updatePassword',
    async () => {
      const { data, error } = await sb().auth.updateUser({ password });
      if (error) return { data: null, error: normalizeError(error, 'updatePassword', overrides) };
      return { data: { user: data.user }, error: null };
    },
    overrides,
  );
}

// ===========================================================================
// M2 — 작업·단계 (계약 #14~#22)
// ===========================================================================
//
// RPC 오류 형식(계약 공통 규칙): code = SQLSTATE, message = 기계용 토큰(예: 'stage_locked').
// 1) message 토큰이 아래 표에 있으면 그 문구, 2) 없으면 SQLSTATE 로 문구를 고른다.
// 화면은 error.code(토큰 또는 SQLSTATE)로 분기할 수 있다. HTTP 상태로는 분기하지 않는다.

/** 계약 "오류 토큰 → 화면 문구" 표 */
export const TOKEN_MESSAGES = {
  not_found: '작업을 찾을 수 없습니다',
  forbidden: '권한이 없습니다',
  invalid_payload: '입력 형식이 올바르지 않습니다. 새로고침 후 다시 시도해 주세요',
  payload_too_long: '입력이 너무 깁니다 (문제점 20,000자, 개선 희망 사항 5,000자 이하)',
  invalid_task_name: '업무명은 1~200자로 입력해 주세요',
  project_deleted: '삭제된 작업입니다',
  invalid_stage: '이 단계는 승인 대상이 아닙니다',
  not_latest: '최신 결과만 승인할 수 있습니다. 새로고침해 주세요',
  stale: '앞 단계가 바뀌어 다시 실행해야 합니다',
  stage_locked: '앞 단계 승인 후 진행할 수 있습니다',
  // M3a 계약 #37 — 작업 생성·복제 상한 (SEC-F-12)
  project_limit_reached: '작업은 최대 200개까지 만들 수 있습니다. 쓰지 않는 작업을 삭제해 주세요',
  project_rate_limited: '작업을 너무 빠르게 만들고 있습니다. 1분 뒤 다시 시도해 주세요',
  // M3b "오류 토큰 → 화면 문구" 표 중 RPC(PostgREST)로 오는 토큰
  stale_input: '앞 단계가 바뀌었습니다. 새로고침해 주세요',
  run_in_progress: '이미 실행 중입니다. 진행 상황은 실행 로그에서 확인해 주세요',
  pii_unmasked: '개인정보 보호 검사에 걸려 전송을 중단했습니다',
  document_limit: '참고문서는 5개까지 추가할 수 있습니다',
  document_total_limit: '참고문서는 합계 100,000자까지 추가할 수 있습니다',
  document_too_long: '문서 하나가 너무 깁니다',
  invalid_text: '읽을 수 없는 문자가 있습니다. 텍스트를 붙여 넣어 주세요',
  reason_required: '등급·점수를 바꾸면 조정 사유(10자 이상)를 입력해야 합니다',
  // M3b-2 §8 추가분
  empty_text: '문서에서 텍스트를 찾지 못했습니다. 스캔·암호화 문서라면 텍스트를 붙여 넣어 주세요',
  payload_too_large: '문서가 너무 큽니다(10만 자까지)',
  invalid_document: '지원하지 않는 형식이거나 파일 이름이 올바르지 않습니다',
  invalid_adjustment: '조정한 점수 형식이 올바르지 않습니다',
  // backend D27 (승인 ②)
  already_approved: '이미 승인된 판정은 조정할 수 없습니다. 새로고침해 주세요',
  reason_too_long: '조정 사유는 1,000자 이하로 입력해 주세요',
};

/** 토큰이 없을 때 SQLSTATE → 토큰 */
const SQLSTATE_TOKEN = {
  P0002: 'not_found',
  42501: 'forbidden',
  23514: 'invalid_task_name', // projects.task_name check 위반 (계약 #15)
  22023: 'invalid_payload',
  55000: 'project_deleted',
};

/** 입력 길이 제한 (계약 #15·#21, 작업표 C5) */
export const LIMITS = { taskName: 200, problem: 20000, goal: 5000 };

/** 계약 #14·#15·#16 select 열 */
const PROJECT_COLS = 'id,task_name,status,grade,created_at,updated_at';
/** 계약 #20 select 열 */
const ARTIFACT_COLS = 'id,project_id,stage,version,payload,approved_by,approved_at,created_at,updated_at';

/**
 * PostgREST/RPC 오류 → { code, message }. 토큰 우선, 그다음 SQLSTATE, 그다음 M1 공통 규칙.
 * @param {any} raw
 * @param {string} context
 * @param {Record<string,string>} [overrides] 토큰/코드별 문구 덮어쓰기
 */
export function normalizeDbError(raw, context, overrides = {}) {
  if (!raw) return null;
  const token = String(raw.message ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(TOKEN_MESSAGES, token)) {
    console.error(`[api:${context}]`, raw);
    return { code: token, message: overrides[token] || TOKEN_MESSAGES[token] };
  }
  const sqlstate = String(raw.code ?? '');
  const mapped = SQLSTATE_TOKEN[sqlstate];
  if (mapped) {
    console.error(`[api:${context}]`, raw);
    return { code: mapped, message: overrides[mapped] || TOKEN_MESSAGES[mapped] };
  }
  return normalizeError(raw, context, overrides);
}

async function guardDb(context, fn, overrides) {
  try {
    return await fn();
  } catch (e) {
    return { data: null, error: normalizeDbError(e, context, overrides) };
  }
}

/** RPC 가 행 하나를 돌려줄 때 (단일 composite 또는 setof 1행 모두 허용) */
function oneRow(data) {
  if (Array.isArray(data)) return data[0] ?? null;
  return data ?? null;
}

const NOT_FOUND = { code: 'not_found', message: TOKEN_MESSAGES.not_found };

// ---------------------------------------------------------------------------
// 계약 #14 내 작업 목록
// ---------------------------------------------------------------------------

/**
 * @returns {Promise<{ data: Array<{ id: string, task_name: string, status: 'draft'|'analyzed'|'judged'|'prd_final'|'closed',
 *   grade: null|'A'|'B'|'C'|'D'|'HOLD', created_at: string, updated_at: string }>|null, error: object|null }>}
 */
export async function listProjects() {
  const overrides = { unknown: '작업 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요' };
  return guardDb(
    'listProjects',
    async () => {
      const { data, error } = await sb()
        .from('projects')
        .select(PROJECT_COLS)
        .is('deleted_at', null)
        .order('updated_at', { ascending: false });
      if (error) return { data: null, error: normalizeDbError(error, 'listProjects', overrides) };
      return { data: data ?? [], error: null };
    },
    overrides,
  );
}

// ---------------------------------------------------------------------------
// 계약 #15 작업 생성
// ---------------------------------------------------------------------------

/** @param {string} taskName 1~200자 (화면 검사 후 호출, 서버 check 가 최종) */
export async function createProject(taskName) {
  return guardDb('createProject', async () => {
    const { data, error } = await sb().from('projects').insert({ task_name: stripControlChars(taskName) }).select(PROJECT_COLS).single();
    if (error) return { data: null, error: normalizeDbError(error, 'createProject') };
    return { data, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #16 작업 한 건 (없음·타인·삭제 → data null)
// ---------------------------------------------------------------------------

/** @param {string} id */
export async function getProject(id) {
  return guardDb('getProject', async () => {
    const { data, error } = await sb()
      .from('projects')
      .select(PROJECT_COLS)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) {
      // uuid 형식 오류(22P02)도 "없음"으로 다룬다.
      if (String(error.code) === '22P02') return { data: null, error: null };
      return { data: null, error: normalizeDbError(error, 'getProject') };
    }
    return { data: data ?? null, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #17 소프트 삭제 (서버 트리거가 deleted_at = now() 로 덮어쓰고 감사 기록)
// ---------------------------------------------------------------------------

/** @param {string} id */
export async function deleteProject(id) {
  return guardDb('deleteProject', async () => {
    const { data, error } = await sb()
      .from('projects')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id)
      .is('deleted_at', null)
      .select('id');
    if (error) return { data: null, error: normalizeDbError(error, 'deleteProject') };
    if (!Array.isArray(data) || data.length === 0) return { data: null, error: NOT_FOUND };
    return { data: { id: data[0].id }, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #18 복제
// ---------------------------------------------------------------------------

/** @param {string} id 원본 작업 id @returns 새 projects 행 */
export async function duplicateProject(id) {
  return guardDb('duplicateProject', async () => {
    const { data, error } = await sb().rpc('duplicate_project', { p_project_id: id });
    if (error) return { data: null, error: normalizeDbError(error, 'duplicateProject') };
    const row = oneRow(data);
    if (!row) return { data: null, error: { code: 'unknown', message: MSG.unknown } };
    return { data: row, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #19 단계 상태
// ---------------------------------------------------------------------------

const STATES = new Set(['done', 'current', 'locked', 'stale']);

/**
 * @param {string} id
 * @returns {Promise<{ data: Array<{ step: number, stage: string|null, state: 'done'|'current'|'locked'|'stale',
 *   lock_reason: string|null, artifact_id: string|null, version: number|null, approved_at: string|null }>|null, error: object|null }>}
 */
export async function getStepStates(id) {
  return guardDb('getStepStates', async () => {
    const { data, error } = await sb().rpc('project_step_states', { p_project_id: id });
    if (error) return { data: null, error: normalizeDbError(error, 'getStepStates') };
    const rows = (Array.isArray(data) ? data : [])
      .map((r) => ({ ...r, step: Number(r.step) }))
      .sort((a, b) => a.step - b.step);
    const valid = rows.length === 5 && rows.every((r, i) => r.step === i + 1 && STATES.has(r.state));
    if (!valid) {
      console.error('[api:getStepStates] 계약 #19 형태가 아님', data);
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    return { data: rows, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #20 단계 결과 최신 1건
// ---------------------------------------------------------------------------

/**
 * @param {string} projectId
 * @param {'input'|'analysis'|'assessment'|'prd'} stage
 * @returns {Promise<{ data: { id: string, project_id: string, stage: string, version: number, payload: any,
 *   approved_by: string|null, approved_at: string|null, created_at: string, updated_at: string }|null, error: object|null }>}
 */
export async function getLatestArtifact(projectId, stage) {
  return guardDb('getLatestArtifact', async () => {
    const { data, error } = await sb()
      .from('artifacts')
      .select(ARTIFACT_COLS)
      .eq('project_id', projectId)
      .eq('stage', stage)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return { data: null, error: normalizeDbError(error, 'getLatestArtifact') };
    return { data: data ?? null, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #21 STEP 1 입력 저장
// ---------------------------------------------------------------------------

/** 계약 #21' answers 한도 (M3b T3: 10개, 답 2,000자) */
export const ANSWER_LIMITS = { count: 10, answer: 2000 };

/**
 * answers 를 계약 형태 [{question_id, question, answer}] 로 맞춘다(문자열만, 다른 키 버림).
 * 개수·길이 검사는 화면이 먼저 하고 서버(22023 invalid_payload)가 최종이다. 여기서는 자르지 않는다.
 * @param {any} answers
 */
function toAnswers(answers) {
  if (!Array.isArray(answers)) return [];
  return answers.map((a) => ({
    question_id: stripControlChars(a?.question_id),
    question: stripControlChars(a?.question),
    answer: stripControlChars(a?.answer),
  }));
}

/**
 * @param {{ projectId: string, taskName: string|null, problem: string, goal: string|null,
 *   answers?: Array<{ question_id: string, question: string, answer: string }> }} input
 *   taskName: 바뀐 경우에만 문자열, 아니면 null
 *   answers (M3b 계약 #21'): 넘기면 payload.answers 로 저장, 생략(undefined)하면 payload 에 answers 키를 넣지 않는다(M2 와 같은 요청).
 *     save_input 은 매번 새 version 을 만들므로, 기존 답변을 유지하려면 호출하는 쪽이 이전 input.payload.answers 를 다시 넘겨야 한다.
 *   doc_ids (M3b-2 계약 #21'', C27): 보내지 않는다. 서버가 직전 input 의 doc_ids 를 승계하고,
 *     문서 연결은 addDocument·deleteDocument 만 바꾼다(STEP 1 자동 저장이 문서 연결을 지우지 않게).
 *   제어문자(SEC-F-22): taskName·problem·goal·answers 는 보내기 직전에 stripControlChars 를 지난다.
 * @returns 저장된 input artifacts 행(#20 형태)
 */
export async function saveInput({ projectId, taskName, problem, goal, answers }) {
  return guardDb('saveInput', async () => {
    const payload = { problem: stripControlChars(problem), goal: stripOrNull(goal) };
    if (answers !== undefined && answers !== null) payload.answers = toAnswers(answers);
    const { data, error } = await sb().rpc('save_input', {
      p_project_id: projectId,
      p_task_name: stripOrNull(taskName),
      p_payload: payload,
    });
    if (error) return { data: null, error: normalizeDbError(error, 'saveInput') };
    return { data: oneRow(data), error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #22 승인 (M2 화면은 STEP 2 승인 ① 만 호출)
// ---------------------------------------------------------------------------

/** @param {string} artifactId @returns 승인된 artifacts 행 */
export async function approveArtifact(artifactId) {
  return guardDb('approveArtifact', async () => {
    const { data, error } = await sb().rpc('approve_artifact', { p_artifact_id: artifactId });
    if (error) return { data: null, error: normalizeDbError(error, 'approveArtifact') };
    return { data: oneRow(data), error: null };
  });
}

// ===========================================================================
// M3a — 관리자 LLM 설정 (계약 #26~#31), 무료 티어 공지 (#32), 연결 테스트 (#33)
// ===========================================================================
//
// 키 원문 원칙 (SEC-01, LLM-03)
// - API Key 는 createLlmSetting / rotateLlmKey 의 인자로만 들어와 그 호출의 rpc 인자로만 쓰인다.
//   모듈 변수·반환값·오류 객체·콘솔에 남기지 않는다.
// - 이 두 함수의 오류는 원문 객체를 콘솔에 찍지 않고 code 와 (키를 지운) message 만 남긴다.
// - 응답은 계약 #26 열만 골라서(화이트리스트) 돌려준다. key_secret_id·key_hint 같은 칸이 응답에 섞여 와도 화면으로 넘기지 않는다.

/** 계약 "오류 토큰 → 화면 문구" 표 (M3a 추가분) */
export const LLM_TOKEN_MESSAGES = {
  invalid_name: '설정 이름은 1~100자로 입력해 주세요',
  duplicate_name: '같은 이름의 설정이 이미 있습니다',
  invalid_provider: '지원하지 않는 Provider입니다',
  invalid_model: '모델 이름 형식이 올바르지 않습니다 (영문·숫자·점·밑줄·하이픈)',
  invalid_stage_models: '단계별 모델 형식이 올바르지 않습니다',
  invalid_tier: '티어는 무료 또는 유료만 선택할 수 있습니다',
  invalid_limit: '호출 한도 값을 확인해 주세요 (사용자별 일일 한도는 일일 한도 이하)',
  invalid_api_key_format: 'API Key 형식이 올바르지 않습니다 (공백 없이 20자 이상)',
  no_key: 'API Key가 없는 설정은 활성으로 지정할 수 없습니다',
  setting_active: '활성 설정은 삭제할 수 없습니다. 다른 설정을 먼저 활성으로 지정해 주세요',
  invalid_key: 'API Key가 올바르지 않습니다. 키를 교체한 뒤 다시 시험해 주세요',
  model_not_found: '모델을 찾을 수 없습니다. 모델 이름을 확인해 주세요',
  rate_limited: 'LLM 제공사의 호출 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요',
  provider_error: 'LLM 제공사에 연결하지 못했습니다 (응답 없음·시간 초과)',
  network: 'LLM 제공사에 연결하지 못했습니다 (응답 없음·시간 초과)',
  timeout: 'LLM 제공사에 연결하지 못했습니다 (응답 없음·시간 초과)',
  provider_not_implemented: '이 Provider는 아직 준비 중입니다',
  test_throttled: '같은 설정은 10초에 한 번만 시험할 수 있습니다',
  test_daily_limit: '오늘 연결 테스트 횟수를 모두 썼습니다', // M3b 표 추가분 (SEC-F-17 연결 테스트 한도)
  unauthorized: '다시 로그인해 주세요',
  // 아래는 표에 없는 공통 토큰의 LLM 설정 화면용 문구
  forbidden: '관리자만 사용할 수 있습니다',
  not_found: '설정을 찾을 수 없습니다. 새로고침해 주세요',
  bad_request: '요청 형식이 올바르지 않습니다. 새로고침 후 다시 시도해 주세요',
  method_not_allowed: '요청 형식이 올바르지 않습니다. 새로고침 후 다시 시도해 주세요',
  internal: '서버에서 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요',
};

/** 토큰이 없을 때 SQLSTATE → 토큰 (LLM 설정 RPC 전용) */
const LLM_SQLSTATE_TOKEN = {
  P0002: 'not_found',
  42501: 'forbidden',
  23505: 'duplicate_name',
};

/** test_throttled 문구 ({retry_after}초 뒤) */
export function throttledMessage(retryAfter) {
  const sec = Number(retryAfter);
  const base = LLM_TOKEN_MESSAGES.test_throttled;
  return Number.isFinite(sec) && sec > 0 ? `${base} (${Math.ceil(sec)}초 뒤)` : base;
}

/** 연결 테스트 오류 코드(#33 error_code, last_test_error) → 화면 문구. 모르는 값은 원문을 보이지 않는다. */
export function llmErrorMessage(code) {
  const key = String(code ?? '');
  if (Object.prototype.hasOwnProperty.call(LLM_TOKEN_MESSAGES, key)) return LLM_TOKEN_MESSAGES[key];
  return '연결 테스트에 실패했습니다 (알 수 없는 오류)';
}

/** 문자열에서 비밀값 원문을 지운다(로그 방어용). */
function scrub(text, secret) {
  const s = String(text ?? '');
  if (!secret || typeof secret !== 'string' || secret.length < 4) return s;
  return s.split(secret).join('[REDACTED]');
}

/**
 * LLM 설정 RPC 오류 → { code, message }.
 * @param {any} raw supabase-js 오류
 * @param {string} context
 * @param {string} [secret] 이 호출에 쓴 API Key — 있으면 원문 오류 객체를 콘솔에 찍지 않는다
 */
function normalizeLlmError(raw, context, secret) {
  if (!raw) return null;
  if (secret) {
    // 키가 인자로 들어간 호출: code 와 키를 지운 message 만 남긴다 (details·hint 등은 찍지 않음).
    console.error(`[api:${context}]`, { code: String(raw.code ?? ''), message: scrub(raw.message, secret).slice(0, 200) });
  } else {
    console.error(`[api:${context}]`, raw);
  }
  if (isNetworkError(raw)) return { code: 'network_error', message: MSG.network };
  const token = String(raw.message ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(LLM_TOKEN_MESSAGES, token)) {
    return { code: token, message: LLM_TOKEN_MESSAGES[token] };
  }
  const mapped = LLM_SQLSTATE_TOKEN[String(raw.code ?? '')];
  if (mapped) return { code: mapped, message: LLM_TOKEN_MESSAGES[mapped] };
  if (raw.status === 429) return { code: 'rate', message: MSG.rate };
  return { code: String(raw.code ?? '') || 'unknown', message: MSG.unknown };
}

/** 계약 #26 행 열 (화면으로 넘기는 칸은 이것뿐) */
const LLM_SETTING_COLS = [
  'id',
  'name',
  'provider',
  'model',
  'stage_models',
  'tier',
  'key_masked',
  'rpm',
  'daily_limit',
  'per_user_daily_limit',
  'is_active',
  'last_test_at',
  'last_test_ok',
  'last_test_latency_ms',
  'last_test_error',
  'updated_by',
  'updated_by_name',
  'created_at',
  'updated_at',
];

const KEY_MASKED_RE = /^•{4}[^\s]{0,4}$/;

/** 계약 #26 행만 골라 낸다. key_masked 가 '••••' + 끝 4자리 형식이 아니면 '••••' 로만 보인다. */
function pickLlmSetting(row) {
  if (!row || typeof row !== 'object') return null;
  const out = {};
  for (const col of LLM_SETTING_COLS) out[col] = row[col] ?? null;
  out.stage_models = out.stage_models && typeof out.stage_models === 'object' && !Array.isArray(out.stage_models) ? out.stage_models : {};
  if (!KEY_MASKED_RE.test(String(out.key_masked ?? ''))) out.key_masked = '••••';
  out.is_active = out.is_active === true;
  return out;
}

async function guardLlm(context, fn) {
  try {
    return await fn();
  } catch (e) {
    return { data: null, error: normalizeLlmError(e, context) };
  }
}

// ---------------------------------------------------------------------------
// 계약 #26 목록
// ---------------------------------------------------------------------------

/** @returns {Promise<{ data: Array<object>|null, error: object|null }>} 활성 먼저, 그다음 updated_at desc (서버 정렬) */
export async function listLlmSettings() {
  return guardLlm('listLlmSettings', async () => {
    const { data, error } = await sb().rpc('admin_list_llm_settings');
    if (error) return { data: null, error: normalizeLlmError(error, 'listLlmSettings') };
    const rows = (Array.isArray(data) ? data : data ? [data] : []).map(pickLlmSetting).filter(Boolean);
    return { data: rows, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #27 생성 (API Key 는 여기서만 받는다)
// ---------------------------------------------------------------------------

/**
 * @param {{ name: string, provider: string, model: string, stageModels: Record<string,string>, tier: 'free'|'paid',
 *   rpm: number, dailyLimit: number, perUserDailyLimit: number, apiKey: string }} input
 * @returns 계약 #26 행 1개
 */
export async function createLlmSetting(input) {
  const context = 'createLlmSetting';
  try {
    const { data, error } = await sb().rpc('admin_create_llm_setting', {
      p_name: stripControlChars(input.name),
      p_provider: input.provider,
      p_model: input.model,
      p_stage_models: input.stageModels ?? {},
      p_tier: input.tier,
      p_rpm: input.rpm,
      p_daily_limit: input.dailyLimit,
      p_per_user_daily_limit: input.perUserDailyLimit,
      p_api_key: input.apiKey,
    });
    if (error) return { data: null, error: normalizeLlmError(error, context, input.apiKey) };
    return { data: pickLlmSetting(oneRow(data)), error: null };
  } catch (e) {
    return { data: null, error: normalizeLlmError(e, context, input.apiKey) };
  }
}

// ---------------------------------------------------------------------------
// 계약 #28 수정 (provider·키 없음)
// ---------------------------------------------------------------------------

/**
 * @param {{ id: string, name: string, model: string, stageModels: Record<string,string>, tier: 'free'|'paid',
 *   rpm: number, dailyLimit: number, perUserDailyLimit: number }} input
 */
export async function updateLlmSetting(input) {
  return guardLlm('updateLlmSetting', async () => {
    const { data, error } = await sb().rpc('admin_update_llm_setting', {
      p_id: input.id,
      p_name: stripControlChars(input.name),
      p_model: input.model,
      p_stage_models: input.stageModels ?? {},
      p_tier: input.tier,
      p_rpm: input.rpm,
      p_daily_limit: input.dailyLimit,
      p_per_user_daily_limit: input.perUserDailyLimit,
    });
    if (error) return { data: null, error: normalizeLlmError(error, 'updateLlmSetting') };
    return { data: pickLlmSetting(oneRow(data)), error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #29 키 교체
// ---------------------------------------------------------------------------

/** @param {string} id @param {string} apiKey 새 키 (이 호출의 인자로만 쓴다) */
export async function rotateLlmKey(id, apiKey) {
  const context = 'rotateLlmKey';
  try {
    const { data, error } = await sb().rpc('admin_rotate_llm_key', { p_id: id, p_api_key: apiKey });
    if (error) return { data: null, error: normalizeLlmError(error, context, apiKey) };
    return { data: pickLlmSetting(oneRow(data)), error: null };
  } catch (e) {
    return { data: null, error: normalizeLlmError(e, context, apiKey) };
  }
}

// ---------------------------------------------------------------------------
// 계약 #30 활성 지정, #31 삭제
// ---------------------------------------------------------------------------

/** @param {string} id */
export async function activateLlmSetting(id) {
  return guardLlm('activateLlmSetting', async () => {
    const { data, error } = await sb().rpc('admin_activate_llm_setting', { p_id: id });
    if (error) return { data: null, error: normalizeLlmError(error, 'activateLlmSetting') };
    return { data: pickLlmSetting(oneRow(data)), error: null };
  });
}

/** @param {string} id @returns {{ id: string }} */
export async function deleteLlmSetting(id) {
  return guardLlm('deleteLlmSetting', async () => {
    const { data, error } = await sb().rpc('admin_delete_llm_setting', { p_id: id });
    if (error) return { data: null, error: normalizeLlmError(error, 'deleteLlmSetting') };
    const row = oneRow(data);
    return { data: { id: row?.id ?? id }, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #32 무료 티어 공지 (anon·authenticated)
// ---------------------------------------------------------------------------

/**
 * @returns {Promise<{ data: { active: boolean, tier: 'free'|'paid'|null }|null, error: object|null }>}
 *   형태가 계약과 다르면 오류로 돌려준다 → 화면은 배너를 표시한다(fail-safe, C6).
 */
export async function getLlmNotice() {
  return guardLlm('getLlmNotice', async () => {
    const { data, error } = await sb().rpc('get_llm_notice');
    if (error) return { data: null, error: normalizeLlmError(error, 'getLlmNotice') };
    const row = oneRow(data);
    const active = row?.active;
    const tier = row?.tier ?? null;
    if (typeof active !== 'boolean' || !(tier === null || tier === 'free' || tier === 'paid') || (active && tier === null)) {
      console.error('[api:getLlmNotice] 계약 #32 형태가 아님', data);
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    return { data: { active, tier: active ? tier : null }, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #33 연결 테스트 (Edge Function llm-proxy, action 'test')
// ---------------------------------------------------------------------------

/**
 * @param {string} settingId
 * @returns {Promise<{ data: { ok: boolean, provider?: string, model?: string, latency_ms: number|null, error_code?: string, message?: string }|null,
 *   error: { code: string, message: string, retryAfter?: number }|null }>}
 *   - 200 { ok:true }        → data.ok = true
 *   - 200 { ok:false, ... }  → data.ok = false, data.message = 오류 코드 문구 (Provider 쪽 실패)
 *   - 4xx/5xx { error }      → error.code = 토큰 (test_throttled 면 retryAfter 초)
 */
export async function testLlmConnection(settingId) {
  const context = 'testLlmConnection';
  try {
    const { data, error } = await sb().functions.invoke('llm-proxy', { body: { action: 'test', setting_id: settingId } });
    if (error) return { data: null, error: await normalizeFunctionError(error, context) };
    if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
      console.error(`[api:${context}] 계약 #33 형태가 아님`);
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    const latency = Number.isFinite(Number(data.latency_ms)) ? Math.round(Number(data.latency_ms)) : null;
    if (data.ok) {
      return { data: { ok: true, provider: String(data.provider ?? ''), model: String(data.model ?? ''), latency_ms: latency }, error: null };
    }
    const code = String(data.error_code ?? 'unknown');
    return { data: { ok: false, error_code: code, latency_ms: latency, message: llmErrorMessage(code) }, error: null };
  } catch (e) {
    return { data: null, error: normalizeLlmError(e, context) };
  }
}

/** functions-js 오류(FunctionsHttpError / FunctionsRelayError / FunctionsFetchError) → { code, message } */
async function normalizeFunctionError(err, context) {
  const name = String(err?.name ?? '');
  if (name === 'FunctionsFetchError') {
    console.error(`[api:${context}]`, name);
    return { code: 'network_error', message: MSG.network };
  }
  const res = err?.context;
  let status = 0;
  let token = '';
  let retryAfter = null;
  if (res && typeof res.status === 'number') {
    status = res.status;
    try {
      const body = await res.clone().json();
      token = typeof body?.error === 'string' ? body.error : '';
      if (body?.retry_after !== undefined) retryAfter = Number(body.retry_after);
    } catch {
      /* 본문이 JSON 이 아님 — 상태 코드로만 판단 */
    }
    if (retryAfter === null) {
      const h = Number(res.headers?.get?.('Retry-After'));
      if (Number.isFinite(h) && h > 0) retryAfter = h;
    }
  }
  // 본문 원문은 찍지 않는다(계약상 { error } 뿐이지만 방어). 토큰·상태만 남긴다.
  console.error(`[api:${context}]`, { name, status, token });

  if (token === 'test_throttled') {
    return { code: 'test_throttled', message: throttledMessage(retryAfter), retryAfter: Number.isFinite(retryAfter) ? retryAfter : null };
  }
  if (Object.prototype.hasOwnProperty.call(LLM_TOKEN_MESSAGES, token)) {
    return { code: token, message: LLM_TOKEN_MESSAGES[token] };
  }
  if (status === 401) return { code: 'unauthorized', message: LLM_TOKEN_MESSAGES.unauthorized };
  if (status === 403) return { code: 'forbidden', message: LLM_TOKEN_MESSAGES.forbidden };
  if (status === 404) return { code: 'function_not_found', message: '연결 테스트 기능을 찾을 수 없습니다. Edge Function 배포 상태를 확인해 주세요' };
  if (status === 429) return { code: 'test_throttled', message: throttledMessage(retryAfter), retryAfter };
  return { code: status ? `http_${status}` : 'unknown', message: '연결 테스트를 실행하지 못했습니다. 잠시 후 다시 시도해 주세요' };
}

// ===========================================================================
// M3b — 에이전트 실행 (계약 #43 cancel_run, #48 agent-run, #49 runs·run_logs, #50 get_my_llm_usage)
// ===========================================================================
//
// - 실행 시작은 Edge Function `agent-run` 만 호출한다. LLM 키·Provider 호출은 서버에만 있다(SEC-01).
// - runs·run_logs 는 RLS 로 본인 것만 보인다(타인 → []). 화면은 data null 을 "없음"으로 다룬다.
// - 오류 본문 원문·요청 본문은 콘솔에 찍지 않는다. 토큰·HTTP 상태만 남긴다.
// - run_logs.summary·payload, runs.error_message 는 LLM·사용자 입력 영향을 받는 텍스트다.
//   화면은 반드시 textContent(또는 render.js)로 넣는다(SEC-03). 이 파일은 값을 가공하지 않고 넘긴다.

/** 계약 #48 stage 값 */
export const RUN_STAGES = Object.freeze(['analyze', 'assess', 'prd']);
/** runs.status 중 종료 상태 — 폴링 중지 기준(계약 #49) */
export const RUN_TERMINAL = Object.freeze(['awaiting_approval', 'completed', 'failed', 'cancelled']);
/** 계약 #49 폴링 간격 */
export const RUN_POLL_MS = 2000;

/** 계약 #49 runs select 열 */
const RUN_COLS = 'id,stage,status,provider,model,prompt_version,iteration,tokens_in,tokens_out,error_code,error_message,started_at,ended_at';
/** 계약 #49 run_logs select 열 */
const RUN_LOG_COLS = 'seq,type,tool,summary,payload,latency_ms,tokens_in,tokens_out,created_at';

/** @param {string} status */
export function isRunTerminal(status) {
  return RUN_TERMINAL.includes(String(status));
}

/** reset_at(ISO) → "12월 15일 00:00" (Asia/Seoul). 읽을 수 없으면 null. */
export function formatResetAt(resetAt) {
  if (!resetAt) return null;
  const d = new Date(String(resetAt));
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 계약 #48 Edge 오류 토큰 → 화면 문구 (M3b "오류 토큰 → 화면 문구" 표). 문구에 서버 원문을 넣지 않는다. */
export const RUN_TOKEN_MESSAGES = {
  no_active_setting: 'LLM 설정이 준비되지 않았습니다. 관리자에게 문의해 주세요',
  run_in_progress: TOKEN_MESSAGES.run_in_progress,
  stage_locked: TOKEN_MESSAGES.stage_locked,
  stale_input: TOKEN_MESSAGES.stale_input,
  pii_unmasked: TOKEN_MESSAGES.pii_unmasked,
  bad_request: '요청 형식이 올바르지 않습니다. 새로고침 후 다시 시도해 주세요',
  unauthorized: '로그인 정보가 만료되었습니다. 다시 로그인해 주세요',
  forbidden: '권한이 없습니다',
  not_found: TOKEN_MESSAGES.not_found,
  project_deleted: TOKEN_MESSAGES.project_deleted,
  internal: '서버에서 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요',
};

/**
 * 한도 토큰 문구 (값을 끼워 넣는 것들). 숫자·시각만 넣고 서버 문자열은 넣지 않는다.
 * @param {'user_daily_limit'|'daily_limit'|'rate_limited'} token
 * @param {{ resetAt?: string|null, retryAfter?: number|null, limit?: number|null, used?: number|null }} info
 */
export function limitMessage(token, { resetAt = null, retryAfter = null, limit = null, used = null } = {}) {
  const when = formatResetAt(resetAt) ?? '내일 0시(한국 시간)';
  if (token === 'user_daily_limit') {
    const count = Number.isFinite(used) && Number.isFinite(limit) ? `(${used}/${limit}회)` : '';
    return `오늘 사용할 수 있는 실행 한도${count}를 모두 썼습니다. ${when} 이후 다시 시도해 주세요`;
  }
  if (token === 'daily_limit') return `서비스 전체 일일 호출 한도에 도달했습니다. ${when} 이후 다시 시도해 주세요`;
  const sec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : null;
  return sec ? `요청이 많아 잠시 대기 중입니다. ${sec}초 뒤 다시 시도해 주세요` : '요청이 많아 잠시 대기 중입니다. 잠시 뒤 다시 시도해 주세요';
}

/** runs.error_code → 화면 문구 (M3b 표). 표에 없는 코드는 null — 화면이 error_message(한국어, 서버 작성) 또는 기본 문구를 쓴다. */
const RUN_ERROR_CODE_MESSAGES = {
  model_not_found: '모델을 찾을 수 없어 3회 재시도 후 중단했습니다. 관리자에게 모델 설정 확인을 요청해 주세요',
  max_iterations: '실행이 제한(반복 6회·반복 정체·120초·토큰 예산)에 걸려 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요',
  loop_stall: '실행이 제한(반복 6회·반복 정체·120초·토큰 예산)에 걸려 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요',
  timeout: '실행이 제한(반복 6회·반복 정체·120초·토큰 예산)에 걸려 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요',
  token_budget: '실행이 제한(반복 6회·반복 정체·120초·토큰 예산)에 걸려 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요',
  invalid_output: 'AI 응답 형식이 올바르지 않아 중단했습니다(원문은 실행 로그에서 확인)',
  pii_unmasked: TOKEN_MESSAGES.pii_unmasked,
};

/**
 * 실패한 run 의 화면 문구. 표 → 서버 error_message(한국어 ≤200자) → 기본 문구 순.
 * 반환값은 textContent 로만 넣는다.
 * @param {{ status?: string, error_code?: string|null, error_message?: string|null }} run
 */
export function runErrorMessage(run) {
  if (!run) return null;
  if (run.status === 'cancelled') return '실행을 취소했습니다';
  const code = String(run.error_code ?? '');
  if (Object.prototype.hasOwnProperty.call(RUN_ERROR_CODE_MESSAGES, code)) return RUN_ERROR_CODE_MESSAGES[code];
  if (typeof run.error_message === 'string' && run.error_message.trim()) return run.error_message.trim().slice(0, 200);
  return run.status === 'failed' ? '실행이 실패했습니다. 실행 로그를 확인한 뒤 다시 시도해 주세요' : null;
}

/**
 * agent-run 오류(FunctionsHttpError / FunctionsRelayError / FunctionsFetchError) → 화면용 오류.
 * @param {any} err
 * @param {string} context
 * @param {Record<string,string>} [extraMessages] 이 동작에서만 쓰는 토큰 문구(먼저 찾는다). M3b-2 add_document·mask_preview 용
 * @returns {Promise<{ code: string, message: string, status: number, resetAt: string|null, retryAfter: number|null,
 *   limit: number|null, used: number|null }>}
 */
async function normalizeRunFunctionError(err, context, extraMessages = {}) {
  const name = String(err?.name ?? '');
  const base = { status: 0, resetAt: null, retryAfter: null, limit: null, used: null };
  if (name === 'FunctionsFetchError') {
    console.error(`[api:${context}]`, { name });
    return { ...base, code: 'network_error', message: MSG.network };
  }
  const res = err?.context;
  let status = 0;
  let token = '';
  const info = { resetAt: null, retryAfter: null, limit: null, used: null };
  if (res && typeof res.status === 'number') {
    status = res.status;
    try {
      const body = await res.clone().json();
      token = typeof body?.error === 'string' ? body.error : '';
      if (typeof body?.reset_at === 'string') info.resetAt = body.reset_at;
      info.retryAfter = finiteOrNull(body?.retry_after);
      info.limit = finiteOrNull(body?.limit);
      info.used = finiteOrNull(body?.used);
    } catch {
      /* 본문이 JSON 이 아님 — 상태 코드로만 판단 */
    }
    if (info.retryAfter === null) {
      const h = finiteOrNull(res.headers?.get?.('Retry-After'));
      if (h !== null && h > 0) info.retryAfter = h;
    }
  }
  // 본문 원문은 찍지 않는다. 토큰·상태만.
  console.error(`[api:${context}]`, { name, status, token });

  const out = { ...base, ...info, status };
  if (token === 'user_daily_limit' || token === 'daily_limit' || token === 'rate_limited') {
    return { ...out, code: token, message: limitMessage(token, info) };
  }
  if (token && Object.prototype.hasOwnProperty.call(extraMessages, token)) {
    return { ...out, code: token, message: extraMessages[token] };
  }
  if (Object.prototype.hasOwnProperty.call(RUN_TOKEN_MESSAGES, token)) {
    return { ...out, code: token, message: RUN_TOKEN_MESSAGES[token] };
  }
  if (status === 401) return { ...out, code: 'unauthorized', message: RUN_TOKEN_MESSAGES.unauthorized };
  if (status === 403) return { ...out, code: 'forbidden', message: RUN_TOKEN_MESSAGES.forbidden };
  if (status === 404) return { ...out, code: 'function_not_found', message: '에이전트 실행 기능을 찾을 수 없습니다. 관리자에게 문의해 주세요' };
  if (status === 429) return { ...out, code: 'rate_limited', message: limitMessage('rate_limited', info) };
  // 413: 게이트웨이·플랫폼이 본문 없이 거부할 수 있어 상태로도 판단한다(M3b-2 #48-D).
  if (status === 413) return { ...out, code: 'payload_too_large', message: extraMessages.payload_too_large || TOKEN_MESSAGES.payload_too_large };
  if (status === 503) return { ...out, code: 'no_active_setting', message: RUN_TOKEN_MESSAGES.no_active_setting };
  return { ...out, code: status ? `http_${status}` : 'unknown', message: MSG.unknown };
}

// ---------------------------------------------------------------------------
// 계약 #48 agent-run start
// ---------------------------------------------------------------------------

/**
 * 단계 실행 시작. 성공은 202 { run_id, status:'running', provider, model }.
 * @param {string} projectId
 * @param {'analyze'|'assess'|'prd'} stage
 * @returns {Promise<{ data: { run_id: string, status: string, provider: string, model: string }|null,
 *   error: { code: string, message: string, status: number, resetAt: string|null, retryAfter: number|null, limit: number|null, used: number|null }|null }>}
 *   429 는 error.code = user_daily_limit | daily_limit | rate_limited, 값은 error.resetAt·retryAfter·limit·used.
 */
export async function startRun(projectId, stage) {
  const context = 'startRun';
  if (!RUN_STAGES.includes(stage)) {
    return { data: null, error: { code: 'bad_request', message: RUN_TOKEN_MESSAGES.bad_request, status: 0, resetAt: null, retryAfter: null, limit: null, used: null } };
  }
  try {
    const { data, error } = await sb().functions.invoke('agent-run', { body: { action: 'start', project_id: projectId, stage } });
    if (error) return { data: null, error: await normalizeRunFunctionError(error, context) };
    if (!data || typeof data !== 'object' || typeof data.run_id !== 'string' || !data.run_id) {
      console.error(`[api:${context}] 계약 #48 형태가 아님`);
      return { data: null, error: { code: 'bad_response', message: MSG.unknown, status: 0, resetAt: null, retryAfter: null, limit: null, used: null } };
    }
    return {
      data: { run_id: data.run_id, status: String(data.status ?? 'running'), provider: String(data.provider ?? ''), model: String(data.model ?? '') },
      error: null,
    };
  } catch (e) {
    const n = normalizeError(e, context);
    return { data: null, error: { ...n, status: 0, resetAt: null, retryAfter: null, limit: null, used: null } };
  }
}

// ---------------------------------------------------------------------------
// 계약 #49 runs·run_logs 조회
// ---------------------------------------------------------------------------

const RUN_OVERRIDES = { not_found: '실행 기록을 찾을 수 없습니다', unknown: '실행 상태를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요' };

/**
 * 해당 작업·단계의 최신 run 1건 (없거나 타인 → data null).
 * @param {string} projectId
 * @param {'analyze'|'assess'|'prd'} stage
 */
export async function getLatestRun(projectId, stage) {
  return guardDb(
    'getLatestRun',
    async () => {
      const { data, error } = await sb()
        .from('runs')
        .select(RUN_COLS)
        .eq('project_id', projectId)
        .eq('stage', stage)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        if (String(error.code) === '22P02') return { data: null, error: null };
        return { data: null, error: normalizeDbError(error, 'getLatestRun', RUN_OVERRIDES) };
      }
      return { data: data ?? null, error: null };
    },
    RUN_OVERRIDES,
  );
}

/**
 * run 1건 (폴링용, 없거나 타인 → data null).
 * @param {string} runId
 */
export async function getRun(runId) {
  return guardDb(
    'getRun',
    async () => {
      const { data, error } = await sb().from('runs').select(RUN_COLS).eq('id', runId).maybeSingle();
      if (error) {
        if (String(error.code) === '22P02') return { data: null, error: null };
        return { data: null, error: normalizeDbError(error, 'getRun', RUN_OVERRIDES) };
      }
      return { data: data ?? null, error: null };
    },
    RUN_OVERRIDES,
  );
}

/**
 * afterSeq 보다 큰 seq 의 로그를 seq 오름차순으로 (타인 → []).
 * @param {string} runId
 * @param {number} [afterSeq] 지금까지 받은 마지막 seq. 처음이면 생략(-1, seq 가 0부터여도 전부 받음)
 * @returns {Promise<{ data: Array<{ seq: number, type: 'plan'|'tool_call'|'observe'|'error'|'approval', tool: string|null,
 *   summary: string, payload: any, latency_ms: number|null, tokens_in: number|null, tokens_out: number|null, created_at: string }>|null, error: object|null }>}
 */
export async function listRunLogs(runId, afterSeq = -1) {
  const overrides = { unknown: '실행 로그를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요' };
  const after = Number.isFinite(Number(afterSeq)) ? Math.trunc(Number(afterSeq)) : -1;
  return guardDb(
    'listRunLogs',
    async () => {
      const { data, error } = await sb().from('run_logs').select(RUN_LOG_COLS).eq('run_id', runId).gt('seq', after).order('seq', { ascending: true });
      if (error) {
        if (String(error.code) === '22P02') return { data: [], error: null };
        return { data: null, error: normalizeDbError(error, 'listRunLogs', overrides) };
      }
      return { data: Array.isArray(data) ? data : [], error: null };
    },
    overrides,
  );
}

// ---------------------------------------------------------------------------
// 계약 #43 cancel_run
// ---------------------------------------------------------------------------

/**
 * 실행 취소 요청(멱등). 실제 종료는 서버 루프가 다음 반복 전에 확인한다 — 화면은 폴링으로 cancelled 를 기다린다.
 * @param {string} runId
 * @returns runs 행(cancel_requested=true)
 */
export async function cancelRun(runId) {
  return guardDb(
    'cancelRun',
    async () => {
      const { data, error } = await sb().rpc('cancel_run', { p_run_id: runId });
      if (error) return { data: null, error: normalizeDbError(error, 'cancelRun', RUN_OVERRIDES) };
      return { data: oneRow(data), error: null };
    },
    RUN_OVERRIDES,
  );
}

// ---------------------------------------------------------------------------
// 계약 #50 get_my_llm_usage
// ---------------------------------------------------------------------------

/**
 * 본인 오늘 사용량.
 * @returns {Promise<{ data: { used: number, limit: number|null, reset_at: string|null, active: boolean }|null, error: object|null }>}
 *   active=false(활성 설정 없음)이면 limit 은 null 일 수 있다.
 */
export async function getMyLlmUsage() {
  const overrides = { unknown: '사용량을 불러오지 못했습니다' };
  return guardDb(
    'getMyLlmUsage',
    async () => {
      const { data, error } = await sb().rpc('get_my_llm_usage');
      if (error) return { data: null, error: normalizeDbError(error, 'getMyLlmUsage', overrides) };
      const row = oneRow(data);
      const used = finiteOrNull(row?.used);
      const limit = finiteOrNull(row?.limit);
      if (!row || typeof row.active !== 'boolean' || used === null) {
        console.error('[api:getMyLlmUsage] 계약 #50 형태가 아님');
        return { data: null, error: { code: 'bad_response', message: overrides.unknown } };
      }
      return { data: { used, limit, reset_at: typeof row.reset_at === 'string' ? row.reset_at : null, active: row.active }, error: null };
    },
    overrides,
  );
}

// ===========================================================================
// M3b-2 — 참고문서·마스킹 미리보기·승인 ② (계약 #48-D, #48-P, #52', #53', #54)
// ===========================================================================
//
// - 문서 업로드는 Edge `agent-run` action 'add_document' 만 쓴다. 서버가 마스킹한 뒤 서비스 전용 RPC 로 저장하고
//   원문은 저장하지 않는다(PRD §9·SEC-09, C26). 브라우저는 추출한 텍스트를 이 호출의 본문으로만 보낸다.
// - 요청 본문·문서 텍스트·응답 본문은 콘솔에 찍지 않는다(토큰·HTTP 상태만, normalizeRunFunctionError).
// - masked_text·findings·filename 은 사용자 입력·문서에서 온 텍스트다. 화면은 textContent 로만 넣는다(SEC-03).

/** 문서 한도 (계약 #48-D, T20) */
export const DOC_LIMITS = Object.freeze({
  maxDocs: 5,
  maxChars: 100000,
  totalChars: 100000,
  maxFileBytes: 10485760,
  maxBodyBytes: 450 * 1024,
  filename: 200,
  mime: 100,
});
/** 계약 #48-D source 값 */
export const DOC_SOURCES = Object.freeze(['pdf', 'docx', 'txt', 'md', 'paste']);
/** 계약 #48-D type_tag 값 */
export const DOC_TYPE_TAGS = Object.freeze(['sop', 'policy', 'manual', 'other']);
/** 계약 #53' p_grade 값 */
export const ASSESSMENT_GRADES = Object.freeze(['A', 'B', 'C', 'D', 'HOLD']);
/** 계약 #53 p_score_changes criterion 값 */
export const SCORE_CRITERIA = Object.freeze(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
/** 승인 ② 사유 길이 (T21: char_length 10~1,000) */
export const REASON_LIMITS = Object.freeze({ min: 10, max: 1000 });
/** 승인 ② 점수 변경 최대 건수 (T21) */
const MAX_SCORE_CHANGES = 64;

/** source 별 기본 mime (mime 이 비었을 때) */
const DEFAULT_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  paste: 'text/plain',
};

/** 문서 동작(add_document·mask_preview) 전용 문구. 서버 원문은 넣지 않는다. */
const DOC_MESSAGES = {
  empty_text: TOKEN_MESSAGES.empty_text,
  payload_too_large: TOKEN_MESSAGES.payload_too_large,
  invalid_document: TOKEN_MESSAGES.invalid_document,
  document_too_long: '문서 하나가 너무 깁니다(10만 자까지)',
  invalid_text: TOKEN_MESSAGES.invalid_text,
  document_limit: TOKEN_MESSAGES.document_limit,
  document_total_limit: TOKEN_MESSAGES.document_total_limit,
  not_found: TOKEN_MESSAGES.not_found,
  project_deleted: TOKEN_MESSAGES.project_deleted,
};

/** 코드 포인트 기준 글자 수(서버 char_length 와 같은 기준) */
export function charLength(text) {
  let n = 0;
  for (const _ of String(text ?? '')) n += 1;
  return n;
}

function utf8Bytes(text) {
  return new TextEncoder().encode(String(text ?? '')).length;
}

function localError(code, message) {
  return { code, message, status: 0, resetAt: null, retryAfter: null, limit: null, used: null };
}

/** findings → [{ type, count }] (문자열·0 이상 정수만, 최대 20개) */
function pickFindings(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((f) => f && typeof f === 'object' && typeof f.type === 'string')
    .slice(0, 20)
    .map((f) => {
      const c = finiteOrNull(f.count);
      return { type: f.type, count: c !== null && c >= 0 ? Math.trunc(c) : 0 };
    });
}

/** 계약 #54·#48-D documents 행 (본문 제외 열만) */
function pickDocument(row) {
  if (!row || typeof row !== 'object' || typeof row.id !== 'string') return null;
  return {
    id: row.id,
    filename: String(row.filename ?? ''),
    source: String(row.source ?? ''),
    mime: String(row.mime ?? ''),
    type_tag: String(row.type_tag ?? ''),
    byte_size: finiteOrNull(row.byte_size),
    chars: finiteOrNull(row.chars),
    findings: pickFindings(row.findings),
    created_at: typeof row.created_at === 'string' ? row.created_at : null,
  };
}

// ---------------------------------------------------------------------------
// 계약 #48-D agent-run add_document
// ---------------------------------------------------------------------------

/**
 * 참고문서 추가. 브라우저가 추출한 텍스트를 보내면 서버가 마스킹해 저장하고, input 새 version 의 doc_ids 에 넣는다.
 * 보내기 전 검사(화면 안내용, 서버가 최종): 파일 이름 1~200자, source·type_tag 값, byte_size 0~10MB,
 * 텍스트(제어문자 제거 후) 비어 있지 않음·100,000자 이하, 요청 본문 450KB 이하. 걸리면 호출하지 않고 오류를 돌려준다.
 * @param {{ projectId: string, filename: string, source: 'pdf'|'docx'|'txt'|'md'|'paste', mime?: string,
 *   typeTag: 'sop'|'policy'|'manual'|'other', byteSize: number, text: string }} input
 * @returns {Promise<{ data: { document: { id: string, filename: string, source: string, mime: string, type_tag: string,
 *   byte_size: number|null, chars: number|null, findings: Array<{type: string, count: number}>, created_at: string|null },
 *   input_version: number|null }|null,
 *   error: { code: string, message: string, status: number }|null }>}
 *   error.code: empty_text · document_too_long · invalid_document · invalid_text · document_limit · document_total_limit ·
 *   payload_too_large · not_found · project_deleted · unauthorized · forbidden · bad_request · internal · network_error · bad_response · http_NNN
 */
export async function addDocument({ projectId, filename, source, mime, typeTag, byteSize, text }) {
  const context = 'addDocument';
  const name = stripControlChars(filename).trim();
  const nameLen = charLength(name);
  const src = String(source ?? '');
  const tag = String(typeTag ?? '');
  const size = Number(byteSize);
  let mimeValue = stripControlChars(mime).trim();
  if (!mimeValue) mimeValue = DEFAULT_MIME[src] ?? 'text/plain';
  if (
    nameLen < 1 ||
    nameLen > DOC_LIMITS.filename ||
    !DOC_SOURCES.includes(src) ||
    !DOC_TYPE_TAGS.includes(tag) ||
    charLength(mimeValue) > DOC_LIMITS.mime ||
    !Number.isInteger(size) ||
    size < 0 ||
    size > DOC_LIMITS.maxFileBytes
  ) {
    return { data: null, error: localError('invalid_document', DOC_MESSAGES.invalid_document) };
  }
  const body = {
    action: 'add_document',
    project_id: projectId,
    filename: name,
    source: src,
    mime: mimeValue,
    type_tag: tag,
    byte_size: size,
    text: stripControlChars(text),
  };
  if (body.text.trim() === '') return { data: null, error: localError('empty_text', DOC_MESSAGES.empty_text) };
  if (charLength(body.text) > DOC_LIMITS.maxChars) {
    return { data: null, error: localError('document_too_long', DOC_MESSAGES.document_too_long) };
  }
  if (utf8Bytes(JSON.stringify(body)) > DOC_LIMITS.maxBodyBytes) {
    return { data: null, error: localError('payload_too_large', DOC_MESSAGES.payload_too_large) };
  }
  try {
    const { data, error } = await sb().functions.invoke('agent-run', { body });
    if (error) return { data: null, error: await normalizeRunFunctionError(error, context, DOC_MESSAGES) };
    const doc = pickDocument(data?.document);
    if (!doc) {
      console.error(`[api:${context}] 계약 #48-D 형태가 아님`);
      return { data: null, error: localError('bad_response', MSG.unknown) };
    }
    // 응답의 masked_text 는 돌려주지 않는다(표시·보관하지 않음). 마스킹 본문은 maskPreview(#48-P)로만 본다.
    return { data: { document: doc, input_version: finiteOrNull(data.input_version) }, error: null };
  } catch (e) {
    const n = normalizeError(e, context);
    return { data: null, error: { ...localError(n.code, n.message) } };
  }
}

// ---------------------------------------------------------------------------
// 계약 #48-P agent-run mask_preview
// ---------------------------------------------------------------------------

/**
 * LLM 전송 미리보기(마스킹 결과). 저장·LLM 호출·한도 소비 없음.
 * @param {string} projectId
 * @returns {Promise<{ data: { input: { task_name: string, problem: string, goal: string|null,
 *   answers: Array<{question_id: string, question: string, answer: string}>, findings: Array<{type: string, count: number}> },
 *   docs: Array<{ id: string, filename: string, type_tag: string, masked_text: string, findings: Array<{type: string, count: number}> }>,
 *   total_findings: number }|null, error: { code: string, message: string, status: number }|null }>}
 */
export async function maskPreview(projectId) {
  const context = 'maskPreview';
  try {
    const { data, error } = await sb().functions.invoke('agent-run', { body: { action: 'mask_preview', project_id: projectId } });
    if (error) return { data: null, error: await normalizeRunFunctionError(error, context, DOC_MESSAGES) };
    const inp = data?.input;
    const total = finiteOrNull(data?.total_findings);
    if (!inp || typeof inp !== 'object' || !Array.isArray(data?.docs) || total === null) {
      console.error(`[api:${context}] 계약 #48-P 형태가 아님`);
      return { data: null, error: localError('bad_response', MSG.unknown) };
    }
    const str = (v) => (typeof v === 'string' ? v : '');
    return {
      data: {
        input: {
          task_name: str(inp.task_name),
          problem: str(inp.problem),
          goal: typeof inp.goal === 'string' ? inp.goal : null,
          answers: (Array.isArray(inp.answers) ? inp.answers : [])
            .filter((a) => a && typeof a === 'object')
            .map((a) => ({ question_id: str(a.question_id), question: str(a.question), answer: str(a.answer) })),
          findings: pickFindings(inp.findings),
        },
        docs: data.docs
          .filter((d) => d && typeof d === 'object' && typeof d.id === 'string')
          .map((d) => ({ id: d.id, filename: str(d.filename), type_tag: str(d.type_tag), masked_text: str(d.masked_text), findings: pickFindings(d.findings) })),
        total_findings: Math.max(0, Math.trunc(total)),
      },
      error: null,
    };
  } catch (e) {
    const n = normalizeError(e, context);
    return { data: null, error: { ...localError(n.code, n.message) } };
  }
}

// ---------------------------------------------------------------------------
// 계약 #54 documents 조회
// ---------------------------------------------------------------------------

const DOCUMENT_COLS = 'id,filename,source,mime,type_tag,byte_size,chars,findings,created_at';

/**
 * 살아 있는 참고문서 목록(본문 제외, created_at 오름차순). 타인·uuid 형식 오류 → [].
 * @param {string} projectId
 * @returns {Promise<{ data: Array<{ id: string, filename: string, source: string, mime: string, type_tag: string,
 *   byte_size: number|null, chars: number|null, findings: Array<{type: string, count: number}>, created_at: string|null }>|null, error: object|null }>}
 */
export async function listDocuments(projectId) {
  const overrides = { unknown: '참고문서 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요' };
  return guardDb(
    'listDocuments',
    async () => {
      const { data, error } = await sb()
        .from('documents')
        .select(DOCUMENT_COLS)
        .eq('project_id', projectId)
        .is('deleted_at', null)
        .order('created_at', { ascending: true });
      if (error) {
        if (String(error.code) === '22P02') return { data: [], error: null };
        return { data: null, error: normalizeDbError(error, 'listDocuments', overrides) };
      }
      return { data: (Array.isArray(data) ? data : []).map(pickDocument).filter(Boolean), error: null };
    },
    overrides,
  );
}

// ---------------------------------------------------------------------------
// 계약 #52' delete_document
// ---------------------------------------------------------------------------

const DOC_DELETE_OVERRIDES = { not_found: '참고문서를 찾을 수 없습니다. 새로고침해 주세요' };

/**
 * 참고문서 삭제(서버가 deleted_at 기록 + 본문 비움 + input 새 version 에서 id 제거).
 * @param {string} documentId
 * @returns {Promise<{ data: { id: string, input_version: number|null }|null, error: object|null }>}
 */
export async function deleteDocument(documentId) {
  return guardDb(
    'deleteDocument',
    async () => {
      const { data, error } = await sb().rpc('delete_document', { p_document_id: documentId });
      if (error) {
        if (String(error.code) === '22P02') return { data: null, error: { code: 'not_found', message: DOC_DELETE_OVERRIDES.not_found } };
        return { data: null, error: normalizeDbError(error, 'deleteDocument', DOC_DELETE_OVERRIDES) };
      }
      const row = oneRow(data);
      return { data: { id: typeof row?.id === 'string' ? row.id : documentId, input_version: finiteOrNull(row?.input_version) }, error: null };
    },
    DOC_DELETE_OVERRIDES,
  );
}

// ---------------------------------------------------------------------------
// 계약 #53' approve_assessment (승인 ②)
// ---------------------------------------------------------------------------

const ASSESS_OVERRIDES = {
  stale: '분석 결과가 바뀌어 판정을 다시 실행해야 합니다',
  not_found: '판정 결과를 찾을 수 없습니다. 새로고침해 주세요',
  run_in_progress: '판정이 실행 중입니다. 실행이 끝난 뒤 승인해 주세요',
};

/**
 * 승인 ②. 변경이 없으면 그대로 승인, 등급·점수를 바꾸면 서버가 사유(10~1,000자)를 요구하고 새 version 을 만들어 승인한다.
 * "변경 여부"는 서버가 현재 payload 와 비교해 정한다. 이 함수는 사유 필수 여부를 판단하지 않는다(화면이 안내, 서버가 최종).
 * @param {{ artifactId: string, grade?: 'A'|'B'|'C'|'D'|'HOLD'|null,
 *   scoreChanges?: Array<{ unit: number, criterion: 'C1'|'C2'|'C3'|'C4'|'C5'|'C6'|'C7'|'C8', score: number }>|null,
 *   reason?: string|null }} input
 * @returns 승인된 assessment 행(#20 형태). 오류 code: reason_required · invalid_adjustment · invalid_text · run_in_progress ·
 *   not_latest · stale · stage_locked · invalid_stage · not_found · forbidden · project_deleted ...
 */
export async function approveAssessment({ artifactId, grade = null, scoreChanges = null, reason = null }) {
  const invalid = { data: null, error: { code: 'invalid_adjustment', message: TOKEN_MESSAGES.invalid_adjustment } };
  let pGrade = null;
  if (grade !== null && grade !== undefined && grade !== '') {
    if (!ASSESSMENT_GRADES.includes(grade)) return invalid;
    pGrade = grade;
  }
  let pChanges = null;
  if (Array.isArray(scoreChanges) && scoreChanges.length > 0) {
    if (scoreChanges.length > MAX_SCORE_CHANGES) return invalid;
    pChanges = [];
    for (const c of scoreChanges) {
      // D26: unit = payload.units 배열 위치(0부터 정수)
      const unit = Number.isInteger(c?.unit) && c.unit >= 0 && c.unit < 1000 ? c.unit : null;
      const score = Number(c?.score);
      if (unit === null || !SCORE_CRITERIA.includes(c?.criterion) || !Number.isInteger(score) || score < 0 || score > 5) return invalid;
      pChanges.push({ unit, criterion: c.criterion, score });
    }
  } else if (scoreChanges !== null && scoreChanges !== undefined && !Array.isArray(scoreChanges)) {
    return invalid;
  }
  const cleanReason = stripOrNull(reason);
  const pReason = cleanReason !== null && cleanReason.trim() !== '' ? cleanReason.trim() : null;
  return guardDb(
    'approveAssessment',
    async () => {
      const { data, error } = await sb().rpc('approve_assessment', {
        p_artifact_id: artifactId,
        p_grade: pGrade,
        p_score_changes: pChanges,
        p_reason: pReason,
      });
      if (error) return { data: null, error: normalizeDbError(error, 'approveAssessment', ASSESS_OVERRIDES) };
      return { data: oneRow(data), error: null };
    },
    ASSESS_OVERRIDES,
  );
}

// ===========================================================================
// M4 — 관리자 페이지 (계약 #57~#63, #68)
// ===========================================================================
//
// - 다른 사용자의 업무 데이터(projects·artifacts·runs·run_logs·documents)는 감사되는 관리자 RPC(#57~#60)로만 읽는다.
//   이 구역에는 그 다섯 테이블을 직접 select 하는 코드가 없다(C1, SEC-F-13). 관리자 화면도 이 함수들만 쓴다.
// - 사용자 관리 메타데이터(profiles·departments·audit_logs)는 관리자 직접 select 를 그대로 쓴다(C11, #61·#63·#68).
// - 권한은 서버(is_admin·RLS)가 강제한다. 여기서의 입력 검사는 안내용이다(서버가 최종).
// - 응답은 계약 열만 골라서(화이트리스트) 돌려준다. 문서는 메타데이터만(C6) — 본문 칸이 섞여 와도 넘기지 않는다.
// - 이름·작업명·부서명·감사 detail 은 사용자 입력이다. 화면은 textContent 로만 넣는다(SEC-03).

/** 계약 "오류 토큰 → 화면 문구" 표 (M4 추가분) + 관리자 화면 공통 토큰 */
export const ADMIN_TOKEN_MESSAGES = {
  invalid_filter: '검색 조건을 확인해 주세요',
  cannot_change_own_role: '자기 자신의 역할은 바꿀 수 없습니다',
  cannot_change_own_status: '자기 자신의 상태는 바꿀 수 없습니다',
  invalid_value: '바꿀 값이 올바르지 않습니다',
  duplicate_department: '같은 이름의 부서가 이미 있습니다',
  invalid_department_name: '부서 이름은 1~100자로 입력해 주세요',
  not_found: '대상을 찾을 수 없습니다. 목록을 새로고침해 주세요',
  forbidden: '관리자만 사용할 수 있습니다',
};

/** 계약 #57 p_status 값 */
export const PROJECT_STATUSES = Object.freeze(['draft', 'analyzed', 'judged', 'prd_final', 'closed']);
/** 계약 #57 한도 */
/** 계약 #57 한도 (backend 8절: list 1~200, csv 1~2000 — CSV 는 한 번 호출 = 감사 1건) */
export const ADMIN_LIST_LIMITS = Object.freeze({ maxLimit: 200, csvMaxLimit: 2000, defaultLimit: 100, queryMax: 100 });
/** 계약 #60 화면 기간 버튼 (서버는 p_days 정수 1~30 허용, backend 8절) */
export const OPS_DAYS = Object.freeze([1, 7, 30]);
/** admin_view_project runs·admin_view_run logs 서버 상한 (backend 8절) */
export const ADMIN_VIEW_LIMITS = Object.freeze({ runs: 100, logs: 500 });
/** 계약 #68 감사 로그 action 접두 (화면 필터 허용 목록). null = 전체 */
export const AUDIT_ACTION_PREFIXES = Object.freeze(['admin.', 'auth.login', 'profile.', 'department.', 'llm_setting.', 'project.delete']);
/** 계약 #68 최대 행 수 */
export const AUDIT_LOG_LIMIT = 100;
/** 부서 이름 길이 (departments_name_not_blank) */
export const DEPARTMENT_NAME_MAX = 100;

const PROFILE_STATUSES = Object.freeze(['pending', 'active', 'suspended']);
const PROFILE_ROLES = Object.freeze(['user', 'admin']);

/**
 * 관리자 호출 오류 → { code, message }. 1) message 토큰 2) SQLSTATE(호출별 표) 3) M1 공통 규칙.
 * @param {any} raw
 * @param {string} context
 * @param {Record<string,string>} [sqlstateMap] 이 호출에서 SQLSTATE → 토큰
 */
function normalizeAdminError(raw, context, sqlstateMap = {}) {
  if (!raw) return null;
  const token = String(raw.message ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(ADMIN_TOKEN_MESSAGES, token)) {
    console.error(`[api:${context}]`, raw);
    return { code: token, message: ADMIN_TOKEN_MESSAGES[token] };
  }
  const sqlstate = String(raw.code ?? '');
  const mapped = sqlstateMap[sqlstate] ?? { P0002: 'not_found', 42501: 'forbidden' }[sqlstate];
  if (mapped) {
    console.error(`[api:${context}]`, raw);
    return { code: mapped, message: ADMIN_TOKEN_MESSAGES[mapped] };
  }
  return normalizeError(raw, context);
}

async function guardAdmin(context, fn) {
  try {
    return await fn();
  } catch (e) {
    return { data: null, error: normalizeAdminError(e, context) };
  }
}

function adminLocalError(code) {
  return { data: null, error: { code, message: ADMIN_TOKEN_MESSAGES[code] ?? MSG.unknown } };
}

const strOrNull = (v) => (typeof v === 'string' ? v : null);
const strOr = (v, d = '') => (v === null || v === undefined ? d : String(v));
const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 계약 #57 행 */
function pickAdminProjectRow(r) {
  if (!isPlainObj(r) || typeof r.id !== 'string') return null;
  return {
    id: r.id,
    task_name: strOr(r.task_name),
    status: strOr(r.status),
    grade: strOrNull(r.grade),
    created_at: strOrNull(r.created_at),
    updated_at: strOrNull(r.updated_at),
    deleted_at: strOrNull(r.deleted_at),
    owner_id: strOrNull(r.owner_id),
    owner_name: strOr(r.owner_name),
    owner_email: strOr(r.owner_email),
    department_id: strOrNull(r.department_id),
    department_name: strOr(r.department_name),
  };
}

/** 계약 #58 runs 행 (+ #59 project_id) */
function pickAdminRun(r) {
  if (!isPlainObj(r) || typeof r.id !== 'string') return null;
  return {
    id: r.id,
    project_id: strOrNull(r.project_id),
    stage: strOr(r.stage),
    status: strOr(r.status),
    provider: strOr(r.provider),
    model: strOr(r.model),
    prompt_version: strOrNull(r.prompt_version),
    iteration: finiteOrNull(r.iteration),
    tokens_in: finiteOrNull(r.tokens_in),
    tokens_out: finiteOrNull(r.tokens_out),
    error_code: strOrNull(r.error_code),
    started_at: strOrNull(r.started_at),
    ended_at: strOrNull(r.ended_at),
  };
}

/**
 * 계약 #57 필터 → RPC 인자. 형식이 틀리면 null(호출하지 않고 invalid_filter).
 * 빈 값('', null, undefined)은 null(조건 없음).
 */
function adminProjectArgs({ departmentId, ownerId, grade, status, includeDeleted = false, query, limit, offset, purpose = 'list' } = {}) {
  const empty = (v) => v === null || v === undefined || v === '';
  const uuidOk = (v) => empty(v) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));
  if (!uuidOk(departmentId) || !uuidOk(ownerId)) return null;
  if (!empty(grade) && !ASSESSMENT_GRADES.includes(grade)) return null;
  if (!empty(status) && !PROJECT_STATUSES.includes(status)) return null;
  if (purpose !== 'list' && purpose !== 'csv') return null;
  const q = empty(query) ? '' : stripControlChars(query).trim();
  if (charLength(q) > ADMIN_LIST_LIMITS.queryMax) return null;
  const lim = limit === undefined || limit === null ? ADMIN_LIST_LIMITS.defaultLimit : Number(limit);
  const maxLim = purpose === 'csv' ? ADMIN_LIST_LIMITS.csvMaxLimit : ADMIN_LIST_LIMITS.maxLimit;
  if (!Number.isInteger(lim) || lim < 1 || lim > maxLim) return null;
  const off = offset === undefined || offset === null ? 0 : Number(offset);
  if (!Number.isInteger(off) || off < 0) return null;
  return {
    p_department_id: empty(departmentId) ? null : String(departmentId),
    p_owner_id: empty(ownerId) ? null : String(ownerId),
    p_grade: empty(grade) ? null : grade,
    p_status: empty(status) ? null : status,
    p_include_deleted: includeDeleted === true,
    p_query: q === '' ? null : q,
    p_limit: lim,
    p_offset: off,
    p_purpose: purpose,
  };
}

// ---------------------------------------------------------------------------
// 계약 #57 admin_list_projects (감사 admin.list_projects)
// ---------------------------------------------------------------------------

/**
 * 관리자 작업 목록(메타데이터만). 호출마다 서버가 감사 로그를 남긴다 — 화면은 사용자가 "조회"할 때만 부른다.
 * @param {{ departmentId?: string|null, ownerId?: string|null, grade?: string|null, status?: string|null,
 *   includeDeleted?: boolean, query?: string|null, limit?: number, offset?: number, purpose?: 'list'|'csv' }} [filters]
 * @returns {Promise<{ data: { total: number, rows: Array<{ id: string, task_name: string, status: string, grade: string|null,
 *   created_at: string|null, updated_at: string|null, deleted_at: string|null, owner_id: string|null, owner_name: string,
 *   owner_email: string, department_id: string|null, department_name: string }> }|null, error: object|null }>}
 */
export async function adminListProjects(filters = {}) {
  const args = adminProjectArgs(filters);
  if (!args) return adminLocalError('invalid_filter');
  return guardAdmin('adminListProjects', async () => {
    const { data, error } = await sb().rpc('admin_list_projects', args);
    if (error) return { data: null, error: normalizeAdminError(error, 'adminListProjects', { 22023: 'invalid_filter', '22P02': 'invalid_filter' }) };
    const body = oneRow(data);
    const total = finiteOrNull(body?.total);
    if (!isPlainObj(body) || !Array.isArray(body.rows) || total === null) {
      console.error('[api:adminListProjects] 계약 #57 형태가 아님');
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    return { data: { total: Math.max(0, Math.trunc(total)), rows: body.rows.map(pickAdminProjectRow).filter(Boolean) }, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #58 admin_view_project (감사 admin.view_project)
// ---------------------------------------------------------------------------

/**
 * 작업 상세(읽기 전용). 문서는 메타데이터만.
 * @param {string} projectId
 * @returns {Promise<{ data: { project: object, artifacts: Array<{ stage: string, version: number|null, payload: any, approved_at: string|null,
 *   approved_by_name: string|null, created_at: string|null }>, documents: Array<{ id: string, filename: string, type_tag: string,
 *   chars: number|null, created_at: string|null, deleted_at: string|null }>, runs: Array<object> }|null, error: object|null }>}
 */
export async function adminViewProject(projectId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(projectId ?? ''))) return adminLocalError('not_found');
  return guardAdmin('adminViewProject', async () => {
    const { data, error } = await sb().rpc('admin_view_project', { p_project_id: projectId });
    if (error) return { data: null, error: normalizeAdminError(error, 'adminViewProject', { '22P02': 'not_found' }) };
    const body = oneRow(data);
    const project = pickAdminProjectRow(body?.project);
    if (!isPlainObj(body) || !project) {
      console.error('[api:adminViewProject] 계약 #58 형태가 아님');
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    const artifacts = (Array.isArray(body.artifacts) ? body.artifacts : [])
      .filter((a) => isPlainObj(a) && typeof a.stage === 'string')
      .map((a) => ({
        stage: a.stage,
        version: finiteOrNull(a.version),
        payload: a.payload ?? null,
        approved_at: strOrNull(a.approved_at),
        approved_by_name: strOrNull(a.approved_by_name),
        created_at: strOrNull(a.created_at),
      }));
    const documents = (Array.isArray(body.documents) ? body.documents : [])
      .filter((d) => isPlainObj(d) && typeof d.id === 'string')
      .map((d) => ({
        id: d.id,
        filename: strOr(d.filename),
        type_tag: strOr(d.type_tag),
        chars: finiteOrNull(d.chars),
        created_at: strOrNull(d.created_at),
        deleted_at: strOrNull(d.deleted_at),
      }));
    const runs = (Array.isArray(body.runs) ? body.runs : []).map(pickAdminRun).filter(Boolean);
    return { data: { project, artifacts, documents, runs }, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #59 admin_view_run (감사 admin.view_run)
// ---------------------------------------------------------------------------

/**
 * 실행 1건 + 로그(서버 마스킹본, seq 오름차순).
 * @param {string} runId
 * @returns {Promise<{ data: { run: object, logs: Array<{ seq: number, type: string, tool: string|null, summary: string, payload: any,
 *   latency_ms: number|null, tokens_in: number|null, tokens_out: number|null, created_at: string|null }> }|null, error: object|null }>}
 */
export async function adminViewRun(runId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(runId ?? ''))) return adminLocalError('not_found');
  return guardAdmin('adminViewRun', async () => {
    const { data, error } = await sb().rpc('admin_view_run', { p_run_id: runId });
    if (error) return { data: null, error: normalizeAdminError(error, 'adminViewRun', { '22P02': 'not_found' }) };
    const body = oneRow(data);
    const run = pickAdminRun(body?.run);
    if (!isPlainObj(body) || !run || !Array.isArray(body.logs)) {
      console.error('[api:adminViewRun] 계약 #59 형태가 아님');
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    const logs = body.logs
      .filter((l) => isPlainObj(l) && finiteOrNull(l.seq) !== null)
      .map((l) => ({
        seq: Number(l.seq),
        type: strOr(l.type),
        tool: strOrNull(l.tool),
        summary: strOr(l.summary),
        payload: l.payload ?? null,
        latency_ms: finiteOrNull(l.latency_ms),
        tokens_in: finiteOrNull(l.tokens_in),
        tokens_out: finiteOrNull(l.tokens_out),
        created_at: strOrNull(l.created_at),
      }))
      .sort((a, b) => a.seq - b.seq);
    return { data: { run, logs }, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #60 admin_ops_summary (감사 없음, 업무 내용 없음)
// ---------------------------------------------------------------------------

/**
 * @param {number} days 정수 1~30 (화면은 1·7·30)
 * @returns {Promise<{ data: { runs: { total: number, by_status: Record<string, number>, success_rate: number|null },
 *   error_top: Array<{ error_code: string, count: number }>, stage_avg_ms: { analyze: number|null, assess: number|null, prd: number|null },
 *   tokens: Array<{ day: string, model: string, tokens_in: number, tokens_out: number }>,
 *   today: { used: number|null, daily_limit: number|null, active_model: string|null } }|null, error: object|null }>}
 */
export async function adminOpsSummary(days) {
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > 30) return adminLocalError('invalid_filter');
  return guardAdmin('adminOpsSummary', async () => {
    const { data, error } = await sb().rpc('admin_ops_summary', { p_days: d });
    if (error) return { data: null, error: normalizeAdminError(error, 'adminOpsSummary', { 22023: 'invalid_filter' }) };
    const body = oneRow(data);
    if (!isPlainObj(body) || !isPlainObj(body.runs)) {
      console.error('[api:adminOpsSummary] 계약 #60 형태가 아님');
      return { data: null, error: { code: 'bad_response', message: MSG.unknown } };
    }
    const byStatus = {};
    if (isPlainObj(body.runs.by_status)) {
      for (const [k, v] of Object.entries(body.runs.by_status)) {
        const n = finiteOrNull(v);
        if (n !== null) byStatus[String(k)] = n;
      }
    }
    const stage = isPlainObj(body.stage_avg_ms) ? body.stage_avg_ms : {};
    const today = isPlainObj(body.today) ? body.today : {};
    return {
      data: {
        days: finiteOrNull(body.days) ?? d,
        runs: { total: finiteOrNull(body.runs.total) ?? 0, by_status: byStatus, success_rate: finiteOrNull(body.runs.success_rate) },
        error_top: (Array.isArray(body.error_top) ? body.error_top : [])
          .filter(isPlainObj)
          .map((e) => ({ error_code: strOr(e.error_code, '(코드 없음)'), count: finiteOrNull(e.count) ?? 0 })),
        stage_avg_ms: { analyze: finiteOrNull(stage.analyze), assess: finiteOrNull(stage.assess), prd: finiteOrNull(stage.prd) },
        tokens: (Array.isArray(body.tokens) ? body.tokens : [])
          .filter(isPlainObj)
          .map((t) => ({ day: strOr(t.day), model: strOr(t.model), tokens_in: finiteOrNull(t.tokens_in) ?? 0, tokens_out: finiteOrNull(t.tokens_out) ?? 0 })),
        today: { used: finiteOrNull(today.used), daily_limit: finiteOrNull(today.daily_limit), active_model: strOrNull(today.active_model) },
      },
      error: null,
    };
  });
}

// ---------------------------------------------------------------------------
// 계약 #61 profiles 목록, #62 admin_update_profile
// ---------------------------------------------------------------------------

const ADMIN_PROFILE_COLS = 'user_id,name,email,role,status,created_at,department_id,departments(name)';

/**
 * 관리자: 전체 사용자 목록(일반 사용자 토큰이면 RLS 로 본인 1행만). 감사하지 않는다(C11).
 * @returns {Promise<{ data: Array<{ user_id: string, name: string, email: string, role: string, status: string,
 *   created_at: string|null, department_id: string|null, department_name: string }>|null, error: object|null }>}
 */
export async function adminListUsers() {
  return guardAdmin('adminListUsers', async () => {
    const { data, error } = await sb()
      .from('profiles')
      .select(ADMIN_PROFILE_COLS)
      .order('status')
      .order('created_at', { ascending: false });
    if (error) return { data: null, error: normalizeAdminError(error, 'adminListUsers') };
    const rows = (Array.isArray(data) ? data : [])
      .filter((r) => isPlainObj(r) && typeof r.user_id === 'string')
      .map((r) => ({
        user_id: r.user_id,
        name: strOr(r.name),
        email: strOr(r.email),
        role: strOr(r.role),
        status: strOr(r.status),
        created_at: strOrNull(r.created_at),
        department_id: strOrNull(r.department_id),
        department_name: strOr(isPlainObj(r.departments) ? r.departments.name : ''),
      }));
    return { data: rows, error: null };
  });
}

/**
 * 승인·정지·재활성(status), 역할 변경(role). 감사는 서버 트리거(#64)가 남긴다.
 * @param {{ userId: string, status?: 'pending'|'active'|'suspended'|null, role?: 'user'|'admin'|null }} input
 * @returns 갱신된 profiles 행. 오류 code: forbidden · cannot_change_own_role · cannot_change_own_status · invalid_value · not_found
 */
export async function adminUpdateProfile({ userId, status = null, role = null }) {
  const s = status === null || status === undefined || status === '' ? null : status;
  const r = role === null || role === undefined || role === '' ? null : role;
  if (!userId || (s === null && r === null) || (s !== null && !PROFILE_STATUSES.includes(s)) || (r !== null && !PROFILE_ROLES.includes(r))) {
    return adminLocalError('invalid_value');
  }
  return guardAdmin('adminUpdateProfile', async () => {
    const { data, error } = await sb().rpc('admin_update_profile', { p_user_id: userId, p_status: s, p_role: r });
    if (error) return { data: null, error: normalizeAdminError(error, 'adminUpdateProfile', { 22023: 'invalid_value', '22P02': 'not_found' }) };
    return { data: oneRow(data), error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #63 departments (관리자: 전체 목록·추가·수정. 감사는 서버 트리거 #65)
// ---------------------------------------------------------------------------

const DEPARTMENT_COLS = 'id,name,active,created_at,updated_at';
const DEPT_SQLSTATE = { 23505: 'duplicate_department', 23514: 'invalid_department_name', '22P02': 'not_found' };

function pickDepartment(r) {
  if (!isPlainObj(r) || typeof r.id !== 'string') return null;
  return { id: r.id, name: strOr(r.name), active: r.active === true, created_at: strOrNull(r.created_at), updated_at: strOrNull(r.updated_at) };
}

/** 부서 이름 정리 + 길이 검사. 틀리면 null */
function cleanDepartmentName(name) {
  const v = stripControlChars(name).trim();
  const n = charLength(v);
  return n >= 1 && n <= DEPARTMENT_NAME_MAX ? v : null;
}

/**
 * 활성·비활성 부서 전체 (이름순). 일반 사용자에게는 RLS 정책대로 보인다.
 * @returns {Promise<{ data: Array<{ id: string, name: string, active: boolean, created_at: string|null, updated_at: string|null }>|null, error: object|null }>}
 */
export async function listAllDepartments() {
  return guardAdmin('listAllDepartments', async () => {
    const { data, error } = await sb().from('departments').select(DEPARTMENT_COLS).order('name');
    if (error) return { data: null, error: normalizeAdminError(error, 'listAllDepartments') };
    return { data: (Array.isArray(data) ? data : []).map(pickDepartment).filter(Boolean), error: null };
  });
}

/**
 * @param {string} name 1~100자
 * @returns 새 departments 행. 오류 code: duplicate_department · invalid_department_name · forbidden
 */
export async function createDepartment(name) {
  const clean = cleanDepartmentName(name);
  if (clean === null) return adminLocalError('invalid_department_name');
  return guardAdmin('createDepartment', async () => {
    const { data, error } = await sb().from('departments').insert({ name: clean }).select(DEPARTMENT_COLS).single();
    if (error) return { data: null, error: normalizeAdminError(error, 'createDepartment', DEPT_SQLSTATE) };
    return { data: pickDepartment(data), error: null };
  });
}

/**
 * 이름 수정 또는 활성·비활성. 한 번에 하나만.
 * @param {string} id
 * @param {{ name?: string, active?: boolean }} change
 * @returns 갱신된 departments 행. 행이 없거나 RLS 로 막히면 not_found.
 */
export async function updateDepartment(id, change = {}) {
  const patch = {};
  if (Object.prototype.hasOwnProperty.call(change, 'name')) {
    const clean = cleanDepartmentName(change.name);
    if (clean === null) return adminLocalError('invalid_department_name');
    patch.name = clean;
  } else if (typeof change.active === 'boolean') {
    patch.active = change.active;
  } else {
    return adminLocalError('invalid_value');
  }
  return guardAdmin('updateDepartment', async () => {
    const { data, error } = await sb().from('departments').update(patch).eq('id', id).select(DEPARTMENT_COLS);
    if (error) return { data: null, error: normalizeAdminError(error, 'updateDepartment', DEPT_SQLSTATE) };
    const row = Array.isArray(data) ? pickDepartment(data[0]) : pickDepartment(data);
    if (!row) return adminLocalError('not_found');
    return { data: row, error: null };
  });
}

// ---------------------------------------------------------------------------
// 계약 #68 audit_logs 최근 목록 (관리자 직접 select)
// ---------------------------------------------------------------------------

/**
 * 최근 감사 로그(at desc, 최대 100). prefix 는 AUDIT_ACTION_PREFIXES 중 하나 또는 null(전체).
 * @param {{ prefix?: string|null }} [opts]
 * @returns {Promise<{ data: Array<{ id: number, actor_id: string|null, action: string, target: string|null, detail: any, at: string|null }>|null, error: object|null }>}
 */
export async function adminListAuditLogs({ prefix = null } = {}) {
  if (prefix !== null && prefix !== undefined && prefix !== '' && !AUDIT_ACTION_PREFIXES.includes(prefix)) return adminLocalError('invalid_filter');
  return guardAdmin('adminListAuditLogs', async () => {
    let q = sb().from('audit_logs').select('id,actor_id,action,target,detail,at');
    if (prefix) q = q.like('action', `${prefix}%`);
    const { data, error } = await q.order('at', { ascending: false }).limit(AUDIT_LOG_LIMIT);
    if (error) return { data: null, error: normalizeAdminError(error, 'adminListAuditLogs') };
    const rows = (Array.isArray(data) ? data : [])
      .filter((r) => isPlainObj(r) && typeof r.action === 'string')
      .map((r) => ({ id: finiteOrNull(r.id), actor_id: strOrNull(r.actor_id), action: r.action, target: strOrNull(r.target), detail: r.detail ?? null, at: strOrNull(r.at) }));
    return { data: rows, error: null };
  });
}
