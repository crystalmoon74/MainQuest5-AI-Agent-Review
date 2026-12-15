// 판정 단계(assess) 루프 단위 테스트 (M3b-T33) — 실제 도구 7종 + 모의 LLM + 메모리 문서. Gemini 호출 0회.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runLoop, DEFAULT_LOOP_CONFIG, parseJsonOutput, stageTools } from '../../functions/_shared/agent/loop.ts';
import { initState } from '../../functions/_shared/agent/state.ts';
import { TOOLS } from '../../functions/_shared/tools/index.ts';
import { createLogger } from '../../functions/_shared/agent/logger.ts';
import { isMaskedText } from '../../functions/_shared/pii/mask.ts';
import { validate } from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS } from '../../functions/_shared/prompts/index.gen.ts';
import { GEMINI_SCHEMA, DOC_CHARS_LIMIT } from '../../functions/_shared/tools/score_suitability.ts';
import { SCHEMA_APPENDIX_HEAD, schemaAppendix } from '../../functions/_shared/llm/gateway.ts';
import { fixtureOutput, approvedAnalysis } from './_m3b2_fixtures.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const evalCase = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));
const CASE4 = evalCase(4);
const RUN = '11111111-1111-4111-8111-111111111111';
const PROJ = '22222222-2222-4222-8222-222222222222';
const DOC1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const plan = (actions, reason = '계획') => JSON.stringify({ reason, actions });
const ok = (obj, tokens = { input: 100, output: 50 }) => ({ ok: true, text: typeof obj === 'string' ? obj : JSON.stringify(obj), tokens });
const isPlan = (req) => req.purpose === 'plan';
const P_LOAD = (id) => plan([{ tool: 'extract_document', args: { doc_id: id } }, { tool: 'mask_pii', args: { target: 'doc', doc_id: id } }]);
const P_SCORE = plan([{ tool: 'score_suitability', args: {} }, { tool: 'validate_schema', args: { kind: 'assessment' } }, { tool: 'save_artifact', args: { stage: 'assessment' } }]);

/**
 * docs: [{id, file_name, type_tag, text|null(읽기 실패 not_found)|'forbidden'}]
 */
function harness({ script, docs = [], context, caseNo = 3, config = {} } = {}) {
  let clock = 1_000_000;
  const calls = [];
  const logs = [];
  const saves = [];
  const reads = [];
  const store = new Map(docs.map((d) => [d.id, d]));
  const deps = {
    now: () => clock,
    llm: async (req) => {
      calls.push(req);
      for (const m of req.messages) assert.ok(isMaskedText(m.content), 'LLM 에는 MaskedText 만');
      const r = await script(req, calls.length);
      clock += 10;
      return { attempts: 1, latencyMs: 10, ...r };
    },
    tools: TOOLS,
    isCancelled: async () => false,
    persist: async () => true,
    log: createLogger(RUN, async (row) => { logs.push(row); return { ok: true }; }, () => {}),
    saveArtifact: async (stage, payload) => { saves.push({ stage, payload }); return { ok: true, artifact_id: '33333333-3333-4333-8333-333333333333', version: 1 }; },
    readDocument: async (id) => {
      reads.push(id);
      const d = store.get(id);
      if (!d || d.text === null) return { ok: false, code: 'not_found' };
      if (d.text === 'forbidden') return { ok: false, code: 'forbidden', db_code: '42501' };
      return { ok: true, doc_id: id, file_name: d.file_name, type_tag: d.type_tag, text: d.text, char_count: [...d.text].length };
    },
  };
  const state = initState({}, { id: RUN, project_id: PROJ, stage: 'assess', setting_id: null, provider: 'gemini', model: 'gemini-2.5-flash-lite' });
  state.docs = docs.map((d) => ({ doc_id: d.id, file_name: d.file_name, type_tag: d.type_tag, extracted: false, masked: false, failed: false, char_count: null }));
  const c = evalCase(caseNo);
  const raw = {
    task_name: c.task_name, problem: c.problem, goal: c.goal, answers: [],
    context: context === undefined ? { analysis: approvedAnalysis(), analysis_version: 2 } : context,
  };
  const run = () => runLoop(state, raw, deps, { ...DEFAULT_LOOP_CONFIG, ...config }, clock);
  return { run, state, calls, logs, saves, reads };
}

test('정상(B): 문서 불러오기·마스킹 -> score_suitability -> 검사 -> 저장 -> awaiting_approval, 등급은 규칙 엔진', async () => {
  const fx = evalCase(3).grading_fixture;
  const docText = '전결 기준: 건당 1,000만 원 이하는 파트장 전결. 담당 연락처 010-0000-1234';
  const h = harness({
    docs: [{ id: DOC1, file_name: 'SOP<v2>.txt', type_tag: 'sop', text: docText }],
    script: (req, i) => {
      if (!isPlan(req)) return ok(fixtureOutput(fx));
      return ok(h.state.docs[0].masked ? P_SCORE : P_LOAD(DOC1));
    },
  });
  const r = await h.run();
  assert.deepEqual(r, { status: 'awaiting_approval', error_code: null, error_message: null, audit_action: null });
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].stage, 'assessment');
  const p = h.saves[0].payload;
  assert.equal(p.grade, 'B');
  assert.deepEqual(p.units.map((u) => u.unit_grade), fx.expected_unit_grades);
  assert.equal(p.report_md, undefined);
  assert.deepEqual(validate(SCHEMAS['assessment.payload'], p).errors, []);
  assert.deepEqual(h.reads, [DOC1]);
  // LLM 호출: plan, plan, score_suitability 순
  assert.deepEqual(h.calls.map((c) => c.purpose), ['plan', 'plan', 'score_suitability']);
  const sc = h.calls[2];
  assert.deepEqual(sc.responseSchema, GEMINI_SCHEMA);
  assert.equal(sc.schemaFallback, true);
  const user = sc.messages[0].content.text;
  assert.ok(user.includes('[전화번호]') && !user.includes('010-0000-1234'), '문서는 mask_pii 를 거쳐 전송');
  assert.ok(user.includes('＜document name="SOP＜v2＞.txt" type="sop"＞'), '문서 블록(값·태그 전각 변환)');
  assert.ok(user.includes('"reference_findings"'), '승인된 분석(analysis_keys)');
  assert.ok(!user.includes('confirmed_categories'), 'analysis_keys 밖 키는 보내지 않음');
  // 문서 본문은 로그에 없다
  assert.ok(!JSON.stringify(h.logs).includes('파트장 전결. 담당'));
  const obs = h.logs.find((l) => l.type === 'observe' && l.tool === 'score_suitability').payload;
  assert.equal(obs.grade, 'B');
  assert.equal(obs.docs_used, 1);
});

test('D 판정: 부적합 리포트(report_md) 저장 후 completed(AC-05), validate_schema 가 report_md 조건을 본다', async () => {
  const fx = evalCase(2).grading_fixture;
  const h = harness({ caseNo: 2, script: (req) => (isPlan(req) ? ok(P_SCORE) : ok(fixtureOutput(fx))) });
  const r = await h.run();
  assert.deepEqual(r, { status: 'completed', error_code: null, error_message: null, audit_action: null });
  const p = h.saves[0].payload;
  assert.equal(p.grade, 'D');
  assert.match(p.report_md, /^# 부적합 리포트: /);
  assert.deepEqual(validate(SCHEMAS['assessment.payload'], p).errors, []);
  const vlog = h.logs.find((l) => l.type === 'observe' && l.tool === 'validate_schema');
  assert.equal(vlog.payload.valid, true);
});

test('HOLD 판정(미확인 과다)도 completed', async () => {
  const fx = evalCase(1).grading_fixture;
  const out = fixtureOutput(fx);
  for (const s of out.scores) if (s.code !== 'C1') Object.assign(s, { score: 0, status: '미확인' });
  const h = harness({ caseNo: 1, script: (req) => (isPlan(req) ? ok(P_SCORE) : ok(out)) });
  const r = await h.run();
  assert.equal(r.status, 'completed');
  assert.equal(h.saves[0].payload.grade, 'HOLD');
  assert.equal(h.saves[0].payload.confidence, '낮음');
});

test('문서를 안 불러오고 score_suitability 를 고르면 docs_not_loaded(비치명) -> 다음 반복에서 불러와 진행', async () => {
  const fx = evalCase(3).grading_fixture;
  let plans = 0;
  const h = harness({
    docs: [{ id: DOC1, file_name: 'a.txt', type_tag: 'sop', text: '참고' }],
    script: (req) => {
      if (!isPlan(req)) return ok(fixtureOutput(fx));
      plans++;
      if (plans === 1) return ok(plan([{ tool: 'score_suitability', args: {} }]));
      if (plans === 2) return ok(P_LOAD(DOC1));
      return ok(P_SCORE);
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  const err = h.logs.find((l) => l.type === 'observe' && l.payload.ok === false && l.payload.error_code === 'docs_not_loaded');
  assert.ok(err, 'docs_not_loaded 로그');
  assert.equal(h.calls.filter((c) => c.purpose === 'score_suitability').length, 1, '불러오기 전에는 LLM 호출 없음');
});

test('문서 읽기 실패(삭제됨)는 건너뛰고 진행, 권한 오류는 즉시 중단(forbidden)', async () => {
  const fx = evalCase(3).grading_fixture;
  const h = harness({
    docs: [{ id: DOC1, file_name: 'gone.txt', type_tag: 'sop', text: null }],
    script: (req) => {
      if (!isPlan(req)) return ok(fixtureOutput(fx));
      return ok(h.state.docs[0].failed ? P_SCORE : plan([{ tool: 'extract_document', args: { doc_id: DOC1 } }]));
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.equal(h.state.docs[0].failed, true);
  assert.ok(h.logs.some((l) => l.type === 'observe' && l.payload.ok === false && l.payload.error_code === 'doc_unavailable'));

  const h2 = harness({
    docs: [{ id: DOC1, file_name: 'x.txt', type_tag: 'sop', text: 'forbidden' }],
    script: (req) => (isPlan(req) ? ok(plan([{ tool: 'extract_document', args: { doc_id: DOC1 } }])) : ok({})),
  });
  const r2 = await h2.run();
  assert.equal(r2.status, 'failed');
  assert.equal(r2.error_code, 'forbidden');
});

test('형식 실패 2회 -> failed(invalid_output), 등급을 LLM 이 넣으면(overall_grade) 형식 실패로 다룬다', async () => {
  const fx = evalCase(3).grading_fixture;
  const h = harness({ script: (req) => (isPlan(req) ? ok(P_SCORE) : ok({ ...fixtureOutput(fx), overall_grade: 'A' })) });
  const r = await h.run();
  assert.equal(r.status, 'failed');
  assert.equal(r.error_code, 'invalid_output');
  assert.equal(h.calls.filter((c) => c.purpose === 'score_suitability').length, 2, '오류를 넣어 1회 재요청');
  const second = h.calls.filter((c) => c.purpose === 'score_suitability')[1];
  assert.match(second.messages.at(-1).content.text, /형식 규칙에 맞지 않습니다/);
  assert.equal(h.saves.length, 0);
});

test('```json 울타리로 감싼 응답도 파싱한다(대체 경로 JSON 모드 대비)', async () => {
  assert.deepEqual(parseJsonOutput('```json\n{"a":1}\n```'), { ok: true, value: { a: 1 } });
  assert.deepEqual(parseJsonOutput('```JSON\n{"a":1}```'), { ok: true, value: { a: 1 } });
  assert.deepEqual(parseJsonOutput('```\n{"a":[1,2]}\n```'), { ok: true, value: { a: [1, 2] } });
  assert.deepEqual(parseJsonOutput('  {"a":1}  '), { ok: true, value: { a: 1 } });
  assert.deepEqual(parseJsonOutput('설명 ```json\n{"a":1}\n```'), { ok: false });   // 설명 문장이 붙으면 형식 실패(재요청)
  const fx = evalCase(3).grading_fixture;
  const h = harness({ script: (req) => (isPlan(req) ? ok('```json\n' + P_SCORE + '\n```') : ok('```json\n' + JSON.stringify(fixtureOutput(fx)) + '\n```')) });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
});

test('대체 경로 문구(PE T19 ⑧): 코드 블록 금지·required·"위 지시" 문장, propertyOrdering 제거', () => {
  assert.match(SCHEMA_APPENDIX_HEAD, /응답 스키마 대체/);
  assert.ok(SCHEMA_APPENDIX_HEAD.includes('JSON 객체 하나만 출력하고 코드 블록 표시(```)나 설명 문장을 붙이지 않는다.'));
  assert.ok(SCHEMA_APPENDIX_HEAD.includes('개수·길이 제한은 위 지시를 따른다.'));
  const a = schemaAppendix(GEMINI_SCHEMA);
  assert.ok(!a.includes('propertyOrdering'));
  assert.ok(a.includes('"required"'));
  assert.ok(JSON.stringify(GEMINI_SCHEMA).includes('propertyOrdering'), '원래 응답 스키마에는 유지');
});

test('승인된 분석이 없으면 stage_locked(치명), 단계 도구 목록은 문서가 없으면 extract_document 제외', async () => {
  const h = harness({ context: {}, script: (req) => (isPlan(req) ? ok(P_SCORE) : ok({})) });
  const r = await h.run();
  assert.equal(r.status, 'failed');
  assert.equal(r.error_code, 'stage_locked');
  assert.equal(h.calls.filter((c) => c.purpose === 'score_suitability').length, 0);
  assert.deepEqual(stageTools(h.state, TOOLS), ['mask_pii', 'score_suitability', 'validate_schema', 'save_artifact']);
  h.state.docs = [{ doc_id: DOC1, file_name: 'a', type_tag: 'sop', extracted: false, masked: false, failed: false, char_count: 1 }];
  assert.deepEqual(stageTools(h.state, TOOLS), ['extract_document', 'mask_pii', 'score_suitability', 'validate_schema', 'save_artifact']);
});

test('문서 합계 30,000자 초과는 문서 순서대로 잘라 보내고 observe 에 truncated', async () => {
  const fx = evalCase(3).grading_fixture;
  const docs = [
    { id: DOC1, file_name: 'a.txt', type_tag: 'sop', text: '뷁'.repeat(20000) },
    { id: DOC2, file_name: 'b.txt', type_tag: 'policy', text: '똠'.repeat(20000) },
  ];
  const h = harness({
    docs,
    script: (req) => {
      if (!isPlan(req)) return ok(fixtureOutput(fx));
      if (!h.state.docs[0].masked) return ok(P_LOAD(DOC1));
      if (!h.state.docs[1].masked) return ok(P_LOAD(DOC2));
      return ok(P_SCORE);
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  const user = h.calls.find((c) => c.purpose === 'score_suitability').messages[0].content.text;
  assert.equal((user.match(/뷁/g) ?? []).length, 20000);
  assert.equal((user.match(/똠/g) ?? []).length, DOC_CHARS_LIMIT - 20000);
  const obs = h.logs.find((l) => l.type === 'observe' && l.tool === 'score_suitability').payload;
  assert.equal(obs.docs_truncated, true);
  assert.equal(obs.doc_chars_total, 40000);
});

test('case-04 PII: 입력·문서 원문 PII 가 LLM·로그·state·저장 payload 어디에도 없다', async () => {
  const fx = evalCase(3).grading_fixture;
  const h = harness({
    caseNo: 4,
    docs: [{ id: DOC1, file_name: 'pii.txt', type_tag: 'other', text: CASE4.problem }],
    script: (req) => {
      if (!isPlan(req)) return ok(fixtureOutput(fx));
      return ok(h.state.docs[0].masked ? P_SCORE : P_LOAD(DOC1));
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  const { text: _t, ...docNoText } = h.state.docs[0];
  const everything = JSON.stringify({ calls: h.calls.map((c) => [c.system, c.messages.map((m) => m.content.text)]), logs: h.logs, state: { ...h.state, docs: [docNoText] }, saves: h.saves, docText: h.state.docs[0].text });
  for (const probe of CASE4.pii.leak_probes) assert.ok(!everything.includes(probe), `leak ${probe}`);
});
