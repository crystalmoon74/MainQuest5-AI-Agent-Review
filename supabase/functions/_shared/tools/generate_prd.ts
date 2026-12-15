// =============================================================================
// 도구 generate_prd (PRD §6.2·PRD-01~03, 권한: LLM 게이트웨이 호출만 — DB·키 접근 없음) — 순수 TS
//   plan args {pattern?}. 실제 입력(generate_prd.input.json): 마스킹된 입력·답변, 승인된 analysis·assessment(ctx.raw.context),
//   참고문서 이름 목록(본문 없음, C30), grade(승인된 assessment.grade — A/B/C 아니면 grade_not_eligible 치명, PRD-01)
//   순서(PE T19 §7-3):
//     1. LLM(full, prd.v1, JSON 모드 — Provider 응답 스키마 없음·대체 경로 없음, C28) -> generate_prd.output 검증(형식 실패 1회 재요청)
//     2. 섹션 검사(prd_sections.json, 가드레일 전 LLM 출력 기준) -> 누락이 있으면 누락 섹션 fill_keys 만 보완 요청 1회(mode=fill)
//        -> 같은 스키마로 검증 -> 요청한 최상위 키만 병합. 보완 호출이 실패해도 실행은 계속(fill_failed + 남은 누락 표시)
//     3. 가드레일(rules/prd_render.ts applyPrdGuardrails: 문서 출처·수치·Hard-stop 역할·B 게이트·C 범위) -> 다시 섹션 검사
//     4. validation{valid, missing, auto_filled, filled_keys} -> Markdown 렌더링(코드) -> maskDeep -> prd.payload 검증·262,144바이트 검사
//   남은 누락은 실패가 아니라 validation.missing 으로 표시하고 승인 대기로 간다(PRD-03). 빈 섹션을 TBD 로 채우지 않는다.
// =============================================================================
import { maskDeep } from '../pii/mask.ts';
import { validate, type JsonSchema } from '../schema/validate.ts';
import { ACTIVE, SCHEMAS } from '../prompts/index.gen.ts';
import { renderPrompt } from '../agent/prompt.ts';
import { requestJson, type ToolImpl } from '../agent/loop.ts';
import type { MaskedInputs } from '../agent/state.ts';
import { RULES } from '../rules/grading.ts';
import {
  applyPrdGuardrails, fillKeysFor, mergeFill, missingSections, missingSectionTitles, prdRuleLog, renderPrdMarkdown, PRD_SECTIONS,
} from '../rules/prd_render.ts';
import { pick } from './score_suitability.ts';

const IN = SCHEMAS['generate_prd.input'] as JsonSchema;
export const PRD_OUTPUT_SCHEMA = SCHEMAS['generate_prd.output'] as JsonSchema;
const PAYLOAD = SCHEMAS['prd.payload'] as JsonSchema;
const WORKER = (ACTIVE?.stages?.prd?.worker as string | undefined) ?? 'prd.v1';
const PARAMS = (ACTIVE?.params?.[WORKER] ?? {}) as Record<string, unknown>;
const ANALYSIS_KEYS = (PARAMS.analysis_keys ?? []) as string[];
const ASSESSMENT_KEYS = (PARAMS.assessment_keys ?? []) as string[];
const UNIT_KEYS = (PARAMS.assessment_unit_keys ?? []) as string[];
export const PAYLOAD_MAX_BYTES = 262144;
const PATTERNS = new Set(PRD_SECTIONS.patterns.map((p) => p.key));

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** 프롬프트에 넣을 판정서: assessment_keys 만, units 는 unit 키만. adjustment(사유 원문)는 넣지 않는다(C31) */
export function assessmentForPrompt(a: Record<string, unknown>): Record<string, unknown> {
  const out = pick(a, ASSESSMENT_KEYS.filter((k) => k !== 'adjustment'));
  if (Array.isArray(out.units)) out.units = (out.units as Record<string, unknown>[]).map((u) => pick(u, UNIT_KEYS));
  return out;
}

export function outputScopeFill(missingTitles: string[], keys: string[]): string {
  return str(PARAMS.output_scope_fill).replace('{sections}', missingTitles.join(', ')).replace('{keys}', keys.join(', '));
}

const byteLen = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength;

export const generatePrdTool: ToolImpl = async (args, ctx) => {
  const inputs = ctx.state.inputs as Partial<MaskedInputs>;
  if (inputs.masked !== true) {
    return { ok: false, error_code: 'not_masked', message: '마스킹되지 않은 입력은 보낼 수 없습니다', fatal: false };
  }
  const c = ctx.raw.context ?? {};
  const analysis = c.analysis ?? null;
  const assessment = c.assessment ?? null;
  if (!analysis || !assessment || !Number.isInteger(c.analysis_version) || !Number.isInteger(c.assessment_version)) {
    return { ok: false, error_code: 'stage_locked', message: '승인된 분석·판정 결과가 없습니다', fatal: true };
  }
  const grade = str(assessment.grade);
  if (!RULES.prd_grades.includes(grade)) {
    return { ok: false, error_code: 'grade_not_eligible', message: `판정 등급 ${grade || '(없음)'}은 PRD 대상이 아닙니다(A·B·C만)`, fatal: true };
  }
  const gradeInfo = RULES.grades[grade];
  const docNames = (c.doc_names ?? []).slice(0, 5);
  const patternHint = typeof args.pattern === 'string' && PATTERNS.has(args.pattern) ? args.pattern : null;

  const input = {
    task_name: inputs.task_name ?? '',
    problem: inputs.problem ?? '',
    goal: inputs.goal ?? null,
    answers: inputs.answers ?? [],
    grade,
    grade_label: RULES.grade_labels[grade] ?? grade,
    prd_type: gradeInfo?.prd ?? '',
    prd_focus: gradeInfo?.prd_focus ?? '',
    analysis,
    assessment,
    doc_names: docNames,
    pattern_hint: patternHint,
    mode: 'full',
    missing_keys: [] as string[],
    masked: true,
  };
  const iv = validate(IN, input);
  if (!iv.valid) {
    return { ok: false, error_code: 'invalid_input', message: 'PRD 입력 형식 오류', fatal: true, observe: { errors: iv.errors.slice(0, 5) } };
  }

  const userVars = {
    grade, grade_label: input.grade_label, prd_type: input.prd_type, prd_focus: input.prd_focus,
    task_name: input.task_name, problem: input.problem,
    goal: input.goal && input.goal.trim() ? input.goal : '(입력 없음)',
    answers: input.answers.length ? input.answers.map((a) => `Q. ${a.question}\nA. ${a.answer}`).join('\n\n') : '(없음)',
    doc_names: docNames.length ? docNames.join(', ') : str(PARAMS.doc_names_empty) || '(제출 문서 없음)',
    pattern_hint: patternHint ?? (str(PARAMS.pattern_hint_empty) || '(없음)'),
    analysis: JSON.stringify(pick(analysis, ANALYSIS_KEYS)),
    assessment: JSON.stringify(assessmentForPrompt(assessment)),
  };
  const callBase = {
    temperature: typeof PARAMS.temperature === 'number' ? PARAMS.temperature : 0.3,
    maxTokens: typeof PARAMS.max_output_tokens === 'number' ? PARAMS.max_output_tokens : 16384,
    thinking: (PARAMS.thinking === 'low' ? 'low' : 'default') as 'low' | 'default',
    jsonMode: true,
    schemaFallback: false,
  };

  // ---- 1. 전체 생성 ----
  const full = renderPrompt(WORKER, { output_scope: str(PARAMS.output_scope_full) }, userVars);
  const r = await requestJson(ctx.llm, { purpose: 'generate_prd', system: full.system, user: full.user, ...callBase }, PRD_OUTPUT_SCHEMA);
  if (!r.ok) {
    const observe: Record<string, unknown> = {};
    if (r.code === 'invalid_output') {
      observe.errors = r.errors ?? [];
      observe.raw = r.raw ?? '';
      if (ctx.state.draft === null) {
        ctx.state.draft = { kind: 'prd', status: 'invalid', payload: null, validated_hash: null, errors: (r.errors ?? []).slice(0, 5) };
      }
    }
    if (r.httpStatus !== undefined) observe.http_status = r.httpStatus;
    if (r.detail) Object.assign(observe, r.detail);
    return {
      ok: false, error_code: r.code, fatal: true, observe,
      message: r.code === 'invalid_output' ? 'PRD 응답이 형식 규칙에 2회 맞지 않음' : `LLM 호출 실패(${r.code})`,
    };
  }
  const prd = r.value;
  const log = prdRuleLog();

  // ---- 2. 섹션 검사 -> 보완 1회 ----
  const pre = missingSections(prd, grade);
  let autoFilled = false;
  let filledKeys: string[] = [];
  let fillReasked = false;
  if (pre.missing.length) {
    const keys = fillKeysFor(pre.missing);
    const titles = missingSectionTitles(pre.missing);
    filledKeys = keys.slice(0, 20);
    autoFilled = true;
    log.add('fill_requested', titles.join(', '), `보완 요청 키: ${filledKeys.join(', ')}`);
    const fillInput = { ...input, mode: 'fill', missing_keys: filledKeys };
    if (!validate(IN, fillInput).valid) {
      log.add('fill_failed', '보완 요청', 'invalid_input');
    } else {
      const fp = renderPrompt(WORKER, { output_scope: outputScopeFill(titles, filledKeys) }, userVars);
      const fr = await requestJson(ctx.llm, { purpose: 'generate_prd', system: fp.system, user: fp.user, ...callBase }, PRD_OUTPUT_SCHEMA);
      if (fr.ok) {
        fillReasked = fr.reasked;
        const merged = mergeFill(prd, fr.value, filledKeys);
        log.add('fill_merged', '보완 응답', merged.length ? `병합: ${merged.join(', ')}` : '병합할 값 없음');
      } else if (fr.code === 'cancelled') {
        return { ok: false, error_code: 'cancelled', message: '사용자가 실행을 취소했습니다', fatal: true };
      } else {
        log.add('fill_failed', '보완 요청', `${fr.code}${fr.httpStatus !== undefined ? ` (HTTP ${fr.httpStatus})` : ''}`);
      }
    }
  }

  // ---- 3. 가드레일 -> 다시 검사 ----
  const units = (Array.isArray(assessment.units) ? assessment.units : []) as Record<string, unknown>[];
  const refs = (Array.isArray(analysis.reference_findings) ? analysis.reference_findings : []) as Record<string, unknown>[];
  const sourceText = [input.task_name, input.problem, input.goal ?? '', ...input.answers.flatMap((a) => [a.question, a.answer]),
    ...refs.flatMap((x) => [str(x?.content), str(x?.evidence)])].join('\n');
  applyPrdGuardrails(prd, {
    grade,
    hardStopNames: units.filter((u) => u?.hard_stop === true).map((u) => str(u.name)).filter(Boolean),
    hasDocs: docNames.length > 0,
    sourceText,
  }, log);
  const post = missingSections(prd, grade);

  const arch = (prd.architecture && typeof prd.architecture === 'object' ? prd.architecture : {}) as Record<string, unknown>;
  const pattern = typeof arch.pattern === 'string' && PATTERNS.has(arch.pattern) ? arch.pattern : null;
  if (patternHint && pattern && patternHint !== pattern) log.add('pattern_hint_changed', '9. 권장 Agent 구성', `${patternHint} → ${pattern}`);

  // ---- 4. 렌더링·조립 ----
  const prdMd = renderPrdMarkdown(prd, {
    grade, grade_label: input.grade_label, prd_type: input.prd_type, task_name: input.task_name, assessment, missing: post.missing,
  });
  const draft = maskDeep({
    grade,
    grade_label: input.grade_label,
    prd_type: input.prd_type,
    title: [...str(prd.title)].slice(0, 100).join(''),
    pattern,
    prd,
    prd_md: prdMd,
    sections: post.sections,
    validation: { valid: post.missing.length === 0, missing: post.missing.slice(0, 40), auto_filled: autoFilled, filled_keys: filledKeys },
    rule_log: log.list,
    based_on: { analysis_version: c.analysis_version as number, assessment_version: c.assessment_version as number },
    rules_version: PRD_SECTIONS.version,
  });
  const v1 = validate(PAYLOAD, draft);
  const v2 = validate(PRD_OUTPUT_SCHEMA, draft.prd);
  if (!v1.valid || !v2.valid) {
    const errs = [...v1.errors, ...v2.errors.map((e) => ({ ...e, path: `/prd${e.path}` }))].slice(0, 10);
    ctx.state.draft = { kind: 'prd', status: 'invalid', payload: null, validated_hash: null, errors: errs.slice(0, 5).map((e) => `${e.path} ${e.message}`) };
    return { ok: false, error_code: 'invalid_output', message: 'PRD 결과 조립 뒤 형식 검사 실패', fatal: true, observe: { errors: errs } };
  }
  const bytes = byteLen(draft);
  if (bytes > PAYLOAD_MAX_BYTES) {
    return { ok: false, error_code: 'invalid_output', message: `PRD 결과가 너무 큽니다(${bytes}바이트)`, fatal: true, observe: { bytes } };
  }

  ctx.state.draft = { kind: 'prd', status: 'draft', payload: draft, validated_hash: null, errors: [] };
  const present = post.sections.filter((s) => s.present).length;
  return {
    ok: true,
    summary: `PRD 초안: 필수 섹션 ${present}/15${post.missing.length ? `, 남은 누락 ${post.missing.length}건` : ''}${autoFilled ? ', 보완 1회' : ''}, 패턴 ${pattern ?? '(없음)'}`,
    observe: {
      sections_present: present, missing_before_fill: pre.missing.length, missing: post.missing.length,
      missing_keys: [...new Set(post.missing.map((m) => m.key))], auto_filled: autoFilled, filled_keys: filledKeys,
      pattern, rule_log: log.list.map((l) => l.code), prd_md_chars: [...prdMd].length, payload_bytes: bytes,
      reasked: r.reasked, fill_reasked: fillReasked,
    },
  };
};
