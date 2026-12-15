#!/usr/bin/env node
// =============================================================================
// REST RLS 검증 스크립트 — Node 18+ 내장 fetch 만 사용, npm 의존성 없음
//   M1: AC-01, AC-02, AC-08 (38건)
//   M2: AC-04(승인 전 잠금·승인·재실행 필요), AC-07(저장·재로그인), WS-01(복제·소프트 삭제·삭제 감사),
//       WS-02(save_input 검증), AC-08 확장(타인·관리자·pending·anon 의 RPC·artifacts 접근)
//   AC-04 는 SQL Editor fixture 가 필요: supabase/scripts/m2_fixture_artifacts.sql (없으면 AC04-* 를 SKIP)
//   M3a: AC-12(키 마스킹·연결 테스트·키 교체·10초 간격), AC-13(llm_settings·관리자 RPC·서비스 RPC 거부),
//        AC-16(get_llm_notice·활성 tier 전환), LLM-06(활성 1개·활성 삭제 거부), LLM-09(감사 detail 에 키 없음)
//        가짜 키만 쓴다: 실행마다 'MQ5FAKEKEY-' + 무작위 32자를 메모리에서 만들고 결과에는 끝 4자리만 남긴다.
//        실제 Gemini 키는 다루지 않는다. 실제 설정에는 연결 테스트(--llm-live 일 때 1회)와 활성 복구만 한다.
//        끝에 자기가 만든 [rls_check M3a] 설정을 삭제 RPC 로 지우고 원래 활성 설정을 다시 활성으로 만든다.
//   M3b-1: agent-run(RUN-02~08), get_my_llm_usage(AC15-02), F-17(F17-01) — 가짜 키 설정을 잠깐 활성으로 두고 실행(Google 이 거부, 쿼터 0)
//        --llm-live 이면 실제 활성 설정으로 case-04 분석 1회(RUN-01·PII-01, Gemini 약 3~6회)
//        limits 에 AC15-01(가짜 키 설정, B 의 사용자별 일일 한도), 새 하위 명령 agent(AC10-01, '[M3b AC-10] 잘못된 모델' 설정 필요)
//   M3b-2: 참고문서 DOC-01~06, mask_preview PREV-01, 판정 조정 ADJ-01~03, D 종료 AC05-01 (Gemini 0,
//        fixture supabase/scripts/m3b2_fixture_assessment.sql 필요 — 없으면 ADJ·AC05 SKIP + 후보 출력)
//        --llm-live 이면 계정 B 로 case-01 분석 → 승인 ① → 판정 → 승인 ② → PRD → 승인 ③ (ASSESS-01·PRD-01·APPR-01, Gemini 약 9~16회)
//   M4: 관리자 직접 읽기 0건(F13-01~04, AC08-09'·AC08-21' 기대값 변경), 감사 RPC 열람(AC09-01~05), 운영 집계(ADM04-01),
//        로그인 감사(F06-01·02). Gemini 0 (add_document·mask_preview 는 LLM 없음). 하위 명령 admin-users·ac14 는 아래
//
// 사용법 (프로젝트 루트에서):
//   node supabase/tests/rest/rls_check.mjs signup   # 테스트 계정 가입 + AC-01 우회 시도, 활성화 SQL 출력
//   (SQL Editor 에서 출력된 SQL 또는 supabase/scripts/activate_test_users.sql 실행)
//   node supabase/tests/rest/rls_check.mjs check    # 로그인 후 AC-02, AC-08 요청 실행
//   node supabase/tests/rest/rls_check.mjs          # = all: signup 후 바로 check (계정이 이미 준비돼 있으면 한 번에 끝남)
//   node supabase/tests/rest/rls_check.mjs rotate-password
//   node supabase/tests/rest/rls_check.mjs limits   # SEC-F-12: 계정 B 로 작업 31회 생성 -> 31번째 project_rate_limited
//        # (check 와 1분 이상 간격. 만든 작업은 끝에 소프트 삭제. 기본 실행(all/check)에는 포함되지 않음)
//        # 테스트 계정 4개의 비밀번호를 무작위 32자 값으로 바꾸고 .env 의 TEST_PASSWORD 줄만 교체 (SEC-F-01)
//        # (M3b-1) limits 는 먼저 AC15-01 을 하고(테스트 관리자 active 필요) 그 뒤 SEC-F-12
//   node supabase/tests/rest/rls_check.mjs agent    # M3b-1 AC-10: 잘못된 모델 설정으로 실행 -> 재시도 3회 후 실패 (테스트 관리자 active 필요)
//   node supabase/tests/rest/rls_check.mjs admin-users [--keep-pending]
//        # M4 ADM-01·02·F-10: 일회용 계정 2개 가입({prefix}-m4u-<무작위8>, 비밀번호는 메모리에만) -> 승인·정지·재활성·승격·강등,
//        #   본인 이름·부서 변경, 테스트 부서 추가·수정·비활성, 비활성 부서 가입 거부. finally 에서 승격 계정 강등·정지 보장
//   node supabase/tests/rest/rls_check.mjs ac14     # M4 AC-14: 비활성 'M4 AC-14' 설정 활성 -> A 분석 1회 -> runs.model·setting_id -> 원래 활성 복구
//
// 테스트 관리자는 검증할 때만 켠다 (SEC-F-01, 개발·운영 공용 프로젝트):
//   SQL Editor: supabase/scripts/resume_test_admin.sql -> check -> supabase/scripts/suspend_test_admin.sql
//
// 옵션:
//   --env <path>   .env 경로 (기본: 프로젝트 루트 .env)
//   --out <path>   결과 JSON 경로 (기본: supabase/tests/rest/out/rls_check_result.json)
//   --reuse        all 모드에서 가입 단계를 건너뛰고 기존 계정 재사용
//   --llm-live     check 에서 활성(실제) 설정으로 Edge Function 연결 테스트 1회 (Gemini 실제 호출 1회, AC12-06)
//   --keep-pending admin-users 에서 두 번째 일회용 계정('[M4 QA] 승인 대상')을 pending 으로 남김(QA 화면 승인 시험용)
//
// 필요한 .env 값: SUPABASE_URL, SUPABASE_ANON_KEY, TEST_PASSWORD (20자 이상, 영문 대문자·소문자·숫자 포함 — rotate-password 가 생성)
//   선택: TEST_EMAIL_DOMAIN (기본 example.test), TEST_EMAIL_PREFIX (기본 mq5test)
// 전제: 대시보드 Authentication 에서 Confirm email 이 꺼져 있다.
// service_role 키는 쓰지 않는다. 그런 키가 들어오면 실행을 멈춘다.
// 결과 파일·콘솔에는 토큰·비밀번호를 쓰지 않는다.
//
// 종료 코드: 0 전부 통과 / 1 실패 있음 / 2 계정 준비 필요(SQL 실행, 테스트 관리자 정지 상태 포함) / 3 설정 오류(약한 TEST_PASSWORD 포함)
// =============================================================================

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync, openSync, closeSync, writeSync, fsyncSync, statSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');

// ---------------------------------------------------------------------------
// 인자·환경
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = { mode: 'all', env: resolve(ROOT, '.env'), out: resolve(HERE, 'out', 'rls_check_result.json'), reuse: false, llmLive: false, keepPending: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === 'signup' || a === 'check' || a === 'all' || a === 'rotate-password' || a === 'limits' || a === 'agent' || a === 'admin-users' || a === 'ac14') args.mode = a;
    else if (a === '--llm-live') args.llmLive = true;
    else if (a === '--keep-pending') args.keepPending = true;
    else if (a === '--env') args.env = resolve(process.cwd(), argv[++i] ?? '');
    else if (a === '--out') args.out = resolve(process.cwd(), argv[++i] ?? '');
    else if (a === '--reuse') args.reuse = true;
    else if (a === '-h' || a === '--help') args.help = true;
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  return args;
}

// 간단한 .env 파서: KEY=VALUE, # 주석, export 접두어, 작은/큰따옴표 값
function parseEnvFile(path) {
  const out = {};
  const text = readFileSync(path, 'utf8').replace(/^﻿/, '');
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      const hash = val.indexOf(' #');
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

function isPlaceholder(v) {
  return !v || /^<.*>$/.test(v);
}

// service_role(legacy JWT) 또는 secret key(sb_secret_) 이면 거부
function looksPrivilegedKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      return payload && payload.role === 'service_role';
    } catch {
      return false;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// TEST_PASSWORD 규칙 (SEC-F-01): 20자 이상 + 영문 소문자·대문자·숫자를 모두 포함.
// 저장소 예시 값처럼 짧고 흔한 형태(단어+숫자+기호, 10자 안팎)는 길이 규칙에서 걸린다.
// ---------------------------------------------------------------------------
export const MIN_TEST_PASSWORD_LENGTH = 20;

export function testPasswordProblem(pw) {
  if (!pw || isPlaceholder(pw)) return 'TEST_PASSWORD 가 비었습니다.';
  if (pw.length < MIN_TEST_PASSWORD_LENGTH) return `TEST_PASSWORD 가 ${MIN_TEST_PASSWORD_LENGTH}자 미만입니다.`;
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw)) {
    return 'TEST_PASSWORD 에 영문 소문자·대문자·숫자가 모두 들어 있지 않습니다.';
  }
  return null;
}

const WEAK_PASSWORD_HELP = [
  '테스트 계정 비밀번호가 약하거나 저장소 예시 값일 수 있어 실행을 거부합니다 (SEC-F-01).',
  '현재 .env 의 TEST_PASSWORD 로 테스트 계정에 로그인할 수 있다면 다음 명령으로 무작위 값으로 바꾸세요:',
  '  node supabase/tests/rest/rls_check.mjs rotate-password',
  '(.env.example 의 TEST_PASSWORD 는 빈 값으로 두고, 값은 rotate 명령이 생성합니다.)',
].join('\n');

// 영문 대소문자·숫자만 쓰는 무작위 비밀번호. 특수문자가 없어 .env 파싱(따옴표·#·공백)에 안전하다.
// randomBytes + 거부 샘플링으로 치우침 없이 뽑고, 세 문자군이 모두 들어갈 때까지 다시 뽑는다.
const PW_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; // 62자
export function generateTestPassword(length = 32) {
  if (!Number.isInteger(length) || length < 32) throw new Error('생성 길이는 32 이상이어야 합니다.');
  const limit = 256 - (256 % PW_ALPHABET.length); // 248: 이 값 이상 바이트는 버린다
  for (;;) {
    let out = '';
    while (out.length < length) {
      for (const b of randomBytes(length * 2)) {
        if (b < limit) out += PW_ALPHABET[b % PW_ALPHABET.length];
        if (out.length === length) break;
      }
    }
    if (/[a-z]/.test(out) && /[A-Z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}

// .env 텍스트에서 KEY= 줄(주석이 아닌 것, export 접두어 허용)만 바꾼다. 다른 줄·주석·줄바꿈 형식은 그대로.
// 해당 줄이 없으면 끝에 추가한다. 반환: { text, replaced }
export function replaceEnvValue(text, key, value) {
  if (!/^[A-Za-z0-9]+$/.test(value)) throw new Error('값은 영문·숫자만 허용합니다 (.env 파싱 안전).');
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  const re = new RegExp(`^(\\s*(?:export\\s+)?)${key}(\\s*)=.*$`);
  let replaced = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (m) {
      lines[i] = `${m[1]}${key}${m[2]}=${value}`;
      replaced++;
    }
  }
  if (replaced === 0) {
    if (lines.length && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, `${key}=${value}`);
    else lines.push(`${key}=${value}`);
  }
  return { text: bom + lines.join(eol), replaced };
}

// 같은 디렉터리의 임시 파일({이름}.{pid}.{난수}.tmp — .gitignore 의 .env.* 에 걸림)에 먼저 쓰고(fsync), commit() 때 rename 으로 원자적 교체한다.
// 백업 파일을 만들지 않는다(구 비밀번호가 디스크에 남지 않게). discard() 는 임시 파일만 지운다.
// rotate-password 는 계정 비밀번호를 바꾸기 "전에" 임시 파일을 준비해, 쓰기 자체가 안 되는 환경이면
// 계정을 건드리지 않고 멈춘다.
export function prepareAtomicWrite(path, text) {
  const dir = dirname(path);
  const tmp = resolve(dir, `${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let mode = 0o600;
  try { mode = statSync(path).mode & 0o777; } catch { /* 새 파일 */ }
  let fd;
  try {
    fd = openSync(tmp, 'wx', mode);
    writeSync(fd, text, null, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
  } catch (e) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* 무시 */ } }
    try { unlinkSync(tmp); } catch { /* 없으면 무시 */ }
    throw e;
  }
  let done = false;
  return {
    tmp,
    commit() {
      if (done) throw new Error('이미 처리된 임시 파일');
      renameSync(tmp, path);
      done = true;
    },
    discard() {
      if (done) return;
      try { unlinkSync(tmp); } catch { /* 없으면 무시 */ }
      done = true;
    },
  };
}

export function atomicWriteFile(path, text) {
  const w = prepareAtomicWrite(path, text);
  try { w.commit(); } catch (e) { w.discard(); throw e; }
}

function loadConfig(envPath, { skipPasswordStrength = false } = {}) {
  if (!existsSync(envPath)) {
    throw new ConfigError(`.env 파일이 없습니다: ${envPath}\n.env.example 을 복사해 값을 채우세요.`);
  }
  const fileEnv = parseEnvFile(envPath);
  const get = (k, d) => (process.env[k] ?? fileEnv[k] ?? d);
  const cfg = {
    url: String(get('SUPABASE_URL', '')).replace(/\/+$/, ''),
    anonKey: String(get('SUPABASE_ANON_KEY', '')),
    password: String(get('TEST_PASSWORD', '')),
    domain: String(get('TEST_EMAIL_DOMAIN', 'example.test')) || 'example.test',
    prefix: String(get('TEST_EMAIL_PREFIX', 'mq5test')) || 'mq5test',
  };
  if (isPlaceholder(cfg.url) || !/^https?:\/\//.test(cfg.url)) throw new ConfigError('SUPABASE_URL 이 비었거나 형식이 잘못됐습니다.');
  if (isPlaceholder(cfg.anonKey)) throw new ConfigError('SUPABASE_ANON_KEY 가 비었습니다.');
  if (looksPrivilegedKey(cfg.anonKey)) {
    throw new ConfigError('SUPABASE_ANON_KEY 에 service_role/secret 키가 들어 있습니다. anon(publishable) 키로 바꾸세요. 실행을 중단합니다.');
  }
  if (isPlaceholder(cfg.password)) {
    throw new ConfigError('TEST_PASSWORD 가 비었습니다. 테스트 계정 비밀번호를 .env 에 넣으세요 (값은 rotate-password 가 생성).');
  }
  if (!skipPasswordStrength) {
    const problem = testPasswordProblem(cfg.password);
    if (problem) throw new ConfigError(`${problem}\n${WEAK_PASSWORD_HELP}`);
  }
  cfg.passwordFromProcessEnv = process.env.TEST_PASSWORD !== undefined;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(cfg.prefix)) throw new ConfigError('TEST_EMAIL_PREFIX 는 영문·숫자·._- 만 사용합니다.');
  return cfg;
}

class ConfigError extends Error {}

// ---------------------------------------------------------------------------
// HTTP (토큰은 결과에 남기지 않는다)
// ---------------------------------------------------------------------------
let CFG;
const SECRETS = new Set();

async function http(method, path, { token, body, prefer } = {}) {
  const headers = { apikey: CFG.anonKey, Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  let res;
  try {
    res = await fetch(CFG.url + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    return { status: 0, data: null, networkError: String(e && e.message ? e.message : e) };
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  return { status: res.status, data, date: res.headers.get('date') };
}

// 오류 응답 요약 (PostgREST: {code,message} / GoTrue: {error_code,msg} 또는 {error,error_description})
function errInfo(r) {
  const d = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : {};
  return {
    status: r.status,
    code: d.error_code ?? d.code ?? d.error ?? null,
    message: d.message ?? d.msg ?? d.error_description ?? (r.networkError || null),
  };
}

function rowsInfo(r) {
  return { status: r.status, rows: Array.isArray(r.data) ? r.data.length : null };
}

const ok2xx = (s) => s >= 200 && s < 300;
const denied42501 = (r) => (r.status === 401 || r.status === 403) && errInfo(r).code === '42501';

// ---------------------------------------------------------------------------
// 결과 기록
// ---------------------------------------------------------------------------
const results = [];
function record(id, ac, desc, expected, actual, pass, note) {
  const item = { id, ac, desc, expected, actual, pass: pass === null ? null : Boolean(pass) };
  if (note) item.note = note;
  results.push(item);
  const mark = pass === null ? 'SKIP' : pass ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${id} (${ac}) ${desc}`);
  if (pass === false) console.log(`        expected: ${expected}\n        actual:   ${JSON.stringify(actual)}`);
  if (pass === null && note) console.log(`        ${note}`);
}

// ---------------------------------------------------------------------------
// 계정
// ---------------------------------------------------------------------------
function accountsOf(cfg) {
  const mk = (key, name, extra = {}) => ({ key, name, email: `${cfg.prefix}-${key}@${cfg.domain}`, extra });
  return {
    A: mk('a', 'RLS테스트A'),
    B: mk('b', 'RLS테스트B'),
    ADMIN: mk('admin', 'RLS테스트관리자'),
    // pending 계정은 metadata 로 권한 상승을 시도한다 (무시돼야 정상)
    PENDING: mk('pending', 'RLS테스트대기', { role: 'admin', status: 'active' }),
  };
}

function activationSql(acc) {
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  return `-- SQL Editor 에서 실행 (테스트 계정 활성화, rls_check.mjs 출력)
do $$
declare
  v_active_emails text[] := array[${q(acc.A.email)}, ${q(acc.B.email)}];
  v_admin_emails  text[] := array[${q(acc.ADMIN.email)}];
  r record;
begin
  -- 20261214001500 적용 뒤 사용: 감사는 profiles 트리거가 profile.update(via sql_editor, reason)로 남긴다
  if to_regprocedure('public.profiles_audit_after_update()') is null then
    raise exception '20261214001500_audit_triggers.sql 을 먼저 적용하세요 (감사 트리거 없음)';
  end if;
  perform set_config('app.audit_reason', 'activate_test_users: rls_check 테스트 계정 활성화', true);
  for r in
    select p.user_id, p.email, p.role, p.status,
           (lower(p.email) = any (select lower(x) from unnest(v_admin_emails) as x)) as make_admin
      from public.profiles p
     where lower(p.email) = any (select lower(x) from unnest(v_active_emails || v_admin_emails) as x)
  loop
    update public.profiles
       set status = 'active',
           role   = case when r.make_admin then 'admin' else role end
     where user_id = r.user_id;
  end loop;
end;
$$;
select email, role, status from public.profiles
where lower(email) in (${[acc.A, acc.B, acc.ADMIN, acc.PENDING].map((a) => q(a.email.toLowerCase())).join(', ')})
order by email;`;
}

// ---------------------------------------------------------------------------
// 단계: 부서 조회 (anon)
// ---------------------------------------------------------------------------
async function fetchDepartment() {
  const r = await http('GET', '/rest/v1/departments?select=id,name&active=eq.true&order=name');
  const pass = r.status === 200 && Array.isArray(r.data) && r.data.length > 0;
  record('DEPT-01', 'AC-01', 'anon 으로 활성 부서 목록 조회 (가입 화면 드롭다운)', '200 + 1건 이상', rowsInfo(r), pass,
    pass ? undefined : '부서가 없으면 supabase/seed/departments.sql 을 먼저 실행');
  const r2 = await http('GET', '/rest/v1/departments?select=id&active=eq.false');
  record('DEPT-02', 'ADM-02', 'anon 은 비활성 부서를 볼 수 없음', '200 + 0건', rowsInfo(r2),
    r2.status === 200 && Array.isArray(r2.data) && r2.data.length === 0);
  return pass ? r.data[0] : null;
}

// ---------------------------------------------------------------------------
// 단계: 가입 + AC-01 우회 시도
// ---------------------------------------------------------------------------
async function signUp(email, data) {
  return http('POST', '/auth/v1/signup', { body: { email, password: CFG.password, data } });
}

async function login(email, password = CFG.password) {
  const r = await http('POST', '/auth/v1/token?grant_type=password', { body: { email, password } });
  if (r.status === 200 && r.data && r.data.access_token) {
    SECRETS.add(r.data.access_token);
    if (r.data.refresh_token) SECRETS.add(r.data.refresh_token);
    return { ok: true, token: r.data.access_token, uid: r.data.user && r.data.user.id, info: { status: r.status } };
  }
  return { ok: false, info: errInfo(r) };
}

async function phaseSignup(acc, dept) {
  console.log('\n== 가입 단계 ==');
  for (const [label, a] of Object.entries(acc)) {
    const r = await signUp(a.email, { name: a.name, department_id: dept.id, consent: true, ...a.extra });
    if (r.data && typeof r.data === 'object' && r.data.access_token) SECRETS.add(r.data.access_token);
    if (r.data && typeof r.data === 'object' && r.data.refresh_token) SECRETS.add(r.data.refresh_token);
    const info = errInfo(r);
    const existed = r.status === 422 && info.code === 'user_already_exists';
    const pass = ok2xx(r.status) || existed;
    record(`SIGNUP-${label}`, 'setup', `테스트 계정 가입 ${a.email}${existed ? ' (이미 있음, 재사용)' : ''}`,
      '2xx 또는 422 user_already_exists', ok2xx(r.status) ? { status: r.status } : info, pass,
      pass ? undefined : (info.code === 'email_address_invalid'
        ? 'TEST_EMAIL_DOMAIN 을 실제 형식의 도메인으로 바꾸세요 (README 참고)'
        : 'Confirm email 이 꺼져 있는지, 부서가 있는지 확인'));
  }

  console.log('\n== AC-01 API 우회 시도 (가입이 실패해야 정상) ==');
  const stamp = Date.now().toString(36);
  const bad = [
    ['AC01-01', '부서 없이 가입', { name: '우회시도', consent: true }],
    ['AC01-02', '존재하지 않는 부서 id 로 가입', { name: '우회시도', department_id: '99999999-9999-4999-8999-999999999999', consent: true }],
    ['AC01-03', '부서 id 형식 오류로 가입', { name: '우회시도', department_id: 'not-a-uuid', consent: true }],
    ['AC01-04', '이름 공백으로 가입', { name: '   ', department_id: dept.id, consent: true }],
    ['AC01-05', '동의 없이 가입', { name: '우회시도', department_id: dept.id }],
  ];
  let firstBadEmail = null;
  for (const [id, desc, data] of bad) {
    const email = `${CFG.prefix}-${id.toLowerCase()}-${stamp}@${CFG.domain}`;
    if (!firstBadEmail) firstBadEmail = email;
    const r = await signUp(email, data);
    if (r.data && typeof r.data === 'object' && r.data.access_token) SECRETS.add(r.data.access_token);
    const info = errInfo(r);
    record(id, 'AC-01', desc, '가입 실패 (4xx/5xx, 보통 500 unexpected_failure "Database error saving new user")',
      info, !ok2xx(r.status) && r.status !== 0);
  }
  // 첫 우회 계정이 실제로 만들어지지 않았는지 로그인으로 확인
  const l = await login(firstBadEmail);
  record('AC01-06', 'AC-01', '부서 없이 가입 시도한 이메일로 로그인 -> 계정 없음', '400 invalid_credentials',
    l.info, !l.ok && l.info.status === 400);
}

// ---------------------------------------------------------------------------
// 단계: 검증 (AC-02, AC-08)
// ---------------------------------------------------------------------------
async function getProfile(sess) {
  const r = await http('GET', `/rest/v1/profiles?select=user_id,email,role,status,consent_at,department:departments(id,name)&user_id=eq.${sess.uid}`, { token: sess.token });
  return Array.isArray(r.data) && r.data.length === 1 ? r.data[0] : null;
}

async function phaseCheck(acc, args) {
  console.log('\n== 로그인 ==');
  const sess = {};
  for (const [label, a] of Object.entries(acc)) {
    const l = await login(a.email);
    record(`LOGIN-${label}`, label === 'PENDING' ? 'AC-02' : 'setup', `${a.email} 로그인`, '200 + session', l.info, l.ok,
      l.ok ? undefined : '계정이 없으면 signup 단계를 먼저 실행. 429 이면 5분 후 다시 실행');
    if (l.ok) sess[label] = l;
  }
  if (Object.keys(sess).length < 4) return { ready: false, reason: 'login' };

  const prof = {};
  for (const label of Object.keys(sess)) prof[label] = await getProfile(sess[label]);
  const ready =
    prof.A?.status === 'active' && prof.B?.status === 'active' &&
    prof.ADMIN?.status === 'active' && prof.ADMIN?.role === 'admin';
  const summary = Object.fromEntries(Object.entries(prof).map(([k, p]) => [k, p ? { email: p.email, role: p.role, status: p.status } : null]));
  console.log('\n프로필 상태:', JSON.stringify(summary));
  // 테스트 관리자는 검증하지 않을 때 정지해 둔다(SEC-F-01). 정지 상태면 resume 안내 후 종료 코드 2.
  if (prof.ADMIN?.role === 'admin' && prof.ADMIN?.status === 'suspended') {
    return { ready: false, reason: 'admin_suspended', summary };
  }
  if (!ready) return { ready: false, reason: 'activation', summary };

  // ---- AC-02: pending ----
  console.log('\n== AC-02 (승인 전 사용자) ==');
  const P = sess.PENDING;
  record('AC02-01', 'AC-02', 'pending 로그인 후 본인 프로필 status = pending (화면은 승인 대기로 분기)', "status 'pending'",
    { status: prof.PENDING?.status ?? null }, prof.PENDING?.status === 'pending',
    prof.PENDING?.status === 'pending' ? undefined : 'PENDING 계정이 활성화돼 있으면 테스트 의미가 없음. SQL 로 pending 으로 되돌릴 것');
  record('AC02-02', 'AUTH-04', '가입 metadata 의 role=admin,status=active 시도가 무시됨', "role 'user'",
    { role: prof.PENDING?.role ?? null }, prof.PENDING?.role === 'user');
  record('AC02-03', 'AUTH-05', '가입 시 동의 시각 consent_at 기록', 'consent_at not null',
    { consent_at_present: Boolean(prof.PENDING?.consent_at) }, Boolean(prof.PENDING?.consent_at));

  let r = await http('POST', '/rest/v1/projects', { token: P.token, body: { task_name: '[rls_check] pending 생성 시도' }, prefer: 'return=representation' });
  record('AC02-04', 'AC-02', 'pending 사용자 projects 생성 거부', '403 42501', errInfo(r), denied42501(r));

  r = await http('GET', '/rest/v1/projects?select=id', { token: P.token });
  record('AC02-05', 'AC-02', 'pending 사용자 projects 조회 -> 0건', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

  r = await http('PATCH', `/rest/v1/profiles?user_id=eq.${P.uid}`, { token: P.token, body: { status: 'active' }, prefer: 'return=representation' });
  record('AC02-06', 'AUTH-04', 'pending 사용자가 본인 status 를 active 로 수정 시도 -> 거부', '403 42501 (컬럼 권한)', errInfo(r), denied42501(r));

  r = await http('PATCH', `/rest/v1/profiles?user_id=eq.${P.uid}`, { token: P.token, body: { role: 'admin' }, prefer: 'return=representation' });
  record('AC02-07', 'AUTH-04', 'pending 사용자가 본인 role 을 admin 으로 수정 시도 -> 거부', '403 42501 (컬럼 권한)', errInfo(r), denied42501(r));

  r = await http('POST', '/rest/v1/rpc/admin_update_profile', { token: P.token, body: { p_user_id: P.uid, p_status: 'active' } });
  record('AC02-08', 'AC-02', 'pending 사용자가 admin_update_profile 로 자기 승인 시도 -> 거부', "403 42501 'forbidden'",
    errInfo(r), denied42501(r) && errInfo(r).message === 'forbidden');

  r = await http('POST', '/rest/v1/rpc/record_login', { token: P.token, body: {} });
  record('AC02-09', 'SEC-08', 'pending 사용자 record_login 호출 성공', '2xx', { status: r.status }, ok2xx(r.status));

  r = await http('GET', '/rest/v1/audit_logs?select=id', { token: P.token });
  record('AC02-10', 'SEC-08', '일반 사용자 audit_logs 조회 -> 0건', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

  // ---- AC-08 ----
  console.log('\n== AC-08 (A 토큰으로 B 작업 접근) ==');
  const A = sess.A, B = sess.B, ADM = sess.ADMIN;
  for (const [label, s] of [['A', A], ['B', B], ['ADMIN', ADM]]) {
    r = await http('POST', '/rest/v1/rpc/record_login', { token: s.token, body: {} });
    record(`LOGINLOG-${label}`, 'SEC-08', `${label} record_login`, '2xx', { status: r.status }, ok2xx(r.status));
  }

  const stamp = new Date().toISOString();
  r = await http('POST', '/rest/v1/projects', { token: A.token, body: { task_name: `[rls_check] A 작업 ${stamp}` }, prefer: 'return=representation' });
  const aProj = Array.isArray(r.data) ? r.data[0] : null;
  record('AC08-01', 'WS-01', 'A 가 본인 작업 생성 (owner_id 기본값)', '201 + owner_id = A',
    { status: r.status, owner_is_A: aProj?.owner_id === A.uid, status_value: aProj?.status ?? null },
    r.status === 201 && aProj?.owner_id === A.uid && aProj?.status === 'draft');

  r = await http('POST', '/rest/v1/projects', { token: B.token, body: { task_name: `[rls_check] B 작업 ${stamp}` }, prefer: 'return=representation' });
  const bProj = Array.isArray(r.data) ? r.data[0] : null;
  record('AC08-02', 'WS-01', 'B 가 본인 작업 생성', '201 + owner_id = B',
    { status: r.status, owner_is_B: bProj?.owner_id === B.uid }, r.status === 201 && bProj?.owner_id === B.uid);

  if (!bProj) {
    record('AC08-XX', 'AC-08', 'B 작업이 없어 AC-08 요청을 건너뜀', 'B 작업 생성 성공', null, false);
  } else {
    const bId = bProj.id;
    const bName = bProj.task_name;

    r = await http('GET', `/rest/v1/projects?id=eq.${bId}&select=id,owner_id,task_name`, { token: A.token });
    record('AC08-03', 'AC-08', 'A 토큰으로 B 작업 id 조회 -> 0건', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

    r = await http('GET', '/rest/v1/projects?select=id,owner_id', { token: A.token });
    const others = Array.isArray(r.data) ? r.data.filter((x) => x.owner_id !== A.uid).length : null;
    record('AC08-04', 'AC-08', 'A 토큰으로 전체 조회 시 타인 작업 0건', '200 + 타인 소유 0건', { status: r.status, rows: Array.isArray(r.data) ? r.data.length : null, others },
      r.status === 200 && others === 0);

    r = await http('PATCH', `/rest/v1/projects?id=eq.${bId}`, { token: A.token, body: { task_name: '[rls_check] A 가 바꿈' }, prefer: 'return=representation' });
    record('AC08-05', 'AC-08', 'A 토큰으로 B 작업 수정 -> 0행', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

    r = await http('DELETE', `/rest/v1/projects?id=eq.${bId}`, { token: A.token, prefer: 'return=representation' });
    record('AC08-06', 'AC-08', 'A 토큰으로 B 작업 삭제 -> 0행', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

    r = await http('GET', `/rest/v1/projects?id=eq.${bId}&select=id,task_name`, { token: B.token });
    const still = Array.isArray(r.data) && r.data.length === 1 && r.data[0].task_name === bName;
    record('AC08-07', 'AC-08', 'B 작업이 그대로 남아 있음 (수정·삭제 반영 안 됨)', 'B 조회 1건 + 이름 불변', rowsInfo(r), still);

    r = await http('POST', '/rest/v1/projects', { token: A.token, body: { owner_id: B.uid, task_name: '[rls_check] B 명의 위조' }, prefer: 'return=representation' });
    record('AC08-08', 'AC-08', 'A 토큰으로 owner_id = B 작업 생성 -> 거부', '403 42501', errInfo(r), denied42501(r));

    // M4 기대값 변경(C1·P12, SEC-F-13): 20261214001600 이 projects select 정책에서 관리자 분기를 뺐다.
    //   관리자 열람은 감사되는 admin_view_project(#58)로만 한다(M4 AC09-01·02). 테이블 직접 조회는 RLS 로 걸러져 200 [].
    r = await http('GET', `/rest/v1/projects?id=eq.${bId}&select=id`, { token: ADM.token });
    record('AC08-09', 'AC-08', "관리자 토큰으로 B 작업 직접 조회 -> 0건 (M4: 관리자 열람은 감사 RPC 로만, SEC-F-13)", '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

    r = await http('PATCH', `/rest/v1/projects?id=eq.${bId}`, { token: ADM.token, body: { task_name: '[rls_check] 관리자가 바꿈' }, prefer: 'return=representation' });
    record('AC08-10', 'AC-08', '관리자 토큰으로 B 작업 수정 -> 0행 (읽기 전용)', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);
  }

  if (aProj) {
    r = await http('PATCH', `/rest/v1/projects?id=eq.${aProj.id}`, { token: A.token, body: { grade: 'A' }, prefer: 'return=representation' });
    record('AC08-11', 'SEC-02', 'A 가 본인 작업 grade 직접 수정 -> 거부 (등급은 서버 계산)', '403 42501 (컬럼 권한)', errInfo(r), denied42501(r));
  }

  r = await http('GET', '/rest/v1/projects?select=id');
  record('AC08-12', 'AC-08', '토큰 없이(anon) projects 조회 -> 거부', '401 42501', errInfo(r), denied42501(r));

  r = await http('GET', `/rest/v1/profiles?user_id=eq.${B.uid}&select=user_id`, { token: A.token });
  record('AC08-13', 'AC-08', 'A 토큰으로 B 프로필 조회 -> 0건', '200 []', rowsInfo(r), r.status === 200 && Array.isArray(r.data) && r.data.length === 0);

  r = await http('POST', '/rest/v1/audit_logs', { token: A.token, body: { action: 'fake', target: 'x' } });
  record('AC08-14', 'SEC-08', 'A 토큰으로 audit_logs 직접 insert -> 거부', '403 42501', errInfo(r), denied42501(r));

  // M4: auth.login 은 record_login 이 아니라 auth.sessions 트리거가 남긴다(위 로그인 4회). 다른 감사 행에 밀리지 않게 action 으로 거른다.
  r = await http('GET', '/rest/v1/audit_logs?select=id,action,target,at&action=eq.auth.login&order=at.desc&limit=20', { token: ADM.token });
  const hasLogin = Array.isArray(r.data) && r.data.some((x) => x.action === 'auth.login');
  record('AC08-15', 'SEC-08', '관리자 토큰으로 audit_logs 조회 -> 로그인 기록 확인', '200 + auth.login 1건 이상', rowsInfo(r), r.status === 200 && hasLogin);

  // ---- ADM-01 RPC (상태를 바꾸지 않는 호출만) ----
  console.log('\n== ADM-01 RPC ==');
  r = await http('POST', '/rest/v1/rpc/admin_update_profile', { token: ADM.token, body: { p_user_id: ADM.uid, p_role: 'user' } });
  record('ADM01-01', 'ADM-01', '관리자 자기 role 변경 -> 거부', "403 42501 'cannot_change_own_role'", errInfo(r),
    denied42501(r) && errInfo(r).message === 'cannot_change_own_role');

  r = await http('POST', '/rest/v1/rpc/admin_update_profile', { token: ADM.token, body: { p_user_id: A.uid, p_status: 'bogus' } });
  record('ADM01-02', 'ADM-01', '잘못된 status 값 -> 거부', "400 22023 'invalid_value'", errInfo(r),
    r.status === 400 && errInfo(r).code === '22023' && errInfo(r).message === 'invalid_value');

  r = await http('POST', '/rest/v1/rpc/admin_update_profile', { token: ADM.token, body: { p_user_id: A.uid, p_status: 'active' } });
  const row = r.data && !Array.isArray(r.data) && typeof r.data === 'object' ? r.data : null;
  record('ADM01-03', 'ADM-01', '관리자가 A 를 active 로 갱신(값 동일) -> 갱신 행 1개 반환', '200 + {user_id: A, status: active}',
    { status: r.status, user_id_is_A: row?.user_id === A.uid, status_value: row?.status ?? null },
    r.status === 200 && row?.user_id === A.uid && row?.status === 'active');

  r = await http('POST', '/rest/v1/rpc/admin_update_profile', { token: A.token, body: { p_user_id: B.uid, p_status: 'suspended' } });
  record('ADM01-04', 'ADM-01', '일반 사용자(active) admin_update_profile 호출 -> 거부', "403 42501 'forbidden'", errInfo(r),
    denied42501(r) && errInfo(r).message === 'forbidden');

  // ---- M2 (작업 저장·단계 상태) ----
  await phaseM2(sess, acc);

  // ---- M3a (관리자 LLM 설정) ----
  await phaseM3a(sess, args);

  // ---- M3b-1 (agent-run·실행 로그·한도) ----
  await phaseM3b(sess, args);

  // ---- M3b-2 (참고문서·마스킹 미리보기·판정 조정·D 종료, --llm-live 판정·PRD 흐름) ----
  await phaseM3b2(sess, args);

  // ---- M4 (관리자 열람 감사 RPC·직접 읽기 0건·운영 집계·로그인 감사) ----
  await phaseM4(sess, args, acc);

  return { ready: true, summary };
}

// ---------------------------------------------------------------------------
// M2: 작업 저장·단계 상태·승인 (AC-04, AC-07, WS-01, WS-02, AC-08 확장)
//   계약 #14~#24 (_workspace/M2/01_planner_tasks.md). RPC 오류는 SQLSTATE(code) + 토큰(message)으로 판정하고
//   HTTP 상태로는 판정하지 않는다(PostgREST 매핑: 22023/P0002 -> 400, 55000 -> 500, 42501 -> 401/403).
//   AC-04 는 SQL Editor fixture(supabase/scripts/m2_fixture_artifacts.sql)가 필요하다. 승인 전 fixture 가
//   없으면 AC04-* 를 SKIP 으로 기록하고 안내한다. 실행할 때마다 fixture 1개를 소비한다(승인·입력 수정).
// ---------------------------------------------------------------------------
const PROJECT_COLS = 'id,task_name,status,grade,created_at,updated_at';
const ARTIFACT_COLS = 'id,project_id,stage,version,payload,approved_by,approved_at,created_at,updated_at';

const rpc = (name, token, body) => http('POST', `/rest/v1/rpc/${name}`, { token, body });
const asObj = (r) => (r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : null);
const asRows = (r) => (Array.isArray(r.data) ? r.data : null);
// RPC 오류 판정: 2xx 가 아니고 code(SQLSTATE)·message(토큰) 일치
const rpcErr = (r, code, token) => !ok2xx(r.status) && r.status !== 0 && errInfo(r).code === code && errInfo(r).message === token;
// jsonb 는 키 순서를 자체 규칙으로 바꿔 저장하므로 키를 정렬해 비교한다 (M2 T9에서 발견, 오케스트레이터 수정)
const canonJson = (v) =>
  Array.isArray(v) ? `[${v.map(canonJson).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonJson(v[k])}`).join(',')}}`
  : JSON.stringify(v);
const jsonEq = (a, b) => canonJson(a) === canonJson(b);
// 단계 상태 요약: "1:done 2:current 3:locked/need_approval_1 ..."
function statesStr(r) {
  const rows = asRows(r);
  if (!rows) return null;
  return rows.map((s) => `${s.step}:${s.state}${s.lock_reason ? '/' + s.lock_reason : ''}`).join(' ');
}
function stepOf(r, step) {
  const rows = asRows(r);
  return rows ? rows.find((s) => s.step === step) ?? null : null;
}
function stateInfo(r) {
  return ok2xx(r.status) ? { status: r.status, states: statesStr(r) } : errInfo(r);
}

async function getProject(token, id) {
  const r = await http('GET', `/rest/v1/projects?select=${PROJECT_COLS},deleted_at&id=eq.${id}`, { token });
  return asRows(r)?.[0] ?? null;
}
async function latestArtifact(token, projectId, stage) {
  const r = await http('GET', `/rest/v1/artifacts?select=${ARTIFACT_COLS}&project_id=eq.${projectId}&stage=eq.${stage}&order=version.desc&limit=1`, { token });
  return { r, row: asRows(r)?.[0] ?? null };
}
// AC-07 비교용 스냅샷: 목록(#14)의 해당 행, 최신 입력(#20), 단계 상태(#19)
async function workspaceSnapshot(token, projectId) {
  const list = await http('GET', `/rest/v1/projects?select=${PROJECT_COLS}&deleted_at=is.null&order=updated_at.desc`, { token });
  const proj = asRows(list)?.find((p) => p.id === projectId) ?? null;
  const { row: input } = await latestArtifact(token, projectId, 'input');
  const st = await rpc('project_step_states', token, { p_project_id: projectId });
  return {
    ok: Boolean(proj && input && ok2xx(st.status)),
    project: proj ? { id: proj.id, task_name: proj.task_name, status: proj.status, grade: proj.grade, updated_at: proj.updated_at } : null,
    input: input ? { id: input.id, version: input.version, payload: input.payload, updated_at: input.updated_at } : null,
    states: asRows(st),
  };
}

// 승인 전 fixture 찾기: [M2 fixture] 작업 중 STEP 2 current(분석 있음) & STEP 3 locked
async function findFixture(token) {
  const like = encodeURIComponent('[M2 fixture]*');
  const r = await http('GET', `/rest/v1/projects?select=${PROJECT_COLS}&task_name=like.${like}&deleted_at=is.null&order=created_at.asc`, { token });
  for (const p of asRows(r) ?? []) {
    const st = await rpc('project_step_states', token, { p_project_id: p.id });
    const s2 = stepOf(st, 2), s3 = stepOf(st, 3);
    if (s2 && s2.state === 'current' && s2.artifact_id && s3 && s3.state === 'locked') {
      return { project: p, states: st, inputId: stepOf(st, 1)?.artifact_id ?? null, analysisId: s2.artifact_id };
    }
  }
  return null;
}

async function phaseM2(sess, acc) {
  const B = sess.B, ADM = sess.ADMIN, P = sess.PENDING;
  let A = sess.A;
  const stamp = new Date().toISOString();
  let r;

  // ---- AC-07: 저장 -> 로그아웃 -> 재로그인 ----
  console.log('\n== M2 AC-07 (작업 저장, 재로그인 후 그대로) ==');
  r = await http('POST', `/rest/v1/projects?select=${PROJECT_COLS}`, { token: A.token, body: { task_name: `[rls_check] M2 저장 ${stamp}` }, prefer: 'return=representation' });
  const p7 = asRows(r)?.[0] ?? null;
  record('AC07-00', 'WS-01', 'A 가 M2 저장 확인용 작업 생성 (#15)', '201 + status draft',
    { status: r.status, status_value: p7?.status ?? null }, r.status === 201 && p7?.status === 'draft');

  if (!p7) {
    record('AC07-XX', 'AC-07', '작업이 없어 AC-07·WS-02·AC-08(M2) 항목을 건너뜀', '작업 생성 성공', null, false);
  } else {
    const payload1 = { problem: `[rls_check] 현재 업무 문제점 ${stamp}`, goal: null, doc_ids: [] };
    r = await rpc('save_input', A.token, { p_project_id: p7.id, p_task_name: null, p_payload: payload1 });
    const a1 = asObj(r);
    record('AC07-01', 'AC-07', 'save_input 첫 저장 -> input version 1, payload 그대로 (#21)', '200 + stage input, version 1',
      ok2xx(r.status) ? { status: r.status, stage: a1?.stage, version: a1?.version, payload_same: jsonEq(a1?.payload, payload1) } : errInfo(r),
      r.status === 200 && a1?.stage === 'input' && a1?.version === 1 && jsonEq(a1?.payload, payload1));

    const newName = `[rls_check] M2 저장(이름 변경) ${stamp}`;
    const payload2 = { problem: `${payload1.problem} (수정)`, goal: '[rls_check] 개선 희망', doc_ids: [] };
    r = await rpc('save_input', A.token, { p_project_id: p7.id, p_task_name: newName, p_payload: payload2 });
    const a2 = asObj(r);
    const cnt = await http('GET', `/rest/v1/artifacts?select=id&project_id=eq.${p7.id}&stage=eq.input`, { token: A.token });
    const projNow = await getProject(A.token, p7.id);
    record('AC07-02', 'AC-07', '하위 결과 없이 save_input 2회 -> 같은 행 version 1 유지(행 1개), task_name 갱신', '200 + 같은 id, version 1, input 1행',
      { status: r.status, same_id: a2?.id === a1?.id, version: a2?.version ?? null, input_rows: asRows(cnt)?.length ?? null, task_name_updated: projNow?.task_name === newName },
      r.status === 200 && a1 && a2?.id === a1.id && a2?.version === 1 && asRows(cnt)?.length === 1 && projNow?.task_name === newName);

    const before = await workspaceSnapshot(A.token, p7.id);
    r = await http('POST', '/auth/v1/logout', { token: A.token });
    record('AC07-03', 'AC-07', 'A 로그아웃 (POST /auth/v1/logout)', '204', { status: r.status }, ok2xx(r.status));
    const l = await login(acc.A.email);
    record('AC07-04', 'AC-07', 'A 재로그인', '200 + session', l.info, l.ok);
    if (l.ok) { sess.A = l; A = l; }
    const after = await workspaceSnapshot(A.token, p7.id);
    record('AC07-05', 'AC-07', '재로그인 후 목록(#14)·최신 입력(#20)·단계 상태(#19)가 로그아웃 전과 같음',
      '스냅샷 동일 (task_name, status, input id·version·payload, 5단계 상태)',
      { before_ok: before.ok, after_ok: after.ok, same: jsonEq(before, after), states: after.states ? after.states.map((s) => `${s.step}:${s.state}`).join(' ') : null },
      before.ok && after.ok && jsonEq(before, after));

    // ---- WS-02: save_input 검증 ----
    console.log('\n== M2 WS-02 (save_input 입력 검증) ==');
    const bad = [
      ['WS02-01', '허용 외 키', { p_task_name: null, p_payload: { problem: 'x', extra: 1 } }, '22023', 'invalid_payload'],
      ['WS02-02', 'doc_ids 비어 있지 않음 (M2 업로드 없음)', { p_task_name: null, p_payload: { problem: 'x', doc_ids: ['d1'] } }, '22023', 'invalid_payload'],
      ['WS02-03', 'problem 타입 불일치(숫자)', { p_task_name: null, p_payload: { problem: 1 } }, '22023', 'invalid_payload'],
      ['WS02-04', 'problem 20,001자', { p_task_name: null, p_payload: { problem: 'a'.repeat(20001) } }, '22023', 'payload_too_long'],
      ['WS02-05', 'goal 5,001자', { p_task_name: null, p_payload: { problem: 'x', goal: 'a'.repeat(5001) } }, '22023', 'payload_too_long'],
      ['WS02-06', '업무명 201자', { p_task_name: 'a'.repeat(201), p_payload: { problem: 'x' } }, '22023', 'invalid_task_name'],
      ['WS02-07', '업무명 공백', { p_task_name: '   ', p_payload: { problem: 'x' } }, '22023', 'invalid_task_name'],
    ];
    for (const [id, desc, body, code, token] of bad) {
      r = await rpc('save_input', A.token, { p_project_id: p7.id, ...body });
      record(id, 'WS-02', `save_input ${desc} -> 거부`, `${code} ${token}`, errInfo(r), rpcErr(r, code, token));
    }
    const { row: stillInput } = await latestArtifact(A.token, p7.id, 'input');
    record('WS02-08', 'WS-02', '거부된 저장 뒤 입력 내용 불변', 'version 1 + payload = 두 번째 저장 값',
      { version: stillInput?.version ?? null, payload_same: jsonEq(stillInput?.payload, payload2) },
      stillInput?.version === 1 && jsonEq(stillInput?.payload, payload2));

    // ---- AC-08 확장: 타인·비활성·anon ----
    console.log('\n== M2 AC-08 (B·관리자·pending·anon 이 A 작업에 접근) ==');
    r = await rpc('project_step_states', B.token, { p_project_id: p7.id });
    record('AC08-16', 'AC-08', 'B 가 A 작업 project_step_states -> not_found', 'P0002 not_found', errInfo(r), rpcErr(r, 'P0002', 'not_found'));

    r = await http('GET', `/rest/v1/artifacts?select=id&project_id=eq.${p7.id}`, { token: B.token });
    record('AC08-17', 'AC-08', 'B 가 A 작업 artifacts 조회 -> 0건', '200 []', rowsInfo(r), r.status === 200 && asRows(r)?.length === 0);

    r = await rpc('save_input', B.token, { p_project_id: p7.id, p_task_name: '[rls_check] B 가 바꿈', p_payload: { problem: 'B 가 씀' } });
    const { row: afterB } = await latestArtifact(A.token, p7.id, 'input');
    record('AC08-18', 'AC-08', 'B 가 A 작업 save_input -> not_found, A 입력 불변', 'P0002 not_found + payload 불변',
      { ...errInfo(r), payload_same: jsonEq(afterB?.payload, payload2) }, rpcErr(r, 'P0002', 'not_found') && jsonEq(afterB?.payload, payload2));

    r = await rpc('duplicate_project', B.token, { p_project_id: p7.id });
    record('AC08-19', 'AC-08', 'B 가 A 작업 duplicate_project -> not_found', 'P0002 not_found', errInfo(r), rpcErr(r, 'P0002', 'not_found'));

    r = await rpc('project_step_states', undefined, { p_project_id: p7.id });
    record('AC08-20', 'AC-08', '토큰 없이(anon) project_step_states -> 거부', '401 42501', errInfo(r), denied42501(r));

    // M4 기대값 변경(C1·P12, SEC-F-13): artifacts select 정책도 소유자 분기만. 관리자 열람은 admin_view_project(#58).
    r = await http('GET', `/rest/v1/artifacts?select=id,stage&project_id=eq.${p7.id}`, { token: ADM.token });
    record('AC08-21', 'AC-08', '관리자 토큰으로 A 작업 artifacts 직접 조회 -> 0건 (M4: 감사 RPC 로만, SEC-F-13)', '200 []', rowsInfo(r), r.status === 200 && asRows(r)?.length === 0);

    r = await rpc('save_input', ADM.token, { p_project_id: p7.id, p_task_name: null, p_payload: { problem: '관리자가 씀' } });
    record('AC08-22', 'AC-08', '관리자 토큰으로 A 작업 save_input -> not_found (쓰기 불가)', 'P0002 not_found', errInfo(r), rpcErr(r, 'P0002', 'not_found'));

    r = await rpc('project_step_states', P.token, { p_project_id: p7.id });
    record('AC08-23', 'AC-02', 'pending 사용자 project_step_states -> forbidden', '42501 forbidden', errInfo(r), rpcErr(r, '42501', 'forbidden'));

    r = await rpc('save_input', P.token, { p_project_id: p7.id, p_task_name: null, p_payload: { problem: 'x' } });
    record('AC08-24', 'AC-02', 'pending 사용자 save_input -> forbidden', '42501 forbidden', errInfo(r), rpcErr(r, '42501', 'forbidden'));

    r = await rpc('project_step_states', A.token, { p_project_id: '99999999-9999-4999-8999-999999999999' });
    record('AC08-25', 'AC-08', '없는 작업 project_step_states -> not_found', 'P0002 not_found', errInfo(r), rpcErr(r, 'P0002', 'not_found'));

    r = await http('PATCH', `/rest/v1/projects?id=eq.${p7.id}`, { token: A.token, body: { status: 'analyzed' }, prefer: 'return=representation' });
    record('WS01-01', 'SEC-02', 'A 가 본인 작업 status 직접 수정 -> 거부 (회귀, 상태는 서버 재계산)', '403 42501 (컬럼 권한)', errInfo(r), denied42501(r));
  }

  // ---- AC-04: fixture 로 승인 전 잠김 -> 승인 후 열림 -> 입력 수정 시 재실행 필요 ----
  console.log('\n== M2 AC-04 (승인 ① 전 STEP 3 잠김, fixture) ==');
  const fx = await findFixture(A.token);
  const ac04Ids = ['AC04-01', 'AC04-02', 'AC04-03', 'AC04-04a', 'AC04-04b', 'AC04-04c', 'AC04-04d', 'AC04-05', 'AC04-06', 'AC04-06b', 'AC04-07', 'AC04-08'];
  if (!fx) {
    const note = '승인 전 fixture 없음 — SQL Editor 에서 supabase/scripts/m2_fixture_artifacts.sql 실행 후 다시 check';
    for (const id of ac04Ids) record(id, 'AC-04', 'fixture 필요 (건너뜀)', 'fixture 작업', null, null, note);
  } else {
    const fxId = fx.project.id;
    const s = fx.states;
    record('AC04-01', 'AC-04', 'fixture 작업 project_step_states: STEP 2 current, STEP 3 locked(need_approval_1), 5행', '5행, 2:current 3:locked/need_approval_1',
      stateInfo(s), asRows(s)?.length === 5 && stepOf(s, 2)?.state === 'current' && stepOf(s, 3)?.state === 'locked' && stepOf(s, 3)?.lock_reason === 'need_approval_1');

    r = await rpc('approve_artifact', A.token, { p_artifact_id: fx.inputId });
    record('AC04-02', 'AC-04', 'A 가 input 행 승인 시도 -> invalid_stage', '22023 invalid_stage', errInfo(r), rpcErr(r, '22023', 'invalid_stage'));

    r = await rpc('approve_artifact', B.token, { p_artifact_id: fx.analysisId });
    let an = await latestArtifact(A.token, fxId, 'analysis');
    record('AC04-03', 'AC-04', 'B 가 A 의 fixture 분석 승인 -> not_found, 승인 안 됨', 'P0002 not_found + approved_at null',
      { ...errInfo(r), approved_at_null: an.row ? an.row.approved_at === null : null }, rpcErr(r, 'P0002', 'not_found') && an.row?.approved_at === null);

    r = await http('PATCH', `/rest/v1/artifacts?id=eq.${fx.analysisId}`, { token: A.token, body: { approved_at: new Date().toISOString() }, prefer: 'return=representation' });
    record('AC04-04a', 'AC-04', 'A 가 artifacts.approved_at 직접 PATCH -> 거부 (#23)', '403 42501', errInfo(r), denied42501(r));

    r = await http('POST', '/rest/v1/artifacts', { token: A.token, body: { project_id: fxId, stage: 'analysis', version: 99, payload: { fake: true } }, prefer: 'return=representation' });
    record('AC04-04b', 'AC-04', 'A 가 analysis 직접 insert -> 거부 (#23)', '403 42501', errInfo(r), denied42501(r));

    r = await http('DELETE', `/rest/v1/artifacts?id=eq.${fx.analysisId}`, { token: A.token, prefer: 'return=representation' });
    record('AC04-04c', 'AC-04', 'A 가 artifacts 직접 DELETE -> 거부 (#23)', '403 42501', errInfo(r), denied42501(r));

    r = await http('POST', '/rest/v1/artifacts', { token: ADM.token, body: { project_id: fxId, stage: 'analysis', version: 98, payload: { fake: true } }, prefer: 'return=representation' });
    record('AC04-04d', 'AC-04', '관리자도 artifacts 직접 insert -> 거부 (#23)', '403 42501', errInfo(r), denied42501(r));

    r = await rpc('approve_artifact', P.token, { p_artifact_id: fx.analysisId });
    an = await latestArtifact(A.token, fxId, 'analysis');
    record('AC04-05', 'AC-04', 'pending 사용자 approve_artifact -> forbidden, 승인 안 됨', '42501 forbidden + approved_at null',
      { ...errInfo(r), approved_at_null: an.row ? an.row.approved_at === null : null }, rpcErr(r, '42501', 'forbidden') && an.row?.approved_at === null);

    r = await rpc('approve_artifact', A.token, { p_artifact_id: fx.analysisId });
    const appr = asObj(r);
    let st = await rpc('project_step_states', A.token, { p_project_id: fxId });
    let pj = await getProject(A.token, fxId);
    record('AC04-06', 'AC-04', 'A 가 fixture 분석 승인 ① -> 성공, STEP 2 done, STEP 3 current, status analyzed',
      '200 + approved_by=A, 2:done 3:current, analyzed',
      { status: r.status, approved_by_is_A: appr?.approved_by === A.uid, approved: Boolean(appr?.approved_at), states: statesStr(st), project_status: pj?.status ?? null },
      r.status === 200 && appr?.approved_by === A.uid && Boolean(appr?.approved_at) &&
      stepOf(st, 2)?.state === 'done' && stepOf(st, 3)?.state === 'current' && pj?.status === 'analyzed');

    r = await rpc('approve_artifact', A.token, { p_artifact_id: fx.analysisId });
    record('AC04-06b', 'AC-04', '같은 분석 다시 승인 -> 멱등 (같은 approved_at)', '200 + approved_at 동일',
      ok2xx(r.status) ? { status: r.status, same_approved_at: asObj(r)?.approved_at === appr?.approved_at } : errInfo(r),
      r.status === 200 && Boolean(appr) && asObj(r)?.approved_at === appr.approved_at);

    const { row: fxInput } = await latestArtifact(A.token, fxId, 'input');
    const fxPayload = {
      problem: `${fxInput?.payload?.problem ?? ''} (rls_check 수정 ${stamp})`,
      goal: fxInput?.payload?.goal ?? null,
      doc_ids: [],
    };
    r = await rpc('save_input', A.token, { p_project_id: fxId, p_task_name: null, p_payload: fxPayload });
    const v2 = asObj(r);
    st = await rpc('project_step_states', A.token, { p_project_id: fxId });
    pj = await getProject(A.token, fxId);
    record('AC04-07', 'AC-04', '승인 뒤 STEP 1 문제점 수정 -> input version 2, STEP 2 stale, STEP 3 locked, status draft',
      '200 + version 2, 2:stale 3:locked, draft',
      { status: r.status, version: v2?.version ?? null, states: statesStr(st), project_status: pj?.status ?? null },
      r.status === 200 && v2?.version === 2 && stepOf(st, 2)?.state === 'stale' && stepOf(st, 3)?.state === 'locked' && pj?.status === 'draft');

    r = await rpc('approve_artifact', A.token, { p_artifact_id: fx.analysisId });
    record('AC04-08', 'AC-04', '이전 분석 다시 승인 -> stale', '55000 stale', errInfo(r), rpcErr(r, '55000', 'stale'));
  }

  // ---- WS-01: 복제·소프트 삭제·삭제 감사 ----
  console.log('\n== M2 WS-01 (복제, 소프트 삭제, 삭제 감사) ==');
  const srcId = fx?.project?.id ?? p7?.id ?? null;
  if (!srcId) {
    record('WS01-XX', 'WS-01', '복제할 원본 작업이 없어 건너뜀', '원본 작업', null, false);
    return;
  }
  const src = await getProject(A.token, srcId);
  const { row: srcInput } = await latestArtifact(A.token, srcId, 'input');
  r = await rpc('duplicate_project', A.token, { p_project_id: srcId });
  const dup = asObj(r);
  let dupArts = null;
  if (dup?.id) {
    const ar = await http('GET', `/rest/v1/artifacts?select=stage,version,payload,approved_at&project_id=eq.${dup.id}`, { token: A.token });
    dupArts = asRows(ar);
  }
  const expectName = src ? `${src.task_name.slice(0, 200 - ' (복사본)'.length)} (복사본)` : null;
  record('WS01-02', 'WS-01', `A 가 본인 작업 복제 (${fx ? 'fixture' : 'AC-07 작업'}) -> 새 작업 draft, 최신 input 만 version 1 로 복사 (#18)`,
    '200 + task_name 원본+" (복사본)", draft, artifacts = [input v1 (원본 최신 payload), 미승인]',
    ok2xx(r.status)
      ? { status: r.status, name_ok: dup?.task_name === expectName, status_value: dup?.status ?? null, grade: dup?.grade ?? null,
          artifacts: dupArts ? dupArts.map((a) => `${a.stage}:v${a.version}${a.approved_at ? ':approved' : ''}`) : null,
          payload_same: Boolean(dupArts?.[0]) && jsonEq(dupArts[0].payload, srcInput?.payload) }
      : errInfo(r),
    r.status === 200 && dup?.task_name === expectName && dup?.status === 'draft' && dup?.grade === null &&
    dupArts?.length === 1 && dupArts[0].stage === 'input' && dupArts[0].version === 1 && dupArts[0].approved_at === null &&
    jsonEq(dupArts[0].payload, srcInput?.payload));

  if (!dup?.id) {
    record('WS01-XX', 'WS-01', '복제본이 없어 소프트 삭제 항목을 건너뜀', '복제 성공', null, false);
    return;
  }

  r = await http('PATCH', `/rest/v1/projects?id=eq.${dup.id}&deleted_at=is.null&select=id`, { token: A.token, body: { deleted_at: '2000-01-01T00:00:00Z' }, prefer: 'return=representation' });
  const delRows = asRows(r);
  const dupNow = await getProject(A.token, dup.id);
  const delMs = dupNow?.deleted_at ? Date.parse(dupNow.deleted_at) : NaN;
  const nearNow = Number.isFinite(delMs) && Math.abs(delMs - Date.now()) < 10 * 60 * 1000;
  record('WS01-03', 'WS-01', 'A 가 복제본 소프트 삭제 (과거 시각 전송) -> 1행, deleted_at 은 서버 now() (#17)', '200 [{id}] + deleted_at ≈ 현재(±10분)',
    { status: r.status, rows: delRows?.length ?? null, deleted_at_near_now: nearNow }, r.status === 200 && delRows?.length === 1 && nearNow);

  r = await http('GET', `/rest/v1/projects?select=id&deleted_at=is.null&order=updated_at.desc`, { token: A.token });
  record('WS01-04', 'WS-01', '목록(#14)에서 삭제한 작업이 빠짐', '200 + 삭제 작업 없음',
    { status: r.status, contains_deleted: asRows(r)?.some((x) => x.id === dup.id) ?? null }, r.status === 200 && asRows(r)?.some((x) => x.id === dup.id) === false);

  r = await http('PATCH', `/rest/v1/projects?id=eq.${dup.id}`, { token: A.token, body: { deleted_at: null }, prefer: 'return=representation' });
  record('WS01-05', 'WS-01', '삭제한 작업 되살리기 (deleted_at=null) -> 거부', '55000 project_deleted', errInfo(r), rpcErr(r, '55000', 'project_deleted'));

  r = await http('PATCH', `/rest/v1/projects?id=eq.${dup.id}`, { token: A.token, body: { task_name: '[rls_check] 삭제 후 수정' }, prefer: 'return=representation' });
  record('WS01-06', 'WS-01', '삭제한 작업 업무명 수정 -> 거부', '55000 project_deleted', errInfo(r), rpcErr(r, '55000', 'project_deleted'));

  r = await rpc('save_input', A.token, { p_project_id: dup.id, p_task_name: null, p_payload: { problem: 'x' } });
  record('WS01-07', 'WS-01', '삭제한 작업 save_input -> project_deleted', '55000 project_deleted', errInfo(r), rpcErr(r, '55000', 'project_deleted'));

  r = await rpc('project_step_states', A.token, { p_project_id: dup.id });
  record('WS01-08', 'WS-01', '삭제한 작업 project_step_states -> not_found', 'P0002 not_found', errInfo(r), rpcErr(r, 'P0002', 'not_found'));

  r = await rpc('duplicate_project', A.token, { p_project_id: dup.id });
  record('WS01-09', 'WS-01', '삭제한 작업 duplicate_project -> not_found', 'P0002 not_found', errInfo(r), rpcErr(r, 'P0002', 'not_found'));

  r = await http('GET', `/rest/v1/audit_logs?select=actor_id,action,target,detail&action=eq.project.delete&target=eq.${dup.id}`, { token: ADM.token });
  const logs = asRows(r);
  const log = logs?.[0] ?? null;
  record('WS01-10', 'SEC-08', '관리자 토큰으로 project.delete 감사 1건 확인 (actor=A, detail={owner_id} 만) (#24)', '200 + 1건',
    { status: r.status, rows: logs?.length ?? null, actor_is_A: log?.actor_id === A.uid, detail_keys: log?.detail ? Object.keys(log.detail) : null, owner_is_A: log?.detail?.owner_id === A.uid },
    r.status === 200 && logs?.length === 1 && log.actor_id === A.uid && log.detail?.owner_id === A.uid && jsonEq(Object.keys(log.detail), ['owner_id']));

  r = await http('GET', `/rest/v1/audit_logs?select=id&action=eq.project.delete`, { token: B.token });
  record('WS01-11', 'SEC-08', '일반 사용자 project.delete 감사 조회 -> 0건 (#24)', '200 []', rowsInfo(r), r.status === 200 && asRows(r)?.length === 0);
}

// ---------------------------------------------------------------------------
// M3a: 관리자 LLM 설정 (AC-12, AC-13, AC-16, LLM-06, LLM-09) — 계약 #26~#36 (_workspace/M3a/01_planner_tasks.md)
//   가짜 키만 쓴다(MQ5FAKEKEY- + 무작위 32자, 메모리에서만). SECRETS 에 넣어 결과 파일·콘솔에 섞이면 저장을 멈춘다.
//   결과에는 끝 4자리만 남긴다. 실제 설정(활성)에는 연결 테스트(--llm-live)와 활성 복구만 한다.
//   끝(finally)에 자기가 만든 [rls_check M3a] 설정을 지우고, 원래 활성 설정을 다시 활성으로 만든다.
//   Gemini 호출: 가짜 키 설정 연결 테스트 1회(Google 이 거부, 우리 한도 소비 없음) + --llm-live 1회.
// ---------------------------------------------------------------------------
const M3A_PREFIX = '[rls_check M3a]';
const FAKE_KEY_PREFIX = 'MQ5FAKEKEY-';
const DUMMY_UUID = '99999999-9999-4999-8999-999999999999';
const fnCall = (name, token, body, method = 'POST') => http(method, `/functions/v1/${name}`, { token, body });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 끝 4자리가 이름·모델 등 감사 detail 에 들어갈 문자열과 겹치지 않는 가짜 키 (detail 검사 오탐 방지)
function makeFakeKey(avoid) {
  for (;;) {
    const k = FAKE_KEY_PREFIX + generateTestPassword(32);
    if (!avoid.includes(k.slice(-4))) {
      SECRETS.add(k);
      return k;
    }
  }
}
const maskedOf = (k) => '••••' + k.slice(-4);
// 응답 전체(JSON 문자열)에 가짜 키 접두어·원문·끝 6자리 조각이 없는지 (끝 4자리는 key_masked 로 허용)
function noKeyLeak(value, keys) {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  if (s.includes('MQ5FAKEKEY') || s.includes('AIza')) return false;
  return keys.every((k) => !s.includes(k) && !s.includes(k.slice(-6)));
}
const noSecretFields = (o) => Boolean(o) && typeof o === 'object' && !('key_secret_id' in o) && !('key_hint' in o) && !('api_key' in o);
const brief = (r) => `${r.status} ${errInfo(r).code ?? ''} ${errInfo(r).message ?? ''}`.trim();

async function m3aList(token) {
  const r = await rpc('admin_list_llm_settings', token, {});
  return { r, rows: asRows(r) };
}

async function phaseM3a(sess, args) {
  const A = sess.A, ADM = sess.ADMIN, P = sess.PENDING;
  const stamp = new Date().toISOString();
  const nameFree = `${M3A_PREFIX} free ${stamp}`;
  const namePaid = `${M3A_PREFIX} paid ${stamp}`;
  const avoid = [nameFree, namePaid, stamp, 'gemini-2.5-flash-lite', M3A_PREFIX].join('|');
  const kFree = makeFakeKey(avoid);
  const kRot = makeFakeKey(avoid);
  const kPaid = makeFakeKey(avoid);
  const kVal = makeFakeKey(avoid);
  const allKeys = [kFree, kRot, kPaid, kVal];
  const created = new Set();
  const st = { origActiveId: null, switched: false, baseline: null };
  let r;

  try {
    // ---- AC-13: 직접 접근·관리자 RPC·서비스 RPC 거부 ----
    console.log('\n== M3a AC-13 (llm_settings 직접 접근·관리자 RPC·서비스 RPC 거부) ==');
    r = await http('GET', '/rest/v1/llm_settings?select=*', { token: A.token });
    record('AC13-01', 'AC-13', '일반 사용자(A) llm_settings 직접 조회 -> 거부 (#35)', '403 42501', errInfo(r), r.status === 403 && errInfo(r).code === '42501');
    r = await http('GET', '/rest/v1/llm_settings?select=*');
    record('AC13-02', 'AC-13', '토큰 없이(anon) llm_settings 조회 -> 거부 (#35)', '401 42501', errInfo(r), r.status === 401 && errInfo(r).code === '42501');
    r = await http('GET', '/rest/v1/llm_settings?select=*', { token: ADM.token });
    record('AC13-03', 'AC-13', '관리자도 llm_settings 직접 조회 -> 거부 (RPC 로만, #35)', '403 42501', errInfo(r), r.status === 403 && errInfo(r).code === '42501');

    const adminCalls = [
      ['admin_list_llm_settings', {}],
      ['admin_create_llm_setting', { p_name: `${M3A_PREFIX} forbidden ${stamp}`, p_provider: 'gemini', p_model: 'gemini-2.5-flash', p_api_key: kVal }],
      ['admin_update_llm_setting', { p_id: DUMMY_UUID, p_rpm: 5 }],
      ['admin_rotate_llm_key', { p_id: DUMMY_UUID, p_api_key: kVal }],
      ['admin_activate_llm_setting', { p_id: DUMMY_UUID }],
      ['admin_delete_llm_setting', { p_id: DUMMY_UUID }],
    ];
    for (const [id, label, s] of [['AC13-04a', '일반 사용자(A)', A], ['AC13-04b', 'pending', P]]) {
      const actual = {};
      let pass = true;
      for (const [fn, body] of adminCalls) {
        const x = await rpc(fn, s.token, body);
        actual[fn] = brief(x);
        pass = pass && rpcErr(x, '42501', 'forbidden') && noKeyLeak(x.data, allKeys);
      }
      record(id, 'AC-13', `${label} 관리자 RPC #26~#31 6개 -> 모두 forbidden`, '각 42501 forbidden', actual, pass);
    }

    const svcCalls = [
      ['llm_claim_test', { p_setting_id: DUMMY_UUID }],
      ['llm_record_test', { p_setting_id: DUMMY_UUID, p_ok: true, p_latency_ms: 1, p_error: null }],
    ];
    for (const [id, label, token, status] of [['AC13-05a', '일반 사용자(A)', A.token, 403], ['AC13-05b', '관리자', ADM.token, 403], ['AC13-05c', 'anon', undefined, 401]]) {
      const actual = {};
      let pass = true;
      for (const [fn, body] of svcCalls) {
        const x = await rpc(fn, token, body);
        actual[fn] = brief(x);
        pass = pass && x.status === status && errInfo(x).code === '42501' && !JSON.stringify(x.data ?? null).includes('api_key');
      }
      record(id, 'AC-13', `${label} 서비스 전용 RPC llm_claim_test·llm_record_test -> 거부 (#34)`, `각 ${status} 42501`, actual, pass);
    }

    for (const [id, label, token] of [['AC13-06a', '일반 사용자(A)', A.token], ['AC13-06b', '관리자', ADM.token]]) {
      const post = await http('POST', '/rest/v1/llm_settings', { token, body: { name: `${M3A_PREFIX} direct`, provider: 'gemini', model: 'x' }, prefer: 'return=representation' });
      const patch = await http('PATCH', `/rest/v1/llm_settings?id=eq.${DUMMY_UUID}`, { token, body: { tier: 'paid' }, prefer: 'return=representation' });
      const del = await http('DELETE', `/rest/v1/llm_settings?id=eq.${DUMMY_UUID}`, { token, prefer: 'return=representation' });
      record(id, 'AC-13', `${label} llm_settings 직접 POST/PATCH/DELETE -> 거부 (#35)`, '각 403 42501',
        { post: brief(post), patch: brief(patch), delete: brief(del) },
        [post, patch, del].every((x) => x.status === 403 && errInfo(x).code === '42501'));
    }

    // ---- 관리자 목록·공지 기준값 ----
    console.log('\n== M3a AC-16 (get_llm_notice 기준값) ==');
    const l0 = await m3aList(ADM.token);
    st.origActiveId = l0.rows?.find((x) => x.is_active)?.id ?? null;
    record('M3A-00', 'setup', '관리자 admin_list_llm_settings (#26) -> 배열, 행마다 key_secret_id·key_hint 없음',
      '200 + 배열, 활성 0~1개', { status: l0.r.status, rows: l0.rows?.length ?? null, active: l0.rows?.filter((x) => x.is_active).length ?? null, orig_active_present: Boolean(st.origActiveId) },
      l0.r.status === 200 && Array.isArray(l0.rows) && l0.rows.every(noSecretFields) && l0.rows.filter((x) => x.is_active).length <= 1);

    const nAnon = await rpc('get_llm_notice', undefined, {});
    const nA = await rpc('get_llm_notice', A.token, {});
    const nAdm = await rpc('get_llm_notice', ADM.token, {});
    const n0 = asObj(nAnon);
    st.baseline = n0;
    const shapeOk = Boolean(n0) && jsonEq(Object.keys(n0).sort(), ['active', 'tier']) &&
      (n0.active === true ? ['free', 'paid'].includes(n0.tier) : n0.active === false && n0.tier === null);
    record('AC16-01', 'AC-16', 'anon·A·관리자 get_llm_notice (#32) -> 세 응답 같음, 키는 active·tier 만, 활성 여부가 목록과 일치',
      '200 x3 + 동일 + {active, tier}', { statuses: [nAnon.status, nA.status, nAdm.status], anon: n0, same: jsonEq(n0, asObj(nA)) && jsonEq(n0, asObj(nAdm)) },
      [nAnon, nA, nAdm].every((x) => x.status === 200) && shapeOk && jsonEq(n0, asObj(nA)) && jsonEq(n0, asObj(nAdm)) &&
      n0.active === Boolean(st.origActiveId));

    // ---- AC-12: 입력 검증 ----
    console.log('\n== M3a AC-12 (입력 검증·가짜 키 설정·마스킹·연결 테스트·키 교체) ==');
    const base = { p_name: `${M3A_PREFIX} v ${stamp}`, p_provider: 'gemini', p_model: 'gemini-2.5-flash', p_api_key: kVal };
    const bad = [
      ['AC12-07a', '모델 ../x', { ...base, p_model: '../x' }, '22023', 'invalid_model'],
      ['AC12-07b', '모델에 URL', { ...base, p_model: 'https://evil.example/x' }, '22023', 'invalid_model'],
      ['AC12-07c', '짧은 키(16자)', { ...base, p_api_key: 'MQ5FAKEKEY-short' }, '22023', 'invalid_api_key_format'],
      ['AC12-07d', '키 중간에 공백', { ...base, p_api_key: `${kVal.slice(0, 15)} ${kVal.slice(15)}` }, '22023', 'invalid_api_key_format'],
      ['AC12-07e', 'provider 허용 외', { ...base, p_provider: 'mistral' }, '22023', 'invalid_provider'],
      ['AC12-07f', '사용자별 일일 > 일일', { ...base, p_daily_limit: 100, p_per_user_daily_limit: 101 }, '22023', 'invalid_limit'],
      ['AC12-07g', 'tier 허용 외', { ...base, p_tier: 'gold' }, '22023', 'invalid_tier'],
      ['AC12-07h', '이름 공백', { ...base, p_name: '   ' }, '22023', 'invalid_name'],
      ['AC12-07i', '단계별 모델 허용 외 키', { ...base, p_stage_models: { other: 'gemini-2.5-flash' } }, '22023', 'invalid_stage_models'],
    ];
    for (const [id, desc, body, code, token] of bad) {
      r = await rpc('admin_create_llm_setting', ADM.token, body);
      if (asObj(r)?.id) created.add(asObj(r).id);
      record(id, 'AC-12', `#27 ${desc} -> 거부, 응답에 키 없음`, `${code} ${token}`, errInfo(r), rpcErr(r, code, token) && noKeyLeak(r.data, allKeys));
    }

    // ---- AC12-01: 생성 -> 목록 마스킹 ----
    r = await rpc('admin_create_llm_setting', ADM.token, {
      p_name: nameFree, p_provider: 'gemini', p_model: 'gemini-2.5-flash', p_stage_models: {}, p_tier: 'free',
      p_rpm: 10, p_daily_limit: 250, p_per_user_daily_limit: 20, p_api_key: kFree,
    });
    const s1 = asObj(r);
    if (s1?.id) created.add(s1.id);
    let lst = await m3aList(ADM.token);
    let s1row = lst.rows?.find((x) => x.id === s1?.id) ?? null;
    record('AC12-01', 'AC-12', '관리자 가짜 키로 설정 생성(#27) -> 목록(#26): key_masked = •••• + 끝 4자리, 키 원문·key_secret_id 없음',
      '200 + key_masked 일치 + 비활성 + 응답·목록 전체에 키 0회',
      { status: r.status, key_last4: kFree.slice(-4), key_masked_ok: s1?.key_masked === maskedOf(kFree) && s1row?.key_masked === maskedOf(kFree),
        secret_fields_absent: noSecretFields(s1) && noSecretFields(s1row), is_active: s1?.is_active ?? null,
        leak_free: noKeyLeak(r.data, allKeys) && noKeyLeak(lst.r.data, allKeys) },
      r.status === 200 && s1?.key_masked === maskedOf(kFree) && s1row?.key_masked === maskedOf(kFree) && noSecretFields(s1) &&
      noSecretFields(s1row) && s1?.is_active === false && noKeyLeak(r.data, allKeys) && noKeyLeak(lst.r.data, allKeys));
    if (!s1?.id) {
      record('AC12-XX', 'AC-12', '가짜 키 설정이 없어 나머지 M3a 항목을 건너뜀', '생성 성공', errInfo(r), false);
      return;
    }

    r = await rpc('admin_create_llm_setting', ADM.token, { ...base, p_name: nameFree.toUpperCase() });
    if (asObj(r)?.id) created.add(asObj(r).id);
    record('AC12-07j', 'AC-12', '#27 이름 중복(대소문자만 다름) -> 거부', '23505 duplicate_name', errInfo(r), rpcErr(r, '23505', 'duplicate_name'));
    r = await rpc('admin_update_llm_setting', ADM.token, { p_id: s1.id, p_provider: 'openai' });
    record('AC12-07k', 'AC-12', '#28 provider 변경 시도 -> 거부', '22023 invalid_provider', errInfo(r), rpcErr(r, '22023', 'invalid_provider'));

    // ---- AC12-05, 09: Edge Function 인증·요청 형식 ----
    const testBody = { action: 'test', setting_id: s1.id };
    const fA = await fnCall('llm-proxy', A.token, testBody);
    const fP = await fnCall('llm-proxy', P.token, testBody);
    const fN = await fnCall('llm-proxy', undefined, testBody);
    record('AC12-05', 'AC-12', 'llm-proxy test (#33): 일반 사용자 / pending / 토큰 없음 -> 거부', '403 / 403 / 401',
      { A: brief(fA), pending: brief(fP), no_token: fN.status }, fA.status === 403 && fP.status === 403 && fN.status === 401);
    r = await fnCall('llm-proxy', ADM.token, { action: 'generate', setting_id: s1.id });
    record('AC12-09a', 'AC-12', 'llm-proxy 허용 외 action -> 400 bad_request', '400 bad_request', errInfo(r), r.status === 400 && errInfo(r).code === 'bad_request');
    r = await fnCall('llm-proxy', ADM.token, { action: 'test', setting_id: '../x' });
    record('AC12-09b', 'AC-12', 'llm-proxy setting_id 형식 오류 -> 400 bad_request', '400 bad_request', errInfo(r), r.status === 400 && errInfo(r).code === 'bad_request');
    r = await fnCall('llm-proxy', ADM.token, { action: 'test', setting_id: DUMMY_UUID });
    record('AC12-09c', 'AC-12', 'llm-proxy 없는 설정 -> 404 not_found', '404 not_found', errInfo(r), r.status === 404 && errInfo(r).code === 'not_found');
    r = await fnCall('llm-proxy', ADM.token, undefined, 'GET');
    record('AC12-09d', 'AC-12', 'llm-proxy GET -> 405 method_not_allowed', '405 method_not_allowed', errInfo(r), r.status === 405 && errInfo(r).code === 'method_not_allowed');

    // ---- AC12-03, 04: 가짜 키 연결 테스트 -> invalid_key, 10초 안 재요청 -> 429 ----
    r = await fnCall('llm-proxy', ADM.token, testBody);
    const t1 = asObj(r);
    lst = await m3aList(ADM.token);
    s1row = lst.rows?.find((x) => x.id === s1.id) ?? null;
    record('AC12-03', 'AC-12', '가짜 키 설정 연결 테스트(#33) -> ok:false invalid_key, 응답에 키 없음, 목록 last_test_* 기록',
      "200 {ok:false, error_code:'invalid_key', latency_ms} + last_test_ok=false, last_test_error=invalid_key",
      { status: r.status, body: t1, leak_free: noKeyLeak(r.data, allKeys), last_test_ok: s1row?.last_test_ok ?? null, last_test_error: s1row?.last_test_error ?? null },
      r.status === 200 && t1?.ok === false && t1?.error_code === 'invalid_key' && Number.isInteger(t1?.latency_ms) &&
      jsonEq(Object.keys(t1).sort(), ['error_code', 'latency_ms', 'ok']) && noKeyLeak(r.data, allKeys) &&
      s1row?.last_test_ok === false && s1row?.last_test_error === 'invalid_key' && Boolean(s1row?.last_test_at));

    r = await fnCall('llm-proxy', ADM.token, testBody);
    const ra = asObj(r)?.retry_after;
    record('AC12-04', 'AC-12', '10초 안 같은 설정 재시험 -> 429 test_throttled + retry_after(1~10초)', '429 {error:test_throttled, retry_after}',
      { status: r.status, body: asObj(r) }, r.status === 429 && errInfo(r).code === 'test_throttled' && Number.isInteger(ra) && ra >= 1 && ra <= 10);

    // ---- AC12-10: 수정 ----
    r = await rpc('admin_update_llm_setting', ADM.token, {
      p_id: s1.id, p_rpm: 5, p_model: 'gemini-2.5-flash-lite', p_stage_models: { analyze: 'gemini-2.5-flash-lite', prd: '' },
    });
    const u1 = asObj(r);
    record('AC12-10', 'LLM-02', '설정 수정(#28): rpm·모델·단계별 모델(빈 값은 빠짐) 반영, 연결 테스트 기록 유지',
      '200 + rpm 5, model flash-lite, stage_models {analyze}, last_test_error 유지',
      ok2xx(r.status) ? { status: r.status, rpm: u1?.rpm, model: u1?.model, stage_models: u1?.stage_models, last_test_error: u1?.last_test_error } : errInfo(r),
      r.status === 200 && u1?.rpm === 5 && u1?.model === 'gemini-2.5-flash-lite' && jsonEq(u1?.stage_models, { analyze: 'gemini-2.5-flash-lite' }) &&
      u1?.last_test_error === 'invalid_key' && noSecretFields(u1));

    // ---- AC12-02: 키 교체 ----
    r = await rpc('admin_rotate_llm_key', ADM.token, { p_id: s1.id, p_api_key: kRot });
    const rot = asObj(r);
    lst = await m3aList(ADM.token);
    s1row = lst.rows?.find((x) => x.id === s1.id) ?? null;
    const rotNull = Boolean(rot) && [rot.last_test_at, rot.last_test_ok, rot.last_test_latency_ms, rot.last_test_error].every((v) => v === null);
    record('AC12-02', 'AC-12', '키 교체(#29) -> key_masked 변경, last_test_* null, 응답·목록에 새·옛 키 없음',
      '200 + key_masked = •••• + 새 키 끝 4자리 + last_test_* null',
      { status: r.status, new_last4: kRot.slice(-4), key_masked_ok: rot?.key_masked === maskedOf(kRot) && s1row?.key_masked === maskedOf(kRot),
        last_test_null: rotNull, leak_free: noKeyLeak(r.data, allKeys) && noKeyLeak(lst.r.data, allKeys) },
      r.status === 200 && rot?.key_masked === maskedOf(kRot) && s1row?.key_masked === maskedOf(kRot) && rotNull &&
      noSecretFields(rot) && noKeyLeak(r.data, allKeys) && noKeyLeak(lst.r.data, allKeys));

    // ---- AC12-06: 실제 활성 설정 연결 테스트 (--llm-live, Gemini 실제 호출 1회) ----
    if (!args.llmLive) {
      record('AC12-06', 'AC-12', '실제 활성 설정 연결 테스트 (건너뜀)', '--llm-live', null, null, '--llm-live 없이 실행 — Gemini 실제 호출을 하지 않음');
    } else if (!st.origActiveId) {
      record('AC12-06', 'AC-12', '실제 활성 설정 연결 테스트 (건너뜀)', '활성 설정', null, null, '활성 설정 없음 — T10(실제 키 입력·활성 지정) 먼저');
    } else {
      r = await fnCall('llm-proxy', ADM.token, { action: 'test', setting_id: st.origActiveId });
      const live = asObj(r);
      lst = await m3aList(ADM.token);
      const orow = lst.rows?.find((x) => x.id === st.origActiveId) ?? null;
      record('AC12-06', 'AC-12', '(--llm-live) 실제 활성 설정 연결 테스트(#33) -> ok:true, latency_ms > 0, 목록 last_test_ok=true',
        '200 {ok:true, provider, model, latency_ms>0}',
        { status: r.status, ok: live?.ok ?? null, error: live?.error_code ?? errInfo(r).code ?? null, provider: live?.provider ?? null, model: live?.model ?? null,
          latency_ms: live?.latency_ms ?? null, last_test_ok: orow?.last_test_ok ?? null, leak_free: noKeyLeak(r.data, allKeys) },
        r.status === 200 && live?.ok === true && live?.latency_ms > 0 && orow?.last_test_ok === true && noKeyLeak(r.data, allKeys));
    }

    // ---- AC-16 / LLM-06: paid 설정 활성 -> 공지 -> 활성 삭제 거부 -> 원래 설정 복구 -> 삭제 ----
    console.log('\n== M3a AC-16 / LLM-06 (활성 전환·복구) ==');
    let s2 = null;
    if (!st.origActiveId) {
      for (const id of ['AC16-02', 'LLM06-01', 'LLM06-02', 'AC16-03', 'LLM06-03']) {
        record(id, id.startsWith('AC16') ? 'AC-16' : 'LLM-06', '활성 전환 항목 (건너뜀)', '원래 활성 설정', null, null,
          '활성 설정 없음 — 테스트 설정을 활성으로 남기지 않기 위해 건너뜀. T10 뒤 다시 check');
      }
    } else {
      r = await rpc('admin_create_llm_setting', ADM.token, {
        p_name: namePaid, p_provider: 'gemini', p_model: 'gemini-2.5-flash', p_stage_models: {}, p_tier: 'paid', p_api_key: kPaid,
      });
      s2 = asObj(r);
      if (s2?.id) created.add(s2.id);
      if (!s2?.id) {
        record('AC16-XX', 'AC-16', 'paid 가짜 키 설정 생성 실패 — 활성 전환 항목을 건너뜀', '생성 성공', errInfo(r), false);
        s2 = null;
      } else {
        r = await rpc('admin_activate_llm_setting', ADM.token, { p_id: s2.id });
        if (ok2xx(r.status)) st.switched = true;
        const nPaid = await rpc('get_llm_notice', undefined, {});
        record('AC16-02', 'AC-16', 'paid 설정 활성(#30) -> get_llm_notice = {active:true, tier:paid}', "200 + {active:true, tier:'paid'}",
          { activate: brief(r), is_active: asObj(r)?.is_active ?? null, notice: asObj(nPaid) },
          r.status === 200 && asObj(r)?.is_active === true && jsonEq(asObj(nPaid), { active: true, tier: 'paid' }));

        lst = await m3aList(ADM.token);
        const actives = lst.rows?.filter((x) => x.is_active) ?? [];
        record('LLM06-01', 'LLM-06', '활성 지정 뒤 활성 행 정확히 1개(= paid 설정), 활성이 목록 맨 앞', '활성 1개 + 맨 앞',
          { active_count: actives.length, active_is_paid: actives[0]?.id === s2.id, first_is_active: lst.rows?.[0]?.id === s2.id },
          actives.length === 1 && actives[0].id === s2.id && lst.rows?.[0]?.id === s2.id);

        r = await rpc('admin_delete_llm_setting', ADM.token, { p_id: s2.id });
        record('LLM06-02', 'LLM-06', '활성 설정 삭제(#31) -> 거부', '55000 setting_active', errInfo(r), rpcErr(r, '55000', 'setting_active'));

        r = await rpc('admin_activate_llm_setting', ADM.token, { p_id: st.origActiveId });
        if (ok2xx(r.status) && asObj(r)?.is_active === true) st.switched = false;
        const nBack = await rpc('get_llm_notice', undefined, {});
        record('AC16-03', 'AC-16', '원래 활성 설정 복구(#30) -> get_llm_notice 가 기준값과 같음', '200 + 기준값',
          { activate: brief(r), notice: asObj(nBack), baseline: st.baseline },
          r.status === 200 && asObj(r)?.is_active === true && jsonEq(asObj(nBack), st.baseline));

        r = await rpc('admin_delete_llm_setting', ADM.token, { p_id: s2.id });
        lst = await m3aList(ADM.token);
        const gone2 = Boolean(lst.rows) && !lst.rows.some((x) => x.id === s2.id);
        if (ok2xx(r.status)) created.delete(s2.id);
        record('LLM06-03', 'LLM-06', '비활성이 된 paid 설정 삭제(#31) -> {id}, 목록에서 사라짐', '200 {id} + 목록 없음',
          { status: r.status, id_ok: asObj(r)?.id === s2.id, gone: gone2 }, r.status === 200 && asObj(r)?.id === s2.id && gone2);
      }
    }

    // ---- AC12-11: 가짜 키 설정 삭제 ----
    r = await rpc('admin_delete_llm_setting', ADM.token, { p_id: s1.id });
    lst = await m3aList(ADM.token);
    const gone1 = Boolean(lst.rows) && !lst.rows.some((x) => x.id === s1.id);
    if (ok2xx(r.status)) created.delete(s1.id);
    record('AC12-11', 'AC-12', '가짜 키 설정 삭제(#31) -> {id}, 목록에서 사라짐 (Vault 비밀 삭제는 m3a_key_leak_check.sql 로 확인)', '200 {id} + 목록 없음',
      { status: r.status, id_ok: asObj(r)?.id === s1.id, gone: gone1 }, r.status === 200 && asObj(r)?.id === s1.id && gone1);

    // ---- AC12-08: 감사 (#36) ----
    console.log('\n== M3a LLM-09 (감사 로그) ==');
    const ids = [s1.id, s2?.id].filter(Boolean);
    r = await http('GET', `/rest/v1/audit_logs?select=actor_id,action,target,detail&action=like.llm_setting.*&target=in.(${ids.join(',')})&order=id.asc`, { token: ADM.token });
    const logs = asRows(r) ?? [];
    const actions = [...new Set(logs.map((x) => x.action))].sort();
    const need = ['llm_setting.create', 'llm_setting.delete', 'llm_setting.key_rotate', 'llm_setting.update', ...(s2 ? ['llm_setting.activate', 'llm_setting.deactivate'] : [])];
    const details = JSON.stringify(logs.map((x) => x.detail));
    const detailClean = noKeyLeak(details, allKeys) && allKeys.every((k) => !details.includes(k.slice(-4))) &&
      !/key_secret_id|key_hint|api_key/.test(details);
    record('AC12-08', 'LLM-09', '관리자 audit_logs llm_setting.* -> 행위별 1건 이상, actor=관리자, detail 에 키·끝 4자리·key_secret_id 0회',
      `${need.join(', ')} 각 1건 이상 + detail 깨끗`,
      { status: r.status, rows: logs.length, actions, missing: need.filter((a) => !actions.includes(a)), actor_all_admin: logs.every((x) => x.actor_id === ADM.uid), detail_clean: detailClean },
      r.status === 200 && need.every((a) => actions.includes(a)) && logs.every((x) => x.actor_id === ADM.uid) && detailClean);

    r = await http('GET', '/rest/v1/audit_logs?select=id&action=like.llm_setting.*', { token: A.token });
    record('AC13-07', 'AC-13', '일반 사용자 llm_setting 감사 조회 -> 0건 (#36)', '200 []', rowsInfo(r), r.status === 200 && asRows(r)?.length === 0);
  } finally {
    await m3aCleanup(ADM, st, created);
  }
}

// 자기가 만든 설정 삭제 + 원래 활성 복구. 이전 실행이 남긴 [rls_check M3a] 설정(비활성)도 지운다.
async function m3aCleanup(ADM, st, created) {
  const notes = [];
  let ok = true;
  if (st.switched && st.origActiveId) {
    const r = await rpc('admin_activate_llm_setting', ADM.token, { p_id: st.origActiveId });
    if (ok2xx(r.status)) st.switched = false;
    else { ok = false; notes.push(`원래 활성 설정 복구 실패(${brief(r)}) — 관리자 화면에서 실제 설정을 다시 활성으로 지정`); }
  }
  const { r: lr, rows } = await m3aList(ADM.token);
  if (!rows) {
    ok = false;
    notes.push(`목록 조회 실패(${brief(lr)})`);
  } else {
    const targets = rows.filter((x) => created.has(x.id) || (typeof x.name === 'string' && x.name.startsWith(M3A_PREFIX)));
    let deleted = 0;
    for (const t of targets) {
      if (t.is_active) { ok = false; notes.push(`활성 상태라 지우지 못함: ${t.id} — cleanup_test_data.sql`); continue; }
      const d = await rpc('admin_delete_llm_setting', ADM.token, { p_id: t.id });
      if (ok2xx(d.status)) deleted++;
      else { ok = false; notes.push(`삭제 실패 ${t.id}: ${brief(d)}`); }
    }
    notes.push(`정리 대상 ${targets.length}개, 삭제 ${deleted}개`);
    if (st.origActiveId) {
      const after = await m3aList(ADM.token);
      const active = after.rows?.find((x) => x.is_active)?.id ?? null;
      if (active !== st.origActiveId) { ok = false; notes.push('원래 활성 설정이 활성이 아님'); }
    }
  }
  record('M3A-CLEANUP', 'setup', '[rls_check M3a] 설정 삭제 + 원래 활성 설정 복구', '남은 테스트 설정 0 + 원래 활성 유지', { notes }, ok,
    ok ? undefined : notes.join(' / '));
}

// ---------------------------------------------------------------------------
// M3b-1: 에이전트 실행(agent-run, 계약 #43~#50) · 실행 로그 · 호출 한도 (AC-03, AC-10, AC-15, SEC-02, SEC-05, SEC-F-17)
//   check:   RUN-02~07, AC15-02, F17-01 (+ 가짜 키 설정을 잠깐 활성으로 둔 RUN-04·RUN-06·RUN-08) / --llm-live: RUN-01, PII-01
//   limits:  AC15-01 (가짜 키 설정, per_user_daily_limit = B 사용량+1)
//   agent:   AC10-01 (사용자가 만든 '[M3b AC-10] 잘못된 모델' 설정을 잠깐 활성 -> 실행 -> 바로 원래 활성 복구)
//   가짜 키 설정으로 시작한 실행은 첫 plan 호출에서 Google 이 키를 거부한다(invalid_key, 쿼터 0 — 작업표 C8).
//   service_role 키는 쓰지 않는다. F11-01~03(서비스 역할 가드)은 REST 로 확인할 수 없어 pgTAP(artifact_guard.test.sql) 몫이다.
// ---------------------------------------------------------------------------
const M3B_PREFIX = '[rls_check M3b]';
const AC10_SETTING_NAME = '[M3b AC-10] 잘못된 모델';
const AC10_MODEL = 'gemini-nonexistent-model';
const RUN_COLS = 'id,project_id,stage,status,provider,model,prompt_version,iteration,tokens_in,tokens_out,error_code,error_message,cancel_requested,started_at,ended_at';
const LOG_COLS = 'seq,type,tool,summary,payload,latency_ms,tokens_in,tokens_out,created_at';
const SERVICE_RPCS = [
  ['agent_start_run', { p_user_id: DUMMY_UUID, p_project_id: DUMMY_UUID, p_stage: 'analyze', p_prompt_version: 'plan.v1+analyze.v1' }],
  ['agent_save_artifact', { p_run_id: DUMMY_UUID, p_stage: 'analysis', p_payload: {} }],
  ['agent_finish_run', { p_run_id: DUMMY_UUID, p_status: 'failed', p_error_code: null, p_error_message: null, p_audit_action: null }],
  ['llm_claim_for_run', { p_run_id: DUMMY_UUID }],
  ['llm_consume', { p_user_id: DUMMY_UUID, p_run_id: DUMMY_UUID, p_setting_id: DUMMY_UUID, p_kind: 'generate' }],
];

function evalCase(n) {
  return JSON.parse(readFileSync(resolve(ROOT, 'eval', 'cases', `case-0${n}.json`), 'utf8'));
}

async function m3bProject(token, name, c) {
  const r = await http('POST', '/rest/v1/projects?select=id', { token, body: { task_name: name.slice(0, 200) }, prefer: 'return=representation' });
  const id = asRows(r)?.[0]?.id ?? null;
  if (!id) return { id: null, info: errInfo(r) };
  const s = await rpc('save_input', token, { p_project_id: id, p_task_name: null, p_payload: { problem: c.problem, goal: c.goal ?? null, doc_ids: [] } });
  return { id, info: ok2xx(s.status) ? null : errInfo(s) };
}

async function getRunRow(token, runId, withState = false) {
  const r = await http('GET', `/rest/v1/runs?select=${RUN_COLS}${withState ? ',state' : ''}&id=eq.${runId}`, { token });
  return { r, row: asRows(r)?.[0] ?? null };
}

async function getRunLogs(token, runId) {
  const r = await http('GET', `/rest/v1/run_logs?select=${LOG_COLS}&run_id=eq.${runId}&order=seq.asc`, { token });
  return { r, rows: asRows(r) };
}

async function pollRun(token, runId, maxMs) {
  const until = Date.now() + maxMs;
  let last = null;
  while (Date.now() < until) {
    last = (await getRunRow(token, runId)).row;
    if (last && last.status !== 'running') return last;
    await sleep(2000);
  }
  return last;
}

function startRun(token, projectId, stage = 'analyze') {
  return fnCall('agent-run', token, { action: 'start', project_id: projectId, stage });
}

async function softDelete(token, ids) {
  const list = ids.filter(Boolean);
  if (!list.length) return;
  await http('PATCH', `/rest/v1/projects?id=in.(${list.join(',')})&deleted_at=is.null`, { token, body: { deleted_at: new Date().toISOString() } });
}

async function rawFetch(method, path, headers) {
  try {
    const res = await fetch(CFG.url + path, { method, headers: { apikey: CFG.anonKey, ...headers } });
    await res.text();
    return { status: res.status, allowOrigin: res.headers.get('access-control-allow-origin') };
  } catch (e) {
    return { status: 0, allowOrigin: null };
  }
}

// 서버 시각 기준 현재 분의 초(Date 헤더). 분 경계에 걸리지 않게 기다릴 때 쓴다.
async function waitEarlyInMinute(token, maxSecond) {
  for (let i = 0; i < 3; i++) {
    const r = await http('GET', '/rest/v1/projects?select=id&limit=1', { token });
    const now = Date.parse(r.date ?? '') || Date.now();
    const sec = new Date(now).getUTCSeconds();
    if (sec <= maxSecond) return;
    const waitMs = (61 - sec) * 1000;
    console.log(`분 경계를 피하려고 ${Math.ceil(waitMs / 1000)}초 기다립니다`);
    await sleep(waitMs);
  }
}

// 가짜 키 설정을 만들어 잠깐 활성으로 두고 fn 실행 -> finally 원래 활성 복구 + 삭제.
// 원래 활성 설정이 없으면 테스트 설정을 활성으로 남기지 않기 위해 실행하지 않는다(null 반환).
async function withFakeActive(ADM, label, opts, fn) {
  const { rows } = await m3aList(ADM.token);
  const origActiveId = rows?.find((x) => x.is_active)?.id ?? null;
  if (!origActiveId) return { skipped: '활성 설정 없음 — 테스트 설정을 활성으로 남기지 않기 위해 건너뜀' };
  const stamp = new Date().toISOString();
  const name = `${M3B_PREFIX} ${label} ${stamp}`;
  const key = makeFakeKey([name, stamp, M3B_PREFIX].join('|'));
  const c = await rpc('admin_create_llm_setting', ADM.token, {
    p_name: name, p_provider: 'gemini', p_model: 'gemini-2.5-flash-lite', p_stage_models: {}, p_tier: 'free',
    p_rpm: opts.rpm ?? 10, p_daily_limit: opts.daily ?? 1000, p_per_user_daily_limit: opts.perUser ?? 1000, p_api_key: key,
  });
  const fake = asObj(c);
  if (!fake?.id) return { skipped: `가짜 설정 생성 실패(${brief(c)})` };
  let restored = false;
  const notes = [];
  try {
    const a = await rpc('admin_activate_llm_setting', ADM.token, { p_id: fake.id });
    if (!ok2xx(a.status)) return { skipped: `가짜 설정 활성 실패(${brief(a)})` };
    const out = await fn(fake, { key, restore: async () => {
      if (restored) return true;
      const b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: origActiveId });
      restored = ok2xx(b.status);
      if (!restored) notes.push(`복구 실패 ${brief(b)}`);
      return restored;
    } });
    return { out, fake };
  } finally {
    if (!restored) {
      const b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: origActiveId });
      restored = ok2xx(b.status);
      if (!restored) notes.push(`복구 실패 ${brief(b)}`);
    }
    const d = await rpc('admin_delete_llm_setting', ADM.token, { p_id: fake.id });
    const after = await m3aList(ADM.token);
    const activeNow = after.rows?.find((x) => x.is_active)?.id ?? null;
    record(`M3B-CLEANUP-${label}`, 'setup', `${label}: 원래 활성 설정 복구 + 가짜 설정 삭제`, '원래 활성 유지 + 삭제 200',
      { restored, delete: brief(d), active_is_original: activeNow === origActiveId, notes },
      restored && ok2xx(d.status) && activeNow === origActiveId,
      restored ? undefined : '관리자 화면에서 실제 설정을 다시 활성으로 지정하세요');
  }
}

async function phaseM3b(sess, args) {
  const A = sess.A, B = sess.B, ADM = sess.ADMIN, P = sess.PENDING;
  const stamp = new Date().toISOString();
  const created = { A: [], B: [] };
  let r;
  console.log('\n== M3b-1 agent-run (인증·본문·잠금·권한) ==');
  try {
    const c1 = evalCase(1);
    const pa = await m3bProject(A.token, `${M3B_PREFIX} A ${stamp}`, c1);
    const pb = await m3bProject(B.token, `${M3B_PREFIX} B ${stamp}`, c1);
    created.A.push(pa.id); created.B.push(pb.id);
    record('RUN-00', 'setup', 'A·B 작업 생성 + 입력 저장(평가셋 case-01)', '두 작업 + save_input 성공',
      { A: pa.id ? (pa.info ?? 'ok') : pa.info, B: pb.id ? (pb.info ?? 'ok') : pb.info }, Boolean(pa.id && pb.id && !pa.info && !pb.info));
    if (!pa.id || !pb.id) return;

    // ---- RUN-07: 인증·CORS·메서드·본문 ----
    const n1 = await fnCall('agent-run', undefined, { action: 'start', project_id: pa.id, stage: 'analyze' });
    const opt = await rawFetch('OPTIONS', '/functions/v1/agent-run', { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' });
    const g = await fnCall('agent-run', A.token, undefined, 'GET');
    const b1 = await fnCall('agent-run', A.token, { action: 'start', project_id: '../x', stage: 'analyze' });
    const b2 = await fnCall('agent-run', A.token, { action: 'start', project_id: pa.id, stage: 'deploy' });
    const b3 = await fnCall('agent-run', A.token, { action: 'generate', project_id: pa.id, stage: 'analyze' });
    const pd = await startRun(P.token, pa.id);
    record('RUN-07', 'AC-03', 'agent-run: 토큰 없음 401 / OPTIONS 204+ACAO / GET 405 / 형식 오류 400 bad_request / 단계 오류 400 invalid_stage / action 오류 400 / pending 403',
      '401 / 204 / 405 / 400 / 400 / 400 / 403',
      { no_token: n1.status, options: opt, get: brief(g), bad_id: brief(b1), bad_stage: brief(b2), bad_action: brief(b3), pending: brief(pd) },
      n1.status === 401 && opt.status === 204 && opt.allowOrigin === 'http://localhost:5173' && g.status === 405 &&
      b1.status === 400 && errInfo(b1).code === 'bad_request' && b2.status === 400 && errInfo(b2).code === 'invalid_stage' &&
      b3.status === 400 && errInfo(b3).code === 'bad_request' && pd.status === 403 && errInfo(pd).code === 'forbidden');

    // ---- RUN-05: 승인 ① 전 assess -> 409 stage_locked ----
    r = await startRun(A.token, pa.id, 'assess');
    record('RUN-05', 'AC-03', 'A: 승인 ① 전 assess 시작 -> 409 stage_locked (#48)', '409 stage_locked', { status: r.status, body: asObj(r) },
      r.status === 409 && errInfo(r).code === 'stage_locked');

    // ---- RUN-02b: 타인 작업으로 시작 -> 404 ----
    r = await startRun(B.token, pa.id);
    record('RUN-02b', 'AC-08', 'B: A 작업으로 agent-run start -> 404 not_found (run 생성 없음)', '404 not_found', { status: r.status, body: asObj(r) },
      r.status === 404 && errInfo(r).code === 'not_found');
    r = await startRun(A.token, DUMMY_UUID);
    record('RUN-02c', 'AC-08', 'A: 없는 작업으로 start -> 404 not_found', '404 not_found', { status: r.status }, r.status === 404 && errInfo(r).code === 'not_found');

    // ---- RUN-03: authenticated 직접 쓰기·서비스 RPC 거부 ----
    const li = await http('POST', '/rest/v1/run_logs', { token: A.token, body: { run_id: DUMMY_UUID, seq: 1, type: 'approval', summary: 'x' } });
    const ru = await http('PATCH', `/rest/v1/runs?id=eq.${DUMMY_UUID}`, { token: A.token, body: { status: 'completed' }, prefer: 'return=representation' });
    const ri = await http('POST', '/rest/v1/runs', { token: A.token, body: { project_id: pa.id, stage: 'analyze', provider: 'gemini', model: 'x' } });
    const svc = {};
    let svcOk = true;
    for (const [fn, body] of SERVICE_RPCS) {
      const x = await rpc(fn, A.token, body);
      const y = await rpc(fn, undefined, body);
      svc[fn] = `${brief(x)} / anon ${y.status}`;
      svcOk = svcOk && x.status === 403 && errInfo(x).code === '42501' && y.status === 401 && !JSON.stringify(x.data ?? null).includes('api_key');
    }
    record('RUN-03', 'SEC-02', 'A: run_logs insert·runs update·runs insert 직접 -> 42501, 서비스 전용 RPC 5종(A 403·anon 401, 42501)',
      '각 42501', { run_logs_insert: brief(li), runs_update: brief(ru), runs_insert: brief(ri), service_rpcs: svc },
      [li, ru, ri].every((x) => (x.status === 401 || x.status === 403) && errInfo(x).code === '42501') && svcOk);

    // ---- AC15-02: get_my_llm_usage ----
    const uA = await rpc('get_my_llm_usage', A.token, {});
    const uB = await rpc('get_my_llm_usage', B.token, {});
    const uN = await rpc('get_my_llm_usage', undefined, {});
    const uP = await rpc('get_my_llm_usage', P.token, {});
    const shape = (o) => Boolean(o) && jsonEq(Object.keys(o).sort(), ['active', 'limit', 'reset_at', 'used']) && Number.isInteger(o.used) &&
      /^\d{4}-\d{2}-\d{2}T00:00:00\+09:00$/.test(o.reset_at) && (o.active ? Number.isInteger(o.limit) : o.limit === null);
    record('AC15-02', 'AC-15', 'get_my_llm_usage(#50): A·B 본인 값({used,limit,reset_at,active}만), anon 401, pending 42501',
      '200 x2 + 형태 + 401 + 403', { A: asObj(uA), B: asObj(uB), anon: uN.status, pending: brief(uP) },
      uA.status === 200 && uB.status === 200 && shape(asObj(uA)) && shape(asObj(uB)) && uN.status === 401 &&
      errInfo(uP).code === '42501');

    // ---- F17-01: 키 교체 직후에도 10초 간격 유지 ----
    {
      const fname = `${M3B_PREFIX} f17 ${stamp}`;
      const k1 = makeFakeKey([fname, stamp].join('|'));
      const k2 = makeFakeKey([fname, stamp].join('|'));
      const c = await rpc('admin_create_llm_setting', ADM.token, { p_name: fname, p_provider: 'gemini', p_model: 'gemini-2.5-flash-lite', p_api_key: k1 });
      const s = asObj(c);
      if (!s?.id) {
        record('F17-01', 'SEC-F-17', 'F-17 설정 생성 실패', '생성 성공', errInfo(c), false);
      } else {
        const t1 = await fnCall('llm-proxy', ADM.token, { action: 'test', setting_id: s.id });
        const rot = await rpc('admin_rotate_llm_key', ADM.token, { p_id: s.id, p_api_key: k2 });
        const t2 = await fnCall('llm-proxy', ADM.token, { action: 'test', setting_id: s.id });
        const ra = asObj(t2)?.retry_after;
        record('F17-01', 'SEC-F-17', '관리자: 연결 테스트(가짜 키 invalid_key) -> 키 교체 -> 즉시 재시험 -> 429 test_throttled(간격 유지), 응답에 키 없음',
          '200 ok:false + 200 교체 + 429 test_throttled retry_after 1~10',
          { test1: asObj(t1), rotate: brief(rot), test2: { status: t2.status, body: asObj(t2) } },
          t1.status === 200 && asObj(t1)?.ok === false && ok2xx(rot.status) && t2.status === 429 && errInfo(t2).code === 'test_throttled' &&
          Number.isInteger(ra) && ra >= 1 && ra <= 10 && noKeyLeak([t1.data, rot.data, t2.data], [k1, k2]));
        await rpc('admin_delete_llm_setting', ADM.token, { p_id: s.id });
      }
    }

    // ---- 가짜 키 설정 활성 구간: RUN-04·RUN-08·RUN-02a·RUN-06 ----
    console.log('\n== M3b-1 실행 흐름 (가짜 키 설정을 잠깐 활성 — Google 이 키를 거부, 쿼터 0) ==');
    await waitEarlyInMinute(A.token, 30);
    const w = await withFakeActive(ADM, 'runs', { rpm: 1 }, async (fake) => {
      // RUN-04: 동시 시작 2건
      const [s1, s2] = await Promise.all([startRun(A.token, pa.id), startRun(A.token, pa.id)]);
      const accepted = [s1, s2].filter((x) => x.status === 202);
      const conflict = [s1, s2].filter((x) => x.status === 409 && errInfo(x).code === 'run_in_progress');
      record('RUN-04', 'AC-03', 'A: 같은 작업 동시 start 2건 -> 202 1건 + 409 run_in_progress 1건 (#48, 프로젝트당 running 1개)',
        '202 + 409', { statuses: [s1.status, s2.status], errors: [errInfo(s1).code, errInfo(s2).code] }, accepted.length === 1 && conflict.length === 1);
      const run1 = asObj(accepted[0] ?? {});
      if (!run1?.run_id) return;
      const k202 = Object.keys(run1).sort();
      const row1 = await pollRun(A.token, run1.run_id, 45_000);
      const { rows: logs1 } = await getRunLogs(A.token, run1.run_id);
      const types = [...new Set((logs1 ?? []).map((l) => `${l.type}:${l.tool ?? '-'}`))];
      const finalErr = (logs1 ?? []).find((l) => l.type === 'error' && l.payload?.final === true);
      record('RUN-08', 'AC-03', '가짜 키 실행: 202 {run_id,status,provider,model} -> 자동 마스킹 로그 -> plan 호출 invalid_key -> failed, 최종 error 로그, runs 스냅샷 = 가짜 설정 모델',
        "202 키 4개 + status failed + error_code invalid_key + mask_pii tool_call/observe + final error",
        { keys_202: k202, provider: run1.provider, model: run1.model, run: row1 ? { status: row1.status, error_code: row1.error_code, model: row1.model, iteration: row1.iteration } : null,
          log_types: types, final_error: finalErr?.payload?.error_code ?? null },
        jsonEq(k202, ['model', 'provider', 'run_id', 'status']) && run1.status === 'running' && run1.provider === 'gemini' &&
        run1.model === fake.model && row1?.status === 'failed' && row1?.error_code === 'invalid_key' && row1?.model === fake.model &&
        types.includes('tool_call:mask_pii') && types.includes('observe:mask_pii') && finalErr?.payload?.error_code === 'invalid_key' &&
        noKeyLeak([run1, row1, logs1], []));

      // RUN-02a: B 가 A 의 run·로그 조회 / 취소
      const bRun = await getRunRow(B.token, run1.run_id);
      const bLogs = await getRunLogs(B.token, run1.run_id);
      const bCancel = await rpc('cancel_run', B.token, { p_run_id: run1.run_id });
      const aCancel = await rpc('cancel_run', A.token, { p_run_id: run1.run_id });
      record('RUN-02a', 'AC-08', 'B: A 의 runs·run_logs 조회 -> [] / cancel_run -> not_found, A: 끝난 run 취소 -> 그대로(멱등)',
        '[] / [] / P0002 not_found / 200 status failed', { b_run: rowsInfo(bRun.r), b_logs: rowsInfo(bLogs.r), b_cancel: brief(bCancel), a_cancel: asObj(aCancel)?.status ?? brief(aCancel) },
        bRun.r.status === 200 && asRows(bRun.r)?.length === 0 && bLogs.r.status === 200 && bLogs.rows?.length === 0 &&
        rpcErr(bCancel, 'P0002', 'not_found') && aCancel.status === 200 && asObj(aCancel)?.status === 'failed');

      // RUN-06: 분당 한도(rpm 1)에 걸려 기다리는 실행을 취소
      const s3 = await startRun(B.token, pb.id);
      const run2 = asObj(s3);
      if (s3.status !== 202 || !run2?.run_id) {
        record('RUN-06', 'AGT-04', '실행 중 취소 (시작 실패)', '202', brief(s3), false);
        return;
      }
      let waiting = false;
      for (let i = 0; i < 6 && !waiting; i++) {
        await sleep(1500);
        const { rows } = await getRunLogs(B.token, run2.run_id);
        waiting = (rows ?? []).some((l) => l.type === 'error' && l.payload?.error_code === 'rate_limited' && l.payload?.source === 'llm_usage');
        const st = (await getRunRow(B.token, run2.run_id)).row;
        if (st && st.status !== 'running') break;
      }
      const cancel = await rpc('cancel_run', B.token, { p_run_id: run2.run_id });
      const row2 = await pollRun(B.token, run2.run_id, 30_000);
      const n1l = (await getRunLogs(B.token, run2.run_id)).rows?.length ?? null;
      await sleep(3000);
      const n2l = (await getRunLogs(B.token, run2.run_id)).rows?.length ?? null;
      if (!waiting && row2?.status !== 'cancelled') {
        record('RUN-06', 'AGT-04', '실행 중 취소 (분 경계로 대기 상태를 만들지 못함)', 'rate_limited 대기 중 취소', { run: row2?.status, error_code: row2?.error_code }, null,
          '분당 카운터 분 경계에 걸려 대기 구간이 생기지 않았습니다. check 를 다시 실행하거나 QA UI 로 확인');
      } else {
        record('RUN-06', 'AGT-04', 'B: 분당 한도 대기 중인 실행 cancel_run(#43) -> cancel_requested -> run cancelled, 이후 로그 증가 없음',
          'cancel 200 + status cancelled + 로그 수 불변', { cancel: { status: cancel.status, cancel_requested: asObj(cancel)?.cancel_requested ?? null },
            run: row2 ? { status: row2.status, error_code: row2.error_code } : null, logs_after_end: [n1l, n2l] },
          cancel.status === 200 && row2?.status === 'cancelled' && row2?.error_code === 'cancelled' && n1l !== null && n1l === n2l);
      }
    });
    if (w?.skipped) {
      for (const id of ['RUN-04', 'RUN-08', 'RUN-02a', 'RUN-06']) record(id, 'AC-03', '가짜 키 실행 항목 (건너뜀)', '활성 설정', null, null, w.skipped);
    }

    // ---- RUN-01 / PII-01: 실제 활성 설정으로 분석 1회 (--llm-live, Gemini 약 3~6회) ----
    if (!args.llmLive) {
      for (const id of ['RUN-01', 'PII-01']) record(id, 'AC-03', '실제 분석 실행 (건너뜀)', '--llm-live', null, null, '--llm-live 없이 실행 — Gemini 실제 호출을 하지 않음');
    } else {
      console.log('\n== M3b-1 RUN-01 / PII-01 (--llm-live, 실제 활성 설정, 평가셋 case-04) ==');
      const { rows: settings } = await m3aList(ADM.token);
      const act = settings?.find((x) => x.is_active) ?? null;
      const c4 = evalCase(4);
      const pp = await m3bProject(A.token, `${M3B_PREFIX} live ${stamp}`, c4);
      created.A.push(pp.id);
      const s = pp.id ? await startRun(A.token, pp.id) : null;
      const run = s ? asObj(s) : null;
      const row = run?.run_id ? await pollRun(A.token, run.run_id, 160_000) : null;
      const { rows: logs } = run?.run_id ? await getRunLogs(A.token, run.run_id) : { rows: null };
      const types = new Set((logs ?? []).map((l) => l.type));
      const expectModel = act ? (act.stage_models?.analyze || act.model) : null;
      const an = pp.id ? await latestArtifact(A.token, pp.id, 'analysis') : { row: null };
      record('RUN-01', 'AC-03', '(--llm-live) A: case-04 입력 분석 실행 -> 202 -> awaiting_approval, run_logs plan·tool_call·observe, runs.model = 활성 모델(LLM-10), 분석 결과 저장',
        '202 + awaiting_approval + 로그 3종 + model 일치 + analysis 행',
        { start: s ? brief(s) : null, run: row ? { status: row.status, error_code: row.error_code, model: row.model, iteration: row.iteration, tokens_in: row.tokens_in, tokens_out: row.tokens_out } : null,
          log_types: [...types], logs: logs?.length ?? null, expect_model: expectModel, analysis_version: an.row?.version ?? null },
        s?.status === 202 && row?.status === 'awaiting_approval' && ['plan', 'tool_call', 'observe'].every((t) => types.has(t)) &&
        row?.model === expectModel && run?.model === expectModel && Boolean(an.row?.payload?.as_is));
      if (row && run?.run_id) {
        const full = await getRunRow(A.token, run.run_id, true);
        const blob = JSON.stringify([full.row?.state ?? null, logs ?? [], an.row?.payload ?? null]);
        const leaks = c4.pii.leak_probes.filter((p) => blob.includes(p));
        const maskObs = (logs ?? []).find((l) => l.type === 'observe' && l.tool === 'mask_pii');
        record('PII-01', 'SEC-05', '(--llm-live) runs.state·run_logs(payload·summary)·analysis payload 에 case-04 가짜 PII 0회, 마스킹 토큰 존재, mask_pii observe findings = 기대값',
          'leak 0 + [주민번호] 등 존재 + findings 일치', { leaks, has_tokens: blob.includes('[주민번호]') && blob.includes('[전화번호]'), findings: maskObs?.payload?.findings ?? null },
          leaks.length === 0 && blob.includes('[주민번호]') && jsonEq(maskObs?.payload?.findings, c4.pii.expected_findings));
      } else {
        record('PII-01', 'SEC-05', '(--llm-live) PII 누출 검사', '실행 결과', null, false, 'RUN-01 실행이 없어 검사하지 못함');
      }
    }
  } finally {
    await softDelete(A.token, created.A);
    await softDelete(B.token, created.B);
  }
}

// ---------------------------------------------------------------------------
// M3b-2: 참고문서(add_document·delete_document·mask_preview), 판정 조정(approve_assessment), D 종료(AC-05),
//        --llm-live 일 때 계정 B 로 case-01 전체 흐름(분석 → 승인 ① → 판정 → 승인 ② → PRD → 승인 ③)
//   작업표 M3b-2 §7 (DOC-01~06, PREV-01, ADJ-01~03, AC05-01, ASSESS-01, PRD-01, APPR-01)
//   Gemini 호출: --llm-live 가 아니면 0회. add_document·mask_preview 는 LLM·한도 소비가 없다.
//   fixture: supabase/scripts/m3b2_fixture_assessment.sql (계정 A, 이름 접두 '[M3b-2 fixture]' + 미승인 assessment + grade)
//   실패 항목은 정리(소프트 삭제) 전에 run_id·status·error_code·http_status·마지막 error 로그 요약을 결과에 남긴다.
// ---------------------------------------------------------------------------
const M3B2_PREFIX = '[rls_check M3b2]';
const M3B2_FIXTURE_PREFIX = '[M3b-2 fixture]';
const DOC_COLS = 'id,project_id,filename,source,mime,type_tag,byte_size,chars,findings,created_at';
const PRD_PATTERNS = ['pipeline', 'fan_out_fan_in', 'expert_pool', 'generate_verify', 'supervisor', 'hierarchical_delegation'];

const addDoc = (token, projectId, text, over = {}) => fnCall('agent-run', token, {
  action: 'add_document', project_id: projectId, filename: over.filename ?? 'rls_check 참고.txt', source: over.source ?? 'paste',
  mime: over.mime ?? 'text/plain', type_tag: over.type_tag ?? 'sop', byte_size: over.byte_size ?? Buffer.byteLength(text), text,
});
const leaksIn = (value, probes) => {
  const blob = JSON.stringify(value ?? null);
  return probes.filter((p) => blob.includes(p));
};
const docIdsOf = (row) => (Array.isArray(row?.payload?.doc_ids) ? row.payload.doc_ids.slice().sort() : null);

// 실패 진단(정리 전에 기록): run 행·마지막 error 로그 요약
async function runDiag(token, runId, start) {
  if (!runId) return { start: start ? brief(start) : null, run_id: null };
  const { row } = await getRunRow(token, runId);
  const { rows } = await getRunLogs(token, runId);
  const lastErr = (rows ?? []).filter((l) => l.type === 'error').at(-1) ?? null;
  return {
    run_id: runId, http_status: start?.status ?? null,
    status: row?.status ?? null, error_code: row?.error_code ?? null, iteration: row?.iteration ?? null,
    tokens: row ? [row.tokens_in, row.tokens_out] : null, logs: rows?.length ?? null,
    last_error: lastErr ? { tool: lastErr.tool, summary: String(lastErr.summary ?? '').slice(0, 200), error_code: lastErr.payload?.error_code ?? null, http_status: lastErr.payload?.http_status ?? null } : null,
  };
}

// 승인 전 fixture 찾기: 이름 접두 + 최신 assessment 미승인 + grade. 못 찾으면 후보 목록을 돌려준다
async function findM3b2Fixture(token, grade, skip = []) {
  const like = encodeURIComponent(`${M3B2_FIXTURE_PREFIX}*`);
  const r = await http('GET', `/rest/v1/projects?select=${PROJECT_COLS}&task_name=like.${like}&deleted_at=is.null&order=created_at.asc`, { token });
  const candidates = [];
  for (const p of asRows(r) ?? []) {
    if (skip.includes(p.id)) continue;
    const { row } = await latestArtifact(token, p.id, 'assessment');
    candidates.push({ task_name: p.task_name, status: p.status, assessment_grade: row?.payload?.grade ?? null, approved: Boolean(row?.approved_at) });
    if (row && !row.approved_at && row.payload?.grade === grade) return { project: p, assessment: row, candidates };
  }
  return { project: null, assessment: null, candidates, list_status: r.status };
}

async function phaseM3b2(sess, args) {
  const A = sess.A, B = sess.B, ADM = sess.ADMIN;
  const stamp = new Date().toISOString();
  const created = { A: [], B: [] };
  const c4 = evalCase(4);
  const probes = c4.pii.leak_probes;
  let r;
  console.log('\n== M3b-2 참고문서·마스킹 미리보기 (Gemini 0) ==');
  try {
    const p1 = await m3bProject(A.token, `${M3B2_PREFIX} doc ${stamp}`, c4);
    const p2 = await m3bProject(A.token, `${M3B2_PREFIX} doc-limit ${stamp}`, evalCase(1));
    created.A.push(p1.id, p2.id);
    record('M3B2-00', 'setup', 'A: 문서 작업 2개 생성 + 입력 저장(case-04, case-01)', '두 작업 + save_input 성공',
      { p1: p1.id ? (p1.info ?? 'ok') : p1.info, p2: p2.id ? (p2.info ?? 'ok') : p2.info }, Boolean(p1.id && p2.id && !p1.info && !p2.info));
    if (!p1.id || !p2.id) return;

    // ---- DOC-01: 정상 업로드 ----
    const d1 = await addDoc(A.token, p1.id, c4.problem, { filename: '퇴사 절차(가짜 값).txt', source: 'txt' });
    const body1 = asObj(d1);
    const doc1 = body1?.document ?? null;
    const docRow = doc1?.id ? asRows(await http('GET', `/rest/v1/documents?select=${DOC_COLS},masked_text&id=eq.${doc1.id}`, { token: A.token }))?.[0] ?? null : null;
    const in1 = (await latestArtifact(A.token, p1.id, 'input')).row;
    record('DOC-01', 'AGT-01', 'A: add_document(case-04 가짜 PII 포함) -> 200, findings 기대값, 응답·documents.masked_text 에 원문 0, document 안에 masked_text 없음, input 새 version doc_ids 에 id',
      '200 + findings 일치 + leak 0 + 토큰 존재 + doc_ids 포함',
      { status: d1.status, keys: body1 ? Object.keys(body1).sort() : null, doc_keys: doc1 ? Object.keys(doc1).sort() : null, findings: doc1?.findings ?? null,
        leaks_response: leaksIn(body1, probes), leaks_row: leaksIn(docRow, probes), row_has_token: Boolean(docRow?.masked_text?.includes('[주민번호]')),
        input_version: [body1?.input_version ?? null, in1?.version ?? null], doc_ids: docIdsOf(in1), err: d1.status === 200 ? null : errInfo(d1) },
      d1.status === 200 && jsonEq(Object.keys(body1).sort(), ['document', 'input_version', 'masked_text']) && !('masked_text' in (doc1 ?? {})) &&
      jsonEq(doc1?.findings, c4.pii.expected_findings) && leaksIn(body1, probes).length === 0 && docRow && leaksIn(docRow, probes).length === 0 &&
      docRow.masked_text.includes('[주민번호]') && body1.input_version === in1?.version && (docIdsOf(in1) ?? []).includes(doc1.id));
    if (!doc1?.id) return;

    // ---- PREV-01: mask_preview (사용량 변화 0) / 타인 404 / 본문 4KB 초과 400 ----
    const u0 = asObj(await rpc('get_my_llm_usage', A.token, {}));
    const pv = await fnCall('agent-run', A.token, { action: 'mask_preview', project_id: p1.id });
    const pvb = asObj(pv);
    const u1 = asObj(await rpc('get_my_llm_usage', A.token, {}));
    const pvB = await fnCall('agent-run', B.token, { action: 'mask_preview', project_id: p1.id });
    const pvBig = await fnCall('agent-run', A.token, { action: 'mask_preview', project_id: p1.id, pad: 'x'.repeat(5000) });
    record('PREV-01', 'SEC-05', 'A: mask_preview -> 200 {input,docs,total_findings}, input.findings = case-04 기대값, 원문 0, 사용량 변화 0 / B: A 작업 404 / 본문 5KB 400',
      '200 + findings + leak 0 + used 동일 / 404 / 400',
      { status: pv.status, keys: pvb ? Object.keys(pvb).sort() : null, input_findings: pvb?.input?.findings ?? null, docs: pvb?.docs?.length ?? null,
        total: pvb?.total_findings ?? null, leaks: leaksIn(pvb, probes), used: [u0?.used ?? null, u1?.used ?? null], B: brief(pvB), big: brief(pvBig) },
      pv.status === 200 && jsonEq(Object.keys(pvb).sort(), ['docs', 'input', 'total_findings']) && jsonEq(pvb.input?.findings, c4.pii.expected_findings) &&
      pvb.docs?.length === 1 && pvb.docs[0].id === doc1.id && leaksIn(pvb, probes).length === 0 && Number.isInteger(u0?.used) && u0.used === u1?.used &&
      pvB.status === 404 && errInfo(pvB).code === 'not_found' && pvBig.status === 400 && errInfo(pvBig).code === 'bad_request');

    // ---- DOC-05: save_input 의 doc_ids 는 서버 관리(생략·임의 값 무시) ----
    const before = docIdsOf((await latestArtifact(A.token, p1.id, 'input')).row);
    const s1 = await rpc('save_input', A.token, { p_project_id: p1.id, p_task_name: null, p_payload: { problem: c4.problem, goal: c4.goal ?? null } });
    const after1 = docIdsOf((await latestArtifact(A.token, p1.id, 'input')).row);
    const s2 = await rpc('save_input', A.token, { p_project_id: p1.id, p_task_name: null, p_payload: { problem: c4.problem, goal: c4.goal ?? null, doc_ids: [DUMMY_UUID] } });
    const after2 = docIdsOf((await latestArtifact(A.token, p1.id, 'input')).row);
    record('DOC-05', 'AGT-01', 'A: STEP 1 재저장(doc_ids 생략 / 임의 uuid) -> input 의 doc_ids 는 그대로(서버 관리)',
      '저장 성공 x2 + doc_ids 동일', { save: [brief(s1), brief(s2)], doc_ids: [before, after1, after2] },
      ok2xx(s1.status) && ok2xx(s2.status) && before?.length === 1 && jsonEq(before, after1) && jsonEq(before, after2));

    // ---- DOC-02: 한도·빈 본문·크기 ----
    const extra = [];
    for (let i = 2; i <= 5; i++) extra.push(await addDoc(A.token, p1.id, `참고 문서 ${i}: 주간 판매 집계 절차 요약`));
    const sixth = await addDoc(A.token, p1.id, '참고 문서 6');
    const big1 = await addDoc(A.token, p2.id, 'a'.repeat(60000));
    const big2 = await addDoc(A.token, p2.id, 'b'.repeat(40001));
    const empty = await addDoc(A.token, p2.id, ' \n\t ');
    const tooLong = await addDoc(A.token, p2.id, 'c'.repeat(100001));
    const tooBig = await addDoc(A.token, p2.id, 'd'.repeat(460 * 1024));
    const startBig = await fnCall('agent-run', A.token, { action: 'start', project_id: p2.id, stage: 'analyze', pad: 'x'.repeat(5000) });
    const noTok = await fnCall('agent-run', undefined, { action: 'add_document', project_id: p2.id, filename: 'x.txt', source: 'txt', text: 'x' });
    record('DOC-02', 'AGT-01', 'A: 6번째 문서 409 document_limit / 합계 100,001자 409 document_total_limit / 빈 본문 400 empty_text / 100,001자 400 document_too_long / 본문 460KB 413 / start 5KB 400 / 토큰 없음 401',
      '200x4 + 409 + 200 + 409 + 400 + 400 + 413 + 400 + 401',
      { docs2to5: extra.map((x) => x.status), sixth: brief(sixth), big1: big1.status, big2: brief(big2), empty: brief(empty), too_long: brief(tooLong),
        too_big: brief(tooBig), start_big: brief(startBig), no_token: noTok.status },
      extra.every((x) => x.status === 200) && sixth.status === 409 && errInfo(sixth).code === 'document_limit' &&
      big1.status === 200 && big2.status === 409 && errInfo(big2).code === 'document_total_limit' &&
      empty.status === 400 && errInfo(empty).code === 'empty_text' && tooLong.status === 400 && errInfo(tooLong).code === 'document_too_long' &&
      tooBig.status === 413 && errInfo(tooBig).code === 'payload_too_large' && startBig.status === 400 && errInfo(startBig).code === 'bad_request' &&
      noTok.status === 401);

    // ---- DOC-03: 타인 ----
    const bAdd = await addDoc(B.token, p1.id, '타인 문서');
    const bDel = await rpc('delete_document', B.token, { p_document_id: doc1.id });
    const bSel = await http('GET', `/rest/v1/documents?select=id&project_id=eq.${p1.id}`, { token: B.token });
    record('DOC-03', 'AC-08', 'B: A 작업에 add_document -> 404 not_found / A 문서 delete_document -> P0002 not_found / A 문서 select -> []',
      '404 / P0002 / []', { add: brief(bAdd), del: brief(bDel), select: rowsInfo(bSel) },
      bAdd.status === 404 && errInfo(bAdd).code === 'not_found' && rpcErr(bDel, 'P0002', 'not_found') && bSel.status === 200 && asRows(bSel)?.length === 0);

    // ---- DOC-04: authenticated 직접 쓰기 거부 ----
    const dRpc = await rpc('agent_add_document', A.token, {
      p_user_id: DUMMY_UUID, p_project_id: p1.id, p_filename: 'x', p_source: 'txt', p_mime: '', p_type_tag: 'sop', p_byte_size: 1, p_masked_text: 'x', p_findings: [],
    });
    const dAnon = await rpc('agent_add_document', undefined, { p_user_id: DUMMY_UUID });
    const dIns = await http('POST', '/rest/v1/documents', { token: A.token, body: { project_id: p1.id, owner_id: DUMMY_UUID, filename: 'x', source: 'txt', chars: 1, masked_text: 'x' } });
    const dUpd = await http('PATCH', `/rest/v1/documents?id=eq.${doc1.id}`, { token: A.token, body: { masked_text: 'x' }, prefer: 'return=representation' });
    const dDel = await http('DELETE', `/rest/v1/documents?id=eq.${doc1.id}`, { token: A.token });
    record('DOC-04', 'SEC-02', 'A: agent_add_document 직접 호출(A 403·anon 401) / documents insert·update·delete -> 42501',
      '각 42501', { rpc: brief(dRpc), anon: dAnon.status, insert: brief(dIns), update: brief(dUpd), delete: brief(dDel) },
      dRpc.status === 403 && errInfo(dRpc).code === '42501' && (dAnon.status === 401 || dAnon.status === 404) && // 오케스트레이터 수정: anon 은 함수가 보이지 않아 404(PGRST202)도 거부
      [dIns, dUpd, dDel].every((x) => (x.status === 401 || x.status === 403) && errInfo(x).code === '42501'));

    // ---- DOC-06: delete_document ----
    const vBefore = (await latestArtifact(A.token, p1.id, 'input')).row?.version ?? null;
    const del = await rpc('delete_document', A.token, { p_document_id: doc1.id });
    const delBody = asObj(del);
    const selAfter = await http('GET', `/rest/v1/documents?select=id&id=eq.${doc1.id}`, { token: A.token });
    const inAfter = (await latestArtifact(A.token, p1.id, 'input')).row;
    const del2 = await rpc('delete_document', A.token, { p_document_id: doc1.id });
    record('DOC-06', 'AGT-01', 'A: delete_document -> {id, input_version}, 조회 [] , input 새 version doc_ids 에서 제거, 다시 호출해도 같은 응답(멱등)',
      '200 + [] + 같은 version(분석 없음) + doc_ids 미포함', { del: delBody ?? brief(del), select: rowsInfo(selAfter), versions: [vBefore, inAfter?.version ?? null], doc_ids: docIdsOf(inAfter), again: asObj(del2) ?? brief(del2) },
      del.status === 200 && delBody?.id === doc1.id && delBody?.input_version === inAfter?.version && inAfter?.version === vBefore && // 오케스트레이터 수정: 분석 없는 작업은 write_input 이 같은 version 을 갱신(M2 버전 규칙)
      selAfter.status === 200 && asRows(selAfter)?.length === 0 && !(docIdsOf(inAfter) ?? []).includes(doc1.id) && del2.status === 200,
      '삭제 문서의 masked_text = \'\' 와 analysis stale 은 REST 로 볼 수 없다(본문 select 불가·이 작업에 분석 없음) — m3b_pii_leak_check.sql·QA 화면에서 확인');

    // ---- fixture: ADJ-01~03, AC05-01 ----
    console.log('\n== M3b-2 판정 조정·D 종료 (fixture, Gemini 0) ==');
    const fa = await findM3b2Fixture(A.token, 'A');
    if (!fa.project) {
      for (const id of ['ADJ-01', 'ADJ-02', 'ADJ-03']) {
        record(id, 'AC-05', '판정 조정 (fixture 없음)', 'A 등급 미승인 fixture', { candidates: fa.candidates }, null,
          'supabase/scripts/m3b2_fixture_assessment.sql 을 SQL Editor 에서 실행한 뒤 다시 check');
      }
    } else {
      const aid = fa.assessment.id;
      const short = await rpc('approve_assessment', A.token, { p_artifact_id: aid, p_grade: 'B', p_score_changes: null, p_reason: '사유가짧습니다아홉' });
      record('ADJ-01', 'AC-05', 'A: fixture A 판정을 사유 9자로 B 조정 -> 22023 reason_required', '22023 reason_required', brief(short),
        rpcErr(short, '22023', 'reason_required'));
      const bAdj = await rpc('approve_assessment', B.token, { p_artifact_id: aid, p_grade: 'B', p_score_changes: null, p_reason: '다른 사용자가 조정을 시도합니다' });
      const reason = 'Hard-stop 성격 단계가 있어 사람 검토형으로 조정합니다';
      const adj = await rpc('approve_assessment', A.token, { p_artifact_id: aid, p_grade: 'B', p_score_changes: null, p_reason: reason });
      const nrow = asObj(adj);
      const proj = await getProject(A.token, fa.project.id);
      const aud = nrow?.id ? await http('GET', `/rest/v1/audit_logs?select=action,target,detail&action=eq.assessment.adjust&target=eq.${nrow.id}`, { token: ADM.token }) : null;
      const audRow = aud ? asRows(aud)?.[0] ?? null : null;
      record('ADJ-02', 'AC-05', 'A: 사유 10자 이상 A -> B 조정 -> 새 version 승인, payload.grade B·adjustment(from A, reason), projects.grade B, audit assessment.adjust 1건',
        '200 + version+1 + 승인 + grade B + audit 1',
        { status: adj.status, version: [fa.assessment.version, nrow?.version ?? null], approved: Boolean(nrow?.approved_at), grade: nrow?.payload?.grade ?? null,
          adjustment: nrow?.payload?.adjustment ? { from: nrow.payload.adjustment.from_grade, to: nrow.payload.adjustment.to_grade, reason_ok: nrow.payload.adjustment.reason === reason } : null,
          project_grade: proj?.grade ?? null, project_status: proj?.status ?? null, audit: aud ? rowsInfo(aud) : null, err: adj.status === 200 ? null : errInfo(adj) },
        adj.status === 200 && nrow?.version === fa.assessment.version + 1 && Boolean(nrow?.approved_at) && nrow?.payload?.grade === 'B' &&
        nrow?.payload?.adjustment?.from_grade === 'A' && nrow?.payload?.adjustment?.reason === reason && !('report_md' in (nrow?.payload ?? {})) &&
        proj?.grade === 'B' && audRow?.detail?.to_grade === 'B',
        'fixture 는 run 이 없어 run_logs approval 행이 생기지 않는다 — approval 로그(사유 원문 없음)는 --llm-live 의 APPR-01 에서 확인');
      const again = nrow?.id ? await rpc('approve_assessment', A.token, { p_artifact_id: nrow.id, p_grade: 'C', p_score_changes: null, p_reason: '이미 승인된 판정을 다시 조정합니다' }) : null;
      record('ADJ-03', 'AC-05', 'A: 승인된 assessment 재조정 -> 55000 already_approved / B: A fixture 조정 -> P0002 not_found',
        '55000 already_approved / P0002 not_found', { again: again ? brief(again) : null, other_user: brief(bAdj) },
        again && rpcErr(again, '55000', 'already_approved') && rpcErr(bAdj, 'P0002', 'not_found'));
    }

    const fd = await findM3b2Fixture(A.token, 'D');
    if (!fd.project) {
      record('AC05-01', 'AC-05', 'D 판정 승인 뒤 prd 잠금 (fixture 없음)', 'D 등급 미승인 fixture', { candidates: fd.candidates }, null,
        'supabase/scripts/m3b2_fixture_assessment.sql 을 SQL Editor 에서 실행한 뒤 다시 check');
    } else {
      const ap = await rpc('approve_assessment', A.token, { p_artifact_id: fd.assessment.id, p_grade: null, p_score_changes: null, p_reason: null });
      const proj = await getProject(A.token, fd.project.id);
      const st = await rpc('project_step_states', A.token, { p_project_id: fd.project.id });
      const ps = await startRun(A.token, fd.project.id, 'prd');
      record('AC05-01', 'AC-05', 'A: fixture D 판정 그대로 승인 -> projects.status closed, STEP 4 locked/grade_not_eligible, prd start 409 stage_locked(lock_reason grade_not_eligible), report_md 있음',
        '200 + closed + 409 stage_locked + lock_reason',
        { approve: ap.status === 200 ? { version: asObj(ap)?.version, approved: Boolean(asObj(ap)?.approved_at), report_md: typeof asObj(ap)?.payload?.report_md === 'string' } : brief(ap),
          project: proj ? { status: proj.status, grade: proj.grade } : null, states: statesStr(st), prd_start: { status: ps.status, body: asObj(ps) } },
        ap.status === 200 && asObj(ap)?.version === fd.assessment.version && typeof asObj(ap)?.payload?.report_md === 'string' &&
        proj?.status === 'closed' && proj?.grade === 'D' && stepOf(st, 4)?.lock_reason === 'grade_not_eligible' &&
        ps.status === 409 && errInfo(ps).code === 'stage_locked' && asObj(ps)?.lock_reason === 'grade_not_eligible');
    }

    // ---- --llm-live: 계정 B case-01 전체 흐름 ----
    if (!args.llmLive) {
      for (const id of ['ASSESS-01', 'PRD-01', 'APPR-01']) record(id, 'AC-05', '실제 판정·PRD 흐름 (건너뜀)', '--llm-live', null, null, '--llm-live 없이 실행 — Gemini 실제 호출을 하지 않음');
      return;
    }
    console.log('\n== M3b-2 ASSESS-01 / PRD-01 / APPR-01 (--llm-live, 계정 B, 평가셋 case-01, Gemini 약 9~16회) ==');
    const c1 = evalCase(1);
    const pl = await m3bProject(B.token, `${M3B2_PREFIX} live ${stamp}`, c1);
    created.B.push(pl.id);
    if (!pl.id) {
      record('ASSESS-01', 'AC-05', '(--llm-live) 작업 생성 실패', '작업', pl.info, false);
      return;
    }
    // 1. 분석
    const sA = await startRun(B.token, pl.id, 'analyze');
    const runA = asObj(sA)?.run_id ?? null;
    const rowA = runA ? await pollRun(B.token, runA, 160_000) : null;
    const an = (await latestArtifact(B.token, pl.id, 'analysis')).row;
    if (rowA?.status !== 'awaiting_approval' || !an) {
      record('ASSESS-01', 'AC-05', '(--llm-live) 분석 단계 실패로 판정을 시작하지 못함', 'analyze awaiting_approval', await runDiag(B.token, runA, sA), false);
      for (const id of ['PRD-01', 'APPR-01']) record(id, 'AC-06', '(--llm-live) 앞 단계 실패', '-', null, null, '분석 단계 실패');
      return;
    }
    // 2. 승인 ① -> 분석 run completed + approval 로그 1행
    const ap1 = await rpc('approve_artifact', B.token, { p_artifact_id: an.id });
    const rowA2 = (await getRunRow(B.token, runA)).row;
    const logsA = (await getRunLogs(B.token, runA)).rows ?? [];
    const appr1 = logsA.filter((l) => l.type === 'approval');
    // 3. 판정
    const sS = await startRun(B.token, pl.id, 'assess');
    const runS = asObj(sS)?.run_id ?? null;
    const rowS = runS ? await pollRun(B.token, runS, 160_000) : null;
    const logsS = runS ? (await getRunLogs(B.token, runS)).rows ?? [] : [];
    const as = (await latestArtifact(B.token, pl.id, 'assessment')).row;
    const grade = as?.payload?.grade ?? null;
    const closing = grade === 'D' || grade === 'HOLD';
    const typesS = new Set(logsS.map((l) => `${l.type}:${l.tool ?? '-'}`));
    const assessOk = sS.status === 202 && Boolean(as) && ['A', 'B', 'C', 'D', 'HOLD'].includes(grade) && as.payload?.rules_version === 'grading.v1' &&
      rowS?.status === (closing ? 'completed' : 'awaiting_approval') && typesS.has('tool_call:score_suitability') && typesS.has('observe:score_suitability') &&
      [...typesS].some((t) => t.startsWith('plan:')) && (closing ? typeof as.payload?.report_md === 'string' : !('report_md' in as.payload));
    record('ASSESS-01', 'AC-05', '(--llm-live) B: case-01 분석 -> 승인 ① -> assess start -> 202 -> awaiting_approval(A/B/C) 또는 completed(D/HOLD), grade 허용 값, rules_version, 로그 plan·tool_call/observe(score_suitability), D/HOLD 면 report_md',
      '202 + 상태 + grade + rules_version + 로그',
      { start: brief(sS), run: assessOk ? { status: rowS?.status, iteration: rowS?.iteration, tokens: [rowS?.tokens_in, rowS?.tokens_out] } : await runDiag(B.token, runS, sS),
        grade, confidence: as?.payload?.confidence ?? null, rules_version: as?.payload?.rules_version ?? null, units: as?.payload?.units?.length ?? null,
        expected_label: c1.expected_grade, log_types: [...typesS] },
      assessOk, `평가셋 라벨 ${c1.expected_grade} — 등급 일치는 AC-06 평가(T31)에서 본다. 여기서는 흐름·형식만 판정`);

    // 4. 승인 ② -> PRD
    let prdRun = null, prdRow = null;
    if (!as || !rowS || !['awaiting_approval', 'completed'].includes(rowS.status)) {
      record('PRD-01', 'AC-06', '(--llm-live) 판정 단계 실패', '-', null, null, '판정 단계 실패로 PRD 를 시작하지 않음');
    } else if (closing) {
      record('PRD-01', 'AC-06', '(--llm-live) PRD 생성', 'A/B/C 판정', { grade }, null, `판정 ${grade} — PRD 대상 아님(AC-05 경로). AC-06 은 A 라벨 사례로 QA 가 확인`);
    } else {
      const ap2 = await rpc('approve_assessment', B.token, { p_artifact_id: as.id, p_grade: null, p_score_changes: null, p_reason: null });
      const sP = await startRun(B.token, pl.id, 'prd');
      prdRun = asObj(sP)?.run_id ?? null;
      prdRow = prdRun ? await pollRun(B.token, prdRun, 170_000) : null;
      const pr = (await latestArtifact(B.token, pl.id, 'prd')).row;
      const pp = pr?.payload ?? null;
      const ok = ap2.status === 200 && sP.status === 202 && prdRow?.status === 'awaiting_approval' && Array.isArray(pp?.sections) && pp.sections.length === 15 &&
        Array.isArray(pp?.validation?.missing) && PRD_PATTERNS.includes(pp?.pattern) && typeof pp?.prd_md === 'string' && pp.grade === grade;
      record('PRD-01', 'AC-06', '(--llm-live) B: 승인 ② -> prd start -> awaiting_approval, sections 15, validation.missing 기록, pattern 6종 중 하나, prd_md',
        '200 + 202 + awaiting_approval + 15 + pattern',
        { approve2: brief(ap2), start: brief(sP), run: ok ? { status: prdRow?.status, iteration: prdRow?.iteration, tokens: [prdRow?.tokens_in, prdRow?.tokens_out],
          seconds: prdRow?.ended_at && prdRow?.started_at ? Math.round((Date.parse(prdRow.ended_at) - Date.parse(prdRow.started_at)) / 1000) : null } : await runDiag(B.token, prdRun, sP),
          sections_present: pp?.sections?.filter((s) => s.present).length ?? null, missing: pp?.validation?.missing?.map((m) => m.path) ?? null,
          auto_filled: pp?.validation?.auto_filled ?? null, pattern: pp?.pattern ?? null, prd_md_chars: pp?.prd_md?.length ?? null }, ok);
    }

    // 5. APPR-01: 승인 ①(분석 run)·③(PRD run) 뒤 approval 1행 + completed. 사유 원문 없음
    let appr3 = null, prdRow2 = null;
    if (prdRun && prdRow?.status === 'awaiting_approval') {
      const pr = (await latestArtifact(B.token, pl.id, 'prd')).row;
      const ap3 = pr ? await rpc('approve_artifact', B.token, { p_artifact_id: pr.id }) : null;
      prdRow2 = (await getRunRow(B.token, prdRun)).row;
      appr3 = { approve: ap3 ? brief(ap3) : null, logs: ((await getRunLogs(B.token, prdRun)).rows ?? []).filter((l) => l.type === 'approval') };
    }
    const apprOk1 = ap1.status === 200 && rowA2?.status === 'completed' && appr1.length === 1;
    const apprOk3 = appr3 ? prdRow2?.status === 'completed' && appr3.logs.length === 1 : null;
    record('APPR-01', 'AC-05', '(--llm-live) 승인 ① 뒤 분석 run completed + approval 로그 1행, 승인 ③ 뒤 PRD run completed + approval 로그 1행',
      'completed + approval 1 (x2, PRD 없으면 ①만)',
      { appr1: { approve: brief(ap1), run: rowA2?.status ?? null, approval_logs: appr1.length, payload: appr1[0]?.payload ?? null },
        appr3: appr3 ? { approve: appr3.approve, run: prdRow2?.status ?? null, approval_logs: appr3.logs.length, payload: appr3.logs[0]?.payload ?? null } : null },
      apprOk1 && apprOk3 !== false, apprOk3 === null ? 'PRD 단계가 없어 승인 ③ 은 확인하지 못함(①만 판정)' : undefined);
  } finally {
    await softDelete(A.token, created.A);
    await softDelete(B.token, created.B);
  }
}

// ---------------------------------------------------------------------------
// limits 확장: AC15-01 (계정 B, 가짜 키 설정의 per_user_daily_limit = B 오늘 사용량 + 1)
// ---------------------------------------------------------------------------
async function phaseAc15(acc) {
  console.log('\n== M3b-1 AC-15 limits (계정 B, 사용자별 일일 한도) ==');
  const B = await login(acc.B.email);
  const ADM = await login(acc.ADMIN.email);
  if (!B.ok || !ADM.ok) {
    record('AC15-01', 'AC-15', '사용자별 일일 한도 (건너뜀)', 'B·ADMIN 로그인', { B: B.info, ADMIN: ADM.info }, null, '로그인 실패');
    return;
  }
  const admProf = await getProfile(ADM);
  if (admProf?.status !== 'active' || admProf?.role !== 'admin') {
    record('AC15-01', 'AC-15', '사용자별 일일 한도 (건너뜀)', '테스트 관리자 active', { admin_status: admProf?.status ?? null }, null,
      'resume_test_admin.sql 실행 후 limits 다시 실행');
    return;
  }
  const u0 = asObj(await rpc('get_my_llm_usage', B.token, {}));
  const used0 = Number.isInteger(u0?.used) ? u0.used : null;
  if (used0 === null) {
    record('AC15-01', 'AC-15', '사용자별 일일 한도', 'get_my_llm_usage 성공', u0, false);
    return;
  }
  const pj = await m3bProject(B.token, `${M3B_PREFIX} ac15 ${new Date().toISOString()}`, evalCase(1));
  try {
    const w = await withFakeActive(ADM, 'ac15', { perUser: used0 + 1, daily: Math.max(1000, used0 + 1) }, async () => {
      const u1 = asObj(await rpc('get_my_llm_usage', B.token, {}));
      const s1 = await startRun(B.token, pj.id);
      const r1 = asObj(s1)?.run_id ? await pollRun(B.token, asObj(s1).run_id, 45_000) : null;
      const s2 = await startRun(B.token, pj.id);
      const b2 = asObj(s2);
      const u2 = asObj(await rpc('get_my_llm_usage', B.token, {}));
      record('AC15-01', 'AC-15', 'B: 한도 = 사용량+1 인 설정 활성 -> 1회째 202(가짜 키 invalid_key 실패, 1건 소비) -> 2회째 429 user_daily_limit + reset_at·limit·used (#48)',
        '202 + failed + 429 {error:user_daily_limit, reset_at, limit, used}',
        { used_before: used0, usage_with_fake: u1, first: { status: s1.status, run: r1 ? { status: r1.status, error_code: r1.error_code } : null },
          second: { status: s2.status, body: b2 }, usage_after: u2 },
        s1.status === 202 && r1?.status === 'failed' && s2.status === 429 && b2?.error === 'user_daily_limit' &&
        /^\d{4}-\d{2}-\d{2}T00:00:00\+09:00$/.test(b2?.reset_at ?? '') && b2?.limit === used0 + 1 && b2?.used === used0 + 1 &&
        u1?.limit === used0 + 1 && u2?.used === used0 + 1);
    });
    if (w?.skipped) record('AC15-01', 'AC-15', '사용자별 일일 한도 (건너뜀)', '활성 설정', null, null, w.skipped);
  } finally {
    await softDelete(B.token, [pj.id]);
  }
}

// ---------------------------------------------------------------------------
// agent (AC-10): '[M3b AC-10] 잘못된 모델' 설정(사용자가 관리자 화면에서 만듦, U7)을 잠깐 활성 -> A 실행 시작 ->
//   곧바로 원래 활성 복구(실행은 시작 시점 설정을 유지 — LLM-06) -> failed(model_not_found) + 재시도 로그 3 + 최종 error.
//   404 는 쿼터를 쓰지 않는다고 가정(C7). Provider 요청 4회, A 의 사용자 카운터 +4.
// ---------------------------------------------------------------------------
async function phaseAgent(acc) {
  console.log('\n== M3b-1 AC-10 agent (잘못된 모델 -> 재시도 후 실패) ==');
  const A = await login(acc.A.email);
  const ADM = await login(acc.ADMIN.email);
  if (!A.ok || !ADM.ok) return { ready: false, reason: 'login' };
  const admProf = await getProfile(ADM);
  if (admProf?.role === 'admin' && admProf?.status === 'suspended') return { ready: false, reason: 'admin_suspended' };
  if (admProf?.status !== 'active' || admProf?.role !== 'admin') return { ready: false, reason: 'activation' };

  const { rows } = await m3aList(ADM.token);
  const origActiveId = rows?.find((x) => x.is_active)?.id ?? null;
  const target = rows?.find((x) => x.name === AC10_SETTING_NAME) ?? rows?.find((x) => x.model === AC10_MODEL && /AC-10/.test(x.name ?? '')) ?? null; // 오케스트레이터 수정: 사용자 설정 이름 변형 허용
  if (!origActiveId || !target || target.model !== AC10_MODEL || target.is_active) {
    record('AC10-01', 'AC-10', '잘못된 모델 실행 (건너뜀)', `활성 설정 + 비활성 '${AC10_SETTING_NAME}'(모델 ${AC10_MODEL})`,
      { orig_active: Boolean(origActiveId), target: target ? { model: target.model, is_active: target.is_active } : null }, null,
      '관리자 화면에서 U7 설정을 만든 뒤(활성 지정하지 않음) 다시 실행');
    return { ready: true };
  }
  const pj = await m3bProject(A.token, `${M3B_PREFIX} ac10 ${new Date().toISOString()}`, evalCase(1));
  let restored = false;
  try {
    const a = await rpc('admin_activate_llm_setting', ADM.token, { p_id: target.id });
    const s = ok2xx(a.status) ? await startRun(A.token, pj.id) : null;
    const b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: origActiveId });
    restored = ok2xx(b.status);
    const run = s ? asObj(s) : null;
    const row = run?.run_id ? await pollRun(A.token, run.run_id, 100_000) : null;
    const { rows: logs } = run?.run_id ? await getRunLogs(A.token, run.run_id) : { rows: null };
    const retries = (logs ?? []).filter((l) => l.type === 'error' && l.payload?.error_code === 'model_not_found' && Number.isInteger(l.payload?.attempt) && !l.payload?.final);
    const final = (logs ?? []).find((l) => l.type === 'error' && l.payload?.final === true);
    record('AC10-01', 'AC-10', `'${AC10_SETTING_NAME}' 활성 중 시작 -> 원래 활성 즉시 복구 -> run failed(model_not_found), 재시도 error 3행(attempt 1~3, max_attempts 3, "재시도 n/3") + 최종 error, runs.model = 잘못된 모델(LLM-06·10)`,
      '202 + failed/model_not_found + 재시도 3 + final 1 + model 일치 + 복구',
      { activate: brief(a), start: s ? { status: s.status, model: run?.model ?? null } : null, restored,
        run: row ? { status: row.status, error_code: row.error_code, error_message: row.error_message, model: row.model } : null,
        retry_rows: retries.map((l) => ({ attempt: l.payload.attempt, max_attempts: l.payload.max_attempts, http_status: l.payload.http_status, summary: l.summary })),
        final: final ? { error_code: final.payload.error_code, summary: final.summary } : null },
      s?.status === 202 && run?.model === AC10_MODEL && restored && row?.status === 'failed' && row?.error_code === 'model_not_found' &&
      row?.model === AC10_MODEL && retries.length === 3 && retries.every((l, i) => l.payload.attempt === i + 1 && l.payload.max_attempts === 3 && /재시도 \d\/3/.test(l.summary)) &&
      final?.payload?.error_code === 'model_not_found');
  } finally {
    if (!restored) {
      const b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: origActiveId });
      restored = ok2xx(b.status);
    }
    const after = await m3aList(ADM.token);
    const activeNow = after.rows?.find((x) => x.is_active)?.id ?? null;
    record('AC10-CLEANUP', 'setup', '원래 활성 설정 복구 확인', '원래 활성 유지', { active_is_original: activeNow === origActiveId }, activeNow === origActiveId,
      activeNow === origActiveId ? undefined : '관리자 화면에서 실제 설정을 다시 활성으로 지정하세요');
    await softDelete(A.token, [pj.id]);
  }
  return { ready: true };
}

async function runAgent(args, acc) {
  const res = await phaseAgent(acc);
  if (!res.ready) {
    writeResult(args, { stage: 'agent', ready: false, reason: res.reason });
    console.log(res.reason === 'admin_suspended'
      ? '\n[준비 필요] 테스트 관리자가 정지 상태입니다. resume_test_admin.sql 실행 후 다시 실행하고, 끝나면 suspend_test_admin.sql.'
      : '\n[준비 필요] A·ADMIN 로그인·활성 상태를 확인하세요.');
    return 2;
  }
  const failed = writeResult(args, { stage: 'agent', ready: true });
  return failed > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// limits (SEC-F-12, 계약 #37): 계정 B 로 작업 31회 생성 -> 31번째 54000 project_rate_limited, 복제도 거부,
//   만든 작업 소프트 삭제. check 와 1분 이상 간격(B 의 최근 60초 생성이 있으면 서버 시각 기준으로 기다린다).
// ---------------------------------------------------------------------------
async function phaseLimits(acc) {
  console.log('\n== SEC-F-12 limits (계정 B, 작업 생성 속도 상한) ==');
  const l = await login(acc.B.email);
  record('LOGIN-B', 'setup', `${acc.B.email} 로그인`, '200 + session', l.info, l.ok);
  if (!l.ok) return { ready: false, reason: 'login' };
  const B = l;
  const prof = await getProfile(B);
  if (prof?.status !== 'active') return { ready: false, reason: 'activation', summary: { B: prof ? { email: prof.email, role: prof.role, status: prof.status } : null } };

  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await http('GET', '/rest/v1/projects?select=id,created_at&order=created_at.desc&limit=40', { token: B.token });
    const serverNow = Date.parse(r.date ?? '') || Date.now();
    const recent = (asRows(r) ?? []).filter((p) => Date.parse(p.created_at) > serverNow - 60_000);
    if (recent.length === 0) break;
    const oldest = Math.min(...recent.map((p) => Date.parse(p.created_at)));
    const waitMs = Math.max(1000, Math.min(65_000, oldest + 62_000 - serverNow));
    console.log(`B 가 최근 60초 안에 만든 작업 ${recent.length}개 -> ${Math.ceil(waitMs / 1000)}초 기다립니다 (상한 집계 창 비우기)`);
    await sleep(waitMs);
  }

  const act = await http('GET', '/rest/v1/projects?select=id&deleted_at=is.null', { token: B.token });
  const activeCount = asRows(act)?.length ?? null;
  if (activeCount === null || activeCount + 30 >= 200) {
    record('F12-00', 'SEC-F-12', 'B 의 삭제되지 않은 작업 수가 170 미만 (속도 상한만 시험하기 위한 전제)', '< 170',
      { active_projects: activeCount }, false, 'cleanup_test_data.sql 로 B 의 테스트 작업을 정리한 뒤 다시 실행');
    return { ready: true };
  }

  const stamp = new Date().toISOString();
  const ids = [];
  let failAt = null;
  let failInfo = null;
  for (let i = 1; i <= 31; i++) {
    const r = await http('POST', '/rest/v1/projects?select=id', { token: B.token, body: { task_name: `[rls_check limits] ${i} ${stamp}` }, prefer: 'return=representation' });
    if (r.status === 201 && asRows(r)?.[0]?.id) ids.push(asRows(r)[0].id);
    else { failAt = i; failInfo = errInfo(r); break; }
  }
  record('F12-01', 'SEC-F-12', 'B 가 작업 31회 연속 생성 -> 30회 성공, 31번째 거부 (#37)', '30 x 201 + 31번째 54000 project_rate_limited',
    { created: ids.length, fail_at: failAt, fail: failInfo },
    ids.length === 30 && failAt === 31 && failInfo?.code === '54000' && failInfo?.message === 'project_rate_limited');

  if (ids.length) {
    const r = await rpc('duplicate_project', B.token, { p_project_id: ids[0] });
    if (asObj(r)?.id) ids.push(asObj(r).id);
    record('F12-02', 'SEC-F-12', '상한 도달 뒤 duplicate_project -> 거부 (#37)', '54000 project_rate_limited', errInfo(r), rpcErr(r, '54000', 'project_rate_limited'));

    const d = await http('PATCH', `/rest/v1/projects?id=in.(${ids.join(',')})&deleted_at=is.null&select=id`, { token: B.token, body: { deleted_at: new Date().toISOString() }, prefer: 'return=representation' });
    record('F12-03', 'setup', `limits 로 만든 작업 ${ids.length}개 소프트 삭제`, `200 + ${ids.length}행`, rowsInfo(d), d.status === 200 && asRows(d)?.length === ids.length);
  }
  return { ready: true, summary: { B: { email: prof.email, role: prof.role, status: prof.status }, active_before: activeCount } };
}

async function runLimits(args, acc) {
  // M3b-1 AC-15 를 먼저(작업 1개만 만든다). SEC-F-12 는 그 뒤 60초 창을 비우고 31개를 만든다.
  await phaseAc15(acc);
  const res = await phaseLimits(acc);
  if (!res.ready) {
    writeResult(args, { stage: 'limits', ready: false, reason: res.reason, accounts: res.summary ?? null });
    console.log('\n[준비 필요] 계정 B 로그인 또는 active 상태를 확인하세요 (signup / activate_test_users.sql).');
    return 2;
  }
  const failed = writeResult(args, { stage: 'limits', ready: true, accounts: res.summary ?? null });
  return failed > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// M4: 관리자 열람(계약 #57~#68, _workspace/M4/01_planner_tasks.md "QA가 쓸 REST 항목")
//   check:       F13-01~04(관리자 직접 읽기 0건·mask_preview 404·본인 작업은 보임·project_step_states not_found),
//                AC09-01~05(admin_view_project·admin_view_run·admin_list_projects 와 감사 1건씩, 비관리자 거부),
//                ADM04-01(admin_ops_summary), F06-01·02(로그인 감사는 auth.sessions 트리거, record_login 은 기록 없음)
//                Gemini 0 — add_document·mask_preview 는 LLM·한도 소비 없음.
//   admin-users: ADM01-*(일회용 계정 승인·정지·재활성·승격·강등), F10-01(본인 이름·부서 변경), ADM02-*(부서 추가·수정·비활성·가입 거부)
//   ac14:        AC14-01~03(비활성 'M4 AC-14' 설정 활성 -> A 분석 1회 -> runs.model·setting_id -> 원래 활성 복구), Gemini 3~6
//   기대값 근거: 관리자 RPC 오류는 SQLSTATE·토큰(42501 forbidden, 22023 invalid_filter, P0002 not_found).
//     anon 은 EXECUTE 가 없어 PostgREST 가 401 42501 을 준다. 인자 이름이 맞지 않으면 함수가 보이지 않아 404 PGRST202 —
//     둘 다 "권한 없는 호출이 실행되지 않음"이라 anonDenied 로 함께 거부로 본다(M3b-2 DOC-04 오케스트레이터 수정과 같은 근거).
//     직접 테이블 조회는 RLS 로 걸러져 오류가 아니라 200 [] (README "판정 기준").
// ---------------------------------------------------------------------------
const M4_PREFIX = '[rls_check M4]';
const AC14_NAME_RE = /AC-14/i;
const AUDIT_COLS = 'id,actor_id,action,target,detail,at';
const ADMIN_RPCS = (projectId) => [
  ['admin_list_projects', {}],
  ['admin_view_project', { p_project_id: projectId }],
  ['admin_view_run', { p_run_id: DUMMY_UUID }],
  ['admin_ops_summary', { p_days: 7 }],
];
const keysOf = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort() : null);
const anonDenied = (r) => (r.status === 401 && errInfo(r).code === '42501') || (r.status === 404 && errInfo(r).code === 'PGRST202');
const emptyRows = (r) => r.status === 200 && Array.isArray(r.data) && r.data.length === 0;

async function auditMaxId(token) {
  const r = await http('GET', '/rest/v1/audit_logs?select=id&order=id.desc&limit=1', { token });
  return asRows(r)?.[0]?.id ?? 0;
}
// 관리자 토큰으로 감사 행 조회: action(필수)·target(선택), id > sinceId
async function auditRows(token, action, target, sinceId) {
  const t = target ? `&target=eq.${target}` : '';
  const r = await http('GET', `/rest/v1/audit_logs?select=${AUDIT_COLS}&action=eq.${action}${t}&id=gt.${sinceId}&order=id.asc&limit=100`, { token });
  return { r, rows: asRows(r) };
}
const auditBrief = (rows) => (rows ?? []).map((x) => ({ action: x.action, actor: x.actor_id, detail_keys: keysOf(x.detail), via: x.detail?.via ?? null }));

async function phaseM4(sess, args, acc) {
  const A = sess.A, B = sess.B, ADM = sess.ADMIN, P = sess.PENDING;
  const stamp = new Date().toISOString();
  const created = { B: [], ADM: [] };
  const probe = '010-4321-8765'; // 파일명에 넣는 가짜 전화번호(저장 전에 Edge 가 마스킹해야 함, SEC-F-24)
  console.log('\n== M4 관리자 열람 (SEC-F-13 · AC-09 · ADM-03·04 · SEC-F-06, Gemini 0) ==');
  try {
    // ---- 준비: B 작업(입력 + 문서 2개 중 1개 삭제), 관리자 본인 작업 ----
    const pb = await m3bProject(B.token, `${M4_PREFIX} B 작업 ${stamp}`, evalCase(1));
    created.B.push(pb.id);
    const pa = await http('POST', '/rest/v1/projects?select=id', { token: ADM.token, body: { task_name: `${M4_PREFIX} 관리자 본인 ${stamp}` }, prefer: 'return=representation' });
    const admProjId = asRows(pa)?.[0]?.id ?? null;
    created.ADM.push(admProjId);
    let d1 = null, d2 = null, del = null;
    if (pb.id) {
      d1 = await addDoc(B.token, pb.id, 'M4 참고 문서 본문: 주간 판매 집계 절차', { filename: `연락처 ${probe} 목록.txt`, source: 'txt' });
      d2 = await addDoc(B.token, pb.id, 'M4 삭제할 참고 문서 본문');
      const d2id = asObj(d2)?.document?.id ?? null;
      del = d2id ? await rpc('delete_document', B.token, { p_document_id: d2id }) : null;
    }
    record('M4-00', 'setup', 'B 작업 생성 + 입력 저장 + 문서 2개(1개 삭제), 관리자 본인 작업 생성', '작업 2 + 문서 200 x2 + 삭제 200',
      { B: pb.id ? (pb.info ?? 'ok') : pb.info, admin_project: admProjId ? 'ok' : brief(pa), docs: [d1?.status ?? null, d2?.status ?? null], delete: del ? del.status : null },
      Boolean(pb.id && !pb.info && admProjId && d1?.status === 200 && d2?.status === 200 && del?.status === 200));
    if (!pb.id) return;

    // ---- F13-01: 관리자 토큰 직접 조회 -> 모두 200 [] ----
    const qp = await http('GET', `/rest/v1/projects?select=id&owner_id=eq.${B.uid}`, { token: ADM.token });
    const qa = await http('GET', `/rest/v1/artifacts?select=id&project_id=eq.${pb.id}`, { token: ADM.token });
    const qd = await http('GET', `/rest/v1/documents?select=id,deleted_at&project_id=eq.${pb.id}`, { token: ADM.token });
    const qr = await http('GET', `/rest/v1/runs?select=id&owner_id=eq.${B.uid}&limit=50`, { token: ADM.token });
    const bDocs = await http('GET', `/rest/v1/documents?select=id&project_id=eq.${pb.id}`, { token: B.token });
    record('F13-01', 'SEC-F-13', '관리자 토큰 직접 조회: B 의 projects·artifacts·documents(삭제 행 포함)·runs -> 각 200 [] (B 본인은 살아 있는 문서 1건)',
      '200 [] x4 + B 1건', { projects: rowsInfo(qp), artifacts: rowsInfo(qa), documents: rowsInfo(qd), runs: rowsInfo(qr), b_documents: rowsInfo(bDocs) },
      [qp, qa, qd, qr].every(emptyRows) && bDocs.status === 200 && asRows(bDocs)?.length === 1);

    // ---- F13-02: 관리자 토큰 mask_preview(B 작업) -> 404 (Edge 는 사용자 토큰 + RLS 로 읽음) ----
    const mp = await fnCall('agent-run', ADM.token, { action: 'mask_preview', project_id: pb.id });
    record('F13-02', 'SEC-F-13', '관리자 토큰 agent-run mask_preview(B 작업) -> 404 not_found, 본문 없음', '404 not_found',
      { status: mp.status, code: errInfo(mp).code, has_input: Boolean(asObj(mp)?.input) }, mp.status === 404 && errInfo(mp).code === 'not_found');

    // ---- F13-03·04: 관리자 본인 작업은 보임 / 타인 작업 project_step_states -> not_found ----
    const own = admProjId ? await http('GET', `/rest/v1/projects?select=id&id=eq.${admProjId}`, { token: ADM.token }) : null;
    record('F13-03', 'SEC-F-13', '관리자 본인 작업 직접 조회 -> 1건 (소유자 분기)', '200 + 1건', own ? rowsInfo(own) : null,
      Boolean(own) && own.status === 200 && asRows(own)?.length === 1);
    const pss = await rpc('project_step_states', ADM.token, { p_project_id: pb.id });
    record('F13-04', 'SEC-F-13', '관리자 토큰 project_step_states(B 작업) -> not_found (invoker, RLS)', 'P0002 not_found', errInfo(pss), rpcErr(pss, 'P0002', 'not_found'));

    // ---- AC09-01·02: admin_view_project(B 작업) + 감사 정확히 +1 ----
    let mark = await auditMaxId(ADM.token);
    const vp = await rpc('admin_view_project', ADM.token, { p_project_id: pb.id });
    const v = asObj(vp);
    const docs = Array.isArray(v?.documents) ? v.documents : [];
    const docKeysOk = docs.length === 2 && docs.every((d) => jsonEq(keysOf(d), ['chars', 'created_at', 'deleted_at', 'filename', 'id', 'type_tag']));
    const vText = JSON.stringify(v ?? null);
    record('AC09-01', 'AC-09', '관리자 admin_view_project(B 작업, #58) -> 200 {project, artifacts, documents, runs}, owner=B, input 포함, 문서 메타데이터 2건(삭제 1)·본문 없음·파일명에 원문 전화번호 없음',
      '200 + 키 4개 + 메타데이터만 + leak 0',
      { status: vp.status, keys: keysOf(v), owner_is_B: v?.project?.owner_id === B.uid, stages: Array.isArray(v?.artifacts) ? v.artifacts.map((a) => a.stage) : null,
        docs: docs.map((d) => ({ keys: keysOf(d), deleted: Boolean(d.deleted_at) })), filename_has_probe: vText.includes(probe),
        has_body: vText.includes('M4 참고 문서 본문') || vText.includes('masked_text'), runs: Array.isArray(v?.runs) ? v.runs.length : null, err: vp.status === 200 ? null : errInfo(vp) },
      vp.status === 200 && jsonEq(keysOf(v), ['artifacts', 'documents', 'project', 'runs']) && v.project?.owner_id === B.uid &&
      v.artifacts?.some((a) => a.stage === 'input') && docKeysOk && docs.filter((d) => d.deleted_at).length === 1 &&
      !vText.includes(probe) && !vText.includes('M4 참고 문서 본문') && !vText.includes('masked_text') && Array.isArray(v.runs));
    const av = await auditRows(ADM.token, 'admin.view_project', pb.id, mark);
    const avRow = av.rows?.[0] ?? null;
    record('AC09-02', 'AC-09', '직후 audit_logs admin.view_project target=B 작업 -> 정확히 +1, actor=테스트 관리자, detail 키 owner_id 만(=B)',
      '+1 + actor + {owner_id}', { status: av.r.status, rows: av.rows?.length ?? null, actor_is_admin: avRow?.actor_id === ADM.uid, detail: avRow?.detail ?? null },
      av.r.status === 200 && av.rows?.length === 1 && avRow.actor_id === ADM.uid && jsonEq(avRow.detail, { owner_id: B.uid }));

    // ---- AC09-03: admin_view_run — B 의 실행이 있는 작업을 목록 RPC 로 찾는다(같은 check 의 M3b 구간이 만든 [rls_check M3b] B 작업) ----
    const lst = await rpc('admin_list_projects', ADM.token, { p_owner_id: B.uid, p_include_deleted: true, p_query: `${M3B_PREFIX} B`, p_limit: 5 });
    let runId = null, runProj = null;
    for (const row of (asObj(lst)?.rows ?? []).slice(0, 3)) {
      const vv = asObj(await rpc('admin_view_project', ADM.token, { p_project_id: row.id }));
      if (Array.isArray(vv?.runs) && vv.runs.length) { runId = vv.runs[0].id; runProj = row.id; break; }
    }
    if (!runId) {
      record('AC09-03', 'AC-09', 'admin_view_run (실행 있는 B 작업 없음)', 'B 실행 1건 이상', { list: brief(lst), candidates: asObj(lst)?.total ?? null }, null,
        '활성 설정이 없어 M3b 실행 항목이 건너뛰어졌거나 B 의 [rls_check M3b] 작업이 없음 — 활성 설정이 있는 상태에서 check 를 다시 실행');
    } else {
      mark = await auditMaxId(ADM.token);
      const vr = await rpc('admin_view_run', ADM.token, { p_run_id: runId });
      const vrb = asObj(vr);
      const ar = await auditRows(ADM.token, 'admin.view_run', runId, mark);
      const directRun = await http('GET', `/rest/v1/runs?select=id&id=eq.${runId}`, { token: ADM.token });
      const directLogs = await http('GET', `/rest/v1/run_logs?select=seq&run_id=eq.${runId}`, { token: ADM.token });
      record('AC09-03', 'AC-09', '관리자 admin_view_run(B 실행, #59) -> 200 {run, logs}, 감사 admin.view_run +1 detail {project_id, owner_id} / 같은 run 직접 조회 runs·run_logs -> []',
        '200 + 감사 +1 + 직접 [] x2',
        { status: vr.status, keys: keysOf(vrb), project_match: vrb?.run?.project_id === runProj, logs: Array.isArray(vrb?.logs) ? vrb.logs.length : null,
          audit_rows: ar.rows?.length ?? null, audit_detail: ar.rows?.[0]?.detail ?? null, direct_runs: rowsInfo(directRun), direct_logs: rowsInfo(directLogs) },
        vr.status === 200 && jsonEq(keysOf(vrb), ['logs', 'run']) && vrb.run?.project_id === runProj && Array.isArray(vrb.logs) &&
        ar.rows?.length === 1 && ar.rows[0].actor_id === ADM.uid && jsonEq(ar.rows[0].detail, { project_id: runProj, owner_id: B.uid }) &&
        emptyRows(directRun) && emptyRows(directLogs));
    }

    // ---- AC09-04: admin_list_projects 필터·CSV 감사·입력 검증 ----
    const bProf = await getProfile(B);
    const bDept = bProf?.department?.id ?? null;
    mark = await auditMaxId(ADM.token);
    const lc = await rpc('admin_list_projects', ADM.token, { p_owner_id: B.uid, p_status: 'draft', p_query: `${M4_PREFIX} B 작업`, p_purpose: 'csv' });
    const lcb = asObj(lc);
    const al = await auditRows(ADM.token, 'admin.list_projects', null, mark);
    const alRow = (al.rows ?? []).at(-1) ?? null;
    const ld = bDept ? await rpc('admin_list_projects', ADM.token, { p_department_id: bDept, p_owner_id: B.uid, p_limit: 20 }) : null;
    const lg = await rpc('admin_list_projects', ADM.token, { p_owner_id: B.uid, p_grade: 'A', p_include_deleted: true, p_limit: 50 });
    const bad = [
      ['grade', { p_grade: 'Z' }], ['limit', { p_limit: 201 }], ['query', { p_query: '' }], ['owner', { p_owner_id: 'not-a-uuid' }], ['purpose', { p_purpose: 'pdf' }],
    ];
    const badRes = {};
    let badOk = true;
    for (const [k, body] of bad) {
      const x = await rpc('admin_list_projects', ADM.token, body);
      badRes[k] = brief(x);
      badOk = badOk && rpcErr(x, '22023', 'invalid_filter');
    }
    const rowsC = lcb?.rows ?? [];
    record('AC09-04', 'AC-09', 'admin_list_projects(#57): 소유자·상태·검색어 필터 결과 일치 + purpose csv 감사(filters.owner_id·count) / 부서 필터 / 등급 필터 / 잘못된 필터 5종 22023 invalid_filter',
      '200 + 필터 일치 + 감사 csv + 22023 x5',
      { status: lc.status, total: lcb?.total ?? null, contains_pb: rowsC.some((x) => x.id === pb.id), row_keys: keysOf(rowsC[0]),
        audit: alRow ? { purpose: alRow.detail?.purpose, owner: alRow.detail?.filters?.owner_id === B.uid, count: alRow.detail?.count, keys: keysOf(alRow.detail) } : null,
        dept: ld ? { status: ld.status, all_match: (asObj(ld)?.rows ?? []).every((x) => x.department_id === bDept) } : null,
        grade: { status: lg.status, all_A: (asObj(lg)?.rows ?? []).every((x) => x.grade === 'A') }, invalid: badRes },
      lc.status === 200 && rowsC.length >= 1 && rowsC.some((x) => x.id === pb.id) &&
      rowsC.every((x) => x.owner_id === B.uid && x.status === 'draft' && x.task_name.includes(`${M4_PREFIX} B 작업`)) &&
      jsonEq(keysOf(rowsC[0]), ['created_at', 'deleted_at', 'department_id', 'department_name', 'grade', 'id', 'owner_email', 'owner_id', 'owner_name', 'status', 'task_name', 'updated_at']) &&
      alRow?.actor_id === ADM.uid && alRow?.detail?.purpose === 'csv' && alRow?.detail?.filters?.owner_id === B.uid && alRow?.detail?.count === rowsC.length &&
      Boolean(ld) && ld.status === 200 && (asObj(ld)?.rows ?? []).length >= 1 && (asObj(ld)?.rows ?? []).every((x) => x.department_id === bDept) &&
      lg.status === 200 && (asObj(lg)?.rows ?? []).every((x) => x.grade === 'A') && badOk);

    // ---- AC09-05: A·pending -> 42501 forbidden / anon -> 401 42501 (또는 404 PGRST202) ----
    {
      const actual = {};
      let pass = true;
      for (const [fn, body] of ADMIN_RPCS(pb.id)) {
        const xa = await rpc(fn, A.token, body);
        const xp = await rpc(fn, P.token, body);
        const xn = await rpc(fn, undefined, body);
        actual[fn] = { A: brief(xa), pending: brief(xp), anon: brief(xn) };
        pass = pass && rpcErr(xa, '42501', 'forbidden') && xa.status === 403 && rpcErr(xp, '42501', 'forbidden') && anonDenied(xn);
      }
      record('AC09-05', 'AC-09', 'A·pending·anon 이 관리자 RPC #57~#60 호출 -> 403 42501 forbidden / 403 42501 forbidden / 401 42501', '각 거부', actual, pass);
    }

    // ---- ADM04-01: admin_ops_summary(7) ----
    {
      const o = await rpc('admin_ops_summary', ADM.token, { p_days: 7 });
      const ob = asObj(o);
      const oText = JSON.stringify(ob ?? null);
      const c1 = evalCase(1);
      const o0 = await rpc('admin_ops_summary', ADM.token, { p_days: 0 });
      record('ADM04-01', 'ADM-04', 'admin_ops_summary(7, #60) -> 키 구조(runs·error_top·stage_avg_ms·tokens·today), 응답에 작업명·업무 내용 없음 / p_days 0 -> 22023 invalid_filter',
        '200 + 키 + leak 0 + 22023',
        { status: o.status, keys: keysOf(ob), runs_keys: keysOf(ob?.runs), by_status: keysOf(ob?.runs?.by_status), today: ob?.today ?? null,
          leaks: [M4_PREFIX, '[rls_check', c1.problem.slice(0, 20)].filter((s) => oText.includes(s)), invalid: brief(o0) },
        o.status === 200 && ['error_top', 'runs', 'stage_avg_ms', 'today', 'tokens'].every((k) => keysOf(ob)?.includes(k)) &&
        jsonEq(keysOf(ob?.runs), ['by_status', 'success_rate', 'total']) &&
        jsonEq(keysOf(ob?.runs?.by_status), ['awaiting_approval', 'cancelled', 'completed', 'failed', 'running']) &&
        jsonEq(keysOf(ob?.today), ['active_model', 'daily_limit', 'used']) && Array.isArray(ob?.error_top) && Array.isArray(ob?.tokens) &&
        !oText.includes('[rls_check') && !oText.includes(c1.problem.slice(0, 20)) && rpcErr(o0, '22023', 'invalid_filter'));
    }

    // ---- F06-01·02: 로그인 감사(auth.sessions 트리거), record_login 은 기록 없음 ----
    {
      mark = await auditMaxId(ADM.token);
      const l = await login(acc.B.email);
      const al1 = await auditRows(ADM.token, 'auth.login', B.uid, mark);
      const row = al1.rows?.[0] ?? null;
      record('F06-01', 'SEC-F-06', 'POST /auth/v1/token 으로 B 로그인(record_login 호출 없음) -> auth.login +1, actor=B, detail {status, aal, via:session}(IP·User-Agent 없음)',
        '로그인 200 + 감사 +1', { login: l.info, rows: al1.rows?.length ?? null, actor_is_B: row?.actor_id === B.uid, detail: row?.detail ?? null },
        l.ok && al1.rows?.length === 1 && row.actor_id === B.uid && row.detail?.via === 'session' && row.detail?.status === 'active' &&
        jsonEq(keysOf(row.detail), ['aal', 'status', 'via']));
      const mark2 = await auditMaxId(ADM.token);
      const rl = await rpc('record_login', l.ok ? l.token : B.token, {});
      const al2 = await auditRows(ADM.token, 'auth.login', B.uid, mark2);
      record('F06-02', 'SEC-F-06', 'record_login 호출 -> 2xx, auth.login 기록 수 변화 없음(no-op, 같은 로그인 2건 방지)', '2xx + 0건',
        { status: rl.status, rows: al2.rows?.length ?? null }, ok2xx(rl.status) && al2.rows?.length === 0);
    }
  } finally {
    await softDelete(B.token, created.B);
    await softDelete(ADM.token, created.ADM);
  }
}

// ---------------------------------------------------------------------------
// admin-users (M4 ADM-01·02·F-10, C4): 일회용 계정은 {prefix}-m4u-<무작위8>@{domain}. 비밀번호는 실행마다 무작위 32자, 메모리에만
//   (SECRETS 에 넣어 결과·콘솔에 섞이면 저장을 멈춘다 -> 실행 뒤 아무도 로그인할 수 없다). 기존 테스트 계정 4개의 역할·상태는 건드리지 않는다.
//   finally: 승격한 계정이 남아 있으면 강등, active 로 남은 계정은 정지. --keep-pending 이면 두 번째 계정('[M4 QA] 승인 대상')만 pending 유지.
//   Auth 요청 약 7~9건(관리자 로그인 1, 가입 2 + 거부될 가입 1·로그인 1, 재로그인 2, 토큰 없을 때 로그인 최대 2). Gemini 0.
// ---------------------------------------------------------------------------
async function phaseAdminUsers(acc, args) {
  console.log('\n== M4 admin-users (일회용 계정 승인·정지·재활성·승격·강등, 부서 추가·수정·비활성) ==');
  const ADM = await login(acc.ADMIN.email);
  if (!ADM.ok) return { ready: false, reason: 'login' };
  const admProf = await getProfile(ADM);
  if (admProf?.role === 'admin' && admProf?.status === 'suspended') return { ready: false, reason: 'admin_suspended' };
  if (admProf?.status !== 'active' || admProf?.role !== 'admin') return { ready: false, reason: 'activation' };
  const dept = await fetchDepartment();
  if (!dept) return { ready: true };

  const rand = () => randomBytes(4).toString('hex');
  const mkAcc = (label, name, keep = false) => {
    const a = { label, email: `${CFG.prefix}-m4u-${rand()}@${CFG.domain}`, password: generateTestPassword(32), name, keep, uid: null, token: null };
    SECRETS.add(a.password);
    return a;
  };
  const u1 = mkAcc('U1', `${M4_PREFIX} 승인 대상 1`);
  const u2 = mkAcc('U2', args.keepPending ? '[M4 QA] 승인 대상' : `${M4_PREFIX} 승인 대상 2`, args.keepPending);
  const accounts = [u1, u2];
  const testDept = { id: null, name: `${M4_PREFIX} 부서 ${rand()}` };
  const upd = (uid, body) => rpc('admin_update_profile', ADM.token, { p_user_id: uid, ...body });
  const finalStates = [];
  let u1Project = null;

  // 상태 변경 1회 + profile.update 감사 +1 확인
  async function changeAndAudit(id, desc, uid, body, expectBefore, expectAfter) {
    const mark = await auditMaxId(ADM.token);
    const r = await upd(uid, body);
    const a = await auditRows(ADM.token, 'profile.update', uid, mark);
    const row = a.rows?.[0] ?? null;
    const pass = r.status === 200 && a.rows?.length === 1 && row.actor_id === ADM.uid && row.detail?.via === 'rpc' &&
      jsonEq(row.detail?.before, expectBefore) && jsonEq(row.detail?.after, expectAfter);
    record(id, 'ADM-01', desc, `200 + profile.update +1 ${JSON.stringify(expectBefore)} -> ${JSON.stringify(expectAfter)}`,
      { status: r.status, result: asObj(r) ? { role: asObj(r).role, status: asObj(r).status } : errInfo(r), audit: auditBrief(a.rows), before: row?.detail?.before ?? null, after: row?.detail?.after ?? null },
      pass);
    return pass;
  }

  try {
    // ---- ADM02-01: 부서 추가 -> department.create ----
    let mark = await auditMaxId(ADM.token);
    let r = await http('POST', '/rest/v1/departments?select=id,name,active', { token: ADM.token, body: { name: testDept.name }, prefer: 'return=representation' });
    testDept.id = asRows(r)?.[0]?.id ?? null;
    let au = testDept.id ? await auditRows(ADM.token, 'department.create', testDept.id, mark) : { rows: null };
    record('ADM02-01', 'ADM-02', `관리자 부서 추가(${M4_PREFIX} 부서 …) -> 201, 감사 department.create {before:null, after:{name, active:true}}`, '201 + 감사 +1',
      { status: r.status, audit: auditBrief(au.rows), detail_ok: jsonEq(au.rows?.[0]?.detail, { before: null, after: { name: testDept.name, active: true } }) },
      r.status === 201 && Boolean(testDept.id) && au.rows?.length === 1 && au.rows[0].actor_id === ADM.uid &&
      jsonEq(au.rows[0].detail, { before: null, after: { name: testDept.name, active: true } }));
    if (!testDept.id) return { ready: true, accounts: [] };

    // ---- ADM02-02: 이름 수정 -> department.update {before:{name}, after:{name}} ----
    const newName = `${testDept.name} 수정`;
    mark = await auditMaxId(ADM.token);
    r = await http('PATCH', `/rest/v1/departments?id=eq.${testDept.id}&select=id,name`, { token: ADM.token, body: { name: newName }, prefer: 'return=representation' });
    au = await auditRows(ADM.token, 'department.update', testDept.id, mark);
    record('ADM02-02', 'ADM-02', '부서 이름 수정 -> 200 1행, 감사 department.update {before:{name}, after:{name}}', '200 + 감사 +1',
      { status: r.status, rows: asRows(r)?.length ?? null, audit: au.rows?.map((x) => x.detail) ?? null },
      r.status === 200 && asRows(r)?.length === 1 && au.rows?.length === 1 && jsonEq(au.rows[0].detail, { before: { name: testDept.name }, after: { name: newName } }));
    const oldName = testDept.name;
    testDept.name = newName;

    // ---- ADM02-04: 이름 중복 23505 / 101자 23514 (PostgREST 409 / 400, 코드로 판정) ----
    const dup = await http('POST', '/rest/v1/departments', { token: ADM.token, body: { name: newName } });
    const long = await http('POST', '/rest/v1/departments', { token: ADM.token, body: { name: 'x'.repeat(101) } });
    const anonList = await http('GET', `/rest/v1/departments?select=id&id=eq.${testDept.id}`);
    record('ADM02-04', 'ADM-02', '같은 이름 부서 추가 -> 23505(departments_name_key, 409), 101자 -> 23514(departments_name_not_blank, 400) / anon 가입 목록에 새 부서 보임(활성)',
      '23505 + 23514 + anon 1건', { dup: brief(dup), long: brief(long), anon: rowsInfo(anonList), old_name: oldName.length },
      errInfo(dup).code === '23505' && errInfo(long).code === '23514' && anonList.status === 200 && asRows(anonList)?.length === 1);

    // ---- 일회용 계정 가입 2개 ----
    const signRes = {};
    for (const a of accounts) {
      const s = await http('POST', '/auth/v1/signup', { body: { email: a.email, password: a.password, data: { name: a.name, department_id: dept.id, consent: true } } });
      const d = asObj(s) ?? {};
      if (d.access_token) { SECRETS.add(d.access_token); a.token = d.access_token; }
      if (d.refresh_token) SECRETS.add(d.refresh_token);
      a.uid = d.user?.id ?? d.id ?? null;
      signRes[a.label] = s.status === 429 ? 'rate_limited' : ok2xx(s.status) ? 'ok' : errInfo(s);
    }
    const signedUp = accounts.every((a) => a.uid);
    record('ADM01-00', 'setup', `일회용 계정 2개 가입 (${CFG.prefix}-m4u-*, 무작위 비밀번호는 메모리에만)`, '2xx x2',
      { emails: accounts.map((a) => a.email), result: signRes }, signedUp,
      signedUp ? undefined : (Object.values(signRes).includes('rate_limited') ? 'rate_limited — Auth 가입 한도. 5분 뒤 admin-users 다시 실행' : 'Confirm email 꺼짐·부서 확인'));
    if (!signedUp) return { ready: true };
    for (const a of accounts) {
      if (!a.token) { const l = await login(a.email, a.password); if (l.ok) a.token = l.token; }
    }

    // ---- ADM01-01: 가입 직후 pending -> 업무 테이블 거부 ----
    const p0 = await http('GET', `/rest/v1/profiles?select=status,role&user_id=eq.${u1.uid}`, { token: u1.token });
    r = await http('POST', '/rest/v1/projects', { token: u1.token, body: { task_name: `${M4_PREFIX} pending 생성 시도` }, prefer: 'return=representation' });
    const dw = await http('POST', '/rest/v1/departments', { token: u1.token, body: { name: `${M4_PREFIX} pending 부서 시도 ${rand()}` } });
    record('ADM01-01', 'AUTH-02', '가입 직후 U1: profiles status pending·role user, projects 생성 403 42501, 부서 추가 403 42501',
      'pending/user + 42501 x2', { profile: asRows(p0)?.[0] ?? null, project: errInfo(r), dept: errInfo(dw) },
      asRows(p0)?.[0]?.status === 'pending' && asRows(p0)?.[0]?.role === 'user' && denied42501(r) && denied42501(dw));

    // ---- ADM01-02: 승인 ----
    await changeAndAudit('ADM01-02', '관리자 U1 승인(pending -> active) -> profile.update {status} via rpc', u1.uid, { p_status: 'active' }, { status: 'pending' }, { status: 'active' });

    // ---- ADM01-03: 재로그인 후 작업 생성 ----
    let l = await login(u1.email, u1.password);
    if (l.ok) u1.token = l.token;
    r = await http('POST', '/rest/v1/projects?select=id', { token: u1.token, body: { task_name: `${M4_PREFIX} 승인 후 작업 ${new Date().toISOString()}` }, prefer: 'return=representation' });
    u1Project = asRows(r)?.[0]?.id ?? null;
    if (u1Project) await softDelete(u1.token, [u1Project]); // 정지 뒤에는 본인도 수정할 수 없으므로 바로 소프트 삭제(행은 소유자에게 계속 보임)
    record('ADM01-03', 'ADM-01', '승인된 U1 재로그인 -> 작업 생성 201', '로그인 200 + 201', { login: l.info, create: r.status }, l.ok && r.status === 201 && Boolean(u1Project));

    // ---- F10-01: 본인 이름·부서 변경 -> profile.self_update 1건 ----
    mark = await auditMaxId(ADM.token);
    const newU1Name = `${u1.name} (이름 변경)`;
    r = await http('PATCH', `/rest/v1/profiles?user_id=eq.${u1.uid}&select=user_id,name,department_id`, { token: u1.token, body: { name: newU1Name, department_id: testDept.id }, prefer: 'return=representation' });
    au = await auditRows(ADM.token, 'profile.self_update', u1.uid, mark);
    const su = au.rows?.[0] ?? null;
    record('F10-01', 'SEC-F-10', 'U1 본인 이름·부서 변경(PATCH profiles) -> 200 1행, 감사 profile.self_update 1건 actor=U1, before/after {name, department_id}, via self',
      '200 + 감사 +1', { status: r.status, rows: asRows(r)?.length ?? null, audit: auditBrief(au.rows), after: su?.detail?.after ?? null },
      r.status === 200 && asRows(r)?.length === 1 && au.rows?.length === 1 && su.actor_id === u1.uid && su.detail?.via === 'self' &&
      jsonEq(su.detail?.before, { name: u1.name, department_id: dept.id }) && jsonEq(su.detail?.after, { name: newU1Name, department_id: testDept.id }));

    // ---- ADM01-04: 정지 -> 로그인은 되지만 RLS 거부 ----
    await changeAndAudit('ADM01-04', '관리자 U1 정지(active -> suspended)', u1.uid, { p_status: 'suspended' }, { status: 'active' }, { status: 'suspended' });
    l = await login(u1.email, u1.password);
    if (l.ok) u1.token = l.token;
    const sg = await http('GET', '/rest/v1/projects?select=id', { token: u1.token });
    const sp = await http('POST', '/rest/v1/projects', { token: u1.token, body: { task_name: `${M4_PREFIX} 정지 후 생성 시도` }, prefer: 'return=representation' });
    record('ADM01-04b', 'AUTH-02', '정지된 U1: 로그인은 되지만(GoTrue) projects 조회 [] · 생성 403 42501 (서버 강제)', '로그인 200 + [] + 42501',
      { login: l.info, select: rowsInfo(sg), create: errInfo(sp) }, l.ok && emptyRows(sg) && denied42501(sp));

    // ---- ADM01-05: 재활성 -> 본인 작업 다시 보임 ----
    await changeAndAudit('ADM01-05', '관리자 U1 재활성(suspended -> active)', u1.uid, { p_status: 'active' }, { status: 'suspended' }, { status: 'active' });
    const rg = u1Project ? await http('GET', `/rest/v1/projects?select=id&id=eq.${u1Project}`, { token: u1.token }) : null;
    record('ADM01-05b', 'ADM-01', '재활성 U1: 본인 작업 다시 조회 1건', '200 + 1건', rg ? rowsInfo(rg) : null, Boolean(rg) && rg.status === 200 && asRows(rg)?.length === 1);

    // ---- ADM01-06: 승격 -> 관리자 RPC 허용 -> 즉시 강등 -> 거부 -> 정지 ----
    await changeAndAudit('ADM01-06', '관리자 U1 승격(user -> admin)', u1.uid, { p_role: 'admin' }, { role: 'user' }, { role: 'admin' });
    const asAdmin = await rpc('admin_ops_summary', u1.token, { p_days: 1 });
    await changeAndAudit('ADM01-07', '관리자 U1 즉시 강등(admin -> user)', u1.uid, { p_role: 'user' }, { role: 'admin' }, { role: 'user' });
    const asUser = await rpc('admin_ops_summary', u1.token, { p_days: 1 });
    record('ADM01-07b', 'AUTH-04', '승격 동안 U1 관리자 RPC 200, 강등 직후 42501 forbidden (역할은 요청마다 서버 판정)', '200 -> 42501',
      { promoted: asAdmin.status, demoted: brief(asUser) }, asAdmin.status === 200 && rpcErr(asUser, '42501', 'forbidden'));
    await changeAndAudit('ADM01-08', '관리자 U1 정지(마무리)', u1.uid, { p_status: 'suspended' }, { status: 'active' }, { status: 'suspended' });

    // ---- U2: --keep-pending 이면 pending 유지(QA 화면 승인 시험용), 아니면 정지 ----
    if (u2.keep) {
      record('ADM01-09', 'ADM-01', "U2 '[M4 QA] 승인 대상' pending 유지 (--keep-pending, QA 화면 승인용)", 'pending', { email: u2.email }, true);
    } else {
      await changeAndAudit('ADM01-09', '관리자 U2 정지(pending -> suspended)', u2.uid, { p_status: 'suspended' }, { status: 'pending' }, { status: 'suspended' });
    }

    // ---- ADM02-03: 부서 비활성 -> 감사, anon 목록에서 빠짐, 그 부서로 가입 거부 ----
    mark = await auditMaxId(ADM.token);
    r = await http('PATCH', `/rest/v1/departments?id=eq.${testDept.id}&select=id,active`, { token: ADM.token, body: { active: false }, prefer: 'return=representation' });
    au = await auditRows(ADM.token, 'department.update', testDept.id, mark);
    const anon2 = await http('GET', `/rest/v1/departments?select=id&id=eq.${testDept.id}`);
    const admSee = await http('GET', `/rest/v1/departments?select=id,active&id=eq.${testDept.id}`, { token: ADM.token }); // 0100 departments_select_authenticated: 관리자는 비활성 포함 전체
    const badEmail = `${CFG.prefix}-m4u-${rand()}@${CFG.domain}`;
    const badPw = generateTestPassword(32);
    SECRETS.add(badPw);
    const bs = await http('POST', '/auth/v1/signup', { body: { email: badEmail, password: badPw, data: { name: `${M4_PREFIX} 비활성 부서 가입`, department_id: testDept.id, consent: true } } });
    if (asObj(bs)?.access_token) SECRETS.add(asObj(bs).access_token);
    const bl = await login(badEmail, badPw);
    record('ADM02-03', 'ADM-02', '부서 비활성 -> 감사 department.update {active:true -> false}, anon 가입 목록에서 빠짐·관리자에게는 비활성으로 보임, 그 부서로 가입 거부(invalid_signup: department, GoTrue 500 으로 감쌈)·계정 없음',
      '200 + 감사 +1 + anon [] + 가입 실패 + 로그인 400',
      { status: r.status, audit: au.rows?.map((x) => x.detail) ?? null, anon: rowsInfo(anon2), admin_sees_inactive: asRows(admSee)?.[0]?.active === false, signup: errInfo(bs), login: bl.info },
      r.status === 200 && au.rows?.length === 1 && asRows(admSee)?.length === 1 && asRows(admSee)[0].active === false && jsonEq(au.rows[0].detail, { before: { active: true }, after: { active: false } }) &&
      emptyRows(anon2) && !ok2xx(bs.status) && bs.status !== 0 && !bl.ok && bl.info.status === 400);
  } finally {
    // 승격 계정이 남지 않게: admin -> user, active -> suspended, (keep 이 아닌) pending -> suspended
    const ids = accounts.map((a) => a.uid).filter(Boolean);
    const notes = [];
    if (ids.length) {
      const pr = await http('GET', `/rest/v1/profiles?select=user_id,email,role,status&user_id=in.(${ids.join(',')})`, { token: ADM.token });
      for (const p of asRows(pr) ?? []) {
        const a = accounts.find((x) => x.uid === p.user_id);
        if (p.role === 'admin') { const x = await upd(p.user_id, { p_role: 'user' }); if (!ok2xx(x.status)) notes.push(`강등 실패 ${p.email}: ${brief(x)}`); }
        if (p.status === 'active' || (p.status === 'pending' && !a?.keep)) {
          const x = await upd(p.user_id, { p_status: 'suspended' });
          if (!ok2xx(x.status)) notes.push(`정지 실패 ${p.email}: ${brief(x)}`);
        }
      }
      const after = await http('GET', `/rest/v1/profiles?select=user_id,email,role,status&user_id=in.(${ids.join(',')})`, { token: ADM.token });
      for (const p of asRows(after) ?? []) finalStates.push({ email: p.email, role: p.role, status: p.status });
    }
    if (testDept.id) {
      const dchk = await http('GET', `/rest/v1/departments?select=id,active&id=eq.${testDept.id}`, { token: ADM.token });
      if (asRows(dchk)?.[0]?.active) await http('PATCH', `/rest/v1/departments?id=eq.${testDept.id}`, { token: ADM.token, body: { active: false } });
    }
    const adminsLeft = finalStates.filter((x) => x.role === 'admin').length;
    const activeLeft = finalStates.filter((x) => x.status === 'active').length;
    const pendingOk = finalStates.filter((x) => x.status === 'pending').length === (args.keepPending && u2.uid ? 1 : 0);
    record('ADM01-CLEANUP', 'setup', '일회용 계정 최종 상태: admin 0, active 0 (--keep-pending 이면 U2 만 pending)', 'admin 0 + active 0',
      { accounts: finalStates, admins_left: adminsLeft, active_left: activeLeft, notes },
      ids.length === 0 || (finalStates.length === ids.length && adminsLeft === 0 && activeLeft === 0 && pendingOk && notes.length === 0),
      adminsLeft || activeLeft ? 'SQL Editor 에서 cleanup_test_data.sql 23)·24) 로 일회용 계정을 정리하세요' : undefined);
  }
  return { ready: true, accounts: finalStates };
}

async function runAdminUsers(args, acc) {
  const res = await phaseAdminUsers(acc, args);
  if (!res.ready) {
    writeResult(args, { stage: 'admin-users', ready: false, reason: res.reason });
    console.log(res.reason === 'admin_suspended'
      ? '\n[준비 필요] 테스트 관리자가 정지 상태입니다. resume_test_admin.sql 실행 후 다시 실행하고, 끝나면 suspend_test_admin.sql.'
      : '\n[준비 필요] ADMIN 로그인·활성 상태를 확인하세요.');
    return 2;
  }
  const failed = writeResult(args, { stage: 'admin-users', ready: true, disposable_accounts: res.accounts ?? [] });
  return failed > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// ac14 (M4 AC-14, LLM-06·10, C5): 사용자가 관리자 화면에서 만든 비활성 설정(U5)을 구별 속성으로 찾는다 —
//   비활성 · provider gemini · last_test_ok = true · 분석 모델(stage_models.analyze || model) ≠ 현재 활성 설정의 분석 모델.
//   이름에 'AC-14' 가 든 후보가 1개면 그것, 없고 후보가 1개면 그것. 0개·여러 개면 후보(이름·모델·마지막 시험)를 출력하고 SKIP.
//   흐름: 활성 전환 -> A 분석 start(202 응답 model) -> 바로 원래 활성 복구(실행은 시작 시점 설정 유지, LLM-06 — 전체 사용자 영향 구간을 수 초로)
//         -> run 종료 대기 -> runs.model·setting_id·status. 실패 항목은 소프트 삭제 전에 runDiag 를 남긴다. finally 에서 복구 재확인.
//   Gemini 3~6회(분석 1회, AC-14 설정의 모델 쿼터).
// ---------------------------------------------------------------------------
async function phaseAc14(acc) {
  console.log('\n== M4 AC-14 (활성 설정 변경 -> 새 실행에 새 모델 기록) ==');
  const A = await login((process.env.AC14_AS === 'B' ? acc.B : acc.A).email); // 오케스트레이터 수정: 일일 한도 소진 시 AC14_AS=B
  const ADM = await login(acc.ADMIN.email);
  if (!A.ok || !ADM.ok) return { ready: false, reason: 'login' };
  const admProf = await getProfile(ADM);
  if (admProf?.role === 'admin' && admProf?.status === 'suspended') return { ready: false, reason: 'admin_suspended' };
  if (admProf?.status !== 'active' || admProf?.role !== 'admin') return { ready: false, reason: 'activation' };

  const effModel = (s) => (s?.stage_models?.analyze || s?.model || null);
  const { rows } = await m3aList(ADM.token);
  const orig = rows?.find((x) => x.is_active) ?? null;
  const cands = (rows ?? []).filter((x) => !x.is_active && x.provider === 'gemini' && x.last_test_ok === true && orig && effModel(x) !== effModel(orig));
  const named = cands.filter((x) => AC14_NAME_RE.test(x.name ?? ''));
  const target = named.length === 1 ? named[0] : named.length === 0 && cands.length === 1 ? cands[0] : null;
  const ids = ['AC14-01', 'AC14-02', 'AC14-03'];
  if (!orig || !target) {
    const shown = (rows ?? []).filter((x) => !x.is_active).map((x) => ({ name: x.name, provider: x.provider, model: x.model, analyze_model: effModel(x), last_test_ok: x.last_test_ok, last_test_at: x.last_test_at }));
    for (const id of ids) {
      record(id, 'AC-14', 'AC-14 설정 실행 (건너뜀)', "활성 설정 1개 + 비활성·gemini·연결 테스트 성공·다른 모델 설정 1개(이름에 'AC-14' 우선)",
        { orig_active: orig ? { name: orig.name, model: effModel(orig) } : null, candidates: shown, matched: cands.length, matched_ac14_name: named.length }, null,
        !orig ? '활성 설정이 없음' : cands.length === 0 ? 'U5 설정(비활성, 연결 테스트 성공, 활성과 다른 모델)이 없음' : '후보가 여러 개 — 이름에 AC-14 를 넣거나 나머지를 정리');
    }
    return { ready: true };
  }
  const expectModel = effModel(target);
  const pj = await m3bProject(A.token, `${M4_PREFIX} ac14 ${new Date().toISOString()}`, evalCase(1));
  let restored = true;
  let runId = null;
  try {
    if (!pj.id || pj.info) {
      record('AC14-01', 'AC-14', 'A 작업 준비 실패', '작업 + 입력', pj.info, false);
      return { ready: true };
    }
    const a = await rpc('admin_activate_llm_setting', ADM.token, { p_id: target.id });
    restored = !ok2xx(a.status);
    const s = ok2xx(a.status) ? await startRun(A.token, pj.id) : null;
    const b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: orig.id });
    restored = ok2xx(b.status);
    const run = s ? asObj(s) : null;
    runId = run?.run_id ?? null;
    record('AC14-01', 'AC-14', `AC-14 설정('${target.name}') 활성 -> A 분석 start -> 202 응답 model = 새 모델(${expectModel}) -> 원래 활성 즉시 복구`,
      '202 + model 일치', { activate: brief(a), start: s ? { status: s.status, provider: run?.provider ?? null, model: run?.model ?? null, err: s.status === 202 ? null : errInfo(s) } : null, restore: brief(b) },
      s?.status === 202 && run?.model === expectModel && run?.provider === 'gemini');
    const row = runId ? await pollRun(A.token, runId, 160_000) : null;
    const full = runId ? await http('GET', `/rest/v1/runs?select=id,status,model,provider,setting_id,error_code&id=eq.${runId}`, { token: A.token }) : null;
    const fr = full ? asRows(full)?.[0] ?? null : null;
    const ok2 = row?.status === 'awaiting_approval' && fr?.model === expectModel && fr?.setting_id === target.id;
    record('AC14-02', 'AC-14', 'run 종료 후 runs: model = 새 모델, setting_id = AC-14 설정, status awaiting_approval (LLM-10, 복구 뒤에도 시작 시점 설정 유지 LLM-06)',
      'model·setting_id 일치 + awaiting_approval',
      ok2 ? { status: fr.status, model: fr.model, setting_is_ac14: fr.setting_id === target.id } : { ...(await runDiag(A.token, runId, s)), model: fr?.model ?? null, setting_is_ac14: fr ? fr.setting_id === target.id : null },
      ok2, ok2 ? undefined : '진단 필드(run_id·status·error_code·http_status·last_error)는 정리 전에 기록함');
  } finally {
    if (!restored) {
      const b = await rpc('admin_activate_llm_setting', ADM.token, { p_id: orig.id });
      restored = ok2xx(b.status);
    }
    const after = await m3aList(ADM.token);
    const actives = (after.rows ?? []).filter((x) => x.is_active);
    const notice = asObj(await rpc('get_llm_notice', undefined, {}));
    record('AC14-03', 'AC-14', '원래 설정 재활성 확인: 관리자 목록 활성 1개 = 원래 설정, AC-14 설정 비활성, get_llm_notice active true',
      '활성 1개 = 원래', { active_count: actives.length, active_is_original: actives[0]?.id === orig.id, ac14_active: (after.rows ?? []).find((x) => x.id === target.id)?.is_active ?? null, notice },
      actives.length === 1 && actives[0].id === orig.id && notice?.active === true,
      actives[0]?.id === orig.id ? undefined : '관리자 화면에서 원래 설정을 즉시 다시 활성으로 지정하세요');
    if (pj.id) await softDelete(A.token, [pj.id]);
  }
  return { ready: true };
}

async function runAc14(args, acc) {
  const res = await phaseAc14(acc);
  if (!res.ready) {
    writeResult(args, { stage: 'ac14', ready: false, reason: res.reason });
    console.log(res.reason === 'admin_suspended'
      ? '\n[준비 필요] 테스트 관리자가 정지 상태입니다. resume_test_admin.sql 실행 후 다시 실행하고, 끝나면 suspend_test_admin.sql.'
      : '\n[준비 필요] A·ADMIN 로그인·활성 상태를 확인하세요.');
    return 2;
  }
  const failed = writeResult(args, { stage: 'ac14', ready: true });
  return failed > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// 출력
// ---------------------------------------------------------------------------
function writeResult(args, extra) {
  const passed = results.filter((x) => x.pass === true).length;
  const failed = results.filter((x) => x.pass === false).length;
  const skipped = results.filter((x) => x.pass === null).length;
  const out = {
    tool: 'supabase/tests/rest/rls_check.mjs',
    run_at: new Date().toISOString(),
    target_host: new URL(CFG.url).host,
    mode: args.mode,
    ...extra,
    summary: { total: results.length, passed, failed, skipped },
    results,
  };
  let json = JSON.stringify(out, null, 2);
  // 안전장치: 토큰·비밀번호·키가 결과에 섞였으면 저장하지 않는다
  for (const s of [...SECRETS, CFG.password, CFG.anonKey]) {
    if (s && json.includes(s)) {
      throw new Error('결과에 비밀값이 포함되어 저장을 중단했습니다 (스크립트 버그). 결과를 공유하지 마세요.');
    }
  }
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, json + '\n', 'utf8');
  console.log('\n' + json);
  console.log(`\n결과 저장: ${args.out}`);
  console.log(`요약: total=${results.length} passed=${passed} failed=${failed} skipped=${skipped}`);
  if (skipped) {
    console.log(`[주의] SKIP 항목: ${results.filter((x) => x.pass === null).map((x) => x.id).join(', ')}`);
    console.log('  AC04-*: SQL Editor 에서 supabase/scripts/m2_fixture_artifacts.sql 실행 후 다시 check');
    console.log('  AC12-06: --llm-live 와 활성 설정이 필요 / AC16-02·AC16-03·LLM06-*: 활성 설정(T10)이 필요');
    console.log('  RUN-01·PII-01: --llm-live 필요 / RUN-04·RUN-08·RUN-02a·RUN-06·AC15-01: 활성 설정 필요 / RUN-06: 분 경계면 다시 실행');
    console.log('  AC10-01: 관리자 화면의 \'[M3b AC-10] 잘못된 모델\' 설정(U7, 비활성)이 필요');
    console.log('  AC09-03: 계정 B 의 실행이 있는 작업 필요(같은 check 의 M3b 활성 설정 구간) / AC14-*: 비활성 \'M4 AC-14\' 설정(U5, 연결 테스트 성공)이 필요');
  }
  return failed;
}

// ---------------------------------------------------------------------------
// rotate-password (SEC-F-01)
//   1) .env 의 현재 TEST_PASSWORD(구 비밀번호)로 테스트 계정 4개에 로그인 — 하나라도 실패하면 아무것도 바꾸지 않는다
//   2) 새 비밀번호(32자, 영문 대소문자·숫자) 생성, 새 .env 내용을 임시 파일로 준비
//   3) 각 계정 PUT /auth/v1/user {password} — 실패하면 이미 바꾼 계정을 구 비밀번호로 되돌린다(같은 세션 토큰)
//   4) 전부 성공하면 임시 파일을 rename 해 .env 의 TEST_PASSWORD 줄만 교체(백업 없음)
//   5) 새 비밀번호로 재로그인 확인
// 비밀번호 값은 어떤 경우에도 출력하지 않는다. 이메일 패턴이 같은 다른 계정(예: 보안 검토용 계정)은
// 비밀번호를 모르므로 대상이 아니다 — M6 cleanup_test_data.sql 로 정리한다.
// ---------------------------------------------------------------------------
function redact(text) {
  let t = String(text);
  for (const s of [...SECRETS, CFG && CFG.password, CFG && CFG.anonKey]) {
    if (s && s.length >= 6) t = t.split(s).join('[REDACTED]');
  }
  return t;
}
const say = (...parts) => console.log(redact(parts.join(' ')));

function authErrHint(code) {
  switch (code) {
    case 'reauthentication_needed':
    case 'reauthentication_not_valid':
      return 'Authentication -> Providers -> Email 의 "Secure password change"(재인증 요구)가 켜져 있습니다. 잠시 끄고 다시 실행하거나, 대시보드에서 비밀번호를 바꾸세요.';
    case 'weak_password':
      return 'Auth 비밀번호 정책(Password requirements)이 특수문자 등을 요구합니다. 생성 규칙은 영문 대소문자·숫자 32자입니다 — 정책을 확인하세요.';
    case 'same_password':
      return '새 비밀번호가 기존과 같다고 판정됐습니다(정상이라면 일어나지 않음). 다시 실행하세요.';
    case 'over_request_rate_limit':
    case 'over_email_send_rate_limit':
      return 'Auth 요청 한도에 걸렸습니다. 5분 뒤 다시 실행하세요.';
    default:
      return null;
  }
}

async function changePassword(token, newPassword) {
  const r = await http('PUT', '/auth/v1/user', { token, body: { password: newPassword } });
  return { ok: r.status === 200, info: errInfo(r) };
}

async function rotatePassword(args, acc) {
  console.log(`대상: ${new URL(CFG.url).host}  모드: rotate-password`);
  const targets = Object.entries(acc); // A, B, ADMIN, PENDING
  console.log(`테스트 계정: ${targets.map(([, a]) => a.email).join(', ')}`);
  console.log('(이메일 패턴이 같은 다른 계정은 비밀번호를 모르므로 대상이 아닙니다. M6 정리 대상)');

  if (CFG.passwordFromProcessEnv) {
    console.error('[설정 오류] TEST_PASSWORD 가 셸 환경변수로 지정돼 있습니다. rotate 는 .env 파일 값을 바꾸므로 환경변수를 지우고 다시 실행하세요.');
    return 3;
  }
  const oldPassword = CFG.password;
  SECRETS.add(oldPassword);

  // 1) 구 비밀번호로 전부 로그인
  console.log('\n== 1. 구 비밀번호로 로그인 ==');
  const sess = {};
  let loginFailed = false;
  for (const [label, a] of targets) {
    const l = await login(a.email, oldPassword);
    say(`  ${label.padEnd(7)} ${a.email}: ${l.ok ? '로그인 성공' : `실패 ${JSON.stringify(l.info)}`}`);
    if (l.ok) sess[label] = l; else loginFailed = true;
  }
  if (loginFailed) {
    console.log('\n[중단] 구 비밀번호로 로그인하지 못한 계정이 있어 아무 계정도 바꾸지 않았습니다. .env 도 그대로입니다.');
    console.log('  - 400 invalid_credentials: 그 계정의 비밀번호가 .env 값과 다릅니다(이미 바뀌었거나 계정이 없음).');
    console.log('    계정이 없으면 rotate 후 signup 으로 만들거나, SQL Editor 에서 그 계정을 지우고(cleanup_test_data.sql 참고) signup 으로 다시 만드세요.');
    console.log('  - 429: 5분 뒤 다시 실행하세요.');
    return 1;
  }

  // 2) 새 비밀번호 + 새 .env 임시 파일 준비
  const newPassword = generateTestPassword(32);
  SECRETS.add(newPassword);
  if (testPasswordProblem(newPassword)) throw new Error('생성한 비밀번호가 규칙을 만족하지 않습니다 (스크립트 버그).');
  const envText = readFileSync(args.env, 'utf8');
  const { text: newEnvText, replaced } = replaceEnvValue(envText, 'TEST_PASSWORD', newPassword);
  const check = parseEnvFile; // 아래에서 임시 파일을 다시 읽어 확인
  let pending;
  try {
    pending = prepareAtomicWrite(args.env, newEnvText);
    if (check(pending.tmp).TEST_PASSWORD !== newPassword) {
      pending.discard();
      throw new Error('새 .env 내용 검증 실패 (TEST_PASSWORD 줄 교체 결과가 다름)');
    }
  } catch (e) {
    console.error(`[중단] .env 임시 파일을 준비하지 못해 계정을 바꾸지 않았습니다: ${redact(e.message)}`);
    return 1;
  }
  console.log(`\n새 비밀번호 생성 (32자, 영문 대소문자·숫자). .env 의 TEST_PASSWORD 줄 ${replaced || '(없음 -> 추가)'}개를 교체할 준비 완료.`);

  // 3) 계정별 변경
  console.log('\n== 2. 계정 비밀번호 변경 (PUT /auth/v1/user) ==');
  const state = {}; // label -> 'old' | 'new' | 'unknown'
  for (const [label] of targets) state[label] = 'old';
  let failure = null;
  for (const [label, a] of targets) {
    const r = await changePassword(sess[label].token, newPassword);
    if (r.ok) {
      state[label] = 'new';
      say(`  ${label.padEnd(7)} ${a.email}: 변경 성공`);
    } else {
      failure = { label, info: r.info };
      say(`  ${label.padEnd(7)} ${a.email}: 변경 실패 ${JSON.stringify(r.info)}`);
      const hint = authErrHint(r.info.code);
      if (hint) say(`          -> ${hint}`);
      break;
    }
  }

  if (failure) {
    // 되돌리기: 이미 바꾼 계정을 구 비밀번호로
    console.log('\n== 되돌리기 (이미 바꾼 계정을 구 비밀번호로) ==');
    for (const [label, a] of targets) {
      if (state[label] !== 'new') continue;
      const r = await changePassword(sess[label].token, oldPassword);
      if (r.ok) {
        state[label] = 'old';
        say(`  ${label.padEnd(7)} ${a.email}: 구 비밀번호로 되돌림`);
      } else {
        say(`  ${label.padEnd(7)} ${a.email}: 되돌리기 실패 ${JSON.stringify(r.info)} — 이 계정은 새 비밀번호 상태`);
      }
    }
    const stillNew = targets.filter(([l]) => state[l] === 'new');
    console.log('\n[실패] .env 는 바꾸지 않았습니다. 계정별 비밀번호 상태 (값은 출력하지 않음):');
    for (const [label, a] of targets) {
      console.log(`  ${label.padEnd(7)} ${a.email}: ${state[label] === 'new' ? '새 비밀번호 (아래 임시 파일에만 있음)' : '구 비밀번호 (.env 값)'}`);
    }
    if (stillNew.length) {
      console.log(`\n되돌리지 못한 계정이 있어 새 비밀번호가 담긴 임시 파일을 남겼습니다(구 비밀번호는 들어 있지 않음):\n  ${pending.tmp}`);
      console.log('  복구: 문제 원인을 해결한 뒤 이 임시 파일로 .env 를 직접 교체하고(rename) 나머지 계정을 다시 rotate 하거나,');
      console.log('        SQL Editor 에서 해당 계정을 지우고(cleanup_test_data.sql 참고) signup 으로 다시 만드세요. 복구 후 임시 파일은 지우세요.');
    } else {
      pending.discard();
      console.log('\n모든 계정이 구 비밀번호 상태로 돌아왔습니다. 원인을 해결한 뒤 다시 실행하세요.');
    }
    return 1;
  }

  // 4) .env 교체
  try {
    pending.commit();
  } catch (e) {
    console.error(`\n[실패] 모든 계정은 새 비밀번호로 바뀌었지만 .env 교체(rename)에 실패했습니다: ${redact(e.message)}`);
    console.error(`  새 비밀번호가 담긴 임시 파일: ${pending.tmp}`);
    console.error('  .env 를 연 프로그램을 닫고 이 임시 파일을 .env 로 직접 이름을 바꾸세요. 그 전에는 rls_check 가 로그인하지 못합니다.');
    return 1;
  }
  console.log('\n.env 의 TEST_PASSWORD 줄을 교체했습니다 (다른 줄·주석 보존, 백업 파일 없음).');

  // 5) 새 비밀번호로 재로그인
  console.log('\n== 3. 새 비밀번호로 재로그인 확인 ==');
  let reFailed = 0;
  for (const [label, a] of targets) {
    const l = await login(a.email, newPassword);
    say(`  ${label.padEnd(7)} ${a.email}: ${l.ok ? '로그인 성공' : `실패 ${JSON.stringify(l.info)}`}`);
    if (!l.ok) reFailed++;
  }
  const o = await login(acc.ADMIN.email, oldPassword);
  say(`  구 비밀번호로 ${acc.ADMIN.email} 로그인 -> ${o.ok ? '성공 (문제!)' : `거부 ${JSON.stringify(o.info)}`}`);
  if (reFailed || o.ok) {
    console.log('\n[확인 필요] 재로그인 결과가 예상과 다릅니다. 429 라면 5분 뒤 `check` 로 다시 확인하세요.');
    return 1;
  }
  console.log('\n완료. 다음: node supabase/tests/rest/rls_check.mjs check (테스트 관리자가 정지 상태면 resume_test_admin.sql 먼저)');
  console.log('검증하지 않을 때는 supabase/scripts/suspend_test_admin.sql 로 테스트 관리자를 정지해 두세요.');
  return 0;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(3);
  }
  if (args.help) {
    console.log('사용법: node supabase/tests/rest/rls_check.mjs [signup|check|all|rotate-password|limits|agent|admin-users|ac14] [--env PATH] [--out PATH] [--reuse] [--llm-live] [--keep-pending]');
    return 0;
  }
  try {
    // rotate-password 는 구 비밀번호로 로그인해야 하므로 약함 검사만 건너뛴다(빈 값은 거부).
    CFG = loadConfig(args.env, { skipPasswordStrength: args.mode === 'rotate-password' });
  } catch (e) {
    console.error(`[설정 오류] ${e.message}`);
    return 3;
  }
  const acc = accountsOf(CFG);
  if (args.mode === 'rotate-password') return rotatePassword(args, acc);
  console.log(`대상: ${new URL(CFG.url).host}  모드: ${args.mode}${args.llmLive ? ' (--llm-live)' : ''}`);
  if (args.mode === 'limits') return runLimits(args, acc);
  if (args.mode === 'agent') return runAgent(args, acc);
  if (args.mode === 'admin-users') return runAdminUsers(args, acc);
  if (args.mode === 'ac14') return runAc14(args, acc);
  console.log(`테스트 계정: ${Object.values(acc).map((a) => a.email).join(', ')}`);

  const dept = await fetchDepartment();
  const doSignup = args.mode === 'signup' || (args.mode === 'all' && !args.reuse);
  const doCheck = args.mode === 'check' || args.mode === 'all';

  if (doSignup) {
    if (!dept) {
      writeResult(args, { stage: 'signup', accounts: null });
      console.error('\n활성 부서가 없어 가입을 진행할 수 없습니다. supabase/seed/departments.sql 을 먼저 실행하세요.');
      return 1;
    }
    await phaseSignup(acc, dept);
  }

  if (!doCheck) {
    writeResult(args, { stage: 'signup' });
    console.log('\n다음 단계: Supabase SQL Editor 에서 아래 SQL 을 실행한 뒤 `node supabase/tests/rest/rls_check.mjs check`');
    console.log('-----8<-----\n' + activationSql(acc) + '\n-----8<-----');
    return results.some((x) => x.pass === false) ? 1 : 0;
  }

  const res = await phaseCheck(acc, args);
  if (!res.ready) {
    writeResult(args, { stage: 'check', ready: false, reason: res.reason, accounts: res.summary ?? null });
    if (res.reason === 'admin_suspended') {
      console.log('\n[준비 필요] 테스트 관리자가 정지(suspended) 상태입니다 — 검증하지 않을 때의 정상 상태입니다 (SEC-F-01).');
      console.log('  1) Supabase SQL Editor 에서 supabase/scripts/resume_test_admin.sql 실행 (검증 직전에만)');
      console.log('  2) node supabase/tests/rest/rls_check.mjs check');
      console.log('  3) 끝나면 바로 supabase/scripts/suspend_test_admin.sql 실행 (테스트 관리자 다시 정지)');
      console.log('(.env 의 TEST_EMAIL_PREFIX/DOMAIN 을 바꿨다면 두 SQL 의 v_email 을 ' + acc.ADMIN.email + ' 로 바꾸세요)');
    } else if (res.reason === 'activation') {
      console.log('\n[준비 필요] A·B 가 active, ADMIN 이 admin/active 가 아닙니다. Supabase SQL Editor 에서 아래 SQL 을 실행한 뒤');
      console.log('  node supabase/tests/rest/rls_check.mjs check');
      console.log('를 다시 실행하세요. (PENDING 계정은 pending 으로 둡니다)');
      console.log('-----8<-----\n' + activationSql(acc) + '\n-----8<-----');
    } else {
      console.log('\n[준비 필요] 로그인하지 못한 계정이 있습니다. 먼저 `node supabase/tests/rest/rls_check.mjs signup` 을 실행하고,');
      console.log('Confirm email 이 꺼져 있는지, TEST_PASSWORD 가 가입 때와 같은지 확인하세요.');
    }
    return 2;
  }
  const failed = writeResult(args, { stage: 'check', ready: true, accounts: res.summary });
  console.log('\n[중요] 검증이 끝났으면 Supabase SQL Editor 에서 supabase/scripts/suspend_test_admin.sql 을 실행해');
  console.log('       테스트 관리자를 다시 정지하세요 (개발·운영 공용 프로젝트, SEC-F-01).');
  return failed > 0 ? 1 : 0;
}

// 직접 실행할 때만 main 을 돈다(오프라인 단위 테스트에서 함수만 import 할 수 있게).
const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false;
    const norm = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
    return norm(resolve(process.argv[1])) === norm(fileURLToPath(import.meta.url));
  } catch { return false; }
})();

if (invokedDirectly) {
  main().then(
    (code) => process.exit(code ?? 0),
    (e) => {
      console.error(`[오류] ${redact(e && e.message ? e.message : String(e))}`);
      process.exit(1);
    },
  );
}
