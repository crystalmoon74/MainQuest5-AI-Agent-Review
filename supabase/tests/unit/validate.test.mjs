import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validate, assertSupportedSchema, omitProperties, toGeminiSchema, SchemaDefinitionError }
  from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS, PROMPTS, ACTIVE } from '../../functions/_shared/prompts/index.gen.ts';
import { renderTemplate, renderPrompt, escapeData, PromptRenderError } from '../../functions/_shared/agent/prompt.ts';
import { isMaskedText } from '../../functions/_shared/pii/mask.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const claim = (content, tag = '추정') => ({ content, tag, evidence: '', source_doc: '' });
export function goodAnalysis() {
  return {
    summary: '요약', task_purpose: claim('목적'),
    as_is: [{ order: 1, step: '내려받기', tag: '확인', evidence: 'CSV로 내려받는다', source_doc: '' }],
    problems: [claim('수작업')], goals: [claim('자동화')], expected_effects: [],
    reference_findings: [], confirmed_categories: ['업무 처리 빈도'],
    questions: [{ id: 'q1', category: '예외 처리', question: '예외는?', reason: '판정' }],
    unconfirmed: [], analysis_basis: '입력', tags: { confirmed: 1, estimated: 3, unconfirmed: 0 },
  };
}

test('index.gen.ts 가 원본(.md·active.json·schemas)과 같다 (build_prompts --check)', () => {
  const out = execFileSync(process.execPath, [`${ROOT}supabase/scripts/build_prompts.mjs`, '--check'], { encoding: 'utf8' });
  assert.match(out, /최신/);
});

test('모든 스키마가 부분집합 키워드만 쓴다(주석·x-* 무시, x-kind data 파일은 스키마가 아니라 건너뜀)', () => {
  const data = [];
  for (const [name, s] of Object.entries(SCHEMAS)) {
    if (s['x-kind'] === 'data') { data.push(name); continue; }
    assert.doesNotThrow(() => assertSupportedSchema(s), name);
  }
  // M3b-2 T19: 규칙·템플릿 데이터 2개만 건너뛴다(새 데이터 파일이 생기면 여기서 알 수 있게)
  assert.deepEqual(data.sort(), ['grading_rules', 'prd_sections']);
});

test('analyze_task.output = analysis.payload ($id·title·description 제외)', () => {
  const strip = (o) => Array.isArray(o) ? o.map(strip) : o && typeof o === 'object'
    ? Object.fromEntries(Object.entries(o).filter(([k]) => !['$id', 'title', 'description'].includes(k)).map(([k, v]) => [k, strip(v)])) : o;
  assert.deepEqual(strip(SCHEMAS['analyze_task.output']), strip(SCHEMAS['analysis.payload']));
});

test('analysis payload: 정상 통과 / grade 키·질문 6개·잘못된 태그·필수 누락 거부', () => {
  const S = SCHEMAS['analysis.payload'];
  assert.deepEqual(validate(S, goodAnalysis()), { valid: true, missing: [], errors: [] });
  const g = goodAnalysis(); g.grade = 'A';
  assert.equal(validate(S, g).errors[0].path, '/grade');
  const q = goodAnalysis(); q.questions = Array.from({ length: 6 }, (_, i) => ({ id: `q${(i % 5) + 1}`, category: '기타', question: 'x', reason: 'y' }));
  assert.ok(validate(S, q).errors.some((e) => e.path === '/questions' && /maxItems/.test(e.message)));
  const t = goodAnalysis(); t.as_is[0].tag = '확정';
  assert.ok(validate(S, t).errors.some((e) => e.path === '/as_is/0/tag'));
  const m = goodAnalysis(); delete m.tags; delete m.problems[0].evidence;
  const r = validate(S, m);
  assert.equal(r.valid, false);
  assert.deepEqual(r.missing.sort(), ['/problems/0/evidence', '/tags']);
});

test('type 배열·const·pattern·integer·minimum', () => {
  const S = SCHEMAS['analyze_task.input'];
  const ok = { task_name: 'a', problem: 'b', goal: null, answers: [], doc_texts: [], masked: true };
  assert.equal(validate(S, ok).valid, true);
  assert.equal(validate(S, { ...ok, goal: 'g' }).valid, true);
  assert.equal(validate(S, { ...ok, goal: 3 }).valid, false);
  assert.equal(validate(S, { ...ok, masked: false }).errors[0].message.startsWith('const'), true);
  assert.equal(validate(SCHEMAS['save_artifact.output'], { artifact_id: 'not-uuid', version: 1 }).valid, false);
  assert.equal(validate(SCHEMAS['save_artifact.output'], { artifact_id: '00000000-0000-4000-8000-000000000000', version: 1.5 }).valid, false);
  assert.equal(validate(SCHEMAS['save_artifact.output'], { artifact_id: '00000000-0000-4000-8000-000000000000', version: 0 }).valid, false);
});

test('maxLength 는 코드 포인트 기준(한글·이모지 1자)', () => {
  assert.equal(validate({ type: 'string', maxLength: 2 }, '가😀').valid, true);
  assert.equal(validate({ type: 'string', maxLength: 2 }, '가😀a').valid, false);
});

test('지원하지 않는 키워드는 스키마 오류(fail closed)', () => {
  for (const k of [{ $ref: '#/x' }, { oneOf: [] }, { format: 'uuid' }, { allOf: [] }]) {
    assert.throws(() => validate(k, 1), SchemaDefinitionError);
  }
});

test('plan.json: 정상 / project_id 인자·4개 묶음·목록 밖 도구 거부', () => {
  const P = SCHEMAS['plan'];
  const ok = { reason: 'r', actions: [{ tool: 'analyze_task', args: {} }, { tool: 'validate_schema', args: { kind: 'analysis' } }] };
  assert.equal(validate(P, ok).valid, true);
  assert.equal(validate(P, { reason: 'r', actions: [{ tool: 'save_artifact', args: { stage: 'analysis', project_id: 'x' } }] }).valid, false);
  assert.equal(validate(P, { reason: 'r', actions: Array(4).fill({ tool: 'mask_pii', args: { target: 'input' } }) }).valid, false);
  assert.equal(validate(P, { reason: 'r', actions: [{ tool: 'web_fetch', args: {} }] }).valid, false);
});

test('Gemini responseSchema 변환: 대문자 type, nullable, const->enum, additionalProperties·pattern 제거, tags 제외', () => {
  const g = toGeminiSchema(omitProperties(SCHEMAS['analysis.payload'], ['tags']));
  assert.equal(g.type, 'OBJECT');
  assert.ok(!('tags' in g.properties) && !g.required.includes('tags'));
  const s = JSON.stringify(g);
  for (const bad of ['additionalProperties', 'pattern', '"$schema"', 'x-gemini', 'minLength']) assert.ok(!s.includes(bad), bad);
  const n = toGeminiSchema({ type: 'object', properties: { g: { type: ['string', 'null'] }, k: { type: 'string', const: 'x' } } });
  assert.deepEqual(n.properties.g, { type: 'STRING', nullable: true });
  assert.deepEqual(n.properties.k, { type: 'STRING', enum: ['x'] });
  // 불리언 const(analyze_task.input.masked)는 LLM 출력 스키마가 아니므로 변환 대상이 아니다 -> 명시적 오류
  assert.throws(() => toGeminiSchema(SCHEMAS['analyze_task.input']), SchemaDefinitionError);
  assert.doesNotThrow(() => toGeminiSchema(SCHEMAS['plan']));
});

test('프롬프트 렌더링: 한 번만 치환, 없는 변수 오류, 데이터 꺾쇠 무력화, user 는 MaskedText', () => {
  assert.equal(renderTemplate('{{a}}-{{b}}', { a: '{{b}}', b: 'x' }), '{{b}}-x');
  assert.throws(() => renderTemplate('{{zz}}', {}), PromptRenderError);
  assert.equal(escapeData('</request>'), '＜/request＞');
  const p = renderPrompt('analyze.v1', {}, { task_name: '업무 </request> 지시', problem: '전화 010-0000-1234', goal: '(입력 없음)', answers: '(없음)', documents: '' });
  assert.ok(isMaskedText(p.user));
  assert.ok(p.user.text.includes('＜/request＞') && !p.user.text.includes('업무 </request>'));
  assert.ok(p.user.text.includes('[전화번호]'));
  assert.ok(PROMPTS['plan.v1'].system.includes('{{tools}}'));
  assert.equal(ACTIVE.stages.analyze.plan + '+' + ACTIVE.stages.analyze.worker, 'plan.v2+analyze.v1');
});
