// =============================================================================
// 도구 validate_schema (PRD §6.2, 권한: 계산만) — 순수 TS
//   plan args {kind}. 실제 입력 {kind, payload = 현재 단계 초안} (validate_schema.input.json),
//   출력 {valid, missing[], errors[]} (validate_schema.output.json).
//   통과하면 초안 status 'valid' + validated_hash(저장 전 같은 내용인지 확인용). 실패는 비치명 오류(묶음의 다음 도구 중단).
//   kind: analysis(M3b-1), assessment·prd(M3b-2 T33). 스키마로 표현할 수 없는 조건은 코드로 더 본다(extraChecks):
//     assessment: report_md 는 grade 가 D/HOLD 일 때만 있어야 한다(C32)
//     prd: prd 를 generate_prd.output 으로 다시 검증, sections 15개가 prd_sections 순서(no·key)와 같아야 한다
// =============================================================================
import { validate, type JsonSchema } from '../schema/validate.ts';
import { SCHEMAS } from '../prompts/index.gen.ts';
import { payloadHash, STAGE_ARTIFACT } from '../agent/state.ts';
import type { ToolImpl } from '../agent/loop.ts';
import { isClosingGrade } from '../rules/grading.ts';
import { PRD_SECTIONS } from '../rules/prd_render.ts';

const IN = SCHEMAS['validate_schema.input'] as JsonSchema;
const OUT = SCHEMAS['validate_schema.output'] as JsonSchema;

export const KIND_SCHEMAS: Readonly<Record<string, JsonSchema>> = Object.freeze({
  analysis: SCHEMAS['analysis.payload'] as JsonSchema,
  assessment: SCHEMAS['assessment.payload'] as JsonSchema,
  prd: SCHEMAS['prd.payload'] as JsonSchema,
});

const PRD_OUTPUT = SCHEMAS['generate_prd.output'] as JsonSchema;

/** 스키마 밖 조건. 오류 형식은 validate() 와 같다({path, message}) */
export function extraChecks(kind: string, payload: Record<string, unknown>): { path: string; message: string }[] {
  const errs: { path: string; message: string }[] = [];
  if (kind === 'assessment') {
    const closing = isClosingGrade(payload.grade);
    const has = typeof payload.report_md === 'string' && payload.report_md !== '';
    if (closing && !has) errs.push({ path: '/report_md', message: 'grade D/HOLD 이면 부적합 리포트(report_md)가 있어야 합니다' });
    if (!closing && 'report_md' in payload) errs.push({ path: '/report_md', message: 'grade A/B/C 에는 report_md 가 없어야 합니다' });
  }
  if (kind === 'prd') {
    const v = validate(PRD_OUTPUT, payload.prd);
    for (const e of v.errors.slice(0, 10)) errs.push({ path: `/prd${e.path}`, message: e.message });
    const secs = Array.isArray(payload.sections) ? (payload.sections as Record<string, unknown>[]) : [];
    const want = PRD_SECTIONS.sections;
    if (secs.length !== want.length || secs.some((x, i) => x?.no !== want[i].no || x?.key !== want[i].key)) {
      errs.push({ path: '/sections', message: '필수 섹션 목록이 prd_sections 순서(15개)와 다릅니다' });
    }
  }
  return errs;
}

export const validateSchemaTool: ToolImpl = async (args, ctx) => {
  const kind = String(args.kind ?? '');
  if (kind !== STAGE_ARTIFACT[ctx.state.stage] || !KIND_SCHEMAS[kind]) {
    return { ok: false, error_code: 'stage_mismatch', message: `현재 단계 산출물이 아닙니다(${kind})`, fatal: false };
  }
  const draft = ctx.state.draft;
  if (!draft || draft.kind !== kind || !draft.payload) {
    return { ok: false, error_code: 'no_draft', message: '검사할 초안이 없습니다(먼저 작업 도구 실행)', fatal: false };
  }
  if (!validate(IN, { kind, payload: draft.payload }).valid) {
    return { ok: false, error_code: 'invalid_args', message: '검사 입력 형식 오류', fatal: false };
  }
  const base = validate(KIND_SCHEMAS[kind], draft.payload);
  const extra = base.valid ? extraChecks(kind, draft.payload) : [];
  const result = { valid: base.valid && extra.length === 0, missing: base.missing.slice(0, 50), errors: [...base.errors, ...extra].slice(0, 50) };
  if (!validate(OUT, result).valid) return { ok: false, error_code: 'internal', message: '검사 출력 형식 오류', fatal: true };

  const errs = result.errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.message}`);
  if (result.valid) {
    draft.status = 'valid';
    draft.validated_hash = payloadHash(draft.payload);
    draft.errors = [];
    return { ok: true, summary: `${kind} 스키마 검사 통과`, observe: { kind, valid: true, missing: [], errors: [] } };
  }
  draft.status = 'invalid';
  draft.validated_hash = null;
  draft.errors = errs;
  return {
    ok: false, error_code: 'schema_invalid', fatal: false,
    message: `${kind} 스키마 검사 실패 ${result.errors.length}건`,
    observe: { kind, valid: false, missing: result.missing.slice(0, 20), errors: result.errors.slice(0, 20) },
  };
};
