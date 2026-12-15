// 메인 화면 — ① 업무 분석(core.js) → ② AI Agent 적합성 판정 → ③ AI Agent 개발 PRD (agent.js)
import { MODELS, storage, validateInput, buildUserMessage, sourceText, callWithFallback, applyGuardrails } from "./core.js?v=3";
import { buildReport, standaloneHTML, esc } from "./report.js?v=3";
import { ACCEPT, MAX_FILES, DOC_KINDS, readDocument, checkSize } from "./docs.js?v=3";
import { RUBRIC, PRD_GRADES, runFeasibility, runPrd, applyFeasibilityGuardrails, applyPrdGuardrails } from "./agent.js?v=3";
import { assessmentSection, prdSection, prdMarkdown, prdStandaloneHTML, gradeLabel } from "./agent_report.js?v=3";

const $ = (id) => document.getElementById(id);
const KEY_STORE = "adda_gemini_key";
const STAGES = ["입력 검증", "현재 업무와 핵심 문제 구조화", "누락 정보 확인 · 질문 생성", "입력 근거 검증 (가드레일)"];
const state = { cases: [], samples: {}, result: null, answers: [], lastArgs: null, busy: false, css: null, timer: null, docs: [],
  feas: null, prd: null, stage: null, stageErr: null, stageNote: "" };

// ---------- 상태 표시 ----------
function setPill(text, kind = "") { const p = $("statusPill"); p.textContent = text; p.className = `pill ${kind}`; }
function body(html) { $("resultBody").innerHTML = html; }
function stopTimer() { clearInterval(state.timer); state.timer = null; }

function renderEmpty(alert = "") {
  stopTimer();
  setPill("검토 대기");
  body(`${alert}<div class="empty"><div class="empty-icon">▤</div>
    <h3>사람이 할 일과 AI Agent가 할 일을 나눕니다.</h3><p>왼쪽에 업무 요청을 적으면 분석 → 판정 → PRD가 여기에 차례로 정리됩니다.</p>
    <div class="features">
      <div>01<strong>업무 분석</strong><span>AS-IS·문제점을 확인 · 추정 · 미확인으로 구분하고 빠진 정보를 질문으로</span></div>
      <div>02<strong>AI Agent 적합성 판정</strong><span>단위 작업별 8개 기준 평가와 Hard-stop으로 A~D · 보류 판정</span></div>
      <div>03<strong>AI Agent 개발 PRD</strong><span>A·B·C 판정이면 15개 섹션 PRD 초안을 Markdown·HTML로</span></div>
    </div>
    <button type="button" class="secondary" id="previewBtn">샘플 결과 미리보기 →</button>
    <small>미리 실행해 둔 실제 Gemini 결과(분석·판정·PRD)입니다. API 키 없이 볼 수 있습니다. 위 목록에서 사례를 먼저 고르면 그 사례를 보여 줍니다.</small></div>`);
  $("previewBtn").addEventListener("click", showSample);
}

function renderProgress(stage, note = "") {
  const t0 = state.t0;
  const draw = () => {
    body(`<div class="progress"><ol>${STAGES.map((s, i) => `<li class="${i < stage ? "done" : i === stage ? "now" : ""}"><span class="ic">${i < stage ? "✓" : ""}</span>${esc(s)}</li>`).join("")}</ol>
      <p class="elapsed">${note ? esc(note) + " · " : ""}경과 ${((performance.now() - t0) / 1000).toFixed(0)}초 · 보통 15~60초 걸립니다.</p></div>`);
  };
  stopTimer(); draw(); state.timer = setInterval(draw, 1000);
}

function alertBox(kind, html) { return `<div class="alert ${kind}">${html}</div>`; }

// ---------- 분석 ----------
async function runAnalysis(answers = []) {
  if (state.busy) return;
  const documents = state.docs.filter((d) => d.text).map(({ name, kind, text }) => ({ name, kind, text }));
  const args = { taskName: $("taskName").value, problem: $("problem").value, improvement: $("improvement").value, answers, documents };
  const errs = validateInput(args.taskName, args.problem);
  if (state.docs.some((d) => d.loading)) errs.push("참고 문서를 읽는 중입니다. 잠시 후 다시 눌러 주세요.");
  const tooBig = checkSize(documents);
  if (tooBig) errs.push(tooBig);
  if (errs.length) return showAlert("warn", errs.map(esc).join("<br>"));
  const key = $("apiKey").value.trim();
  if (!key) {
    $("connect").open = true; $("apiKey").focus();
    return showAlert("warn", `AI 분석을 하려면 <b>AI 분석 연결</b>에 무료 Gemini 키를 입력해 주세요. 키 없이 보려면 <b>샘플 보고서 미리보기</b>를 누르세요.`);
  }
  rememberKey();
  state.busy = true; state.lastArgs = args; $("analyzeBtn").disabled = true;
  state.t0 = performance.now();
  setPill("분석 중", "busy");
  renderProgress(1, documents.length ? `참고 문서 ${documents.length}건 포함` : "");
  try {
    const out = await callWithFallback(key, $("model").value, buildUserMessage(args), (m, tried) =>
      renderProgress(1, tried.length ? `${tried.at(-1).model} 사용 불가 → ${m}로 전환` : m));
    renderProgress(3);
    const log = applyGuardrails(out.report, sourceText(args), documents.map((d) => d.name));
    state.result = { report: out.report, guardrail_log: log, model: out.model, attempts: out.attempts,
      documents: documents.map((d) => ({ name: d.name, kind: d.kind, chars: d.text.length })),
      elapsed_sec: ((performance.now() - state.t0) / 1000).toFixed(1), mode: "live" };
    state.answers = answers;
    state.feas = null; state.prd = null; state.stageErr = null;
    renderReport(out.attempts.length > 1 ? alertBox("info", `${esc(out.attempts.slice(0, -1).map((a) => a.model).join(", "))} 대신 <b>${esc(out.model)}</b>로 자동 전환해 분석했습니다.`) : "");
  } catch (e) {
    stopTimer();
    setPill("분석 실패");
    const retry = e.retryable !== false ? `<button type="button" class="secondary" id="retryBtn">다시 시도</button>` : "";
    if (state.result) renderReport(alertBox("err", `분석에 실패했습니다. ${esc(e.message)} ${retry}`));
    else renderEmpty(alertBox("err", `분석에 실패했습니다. ${esc(e.message)} ${retry}`));
    setPill("분석 실패");
    $("retryBtn")?.addEventListener("click", () => runAnalysis(state.lastArgs?.answers || []));
  } finally {
    state.busy = false; $("analyzeBtn").disabled = false;
  }
}

function showAlert(kind, html) {
  const host = $("resultBody");
  host.querySelector(".alert")?.remove();
  host.insertAdjacentHTML("afterbegin", alertBox(kind, html));
  host.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------- 보고서 + STEP 8·9 ----------
const today = () => new Date().toLocaleString("ko-KR");
const stageBusy = (label) => `<div class="ag-busy"><span class="spin"></span><div>${esc(label)}<small><span id="stageNote">${esc(state.stageNote)}</span> · 경과 <b id="stageClock">0</b>초 · 보통 30~90초</small></div></div>`;
const btn = (id, label, kind = "secondary") => `<button type="button" class="${kind}" id="${id}">${label}</button>`;

function step8Html() {
  const err = state.stage === null && state.stageErr?.stage === "feas" ? alertBox("err", `AI Agent 전환 검토에 실패했습니다. ${esc(state.stageErr.msg)}`) : "";
  if (state.stage === "feas") return stageBusy("업무를 단위 작업으로 나누고 C1~C8 기준으로 평가하는 중…");
  if (!state.feas) return `${err}<div class="ag-cta"><p><b>이 업무를 사람 대신 AI Agent가 할 수 있을까요?</b><br>
      분석 결과를 단위 작업으로 나눠 8개 기준(반복성, 데이터 디지털화, 판단 복잡도 등)과 Hard-stop 규칙으로 평가하고,
      A(Agent 수행) · B(사람 검토형 Agent) · C(AI 보조 도구) · D(사람 수행 유지) · 보류 중 하나로 판정합니다.</p>
      ${state.result.mode === "sample" ? "<small>이 샘플에는 미리 실행한 판정 결과가 없습니다. 키를 입력하고 직접 분석하면 검토할 수 있습니다.</small>" : btn("feasBtn", "AI Agent 전환 검토 시작 →", "primary inline")}</div>`;
  const g = state.feas.data.overall_grade;
  const note = PRD_GRADES.includes(g) ? "" : `<span class="hint">판정 '${esc(gradeLabel(g))}'에서는 PRD를 생성하지 않습니다. ${g === "보류" ? "위 확인 질문의 답을 '추가 확인 질문' 섹션에 반영해 다시 분석한 뒤 재평가하세요." : "Agent 외 개선 대안을 검토하세요."}</span>`;
  const actions = `<div class="ag-actions">${state.result.mode !== "sample" ? btn("refeasBtn", "다시 평가") : ""}${note}</div>`;
  return err + assessmentSection(state.feas, { actions });
}

function step9Html() {
  const err = state.stage === null && state.stageErr?.stage === "prd" ? alertBox("err", `PRD 생성에 실패했습니다. ${esc(state.stageErr.msg)}`) : "";
  if (state.stage === "prd") return stageBusy("판정 결과로 15개 섹션 AI Agent 개발 PRD를 작성하는 중…");
  const g = state.feas.data.overall_grade;
  if (!state.prd) return `${err}<div class="ag-cta"><p><b>${esc(RUBRIC.grades[g].prd)}</b>를 생성합니다. ${esc(RUBRIC.grades[g].prd_focus)}.<br>
      개요·범위·역할 분담·기능 요구사항·도구 연동·가드레일·평가 지표·도입 계획 등 15개 섹션으로 작성하고, 모든 항목에 출처(입력 근거/참고 문서/AI 제안/TBD)를 표시합니다.</p>
      ${state.result.mode === "sample" ? "<small>이 샘플에는 미리 생성한 PRD가 없습니다.</small>" : btn("prdBtn", "AI Agent 개발 PRD 생성 →", "primary inline")}</div>`;
  return `${err}${prdSection(state.prd, state.feas.data)}
    <div class="ag-actions">${btn("prdMdBtn", "PRD 내려받기 (Markdown) ↓", "primary inline")}${btn("prdHtmlBtn", "PRD 내려받기 (HTML) ↓")}${state.result.mode !== "sample" ? btn("reprdBtn", "PRD 다시 생성") : ""}</div>`;
}

function extraSections() {
  if (!state.result) return [];
  const out = [{ id: "r2-s8", title: "AI Agent 적합성 판정", sub: state.feas ? gradeLabel(state.feas.data.overall_grade) : "STEP 8 · 전환 검토", html: step8Html() }];
  if (state.feas && PRD_GRADES.includes(state.feas.data.overall_grade))
    out.push({ id: "r2-s9", title: "AI Agent 개발 PRD", sub: state.prd ? "초안" : "STEP 9", html: step9Html() });
  return out;
}

function renderReport(alert = "", focus = "") {
  if (!state.stage) stopTimer();
  const res = state.result;
  const pill = res.mode === "sample" ? ["사전 실행 결과", "sample"] : state.stage ? [state.stage === "feas" ? "판정 중" : "PRD 작성 중", "busy"]
    : [state.prd ? "PRD 생성 완료" : state.feas ? "판정 완료" : "AI 분석 완료", "done"];
  setPill(...pill);
  const sample = res.mode === "sample" ? alertBox("info", "미리 실행해 둔 실제 Gemini 결과입니다 (업무 분석 → AI Agent 판정 → PRD). 직접 분석하려면 <b>AI 분석 연결</b>에 키를 입력하세요.") : "";
  body(`${alert}${sample}${buildReport(res, state.answers, { answerInputs: res.mode !== "sample", extra: extraSections() })}
    <div class="report-actions"><button type="button" class="primary" id="downloadBtn"><span>전체 보고서 내려받기 (HTML)</span><span>↓</span></button></div>`);
  $("downloadBtn").addEventListener("click", download);
  $("reanalyzeBtn")?.addEventListener("click", () => {
    const fresh = [...$("resultBody").querySelectorAll("input[data-q]")].filter((i) => i.value.trim()).map((i) => ({ question: i.dataset.q, answer: i.value.trim() }));
    if (!fresh.length) return showAlert("warn", "답변을 1개 이상 입력해 주세요.");
    runAnalysis([...state.answers, ...fresh]);
  });
  $("feasBtn")?.addEventListener("click", runStage8);
  $("refeasBtn")?.addEventListener("click", runStage8);
  $("prdBtn")?.addEventListener("click", runStage9);
  $("reprdBtn")?.addEventListener("click", runStage9);
  $("prdMdBtn")?.addEventListener("click", () => save(prdMarkdown(state.prd, state.feas.data, { date: today(), taskName: res.report.task_name }), `${fileBase(state.prd.data.title)}.md`, "text/markdown"));
  $("prdHtmlBtn")?.addEventListener("click", async () => save(prdStandaloneHTML(state.prd, state.feas, await css(), { date: today(), taskName: res.report.task_name }), `${fileBase(state.prd.data.title)}.html`, "text/html"));
  $("resultBody").querySelectorAll(".r2-toc a").forEach((a) => a.addEventListener("click", (ev) => {
    ev.preventDefault();
    document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  if (focus) document.getElementById(focus)?.scrollIntoView({ behavior: "smooth", block: "start" });
  else if (window.matchMedia("(max-width: 1000px)").matches) $("resultBody").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function runStageGeneric(stage, focus, work) {
  if (state.busy) return;
  const key = $("apiKey").value.trim();
  if (!key) { $("connect").open = true; $("apiKey").focus(); return showAlert("warn", "<b>AI 분석 연결</b>에 Gemini 키를 입력해 주세요."); }
  rememberKey();
  state.busy = true; state.stage = stage; state.stageErr = null; state.stageNote = $("model").value;
  $("analyzeBtn").disabled = true;
  stopTimer();
  renderReport("", focus);
  const t0 = performance.now();
  state.timer = setInterval(() => { const c = $("stageClock"); if (c) c.textContent = ((performance.now() - t0) / 1000).toFixed(0); }, 1000);
  const onTry = (m, tried) => { state.stageNote = tried.length ? `${tried.at(-1).model} 사용 불가 → ${m}` : m; const n = $("stageNote"); if (n) n.textContent = state.stageNote; };
  try {
    await work(key, onTry, t0);
  } catch (e) {
    state.stageErr = { stage, msg: e.message };
  } finally {
    stopTimer(); state.stage = null; state.busy = false; $("analyzeBtn").disabled = false;
    renderReport("", focus);
  }
}

function runStage8() {
  return runStageGeneric("feas", "r2-s8", async (key, onTry, t0) => {
    const args = state.lastArgs;
    const out = await runFeasibility(key, $("model").value, args, state.result.report, onTry);
    const log = applyFeasibilityGuardrails(out.report, sourceText(args));
    state.feas = { data: out.report, guardrail_log: log, model: out.model, elapsed_sec: ((performance.now() - t0) / 1000).toFixed(1) };
    state.prd = null;
  });
}

function runStage9() {
  return runStageGeneric("prd", "r2-s9", async (key, onTry, t0) => {
    const args = state.lastArgs;
    const out = await runPrd(key, $("model").value, args, state.result.report, state.feas.data, onTry);
    const log = applyPrdGuardrails(out.report, state.feas.data, sourceText(args), (args.documents || []).length > 0);
    state.prd = { data: out.report, guardrail_log: log, model: out.model, elapsed_sec: ((performance.now() - t0) / 1000).toFixed(1) };
  });
}

const fileBase = (s) => String(s).replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
async function css() {
  if (!state.css) state.css = await fetch("report.css?v=3").then((r) => r.text()).catch(() => "");
  return state.css;
}
function save(text, name, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function download() {
  // 다운로드 파일에는 버튼·실행 안내를 빼고 결과만 넣는다
  const strip = (html) => {
    const d = document.createElement("div"); d.innerHTML = html;
    d.querySelectorAll(".ag-actions").forEach((x) => x.remove());
    d.querySelectorAll(".ag-cta").forEach((x) => { x.outerHTML = '<p class="r2-empty">아직 실행하지 않았습니다.</p>'; });
    return d.innerHTML;
  };
  const extra = extraSections().map((x) => ({ ...x, html: strip(x.html) }));
  save(standaloneHTML(state.result, state.answers, await css(), extra), `분석보고서_${fileBase(state.result.report.task_name)}.html`, "text/html");
}

// ---------- 샘플 · 입력 ----------
async function fillCase(id) {
  const c = state.cases.find((x) => x.id === id);
  if (!c) return;
  $("taskName").value = c.task_name; $("problem").value = c.problem; $("improvement").value = c.improvement;
  state.docs = [];
  for (const d of c.documents || []) { // 샘플 참고 문서 (가상 SOP·규정)
    const name = d.path.split("/").pop();
    try { state.docs.push({ name, kind: d.kind, text: await fetch(`./data/docs/${encodeURIComponent(name)}`).then((r) => r.ok ? r.text() : Promise.reject()) }); }
    catch { state.docs.push({ name, error: "샘플 문서를 불러오지 못했습니다." }); }
  }
  renderDocs();
}
async function showSample() {
  const id = $("sampleSelect").value || "T01";
  $("sampleSelect").value = id; await fillCase(id);
  const s = state.samples[id];
  if (!s) return showAlert("warn", "이 사례는 미리 실행해 둔 결과가 없습니다.");
  state.answers = [];
  state.result = { report: structuredClone(s.report), guardrail_log: s.guardrail_log, elapsed_sec: s.metrics.elapsed_sec, documents: s.documents || [],
    model: `${s.metrics.model || "gemini-3.8-flash"} · 사전 실행`, date: s.date || "2026-11-18", mode: "sample" };
  state.feas = s.feasibility ? structuredClone(s.feasibility) : null;
  state.prd = s.prd ? structuredClone(s.prd) : null;
  state.lastArgs = { taskName: $("taskName").value, problem: $("problem").value, improvement: $("improvement").value, answers: [],
    documents: state.docs.filter((d) => d.text).map(({ name, kind, text }) => ({ name, kind, text })) };
  renderReport();
}
function rememberKey() {
  if ($("rememberKey").checked) storage.set(KEY_STORE, $("apiKey").value.trim()); else storage.del(KEY_STORE);
}
function updateKeyState() {
  const ok = !!$("apiKey").value.trim();
  $("keyState").textContent = ok ? "키 입력됨" : "키 미입력";
  $("keyState").className = `state ${ok ? "ok" : ""}`;
}
function reset() {
  $("requestForm").reset(); $("sampleSelect").value = "";
  const saved = storage.get(KEY_STORE);
  if (saved) { $("apiKey").value = saved; $("rememberKey").checked = true; }
  updateKeyState();
  state.result = null; state.answers = []; state.docs = []; state.feas = null; state.prd = null; renderDocs();
  renderEmpty();
}

// ---------- 참고 문서 ----------
function renderDocs() {
  const kindOpts = (k) => DOC_KINDS.map((x) => `<option ${x === k ? "selected" : ""}>${esc(x)}</option>`).join("");
  $("docList").innerHTML = state.docs.map((d, i) => d.loading
    ? `<li class="loading"><span>⏳</span><span class="nm">${esc(d.name)} <small>읽는 중…</small></span><span></span><span></span></li>`
    : d.error
      ? `<li class="err"><span>⚠️</span><span class="nm">${esc(d.name)} <small>${esc(d.error)}</small></span><button type="button" class="rm" data-i="${i}" aria-label="삭제">✕</button></li>`
      : `<li><span>📄</span><span class="nm" title="${esc(d.name)}">${esc(d.name)} <small>${d.text.length.toLocaleString()}자</small></span>
          <select data-i="${i}" aria-label="문서 종류">${kindOpts(d.kind)}</select><button type="button" class="rm" data-i="${i}" aria-label="${esc(d.name)} 삭제">✕</button></li>`).join("");
  $("docList").querySelectorAll(".rm").forEach((b) => b.addEventListener("click", () => { state.docs.splice(+b.dataset.i, 1); renderDocs(); }));
  $("docList").querySelectorAll("select").forEach((sel) => sel.addEventListener("change", () => { state.docs[+sel.dataset.i].kind = sel.value; }));
}

async function addFiles(files) {
  const list = [...files];
  const room = MAX_FILES - state.docs.length;
  if (list.length > room) showAlert("warn", `참고 문서는 최대 ${MAX_FILES}개까지 추가할 수 있습니다.`);
  for (const f of list.slice(0, Math.max(0, room))) {
    const item = { name: f.name, loading: true };
    state.docs.push(item); renderDocs();
    try { Object.assign(item, await readDocument(f), { loading: false }); }
    catch (e) { Object.assign(item, { loading: false, error: e.message }); }
    renderDocs();
  }
}

function initDocs() {
  $("docInput").accept = ACCEPT;
  $("pasteKind").innerHTML = DOC_KINDS.map((k) => `<option>${esc(k)}</option>`).join("");
  $("docPick").addEventListener("click", () => $("docInput").click());
  $("docInput").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
  const drop = $("docDrop");
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
  $("docPasteToggle").addEventListener("click", () => { $("docPaste").hidden = !$("docPaste").hidden; if (!$("docPaste").hidden) $("pasteName").focus(); });
  $("pasteAdd").addEventListener("click", () => {
    const text = $("pasteText").value.trim();
    if (!text) return showAlert("warn", "붙여넣을 문서 내용을 입력해 주세요.");
    if (state.docs.length >= MAX_FILES) return showAlert("warn", `참고 문서는 최대 ${MAX_FILES}개까지 추가할 수 있습니다.`);
    state.docs.push({ name: $("pasteName").value.trim() || `붙여넣은 문서 ${state.docs.length + 1}`, kind: $("pasteKind").value, text });
    $("pasteName").value = ""; $("pasteText").value = ""; $("docPaste").hidden = true;
    renderDocs();
  });
}

async function init() {
  $("model").innerHTML = MODELS.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join("");
  const saved = storage.get(KEY_STORE);
  if (saved) { $("apiKey").value = saved; $("rememberKey").checked = true; }
  updateKeyState();
  $("apiKey").addEventListener("input", updateKeyState);
  $("rememberKey").addEventListener("change", rememberKey);
  $("requestForm").addEventListener("submit", (e) => { e.preventDefault(); runAnalysis([]); });
  $("resetBtn").addEventListener("click", reset);
  $("sampleSelect").addEventListener("change", () => { if ($("sampleSelect").value) fillCase($("sampleSelect").value); });
  initDocs();
  renderEmpty();
  try {
    const [cases, samples] = await Promise.all([fetch("./data/test_cases.json").then((r) => r.json()), fetch("./data/sample_results.json").then((r) => r.json()).catch(() => ({}))]);
    state.cases = cases; state.samples = samples;
    $("sampleSelect").insertAdjacentHTML("beforeend", cases.map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join(""));
  } catch { /* 샘플 없이도 직접 입력은 가능 */ }
}
init();
