// =============================================================================
// 에이전트 루프 제어기 (runtime-agent-loop §1·3·5, PRD §6.1·6.3) — 순수 TS, 의존성 주입(Node 단위 테스트 가능)
//
//   [반복 0] 입력 자동 마스킹(mask_pii target=input, tool_call/observe 로그) — plan LLM 에도 마스킹된 값만 가게
//   반복 i = 1..6 (반복 1회 = plan 1회, PRD v2.5):
//     취소 확인 -> 시간(120초) 확인 -> plan(LLM, JSON 파싱·plan.json 검증, 실패 시 오류를 넣어 1회 재요청)
//     -> 도구 화이트리스트(단계별 x-stage-tools)·x-tool-args·참조 검사 (어긋나면 묶음 전체를 실행하지 않고 오류 기록)
//     -> 묶음의 도구를 순서대로: 취소·시간 확인 -> 정체 확인(직전 실행과 같은 도구+같은 args_hash = loop_stall)
//        -> tool_call 로그 -> 실행 -> observe 로그 -> 실패면 남은 도구 건너뜀(치명적이면 실행 종료)
//     -> state 저장(매 반복, heartbeat) -> 토큰 예산 확인 -> 종료 판정(현재 단계 결과 저장 = awaiting_approval)
//   반복 6회를 다 쓰면 failed(max_iterations).
// 종료 조건 6종: awaiting_approval(검증 통과 결과 저장) / max_iterations / token_budget / timeout / loop_stall / cancelled
//   (+ invalid_output: plan JSON 2회 실패, 도구의 치명적 오류 코드)
//   M3b-2(T33): assess 단계 저장 결과의 grade 가 D/HOLD(grading_rules.closing_grades)면 awaiting_approval 대신 completed(AC-05).
//   참고문서가 있으면 작업 도구(analyze_task·score_suitability)는 모든 문서를 불러온(extract_document — 불러오면서 마스킹까지) 뒤에만
//   실행한다(docs_not_loaded, 비치명 — plan 이 다음 반복에서 불러오게). 실패한 문서(failed)는 건너뛴다(§5 "문서 추출 실패").
//   재작업 1(F2): plan 인자에서 도구 스키마 밖 키는 버리고(normalizeActions), plan 응답 스키마의 args 키를 단계 도구 것으로 좁힌다.
// 부분 결과: 실패해도 state(초안 포함)를 저장한 뒤 끝낸다. 최종 error 로그는 실행 종료 전에 남긴다(run_logs 는 running 일 때만 기록 가능).
// =============================================================================
import { maskPii, toMaskedText, mergeFindings, type PiiFinding } from '../pii/mask.ts';
import { validate, summarizeErrors, toGeminiSchema, type JsonSchema } from '../schema/validate.ts';
import { ACTIVE, SCHEMAS } from '../prompts/index.gen.ts';
import { isClosingGrade } from '../rules/grading.ts';
import { renderPrompt } from './prompt.ts';
import { schemaAppendix, type LlmCallResult, type LlmRequest } from '../llm/gateway.ts';
import {
  argsHash, buildStateView, STAGE_ARTIFACT,
  type AnswerItem, type MaskedInputs, type RunState, type RunStatus,
} from './state.ts';

// -----------------------------------------------------------------------------
// 설정 (작업표 C13)
// -----------------------------------------------------------------------------
export interface LoopConfig {
  maxIterations: number;
  maxActions: number;
  tokenBudget: number;
  stageTimeoutMs: number;
  historyItems: number;
}

export const DEFAULT_LOOP_CONFIG: Readonly<LoopConfig> = Object.freeze({
  maxIterations: 6,
  maxActions: 3,
  tokenBudget: 80_000,
  stageTimeoutMs: 120_000,
  historyItems: 8,
});

// -----------------------------------------------------------------------------
// 도구 인터페이스
// -----------------------------------------------------------------------------
export interface RawInputs {
  task_name: string;
  problem: string;
  goal: string | null;
  answers: AnswerItem[];
  /** M3b-2: 단계 입력(승인된 앞 단계 결과 — 저장 때 이미 마스킹된 값). 메모리에만, state·로그에 넣지 않는다 */
  context?: StageContext;
}

export interface StageContext {
  analysis?: Record<string, unknown> | null;
  analysis_version?: number | null;
  assessment?: Record<string, unknown> | null;
  assessment_version?: number | null;
  /** 살아 있는 참고문서 이름(PRD 단계 출처 판단용, C30) */
  doc_names?: string[];
}

/** extract_document 가 쓰는 문서 읽기(사용자 토큰·RLS). text = documents.masked_text(업로드 때 마스킹된 값) */
export type DocReadResult =
  | { ok: true; doc_id: string; file_name: string; type_tag: string; text: string; char_count: number }
  | { ok: false; code: 'not_found' | 'forbidden' | 'internal'; db_code?: string | null };

export type SaveArtifactResult =
  | { ok: true; artifact_id: string; version: number }
  | { ok: false; code: string; db_code: string | null };

export interface ToolContext {
  state: RunState;
  iteration: number;
  /** 사용자 입력 원문(메모리에만, state·로그에 넣지 않는다) */
  raw: RawInputs;
  /** 토큰이 집계되는 LLM 호출(게이트웨이) */
  llm(req: Omit<LlmRequest, 'deadline'>): Promise<LlmCallResult>;
  saveArtifact(stage: string, payload: Record<string, unknown>): Promise<SaveArtifactResult>;
  now(): number;
  /** M3b-2: 참고문서 읽기(없으면 extract_document 가 internal) */
  readDocument?(docId: string): Promise<DocReadResult>;
}

export type ToolResult =
  | { ok: true; summary: string; observe: Record<string, unknown> }
  | { ok: false; error_code: string; message: string; fatal: boolean; observe?: Record<string, unknown> };

export type ToolImpl = (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;

// -----------------------------------------------------------------------------
// 로그·의존성
// -----------------------------------------------------------------------------
export interface LoopLogEntry {
  type: 'plan' | 'tool_call' | 'observe' | 'error';
  tool?: string | null;
  summary: string;
  payload?: Record<string, unknown>;
  latency_ms?: number | null;
  tokens_in?: number;
  tokens_out?: number;
}

export interface LoopDeps {
  now(): number;
  /** 게이트웨이 generate (deadline 포함 요청) */
  llm(req: LlmRequest): Promise<LlmCallResult>;
  tools: Record<string, ToolImpl>;
  isCancelled(): Promise<boolean>;
  /** runs.state·iteration·tokens·heartbeat 저장. false = run 이 더 이상 running 이 아님(외부에서 종료됨) */
  persist(state: RunState): Promise<boolean>;
  log(entry: LoopLogEntry): Promise<void>;
  saveArtifact(stage: string, payload: Record<string, unknown>): Promise<SaveArtifactResult>;
  /** M3b-2: 참고문서 읽기(사용자 토큰) */
  readDocument?(docId: string): Promise<DocReadResult>;
}

export interface LoopResult {
  status: Exclude<RunStatus, 'running'>;
  error_code: string | null;
  error_message: string | null;
  audit_action: string | null;
  /** 외부에서 이미 종료됨(abandoned 정리·취소 등) — agent_finish_run 을 부르지 않는다 */
  gone?: boolean;
}

// -----------------------------------------------------------------------------
// 오류 코드 -> 사용자 문구(runs.error_message, 한국어 ≤200자, 계약 "오류 토큰 → 화면 문구")
// -----------------------------------------------------------------------------
export const ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  max_iterations: '실행이 반복 횟수 제한(6회)에 걸려 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요.',
  loop_stall: '같은 작업이 반복되어(반복 정체) 실행을 중단했습니다. 다시 시도해 주세요.',
  timeout: '실행 시간 제한(120초)에 걸려 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요.',
  token_budget: '단계 토큰 예산을 넘어 중단했습니다. 부분 결과를 확인하고 다시 시도해 주세요.',
  invalid_output: 'AI 응답 형식이 올바르지 않아 중단했습니다(원문은 실행 로그에서 확인).',
  model_not_found: '모델을 찾을 수 없어 3회 재시도 후 중단했습니다. 관리자에게 모델 설정 확인을 요청해 주세요.',
  invalid_key: 'LLM API 키가 유효하지 않아 중단했습니다. 관리자에게 문의해 주세요.',
  rate_limited: '요청이 많아 실행을 중단했습니다. 잠시 뒤 다시 시도해 주세요.',
  quota_exhausted: 'LLM 제공자의 일일 사용 한도에 도달해 중단했습니다. 내일 다시 시도해 주세요.',
  user_daily_limit: '오늘 사용할 수 있는 실행 한도를 모두 썼습니다. 내일 다시 시도해 주세요.',
  daily_limit: '서비스 전체 일일 호출 한도에 도달했습니다. 내일 다시 시도해 주세요.',
  provider_error: 'LLM 제공자 오류로 중단했습니다. 잠시 뒤 다시 시도해 주세요.',
  network: 'LLM 제공자에 연결하지 못해 중단했습니다. 잠시 뒤 다시 시도해 주세요.',
  provider_not_implemented: '지원하지 않는 LLM 제공자 설정입니다. 관리자에게 문의해 주세요.',
  pii_unmasked: '개인정보 보호 검사에 걸려 전송을 중단했습니다.',
  setting_missing: '실행에 쓰던 LLM 설정이 삭제되어 중단했습니다. 다시 시도해 주세요.',
  no_key: 'LLM 설정에 키가 없어 중단했습니다. 관리자에게 문의해 주세요.',
  stale_input: '실행 중에 앞 단계 내용이 바뀌어 저장하지 않았습니다. 새로고침 후 다시 실행해 주세요.',
  stage_locked: '앞 단계 승인이 풀려 저장하지 않았습니다. 새로고침해 주세요.',
  project_deleted: '삭제된 작업이라 저장하지 않았습니다.',
  forbidden: '권한이 없어 실행을 중단했습니다.',
  grade_not_eligible: '판정 등급(D·보류)이 PRD 생성 대상이 아니어서 중단했습니다.',
  invalid_input: '입력 형식이 올바르지 않아 중단했습니다. STEP 1 입력을 확인해 주세요.',
  cancelled: '사용자가 실행을 취소했습니다.',
  internal: '서버 오류로 실행을 중단했습니다. 다시 시도해 주세요.',
});

export function messageFor(code: string): string {
  return ERROR_MESSAGES[code] ?? ERROR_MESSAGES.internal;
}

// -----------------------------------------------------------------------------
// 스키마·도구 목록
// -----------------------------------------------------------------------------
const PLAN_SCHEMA = SCHEMAS['plan'] as JsonSchema;
const TOOL_ARGS = (PLAN_SCHEMA['x-tool-args'] ?? {}) as Record<string, JsonSchema>;
const TOOL_DOCS = (PLAN_SCHEMA['x-tool-docs'] ?? {}) as Record<string, string>;
const STAGE_TOOLS = (PLAN_SCHEMA['x-stage-tools'] ?? {}) as Record<string, string[]>;

/** 이 단계에서 루프가 실행할 수 있는 도구(단계 목록 ∩ 구현된 도구). 참고문서가 없으면 extract_document 제외. */
export function stageTools(state: RunState, implemented: Record<string, ToolImpl>): string[] {
  const list = Array.isArray(STAGE_TOOLS[state.stage]) ? STAGE_TOOLS[state.stage] : [];
  return list.filter((t) => Object.prototype.hasOwnProperty.call(implemented, t) &&
    !(t === 'extract_document' && state.docs.length === 0));
}

function argsSummary(schema: JsonSchema | undefined): string {
  const props = (schema?.properties ?? {}) as Record<string, JsonSchema>;
  const req = new Set((schema?.required ?? []) as string[]);
  const parts = Object.entries(props).map(([k, s]) => {
    const en = Array.isArray(s.enum) ? `: ${(s.enum as string[]).join('|')}` : s.pattern ? ': uuid' : '';
    return `${k}${req.has(k) ? '' : '?'}${en}`;
  });
  return `{${parts.join(', ')}}`;
}

export function toolsText(tools: string[]): string {
  return tools.map((t) => `- ${t}: ${TOOL_DOCS[t] ?? ''} / args: ${argsSummary(TOOL_ARGS[t])}`).join('\n');
}

/**
 * Gemini 에 보낼 plan 응답 스키마: tool enum 을 현재 단계 도구로 좁힌다(서버 검증은 원래 plan.json 으로).
 * M3b-2 재작업 1(F2): args 는 모든 도구의 키를 합친 객체라 모델이 쓰지 않는 키(kind·stage·pattern)를 채워 넣는다
 * → args.properties 도 이 단계 도구가 쓰는 키로 좁힌다(예: analyze·assess 에는 pattern 없음).
 */
export function planResponseSchema(tools: string[]): JsonSchema {
  const copy = JSON.parse(JSON.stringify(PLAN_SCHEMA)) as JsonSchema;
  const item = (((copy.properties as JsonSchema).actions as JsonSchema).items as JsonSchema).properties as Record<string, JsonSchema>;
  item.tool.enum = tools.slice();
  const used = new Set(tools.flatMap((t) => Object.keys(((TOOL_ARGS[t]?.properties ?? {}) as Record<string, unknown>))));
  const props = (item.args.properties ?? {}) as Record<string, JsonSchema>;
  item.args.properties = Object.fromEntries(Object.entries(props).filter(([k]) => used.has(k)));
  return toGeminiSchema(copy);
}

/**
 * M3b-2 재작업 1(F2): plan 인자 정리. 검사(checkActions) 전에
 *   1) 그 도구 인자 스키마에 없는 키를 버린다(값은 쓰지 않음, 로그에는 키 이름만 dropped_keys).
 *      도구는 자기 키만 읽고, 남은 키는 그대로 스키마(enum·pattern·required)·단계 일치 검사를 받으므로 권한이 넓어지지 않는다.
 *      필수 키 누락·형식 오류·다른 단계 kind/stage 는 여전히 invalid_args.
 *   2) mask_pii target=doc 인데 doc_id 가 없으면 target=all(입력·불러온 문서 전부, 멱등)로 바꾼다.
 * 모르는 도구는 건드리지 않는다(checkActions 가 invalid_tool).
 */
export interface ActionFix {
  index: number;
  tool: string;
  dropped_keys: string[];
  normalized?: string;
}
export function normalizeActions(actions: PlanAction[]): { actions: PlanAction[]; fixes: ActionFix[] } {
  const fixes: ActionFix[] = [];
  const out = actions.map((a, index) => {
    const schema = TOOL_ARGS[a?.tool];
    if (!schema || !a.args || typeof a.args !== 'object' || Array.isArray(a.args)) return a;
    const allowedKeys = new Set(Object.keys((schema.properties ?? {}) as Record<string, unknown>));
    const args: Record<string, unknown> = {};
    const dropped: string[] = [];
    for (const [k, v] of Object.entries(a.args)) {
      if (allowedKeys.has(k)) args[k] = v;
      else dropped.push(k.slice(0, 40));
    }
    let normalized: string | undefined;
    if (a.tool === 'mask_pii' && args.target === 'doc' && typeof args.doc_id !== 'string') {
      args.target = 'all';
      normalized = 'target doc(doc_id 없음) -> all';
    }
    if (dropped.length || normalized) fixes.push({ index, tool: a.tool, dropped_keys: dropped.slice(0, 10), ...(normalized ? { normalized } : {}) });
    return { tool: a.tool, args };
  });
  return { actions: out, fixes };
}

// -----------------------------------------------------------------------------
// JSON 출력 파싱 (```json 울타리 허용)
// -----------------------------------------------------------------------------
export function parseJsonOutput(text: string): { ok: true; value: unknown } | { ok: false } {
  let t = (text ?? '').trim();
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(t);
  if (fence) t = fence[1].trim();
  if (!t) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(t) };
  } catch {
    return { ok: false };
  }
}

/** 원문을 로그에 남길 때: 마스킹 + 2,000자 */
export function rawForLog(text: string): string {
  const m = maskPii(String(text ?? '')).masked_text;
  return m.length > 2000 ? m.slice(0, 2000) + '…' : m;
}

/**
 * LLM 에 JSON 을 요청하고 검증한다. 파싱·스키마 실패 시 오류 목록을 넣어 1회 재요청(§6.3). 두 번째도 실패면 invalid_output.
 * tokens 는 성공·실패 모두 집계해 돌려준다.
 */
export async function requestJson(
  llm: (req: Omit<LlmRequest, 'deadline'>) => Promise<LlmCallResult>,
  base: Omit<LlmRequest, 'deadline' | 'messages'> & { user: ReturnType<typeof toMaskedText> },
  schema: JsonSchema,
): Promise<
  | { ok: true; value: Record<string, unknown>; latencyMs: number; reasked: boolean; schemaFallback?: boolean }
  | { ok: false; code: string; latencyMs: number; raw?: string; errors?: string[]; httpStatus?: number; detail?: Record<string, unknown>; schemaFallback?: boolean }
> {
  const messages = [{ role: 'user' as const, content: base.user }];
  let latency = 0;
  let req = base;
  let fellBack = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await llm({ ...req, messages: messages.slice() });
    latency += r.latencyMs;
    if (!r.ok) {
      const f: { ok: false; code: string; latencyMs: number; httpStatus?: number; detail?: Record<string, unknown>; schemaFallback?: boolean } =
        { ok: false, code: r.errorCode, latencyMs: latency, httpStatus: r.httpStatus, detail: r.detail };
      if (fellBack) f.schemaFallback = true;
      return f;
    }
    if (r.schemaFallback && req.responseSchema && !fellBack) {
      // 재작업 1: 스키마가 거부된 호출이면 재요청도 스키마 없이 JSON 모드 + 형식 안내로 보낸다(다시 400 을 맞지 않게)
      fellBack = true;
      req = { ...req, system: req.system + schemaAppendix(req.responseSchema), responseSchema: undefined, jsonMode: true, schemaFallback: false };
    }
    const parsed = parseJsonOutput(r.text);
    let errors: string[];
    if (!parsed.ok) {
      errors = ['/ JSON 파싱 실패(JSON 객체 하나만 출력해야 함)'];
    } else {
      const v = validate(schema, parsed.value);
      if (v.valid) {
        const okr: { ok: true; value: Record<string, unknown>; latencyMs: number; reasked: boolean; schemaFallback?: boolean } =
          { ok: true, value: parsed.value as Record<string, unknown>, latencyMs: latency, reasked: attempt > 0 };
        if (fellBack) okr.schemaFallback = true;
        return okr;
      }
      errors = summarizeErrors(v, 10);
    }
    if (attempt === 1) {
      return { ok: false, code: 'invalid_output', latencyMs: latency, raw: rawForLog(r.text), errors, ...(fellBack ? { schemaFallback: true } : {}) };
    }
    messages.push({ role: 'model' as const, content: toMaskedText(r.text) } as never);
    messages.push({
      role: 'user' as const,
      content: toMaskedText(
        '직전 출력이 형식 규칙에 맞지 않습니다. 오류: ' + errors.join('; ') +
        '\n같은 규칙에 따라 고친 JSON 객체 하나만 다시 출력하세요.',
      ),
    });
  }
  return { ok: false, code: 'invalid_output', latencyMs: latency };
}

// -----------------------------------------------------------------------------
// plan 검증 (스키마 통과 뒤 단계 화이트리스트·도구 인자·참조)
// -----------------------------------------------------------------------------
export interface PlanAction {
  tool: string;
  args: Record<string, unknown>;
}

export function checkActions(actions: PlanAction[], state: RunState, allowed: string[]):
  { ok: true } | { ok: false; code: 'invalid_tool' | 'invalid_args'; index: number; message: string } {
  const kind = STAGE_ARTIFACT[state.stage];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    if (!allowed.includes(a.tool)) {
      return { ok: false, code: 'invalid_tool', index: i, message: `이 단계에서 쓸 수 없는 도구: ${a.tool}` };
    }
    const argSchema = TOOL_ARGS[a.tool];
    if (!argSchema) return { ok: false, code: 'invalid_tool', index: i, message: `인자 규칙이 없는 도구: ${a.tool}` };
    const v = validate(argSchema, a.args);
    if (!v.valid) return { ok: false, code: 'invalid_args', index: i, message: `${a.tool} 인자 오류: ${summarizeErrors(v, 3).join('; ')}` };
    if (a.tool === 'mask_pii' && a.args.target === 'doc' && typeof a.args.doc_id !== 'string') {
      return { ok: false, code: 'invalid_args', index: i, message: 'mask_pii target=doc 에는 doc_id 가 필요합니다' };
    }
    if (typeof a.args.doc_id === 'string' && !state.docs.some((d) => d.doc_id === a.args.doc_id)) {
      return { ok: false, code: 'invalid_args', index: i, message: `${a.tool}: state 에 없는 doc_id` };
    }
    for (const k of ['kind', 'stage'] as const) {
      if (typeof a.args[k] === 'string' && a.args[k] !== kind) {
        return { ok: false, code: 'invalid_args', index: i, message: `${a.tool}: ${k} 는 현재 단계 산출물(${kind})이어야 합니다` };
      }
    }
  }
  return { ok: true };
}

// -----------------------------------------------------------------------------
// 입력 마스킹 (반복 0 자동 실행, mask_pii 도구도 같은 함수를 쓴다)
// -----------------------------------------------------------------------------
export function maskInputs(raw: RawInputs): MaskedInputs {
  const finds: PiiFinding[][] = [];
  const m = (s: string) => {
    const r = maskPii(s);
    finds.push(r.findings);
    return r.masked_text;
  };
  const task_name = m(raw.task_name ?? '');
  const problem = m(raw.problem ?? '');
  const goal = typeof raw.goal === 'string' ? m(raw.goal) : null;
  const answers = (raw.answers ?? []).map((a) => ({
    question_id: m(String(a.question_id ?? '')),
    question: m(String(a.question ?? '')),
    answer: m(String(a.answer ?? '')),
  }));
  return { masked: true, task_name, problem, goal, answers, findings: mergeFindings(...finds) };
}

// -----------------------------------------------------------------------------
// 루프
// -----------------------------------------------------------------------------
class Stop {
  readonly result: LoopResult;
  constructor(result: LoopResult) {
    this.result = result;
  }
}

function stopWith(status: LoopResult['status'], code: string | null, audit: string | null = null): Stop {
  return new Stop({ status, error_code: code, error_message: code ? messageFor(code) : null, audit_action: audit });
}

const FATAL_AUDIT: Readonly<Record<string, string>> = Object.freeze({ forbidden: 'run.permission_denied' });

export async function runLoop(
  state: RunState,
  raw: RawInputs,
  deps: LoopDeps,
  config: LoopConfig = DEFAULT_LOOP_CONFIG,
  startedAt?: number,
): Promise<LoopResult> {
  const t0 = startedAt ?? deps.now();
  const deadline = t0 + config.stageTimeoutMs;
  const planVersion = ACTIVE?.stages?.[state.stage]?.plan as string | undefined;
  const planParams = (planVersion ? ACTIVE?.params?.[planVersion] : null) ?? {};
  const stageGoal = (ACTIVE?.stages?.[state.stage]?.stage_goal as string | undefined) ?? '';

  // 토큰 집계 LLM (도구와 plan 공용)
  const countedLlm = async (req: Omit<LlmRequest, 'deadline'>): Promise<LlmCallResult> => {
    const r = await deps.llm({ ...req, deadline });
    if (r.ok) {
      state.tokens.input += r.tokens.input;
      state.tokens.output += r.tokens.output;
    }
    return r;
  };
  const ctxBase = (iteration: number): ToolContext => ({
    state, iteration, raw, llm: countedLlm, saveArtifact: deps.saveArtifact, now: deps.now, readDocument: deps.readDocument,
  });

  const safeLog = async (e: LoopLogEntry) => {
    try {
      await deps.log(e);
    } catch {
      // 로그 실패가 실행을 멈추지 않는다(logger 가 진단 코드를 남긴다)
    }
  };

  const persist = async () => {
    const alive = await deps.persist(state);
    if (!alive) throw new Stop({ status: 'failed', error_code: null, error_message: null, audit_action: null, gone: true });
  };

  const checkCancel = async () => {
    if (await deps.isCancelled()) throw stopWith('cancelled', 'cancelled');
  };
  const checkTime = () => {
    if (deps.now() >= deadline) throw stopWith('failed', 'timeout');
  };
  const checkBudget = () => {
    if (state.tokens.input + state.tokens.output > config.tokenBudget) throw stopWith('failed', 'token_budget');
  };

  let lastExecuted: { tool: string; hash: string } | null = null;

  try {
    if (!planVersion) throw stopWith('failed', 'internal');
    const allowed = stageTools(state, deps.tools);
    if (allowed.length === 0) throw stopWith('failed', 'internal');

    await checkCancel();

    // ---- 반복 0: 입력 자동 마스킹 ----
    if (!(state.inputs as MaskedInputs).masked) {
      const args = { target: 'input', auto: true };
      await safeLog({ type: 'tool_call', tool: 'mask_pii', summary: '입력 개인정보 마스킹(자동, LLM 전송 전)', payload: { iteration: 0, args } });
      const t = deps.now();
      state.inputs = maskInputs(raw);
      const findings = (state.inputs as MaskedInputs).findings;
      state.tool_history.push({ iteration: 0, tool: 'mask_pii', args: { target: 'input' }, args_hash: argsHash('mask_pii', { target: 'input' }), ok: true, note: findingsNote(findings) });
      await safeLog({
        type: 'observe', tool: 'mask_pii', summary: `입력 마스킹 완료: ${findingsNote(findings)}`,
        payload: { iteration: 0, ok: true, target: 'input', findings, masked: true }, latency_ms: Math.max(0, deps.now() - t),
      });
      await persist();
    }

    for (let iteration = state.iteration + 1; iteration <= config.maxIterations; iteration++) {
      await checkCancel();
      checkTime();
      checkBudget();

      // ---- plan ----
      const view = buildStateView(state, { maxIterations: config.maxIterations, historyItems: config.historyItems });
      const prompt = renderPrompt(planVersion, {
        stage: state.stage,
        stage_goal: stageGoal,
        tools: toolsText(allowed),
        max_actions: String(config.maxActions),
        max_iterations: String(config.maxIterations),
      }, { state_view: JSON.stringify(view, null, 1) });
      const before = { ...state.tokens };
      const pr = await requestJson(countedLlm, {
        purpose: 'plan',
        system: prompt.system,
        user: prompt.user,
        responseSchema: planResponseSchema(allowed),
        temperature: typeof planParams.temperature === 'number' ? planParams.temperature : 0,
        maxTokens: typeof planParams.max_output_tokens === 'number' ? planParams.max_output_tokens : 1024,
        thinking: planParams.thinking === 'low' ? 'low' : 'default',
      }, PLAN_SCHEMA);
      const tokIn = state.tokens.input - before.input;
      const tokOut = state.tokens.output - before.output;
      state.iteration = iteration;

      if (!pr.ok) {
        if (pr.code === 'invalid_output') {
          await safeLog({
            type: 'error', tool: null, summary: 'plan 응답이 JSON 형식 규칙에 2회 맞지 않아 중단합니다.',
            payload: { iteration, error_code: 'invalid_output', errors: pr.errors ?? [], raw: pr.raw ?? '' },
            latency_ms: pr.latencyMs, tokens_in: tokIn, tokens_out: tokOut,
          });
          throw stopWith('failed', 'invalid_output');
        }
        if (pr.httpStatus !== undefined || pr.detail?.provider_detail) {
          // 재작업 1: Provider 진단(http_status·정제된 provider_detail)을 남긴다. 원문 본문 없음
          await safeLog({
            type: 'error', tool: null, summary: `plan LLM 호출 실패(${pr.code})`,
            payload: { iteration, error_code: pr.code, http_status: pr.httpStatus ?? null, ...(pr.detail ?? {}) },
            latency_ms: pr.latencyMs, tokens_in: tokIn, tokens_out: tokOut,
          });
        }
        throw stopWith(pr.code === 'cancelled' ? 'cancelled' : 'failed', pr.code, FATAL_AUDIT[pr.code] ?? null);
      }

      const raw = pr.value as { reason: string; actions: PlanAction[] };
      const norm = normalizeActions(raw.actions);
      const plan = { reason: raw.reason, actions: norm.actions };
      await safeLog({
        type: 'plan', tool: null, summary: plan.reason,
        // actions = LLM 원래 출력(진단용), arg_fixes = 버린 키 이름·정규화(값 없음)
        payload: { iteration, reason: plan.reason, actions: raw.actions, reasked: pr.reasked, ...(norm.fixes.length ? { arg_fixes: norm.fixes } : {}) },
        latency_ms: pr.latencyMs, tokens_in: tokIn, tokens_out: tokOut,
      });
      checkBudget();

      const check = checkActions(plan.actions, state, allowed);
      if (!check.ok) {
        state.last_error = `${check.code}: ${check.message}`;
        state.errors.push({ iteration, code: check.code, message: check.message.slice(0, 200) });
        await safeLog({
          type: 'error', tool: plan.actions[check.index]?.tool ?? null,
          summary: `계획 거부(${check.code}): 실행하지 않음 — ${check.message}`.slice(0, 300),
          payload: { iteration, error_code: check.code, index: check.index },
        });
        await persist();
        continue;
      }

      // ---- act / observe ----
      state.last_error = null;
      for (const action of plan.actions) {
        await checkCancel();
        checkTime();
        const h = argsHash(action.tool, action.args);
        if (lastExecuted && lastExecuted.tool === action.tool && lastExecuted.hash === h) {
          await safeLog({
            type: 'error', tool: action.tool, summary: `같은 도구·같은 인자를 연속 실행하려 해 중단합니다(${action.tool}).`,
            payload: { iteration, error_code: 'loop_stall', args: action.args, args_hash: h },
          });
          throw stopWith('failed', 'loop_stall');
        }
        lastExecuted = { tool: action.tool, hash: h };

        const fix = norm.fixes.find((f) => f.index === plan.actions.indexOf(action));
        await safeLog({
          type: 'tool_call', tool: action.tool, summary: `${action.tool} 실행`,
          payload: { iteration, args: action.args, ...(fix ? { dropped_keys: fix.dropped_keys, ...(fix.normalized ? { normalized: fix.normalized } : {}) } : {}) },
        });
        const t = deps.now();
        const tb = { ...state.tokens };
        let res: ToolResult;
        try {
          const pending = WORKER_TOOLS.has(action.tool) ? pendingDocs(state) : [];
          res = pending.length
            ? {
              ok: false, error_code: 'docs_not_loaded', fatal: false,
              message: `참고문서를 먼저 extract_document 로 불러와야 합니다(불러오면 마스킹까지 끝남): ${pending.join(', ')}`,
              observe: { pending_doc_ids: pending },
            }
            : await deps.tools[action.tool](action.args, ctxBase(iteration));
        } catch {
          res = { ok: false, error_code: 'internal', message: '도구 실행 중 오류', fatal: true };
        }
        const latency = Math.max(0, deps.now() - t);
        const ti = state.tokens.input - tb.input;
        const to = state.tokens.output - tb.output;
        const note = res.ok ? res.summary : `${res.error_code}: ${res.message}`;
        state.tool_history.push({ iteration, tool: action.tool, args: action.args, args_hash: h, ok: res.ok, note: note.slice(0, 160) });

        if (res.ok) {
          await safeLog({
            type: 'observe', tool: action.tool, summary: res.summary,
            payload: { iteration, ok: true, ...res.observe }, latency_ms: latency, tokens_in: ti, tokens_out: to,
          });
        } else {
          state.last_error = `${action.tool} ${res.error_code}: ${res.message}`.slice(0, 300);
          state.errors.push({ iteration, code: res.error_code, message: res.message.slice(0, 200) });
          await safeLog({
            type: 'observe', tool: action.tool, summary: `${action.tool} 실패(${res.error_code}): ${res.message}`.slice(0, 300),
            payload: { iteration, ok: false, error_code: res.error_code, ...(res.observe ?? {}) },
            latency_ms: latency, tokens_in: ti, tokens_out: to,
          });
          if (res.fatal) {
            const status = res.error_code === 'cancelled' ? 'cancelled' : 'failed';
            throw stopWith(status, res.error_code, FATAL_AUDIT[res.error_code] ?? null);
          }
          break; // 묶음의 남은 도구는 실행하지 않는다
        }
        checkBudget();
      }

      await persist();
      checkBudget();

      // ---- 종료 판정 ----
      if (state.draft && state.draft.status === 'saved') {
        // AC-05: 판정이 D/보류면 사람 승인 대기가 아니라 종료(부적합 리포트 저장). 승인 ②는 같은 run 에 approval 로그를 남긴다(T21)
        const closing = state.stage === 'assess' && isClosingGrade(state.draft.payload?.grade);
        return { status: closing ? 'completed' : 'awaiting_approval', error_code: null, error_message: null, audit_action: null };
      }
    }
    throw stopWith('failed', 'max_iterations');
  } catch (e) {
    const stop = e instanceof Stop ? e : stopWith('failed', 'internal');
    const r = stop.result;
    if (r.gone) return r;
    // 취소로 끝나는 경로라도 이미 취소 요청이 있으면 cancelled 로 맞춘다
    if (r.status === 'failed' && r.error_code !== 'cancelled' && (await safeCancelled(deps))) {
      r.status = 'cancelled';
      r.error_code = 'cancelled';
      r.error_message = messageFor('cancelled');
      r.audit_action = null;
    }
    // 부분 결과 저장 + 최종 로그(종료 전)
    try {
      state.last_error = r.error_code;
      const alive = await deps.persist(state);
      if (!alive) return { ...r, gone: true };
    } catch {
      // 저장 실패해도 종료는 진행
    }
    await safeLog({
      type: 'error', tool: null,
      summary: (r.error_message ?? '실행 종료').slice(0, 300),
      payload: { iteration: state.iteration, error_code: r.error_code, final: true, status: r.status, tokens: state.tokens },
    });
    return r;
  }
}

/** 참고문서를 다 읽고 마스킹해야 실행하는 작업 도구 */
export const WORKER_TOOLS: ReadonlySet<string> = new Set(['analyze_task', 'score_suitability']);

/** 아직 불러오지 않았거나 마스킹하지 않은 문서 id(실패한 문서는 제외) */
export function pendingDocs(state: RunState): string[] {
  return state.docs.filter((d) => !d.failed && (!d.extracted || !d.masked)).map((d) => d.doc_id);
}

async function safeCancelled(deps: LoopDeps): Promise<boolean> {
  try {
    return await deps.isCancelled();
  } catch {
    return false;
  }
}

export function findingsNote(findings: PiiFinding[]): string {
  if (!findings.length) return '탐지 0건';
  return findings.map((f) => `${f.type} ${f.count}`).join(', ');
}
