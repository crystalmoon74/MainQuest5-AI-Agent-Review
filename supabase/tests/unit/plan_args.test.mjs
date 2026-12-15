// M3b-2 재작업 1 (QA T30 F2) 재현 — 참고문서가 있는 analyze 에서 plan 이 mask_pii 에 스키마 밖 인자(kind·stage·pattern)를 넣던 실행
// (run 887a9eb5, run_logs seq 6·8·11·13·15 의 실제 actions 를 그대로 사용). 모의 LLM, Gemini 0회.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runLoop, DEFAULT_LOOP_CONFIG, normalizeActions, planResponseSchema, stageTools } from '../../functions/_shared/agent/loop.ts';
import { initState } from '../../functions/_shared/agent/state.ts';
import { TOOLS } from '../../functions/_shared/tools/index.ts';
import { createLogger } from '../../functions/_shared/agent/logger.ts';
import { isMaskedText } from '../../functions/_shared/pii/mask.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CASE4 = JSON.parse(readFileSync(`${ROOT}eval/cases/case-04.json`, 'utf8'));
const RUN = '11111111-1111-4111-8111-111111111111';
const PROJ = '22222222-2222-4222-8222-222222222222';
const DOC = 'de76e434-afca-46d5-bd84-e1c8ac2c0325';

const claim = (content) => ({ content, tag: '추정', evidence: '', source_doc: '' });
const analysisOut = () => ({
  summary: '퇴사자 계정 회수 업무', task_purpose: claim('계정 회수'),
  as_is: [{ order: 1, step: '메일 수신', tag: '추정', evidence: '', source_doc: '' }],
  problems: [claim('누락')], goals: [claim('자동화')], expected_effects: [], reference_findings: [],
  confirmed_categories: ['업무 처리 빈도'], questions: [], unconfirmed: [], analysis_basis: '입력 기준',
});
const plan = (actions, reason = '계획') => JSON.stringify({ reason, actions });
const ok = (obj) => ({ ok: true, text: typeof obj === 'string' ? obj : JSON.stringify(obj), tokens: { input: 100, output: 50 } });
const isPlan = (req) => req.purpose === 'plan';

// run 887a9eb5 의 실제 plan 출력
const SEQ3 = [{ tool: 'extract_document', args: { doc_id: DOC } }];
const SEQ6 = [{ tool: 'mask_pii', args: { kind: 'analysis', stage: 'analysis', target: 'doc', pattern: 'pipeline' } }, { tool: 'analyze_task', args: {} }, { tool: 'validate_schema', args: { kind: 'analysis' } }];
const SAVE = [{ tool: 'save_artifact', args: { stage: 'analysis' } }];

function harness(plans, docText = '요청 메일: 담당 010-0000-1234, fake.user01@example.test 계정 회수') {
  let clock = 1_000_000;
  const calls = [], logs = [], saves = [];
  let p = 0;
  const deps = {
    now: () => clock,
    llm: async (req) => {
      calls.push(req);
      for (const m of req.messages) assert.ok(isMaskedText(m.content));
      clock += 10;
      if (isPlan(req)) return { attempts: 1, latencyMs: 10, ...ok(plan(plans[Math.min(p++, plans.length - 1)])) };
      return { attempts: 1, latencyMs: 10, ...ok(analysisOut()) };
    },
    tools: TOOLS,
    isCancelled: async () => false,
    persist: async () => true,
    log: createLogger(RUN, async (row) => { logs.push(row); return { ok: true }; }, () => {}),
    saveArtifact: async (stage, payload) => { saves.push({ stage, payload }); return { ok: true, artifact_id: '33333333-3333-4333-8333-333333333333', version: 2 }; },
    readDocument: async (id) => ({ ok: true, doc_id: id, file_name: '가상_퇴사처리_요청메일.txt', type_tag: 'other', text: docText, char_count: [...docText].length }),
  };
  const state = initState({}, { id: RUN, project_id: PROJ, stage: 'analyze', setting_id: null, provider: 'gemini', model: 'm' });
  state.docs = [{ doc_id: DOC, file_name: '가상_퇴사처리_요청메일.txt', type_tag: 'other', extracted: false, masked: false, failed: false, char_count: null }];
  const raw = { task_name: CASE4.task_name, problem: CASE4.problem, goal: CASE4.goal, answers: [] };
  return { run: () => runLoop(state, raw, deps, DEFAULT_LOOP_CONFIG, clock), state, calls, logs, saves };
}

test('F2 재현: run 887a9eb5 의 plan(mask_pii 에 kind·stage·pattern) -> 버린 키를 기록하고 진행해 awaiting_approval', async () => {
  const h = harness([SEQ3, SEQ6, SAVE]);
  const r = await h.run();
  assert.deepEqual(r, { status: 'awaiting_approval', error_code: null, error_message: null, audit_action: null });
  assert.equal(h.state.iteration, 3, '반복 3회(불러오기 / 마스킹·분석·검사 / 저장)');
  assert.equal(h.logs.filter((l) => l.type === 'error').length, 0, 'invalid_args 거부 없음');
  const planLog = h.logs.filter((l) => l.type === 'plan')[1];
  assert.deepEqual(planLog.payload.actions[0].args, SEQ6[0].args, 'plan 로그에는 LLM 원래 출력');
  assert.deepEqual(planLog.payload.arg_fixes, [{ index: 0, tool: 'mask_pii', dropped_keys: ['kind', 'stage', 'pattern'], normalized: 'target doc(doc_id 없음) -> all' }]);
  const call = h.logs.find((l) => l.type === 'tool_call' && l.tool === 'mask_pii' && l.payload.dropped_keys);
  assert.deepEqual(call.payload.args, { target: 'all' });
  assert.deepEqual(call.payload.dropped_keys, ['kind', 'stage', 'pattern']);
  assert.equal(h.saves.length, 1);
});

test('F2: 문서를 불러오면 마스킹까지 끝나 mask_pii 없이 analyze_task 로 진행(관찰 문구에 "mask_pii 필요" 없음), 문서 PII 는 LLM 에 안 감', async () => {
  const h = harness([SEQ3, [{ tool: 'analyze_task', args: {} }, { tool: 'validate_schema', args: { kind: 'analysis' } }, { tool: 'save_artifact', args: { stage: 'analysis' } }]]);
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.equal(h.state.iteration, 2);
  const obs = h.logs.find((l) => l.type === 'observe' && l.tool === 'extract_document');
  assert.ok(!obs.summary.includes('mask_pii 필요'));
  assert.ok(obs.summary.includes('마스킹 완료'));
  assert.equal(obs.payload.masked, true);
  // 모의 저장본에 남은 값(규칙이 바뀐 경우 가정)이 불러올 때 다시 마스킹됨
  assert.deepEqual(obs.payload.findings.map((f) => f.type).sort(), ['email', 'phone']);
  const user = h.calls.find((c) => c.purpose === 'analyze_task').messages[0].content.text;
  assert.ok(!user.includes('010-0000-1234') && !user.includes('fake.user01'));
  assert.ok(user.includes('[전화번호]'));
  assert.equal(h.logs.filter((l) => l.type === 'tool_call' && l.tool === 'mask_pii').length, 1, '자동 입력 마스킹 1회뿐');
});

test('F2: 정리 뒤에도 남는 오류는 그대로 거부 — 필수 키 누락, 다른 단계 kind, 모르는 도구, 형식 오류', () => {
  // 정리 단계 단위
  assert.deepEqual(normalizeActions([{ tool: 'mask_pii', args: { target: 'input', stage: 'prd' } }]).actions, [{ tool: 'mask_pii', args: { target: 'input' } }]);
  assert.deepEqual(normalizeActions([{ tool: 'mask_pii', args: { target: 'doc', doc_id: DOC, kind: 'x' } }]).actions[0].args, { target: 'doc', doc_id: DOC });
  assert.deepEqual(normalizeActions([{ tool: 'nope', args: { a: 1 } }]).actions, [{ tool: 'nope', args: { a: 1 } }]);
  assert.deepEqual(normalizeActions([{ tool: 'analyze_task', args: {} }]).fixes, []);
});

test('F2: 정리해도 잘못된 plan 은 계속 invalid_args/invalid_tool (필수 키 없음·다른 단계 저장·도구 밖)', async () => {
  const bad = [
    [{ tool: 'mask_pii', args: { kind: 'analysis' } }],                 // target 없음 -> 필수 누락
    [{ tool: 'save_artifact', args: { stage: 'prd' } }],                // 다른 단계
    [{ tool: 'generate_prd', args: {} }],                               // analyze 단계 도구 아님
    SEQ3, SEQ6, SAVE,
  ];
  const h = harness(bad);
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval', '거부 3회 뒤 올바른 plan 3회로 6회 안에 끝남');
  assert.equal(h.state.iteration, 6);
  assert.equal(h.logs.filter((l) => l.type === 'tool_call' && ['save_artifact'].includes(l.tool) && l.payload.args.stage === 'prd').length, 0, '다른 단계 저장은 실행 안 함');
  const codes = h.logs.filter((l) => l.type === 'error' && l.payload.error_code !== 'max_iterations').map((l) => l.payload.error_code);
  assert.deepEqual(codes, ['invalid_args', 'invalid_args', 'invalid_tool']);
  // enum 밖 값(target 'everything')은 plan.json 형식 검사에서 걸려 같은 반복 안에서 재요청된다(requestJson) — 정리 대상 아님
});

test('F2: plan 응답 스키마의 args 키를 단계 도구 것으로 좁힌다(analyze·assess 에 pattern 없음, prd 에 target 없음)', () => {
  const props = (tools) => Object.keys(planResponseSchema(tools).properties.actions.items.properties.args.properties ?? {}).sort();
  const st = initState({}, { id: RUN, project_id: PROJ, stage: 'analyze', setting_id: null, provider: 'g', model: 'm' });
  st.docs = [{ doc_id: DOC }];
  assert.deepEqual(props(stageTools(st, TOOLS)), ['doc_id', 'kind', 'stage', 'target']);
  assert.deepEqual(props(['generate_prd', 'validate_schema', 'save_artifact']), ['kind', 'pattern', 'stage']);
  assert.deepEqual(props(['mask_pii', 'analyze_task', 'validate_schema', 'save_artifact']), ['doc_id', 'kind', 'stage', 'target']);
});
