// 게이트웨이 + 실제 Gemini 어댑터(gemini.ts) + 모의 fetch. 네트워크·Gemini 호출 0회.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway, RETRY_DELAYS_MS } from '../../functions/_shared/llm/gateway.ts';
import { getProvider } from '../../functions/_shared/llm/index.ts';
import { buildGenerateBody, thinkingConfigFor } from '../../functions/_shared/llm/gemini.ts';
import { toMaskedText } from '../../functions/_shared/pii/mask.ts';
import { createLogger } from '../../functions/_shared/agent/logger.ts';

const KEY = 'MQ5FAKEKEY-unit' + 'A'.repeat(28) + 'Zz99';
const realFetch = globalThis.fetch;
let fetchCalls;
let responder;

beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return responder(fetchCalls.length, url, init);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const okBody = (text) => json(200, {
  candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 5 },
});

function setup({ consume, claim, cancelled = () => false, deadlineMs = 120_000 } = {}) {
  let clock = 0;
  const sleeps = [];
  const logs = [];
  const consumes = [];
  const diag = [];
  const log = createLogger('11111111-1111-4111-8111-111111111111', async (row) => { logs.push(row); return { ok: true }; }, (d) => diag.push(d));
  const gw = createGateway({
    claim: async () => claim ?? { ok: true, provider: 'gemini', model: 'gemini-2.5-flash-lite', apiKey: KEY },
    consume: async () => { consumes.push(clock); return consume ? consume(consumes.length) : { ok: true }; },
    getProvider,
    log,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    now: () => clock,
    isCancelled: async () => cancelled(),
  });
  const req = (over = {}) => ({
    purpose: 'plan', system: '시스템 지시', messages: [{ role: 'user', content: toMaskedText('입력 010-0000-1234') }],
    responseSchema: { type: 'OBJECT', properties: { reason: { type: 'STRING' } } }, temperature: 0, maxTokens: 1024,
    thinking: 'low', deadline: deadlineMs, ...over,
  });
  return { gw, req, sleeps, logs, consumes, diag };
}

test('성공: x-goog-api-key 헤더로만 키 전송(URL·본문에 없음), 사고 부분 제외 텍스트, 토큰 집계', async () => {
  responder = () => okBody('{"reason":"r"}');
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, true);
  assert.equal(r.text, '{"reason":"r"}');
  assert.deepEqual(r.tokens, { input: 120, output: 35 });
  assert.equal(fetchCalls.length, 1);
  const c = fetchCalls[0];
  assert.equal(c.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent');
  assert.ok(!c.url.includes(KEY) && !c.url.includes('key='));
  assert.equal(c.init.headers['x-goog-api-key'], KEY);
  assert.ok(!String(c.init.body).includes(KEY));
  assert.equal(c.init.redirect, 'error');
  const body = JSON.parse(c.init.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(body.contents[0].parts[0].text, '입력 [전화번호]');
  assert.equal(s.consumes.length, 1);
});

test('AC-10: model_not_found(404)는 1s·2s·4s 로 3회 재시도(총 4회 요청·4회 소비) 후 실패, 재시도 로그 3행', async () => {
  responder = () => json(404, { error: { code: 404, message: `models/x is not found. key ${KEY}` } });
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, false);
  assert.equal(r.errorCode, 'model_not_found');
  assert.equal(r.httpStatus, 404);
  assert.equal(fetchCalls.length, 4);
  assert.equal(s.consumes.length, 4);
  // 대기는 취소 확인을 위해 2초 단위로 나뉜다: 1s + 2s + (2s+2s) = 7s
  assert.deepEqual(RETRY_DELAYS_MS, [1000, 2000, 4000]);
  assert.deepEqual(s.sleeps, [1000, 2000, 2000, 2000]);
  assert.deepEqual(s.logs.map((l) => l.payload.retry_in_ms), [1000, 2000, 4000]);
  assert.equal(s.logs.length, 3);
  s.logs.forEach((l, i) => {
    assert.equal(l.type, 'error');
    assert.equal(l.tool, null);
    assert.equal(l.payload.attempt, i + 1);
    assert.equal(l.payload.max_attempts, 3);
    assert.equal(l.payload.error_code, 'model_not_found');
    assert.match(l.summary, new RegExp(`재시도 ${i + 1}/3`));
  });
  assert.ok(!JSON.stringify(s.logs).includes(KEY) && !JSON.stringify(r).includes(KEY), '키·Provider 본문 없음');
  // 재작업 1: 본문 원문 대신 정제된 provider_detail 만(키 패턴은 [redacted])
  s.logs.forEach((l) => {
    assert.equal(l.payload.provider_detail.status, 'UNKNOWN');
    assert.ok(l.payload.provider_detail.message.length <= 200);
    assert.match(l.payload.provider_detail.message, /\[redacted\]/);
  });
  assert.deepEqual(Object.keys(r.detail.provider_detail).sort(), ['message', 'schema_suspect', 'status']);
});

test('5xx·network 는 재시도 후 성공 가능', async () => {
  responder = (n) => (n === 1 ? json(503, {}) : n === 2 ? Promise.reject(new TypeError('fetch failed')) : okBody('{}'));
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 3);
  assert.deepEqual(s.sleeps, [1000, 2000]);
  assert.deepEqual(s.logs.map((l) => l.payload.error_code), ['provider_error', 'network']);
});

test('즉시 실패(재시도 없음): invalid_key(400 API_KEY_INVALID·401·403), 일일 쿼터 429, 4xx provider_error', async () => {
  const cases = [
    [() => json(400, { error: { message: 'API key not valid', details: [{ reason: 'API_KEY_INVALID' }] } }), 'invalid_key'],
    [() => json(401, {}), 'invalid_key'],
    [() => json(403, {}), 'invalid_key'],
    [() => json(429, { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }), 'quota_exhausted'],
    [() => json(400, { error: { message: 'bad schema' } }), 'provider_error'],
  ];
  for (const [res, code] of cases) {
    responder = res;
    fetchCalls = [];
    const s = setup();
    const r = await s.gw.generate(s.req());
    assert.equal(r.errorCode, code);
    assert.equal(fetchCalls.length, 1, code);
    assert.equal(s.logs.length, 0);
  }
});

test('분당 429(쿼터 일일 아님)는 rate_limited 로 재시도', async () => {
  responder = (n) => (n === 1 ? json(429, { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }] } }) : okBody('{}'));
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, true);
  assert.equal(s.logs[0].payload.error_code, 'rate_limited');
});

test('강제 지점 ①: MaskedText 가 아니거나 남은 PII 가 있으면 pii_unmasked — 소비·키·요청 0', async () => {
  responder = () => okBody('{}');
  const s = setup();
  for (const bad of [
    s.req({ messages: [{ role: 'user', content: { text: '평문', findings: [] } }] }),
    s.req({ messages: [{ role: 'user', content: '문자열' }] }),
    s.req({ system: '연락처 010-0000-1234' }),
    s.req({ messages: [] }),
  ]) {
    const r = await s.gw.generate(bad);
    assert.equal(r.errorCode, 'pii_unmasked');
  }
  assert.equal(fetchCalls.length, 0);
  assert.equal(s.consumes.length, 0);
  // 어댑터 직접 호출도 표식 확인
  const r2 = await getProvider('gemini').generate({ apiKey: KEY, model: 'm', system: 's', messages: [{ role: 'user', content: { text: 'x' } }], maxTokens: 1, timeoutMs: 1000 });
  assert.equal(r2.errorCode, 'pii_unmasked');
  assert.equal(fetchCalls.length, 0);
});

test('한도: user_daily_limit 은 즉시 실패(상세 전달), rate_limited 는 최대 20초 1회 대기 후 재소비', async () => {
  responder = () => okBody('{}');
  let s = setup({ consume: () => ({ ok: false, reason: 'user_daily_limit', reset_at: '2026-12-15T00:00:00+09:00', limit: 20, used: 20 }) });
  let r = await s.gw.generate(s.req());
  assert.equal(r.errorCode, 'user_daily_limit');
  assert.deepEqual(r.detail, { reset_at: '2026-12-15T00:00:00+09:00', limit: 20, used: 20 });
  assert.equal(fetchCalls.length, 0);

  s = setup({ consume: (n) => (n === 1 ? { ok: false, reason: 'rate_limited', retry_after: 45 } : { ok: true }) });
  r = await s.gw.generate(s.req());
  assert.equal(r.ok, true);
  assert.equal(s.sleeps.reduce((a, b) => a + b, 0), 20_000, '대기 상한 20초');
  assert.equal(s.logs[0].payload.error_code, 'rate_limited');

  fetchCalls = [];
  s = setup({ consume: () => ({ ok: false, reason: 'rate_limited', retry_after: 5 }) });
  r = await s.gw.generate(s.req());
  assert.equal(r.errorCode, 'rate_limited');
  assert.equal(s.consumes.length, 2);
  assert.equal(fetchCalls.length, 0);
});

test('대기 중 취소 -> cancelled, 마감 시각이 가까우면 재시도하지 않고 timeout', async () => {
  responder = () => json(500, {});
  let flag = false;
  let s = setup({ cancelled: () => flag });
  responder = () => { flag = true; return json(500, {}); };
  let r = await s.gw.generate(s.req());
  assert.equal(r.errorCode, 'cancelled');

  responder = () => json(500, {});
  s = setup({ deadlineMs: 4500 });
  r = await s.gw.generate(s.req());
  assert.equal(r.errorCode, 'timeout');
});

test('claim 실패(setting_missing)·알 수 없는 provider·claude 자리', async () => {
  responder = () => okBody('{}');
  let s = setup({ claim: { ok: false, code: 'setting_missing' } });
  assert.equal((await s.gw.generate(s.req())).errorCode, 'setting_missing');
  s = setup({ claim: { ok: true, provider: 'claude', model: 'm', apiKey: KEY } });
  assert.equal((await s.gw.generate(s.req())).errorCode, 'provider_not_implemented');
  assert.equal(fetchCalls.length, 0);
});

test('사고 설정 매핑과 요청 본문 모양', () => {
  assert.deepEqual(thinkingConfigFor('gemini-2.5-pro', 'low'), { thinkingBudget: 128 });
  assert.deepEqual(thinkingConfigFor('gemini-3-flash', 'low'), { thinkingLevel: 'low' });
  assert.equal(thinkingConfigFor('gemini-2.0-flash', 'low'), null);
  assert.equal(thinkingConfigFor('gemini-2.5-flash', 'default'), null);
  const b = buildGenerateBody({ apiKey: KEY, model: 'gemini-2.0-flash', system: 'S', messages: [{ role: 'user', content: toMaskedText('u') }, { role: 'model', content: toMaskedText('m') }], maxTokens: 10, timeoutMs: 1 });
  assert.deepEqual(b, { systemInstruction: { parts: [{ text: 'S' }] }, contents: [{ role: 'user', parts: [{ text: 'u' }] }, { role: 'model', parts: [{ text: 'm' }] }], generationConfig: { maxOutputTokens: 10 } });
});

test('logger: 키 이름 필드 제거, 문자열 마스킹, summary 300자·payload 16KB 제한', async () => {
  const rows = [];
  const log = createLogger('r', async (row) => { rows.push(row); return { ok: true }; }, () => {});
  await log({ type: 'error', tool: 'Bad Tool', summary: '전화 010-0000-1234 ' + 'x'.repeat(400), payload: { api_key: KEY, Authorization: 'Bearer t', nested: { mail: 'fake.user01@example.test' }, big: 'y'.repeat(20000) } });
  const r = rows[0];
  assert.equal(r.tool, null);
  assert.ok(r.summary.length <= 300 && r.summary.startsWith('전화 [전화번호]'));
  assert.equal(r.payload.truncated, true);
  assert.ok(!JSON.stringify(r).includes(KEY) && !JSON.stringify(r).includes('Bearer t') && !JSON.stringify(r).includes('fake.user01'));
  rows.length = 0;
  await log({ type: 'observe', tool: 'mask_pii', summary: 's', payload: { api_key: KEY, ok: true } });
  assert.deepEqual(rows[0].payload, { ok: true });
  const diag = [];
  const failing = createLogger('r', async () => ({ ok: false, db_code: '55000', http_status: 500 }), (d) => diag.push(d));
  await failing({ type: 'plan', summary: 'x' });
  assert.deepEqual(diag, [{ db_code: '55000', http_status: 500, type: 'plan' }]);
});
