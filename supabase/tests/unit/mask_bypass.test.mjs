// M3b-1 재작업 2 — SEC-F-21(마스킹 우회 표기)·SEC-F-22(제어문자) 회귀 테스트.
// 보이지 않는 문자는 소스에 직접 쓰지 않고 코드 포인트로 만든다(검토 시 눈에 보이게).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { maskPii, detectPii, maskDeep, normalizeForPii, PII_TOKENS }
  from '../../functions/_shared/pii/mask.ts';
import { maskInputs } from '../../functions/_shared/agent/loop.ts';
import { buildRow } from '../../functions/_shared/agent/logger.ts';
import { escapeData } from '../../functions/_shared/agent/prompt.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const caseJson = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));
const cp = (...n) => String.fromCodePoint(...n);

const NBSP = cp(0xa0);
const IDEO = cp(0x3000); // 전각 공백
const THIN = cp(0x2009);
const NNBSP = cp(0x202f);
const OGHAM = cp(0x1680); // Zs 이지만 NFKC 로 바뀌지 않음
const ZWSP = cp(0x200b);
const INV_TIMES = cp(0x2062); // 보이지 않는 곱하기(Cf)
const FN_APP = cp(0x2061);
const INV_PLUS = cp(0x2064);
const CGJ = cp(0x034f); // 결합 자소 결합자(Mn)
const MVS = cp(0x180e); // 몽골어 모음 구분자(Cf)
const BOM = cp(0xfeff);
const WJ = cp(0x2060);
const VS16 = cp(0xfe0f);
const HF = cp(0x3164); // 한글 채움 문자
const NUL = cp(0);
const LS = cp(0x2028);

/** 숫자를 다른 문자 체계로: 전각, 수학용 굵은, 겹선, 원문자 */
const mapDigits = (s, f) => s.replace(/[0-9]/g, (d) => f(Number(d)));
const FULL = (d) => cp(0xff10 + d);
const MATH_BOLD = (d) => cp(0x1d7ce + d);
const MATH_DS = (d) => cp(0x1d7d8 + d);
const CIRCLED = (d) => (d === 0 ? cp(0x24ea) : cp(0x2460 + d - 1));
/** 모든 문자 사이에 끼우기 */
const interleave = (s, x) => [...s].join(x);

function assertMasked(input, type, label = input) {
  const r = maskPii(`[${input}]`);
  assert.equal(r.masked_text, `[${PII_TOKENS[type]}]`, `${JSON.stringify(label)} -> ${JSON.stringify(r.masked_text)}`);
  assert.deepEqual(r.findings, [{ type, count: 1 }], JSON.stringify(label));
}

// ---------------------------------------------------------------------------
// SEC-F-21 보안 보고서의 우회 입력 표(전부)
// ---------------------------------------------------------------------------
test('F-21 보고서 우회 입력: 특수 공백(NBSP·전각·thin·NNBSP·Ogham)', () => {
  for (const sp of [NBSP, IDEO, THIN, NNBSP, OGHAM]) {
    assertMasked(`010${sp}1234${sp}5678`, 'phone');
    assertMasked(`900101${sp}1234567`, 'rrn');
    assertMasked(`4111${sp}1111${sp}1111${sp}1111`, 'card');
    assertMasked(`+82${sp}10${sp}1234${sp}5678`, 'phone');
  }
});

test('F-21 보고서 우회 입력: 괄호 지역번호·슬래시·밑줄·공백 3개 이상·탭', () => {
  const cases = [
    '(02)123-4567', '(031) 123-4567', '(031) 123 4567', '02)123-4567', '(02) 1234-5678', '(070)1234-5678',
    '010   1234   5678', '010     1234     5678', '010/1234/5678', '010 / 1234 / 5678', '010_1234_5678',
    '010\t1234\t5678', '010 \t 1234 \t 5678', '+82 (0)10-1234-5678', '+82-10-1234-5678', '+8210 1234 5678',
    `${cp(0xff08)}${FULL(0)}${FULL(2)}${cp(0xff09)}${FULL(1)}${FULL(2)}${FULL(3)}${cp(0xff0d)}${FULL(4)}${FULL(5)}${FULL(6)}${FULL(7)}`,
  ];
  for (const v of cases) assertMasked(v, 'phone');
  assertMasked('900101/1234567', 'rrn');
  assertMasked('900101_1234567', 'rrn');
  assertMasked('900101   1234567', 'rrn');
  assertMasked('4111/1111/1111/1111', 'card');
  assertMasked('4111_1111_1111_1111', 'card');
  assertMasked('4111   1111   1111   1111', 'card');
});

test('F-21 보고서 우회 입력: 여는 괄호만 있는 경우는 괄호를 남기고 번호만 가림', () => {
  assert.equal(maskPii('(010-1234-5678)').masked_text, '([전화번호])');
  assert.equal(maskPii('연락처(02-123-4567)').masked_text, '연락처([전화번호])');
  assert.equal(maskPii('대표 (02)123-4567 입니다').masked_text, '대표 [전화번호] 입니다');
});

test('F-21 보고서 우회 입력: 수학용 숫자·원문자·전각 숫자(NFKC)', () => {
  for (const f of [FULL, MATH_BOLD, MATH_DS, CIRCLED]) {
    assertMasked(mapDigits('010-1234-5678', f), 'phone');
    assertMasked(mapDigits('900101-1234567', f), 'rrn');
    assertMasked(mapDigits('4111 1111 1111 1111', f), 'card');
    assertMasked(mapDigits('M12345678', f), 'passport');
  }
  assertMasked(`${cp(0x24ea)}${cp(0x2460)}${cp(0x24ea)}-1234-5678`, 'phone', '⓪①⓪-1234-5678');
});

test('F-21 보고서 우회 입력: 보이지 않는 문자(Cf 전체·CGJ·MVS·BOM·변형 선택자·한글 채움) 삽입', () => {
  for (const x of [ZWSP, INV_TIMES, FN_APP, INV_PLUS, CGJ, MVS, BOM, WJ, VS16, HF, cp(0x200e), cp(0x202d), cp(0xad)]) {
    assertMasked(interleave('010-1234-5678', x), 'phone', `phone+U+${x.codePointAt(0).toString(16)}`);
    assertMasked(interleave('900101-1234567', x), 'rrn', `rrn+U+${x.codePointAt(0).toString(16)}`);
    assertMasked(interleave('fake.user@example.test', x), 'email', `email+U+${x.codePointAt(0).toString(16)}`);
  }
  // 숫자 뒤 결합 문자(악센트·키캡)
  assertMasked(interleave('01012345678', cp(0x0301)), 'phone', 'combining acute');
  assertMasked(interleave('01012345678', cp(0x20e3)), 'phone', 'combining keycap');
});

test('F-21 보고서 대조군(이미 마스킹되던 형식)도 유지', () => {
  assertMasked('010-1234-5678', 'phone');
  assertMasked('010 1234 5678', 'phone');
  assertMasked(mapDigits('010-1234-5678', FULL).replace(/-/g, cp(0xff0d)), 'phone');
  assertMasked(interleave('010-1234-5678', WJ), 'phone');
});

// ---------------------------------------------------------------------------
// case-04 가짜 값 변형(구분자·숫자 체계·보이지 않는 문자) — 19개 누출 검사 문자열 회귀
// ---------------------------------------------------------------------------
const SEP_VARIANTS = {
  nbsp: NBSP, ideo: IDEO, thin: THIN, nnbsp: NNBSP, three_spaces: '   ', tab: '\t', slash: '/', underscore: '_',
  spaced_slash: ' / ', minus_sign: cp(0x2212), fullwidth_hyphen: cp(0xff0d), nbsp_hyphen: `${NBSP}-${NBSP}`,
};
const CHAR_VARIANTS = {
  fullwidth: (s) => mapDigits(s, FULL), math_bold: (s) => mapDigits(s, MATH_BOLD), circled: (s) => mapDigits(s, CIRCLED),
  zwsp: (s) => interleave(s, ZWSP), inv_times: (s) => interleave(s, INV_TIMES), cgj: (s) => interleave(s, CGJ),
  mvs: (s) => interleave(s, MVS), nul: (s) => interleave(s, NUL),
};
/** 구분자 바꾸기가 의미 있는 유형(계좌는 하이픈 묶음 규칙이라 대시류만) */
const SEP_TYPES = new Set(['rrn', 'phone', 'card']);

function leakCheck(masked, label) {
  // 마스킹 결과에서 공백·구분자를 모두 지워도 누출 검사 문자열(구분자 제거형)이 없어야 한다
  const flat = normalizeForPii(masked).replace(/[\s\-./_]/g, '');
  for (const p of caseJson(4).pii.leak_probes) {
    assert.ok(!masked.includes(p), `${label}: leak ${p}`);
    const pf = p.replace(/[\s\-./_]/g, '');
    if (pf.length >= 7) assert.ok(!flat.includes(pf), `${label}: leak(flat) ${p}`);
  }
}

test('case-04 변형: 구분자 12종 — findings 그대로, 누출 검사 19개 0건', () => {
  const c = caseJson(4);
  assert.equal(c.pii.leak_probes.length, 19);
  for (const [name, sep] of Object.entries(SEP_VARIANTS)) {
    let text = c.problem;
    for (const f of c.pii.fakes) {
      if (SEP_TYPES.has(f.type)) text = text.split(f.value).join(f.value.replace(/-/g, sep));
    }
    assert.notEqual(text, c.problem, name);
    const r = maskPii(text);
    assert.deepEqual(r.findings, c.pii.expected_findings, name);
    leakCheck(r.masked_text, name);
  }
});

test('case-04 변형: 숫자 체계·보이지 않는 문자·NUL 8종 — 모든 가짜 값에 적용, findings 그대로, 누출 0건', () => {
  const c = caseJson(4);
  for (const [name, f] of Object.entries(CHAR_VARIANTS)) {
    let text = c.problem;
    for (const fk of c.pii.fakes) text = text.split(fk.value).join(f(fk.value));
    const r = maskPii(text);
    assert.deepEqual(r.findings, c.pii.expected_findings, name);
    leakCheck(r.masked_text, name);
    for (const fk of c.pii.fakes) {
      const one = maskPii(`값: ${f(fk.value)} 끝`);
      assert.equal(one.masked_text, `값: ${fk.expected_token} 끝`, `${name}/${fk.value}`);
    }
  }
});

test('case-04 변형: maskInputs(state.inputs·LLM 입력 경로)에서도 누출 0건', () => {
  const c = caseJson(4);
  let problem = c.problem;
  for (const f of c.pii.fakes) if (SEP_TYPES.has(f.type)) problem = problem.split(f.value).join(f.value.replace(/-/g, NBSP));
  const out = maskInputs({ task_name: c.task_name, problem, goal: `연락 (02)123-4567${IDEO}또는${IDEO}010${IDEO}1234${IDEO}5678`, answers: [] });
  assert.deepEqual(out.findings.find((f) => f.type === 'phone'), { type: 'phone', count: 4 });
  const all = JSON.stringify(out);
  leakCheck(all, 'maskInputs');
  assert.ok(!all.includes('123-4567') && !all.includes('1234 5678'));
});

test('멱등: 정규화·마스킹 두 번 적용해도 같음(변형 포함)', () => {
  const c = caseJson(4);
  const samples = [c.problem, `a${NBSP}${NBSP}b  c\t\td\n    들여쓰기  \n끝`, interleave('010-1234-5678', CGJ), `ㅋㅋ ㆍ ＜x＞ ${cp(0xffa1)}`];
  for (const s of samples) {
    const once = maskPii(s).masked_text;
    assert.equal(maskPii(once).masked_text, once);
    assert.equal(normalizeForPii(normalizeForPii(s)), normalizeForPii(s));
  }
});

// ---------------------------------------------------------------------------
// 오탐: 평가셋 case-01·02·03·05 와 날짜·금액·버전·코드
// ---------------------------------------------------------------------------
test('오탐 0: case-01·02·03·05 전체 텍스트(정규화 뒤에도)', () => {
  for (const n of [1, 2, 3, 5]) {
    const c = caseJson(n);
    const t = [c.task_name, c.problem, c.goal, ...(c.docs ?? []).map((d) => d.text)].join('\n');
    assert.deepEqual(detectPii(t), [], `case-0${n}`);
    // 공백을 NBSP·전각 공백으로 바꾼 사본도 오탐 없음
    assert.deepEqual(detectPii(t.replace(/ /g, NBSP)), [], `case-0${n} nbsp`);
    assert.deepEqual(detectPii(t.replace(/ /g, IDEO)), [], `case-0${n} ideo`);
  }
});

test('오탐 경계: 날짜·금액·버전·시각·분기·코드·파일명은 전화·계좌로 바뀌지 않음', () => {
  const keep = [
    '2026/12/14', '2026_12_14', '12/14', '02/14', '01/15/2026', '2026년 12월 14일', '2026-01-02', '2026.01.02',
    '2024-2026', '09:00~18:00', '1/4분기', '3/4', '10/20/30', 'Q1/Q2', '1~2주',
    '1,234,567원', '300만 원', '0.5%', '02 %', '(주)', '(2026)', '(02)', '(1/3)',
    'v1.2.3', 'v0.2.1', 'v1.10.2024', 'ISO 9001', 'ISO/IEC 27001', 'SOP_0101', 'report_2026_12.xlsx',
    '070', '내선 1234', '1588-1234', '주문번호 12345', '사번 20261234', 'TCP 443/8080', '010', '02-123',
  ];
  for (const k of keep) {
    assert.equal(maskPii(k).masked_text, normalizeForPii(k), k);
    assert.deepEqual(detectPii(k), [], k);
  }
});

// ---------------------------------------------------------------------------
// 정규화가 결과 표시에 주는 영향(문서화된 동작 고정)
// ---------------------------------------------------------------------------
test('표시 영향: 한글 호환 자모·전각 꺾쇠 유지, 들여쓰기·줄 끝 공백 유지, 줄 안 연속 공백은 1개', () => {
  assert.equal(normalizeForPii('ㅋㅋ 확인ㆍ처리'), 'ㅋㅋ 확인ㆍ처리');
  assert.equal(normalizeForPii(escapeData('</request>')), '＜/request＞');
  assert.equal(normalizeForPii('- a\n    - b  \n끝'), '- a\n    - b  \n끝');
  assert.equal(normalizeForPii('a  b   c'), 'a b c');
  assert.equal(normalizeForPii(`a${NBSP}b${IDEO}c\td`), 'a b c d');
  // NFKC 로 바뀌는 대표 예(결과 텍스트에도 반영됨)
  assert.equal(normalizeForPii('①단계 ＡＢＣ（주）'), '1단계 ABC(주)');
  assert.equal(normalizeForPii('…'), '...');
  assert.equal(normalizeForPii('㎡'), 'm2');
  // 반각 한글 자모도 NFKC 제외(조합용 자모로 바뀌어 화면이 깨지는 것 방지)
  assert.equal(normalizeForPii(cp(0xffa1)), cp(0xffa1));
});

// ---------------------------------------------------------------------------
// SEC-F-22: 제어문자(Edge 쓰기 경로 — state·run_logs·agent_save_artifact)
// ---------------------------------------------------------------------------
const C0_EXCEPT = [...Array(32).keys()].filter((i) => i !== 9 && i !== 10 && i !== 13);

test('F-22: U+0000 과 C0(탭·LF 제외)·DEL·C1 제거, CR LF·CR·U+2028 -> LF, 탭 -> 공백', () => {
  for (const i of [...C0_EXCEPT, 0x7f, 0x80, 0x9f]) {
    const out = normalizeForPii(`a${cp(i)}b`);
    assert.ok(out === 'ab' || out === 'a b', `U+${i.toString(16)} -> ${JSON.stringify(out)}`);
    assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(out));
  }
  assert.equal(normalizeForPii('a\r\nb\rc'), 'a\nb\nc');
  assert.equal(normalizeForPii(`a${LS}b`), 'a\nb');
  assert.equal(normalizeForPii('a\tb'), 'a b');
  // 짝 없는 서로게이트 제거(Postgres jsonb 거부 방지), 짝 있는 이모지는 유지
  assert.equal(normalizeForPii(`a${String.fromCharCode(0xd800)}b${String.fromCharCode(0xdc00)}c`), 'abc');
  assert.equal(normalizeForPii('ok 😀'), 'ok 😀');
  // NUL 로 나눈 전화번호도 이어 붙여 마스킹
  assertMasked(`010${NUL}1234${NUL}5678`, 'phone');
});

test('F-22: maskDeep(state·결과 payload) — 값과 키 모두 NUL·제어문자 없음, 직렬화에 \\u0000 없음', () => {
  const v = { [`k${NUL}ey`]: `x${NUL}y`, arr: [`p${cp(1)}q`, { n: 1, s: `t${cp(0x1b)}[31m` }], ok: 'a\nb' };
  const out = maskDeep(v);
  assert.deepEqual(out, { key: 'xy', arr: ['pq', { n: 1, s: 't[31m' }], ok: 'a\nb' });
  const json = JSON.stringify(out);
  assert.ok(!json.includes('\\u0000') && !/\\u00[01][0-9a-f]/.test(json.replace(/\\n/g, '')), json);
});

test('F-22: run_logs 행(buildRow) summary·payload 에 제어문자 없음, PII 변형 마스킹', () => {
  const row = buildRow('11111111-1111-4111-8111-111111111111', {
    type: 'observe', tool: 'mask_pii', summary: `요약${NUL} 010${NBSP}1234${NBSP}5678`,
    payload: { [`a${NUL}`]: `v${NUL} (02)123-4567`, nested: [`${cp(7)}x`] },
  });
  assert.equal(row.summary, '요약 [전화번호]');
  assert.deepEqual(row.payload, { a: 'v [전화번호]', nested: ['x'] });
  assert.ok(!JSON.stringify(row).includes('\\u0000'));
});
