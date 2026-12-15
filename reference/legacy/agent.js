// ② AI Agent 적합성 평가 · ③ Agent PRD 생성 — agent/prompts_agent.py, agent/guardrails_agent.py 와 같은 규칙.
import { FEASIBILITY_PROMPT, FEASIBILITY_SCHEMA, PRD_PROMPT, PRD_SCHEMA, RUBRIC } from "./config.js?v=3";
import { buildUserMessage, callWithFallback, evidenceInSource, FAST_CHAIN } from "./core.js?v=3";

export { RUBRIC };
export const PRD_GRADES = RUBRIC.prd_grades; // ["A","B","C"]
export const FEASIBILITY_OPTS = { system: FEASIBILITY_PROMPT, schema: FEASIBILITY_SCHEMA, maxTokens: 16000, thinkingLevel: "low", chain: FAST_CHAIN, timeoutSec: 45 };
export const PRD_OPTS = { system: PRD_PROMPT, schema: PRD_SCHEMA, maxTokens: 24000, thinkingLevel: "low", chain: FAST_CHAIN, timeoutSec: 60 };

const MAX_F_QUESTIONS = 5;
const CODES = RUBRIC.criteria.map((c) => c.code);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HS_KW = new RegExp(RUBRIC.hard_stop_keywords.map(reEsc).join("|"));
const HS_EXEMPT = new RegExp(RUBRIC.hard_stop_exempt_keywords.map(reEsc).join("|"));
const NUM = /\d[\d,.]*\s*(?:%|건|명|분|시간|일|주|개월|원|만\s?원|억|회|개|초|배|점)/g;
const norm = (s) => String(s || "").replace(/[\s"'“”‘’.,·…()[\]~!?:;-]/g, "").toLowerCase();

const REPORT_KEYS = ["task_name", "summary", "task_purpose", "as_is_description", "as_is_process", "problems",
  "improvement_goals", "expected_effects", "reference_findings", "to_be_concept", "candidates", "unconfirmed"];
const compactReport = (r) => Object.fromEntries(REPORT_KEYS.filter((k) => k in r).map((k) => [k, r[k]]));

export function buildFeasibilityMessage(args, report) {
  const base = buildUserMessage(args).replace("다음 업무 개선 요청을 분석해 주세요.",
    "다음 업무를 AI Agent가 사람 대신 수행할 수 있는지 평가해 주세요. 원문(요청·추가 답변·참고 문서)과 1차 분석 보고서입니다.");
  return `${base}\n\n<analysis_report>\n${JSON.stringify(compactReport(report))}\n</analysis_report>`;
}

export function buildPrdMessage(args, report, assessment) {
  const g = assessment.overall_grade;
  const base = buildUserMessage(args).replace("다음 업무 개선 요청을 분석해 주세요.",
    `다음 업무의 AI Agent 개발 PRD를 작성해 주세요. 판정 등급: ${g} (${RUBRIC.grades[g].prd}).`);
  return `${base}\n\n<analysis_report>\n${JSON.stringify(compactReport(report))}\n</analysis_report>\n\n<feasibility_assessment>\n${JSON.stringify(assessment)}\n</feasibility_assessment>`;
}

export const isHardStopTask = (t) => t.hard_stop || t.decision_type === "책임 있는 의사결정" || (HS_KW.test(t.name) && !HS_EXEMPT.test(t.name));

function similarity(a, b) {
  if (!a.length && !b.length) return 1;
  const dp = Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) { const tmp = dp[j]; dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]); prev = tmp; }
  }
  return (2 * dp[b.length]) / (a.length + b.length);
}

export function applyFeasibilityGuardrails(a, source) {
  const log = [];
  let total = 0, unknown = 0;
  for (const t of a.tasks || []) {
    const where = `작업 ${t.order}. ${t.name}`;
    if (t.status === "확인" && !evidenceInSource(t.evidence, source)) {
      log.push({ type: "근거 불일치 → 추정으로 강등", where, content: t.name, evidence: t.evidence });
      t.status = "추정"; t.evidence = `(원문에서 인용 확인 불가) ${t.evidence || ""}`.trim();
    }
    const seen = new Set(), scores = [];
    for (const s of t.scores || []) {
      if (seen.has(s.code)) continue;
      seen.add(s.code);
      if (s.status === "미확인") s.score = 0;
      else if (!(s.score >= 1 && s.score <= 5)) { log.push({ type: "점수 범위 교정", where: `${where} · ${s.code}`, content: String(s.score) }); s.score = Math.min(5, Math.max(1, s.score | 0)); }
      if (s.status === "확인" && !evidenceInSource(s.evidence, source)) {
        log.push({ type: "근거 불일치 → 추정으로 강등", where: `${where} · ${s.code}`, content: s.rationale, evidence: s.evidence });
        s.status = "추정"; s.evidence = "";
      }
      scores.push(s);
    }
    for (const code of CODES) if (!seen.has(code)) {
      scores.push({ code, score: 0, status: "미확인", rationale: "평가 누락 (자동 보완)", evidence: "" });
      log.push({ type: "누락 기준 → 미확인으로 보완", where, content: code });
    }
    t.scores = scores.sort((x, y) => CODES.indexOf(x.code) - CODES.indexOf(y.code));
    total += t.scores.length; unknown += t.scores.filter((s) => s.status === "미확인").length;
    if (isHardStopTask(t) && t.verdict === "Agent 수행") {
      log.push({ type: "Hard-stop 작업 'Agent 수행' → 'Agent 준비 + 사람 결정'", where, content: t.verdict_reason });
      t.verdict = "Agent 준비 + 사람 결정";
      if (!t.hard_stop) { t.hard_stop = true; t.hard_stop_reason = t.hard_stop_reason || "승인·결정 성격의 작업 (자동 판별: 사람 확인 필요)"; }
    }
  }
  if (a.overall_grade === "A" && (a.tasks || []).some((t) => t.hard_stop)) {
    log.push({ type: "Hard-stop 작업 존재 → 종합 A를 B로 조정", where: "종합 판정", content: "A → B" });
    a.overall_grade = "B";
  }
  const ratio = total ? unknown / total : 1;
  if (a.overall_grade !== "보류" && (!(a.tasks || []).length || ratio >= 0.75)) {
    log.push({ type: "미확인 기준 과다 → 판정 보류", where: "종합 판정", content: `${a.overall_grade} → 보류 (미확인 ${unknown}/${total})` });
    a.overall_grade = "보류";
  }
  if (ratio >= 0.5 && a.confidence !== "낮음") {
    log.push({ type: "미확인 기준 절반 이상 → 신뢰도 낮음", where: "판정 신뢰도", content: `${a.confidence} → 낮음 (미확인 ${unknown}/${total})` });
    a.confidence = "낮음";
  }
  const kept = [];
  for (const q of a.questions || []) {
    if (kept.some((k) => similarity(norm(q.question), norm(k.question)) > 0.8)) { log.push({ type: "중복 질문 제거", where: "확인 질문", content: q.question }); continue; }
    kept.push(q);
  }
  kept.slice(MAX_F_QUESTIONS).forEach((q) => log.push({ type: `질문 ${MAX_F_QUESTIONS}개 초과분 제거`, where: "확인 질문", content: q.question }));
  a.questions = kept.slice(0, MAX_F_QUESTIONS);
  return log;
}

export function applyPrdGuardrails(p, assessment, source, hasDocs = false) {
  const log = [];
  if (!hasDocs) { // 참고 문서를 내지 않았는데 출처가 '참고 문서'면 'AI 제안'으로 (agent/guardrails_agent.py 와 동일)
    const sourced = [...(p.overview?.expected_effects || []), ...(p.scope?.in_scope || []), ...(p.scope?.out_of_scope || []), ...(p.guardrails || []),
      ...(p.nfr || []), ...(p.evaluation?.kpis || []), ...(p.evaluation?.test_scenarios || []), ...(p.risks || []),
      ...(p.stakeholders || []), ...(p.functional_requirements || []), ...(p.tools || [])];
    const fixed = sourced.filter((x) => x.source === "참고 문서");
    fixed.forEach((x) => { x.source = "AI 제안"; });
    if (fixed.length) log.push({ type: "제출되지 않은 참고 문서 출처 → 'AI 제안'으로 조정", where: `${fixed.length}개 항목`, content: fixed.slice(0, 6).map((x) => x.text || x.role || x.id || x.name).join(", ") });
  }
  const src = source.replace(/\s/g, "");
  const unsupported = (text) => (String(text || "").match(NUM) || []).filter((m) => !src.includes(m.replace(/\s/g, "")));
  const items = [
    ...(p.overview?.expected_effects || []).map((x) => ["기대 효과", x]),
    ...(p.scope?.in_scope || []).map((x) => ["범위(In)", x]), ...(p.scope?.out_of_scope || []).map((x) => ["범위(Out)", x]),
    ...(p.guardrails || []).map((x) => ["가드레일", x]), ...(p.nfr || []).map((x) => ["비기능", x]),
    ...(p.evaluation?.kpis || []).map((x) => ["KPI", x]), ...(p.evaluation?.test_scenarios || []).map((x) => ["테스트", x]),
    ...(p.risks || []).map((x) => ["리스크", x]),
  ];
  for (const [where, it] of items) {
    const bad = ["입력 근거", "참고 문서"].includes(it.source) ? unsupported(it.text) : [];
    if (bad.length) { log.push({ type: "원문에 없는 수치 → 'AI 제안'으로 조정", where, content: `${it.text} (${bad.join(", ")})` }); it.source = "AI 제안"; }
  }
  for (const fr of p.functional_requirements || []) {
    const bad = ["입력 근거", "참고 문서"].includes(fr.source) ? unsupported(fr.description) : [];
    if (bad.length) { log.push({ type: "원문에 없는 수치 → 'AI 제안'으로 조정", where: fr.id, content: `${fr.title} (${bad.join(", ")})` }); fr.source = "AI 제안"; }
  }
  const hsNames = (assessment.tasks || []).filter((t) => t.hard_stop).map((t) => t.name);
  for (const row of p.role_split || []) {
    const hit = hsNames.some((n) => norm(row.task).includes(norm(n)) || norm(n).includes(norm(row.task))) || (HS_KW.test(row.task) && !HS_EXEMPT.test(row.task));
    if (hit && row.owner === "Agent 수행") {
      log.push({ type: "Hard-stop 작업 'Agent 수행' → 'Agent 준비 + 사람 결정'", where: "역할 분담", content: row.task });
      row.owner = "Agent 준비 + 사람 결정";
      if (!row.human_does || row.human_does === "-") row.human_does = "최종 검토·승인";
    }
  }
  const g = assessment.overall_grade;
  p.approval_gates ||= [];
  if (g === "B" && !p.approval_gates.length) {
    for (const n of hsNames.length ? hsNames : ["Agent 처리 결과 확정"]) p.approval_gates.push({ gate: `${n} 승인`, approver: "TBD", timing: `${n} 전`, target: n });
    log.push({ type: "판정 B인데 승인 게이트 없음 → TBD 게이트 추가", where: "승인 게이트", content: hsNames.join(", ") || "-" });
  }
  if (g === "C" && !(p.scope?.out_of_scope || []).some((x) => /결정|실행하지/.test(x.text))) {
    p.scope.out_of_scope.unshift({ text: "AI는 결정·실행하지 않고 사람의 작업을 보조한다", source: "AI 제안" });
    log.push({ type: "판정 C 범위 제한 누락 → 추가", where: "범위(Out)", content: "AI는 결정·실행하지 않음" });
  }
  p.evaluation ||= { kpis: [], test_scenarios: [] };
  for (const [name, holder, key] of [["가드레일·안전", p, "guardrails"], ["평가 지표(KPI)", p.evaluation, "kpis"], ["비기능 요구사항", p, "nfr"], ["리스크", p, "risks"]]) {
    holder[key] ||= [];
    if (!holder[key].length) { holder[key].push({ text: `${name} 정의 필요`, source: "TBD" }); log.push({ type: "필수 섹션 비어 있음 → TBD 추가", where: name, content: "" }); }
  }
  return log;
}

export async function runFeasibility(apiKey, model, args, report, onTry) {
  const out = await callWithFallback(apiKey, model, buildFeasibilityMessage(args, report), onTry, FEASIBILITY_OPTS);
  return out;
}
export async function runPrd(apiKey, model, args, report, assessment, onTry) {
  return callWithFallback(apiKey, model, buildPrdMessage(args, report, assessment), onTry, PRD_OPTS);
}
