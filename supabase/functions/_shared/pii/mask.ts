// =============================================================================
// PII 마스킹 (AGT-02, SEC-05 ①) — 서버 한 곳 구현. 순수 TS(Deno·npm import 없음): Node 24 `node --test` 로 단위 검증.
//
// 규칙 (작업표 판단 5, C9). 적용 순서가 우선순위다(먼저 잡힌 부분은 토큰으로 바뀌어 뒤 규칙에 다시 잡히지 않는다).
//   1. email     [이메일]    local@domain.tld
//   2. rrn       [주민번호]  주민등록번호·외국인등록번호: 6자리 + 구분자? + 7자리 (생년월일 날짜 유효성·체크섬 검사 없음 —
//                            평가셋 case-04 의 가짜 값이 2월 30·31일이다. 13자리 숫자열 오탐은 허용)
//   3. card      [카드번호]  4-4-4-4 / 4-6-5 / 연속 13~19자리 중 Luhn 통과
//   4. phone     [전화번호]  휴대전화 01X, 유선 02·0XX(31~65)·070, +82 형식
//   5. account   [계좌번호]  하이픈으로 나뉜 숫자 3~4묶음(합계 10~16자리) / 카드·전화가 아닌 연속 12~19자리
//   6. passport  [여권번호]  영문 1~2자 + 숫자 7~8자리, 또는 영문 1 + 숫자 3 + 영문 1 + 숫자 4(차세대 여권)
//   사람 이름·주소는 범위 밖(C9).
//
// 우회 대비 정규화(마스킹 전에 텍스트 자체를 바꾼다. 결과 텍스트도 정규화된 형태다 — LLM 전송·state·로그·결과 모두):
//   (M3b-1 재작업 2, SEC-F-21·F-22)
//   1. 짝 없는 서로게이트 제거, CR LF·CR -> LF, U+2028·U+2029 -> LF, VT·FF -> 공백,
//      나머지 C0(탭·LF 제외)·DEL·C1 제어문자 제거(U+0000 포함 — Postgres jsonb 22P05 와 로그 CONTEXT 원문 방지)
//   2. NFKC(전각 숫자·영문·기호, 수학용 숫자, 원문자 ⓪①, NBSP·U+2000~200A·U+3000 공백 -> ASCII).
//      예외: 한글 호환 자모(U+3131~U+318E, ㅋ·ㆍ 등)·반각 한글 자모(U+FFA1~U+FFDC)와 전각 ＜ ＞ 는 바꾸지 않는다
//      (자모가 조합형으로 바뀌어 화면이 깨지는 것 방지, ＜＞는 프롬프트 데이터 블록의 꺾쇠 무력화에 쓰인다)
//   3. 형식 문자 \p{Cf}(U+200B~200F, U+2060~2064, BOM, U+00AD, U+180E 등)·U+034F·한글 채움 문자(U+115F·1160·3164·FFA0)·
//      변형 선택자 제거, 숫자 바로 뒤 결합 문자(\p{M}) 제거
//   4. 탭·\p{Zs} -> ' ', 각종 대시(U+2010~U+2015, U+2212, U+FE58, U+FE63) -> '-'
//   5. 줄 안의 연속 공백(앞뒤가 공백 아닌 문자) -> 공백 1개. 줄 첫머리 들여쓰기·줄 끝 공백은 그대로(Markdown 들여쓰기·강제 줄바꿈 보존)
//   - UUID 는 가렸다가 되돌린다(개인정보 아님, doc_id 참조 보존). 사용 영역 문자 U+E000·U+E001 제거
//   - 구분자: 숫자 묶음 사이의 '-' '.' '/' '_' (앞뒤 공백 0~4), 공백 1~4개, 줄바꿈 1개(앞뒤 공백 0~4)
//   - 전화: 괄호 지역번호 (02)123-4567·(031) 123 4567·02)123-4567, +82 (0)10 형식 허용
//
// 멱등: 토큰에는 숫자·영문이 없으므로 두 번 적용해도 결과가 같다(단위 테스트로 확인).
//
// MaskedText: 이 모듈의 toMaskedText() 만 만들 수 있는 표식 객체. LLM 게이트웨이는 이 표식이 있는 텍스트만 받는다
// (강제 지점 ①). 표식은 모듈 내부 WeakSet 으로 확인하므로 같은 모양의 객체를 손으로 만들어도 통과하지 못한다.
// =============================================================================

export type PiiType = 'rrn' | 'phone' | 'email' | 'account' | 'card' | 'passport';

export interface PiiFinding {
  type: PiiType;
  count: number;
}

export interface MaskResult {
  masked_text: string;
  findings: PiiFinding[];
  masked: true;
}

export const PII_TOKENS: Readonly<Record<PiiType, string>> = Object.freeze({
  rrn: '[주민번호]',
  phone: '[전화번호]',
  email: '[이메일]',
  account: '[계좌번호]',
  card: '[카드번호]',
  passport: '[여권번호]',
});

/** findings 출력 순서(스키마 enum 순서와 같다) */
const TYPE_ORDER: readonly PiiType[] = ['rrn', 'phone', 'email', 'account', 'card', 'passport'];

// -----------------------------------------------------------------------------
// 정규화
// -----------------------------------------------------------------------------
/** 짝 없는 서로게이트 */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** 제거할 제어문자: C0(탭 U+0009·LF U+000A 제외, CR 은 앞에서 LF 로 바꿈)·DEL·C1 */
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
/** NFKC 에서 제외할 문자(한글 호환 자모·반각 한글 자모, 전각 ＜ ＞) */
const NFKC_KEEP_RE = /[\u3131-\u318E\uFFA1-\uFFDC\uFF1C\uFF1E]+/g;
/** 보이지 않는 문자: 형식 문자 전체, 결합 자소 결합자, 한글 채움 문자, 변형 선택자 */
const INVISIBLE_RE = /[\p{Cf}\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
/** 숫자 바로 뒤 결합 문자 */
const DIGIT_MARK_RE = /(?<=[0-9])\p{M}+/gu;
const SPACE_RE = /[\t\p{Zs}]/gu;
const DASH_RE = /[\u2010-\u2015\u2212\uFE58\uFE63]/g;
/** 줄 안의 연속 공백(앞뒤가 공백이 아닌 문자) */
const MULTI_SPACE_RE = /(?<=\S) {2,}(?=\S)/g;

function nfkcExceptKept(text: string): string {
  let out = '';
  let last = 0;
  NFKC_KEEP_RE.lastIndex = 0;
  for (const m of text.matchAll(NFKC_KEEP_RE)) {
    const i = m.index ?? 0;
    out += text.slice(last, i).normalize('NFKC') + m[0];
    last = i + m[0].length;
  }
  return out + text.slice(last).normalize('NFKC');
}

/** 제어문자·짝 없는 서로게이트만 지운다(정규화·마스킹 없음). 객체 키 정리에 쓴다. */
export function stripControls(text: string): string {
  return text
    .replace(LONE_SURROGATE_RE, '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u000B\u000C]/g, ' ')
    .replace(CONTROL_RE, '');
}

export function normalizeForPii(text: string): string {
  let out = stripControls(text);
  out = nfkcExceptKept(out);
  out = out.replace(INVISIBLE_RE, '').replace(DIGIT_MARK_RE, '');
  out = out.replace(SPACE_RE, ' ').replace(DASH_RE, '-');
  out = out.replace(MULTI_SPACE_RE, ' ');
  return out;
}

// -----------------------------------------------------------------------------
// 규칙
// -----------------------------------------------------------------------------
// 숫자 묶음 사이 구분자: '-' '.' '/' '_'(앞뒤 공백 0~4), 공백 1~4, 줄바꿈 1(앞뒤 공백 0~4). 없어도 됨.
// (정규화가 탭·특수 공백을 ' ' 로, 줄 안 연속 공백을 1개로 줄인 뒤 적용된다)
const SEP = '(?:[ ]{0,4}[-./_][ ]{0,4}|[ ]{1,4}|[ ]{0,4}\\n[ ]{0,4})?';
const D = '[0-9]';
// 전화 지역·사업자 번호(0 다음): 휴대 1[016789], 서울 2, 지역 3x~6x, 인터넷 70
const AREA = '(?:1[016789]|2|[3-6][1-5]|70)';

interface Rule {
  type: PiiType;
  re: RegExp;
  accept?: (match: string) => boolean;
}

function digitsOf(s: string): string {
  return s.replace(/[^0-9]/g, '');
}

export function luhnValid(digits: string): boolean {
  if (!/^[0-9]{13,19}$/.test(digits)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (dbl) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const RULES: readonly Rule[] = [
  {
    type: 'email',
    re: /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}/g,
  },
  {
    type: 'rrn',
    re: new RegExp(`(?<![0-9])${D}{6}${SEP}${D}{7}(?![0-9])`, 'g'),
  },
  {
    type: 'card',
    re: new RegExp(
      `(?<![0-9])(?:${D}{4}${SEP}${D}{4}${SEP}${D}{4}${SEP}${D}{4}(?:${SEP}${D}{1,3})?|${D}{4}${SEP}${D}{6}${SEP}${D}{5}|${D}{13,19})(?![0-9])`,
      'g',
    ),
    accept: (m) => luhnValid(digitsOf(m)),
  },
  {
    type: 'phone',
    // +82 [ (0) | 0 ]? 지역 / (0지역) / 0지역 [)]? 뒤에 구분자 + 3~4자리 + 구분자 + 4자리.
    // 여는 괄호는 닫는 괄호와 짝일 때만 토큰에 포함한다("(010-…)" 는 "([전화번호])" 로 괄호 유지).
    re: new RegExp(
      `(?:(?<![0-9+])\\+82[ -]{0,2}(?:\\(0\\)[ ]{0,2}|0)?${AREA}|(?<![0-9])(?:\\(0${AREA}\\)|0${AREA}\\)?))${SEP}${D}{3,4}${SEP}${D}{4}(?![0-9])`,
      'g',
    ),
  },
  {
    type: 'account',
    re: new RegExp(`(?<![0-9])${D}{2,6}(?:[ \\t]{0,2}-[ \\t]{0,2}${D}{2,7}){2,3}(?![0-9])`, 'g'),
    accept: (m) => {
      const n = digitsOf(m).length;
      return n >= 10 && n <= 16;
    },
  },
  {
    // 연속 숫자 12~19자리(카드 Luhn 실패분 포함). UUID·식별자 안쪽 숫자열은 제외(앞뒤 영숫자·하이픈 없음).
    type: 'account',
    re: /(?<![0-9A-Za-z-])[0-9]{12,19}(?![0-9A-Za-z-])/g,
  },
  {
    type: 'passport',
    re: /(?<![A-Za-z0-9])(?:[A-Za-z]{1,2}[0-9]{7,8}|[A-Za-z][0-9]{3}[A-Za-z][0-9]{4})(?![A-Za-z0-9])/g,
  },
];

// -----------------------------------------------------------------------------
// 마스킹 / 탐지
// -----------------------------------------------------------------------------
// UUID(8-4-4-4-12 16진수)는 개인정보가 아니고 doc_id·run_id 참조로 쓰이므로 규칙 적용 전에 가려 두었다가 되돌린다
// (숫자만으로 된 UUID 묶음이 계좌·전화 규칙에 걸리는 오탐 방지 — 평가셋 case-05).
const UUID_RE = /(?<![0-9A-Za-z])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9A-Za-z])/g;
const SHIELD_RE = /\uE000(\d{1,6})\uE001/g;

function applyRules(normalized: string): { text: string; counts: Map<PiiType, number> } {
  const counts = new Map<PiiType, number>();
  const shielded: string[] = [];
  // 사용 영역 문자(U+E000/E001)를 원문에서 먼저 지워 가림 표시를 위조하지 못하게 한다
  let text = normalized.replace(/[\uE000\uE001]/g, '').replace(UUID_RE, (m) => {
    shielded.push(m);
    return `\uE000${shielded.length - 1}\uE001`;
  });
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    text = text.replace(rule.re, (m) => {
      if (rule.accept && !rule.accept(m)) return m;
      counts.set(rule.type, (counts.get(rule.type) ?? 0) + 1);
      return PII_TOKENS[rule.type];
    });
  }
  text = text.replace(SHIELD_RE, (_m, i: string) => shielded[Number(i)] ?? '');
  return { text, counts };
}

function toFindings(counts: Map<PiiType, number>): PiiFinding[] {
  const out: PiiFinding[] = [];
  for (const t of TYPE_ORDER) {
    const c = counts.get(t) ?? 0;
    if (c > 0) out.push({ type: t, count: c });
  }
  return out;
}

/** mask_pii 도구 출력 형태 (`mask_pii.output.json`) */
export function maskPii(text: string): MaskResult {
  if (typeof text !== 'string') throw new TypeError('maskPii: text must be a string');
  const { text: masked, counts } = applyRules(normalizeForPii(text));
  return { masked_text: masked, findings: toFindings(counts), masked: true };
}

/** 남은 개인정보 탐지(마스킹과 같은 규칙). 비어 있으면 깨끗하다. */
export function detectPii(text: string): PiiFinding[] {
  if (typeof text !== 'string') return [];
  return toFindings(applyRules(normalizeForPii(text)).counts);
}

/** findings 두 목록을 유형별로 더한다 */
export function mergeFindings(...lists: PiiFinding[][]): PiiFinding[] {
  const counts = new Map<PiiType, number>();
  for (const l of lists) for (const f of l) counts.set(f.type, (counts.get(f.type) ?? 0) + f.count);
  return toFindings(counts);
}

/**
 * JSON 값 안의 모든 문자열(키 제외, 키는 제어문자만 제거)을 마스킹한 사본. 로그(run_logs) 기록 전 강제 지점 ②, state 저장 전에 쓴다.
 * 깊이 20 초과·순환 참조는 '[생략]'으로 바꾼다.
 */
export function maskDeep<T>(value: T, depth = 0, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value === 'string') return maskPii(value).masked_text as unknown as T;
  if (value === null || typeof value !== 'object') return value;
  if (depth > 20 || seen.has(value as unknown as object)) return '[생략]' as unknown as T;
  seen.add(value as unknown as object);
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, depth + 1, seen)) as unknown as T;
  const out: Record<string, unknown> = {};
  // 키는 마스킹하지 않고 제어문자만 지운다(SEC-F-22: jsonb 22P05 방지). 지운 결과가 겹치면 뒤 값이 이긴다.
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[stripControls(k)] = maskDeep(v, depth + 1, seen);
  return out as T;
}

// -----------------------------------------------------------------------------
// MaskedText 표식
// -----------------------------------------------------------------------------
export interface MaskedText {
  readonly text: string;
  readonly findings: readonly PiiFinding[];
}

const MASKED_REGISTRY = new WeakSet<object>();

/** 텍스트를 마스킹해 표식 객체로 만든다. LLM 게이트웨이로 보낼 수 있는 유일한 형태. */
export function toMaskedText(text: string): MaskedText {
  const r = maskPii(text);
  const obj: MaskedText = Object.freeze({ text: r.masked_text, findings: Object.freeze(r.findings.slice()) });
  MASKED_REGISTRY.add(obj);
  return obj;
}

export function isMaskedText(value: unknown): value is MaskedText {
  return typeof value === 'object' && value !== null && MASKED_REGISTRY.has(value);
}
