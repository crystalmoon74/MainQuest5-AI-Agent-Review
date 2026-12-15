// =============================================================================
// 런타임 에이전트 state (runtime-agent-loop §2, PRD §6.1) — 순수 TS
//   runs.state 에 매 반복 저장한다. 입력·문서·초안은 모두 마스킹된 값만 둔다(강제 지점 ③).
//   agent_start_run 이 만든 초기 state(run_id, project_id, stage, status, iteration, llm, inputs:{}, artifacts,
//   pending_questions, tool_history, errors)에 이 모듈의 필드를 더한다.
// =============================================================================
import type { PiiFinding } from '../pii/mask.ts';

export type RunStage = 'analyze' | 'assess' | 'prd';
export type ArtifactKind = 'analysis' | 'assessment' | 'prd';
export type RunStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
export type DraftStatus = 'none' | 'draft' | 'invalid' | 'valid' | 'saved';

export interface AnswerItem {
  question_id: string;
  question: string;
  answer: string;
}

export interface MaskedInputs {
  masked: boolean;
  task_name: string;
  problem: string;
  goal: string | null;
  answers: AnswerItem[];
  findings: PiiFinding[];
}

export interface DocState {
  doc_id: string;
  file_name: string;
  type_tag: string;
  extracted: boolean;
  masked: boolean;
  failed: boolean;
  char_count: number | null;
  text?: string; // 마스킹된 텍스트만(M3b-2)
}

export interface Draft {
  kind: ArtifactKind;
  status: DraftStatus;
  payload: Record<string, unknown> | null;
  validated_hash: string | null;
  errors: string[];
}

export interface ToolHistoryItem {
  iteration: number;
  tool: string;
  args: Record<string, unknown>;
  args_hash: string;
  ok: boolean;
  note: string;
}

export interface RunState {
  run_id: string;
  project_id: string;
  stage: RunStage;
  status: RunStatus;
  iteration: number;
  llm: { setting_id: string | null; provider: string; model: string };
  inputs: MaskedInputs | Record<string, never>;
  docs: DocState[];
  draft: Draft | null;
  artifacts: { analysis: unknown; assessment: unknown; prd_md: unknown };
  pending_questions: unknown[];
  tool_history: ToolHistoryItem[];
  errors: { iteration: number; code: string; message: string }[];
  last_error: string | null;
  tokens: { input: number; output: number };
}

export const STAGE_ARTIFACT: Readonly<Record<RunStage, ArtifactKind>> = Object.freeze({
  analyze: 'analysis',
  assess: 'assessment',
  prd: 'prd',
});

/** agent_start_run 이 돌려준 runs 행의 state 를 루프용 state 로 채운다 */
export function initState(raw: unknown, run: { id: string; project_id: string; stage: RunStage; setting_id: string | null; provider: string; model: string }): RunState {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const arts = (s.artifacts && typeof s.artifacts === 'object' ? s.artifacts : {}) as Record<string, unknown>;
  return {
    run_id: run.id,
    project_id: run.project_id,
    stage: run.stage,
    status: 'running',
    iteration: typeof s.iteration === 'number' ? s.iteration : 0,
    llm: { setting_id: run.setting_id, provider: run.provider, model: run.model },
    inputs: {},
    docs: arr<DocState>(s.docs),
    draft: null,
    artifacts: { analysis: arts.analysis ?? null, assessment: arts.assessment ?? null, prd_md: arts.prd_md ?? null },
    pending_questions: arr(s.pending_questions),
    tool_history: arr<ToolHistoryItem>(s.tool_history),
    errors: arr(s.errors),
    last_error: null,
    tokens: { input: 0, output: 0 },
  };
}

// -----------------------------------------------------------------------------
// 정렬된 JSON · 해시 (args_hash, 초안 검증 기록)
// -----------------------------------------------------------------------------
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined)
    .map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
}

/** cyrb53 (비암호 53비트 해시). 같은 값 판정용이며 보안 용도가 아니다. */
export function hash53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export function argsHash(tool: string, args: unknown): string {
  return hash53(tool + '|' + canonicalJson(args ?? {}));
}

export function payloadHash(payload: unknown): string {
  return hash53(canonicalJson(payload));
}

// -----------------------------------------------------------------------------
// plan 프롬프트에 넣을 state_view (prompt-engineer 인계 §3 권장 형태). 본문 텍스트 없음, 마스킹된 값만.
// -----------------------------------------------------------------------------
export function buildStateView(state: RunState, opts: { maxIterations: number; historyItems: number }): Record<string, unknown> {
  const inputs = state.inputs as Partial<MaskedInputs>;
  const draft = state.draft;
  return {
    stage: state.stage,
    iteration: state.iteration + 1,
    max_iterations: opts.maxIterations,
    remaining_iterations: Math.max(0, opts.maxIterations - state.iteration),
    task_name: typeof inputs.task_name === 'string' ? inputs.task_name : '',
    inputs: {
      masked: inputs.masked === true,
      has_goal: typeof inputs.goal === 'string' && inputs.goal.trim() !== '',
      answers_count: Array.isArray(inputs.answers) ? inputs.answers.length : 0,
    },
    docs: state.docs.map((d) => ({
      doc_id: d.doc_id, file_name: d.file_name, type_tag: d.type_tag,
      extracted: d.extracted, masked: d.masked, failed: d.failed, char_count: d.char_count,
    })),
    artifact: {
      kind: STAGE_ARTIFACT[state.stage],
      status: draft ? draft.status : 'none',
      errors: draft ? draft.errors.slice(0, 5) : [],
    },
    history: state.tool_history.filter((h) => h.iteration >= 1).slice(-opts.historyItems).map((h) => ({
      iteration: h.iteration, tool: h.tool, args: h.args, ok: h.ok, note: h.note,
    })),
    last_error: state.last_error,
  };
}
