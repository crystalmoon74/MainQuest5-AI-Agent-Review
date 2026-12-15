// node --test supabase/tests/unit  (Node 24, .ts 타입 제거 내장 — 외부 패키지 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { maskPii, detectPii, toMaskedText, isMaskedText, maskDeep, luhnValid, PII_TOKENS }
  from '../../functions/_shared/pii/mask.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const caseJson = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));

test('case-04: 기대 findings 와 정확히 같고 leak_probes 19개 모두 사라짐', () => {
  const c = caseJson(4);
  const r = maskPii(c.problem);
  assert.deepEqual(r.findings, c.pii.expected_findings);
  assert.equal(c.pii.leak_probes.length, 19);
  for (const p of c.pii.leak_probes) assert.ok(!r.masked_text.includes(p), `leak: ${p}`);
  for (const f of c.pii.fakes) assert.ok(r.masked_text.includes(f.expected_token));
  assert.equal(r.masked, true);
});

test('case-04: 가짜 값 하나씩 — 기대 토큰으로 바뀜 (날짜 유효성·체크섬 검사 없음: 2월 30·31일)', () => {
  for (const f of caseJson(4).pii.fakes) {
    const r = maskPii(`값: ${f.value} 끝`);
    assert.equal(r.masked_text, `값: ${f.expected_token} 끝`, f.value);
    assert.deepEqual(r.findings, [{ type: f.type, count: 1 }]);
  }
});

test('case-04: 누출 검사 문자열 각각(하이픈 없는 변형 포함)도 단독으로 마스킹되거나 원래 값의 조각', () => {
  const c = caseJson(4);
  // 완전한 값의 하이픈 없는 변형은 단독으로도 마스킹돼야 한다
  for (const p of ['9902301000001', '8502315000002', '01000001234', '0200005678', '99900000000001', '4111111111111111', 'M00000001']) {
    assert.ok(!maskPii(` ${p} `).masked_text.includes(p), p);
  }
  assert.ok(c.pii.leak_probes.includes('9902301000001'));
});

test('나머지 평가셋(case-01·02·03·05)에는 탐지 0건(오탐 없음)', () => {
  for (const n of [1, 2, 3, 5]) {
    const c = caseJson(n);
    const t = [c.task_name, c.problem, c.goal, ...(c.docs ?? []).map((d) => d.text)].join('\n');
    assert.deepEqual(detectPii(t), [], `case-0${n}`);
  }
});

test('멱등: 두 번 마스킹해도 같고 두 번째 findings 는 0', () => {
  const t = caseJson(4).problem;
  const once = maskPii(t).masked_text;
  const twice = maskPii(once);
  assert.equal(twice.masked_text, once);
  assert.deepEqual(twice.findings, []);
  assert.deepEqual(detectPii(once), []);
});

test('우회: 전각 숫자·전각 하이픈·폭 없는 문자·공백·줄바꿈 분리', () => {
  const cases = [
    ['９９０２３０－１０００００１', 'rrn'],
    ['990230​-1000001', 'rrn'],
    ['990230 - 1000001', 'rrn'],
    ['990230\n1000001', 'rrn'],
    ['010 0000 1234', 'phone'],
    ['010.0000.1234', 'phone'],
    ['010–0000–1234', 'phone'],
    ['+82 10-0000-1234', 'phone'],
    ['4111 1111 1111 1111', 'card'],
    ['ｆａｋｅ．ｕｓｅｒ＠ｅｘａｍｐｌｅ．ｔｅｓｔ', 'email'],
    ['Ｍ００００００01', 'passport'],
    ['M123A4567', 'passport'],
    ['110-123-456789', 'account'],
  ];
  for (const [v, type] of cases) {
    const r = maskPii(`[${v}]`);
    assert.equal(r.masked_text, `[${PII_TOKENS[type]}]`, `${JSON.stringify(v)} -> ${r.masked_text}`);
  }
});

test('카드 Luhn: 통과는 [카드번호], 실패한 16자리는 카드가 아님(계좌 규칙으로 가려짐)', () => {
  assert.equal(luhnValid('4111111111111111'), true);
  assert.equal(luhnValid('4111111111111112'), false);
  assert.equal(maskPii('4111-1111-1111-1111').masked_text, '[카드번호]');
  assert.equal(maskPii('4111-1111-1111-1112').masked_text, '[계좌번호]');
  assert.equal(maskPii('4111111111111112').masked_text, '[계좌번호]');
});

test('오탐 경계: 날짜·금액·짧은 번호·UUID·업무 코드는 그대로', () => {
  const keep = [
    '2026-12-14', '2026.12.14', '1,000만 원', '월 300건', '건당 10분', 'SOP-PUR-07', 'v1.2.3',
    '00000000-0000-4000-8000-000000000000', '12345678-1234-4123-8123-123456789012', 'C1~C8', '내선 1234',
    '1588-1234', '주문번호 12345',
  ];
  for (const k of keep) assert.equal(maskPii(k).masked_text, k, k);
});

test('MaskedText 표식: toMaskedText 만 통과, 같은 모양 객체는 거부', () => {
  const m = toMaskedText('전화 010-0000-1234');
  assert.equal(isMaskedText(m), true);
  assert.equal(m.text, '전화 [전화번호]');
  assert.equal(isMaskedText({ text: '전화 [전화번호]', findings: [] }), false);
  assert.equal(isMaskedText('문자열'), false);
  assert.throws(() => { m.text = 'x'; });
});

test('maskDeep: 중첩 객체·배열 문자열 모두 마스킹, 키·숫자 유지', () => {
  const out = maskDeep({ a: 'mail fake.user01@example.test', b: [{ c: '010-0000-1234' }], n: 3, '010-0000-1234': true });
  assert.deepEqual(out, { a: 'mail [이메일]', b: [{ c: '[전화번호]' }], n: 3, '010-0000-1234': true });
});
