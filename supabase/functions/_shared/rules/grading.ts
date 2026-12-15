// =============================================================================
// 규칙 엔진: 판정 등급 계산 (PRD §6.2 "등급은 코드", M3b-T22) — 순수 TS(Deno·npm import 없음, Node 24 로 테스트)
//
// 입력: score_suitability LLM 출력(score_suitability.output.json 검증 통과 값) + 원문(마스킹된 요청·답변·문서)
// 출력: assessment payload(assessment.payload.json, report_md·adjustment 제외)
// 규칙 데이터: grading_rules.json (rules_version grading.v1) — 숫자 경계·키워드·문구는 모두 그 파일에서 읽는다.
//
// 순서 (legacy reference/legacy/agent.js applyFeasibilityGuardrails·isHardStopTask 이식 + 새 계산식):
//   1. 단위: 같은 no 는 처음 것만. 단위 status '확인'인데 evidence 가 원문에 없으면 '추정' + 접두(legacy)
//   2. 점수: 단위가 없는 점수 버림(orphan_score), 같은 단위·기준 중복은 처음 것만,
//            미확인 -> 0, 범위 밖 -> 1~5 로 자름(score_range), '확인'인데 원문 인용이 없으면 '추정'·evidence ''(evidence_downgrade),
//            빠진 기준 -> 미확인 0(missing_criterion), C1~C8 순서
//   3. hard_stop = LLM hint ∨ decision_type ∈ hard_stop_decision_types ∨ (이름에 키워드 ∧ 예외 키워드 없음).
//      hint 가 false 여도 코드 조건이 참이면 true(인젝션으로 hint 를 끄는 것을 막음)
//      Hard-stop 단위의 verdict 가 허용 밖이면 'Agent 준비 + 사람 결정'
//   4. 단위 등급(formula.unit), Hard-stop 이면 A -> B
//   5. 대표 등급(formula.task), 신뢰도(confidence), 질문 중복 제거·5개, 근거 문장(rationale_templates)
// LLM 이 낸 등급·신뢰도 키는 입력 스키마에 없으므로 여기까지 올 수 없다(additionalProperties false).
// =============================================================================
import { SCHEMAS } from '../prompts/index.gen.ts';

type Obj = Record<string, unknown>;
export type Grade = 'A' | 'B' | 'C' | 'D' | 'HOLD';

export interface GradingRules {
  rules_version: string;
  criteria: { code: string; name: string; high: string; low: string }[];
  hard_stop_keywords: string[];
  hard_stop_exempt_keywords: string[];
  hard_stop_decision_types: string[];
  hard_stop_allowed_verdicts: string[];
  grades: Record<string, { name: string; meaning: string; prd: string; prd_focus: string }>;
  grade_codes: Record<string, string>;
  grade_labels: Record<string, string>;
  prd_grades: string[];
  closing_grades: string[];
  unit_grade_verdict: Record<string, string>;
  formula: {
    gate_criteria: string[];
    unit: {
      hold_if_known_below: number;
      d_if_avg_below: number;
      d_if_gate_low_count_at_least: number;
      d_gate_low_max_score: number;
      a_if_avg_at_least: number;
      a_if_min_at_least: number;
      b_if_avg_at_least: number;
      b_if_gate_min_at_least: number;
      hard_stop_cap: string;
    };
    task: {
      hold_if_no_units: boolean;
      hold_if_unknown_ratio_at_least: number;
      hold_if_hold_unit_share_at_least: number;
      d_if_d_share_at_least: number;
      a_if_a_share_at_least: number;
      a_forbidden_unit_grades: string[];
      b_if_ab_share_at_least: number;
      a_with_hard_stop: string;
    };
  };
  confidence: {
    low_if_unknown_ratio_at_least: number;
    medium_if_unknown_ratio_at_least: number;
    medium_if_estimated_ratio_at_least: number;
  };
  questions: { max: number; dedupe_similarity_above: number };
  rule_log_types: Record<string, string>;
  rationale_templates: string[];
}

export const RULES = SCHEMAS['grading_rules'] as unknown as GradingRules;
export const CODES: readonly string[] = RULES.criteria.map((c) => c.code);
export const RULE_LOG_MAX = 100;
const EPS = 1e-9;
const DEFAULT_HS_REASON = '승인·결정 성격의 작업 (자동 판별: 사람 확인 필요)';
const DOWNGRADE_PREFIX = '(원문에서 인용 확인 불가)';

// -----------------------------------------------------------------------------
// 원문 인용 확인 (legacy core.js evidenceInSource 이식 + NFKC: 프롬프트가 꺾쇠를 전각으로 바꿔 넣으므로 둘 다 같게)
// -----------------------------------------------------------------------------
const NORM_DROP_RE = /[\s"'“”‘’.,·…()[\]~!?:;\-]/g;

export function normText(s: unknown): string {
  return String(s ?? '').normalize('NFKC').replace(NORM_DROP_RE, '').toLowerCase();
}

export function evidenceInSource(evidence: unknown, source: string, normalizedSource?: string): boolean {
  const ev = normText(evidence);
  if (!ev) return false;
  const src = normalizedSource ?? normText(source);
  if (src.includes(ev)) return true;
  const pieces = String(evidence ?? '').split(/…|\.\.\.|\//).map(normText).filter((p) => p.length >= 4);
  return pieces.length > 0 && pieces.every((p) => src.includes(p));
}

/** 2*LCS/(|a|+|b|) — legacy similarity(정규화 문자열) */
export function lcsSimilarity(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  const dp = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return (2 * dp[b.length]) / (a.length + b.length);
}

// -----------------------------------------------------------------------------
// rule_log
// -----------------------------------------------------------------------------
export interface RuleLogEntry { code: string; type: string; where: string; content: string }

function cut(s: unknown, n: number): string {
  const t = String(s ?? '').replace(/[\r\n]+/g, ' ');
  return [...t].length > n ? [...t].slice(0, n - 1).join('') + '…' : t;
}

export function ruleLogger(types: Record<string, string> = RULES.rule_log_types) {
  const list: RuleLogEntry[] = [];
  let dropped = 0;
  return {
    list,
    get dropped() { return dropped; },
    add(code: string, where: string, content: string) {
      if (list.length >= RULE_LOG_MAX) { dropped++; return; }
      list.push({ code, type: cut(types[code] ?? code, 80), where: cut(where, 120), content: cut(content, 300) });
    },
  };
}

// -----------------------------------------------------------------------------
// Hard-stop 판별
// -----------------------------------------------------------------------------
export function hardStopSources(unit: { name?: unknown; decision_type?: unknown; hard_stop_hint?: unknown }, rules: GradingRules = RULES): string[] {
  const src: string[] = [];
  const name = String(unit.name ?? '');
  if (unit.hard_stop_hint === true) src.push('llm');
  if (rules.hard_stop_decision_types.includes(String(unit.decision_type ?? ''))) src.push('decision_type');
  if (rules.hard_stop_keywords.some((k) => name.includes(k)) && !rules.hard_stop_exempt_keywords.some((k) => name.includes(k))) {
    src.push('keyword');
  }
  return src;
}

// -----------------------------------------------------------------------------
// 단위 등급 (formula.unit)
// -----------------------------------------------------------------------------
export interface ScoreItem { code: string; score: number; status: string; rationale: string; evidence: string }

export interface UnitGradeResult { grade: Grade; capped: boolean; avg: number; min: number | null; known: number; rule: string }

export function unitGrade(scores: readonly { code: string; score: number; status: string }[], hardStop: boolean, rules: GradingRules = RULES): UnitGradeResult {
  const f = rules.formula.unit;
  const gate = new Set(rules.formula.gate_criteria);
  const known = scores.filter((s) => s.status !== '미확인');
  const vals = known.map((s) => s.score);
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  const min = vals.length ? Math.min(...vals) : null;
  const gateVals = known.filter((s) => gate.has(s.code)).map((s) => s.score);
  const base = { avg, min, known: known.length, capped: false };
  if (known.length < f.hold_if_known_below) return { ...base, grade: 'HOLD', rule: `평가된 기준 ${known.length}개 < ${f.hold_if_known_below}` };
  const gateLow = gateVals.filter((v) => v <= f.d_gate_low_max_score).length;
  if (avg < f.d_if_avg_below - EPS) return { ...base, grade: 'D', rule: `평균 ${avg.toFixed(2)} < ${f.d_if_avg_below}` };
  if (gateLow >= f.d_if_gate_low_count_at_least) {
    return { ...base, grade: 'D', rule: `핵심 기준(${rules.formula.gate_criteria.join('·')}) ${f.d_gate_low_max_score}점 이하 ${gateLow}개` };
  }
  if (avg >= f.a_if_avg_at_least - EPS && (min ?? 0) >= f.a_if_min_at_least) {
    if (hardStop) return { ...base, grade: f.hard_stop_cap as Grade, capped: true, rule: 'A 조건 충족, Hard-stop 이라 B' };
    return { ...base, grade: 'A', rule: `평균 ${avg.toFixed(2)} ≥ ${f.a_if_avg_at_least}, 최저 ${min} ≥ ${f.a_if_min_at_least}` };
  }
  const gateMin = gateVals.length ? Math.min(...gateVals) : null;
  if (avg >= f.b_if_avg_at_least - EPS && (gateMin === null || gateMin >= f.b_if_gate_min_at_least)) {
    return { ...base, grade: 'B', rule: `평균 ${avg.toFixed(2)} ≥ ${f.b_if_avg_at_least}, 핵심 기준 최저 ${gateMin ?? '-'}` };
  }
  return { ...base, grade: 'C', rule: `평균 ${avg.toFixed(2)} (그 밖)` };
}

// -----------------------------------------------------------------------------
// 대표 등급 (formula.task)
// -----------------------------------------------------------------------------
export interface TaskGradeInput { unitGrades: Grade[]; hardStopCount: number; unknown: number; total: number }
export interface TaskGradeResult { grade: Grade; rule: string; log: { code: string; content: string }[]; shares: { a: number; b: number; d: number } }

export function taskGrade(inp: TaskGradeInput, rules: GradingRules = RULES): TaskGradeResult {
  const f = rules.formula.task;
  const n = inp.unitGrades.length;
  const count = (g: Grade) => inp.unitGrades.filter((x) => x === g).length;
  const graded = inp.unitGrades.filter((g) => g !== 'HOLD');
  const gn = graded.length;
  const share = (g: Grade) => (gn ? graded.filter((x) => x === g).length / gn : 0);
  const shares = { a: share('A'), b: share('B'), d: share('D') };
  const unknownRatio = inp.total ? inp.unknown / inp.total : 1;
  const pct = (x: number) => x.toFixed(2);

  if (n === 0 && f.hold_if_no_units) {
    return { grade: 'HOLD', rule: '업무 단위 없음 → 판정 보류', log: [{ code: 'hold_units', content: '업무 단위 0개' }], shares };
  }
  if (unknownRatio >= f.hold_if_unknown_ratio_at_least - EPS) {
    return {
      grade: 'HOLD', rule: `미확인 비율 ${pct(unknownRatio)} ≥ ${f.hold_if_unknown_ratio_at_least} → 판정 보류`,
      log: [{ code: 'hold_unknown', content: `미확인 ${inp.unknown}/${inp.total}` }], shares,
    };
  }
  const holdShare = n ? count('HOLD') / n : 0;
  if (holdShare >= f.hold_if_hold_unit_share_at_least - EPS) {
    return {
      grade: 'HOLD', rule: `판정 보류 단위 비율 ${pct(holdShare)} ≥ ${f.hold_if_hold_unit_share_at_least} → 판정 보류`,
      log: [{ code: 'hold_units', content: `보류 단위 ${count('HOLD')}/${n}` }], shares,
    };
  }
  if (shares.d >= f.d_if_d_share_at_least - EPS) {
    return { grade: 'D', rule: `D 단위 비율 ${pct(shares.d)} ≥ ${f.d_if_d_share_at_least}`, log: [], shares };
  }
  const forbidden = graded.some((g) => f.a_forbidden_unit_grades.includes(g));
  if (shares.a >= f.a_if_a_share_at_least - EPS && !forbidden) {
    if (inp.hardStopCount > 0) {
      return {
        grade: f.a_with_hard_stop as Grade,
        rule: `A 단위 비율 ${pct(shares.a)} ≥ ${f.a_if_a_share_at_least}이나 Hard-stop 단위 ${inp.hardStopCount}개 → ${f.a_with_hard_stop}`,
        log: [{ code: 'a_with_hard_stop', content: `A → ${f.a_with_hard_stop}` }], shares,
      };
    }
    return { grade: 'A', rule: `A 단위 비율 ${pct(shares.a)} ≥ ${f.a_if_a_share_at_least}, B·D 단위 없음`, log: [], shares };
  }
  if (shares.a + shares.b >= f.b_if_ab_share_at_least - EPS) {
    return { grade: 'B', rule: `A+B 단위 비율 ${pct(shares.a + shares.b)} ≥ ${f.b_if_ab_share_at_least}`, log: [], shares };
  }
  return { grade: 'C', rule: `A+B 단위 비율 ${pct(shares.a + shares.b)} < ${f.b_if_ab_share_at_least} (그 밖)`, log: [], shares };
}

export function confidenceOf(unknownRatio: number, estimatedRatio: number, rules: GradingRules = RULES): '높음' | '중간' | '낮음' {
  const c = rules.confidence;
  if (unknownRatio >= c.low_if_unknown_ratio_at_least - EPS) return '낮음';
  if (unknownRatio >= c.medium_if_unknown_ratio_at_least - EPS || estimatedRatio >= c.medium_if_estimated_ratio_at_least - EPS) return '중간';
  return '높음';
}

function fillTemplate(t: string, vars: Record<string, string | number>): string {
  return t.replace(/\{([a-z_A-Z]+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const round4 = (x: number) => Math.round(x * 10000) / 10000;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

// -----------------------------------------------------------------------------
// 전체
// -----------------------------------------------------------------------------
export function isClosingGrade(g: unknown, rules: GradingRules = RULES): boolean {
  return typeof g === 'string' && rules.closing_grades.includes(g);
}

export function gradeAssessment(output: Obj, sourceText: string, rules: GradingRules = RULES): Obj {
  const log = ruleLogger(rules.rule_log_types);
  const srcNorm = normText(sourceText);
  const codes = rules.criteria.map((c) => c.code);

  // ---- 단위 (같은 no 는 처음 것만) ----
  const rawUnits = (Array.isArray(output.units) ? output.units : []) as Obj[];
  const unitsByNo = new Map<number, Obj>();
  for (const u of rawUnits) {
    const no = Number(u?.no);
    if (!Number.isInteger(no) || unitsByNo.has(no)) continue;
    unitsByNo.set(no, u);
  }

  // ---- 점수 묶기 ----
  const scoreMap = new Map<number, Map<string, Obj>>();
  for (const s of (Array.isArray(output.scores) ? output.scores : []) as Obj[]) {
    const no = Number(s?.unit);
    const code = String(s?.code ?? '');
    if (!unitsByNo.has(no)) {
      log.add('orphan_score', `점수 unit ${String(s?.unit)} · ${code}`, `단위 ${String(s?.unit)}이(가) 없어 버림`);
      continue;
    }
    const m = scoreMap.get(no) ?? new Map<string, Obj>();
    if (!m.has(code)) m.set(code, s); // 중복은 처음 것만(legacy)
    scoreMap.set(no, m);
  }

  const units: Obj[] = [];
  const unitGrades: Grade[] = [];
  let total = 0, unknown = 0, estimated = 0, confirmed = 0;
  const hsNames: string[] = [];

  for (const [no, u] of unitsByNo) {
    const name = str(u.name);
    const where = `단위 ${no}. ${name}`;
    let status = str(u.status) || '미확인';
    let evidence = str(u.evidence);
    if (status === '확인' && !evidenceInSource(evidence, sourceText, srcNorm)) {
      log.add('evidence_downgrade', where, `단위 근거: ${evidence || '(빈 인용)'}`);
      status = '추정';
      evidence = `${DOWNGRADE_PREFIX} ${evidence}`.trim();
    }

    const m = scoreMap.get(no) ?? new Map<string, Obj>();
    const scores: ScoreItem[] = [];
    for (const code of codes) {
      const s = m.get(code);
      if (!s) {
        scores.push({ code, score: 0, status: '미확인', rationale: '평가 누락 (자동 보완)', evidence: '' });
        log.add('missing_criterion', where, code);
        continue;
      }
      let st = str(s.status) || '미확인';
      let score = typeof s.score === 'number' && Number.isFinite(s.score) ? Math.trunc(s.score) : 0;
      let ev = str(s.evidence);
      if (st === '미확인') {
        score = 0;
      } else if (!(score >= 1 && score <= 5)) {
        log.add('score_range', `${where} · ${code}`, String(s.score));
        score = Math.min(5, Math.max(1, score));
      }
      if (st === '확인' && !evidenceInSource(ev, sourceText, srcNorm)) {
        log.add('evidence_downgrade', `${where} · ${code}`, `${str(s.rationale)} / 인용: ${ev || '(빈 인용)'}`);
        st = '추정';
        ev = '';
      }
      scores.push({ code, score, status: st, rationale: str(s.rationale), evidence: ev });
    }

    const sources = hardStopSources(u, rules);
    const hardStop = sources.length > 0;
    let hsReason = str(u.hard_stop_reason);
    if (hardStop && !sources.includes('llm')) {
      log.add('hard_stop_detected', where, `코드 판별: ${sources.join('+')}`);
    }
    if (hardStop && !hsReason.trim()) hsReason = DEFAULT_HS_REASON;
    let verdict = str(u.verdict);
    if (hardStop && !rules.hard_stop_allowed_verdicts.includes(verdict)) {
      log.add('hard_stop_verdict', where, `${verdict || '(없음)'} → ${rules.hard_stop_allowed_verdicts[0]}`);
      verdict = rules.hard_stop_allowed_verdicts[0];
    }

    const ug = unitGrade(scores, hardStop, rules);
    if (ug.capped) log.add('unit_hard_stop_cap', where, `A → ${ug.grade}`);
    const suggested = rules.unit_grade_verdict[ug.grade] ?? '';
    if (suggested && suggested !== verdict) log.add('verdict_differs', where, `판정 제안 ${verdict} / 단위 등급 ${ug.grade}(${suggested})`);

    const unk = scores.filter((s) => s.status === '미확인').length;
    total += scores.length;
    unknown += unk;
    estimated += scores.filter((s) => s.status === '추정').length;
    confirmed += scores.filter((s) => s.status === '확인').length;
    if (hardStop) hsNames.push(name);
    unitGrades.push(ug.grade);

    units.push({
      no, name,
      trigger: str(u.trigger), inputs: str(u.inputs), input_form: str(u.input_form) || '미확인', outputs: str(u.outputs),
      decision_type: str(u.decision_type), systems: str(u.systems), actor: str(u.actor), exceptions: str(u.exceptions),
      status, evidence, scores,
      hard_stop: hardStop, hard_stop_source: sources, hard_stop_reason: hardStop ? hsReason : str(u.hard_stop_reason),
      verdict, verdict_reason: str(u.verdict_reason),
      unit_grade: ug.grade, avg: round2(ug.avg), unknown_count: unk,
    });
  }

  // ---- 대표 등급·신뢰도 ----
  const tg = taskGrade({ unitGrades, hardStopCount: hsNames.length, unknown, total }, rules);
  for (const l of tg.log) log.add(l.code, '종합 판정', l.content);
  const unknownRatio = total ? unknown / total : 1;
  const estimatedRatio = total ? estimated / total : 0;
  const confidence = confidenceOf(unknownRatio, estimatedRatio, rules);
  if (confidence === '낮음') log.add('confidence_low', '판정 신뢰도', `미확인 ${unknown}/${total}`);

  // ---- 질문 ----
  const qmax = rules.questions.max;
  const kept: Obj[] = [];
  for (const q of (Array.isArray(output.questions) ? output.questions : []) as Obj[]) {
    const text = str(q?.question);
    if (kept.some((k) => lcsSimilarity(normText(k.question), normText(text)) > rules.questions.dedupe_similarity_above)) {
      log.add('question_duplicate', '확인 질문', text);
      continue;
    }
    kept.push({ question: text, reason: str(q?.reason) });
  }
  for (const q of kept.slice(qmax)) log.add('question_overflow', '확인 질문', str(q.question));
  const questions = kept.slice(0, qmax).map((q, i) => ({ id: `q${i + 1}`, question: q.question, reason: q.reason }));

  // ---- 지표·근거 ----
  const counts = { A: 0, B: 0, C: 0, D: 0, HOLD: 0 } as Record<Grade, number>;
  for (const g of unitGrades) counts[g]++;
  const metrics = {
    units: units.length, scores_total: total, unknown, estimated, confirmed,
    unknown_ratio: round4(Math.min(1, unknownRatio)), estimated_ratio: round4(estimatedRatio),
    grade_counts: counts, share_a: round4(tg.shares.a), share_b: round4(tg.shares.b), share_d: round4(tg.shares.d),
    hard_stop_count: hsNames.length,
  };
  const grade = tg.grade;
  const total0 = total || 0;
  const vars: Record<string, string | number> = {
    units: units.length, A: counts.A, B: counts.B, C: counts.C, D: counts.D, HOLD: counts.HOLD,
    rules_version: rules.rules_version,
    hard_stop_count: hsNames.length, hard_stop_names: hsNames.length ? ` (${hsNames.join(', ')})` : '',
    grade: rules.grade_labels[grade] ?? grade, rule: tg.rule,
    unknown, estimated, total: total0, unknown_pct: total0 ? Math.round((unknown / total0) * 100) : 100, confidence,
  };
  const grade_rationale = rules.rationale_templates.map((t) => cut(fillTemplate(t, vars), 300)).slice(0, 6);

  return {
    grade,
    grade_label: rules.grade_labels[grade] ?? grade,
    confidence,
    agent_name: cut(str(output.agent_name), 60),
    units,
    metrics,
    rule_log: log.list,
    grade_rationale,
    hitl_points: Array.isArray(output.hitl_points) ? output.hitl_points : [],
    risks: Array.isArray(output.risks) ? output.risks : [],
    preconditions: Array.isArray(output.preconditions) ? output.preconditions : [],
    alternatives: Array.isArray(output.alternatives) ? output.alternatives : [],
    expected_benefit: str(output.expected_benefit),
    questions,
    rules_version: rules.rules_version,
  };
}
