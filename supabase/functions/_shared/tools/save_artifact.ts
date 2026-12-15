// =============================================================================
// 도구 save_artifact (PRD §6.2, 권한: 요청자 project 에만 쓰기) — 순수 TS
//   plan args {stage}. 실제 입력 {project_id = run 의 작업(LLM 에서 받지 않음), stage, payload = 검증 통과 초안}
//   (save_artifact.input.json). 출력 {artifact_id, version} (save_artifact.output.json).
//   DB 쓰기는 서비스 전용 RPC agent_save_artifact(run 이 running·단계 일치일 때만 새 version insert, SEC-F-11)만 쓴다.
//   같은 초안의 validate_schema 통과 기록(hash 일치)이 없으면 저장하지 않는다(not_validated).
//   RPC 오류는 모두 치명적(실행 종료). 42501 은 forbidden(감사 기록, §6.3 권한 오류).
// =============================================================================
import { validate, type JsonSchema } from '../schema/validate.ts';
import { SCHEMAS } from '../prompts/index.gen.ts';
import { payloadHash, STAGE_ARTIFACT } from '../agent/state.ts';
import type { ToolImpl } from '../agent/loop.ts';

const IN = SCHEMAS['save_artifact.input'] as JsonSchema;
const OUT = SCHEMAS['save_artifact.output'] as JsonSchema;

export const saveArtifactTool: ToolImpl = async (args, ctx) => {
  const stage = String(args.stage ?? '');
  if (stage !== STAGE_ARTIFACT[ctx.state.stage]) {
    return { ok: false, error_code: 'stage_mismatch', message: `현재 단계 산출물이 아닙니다(${stage})`, fatal: false };
  }
  const draft = ctx.state.draft;
  if (!draft || draft.kind !== stage || !draft.payload) {
    return { ok: false, error_code: 'no_draft', message: '저장할 초안이 없습니다', fatal: false };
  }
  if (draft.status === 'saved') {
    return { ok: false, error_code: 'already_saved', message: '이미 저장한 초안입니다', fatal: false };
  }
  if (draft.status !== 'valid' || draft.validated_hash !== payloadHash(draft.payload)) {
    return { ok: false, error_code: 'not_validated', message: '검사(validate_schema)를 통과한 초안만 저장합니다', fatal: false };
  }
  const input = { project_id: ctx.state.project_id, stage, payload: draft.payload };
  if (!validate(IN, input).valid) return { ok: false, error_code: 'invalid_args', message: '저장 입력 형식 오류', fatal: true };

  const r = await ctx.saveArtifact(stage, draft.payload);
  if (!r.ok) {
    const code = r.db_code === '42501' ? 'forbidden' : r.code;
    return { ok: false, error_code: code, message: `저장 거부(${code})`, fatal: true, observe: { db_code: r.db_code } };
  }
  const out = { artifact_id: r.artifact_id, version: r.version };
  if (!validate(OUT, out).valid) return { ok: false, error_code: 'internal', message: '저장 응답 형식 오류', fatal: true };

  draft.status = 'saved';
  (ctx.state.artifacts as Record<string, unknown>)[stage] = out;
  return { ok: true, summary: `${stage} v${out.version} 저장`, observe: { stage, ...out } };
};
