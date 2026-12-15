// =============================================================================
// 도구 mask_pii (PRD §6.2, 권한: 계산만·저장 없음) — 순수 TS
//   plan args {target: input|doc|all, doc_id?}. 실제 입력은 필드마다 {text} (mask_pii.input.json),
//   출력 {masked_text, findings, masked:true} (mask_pii.output.json) 를 필드마다 검증한다.
//   결과 텍스트는 state.inputs(·docs)에만 두고, 로그 observe 에는 findings(유형·건수)만 넣는다.
//   원문은 ctx.raw(메모리)에서 다시 마스킹한다 — 멱등이므로 반복 0 의 자동 마스킹 뒤 다시 불러도 같다.
// =============================================================================
import { maskPii, mergeFindings, type PiiFinding } from '../pii/mask.ts';
import { validate, type JsonSchema } from '../schema/validate.ts';
import { SCHEMAS } from '../prompts/index.gen.ts';
import { findingsNote, maskInputs, type ToolImpl } from '../agent/loop.ts';

const IN = SCHEMAS['mask_pii.input'] as JsonSchema;
const OUT = SCHEMAS['mask_pii.output'] as JsonSchema;

export const maskPiiTool: ToolImpl = async (args, ctx) => {
  const target = args.target;
  const finds: PiiFinding[][] = [];
  let fields = 0;

  if (target === 'input' || target === 'all') {
    const texts = [ctx.raw.task_name, ctx.raw.problem, ctx.raw.goal ?? '',
      ...ctx.raw.answers.flatMap((a) => [a.question, a.answer])];
    for (const text of texts) {
      if (!validate(IN, { text }).valid) {
        return { ok: false, error_code: 'invalid_args', message: '마스킹 입력이 너무 깁니다', fatal: false };
      }
      const out = maskPii(text);
      if (!validate(OUT, out).valid) return { ok: false, error_code: 'internal', message: '마스킹 출력 형식 오류', fatal: true };
    }
    const masked = maskInputs(ctx.raw);
    ctx.state.inputs = masked;
    finds.push(masked.findings);
    fields += texts.length;
  }

  if (target === 'doc' || target === 'all') {
    // M3b-1: 참고문서 없음(extract_document 는 M3b-2). 불러온 문서만 대상이다.
    const docs = ctx.state.docs.filter((d) => d.extracted && !d.failed && (target === 'all' || d.doc_id === args.doc_id));
    if (target === 'doc' && docs.length === 0) {
      return { ok: false, error_code: 'not_extracted', message: '불러오지 않은 문서입니다(먼저 extract_document)', fatal: false };
    }
    for (const d of docs) {
      const out = maskPii(d.text ?? '');
      d.text = out.masked_text;
      d.masked = true;
      finds.push(out.findings);
      fields++;
    }
  }

  const findings = mergeFindings(...finds);
  return {
    ok: true,
    summary: `마스킹 완료(${String(target)}): ${findingsNote(findings)}`,
    observe: { target, fields, findings, masked: true },
  };
};
