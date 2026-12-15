// 루프 제어기 단위 테스트 — 실제 도구 4종 + 모의 LLM(게이트웨이 자리) + 메모리 DB. Gemini 호출 0회.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runLoop, DEFAULT_LOOP_CONFIG } from '../../functions/_shared/agent/loop.ts';
import { initState } from '../../functions/_shared/agent/state.ts';
import { TOOLS } from '../../functions/_shared/tools/index.ts';
import { createLogger } from '../../functions/_shared/agent/logger.ts';
import { isMaskedText } from '../../functions/_shared/pii/mask.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CASE4 = JSON.parse(readFileSync(`${ROOT}eval/cases/case-04.json`, 'utf8'));
const RUN = '11111111-1111-4111-8111-111111111111';
const PROJ = '22222222-2222-4222-8222-222222222222';

const claim = (content, tag = '추정', evidence = '') => ({ content, tag, evidence, source_doc: '' });
function analysisOut(extra = {}) {
  return {
    summary: '퇴사자 계정 회수 업무', task_purpose: claim('계정 회수'),
    as_is: [{ order: 1, step: '메일 수신', tag: '확인', evidence: '인사팀이 퇴사 확정 메일을 보내면', source_doc: '' },
            { order: 2, step: '계정 비활성화', tag: '확인', evidence: '원문에 없는 문장', source_doc: '없는문서.pdf' }],
    problems: [claim('누락')], goals: [claim('자동화')], expected_effects: [], reference_findings: [],
    confirmed_categories: ['업무 처리 빈도'],
    questions: [
      { id: 'q3', category: '예외 처리', question: '예외 처리는 어떻게 하나요?', reason: 'r' },
      { id: 'q4', category: '예외 처리', question: '예외 처리는 어떻게 하나요', reason: 'r' },
    ],
    unconfirmed: [], analysis_basis: '입력 기준', ...extra,
  };
}
const plan = (actions, reason = '계획') => JSON.stringify({ reason, actions });
const P_WORK = plan([{ tool: 'analyze_task', args: {} }, { tool: 'validate_schema', args: { kind: 'analysis' } }, { tool: 'save_artifact', args: { stage: 'analysis' } }]);

function harness({ script, config = {}, cancelAt = Infinity, persistAlive = true, saveResult } = {}) {
  let clock = 1_000_000;
  const calls = [];
  const logs = [];
  const saves = [];
  let persisted = 0;
  let cancelChecks = 0;
  const deps = {
    now: () => clock,
    llm: async (req) => {
      calls.push(req);
      for (const m of req.messages) assert.ok(isMaskedText(m.content), 'LLM 에는 MaskedText 만');
      const r = await script(req, calls.length, { advance: (ms) => { clock += ms; } });
      clock += 10;
      return { attempts: 1, latencyMs: 10, ...r };
    },
    tools: TOOLS,
    isCancelled: async () => ++cancelChecks >= cancelAt,
    persist: async () => { persisted++; return persistAlive; },
    log: createLogger(RUN, async (row) => { logs.push(row); return { ok: true }; }, () => {}),
    saveArtifact: async (stage, payload) => { saves.push({ stage, payload }); return saveResult ?? { ok: true, artifact_id: '33333333-3333-4333-8333-333333333333', version: 2 }; },
  };
  const state = initState({ iteration: 0, inputs: {}, artifacts: { analysis: null }, tool_history: [], errors: [] },
    { id: RUN, project_id: PROJ, stage: 'analyze', setting_id: null, provider: 'gemini', model: 'gemini-2.5-flash-lite' });
  const raw = { task_name: CASE4.task_name, problem: CASE4.problem, goal: CASE4.goal, answers: [] };
  const run = () => runLoop(state, raw, deps, { ...DEFAULT_LOOP_CONFIG, ...config }, clock);
  return { run, state, calls, logs, saves, get persisted() { return persisted; } };
}
const ok = (obj, tokens = { input: 100, output: 50 }) => ({ ok: true, text: typeof obj === 'string' ? obj : JSON.stringify(obj), tokens });
const isPlan = (req) => req.purpose === 'plan';

test('정상: 자동 마스킹 -> plan(분석·검사·저장) -> awaiting_approval, 원문 PII 는 LLM·로그·state 어디에도 없음', async () => {
  const h = harness({ script: (req) => (isPlan(req) ? ok(P_WORK) : ok(analysisOut())) });
  const r = await h.run();
  assert.deepEqual(r, { status: 'awaiting_approval', error_code: null, error_message: null, audit_action: null });
  assert.equal(h.saves.length, 1);
  const p = h.saves[0].payload;
  assert.deepEqual(p.tags, { confirmed: 1, estimated: 4, unconfirmed: 0 });          // 코드 집계
  assert.equal(p.as_is[1].tag, '추정');                                               // 인용 없는 '확인' 강등
  assert.equal(p.as_is[1].source_doc, '');                                            // 제출 안 된 문서 이름 제거
  assert.deepEqual(p.questions.map((q) => q.id), ['q1']);                              // 중복 제거 + 재번호
  assert.equal(h.state.inputs.masked, true);
  assert.deepEqual(h.state.inputs.findings, CASE4.pii.expected_findings);
  const types = h.logs.map((l) => `${l.type}:${l.tool ?? '-'}`);
  assert.deepEqual(types, ['tool_call:mask_pii', 'observe:mask_pii', 'plan:-',
    'tool_call:analyze_task', 'observe:analyze_task', 'tool_call:validate_schema', 'observe:validate_schema',
    'tool_call:save_artifact', 'observe:save_artifact']);
  const everything = JSON.stringify({ calls: h.calls.map((c) => [c.system, c.messages.map((m) => m.content.text)]), logs: h.logs, state: h.state, saves: h.saves });
  for (const probe of CASE4.pii.leak_probes) assert.ok(!everything.includes(probe), `leak ${probe}`);
  assert.ok(h.calls[1].messages[0].content.text.includes('[주민번호]'));
  assert.equal(h.state.tokens.input, 200);
  assert.ok(h.persisted >= 2);
});

test('종료 1 max_iterations: 저장(save_artifact)을 고르지 않는 plan 이 6회 계속되면 failed(max_iterations) + 최종 error 로그', async () => {
  let n = 0;
  const h = harness({ script: (req) => isPlan(req)
    ? ok(plan([{ tool: 'analyze_task', args: {} }, { tool: 'validate_schema', args: { kind: 'analysis' } }]))
    : ok(analysisOut({ summary: `요약 ${++n}` })) });
  const r = await h.run();
  assert.equal(r.status, 'failed');
  assert.equal(r.error_code, 'max_iterations');
  assert.equal(h.state.iteration, 6);
  assert.equal(h.calls.filter(isPlan).length, 6);
  const last = h.logs.at(-1);
  assert.equal(last.type, 'error');
  assert.equal(last.payload.error_code, 'max_iterations');
  assert.equal(last.payload.final, true);
  assert.ok(h.state.draft && h.state.draft.payload, '부분 결과(초안) 보존');
});

test('종료 2 loop_stall: 같은 도구+같은 인자 연속 -> failed(loop_stall), 두 번째는 실행 안 함', async () => {
  const h = harness({ script: (req, i) => isPlan(req)
    ? ok(plan([{ tool: 'validate_schema', args: { kind: 'analysis' } }]))
    : ok(analysisOut()) });
  const r = await h.run();
  assert.equal(r.error_code, 'loop_stall');
  assert.equal(h.logs.filter((l) => l.type === 'tool_call' && l.tool === 'validate_schema').length, 1);
  assert.ok(h.logs.some((l) => l.type === 'error' && l.payload.error_code === 'loop_stall'));
});

test('반복 0 자동 마스킹 뒤 plan 이 mask_pii(input)를 다시 골라도 정체가 아니다(반복 1 부터만 비교)', async () => {
  let p = 0;
  const h = harness({ script: (req) => {
    if (!isPlan(req)) return ok(analysisOut());
    p++;
    return ok(p === 1 ? plan([{ tool: 'mask_pii', args: { target: 'input' } }, { tool: 'analyze_task', args: {} }]) :
      plan([{ tool: 'validate_schema', args: { kind: 'analysis' } }, { tool: 'save_artifact', args: { stage: 'analysis' } }]));
  } });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
});

test('종료 3 timeout: 120초가 지나면 다음 plan 전에 failed(timeout)', async () => {
  const h = harness({ script: (req, i, c) => {
    c.advance(70_000);
    return isPlan(req) ? ok(plan([{ tool: 'analyze_task', args: {} }])) : ok(analysisOut());
  } });
  const r = await h.run();
  assert.equal(r.error_code, 'timeout');
  assert.ok(h.calls.length <= 2);
});

test('종료 4 token_budget: 누적 토큰이 예산(80,000)을 넘으면 failed(token_budget), 초안 보존', async () => {
  const h = harness({ script: (req) => isPlan(req)
    ? ok(plan([{ tool: 'analyze_task', args: {} }, { tool: 'validate_schema', args: { kind: 'analysis' } }]), { input: 1000, output: 100 })
    : ok(analysisOut(), { input: 70_000, output: 15_000 }) });
  const r = await h.run();
  assert.equal(r.error_code, 'token_budget');
  assert.equal(h.logs.filter((l) => l.type === 'tool_call' && l.tool === 'validate_schema').length, 0, '예산 초과 뒤 다음 도구 실행 안 함');
  assert.ok(h.state.draft.payload);
  assert.equal(h.saves.length, 0);
});

test('종료 5 cancel: 취소 요청이 보이면 다음 행동 전에 cancelled', async () => {
  const h = harness({ cancelAt: 3, script: (req) => isPlan(req) ? ok(P_WORK) : ok(analysisOut()) });
  const r = await h.run();
  assert.equal(r.status, 'cancelled');
  assert.equal(r.error_code, 'cancelled');
  assert.equal(h.saves.length, 0);
});

test('종료 6 정상(검증 통과 결과 저장) = awaiting_approval 은 첫 테스트. 저장 RPC 거부(stale_input)는 치명적 실패', async () => {
  const h = harness({ saveResult: { ok: false, code: 'stale_input', db_code: '55000' },
    script: (req) => isPlan(req) ? ok(P_WORK) : ok(analysisOut()) });
  const r = await h.run();
  assert.equal(r.error_code, 'stale_input');
  assert.equal(r.status, 'failed');
});

test('저장 RPC 42501 -> forbidden + 감사(run.permission_denied), 재시도 없음', async () => {
  const h = harness({ saveResult: { ok: false, code: 'permission denied', db_code: '42501' },
    script: (req) => isPlan(req) ? ok(P_WORK) : ok(analysisOut()) });
  const r = await h.run();
  assert.deepEqual([r.error_code, r.audit_action], ['forbidden', 'run.permission_denied']);
  assert.equal(h.saves.length, 1);
});

test('invalid_tool: 단계 밖 도구(generate_prd)는 실행하지 않고 오류 기록 후 다음 반복', async () => {
  let p = 0;
  const h = harness({ script: (req) => {
    if (!isPlan(req)) return ok(analysisOut());
    p++;
    return ok(p === 1 ? plan([{ tool: 'analyze_task', args: {} }, { tool: 'generate_prd', args: {} }]) : P_WORK);
  } });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  const err = h.logs.find((l) => l.type === 'error' && l.payload.error_code === 'invalid_tool');
  assert.ok(err);
  assert.equal(h.logs.filter((l) => l.type === 'tool_call' && l.tool === 'generate_prd').length, 0);
  assert.equal(h.logs.filter((l) => l.type === 'tool_call' && l.tool === 'analyze_task').length, 1, '거부된 묶음은 앞 도구도 실행 안 함');
});

test('invalid_args: kind 가 다른 단계 산출물이면 거부(인젝션으로 다른 단계 저장 유도)', async () => {
  let p = 0;
  const h = harness({ script: (req) => {
    if (!isPlan(req)) return ok(analysisOut());
    p++;
    return ok(p === 1 ? plan([{ tool: 'save_artifact', args: { stage: 'prd' } }]) : P_WORK);
  } });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.ok(h.logs.some((l) => l.type === 'error' && l.payload.error_code === 'invalid_args'));
});

test('JSON 2회 실패: plan 이 형식 위반 -> 오류 넣어 1회 재요청 -> 또 실패 -> failed(invalid_output), 원문은 마스킹해 로그', async () => {
  const h = harness({ script: (req) => isPlan(req) ? ok('계획: 전화 010-0000-1234 로 연락 {not json') : ok(analysisOut()) });
  const r = await h.run();
  assert.equal(r.error_code, 'invalid_output');
  assert.equal(h.calls.length, 2);
  const second = h.calls[1].messages;
  assert.deepEqual(second.map((m) => m.role), ['user', 'model', 'user']);
  assert.match(second[2].content.text, /형식 규칙에 맞지 않습니다/);
  const err = h.logs.find((l) => l.type === 'error' && l.payload.error_code === 'invalid_output' && 'raw' in l.payload);
  assert.ok(err.payload.raw.includes('[전화번호]') && !err.payload.raw.includes('010-0000-1234'));
});

test('JSON 1회 실패 후 재요청 성공이면 계속 진행', async () => {
  let p = 0;
  const h = harness({ script: (req) => {
    if (!isPlan(req)) return ok(analysisOut());
    p++;
    return ok(p === 1 ? '```json\n{"reason":"r","actions":[]}\n```' : P_WORK);
  } });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.equal(h.logs.find((l) => l.type === 'plan').payload.reasked, true);
});

test('analyze_task 출력 스키마 위반 2회 -> 치명적 invalid_output', async () => {
  const h = harness({ script: (req) => isPlan(req) ? ok(P_WORK) : ok({ summary: 'x', grade: 'A' }) });
  const r = await h.run();
  assert.equal(r.error_code, 'invalid_output');
  assert.equal(h.calls.filter((c) => c.purpose === 'analyze_task').length, 2);
});

test('LLM 실패(model_not_found, 게이트웨이가 재시도 후 돌려줌) -> failed(model_not_found), 문구 포함', async () => {
  const h = harness({ script: () => ({ ok: false, errorCode: 'model_not_found', httpStatus: 404, attempts: 4 }) });
  const r = await h.run();
  assert.equal(r.error_code, 'model_not_found');
  assert.match(r.error_message, /3회 재시도/);
  assert.equal(h.logs.at(-1).payload.final, true);
});

test('save 는 validate 통과 기록 없이는 거부(not_validated, 비치명) -> 다음 반복에서 검사 후 저장', async () => {
  let p = 0;
  const h = harness({ script: (req) => {
    if (!isPlan(req)) return ok(analysisOut());
    p++;
    if (p === 1) return ok(plan([{ tool: 'analyze_task', args: {} }, { tool: 'save_artifact', args: { stage: 'analysis' } }]));
    return ok(plan([{ tool: 'validate_schema', args: { kind: 'analysis' } }, { tool: 'save_artifact', args: { stage: 'analysis' } }]));
  } });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.ok(h.logs.some((l) => l.type === 'observe' && l.payload.error_code === 'not_validated'));
  assert.equal(h.saves.length, 1);
});

test('외부에서 run 이 끝남(persist false) -> gone, 최종 로그·finish 없이 종료', async () => {
  const h = harness({ persistAlive: false, script: (req) => isPlan(req) ? ok(P_WORK) : ok(analysisOut()) });
  const r = await h.run();
  assert.equal(r.gone, true);
});
