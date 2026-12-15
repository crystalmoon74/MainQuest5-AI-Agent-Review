// M3b-1 재작업 1 (RUN-01 analyze_task 400): Gemini 스키마 변환 금지 키 0개, 4xx 진단 정제, 스키마 대체 경로.
// 게이트웨이 + 실제 Gemini 어댑터 + 모의 fetch. 네트워크·Gemini 호출 0회.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway, isSchemaRejection, SCHEMA_FALLBACK } from '../../functions/_shared/llm/gateway.ts';
import { getProvider } from '../../functions/_shared/llm/index.ts';
import { buildGenerateBody, sanitizeProviderMessage, providerDetailFrom } from '../../functions/_shared/llm/gemini.ts';
import { toGeminiSchema, omitProperties, GEMINI_ALLOWED_KEYS } from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS } from '../../functions/_shared/prompts/index.gen.ts';
import { planResponseSchema, requestJson } from '../../functions/_shared/agent/loop.ts';
import { GEMINI_SCHEMA, LLM_OUTPUT_SCHEMA } from '../../functions/_shared/tools/analyze_task.ts';
import { toMaskedText } from '../../functions/_shared/pii/mask.ts';
import { createLogger } from '../../functions/_shared/agent/logger.ts';

const KEY = 'AIzaSyFAKE' + 'x'.repeat(29);
const FORBIDDEN = ['pattern', 'const', 'additionalProperties', '$schema', '$id', 'title', 'minLength', 'maxLength',
  'description', 'format', 'oneOf', 'anyOf', 'allOf', '$ref', 'default', 'examples'];
const TYPES = new Set(['OBJECT', 'ARRAY', 'STRING', 'INTEGER', 'NUMBER', 'BOOLEAN']);

/** 스키마 전체를 돌며 키를 모은다(properties 의 속성 이름은 키워드가 아니므로 제외) */
function walkKeys(s, out = [], path = '#') {
  for (const [k, v] of Object.entries(s)) {
    out.push({ k, path, v });
    if (k === 'properties') for (const [pk, ps] of Object.entries(v)) walkKeys(ps, out, `${path}/${pk}`);
    if (k === 'items') walkKeys(v, out, `${path}/items`);
  }
  return out;
}

function assertGeminiSubset(name, schema) {
  const keys = walkKeys(schema);
  const bad = keys.filter(({ k }) => !GEMINI_ALLOWED_KEYS.has(k) || FORBIDDEN.includes(k) || k.startsWith('x-'));
  assert.deepEqual(bad.map((b) => `${b.path}:${b.k}`), [], `${name}: 금지·허용 외 키 0개`);
  for (const { k, v, path } of keys) {
    if (k === 'type') assert.ok(typeof v === 'string' && TYPES.has(v), `${name} ${path}: type 은 단일 대문자 문자열`);
    if (k === 'enum') assert.ok(Array.isArray(v) && v.length >= 1 && v.every((e) => typeof e === 'string'), `${name} ${path}: enum 문자열`);
  }
  return keys;
}

// --------------------------------------------------------------------------- 변환
test('변환: analyze(GEMINI_SCHEMA·기본 변환)·plan(단계별) 모두 금지 키 0개, type 단일 대문자', () => {
  const analyzeKeys = assertGeminiSubset('analyze lite', GEMINI_SCHEMA);
  assertGeminiSubset('analyze default', toGeminiSchema(omitProperties(SCHEMAS['analysis.payload'], ['tags'])));
  assertGeminiSubset('plan full', toGeminiSchema(SCHEMAS['plan']));
  const stageTools = SCHEMAS['plan']['x-stage-tools'];
  for (const st of ['analyze', 'assess', 'prd']) assertGeminiSubset(`plan ${st}`, planResponseSchema(stageTools[st]));
  assertGeminiSubset('plan analyze(문서 없음)', planResponseSchema(stageTools.analyze.filter((t) => t !== 'extract_document')));
  // 원본에 있던 키가 실제로 빠졌는지(원본에는 존재)
  const src = JSON.stringify(SCHEMAS['analysis.payload']);
  for (const k of ['pattern', 'additionalProperties', 'minLength', 'maxLength', '$schema', 'x-gemini']) assert.ok(src.includes(`"${k}"`));
  assert.ok(!('tags' in GEMINI_SCHEMA.properties) && !GEMINI_SCHEMA.required.includes('tags'));
  // lite: 정수 범위·maxItems 없음, minItems 는 1 이상만
  assert.equal(analyzeKeys.filter(({ k }) => k === 'minimum' || k === 'maximum' || k === 'maxItems').length, 0);
  assert.ok(analyzeKeys.filter(({ k }) => k === 'minItems').every(({ v }) => v >= 1));
  assert.deepEqual(GEMINI_SCHEMA.properties.as_is.minItems, 1);
  // 모든 object 의 required ⊆ properties, propertyOrdering = properties 키
  const checkObj = (s) => {
    if (s.properties) {
      assert.deepEqual(s.propertyOrdering, Object.keys(s.properties));
      for (const r of s.required ?? []) assert.ok(r in s.properties, `required ${r}`);
      Object.values(s.properties).forEach(checkObj);
    }
    if (s.items) checkObj(s.items);
  };
  checkObj(GEMINI_SCHEMA);
});

test('변환: 서버 검증 스키마(LLM_OUTPUT_SCHEMA)는 그대로 — 개수·범위·pattern 은 서버가 최종 검사', () => {
  assert.equal(LLM_OUTPUT_SCHEMA.properties.as_is.maxItems, 15);
  assert.equal(LLM_OUTPUT_SCHEMA.properties.as_is.items.properties.order.maximum, 30);
  assert.equal(LLM_OUTPUT_SCHEMA.properties.questions.items.properties.id.pattern, '^q[1-5]$');
});

test('변환: plan 은 재작업 전과 같은 모양(maxItems 3 유지, 200 받은 요청을 바꾸지 않음)', () => {
  const p = planResponseSchema(['mask_pii', 'analyze_task']);
  assert.equal(p.properties.actions.maxItems, 3);
  assert.equal(p.properties.actions.minItems, 1);
  assert.deepEqual(p.properties.actions.items.properties.tool.enum, ['mask_pii', 'analyze_task']);
});

test('변환 옵션: type 배열 -> nullable, const -> enum 1개, minItems 0 은 lite 에서 제거', () => {
  const s = { type: 'object', $id: 'x', title: 't', 'x-a': 1, additionalProperties: false, properties: {
    g: { type: ['string', 'null'], minLength: 1, maxLength: 3, pattern: '^a$' },
    k: { type: 'string', const: 'x' },
    a: { type: 'array', minItems: 0, maxItems: 4, items: { type: 'integer', minimum: 1, maximum: 9 } },
  } };
  const lite = toGeminiSchema(s, { numericBounds: false, arrayBounds: 'min' });
  assert.deepEqual(lite.properties.g, { type: 'STRING', nullable: true });
  assert.deepEqual(lite.properties.k, { type: 'STRING', enum: ['x'] });
  assert.deepEqual(lite.properties.a, { type: 'ARRAY', items: { type: 'INTEGER' } });
  const full = toGeminiSchema(s);
  assert.deepEqual(full.properties.a, { type: 'ARRAY', minItems: 0, maxItems: 4, items: { type: 'INTEGER', minimum: 1, maximum: 9 } });
  assertGeminiSubset('lite', lite);
  assertGeminiSubset('full', full);
});

test('요청 본문: jsonMode 는 responseMimeType 만, responseSchema 없음', () => {
  const base = { apiKey: KEY, model: 'gemini-3.5-flash-lite', system: 's', messages: [{ role: 'user', content: toMaskedText('a') }], maxTokens: 10, timeoutMs: 1000 };
  const b = buildGenerateBody({ ...base, jsonMode: true });
  assert.equal(b.generationConfig.responseMimeType, 'application/json');
  assert.ok(!('responseSchema' in b.generationConfig));
  const c = buildGenerateBody(base);
  assert.ok(!('responseMimeType' in c.generationConfig));
  assert.ok(!JSON.stringify(b).includes(KEY));
});

// --------------------------------------------------------------------------- 진단 정제
test('정제: 키·URL·따옴표 안 입력 텍스트·PII·긴 토큰 제거, 200자, 식별자 경로는 유지', () => {
  const raw = `Invalid value at 'generation_config.response_schema.properties[as_is].items' (type.googleapis.com/Schema), ` +
    `"고객 홍길동 010-1234-5678 계약 해지" key=${KEY} see https://ai.google.dev/x?key=${KEY} mail a.b@example.com tok ${'Q'.repeat(40)}\n` + 'z'.repeat(400);
  const m = sanitizeProviderMessage(raw);
  assert.ok(m.length <= 200, `len ${m.length}`);
  assert.ok(!m.includes(KEY) && !m.includes('AIza'));
  assert.ok(!m.includes('https://') && !m.includes('ai.google.dev'));
  assert.ok(!/[가-힣]/.test(m.replace(/\[[^\]]*\]/g, '')), '입력 한국어 원문 없음');
  assert.ok(!m.includes('010-1234-5678') && !m.includes('example.com') && !m.includes('Q'.repeat(40)));
  assert.ok(!/[\u0000-\u001f]/.test(m));
  assert.match(m, /'generation_config\.response_schema\.properties\[as_is\]\.items'/);
  assert.equal(sanitizeProviderMessage(undefined), '');
});

test('정제: status 형식 검사, schema_suspect 판정', () => {
  const d = (status, message) => providerDetailFrom(JSON.stringify({ error: { code: 400, status, message } }));
  assert.equal(d('INVALID_ARGUMENT', 'The specified schema produces a constraint that has too many states for serving.').schema_suspect, true);
  assert.equal(d('INVALID_ARGUMENT', 'Request contains an invalid argument.').schema_suspect, true);
  assert.equal(d('INVALID_ARGUMENT', 'Invalid JSON payload received. Unknown name "propertyOrdering" at \'generation_config.response_schema\'').schema_suspect, true);
  assert.equal(d('INVALID_ARGUMENT', 'Thinking level is not supported for this model.').schema_suspect, false);
  assert.equal(d('INVALID_ARGUMENT', 'max_output_tokens must be <= 65536').schema_suspect, false);
  assert.equal(d('FAILED_PRECONDITION', 'schema').schema_suspect, false);
  assert.equal(d('bad status<script>', 'x').status, 'UNKNOWN');
  assert.deepEqual(providerDetailFrom('not json'), { status: 'UNKNOWN', message: '', schema_suspect: false });
});

// --------------------------------------------------------------------------- 대체 경로 (게이트웨이 + 어댑터)
const realFetch = globalThis.fetch;
let fetchCalls;
let responder;
beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return responder(fetchCalls.length, url, init);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const okBody = (text) => json(200, {
  candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
});
const SCHEMA_400 = () => json(400, { error: { code: 400, status: 'INVALID_ARGUMENT',
  message: `The specified schema produces a constraint that has too many states for serving. "업무 원문 조각" ${KEY}` } });

function setup() {
  let clock = 0;
  const logs = [];
  const consumes = [];
  const diag = [];
  const edge = [];
  const log = createLogger('11111111-1111-4111-8111-111111111111', async (row) => { logs.push(row); return { ok: true }; }, (d) => diag.push(d));
  const gw = createGateway({
    claim: async () => ({ ok: true, provider: 'gemini', model: 'gemini-3.5-flash-lite', apiKey: KEY }),
    consume: async () => { consumes.push(clock); return { ok: true }; },
    getProvider,
    log,
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    isCancelled: async () => false,
    diag: (f) => edge.push(f),
  });
  const req = (over = {}) => ({
    purpose: 'analyze_task', system: '분석 지시', messages: [{ role: 'user', content: toMaskedText('업무 입력') }],
    responseSchema: GEMINI_SCHEMA, schemaFallback: true, temperature: 0.2, maxTokens: 8192, thinking: 'low',
    deadline: 120_000, ...over,
  });
  return { gw, req, logs, consumes, diag, edge };
}

test('대체 경로: 400 INVALID_ARGUMENT(스키마) -> 스키마 없이 JSON 모드로 1회 재요청 성공, 로그 1행·진단 2건', async () => {
  responder = (n) => (n === 1 ? SCHEMA_400() : okBody('{"a":1}'));
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, true);
  assert.equal(r.schemaFallback, true);
  assert.equal(r.attempts, 2);
  assert.equal(fetchCalls.length, 2);
  assert.equal(s.consumes.length, 2, '대체 요청도 한도 1건');
  assert.ok(fetchCalls[0].body.generationConfig.responseSchema);
  assert.equal(fetchCalls[1].body.generationConfig.responseMimeType, 'application/json');
  assert.ok(!('responseSchema' in fetchCalls[1].body.generationConfig));
  assert.match(fetchCalls[1].body.systemInstruction.parts[0].text, /응답 스키마 대체/);
  assert.equal(fetchCalls[1].body.generationConfig.maxOutputTokens, 8192);
  assert.equal(s.logs.length, 1);
  const l = s.logs[0];
  assert.equal(l.type, 'error');
  assert.equal(l.tool, 'analyze_task');
  assert.equal(l.payload.fallback, SCHEMA_FALLBACK);
  assert.equal(l.payload.http_status, 400);
  assert.equal(l.payload.provider_detail.status, 'INVALID_ARGUMENT');
  assert.equal(l.payload.provider_detail.schema_suspect, true);
  assert.match(l.payload.provider_detail.message, /too many states/);
  assert.deepEqual(s.edge.map((e) => e.event), ['llm_provider_error', 'llm_schema_fallback']);
  assert.equal(s.edge[0].provider_status, 'INVALID_ARGUMENT');
  assert.equal(s.edge[0].schema_mode, 'response_schema');
  const all = JSON.stringify([s.logs, s.edge, r]);
  assert.ok(!all.includes(KEY) && !all.includes('AIza') && !all.includes('업무 원문 조각'), '키·입력 원문 없음');
});

test('대체 경로는 1회만: 대체 요청도 400 이면 provider_error 400 + provider_detail 로 실패(요청 2회)', async () => {
  responder = () => SCHEMA_400();
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, false);
  assert.equal(r.errorCode, 'provider_error');
  assert.equal(r.httpStatus, 400);
  assert.equal(fetchCalls.length, 2);
  assert.equal(r.detail.provider_detail.status, 'INVALID_ARGUMENT');
  assert.deepEqual(s.edge.map((e) => [e.event, e.schema_mode ?? null]),
    [['llm_provider_error', 'response_schema'], ['llm_schema_fallback', null], ['llm_provider_error', 'json_mode']]);
});

test('대체 경로 없음: schemaFallback 미지정(plan)·키 오류·스키마 무관 400·429 쿼터는 기존대로 즉시 실패(요청 1회)', async () => {
  const cases = [
    { over: { schemaFallback: undefined, purpose: 'plan' }, res: SCHEMA_400, code: 'provider_error' },
    { over: {}, res: () => json(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.',
      details: [{ reason: 'API_KEY_INVALID' }] } }), code: 'invalid_key' },
    { over: {}, res: () => json(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Thinking level is not supported for this model.' } }), code: 'provider_error' },
    { over: {}, res: () => json(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded',
      details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }), code: 'quota_exhausted' },
  ];
  for (const c of cases) {
    fetchCalls = [];
    responder = c.res;
    const s = setup();
    const r = await s.gw.generate(s.req(c.over));
    assert.equal(r.ok, false);
    assert.equal(r.errorCode, c.code);
    assert.equal(fetchCalls.length, 1, `${c.code}: 요청 1회`);
    assert.ok(!s.logs.some((l) => l.payload.fallback), '대체 로그 없음');
    assert.ok(r.detail.provider_detail, '4xx 진단은 남김');
    assert.ok(!JSON.stringify([s.logs, s.edge, r]).includes(KEY));
  }
});

test('5xx 는 provider_detail 없이 기존 재시도(대체 경로 아님)', async () => {
  responder = (n) => (n === 1 ? json(503, { error: { code: 503, status: 'UNAVAILABLE', message: 'overloaded' } }) : okBody('{"a":1}'));
  const s = setup();
  const r = await s.gw.generate(s.req());
  assert.equal(r.ok, true);
  assert.ok(!r.schemaFallback);
  assert.equal(s.logs.length, 1);
  assert.equal(s.logs[0].payload.attempt, 1);
  assert.ok(!('provider_detail' in s.logs[0].payload));
  assert.ok(fetchCalls[1].body.generationConfig.responseSchema, '재시도는 스키마 유지');
});

test('requestJson: 대체 경로 뒤 형식 오류 재요청도 스키마 없이 JSON 모드(다시 400 을 맞지 않음), 서버 검증이 최종', async () => {
  const schema = { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'integer', minimum: 1, maximum: 3 } } };
  responder = (n) => (n === 1 ? SCHEMA_400() : n === 2 ? okBody('{"a":9}') : okBody('{"a":2}'));
  const s = setup();
  const llm = (req) => s.gw.generate({ ...req, deadline: 120_000 });
  const r = await requestJson(llm, {
    purpose: 'analyze_task', system: '분석 지시', user: toMaskedText('업무 입력'),
    responseSchema: toGeminiSchema(schema), schemaFallback: true, maxTokens: 100, thinking: 'low',
  }, schema);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { a: 2 });
  assert.equal(r.reasked, true);
  assert.equal(r.schemaFallback, true);
  assert.equal(fetchCalls.length, 3);
  assert.ok(!('responseSchema' in fetchCalls[2].body.generationConfig));
  assert.equal(fetchCalls[2].body.generationConfig.responseMimeType, 'application/json');
  assert.match(fetchCalls[2].body.systemInstruction.parts[0].text, /응답 스키마 대체/);
  assert.equal(s.logs.filter((l) => l.payload.fallback).length, 1);
});

test('requestJson: 대체 경로 응답이 계속 서버 검증 실패면 invalid_output(schemaFallback 표시)', async () => {
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'integer', maximum: 3 } } };
  responder = (n) => (n === 1 ? SCHEMA_400() : okBody('{"a":9}'));
  const s = setup();
  const r = await requestJson((req) => s.gw.generate({ ...req, deadline: 120_000 }), {
    purpose: 'analyze_task', system: 's', user: toMaskedText('u'), responseSchema: toGeminiSchema(schema), schemaFallback: true, maxTokens: 100,
  }, schema);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'invalid_output');
  assert.equal(r.schemaFallback, true);
  assert.equal(fetchCalls.length, 3);
});

test('isSchemaRejection: 400·provider_error·INVALID_ARGUMENT·schema_suspect 모두 맞을 때만', () => {
  const pd = { status: 'INVALID_ARGUMENT', message: '', schema_suspect: true };
  assert.equal(isSchemaRejection({ ok: false, errorCode: 'provider_error', httpStatus: 400, providerDetail: pd }), true);
  assert.equal(isSchemaRejection({ ok: false, errorCode: 'provider_error', httpStatus: 404, providerDetail: pd }), false);
  assert.equal(isSchemaRejection({ ok: false, errorCode: 'invalid_key', httpStatus: 400, providerDetail: pd }), false);
  assert.equal(isSchemaRejection({ ok: false, errorCode: 'provider_error', httpStatus: 400, providerDetail: { ...pd, schema_suspect: false } }), false);
  assert.equal(isSchemaRejection({ ok: false, errorCode: 'provider_error', httpStatus: 400 }), false);
});
