// =============================================================================
// 도구 score_suitability (PRD §6.2, 권한: LLM 게이트웨이 호출 + 규칙 엔진 — DB·키 접근 없음) — 순수 TS
//   plan args {}. 실제 입력 {task_name, problem, goal, answers, analysis, doc_texts, masked:true} (score_suitability.input.json, C30)
//     - 마스킹된 입력·답변(state.inputs), 승인된 analysis(ctx.raw.context, 저장 때 마스킹된 값),
//       불러와 마스킹한 참고문서(합계 doc_chars_limit=30,000자까지, 넘으면 문서 순서대로 자르고 observe 에 truncated)
//     - masked:true 가 아니면 not_masked(비치명). 승인된 analysis 가 없으면 stage_locked(치명)
//   LLM: assess.v1, Gemini 응답 스키마 = toGeminiSchema(score_suitability.output, lite) + schemaFallback(400이면 JSON 모드 1회)
//        서버 검증 = score_suitability.output 원본(개수·길이 상한). 형식 실패 -> 오류를 넣어 1회 재요청 -> invalid_output(치명)
//   후처리(코드, PRD §6.2): rules/grading.ts(grading_rules.json) -> 등급·hard_stop·신뢰도·rule_log·근거
//        -> D/HOLD 면 rules/report.ts 부적합 리포트(report_md) -> maskDeep -> assessment.payload 검증
//   결과는 state.draft(assessment, status 'draft'). 저장은 validate_schema -> save_artifact.
// =============================================================================
import { maskDeep } from '../pii/mask.ts';
import { toGeminiSchema, validate, type GeminiSchemaOptions, type JsonSchema } from '../schema/validate.ts';
import { ACTIVE, SCHEMAS } from '../prompts/index.gen.ts';
import { renderPrompt } from '../agent/prompt.ts';
import { requestJson, type ToolImpl } from '../agent/loop.ts';
import type { MaskedInputs } from '../agent/state.ts';
import { gradeAssessment, isClosingGrade } from '../rules/grading.ts';
import { buildUnfitReport } from '../rules/report.ts';

const IN = SCHEMAS['score_suitability.input'] as JsonSchema;
export const LLM_OUTPUT_SCHEMA = SCHEMAS['score_suitability.output'] as JsonSchema;
const PAYLOAD = SCHEMAS['assessment.payload'] as JsonSchema;
const WORKER = (ACTIVE?.stages?.assess?.worker as string | undefined) ?? 'assess.v1';
const PARAMS = (ACTIVE?.params?.[WORKER] ?? {}) as Record<string, unknown>;
export const GEMINI_SCHEMA: JsonSchema = toGeminiSchema(LLM_OUTPUT_SCHEMA,
  (PARAMS.gemini_schema_convert as GeminiSchemaOptions | undefined) ?? { numericBounds: false, arrayBounds: 'min' });
export const DOC_CHARS_LIMIT = typeof PARAMS.doc_chars_limit === 'number' ? PARAMS.doc_chars_limit : 30000;
const ANALYSIS_KEYS = (Array.isArray(PARAMS.analysis_keys) ? PARAMS.analysis_keys : ['summary', 'task_purpose', 'as_is', 'problems', 'goals', 'expected_effects', 'reference_findings', 'unconfirmed']) as string[];

export function pick(o: Record<string, unknown> | null | undefined, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!o) return out;
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
  return out;
}

const cps = (s: string) => [...s].length;

/** 문서를 순서대로 합계 limit 자(코드 포인트)까지 자른다 */
export function limitDocs<T extends { text: string }>(docs: T[], limit: number): { docs: T[]; truncated: boolean; total: number } {
  const out: T[] = [];
  let left = limit;
  let truncated = false;
  let total = 0;
  for (const d of docs) {
    const n = cps(d.text);
    total += n;
    if (left <= 0) { truncated = true; continue; }
    if (n <= left) { out.push(d); left -= n; continue; }
    out.push({ ...d, text: [...d.text].slice(0, left).join('') });
    left = 0;
    truncated = true;
  }
  return { docs: out, truncated, total };
}

export function documentsBlock(docs: { file_name: string; type_tag: string; text: string }[]): string {
  return docs.map((d) => `<document name="${d.file_name.replace(/"/g, "'")}" type="${d.type_tag}">\n${d.text}\n</document>`).join('\n');
}

export const scoreSuitabilityTool: ToolImpl = async (_args, ctx) => {
  const inputs = ctx.state.inputs as Partial<MaskedInputs>;
  if (inputs.masked !== true) {
    return { ok: false, error_code: 'not_masked', message: '마스킹되지 않은 입력은 보낼 수 없습니다(먼저 mask_pii)', fatal: false };
  }
  if (ctx.state.docs.some((d) => d.extracted && !d.masked && !d.failed)) {
    return { ok: false, error_code: 'not_masked', message: '마스킹되지 않은 문서가 있습니다(먼저 mask_pii)', fatal: false };
  }
  const analysis = ctx.raw.context?.analysis ?? null;
  if (!analysis || typeof analysis !== 'object') {
    return { ok: false, error_code: 'stage_locked', message: '승인된 분석 결과가 없습니다', fatal: true };
  }
  const loaded = ctx.state.docs.filter((d) => d.extracted && d.masked && !d.failed && typeof d.text === 'string' && d.text !== '')
    .map((d) => ({ doc_id: d.doc_id, file_name: d.file_name, type_tag: d.type_tag, text: d.text as string }));
  const lim = limitDocs(loaded, DOC_CHARS_LIMIT);

  const input = {
    task_name: inputs.task_name ?? '',
    problem: inputs.problem ?? '',
    goal: inputs.goal ?? null,
    answers: inputs.answers ?? [],
    analysis,
    doc_texts: lim.docs,
    masked: true,
  };
  const iv = validate(IN, input);
  if (!iv.valid) {
    return { ok: false, error_code: 'invalid_input', message: '판정 입력 형식 오류(업무명·문제점 확인)', fatal: true, observe: { errors: iv.errors.slice(0, 5) } };
  }

  const prompt = renderPrompt(WORKER, {}, {
    task_name: input.task_name,
    problem: input.problem,
    goal: input.goal && input.goal.trim() ? input.goal : '(입력 없음)',
    answers: input.answers.length ? input.answers.map((a) => `Q. ${a.question}\nA. ${a.answer}`).join('\n\n') : '(없음)',
    analysis: JSON.stringify(pick(analysis, ANALYSIS_KEYS)),
    documents: documentsBlock(input.doc_texts), // 없으면 빈 문자열(PE T19 §6). 태그도 renderPrompt 가 전각 변환한다(analyze_task 와 같음)
  });

  const r = await requestJson(ctx.llm, {
    purpose: 'score_suitability',
    system: prompt.system,
    user: prompt.user,
    responseSchema: GEMINI_SCHEMA,
    schemaFallback: PARAMS.schema_fallback !== false,
    temperature: typeof PARAMS.temperature === 'number' ? PARAMS.temperature : 0.1,
    maxTokens: typeof PARAMS.max_output_tokens === 'number' ? PARAMS.max_output_tokens : 12288,
    thinking: PARAMS.thinking === 'low' ? 'low' : 'default',
  }, LLM_OUTPUT_SCHEMA);

  if (!r.ok) {
    const observe: Record<string, unknown> = {};
    if (r.code === 'invalid_output') {
      observe.errors = r.errors ?? [];
      observe.raw = r.raw ?? '';
      if (ctx.state.draft === null) {
        ctx.state.draft = { kind: 'assessment', status: 'invalid', payload: null, validated_hash: null, errors: (r.errors ?? []).slice(0, 5) };
      }
    }
    if (r.httpStatus !== undefined) observe.http_status = r.httpStatus;
    if (r.detail) Object.assign(observe, r.detail);
    if (r.schemaFallback) observe.schema_fallback = 'json_mode_no_schema';
    return {
      ok: false, error_code: r.code, fatal: true, observe,
      message: r.code === 'invalid_output' ? '판정 응답이 형식 규칙에 2회 맞지 않음' : `LLM 호출 실패(${r.code})`,
    };
  }

  // ---- 규칙 엔진 (등급은 코드) ----
  // 인용 확인 원문 = 마스킹된 요청·답변·문서(LLM 에 보낸 것과 같은 텍스트). 분석 보고서는 원문이 아니다(legacy)
  const source = [input.task_name, input.problem, input.goal ?? '',
    ...input.answers.flatMap((a) => [a.question, a.answer]), ...input.doc_texts.map((d) => d.text)].join('\n');
  const graded = gradeAssessment(r.value, source);
  if (isClosingGrade(graded.grade)) {
    graded.report_md = buildUnfitReport(graded, { task_name: input.task_name });
  }
  const payload = maskDeep(graded);
  const v = validate(PAYLOAD, payload);
  if (!v.valid) {
    // 코드가 만든 값이라 실패하면 규칙 엔진 결함이다(원인 경로만 남김)
    ctx.state.draft = { kind: 'assessment', status: 'invalid', payload: null, validated_hash: null, errors: v.errors.slice(0, 5).map((e) => `${e.path} ${e.message}`) };
    return { ok: false, error_code: 'internal', message: '판정 결과 조립 오류', fatal: true, observe: { errors: v.errors.slice(0, 10) } };
  }

  ctx.state.draft = { kind: 'assessment', status: 'draft', payload, validated_hash: null, errors: [] };
  ctx.state.pending_questions = Array.isArray(payload.questions) ? payload.questions as unknown[] : [];
  const m = payload.metrics as Record<string, unknown>;
  return {
    ok: true,
    summary: `판정 초안: 대표 등급 ${String(payload.grade)}(규칙 엔진), 업무 단위 ${String(m.units)}개, Hard-stop ${String(m.hard_stop_count)}개, 신뢰도 ${String(payload.confidence)}`,
    observe: {
      grade: payload.grade, confidence: payload.confidence, rules_version: payload.rules_version,
      units: m.units, grade_counts: m.grade_counts, hard_stop_count: m.hard_stop_count,
      unknown_ratio: m.unknown_ratio, rule_log: (payload.rule_log as unknown[]).length,
      report_md: typeof payload.report_md === 'string',
      docs_used: lim.docs.length, doc_chars: Math.min(lim.total, DOC_CHARS_LIMIT), doc_chars_total: lim.total, docs_truncated: lim.truncated,
      reasked: r.reasked,
      ...(r.schemaFallback ? { schema_fallback: 'json_mode_no_schema' } : {}),
    },
  };
};
