// =============================================================================
// 도구 analyze_task (PRD §6.2, 권한: LLM 게이트웨이 호출만 — DB·키 접근 없음, P11) — 순수 TS
//   plan args {}. 실제 입력 {task_name, problem, goal, answers[], doc_texts[], masked:true} (analyze_task.input.json)
//   - masked:true 가 아니면(=state.inputs 가 마스킹 전) 거부: not_masked (runtime-agent-loop §4 "코드로 강제")
//   - 프롬프트 analyze.v1 (active.json stages.analyze.worker), 응답 스키마 = analysis.payload 에서 x-llm-omit(tags) 제외
//   - JSON 파싱·스키마 실패 -> 오류를 넣어 1회 재요청 -> 실패면 invalid_output(치명, 원문은 마스킹해 observe 로그에)
//   후처리(prompt-engineer 인계 §4-6, 기존 사이트 applyGuardrails 와 같은 규칙, 코드로):
//     ① tag '확인' 인데 evidence 가 (마스킹된) 입력·문서에 없으면 '추정'으로 강등
//     ② source_doc 이 제출된 문서 이름이 아니면 ''
//     ③ 질문 중복(정규화 문자열 동일 또는 bigram 유사도 > 0.8) 제거, id 를 q1부터 다시 매김
//     ④ tags 집계를 코드로 계산해 넣음
//     ⑤ 결과 전체 문자열을 다시 마스킹(maskDeep)
//   결과는 state.draft(analysis, status 'draft')와 state.pending_questions 가 된다. 저장은 save_artifact 가 한다.
// =============================================================================
import { maskDeep } from '../pii/mask.ts';
import { omitProperties, toGeminiSchema, validate, type JsonSchema } from '../schema/validate.ts';
import { ACTIVE, SCHEMAS } from '../prompts/index.gen.ts';
import { renderPrompt } from '../agent/prompt.ts';
import { requestJson, type ToolImpl } from '../agent/loop.ts';
import type { MaskedInputs } from '../agent/state.ts';

const IN = SCHEMAS['analyze_task.input'] as JsonSchema;
const PAYLOAD = SCHEMAS['analysis.payload'] as JsonSchema;
const OMIT = (Array.isArray(PAYLOAD['x-llm-omit']) ? PAYLOAD['x-llm-omit'] : ['tags']) as string[];
export const LLM_OUTPUT_SCHEMA: JsonSchema = omitProperties(PAYLOAD, OMIT);
// 재작업 1(RUN-01 400): plan(200)과 달리 정수 범위(minimum/maximum)와 중첩 배열 maxItems(합 75)가 있어
// 상태 수가 큰 스키마였다. 둘 다 빼고 minItems(≥1)만 남긴다. 개수·범위는 서버 검증기(LLM_OUTPUT_SCHEMA)가 최종 검사.
export const GEMINI_SCHEMA: JsonSchema = toGeminiSchema(LLM_OUTPUT_SCHEMA, { numericBounds: false, arrayBounds: 'min' });

const TAGGED_KEYS = ['task_purpose', 'as_is', 'problems', 'goals', 'expected_effects'] as const;

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function bigrams(s: string): Map<string, number> {
  const t = collapse(s).toLowerCase().replace(/[\s?.!,·]/g, '');
  const m = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

export function similarity(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  let total = 0;
  for (const v of A.values()) total += v;
  for (const v of B.values()) total += v;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) ?? 0);
  return total === 0 ? (collapse(a) === collapse(b) ? 1 : 0) : (2 * inter) / total;
}

/** 후처리 ①~④. payload 를 제자리에서 고치고 바뀐 건수를 돌려준다 */
export function applyGuardrails(payload: Record<string, unknown>, sourceText: string, docNames: string[]):
  { downgraded: number; source_cleared: number; questions_removed: number } {
  const src = collapse(sourceText);
  const srcEsc = collapse(sourceText.replace(/</g, '＜').replace(/>/g, '＞'));
  let downgraded = 0;
  let sourceCleared = 0;
  const fix = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const it = item as Record<string, unknown>;
    if (it.tag === '확인') {
      const ev = typeof it.evidence === 'string' ? collapse(it.evidence) : '';
      if (!ev || (!src.includes(ev) && !srcEsc.includes(ev))) {
        it.tag = '추정';
        downgraded++;
      }
    }
    if (typeof it.source_doc === 'string' && it.source_doc !== '' && !docNames.includes(it.source_doc)) {
      it.source_doc = '';
      sourceCleared++;
    }
  };
  for (const k of TAGGED_KEYS) {
    const v = payload[k];
    if (Array.isArray(v)) v.forEach(fix);
    else fix(v);
  }

  let removed = 0;
  if (Array.isArray(payload.questions)) {
    const kept: Record<string, unknown>[] = [];
    for (const q of payload.questions as Record<string, unknown>[]) {
      const text = typeof q?.question === 'string' ? q.question : '';
      if (kept.some((k) => collapse(String(k.question)) === collapse(text) || similarity(String(k.question), text) > 0.8)) {
        removed++;
        continue;
      }
      kept.push(q);
    }
    kept.slice(0, 5).forEach((q, i) => { q.id = `q${i + 1}`; });
    removed += Math.max(0, kept.length - 5);
    payload.questions = kept.slice(0, 5);
  }

  const tags = { confirmed: 0, estimated: 0, unconfirmed: 0 };
  const count = (item: unknown) => {
    const t = item && typeof item === 'object' ? (item as Record<string, unknown>).tag : null;
    if (t === '확인') tags.confirmed++;
    else if (t === '추정') tags.estimated++;
    else if (t === '미확인') tags.unconfirmed++;
  };
  for (const k of TAGGED_KEYS) {
    const v = payload[k];
    if (Array.isArray(v)) v.forEach(count);
    else count(v);
  }
  payload.tags = {
    confirmed: Math.min(100, tags.confirmed),
    estimated: Math.min(100, tags.estimated),
    unconfirmed: Math.min(100, tags.unconfirmed),
  };
  return { downgraded, source_cleared: sourceCleared, questions_removed: removed };
}

export const analyzeTaskTool: ToolImpl = async (_args, ctx) => {
  const inputs = ctx.state.inputs as Partial<MaskedInputs>;
  if (inputs.masked !== true) {
    return { ok: false, error_code: 'not_masked', message: '마스킹되지 않은 입력은 보낼 수 없습니다(먼저 mask_pii)', fatal: false };
  }
  const docs = ctx.state.docs.filter((d) => d.extracted && d.masked && !d.failed && typeof d.text === 'string' && d.text !== '');
  if (ctx.state.docs.some((d) => d.extracted && !d.masked && !d.failed)) {
    return { ok: false, error_code: 'not_masked', message: '마스킹되지 않은 문서가 있습니다(먼저 mask_pii)', fatal: false };
  }
  const input = {
    task_name: inputs.task_name ?? '',
    problem: inputs.problem ?? '',
    goal: inputs.goal ?? null,
    answers: inputs.answers ?? [],
    doc_texts: docs.map((d) => ({ doc_id: d.doc_id, file_name: d.file_name, type_tag: d.type_tag, text: d.text as string })),
    masked: true,
  };
  const iv = validate(IN, input);
  if (!iv.valid) {
    return { ok: false, error_code: 'invalid_input', message: '분석 입력 형식 오류(업무명·문제점 확인)', fatal: true, observe: { errors: iv.errors.slice(0, 5) } };
  }

  const worker = (ACTIVE?.stages?.analyze?.worker as string | undefined) ?? 'analyze.v1';
  const params = ACTIVE?.params?.[worker] ?? {};
  const prompt = renderPrompt(worker, {}, {
    task_name: input.task_name,
    problem: input.problem,
    goal: input.goal && input.goal.trim() ? input.goal : '(입력 없음)',
    answers: input.answers.length ? input.answers.map((a) => `Q. ${a.question}\nA. ${a.answer}`).join('\n\n') : '(없음)',
    documents: input.doc_texts.map((d) =>
      `<document name="${d.file_name.replace(/"/g, "'")}" type="${d.type_tag}">\n${d.text}\n</document>`).join('\n'),
  });

  const r = await requestJson(ctx.llm, {
    purpose: 'analyze_task',
    system: prompt.system,
    user: prompt.user,
    responseSchema: GEMINI_SCHEMA,
    schemaFallback: true,
    temperature: typeof params.temperature === 'number' ? params.temperature : 0.2,
    maxTokens: typeof params.max_output_tokens === 'number' ? params.max_output_tokens : 8192,
    thinking: params.thinking === 'low' ? 'low' : 'default',
  }, LLM_OUTPUT_SCHEMA);

  if (!r.ok) {
    const observe: Record<string, unknown> = {};
    if (r.code === 'invalid_output') {
      observe.errors = r.errors ?? [];
      observe.raw = r.raw ?? '';
      if (ctx.state.draft === null) {
        ctx.state.draft = { kind: 'analysis', status: 'invalid', payload: null, validated_hash: null, errors: (r.errors ?? []).slice(0, 5) };
      }
    }
    if (r.httpStatus !== undefined) observe.http_status = r.httpStatus;
    if (r.detail) Object.assign(observe, r.detail);
    if (r.schemaFallback) observe.schema_fallback = 'json_mode_no_schema';
    return {
      ok: false, error_code: r.code, fatal: true, observe,
      message: r.code === 'invalid_output' ? '분석 응답이 형식 규칙에 2회 맞지 않음' : `LLM 호출 실패(${r.code})`,
    };
  }

  const payload = r.value;
  const source = [input.task_name, input.problem, input.goal ?? '',
    ...input.answers.flatMap((a) => [a.question, a.answer]), ...input.doc_texts.map((d) => d.text)].join('\n');
  const changes = applyGuardrails(payload, source, input.doc_texts.map((d) => d.file_name));
  const masked = maskDeep(payload);

  ctx.state.draft = { kind: 'analysis', status: 'draft', payload: masked, validated_hash: null, errors: [] };
  ctx.state.pending_questions = Array.isArray(masked.questions) ? masked.questions : [];

  const len = (k: string) => (Array.isArray(masked[k]) ? (masked[k] as unknown[]).length : 0);
  return {
    ok: true,
    summary: `분석 초안: AS-IS ${len('as_is')}, 문제점 ${len('problems')}, 목표 ${len('goals')}, 질문 ${len('questions')}`,
    observe: {
      as_is: len('as_is'), problems: len('problems'), goals: len('goals'), questions: len('questions'),
      tags: masked.tags, guardrails: changes, reasked: r.reasked,
      ...(r.schemaFallback ? { schema_fallback: 'json_mode_no_schema' } : {}),
    },
  };
};
