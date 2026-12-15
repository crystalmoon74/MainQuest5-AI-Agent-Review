// STEP 8 (AI Agent 적합성 판정) · STEP 9 (AI Agent 개발 PRD) 마크업과 PRD Markdown/HTML 내보내기.
import { RUBRIC } from "./config.js?v=3";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const st = (s) => `<span class="st ${esc(s)}">${esc(s)}</span>`;
const CRIT = Object.fromEntries(RUBRIC.criteria.map((c) => [c.code, c]));
const VERDICT_CLASS = { "Agent 수행": "v-agent", "Agent 준비 + 사람 결정": "v-hitl", "AI 보조": "v-assist", "사람 수행": "v-human" };
const SRC_CLASS = { "입력 근거": "s-in", "참고 문서": "s-doc", "AI 제안": "s-ai", "TBD": "s-tbd" };
const src = (s) => `<span class="src ${SRC_CLASS[s] || ""}">${esc(s)}</span>`;
const list = (arr, f = (x) => esc(x)) => (arr || []).length ? `<ul class="ag-ul">${arr.map((x) => `<li>${f(x)}</li>`).join("")}</ul>` : `<p class="r2-empty">없음</p>`;
const pitems = (arr) => list(arr, (x) => `${src(x.source)}${esc(x.text)}`);

export const gradeLabel = (g) => `${g === "보류" ? "" : g + ". "}${RUBRIC.grades[g]?.name || g}`;
export const hasPrd = (g) => RUBRIC.prd_grades.includes(g);

function scoreBar(s) {
  const c = CRIT[s.code] || { name: s.code };
  const w = s.status === "미확인" ? 0 : s.score * 20;
  return `<div class="ag-score" title="${esc(c.high ? `5점: ${c.high} / 1점: ${c.low}` : "")}"><span class="nm"><b>${esc(s.code)}</b>${esc(c.name)}</span>
    <span class="bar"><i style="width:${w}%"></i></span><span class="val">${s.status === "미확인" ? "?" : s.score}</span>${st(s.status)}
    <small>${esc(s.rationale)}${s.evidence ? ` · 「${esc(s.evidence)}」` : ""}</small></div>`;
}

// ---------- STEP 8 ----------
export function assessmentSection(feas, opts = {}) {
  const a = feas.data;
  const g = a.overall_grade;
  const counts = Object.keys(RUBRIC.task_verdicts).map((v) => [v, (a.tasks || []).filter((t) => t.verdict === v).length]);
  const log = feas.guardrail_log || [];
  const rows = (a.tasks || []).map((t) => `<details class="ag-task ${VERDICT_CLASS[t.verdict] || ""}">
      <summary><span class="ord">${t.order}</span><span class="tn">${esc(t.name)}${t.hard_stop ? ` <span class="hs" title="${esc(t.hard_stop_reason)}">Hard-stop</span>` : ""}</span>
        <span class="dt">${esc(t.decision_type)}</span><span class="vd">${esc(t.verdict)}</span></summary>
      <div class="ag-task-body">
        <p class="why">${esc(t.verdict_reason)}${t.hard_stop ? `<br><b>Hard-stop:</b> ${esc(t.hard_stop_reason)}` : ""}</p>
        <dl class="ag-dl"><dt>트리거</dt><dd>${esc(t.trigger)}</dd><dt>입력</dt><dd>${esc(t.inputs)} <small>(${esc(t.input_form)})</small></dd>
          <dt>출력</dt><dd>${esc(t.outputs)}</dd><dt>시스템</dt><dd>${esc(t.systems)}</dd><dt>담당</dt><dd>${esc(t.actor)}</dd><dt>예외</dt><dd>${esc(t.exceptions)}</dd>
          <dt>근거</dt><dd>${st(t.status)} ${t.evidence ? `「${esc(t.evidence)}」` : ""}</dd></dl>
        <div class="ag-scores">${(t.scores || []).map(scoreBar).join("")}</div>
      </div></details>`).join("");

  const body = `<div class="ag-verdict g-${esc(g)}"><div class="grade"><b>${esc(g)}</b><span>${esc(RUBRIC.grades[g]?.name || "")}</span></div>
      <div><p class="mean">${esc(RUBRIC.grades[g]?.meaning || "")}</p>
        <p class="meta">판정 신뢰도 <b>${esc(a.confidence)}</b>${a.agent_name ? ` · 제안 이름 <b>${esc(a.agent_name)}</b>` : ""}${feas.model ? ` · ${esc(feas.model)}` : ""}${feas.elapsed_sec ? ` · ${esc(feas.elapsed_sec)}초` : ""}</p></div></div>
    <h4>판정 근거</h4>${list(a.grade_rationale)}
    <h4>단위 작업별 판정 <span class="hint">작업을 누르면 C1~C8 평가가 보입니다</span></h4>
    <p class="ag-legend">${counts.map(([v, n]) => `<span class="${VERDICT_CLASS[v]}"><i></i>${esc(v)} ${n}</span>`).join("")}</p>
    <div class="ag-tasks">${rows}</div>
    <div class="ag-grid">
      <div><h4>사람 확인 지점 (Human-in-the-loop)</h4>${list(a.hitl_points, (h) => `<b>${esc(h.task)}</b> — ${esc(h.approver)}<br><small>${esc(h.reason)}</small>`)}</div>
      <div><h4>필요한 도구·데이터·시스템</h4>${list(a.required_access, (x) => `${st(x.status)}<b>${esc(x.name)}</b> <small>(${esc(x.access)})</small><br><small>${esc(x.purpose)}</small>`)}</div>
      <div><h4>도입 리스크</h4>${list(a.risks)}</div>
      <div><h4>전제 조건</h4>${list(a.preconditions)}</div>
    </div>
    ${a.expected_benefit ? `<h4>기대 효과</h4><p>${esc(a.expected_benefit)}</p>` : ""}
    ${(a.alternatives || []).length ? `<h4>Agent 외 개선 대안</h4>${list(a.alternatives)}` : ""}
    <h4>판정 신뢰도를 높이기 위한 확인 질문</h4>${list(a.questions, (q) => `${esc(q.question)}<br><small>${esc(q.reason)}</small>`)}
    <h4>자동 검증 교정 내역</h4>${log.length ? `<table class="r2-guard"><thead><tr><th>유형</th><th>위치</th><th>내용</th></tr></thead><tbody>${log.map((x) => `<tr><td>${esc(x.type)}</td><td>${esc(x.where)}</td><td>${esc(x.content)}</td></tr>`).join("")}</tbody></table>` : `<p class="r2-empty">교정할 항목이 없었습니다.</p>`}
    ${opts.actions || ""}`;
  return body;
}

// ---------- STEP 9 ----------
const SEC = Object.fromEntries(RUBRIC.prd_sections.map((s) => [s.key, s]));
const table = (head, rows) => rows.length ? `<table class="ag-table"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>` : `<p class="r2-empty">없음</p>`;

export function prdSection(prdRes, assessment) {
  const p = prdRes.data;
  const g = assessment.overall_grade;
  const h = (key, body) => `<div class="prd-sec"><h4><span class="no">${SEC[key].no}</span>${esc(SEC[key].title)}</h4>${body}</div>`;
  const log = prdRes.guardrail_log || [];
  return `<div class="prd-head"><span class="prd-type">${esc(RUBRIC.grades[g].prd)}</span><div class="prd-title">${esc(p.title)}</div><p>${esc(p.one_liner)}</p>
      <p class="r2-legend">${src("입력 근거")}요청·답변에 있음 ${src("참고 문서")}제출 문서에 있음 ${src("AI 제안")}AI 설계 ${src("TBD")}확인 필요</p></div>
    ${h("overview", `<p><b>목적</b> ${esc(p.overview.purpose)}</p><p><b>배경</b> ${esc(p.overview.background)}</p><p><b>기대 효과</b></p>${pitems(p.overview.expected_effects)}`)}
    ${h("scope", `<div class="ag-grid"><div><p><b>In scope</b></p>${pitems(p.scope.in_scope)}</div><div><p><b>Out of scope</b></p>${pitems(p.scope.out_of_scope)}</div></div>`)}
    ${h("stakeholders", table(["역할", "책임", "출처"], p.stakeholders.map((s) => [esc(s.role), esc(s.responsibility), src(s.source)])))}
    ${h("role_split", table(["작업", "주체", "Agent(AI)", "사람"], p.role_split.map((r) => [esc(r.task), `<span class="vd ${VERDICT_CLASS[r.owner] || ""}">${esc(r.owner)}</span>`, esc(r.agent_does), esc(r.human_does)]))
      + `<p><b>승인 게이트</b></p>` + table(["게이트", "승인자", "시점", "승인 대상"], p.approval_gates.map((x) => [esc(x.gate), esc(x.approver), esc(x.timing), esc(x.target)])))}
    ${h("to_be_flow", `<ol class="prd-flow">${p.to_be_flow.map((f) => `<li class="${f.human_check ? "hc" : ""}"><b>${esc(f.actor)}</b>${esc(f.step)}${f.human_check ? ' <span class="hs">사람 확인</span>' : ""}</li>`).join("")}</ol>`)}
    ${h("functional_requirements", table(["ID", "요구사항", "수용 기준", "우선", "출처"], p.functional_requirements.map((f) => [esc(f.id), `<b>${esc(f.title)}</b><br><small>${esc(f.description)}</small>`, `<ul class="ag-ul">${f.acceptance_criteria.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`, esc(f.priority), src(f.source)])))}
    ${h("tools", table(["도구·연동", "용도", "권한", "출처"], p.tools.map((t) => [esc(t.name), esc(t.purpose), esc(t.access), src(t.source)])))}
    ${h("data", table(["데이터", "방향", "형식", "민감정보", "보관"], p.data.map((d) => [esc(d.name), esc(d.direction), esc(d.format), esc(d.sensitive), esc(d.retention)])))}
    ${h("architecture", `<dl class="ag-dl"><dt>구성</dt><dd>${esc(p.architecture.structure)}</dd><dt>모델</dt><dd>${esc(p.architecture.model)}</dd><dt>프레임워크</dt><dd>${esc(p.architecture.framework)}</dd><dt>메모리·상태</dt><dd>${esc(p.architecture.memory_state)}</dd><dt>근거</dt><dd>${esc(p.architecture.rationale)}</dd></dl><p class="hint">권장안이며 개발팀이 확정합니다.</p>`)}
    ${h("guardrails", pitems(p.guardrails))}
    ${h("exceptions", table(["예외 상황", "처리", "에스컬레이션"], p.exceptions.map((x) => [esc(x.case), esc(x.handling), esc(x.escalate_to)])))}
    ${h("nfr", pitems(p.nfr))}
    ${h("evaluation", `<p><b>성공 지표(KPI)</b></p>${pitems(p.evaluation.kpis)}<p><b>테스트 시나리오</b></p>${pitems(p.evaluation.test_scenarios)}`)}
    ${h("rollout", table(["단계", "내용", "다음 단계 조건"], p.rollout.map((r) => [esc(r.phase), esc(r.description), esc(r.exit_criteria)])))}
    ${h("risks", `${pitems(p.risks)}<p><b>미확인 사항(TBD)</b></p>${table(["항목", "확인 질문"], p.tbd.map((t) => [esc(t.item), esc(t.question)]))}`)}
    <h4>자동 검증 교정 내역</h4>${log.length ? `<table class="r2-guard"><thead><tr><th>유형</th><th>위치</th><th>내용</th></tr></thead><tbody>${log.map((x) => `<tr><td>${esc(x.type)}</td><td>${esc(x.where)}</td><td>${esc(x.content)}</td></tr>`).join("")}</tbody></table>` : `<p class="r2-empty">교정할 항목이 없었습니다.</p>`}`;
}

// ---------- Markdown 내보내기 (agent/agent_report.py prd_markdown 과 같은 구성) ----------
const mdEsc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const mdTable = (head, rows) => rows.length ? [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(mdEsc).join(" | ")} |`)].join("\n") : "- 없음";
const mdItems = (arr) => (arr || []).length ? arr.map((x) => `- [${x.source}] ${x.text}`).join("\n") : "- 없음";

export function prdMarkdown(prdRes, assessment, meta = {}) {
  const p = prdRes.data, g = assessment.overall_grade;
  const t = (key) => `## ${SEC[key].no}. ${SEC[key].title}`;
  return [
    `# ${p.title}`, "",
    `> ${RUBRIC.grades[g].prd} · 판정 ${gradeLabel(g)} (신뢰도 ${assessment.confidence})`,
    `> AI가 생성한 PRD 초안입니다. 개발 착수 전 사람의 검토가 필요합니다. 출처 표시: [입력 근거] [참고 문서] [AI 제안] [TBD]`,
    meta.date ? `> 생성: ${meta.date}${prdRes.model ? ` · ${prdRes.model}` : ""} · 원 요청: ${meta.taskName || ""}` : "", "",
    `**${p.agent_name}** — ${p.one_liner}`, "",
    t("overview"), "", `- 목적: ${p.overview.purpose}`, `- 배경: ${p.overview.background}`, "", "**기대 효과**", mdItems(p.overview.expected_effects), "",
    t("scope"), "", "**In scope**", mdItems(p.scope.in_scope), "", "**Out of scope**", mdItems(p.scope.out_of_scope), "",
    t("stakeholders"), "", mdTable(["역할", "책임", "출처"], p.stakeholders.map((s) => [s.role, s.responsibility, s.source])), "",
    t("role_split"), "", mdTable(["작업", "주체", "Agent(AI)", "사람"], p.role_split.map((r) => [r.task, r.owner, r.agent_does, r.human_does])), "",
    "**승인 게이트**", "", mdTable(["게이트", "승인자", "시점", "승인 대상"], p.approval_gates.map((x) => [x.gate, x.approver, x.timing, x.target])), "",
    t("to_be_flow"), "", ...p.to_be_flow.map((f) => `${f.order}. **${f.actor}** — ${f.step}${f.human_check ? " ⟵ 사람 확인" : ""}`), "",
    t("functional_requirements"), "", ...p.functional_requirements.flatMap((f) => [`### ${f.id} ${f.title} (${f.priority}) [${f.source}]`, "", f.description, "", "수용 기준:", ...f.acceptance_criteria.map((x) => `- [ ] ${x}`), ""]),
    t("tools"), "", mdTable(["도구·연동", "용도", "권한", "출처"], p.tools.map((x) => [x.name, x.purpose, x.access, x.source])), "",
    t("data"), "", mdTable(["데이터", "방향", "형식", "민감정보", "보관"], p.data.map((d) => [d.name, d.direction, d.format, d.sensitive, d.retention])), "",
    t("architecture"), "", `- 구성: ${p.architecture.structure}`, `- 모델: ${p.architecture.model}`, `- 프레임워크: ${p.architecture.framework}`, `- 메모리·상태: ${p.architecture.memory_state}`, `- 근거: ${p.architecture.rationale}`, "- (권장안이며 개발팀이 확정)", "",
    t("guardrails"), "", mdItems(p.guardrails), "",
    t("exceptions"), "", mdTable(["예외 상황", "처리", "에스컬레이션"], p.exceptions.map((x) => [x.case, x.handling, x.escalate_to])), "",
    t("nfr"), "", mdItems(p.nfr), "",
    t("evaluation"), "", "**성공 지표(KPI)**", mdItems(p.evaluation.kpis), "", "**테스트 시나리오**", mdItems(p.evaluation.test_scenarios), "",
    t("rollout"), "", mdTable(["단계", "내용", "다음 단계 조건"], p.rollout.map((r) => [r.phase, r.description, r.exit_criteria])), "",
    t("risks"), "", mdItems(p.risks), "", "**미확인 사항(TBD)**", "", mdTable(["항목", "확인 질문"], p.tbd.map((x) => [x.item, x.question])), "",
    "---", "", "## 부록. AI Agent 적합성 판정 요약", "",
    `- 종합 판정: ${gradeLabel(g)} / 신뢰도 ${assessment.confidence}`, ...(assessment.grade_rationale || []).map((x) => `- ${x}`), "",
    mdTable(["#", "작업", "판단 유형", "판정", "Hard-stop"], (assessment.tasks || []).map((x) => [x.order, x.name, x.decision_type, x.verdict, x.hard_stop ? "예" : ""])), "",
  ].join("\n");
}

export function prdStandaloneHTML(prdRes, feasRes, css, meta = {}) {
  const p = prdRes.data, assessment = feasRes.data;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(p.title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700&display=swap" rel="stylesheet"><style>${css}</style></head>
<body class="r2-standalone"><div class="r2-page"><div class="r2-brandbar"><b>AI 업무 분석 &amp; AI Agent 전환 설계 Assistant</b><span>AI Agent 개발 PRD 초안</span></div>
<div class="r2-card r2"><div class="eyebrow">AGENT PRD · DRAFT</div><div class="r2-meta"><span>${esc(meta.date || "")}</span><span>${esc(prdRes.model || "")}</span><span>원 요청: ${esc(meta.taskName || "")}</span></div>
<p class="r2-note">AI가 생성한 PRD 초안입니다. 개발 착수 전 사람의 검토가 필요합니다. 'TBD' 항목은 현업·개발팀이 확인해야 합니다.</p>
${prdSection(prdRes, assessment)}
<section class="r2-sec"><h3>부록 · AI Agent 적합성 판정</h3>${assessmentSection(feasRes)}</section>
<div class="r2-foot"><span>AI 업무 분석 &amp; AI Agent 전환 설계 Assistant</span><span>검토용 초안 — 사람의 검토가 필요합니다</span></div></div></div></body></html>`;
}
