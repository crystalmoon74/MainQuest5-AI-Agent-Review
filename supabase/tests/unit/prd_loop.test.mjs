// PRD 단계(prd) 루프 단위 테스트 (M3b-T33) — 실제 도구 + 모의 LLM. Gemini 호출 0회.
// 처리 시간(코드 쪽: 검사·가드레일·렌더링·검증)과 프롬프트 크기를 측정해 출력한다(120초 위험 판단 참고값).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runLoop, DEFAULT_LOOP_CONFIG, stageTools } from '../../functions/_shared/agent/loop.ts';
import { initState } from '../../functions/_shared/agent/state.ts';
import { TOOLS } from '../../functions/_shared/tools/index.ts';
import { createLogger } from '../../functions/_shared/agent/logger.ts';
import { isMaskedText } from '../../functions/_shared/pii/mask.ts';
import { validate } from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS } from '../../functions/_shared/prompts/index.gen.ts';
import { gradeAssessment } from '../../functions/_shared/rules/grading.ts';
import { fullPrd, fixtureOutput, approvedAnalysis } from './_m3b2_fixtures.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const evalCase = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));
const RUN = '11111111-1111-4111-8111-111111111111';
const PROJ = '22222222-2222-4222-8222-222222222222';

const plan = (actions, reason = '계획') => JSON.stringify({ reason, actions });
const ok = (obj, tokens = { input: 100, output: 50 }) => ({ ok: true, text: typeof obj === 'string' ? obj : JSON.stringify(obj), tokens });
const isPlan = (req) => req.purpose === 'plan';
const P_PRD = plan([{ tool: 'generate_prd', args: {} }, { tool: 'validate_schema', args: { kind: 'prd' } }, { tool: 'save_artifact', args: { stage: 'prd' } }]);

function assessmentB(extra = {}) {
  const p = gradeAssessment(fixtureOutput(evalCase(3).grading_fixture), '');
  assert.equal(p.grade, 'B');
  return { ...p, ...extra };
}

function harness({ script, assessment = assessmentB(), docNames = ['SOP.txt'], context } = {}) {
  let clock = 1_000_000;
  const calls = [];
  const logs = [];
  const saves = [];
  const deps = {
    now: () => clock,
    llm: async (req) => {
      calls.push(req);
      for (const m of req.messages) assert.ok(isMaskedText(m.content), 'LLM 에는 MaskedText 만');
      const r = await script(req, calls.length, calls);
      clock += 10;
      return { attempts: 1, latencyMs: 10, ...r };
    },
    tools: TOOLS,
    isCancelled: async () => false,
    persist: async () => true,
    log: createLogger(RUN, async (row) => { logs.push(row); return { ok: true }; }, () => {}),
    saveArtifact: async (stage, payload) => { saves.push({ stage, payload }); return { ok: true, artifact_id: '33333333-3333-4333-8333-333333333333', version: 1 }; },
  };
  const state = initState({}, { id: RUN, project_id: PROJ, stage: 'prd', setting_id: null, provider: 'gemini', model: 'gemini-2.5-flash-lite' });
  const c = evalCase(3);
  const raw = {
    task_name: c.task_name, problem: c.problem, goal: c.goal, answers: [],
    context: context ?? { analysis: approvedAnalysis(), analysis_version: 2, assessment, assessment_version: 3, doc_names: docNames },
  };
  const run = () => runLoop(state, raw, deps, DEFAULT_LOOP_CONFIG, clock);
  return { run, state, calls, logs, saves };
}
const prdCalls = (h) => h.calls.filter((c) => c.purpose === 'generate_prd');

test('정상: generate_prd(JSON 모드, 응답 스키마 없음) -> 검사 -> 저장 -> awaiting_approval, 15섹션·Markdown·based_on', async () => {
  const h = harness({ script: (req) => (isPlan(req) ? ok(P_PRD) : ok(fullPrd())) });
  const r = await h.run();
  assert.deepEqual(r, { status: 'awaiting_approval', error_code: null, error_message: null, audit_action: null });
  assert.equal(stageTools(h.state, TOOLS).join(','), 'generate_prd,validate_schema,save_artifact');
  const p = h.saves[0].payload;
  assert.equal(h.saves[0].stage, 'prd');
  assert.deepEqual(validate(SCHEMAS['prd.payload'], p).errors, []);
  assert.deepEqual(validate(SCHEMAS['generate_prd.output'], p.prd).errors, []);
  assert.equal(p.grade, 'B');
  assert.equal(p.prd_type, '사람 검토형 Agent PRD');
  assert.equal(p.pattern, 'generate_verify');
  assert.equal(p.sections.length, 15);
  assert.deepEqual(p.validation, { valid: true, missing: [], auto_filled: false, filled_keys: [] });
  assert.deepEqual(p.based_on, { analysis_version: 2, assessment_version: 3 });
  assert.match(p.prd_md, /## 9\. 권장 Agent 구성/);
  assert.equal(prdCalls(h).length, 1);
  const call = prdCalls(h)[0];
  assert.equal(call.jsonMode, true);
  assert.equal(call.responseSchema, undefined);
  assert.equal(call.schemaFallback, false);
  // Hard-stop 단위 역할 교정(가드레일): 판정서의 hard_stop 단위 이름이 role_split 에 있으면 사람 결정
  const rs = p.prd.role_split.find((x) => x.task.includes('승인'));
  assert.equal(rs.owner, 'Agent 준비 + 사람 결정');
});

test('프롬프트: 문서 이름만(본문 없음), 판정서는 assessment_keys 만이고 adjustment(조정 사유)는 넣지 않는다', async () => {
  const a = assessmentB({ adjustment: { from_grade: 'C', to_grade: 'B', reason: '조정사유비밀문장', score_changes: [], adjusted_at: '2026-12-15T00:00:00Z' } });
  const h = harness({ assessment: a, docNames: ['절차서<v1>.pdf', '규정.docx'], script: (req) => (isPlan(req) ? ok(P_PRD) : ok(fullPrd())) });
  await h.run();
  const call = prdCalls(h)[0];
  const user = call.messages[0].content.text;
  assert.ok(user.includes('참고문서 목록: 절차서＜v1＞.pdf, 규정.docx'));
  assert.ok(!user.includes('조정사유비밀문장'));
  assert.ok(!user.includes('"rule_log"') && !user.includes('"report_md"'));
  assert.ok(user.includes('"unit_grade"'));
  assert.ok(call.system.includes('PRD 전체를 출력한다'));
  const plans = h.calls.filter(isPlan);
  assert.ok(!plans.some((c) => c.messages[0].content.text.includes('조정사유비밀문장')));
});

test('누락 섹션 -> 보완 요청 1회(fill: 누락 키만) -> 병합 -> 누락 0, auto_filled·filled_keys 기록', async () => {
  const partial = fullPrd();
  delete partial.tools;
  partial.functional_requirements = partial.functional_requirements.slice(0, 1);
  const h = harness({
    script: (req, i, calls) => {
      if (isPlan(req)) return ok(P_PRD);
      const n = calls.filter((c) => c.purpose === 'generate_prd').length;
      if (n === 1) return ok(partial);
      return ok({ tools: fullPrd().tools, functional_requirements: fullPrd().functional_requirements, title: '덮어쓰면 안 됨' });
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.equal(prdCalls(h).length, 2);
  const fill = prdCalls(h)[1];
  assert.ok(fill.system.includes('보완 요청이다'));
  assert.ok(fill.system.includes('6. 기능 요구사항, 7. 도구·연동'));
  assert.ok(fill.system.includes('functional_requirements, tools'));
  const p = h.saves[0].payload;
  assert.deepEqual(p.validation, { valid: true, missing: [], auto_filled: true, filled_keys: ['functional_requirements', 'tools'] });
  assert.equal(p.prd.title, '협력사 대금 지급 검토 Agent PRD');
  assert.ok(p.rule_log.some((l) => l.code === 'fill_requested') && p.rule_log.some((l) => l.code === 'fill_merged'));
});

test('보완 뒤에도 남은 누락은 실패가 아니라 validation.missing·[누락] 표시로 승인 대기(PRD-03), TBD 로 채우지 않음', async () => {
  const partial = fullPrd();
  delete partial.architecture;
  const h = harness({
    script: (req, i, calls) => {
      if (isPlan(req)) return ok(P_PRD);
      const n = calls.filter((c) => c.purpose === 'generate_prd').length;
      return n === 1 ? ok(partial) : ok({}); // 형식은 맞지만 아무 키도 채우지 않은 보완 응답
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  const p = h.saves[0].payload;
  assert.equal(p.validation.valid, false);
  assert.equal(p.validation.auto_filled, true);
  assert.deepEqual(p.validation.missing.map((m) => m.path), ['architecture.structure', 'architecture.pattern', 'architecture.pattern_rationale', 'architecture.agents', 'architecture.data_flow']);
  assert.deepEqual(p.validation.filled_keys, ['architecture']);
  assert.equal(p.sections[8].present, false);
  assert.equal(p.pattern, null);
  assert.match(p.prd_md, /## 9\. 권장 Agent 구성\n\n> \[누락\]/);
  assert.equal(p.prd.architecture, undefined, '빈 섹션을 TBD 로 만들지 않음');
  assert.ok(p.rule_log.some((l) => l.code === 'fill_merged' && l.content === '병합할 값 없음'));
});

test('보완 호출 실패(provider_error)는 fill_failed 로 기록하고 남은 누락과 함께 저장', async () => {
  const partial = fullPrd();
  delete partial.risks;
  const h = harness({
    script: (req, i, calls) => {
      if (isPlan(req)) return ok(P_PRD);
      const n = calls.filter((c) => c.purpose === 'generate_prd').length;
      return n === 1 ? ok(partial) : { ok: false, errorCode: 'provider_error', httpStatus: 503 };
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  const p = h.saves[0].payload;
  assert.deepEqual(p.validation.missing.map((m) => m.key), ['risks']);
  const f = p.rule_log.find((l) => l.code === 'fill_failed');
  assert.ok(f && f.content.includes('provider_error') && f.content.includes('503'));
});

test('보완 응답이 형식 검사를 2회 통과하지 못하면 fill_failed(invalid_output) + 남은 누락, run 은 승인 대기', async () => {
  const partial = fullPrd();
  delete partial.architecture;
  const badArch = { architecture: { structure: '단일', pattern: 'pipeline', pattern_rationale: '', agents: [], data_flow: '', model: '', framework: '', memory_state: '', rationale: '' } };
  const h = harness({
    script: (req, i, calls) => {
      if (isPlan(req)) return ok(P_PRD);
      return calls.filter((c) => c.purpose === 'generate_prd').length === 1 ? ok(partial) : ok(badArch);
    },
  });
  const r = await h.run();
  assert.equal(r.status, 'awaiting_approval');
  assert.equal(prdCalls(h).length, 3, 'full 1 + fill 1 + fill 재요청 1');
  const p = h.saves[0].payload;
  assert.ok(p.rule_log.some((l) => l.code === 'fill_failed' && l.content.startsWith('invalid_output')));
  assert.equal(p.validation.missing.length, 5);
});

test('형식 실패 2회 -> failed(invalid_output). ```json 울타리 응답은 통과', async () => {
  const h = harness({ script: (req) => (isPlan(req) ? ok(P_PRD) : ok({ title: '키 부족' })) });
  const r = await h.run();
  assert.equal(r.error_code, 'invalid_output');
  assert.equal(prdCalls(h).length, 2);

  const h2 = harness({ script: (req) => (isPlan(req) ? ok(P_PRD) : ok('```json\n' + JSON.stringify(fullPrd()) + '\n```')) });
  assert.equal((await h2.run()).status, 'awaiting_approval');
});

test('승인된 판정이 D 면 grade_not_eligible(치명), 판정서가 없으면 stage_locked', async () => {
  const d = gradeAssessment(fixtureOutput(evalCase(2).grading_fixture), '');
  const h = harness({ assessment: d, script: (req) => (isPlan(req) ? ok(P_PRD) : ok(fullPrd())) });
  const r = await h.run();
  assert.equal(r.status, 'failed');
  assert.equal(r.error_code, 'grade_not_eligible');
  assert.equal(prdCalls(h).length, 0);

  const h2 = harness({ context: { analysis: approvedAnalysis(), analysis_version: 1 }, script: (req) => (isPlan(req) ? ok(P_PRD) : ok(fullPrd())) });
  const r2 = await h2.run();
  assert.equal(r2.error_code, 'stage_locked');
});

test('validate_schema(kind=prd): sections 순서가 바뀐 payload 는 거부', async () => {
  const { validateSchemaTool } = await import('../../functions/_shared/tools/validate_schema.ts');
  const h = harness({ script: (req) => (isPlan(req) ? ok(P_PRD) : ok(fullPrd())) });
  await h.run();
  const payload = structuredClone(h.saves[0].payload);
  [payload.sections[0], payload.sections[1]] = [payload.sections[1], payload.sections[0]];
  const st = initState({}, { id: RUN, project_id: PROJ, stage: 'prd', setting_id: null, provider: 'g', model: 'm' });
  st.draft = { kind: 'prd', status: 'draft', payload, validated_hash: null, errors: [] };
  const res = await validateSchemaTool({ kind: 'prd' }, { state: st, iteration: 1, raw: {}, llm: null, saveArtifact: null, now: () => 0 });
  assert.equal(res.ok, false);
  assert.equal(res.error_code, 'schema_invalid');
  assert.equal(res.observe.valid, false);
  assert.ok(res.observe.errors.some((e) => e.path === '/sections'));
});

test('측정: 큰 PRD(FR 12개·긴 문장) 코드 처리 시간과 프롬프트 크기 — 120초 위험 참고값', async () => {
  const big = fullPrd();
  big.functional_requirements = Array.from({ length: 12 }, (_, i) => ({
    id: `FR-${String(i + 1).padStart(2, '0')}`, title: `요구 ${i}`, description: '설명 '.repeat(80), acceptance_criteria: ['기준 '.repeat(30), '기준2'], priority: 'Must', source: 'AI 제안',
  }));
  const text = JSON.stringify(big);
  const h = harness({ script: (req) => (isPlan(req) ? ok(P_PRD) : ok(text)) });
  const t0 = performance.now();
  const r = await h.run();
  const ms = Math.round(performance.now() - t0);
  assert.equal(r.status, 'awaiting_approval');
  const call = prdCalls(h)[0];
  const promptChars = call.system.length + call.messages[0].content.text.length;
  const obs = h.logs.find((l) => l.type === 'observe' && l.tool === 'generate_prd').payload;
  console.log(`[측정] PRD 단계 코드 처리(모의 LLM 포함 루프 전체) ${ms}ms, 응답 JSON ${text.length}자, 프롬프트 ${promptChars}자, payload ${obs.payload_bytes}바이트, prd_md ${obs.prd_md_chars}자`);
  assert.ok(ms < 5000);
});
