// STEP 2 업무 분석: 분석 실행 · 결과 · 추가 질문 답변 · 승인 ① (AGT-03, §4 추가 질문, WS-02 / AC-03·AC-04)
//
// 흐름
//   결과 없음 / 재실행 필요(↻) → "분석 실행"(run-control, 계약 #48 start) → 2초 폴링(#49) → 끝나면 화면을 다시 읽는다.
//   결과 표시는 analysis.payload.json(M3b T1) 구조: claim 마다 근거 태그(확인/추정/미확인)·evidence·source_doc.
//   추가 질문(q1~q5)에 답하면 save_input(answers, #21') → 입력이 바뀌어 STEP 2 가 ↻ → "재분석".
//   M2 fixture 처럼 새 스키마가 아닌 결과는 "이전 형식" 안내와 함께 원문 목록을 텍스트로 보여 준다.
//
// 안전 (SEC-03): payload 는 LLM 출력(공격자가 조작한 참고문서 영향 가능)이다. 모든 값은 h() 텍스트 노드로만 넣는다.
// 승인 버튼·실행 버튼 표시는 편의다. 실제 검사(최신 버전·재실행 필요·잠금·소유·한도)는 서버가 한다.
import { h, notice, setBusy, mount, setText, uid } from '../render.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { createRunControl } from '../components/run-control.js';
import { formatDateTime } from '../format.js';
import { stepHeader, payloadView, artifactMeta, tagBadge, stripControlChars } from './common.js';

const TAGS = ['확인', '추정', '미확인'];
/** 질문 하나에 대한 답 최대 길이(계약 #21', api.ANSWER_LIMITS 와 같음) */
const ANSWER_MAX = 2000;
const ANSWER_COUNT_MAX = 10;

// ---------------------------------------------------------------------------
// 스키마 판별 (화면 표시용 느슨한 검사 — 최종 검증은 서버 validate_schema)
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

function isClaim(c, key = 'content') {
  return isObj(c) && isText(c[key]) && TAGS.includes(c.tag);
}

function optArray(v) {
  return v === undefined || v === null || Array.isArray(v);
}

/**
 * analysis.payload.json 형태인가. 아니면(M2 fixture: 문자열 목록 등) 대체 표시를 쓴다.
 * @param {any} p
 */
export function isAnalysisPayload(p) {
  if (!isObj(p)) return false;
  if (!isText(p.summary) || !isClaim(p.task_purpose)) return false;
  for (const [key, textKey, min] of [
    ['as_is', 'step', 1],
    ['problems', 'content', 1],
    ['goals', 'content', 1],
  ]) {
    if (!Array.isArray(p[key]) || p[key].length < min || !p[key].every((c) => isClaim(c, textKey))) return false;
  }
  if (!optArray(p.expected_effects) || !(p.expected_effects ?? []).every((c) => isClaim(c))) return false;
  if (!optArray(p.reference_findings) || !(p.reference_findings ?? []).every((f) => isObj(f) && isText(f.content))) return false;
  if (!optArray(p.questions) || !(p.questions ?? []).every((q) => isObj(q) && isText(q.id) && isText(q.question))) return false;
  if (!optArray(p.unconfirmed) || !optArray(p.confirmed_categories)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 결과 표시 (새 스키마)
// ---------------------------------------------------------------------------

function str(v) {
  return typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
}

/** claim 한 건: 태그 배지 + 내용 + 근거·출처 */
function claimBody(c, textKey = 'content', prefix = null) {
  const evidence = str(c.evidence).trim();
  const source = str(c.source_doc).trim();
  return [
    h('div', { class: 'claim__head' }, tagBadge(c.tag), h('span', { class: 'claim__text' }, prefix ? `${prefix} ` : null, str(c[textKey]))),
    evidence || source
      ? h(
          'p',
          { class: 'claim__evidence' },
          evidence ? [h('span', { class: 'claim__label' }, c.tag === '확인' ? '인용 ' : '근거 '), c.tag === '확인' ? `“${evidence}”` : evidence] : null,
          source ? h('span', { class: 'claim__source' }, `${evidence ? ' · ' : ''}출처: ${source}`) : null,
        )
      : null,
  ];
}

function claimList(items, { ordered = false, textKey = 'content' } = {}) {
  if (!items || items.length === 0) return h('p', { class: 'payload__empty' }, '(없음)');
  return h(ordered ? 'ol' : 'ul', { class: `claim-list${ordered ? ' claim-list--ordered' : ''}` }, items.map((c) => h('li', { class: 'claim' }, claimBody(c, textKey))));
}

function tagCounts(p) {
  if (isObj(p.tags) && ['confirmed', 'estimated', 'unconfirmed'].every((k) => Number.isFinite(Number(p.tags[k])))) {
    return { 확인: Number(p.tags.confirmed), 추정: Number(p.tags.estimated), 미확인: Number(p.tags.unconfirmed) };
  }
  const counts = { 확인: 0, 추정: 0, 미확인: 0 };
  const all = [p.task_purpose, ...(p.as_is ?? []), ...(p.problems ?? []), ...(p.goals ?? []), ...(p.expected_effects ?? [])];
  for (const c of all) if (isObj(c) && counts[c.tag] !== undefined) counts[c.tag] += 1;
  return counts;
}

function block(title, ...body) {
  return h('div', { class: 'analysis__block' }, h('h3', { class: 'analysis__title' }, title), ...body);
}

/** analysis.payload 표시 (질문은 아래 답변 영역에서 따로 보여 준다) */
function analysisView(p) {
  const counts = tagCounts(p);
  const asIs = [...p.as_is].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  const findings = p.reference_findings ?? [];
  const cats = (p.confirmed_categories ?? []).filter((c) => typeof c === 'string');
  const unconfirmed = (p.unconfirmed ?? []).filter((c) => typeof c === 'string');

  return h(
    'div',
    { class: 'analysis' },
    h(
      'div',
      { class: 'tag-summary', 'aria-label': '근거 태그 집계' },
      h('span', { class: 'tag-summary__label' }, '근거 태그'),
      TAGS.map((t) => h('span', { class: 'tag-summary__item' }, tagBadge(t), ` ${counts[t]}건`)),
    ),
    block('요약', h('p', { class: 'analysis__para' }, str(p.summary))),
    block('업무 목적', h('div', { class: 'claim claim--single' }, claimBody(p.task_purpose))),
    block('AS-IS 프로세스', claimList(asIs, { ordered: true, textKey: 'step' })),
    block('문제점', claimList(p.problems)),
    block('개선 목표', claimList(p.goals)),
    block('기대 효과', claimList(p.expected_effects ?? [])),
    findings.length
      ? block(
          '참고문서 검토',
          h(
            'ul',
            { class: 'claim-list' },
            findings.map((f) =>
              h(
                'li',
                { class: 'claim' },
                h('div', { class: 'claim__head' }, h('span', { class: 'badge badge--muted' }, str(f.type) || '기타'), h('span', { class: 'claim__text' }, str(f.content))),
                h(
                  'p',
                  { class: 'claim__evidence' },
                  h('span', { class: 'claim__source' }, `문서: ${str(f.doc) || '(이름 없음)'}`),
                  str(f.evidence).trim() ? [' · ', h('span', { class: 'claim__label' }, '인용 '), `“${str(f.evidence).trim()}”`] : null,
                ),
              ),
            ),
          ),
        )
      : null,
    cats.length ? block('이미 확인된 정보', h('ul', { class: 'chips' }, cats.map((c) => h('li', { class: 'chip' }, c)))) : null,
    block('확인되지 않은 사항', unconfirmed.length ? h('ul', { class: 'payload__list' }, unconfirmed.map((u) => h('li', {}, u))) : h('p', { class: 'payload__empty' }, '(없음)')),
    isText(p.analysis_basis) ? block('분석 근거와 한계', h('p', { class: 'analysis__para analysis__para--muted' }, str(p.analysis_basis))) : null,
  );
}

/** 새 스키마가 아닌 결과(M2 fixture 등): 안내 + 원문 목록을 텍스트로 */
function legacyView(payload) {
  return h(
    'div',
    { class: 'analysis analysis--legacy' },
    notice('info', '이전 형식의 결과입니다. 근거 태그(확인/추정/미확인)가 없는 형식이라 저장된 내용을 그대로 보여 줍니다. 분석을 다시 실행하면 새 형식으로 표시됩니다.'),
    payloadView(payload),
  );
}

// ---------------------------------------------------------------------------
// 추가 질문 답변 (§4, C20)
// ---------------------------------------------------------------------------

function normAnswers(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a) => isObj(a) && typeof a.answer === 'string')
    .map((a) => ({ question_id: str(a.question_id), question: str(a.question), answer: str(a.answer) }));
}

/**
 * @param {object} opts
 * @returns {{ el: HTMLElement, setRunning: (running: boolean) => void }}
 */
function questionsSection({ ws, input, questions, approved }) {
  const { ctx, projectId } = ws;
  const prev = normAnswers(input?.payload?.answers);
  const qTexts = new Set(questions.map((q) => str(q.question)));
  const slot = h('div', { class: 'message-slot' });

  // 현재 질문 칸 (같은 질문 문구에 대한 이전 답을 채운다)
  const items = questions.map((q) => {
    const match = prev.find((a) => a.question === str(q.question)) ?? null;
    const ta = h('textarea', {
      class: 'input textarea qa-item__answer',
      rows: '3',
      maxlength: String(ANSWER_MAX),
      placeholder: '알고 있는 만큼 적어 주세요. 모르면 비워 두어도 됩니다.',
    });
    ta.value = match ? match.answer : '';
    const id = uid('qa');
    ta.id = id;
    const reasonId = uid('qr');
    ta.setAttribute('aria-describedby', reasonId);
    return {
      q,
      ta,
      el: h(
        'li',
        { class: 'qa-item' },
        h(
          'label',
          { class: 'qa-item__q', for: id },
          h('span', { class: 'qa-item__id' }, str(q.id)),
          q.category ? h('span', { class: 'badge badge--muted' }, str(q.category)) : null,
          h('span', { class: 'qa-item__text' }, str(q.question)),
        ),
        h('p', { class: 'qa-item__reason', id: reasonId }, q.reason ? `필요한 이유: ${str(q.reason)}` : ''),
        ta,
      ),
    };
  });

  // 지난 분석의 질문에 대한 답(지금 질문 목록에 없는 것) — 기본 유지, 빼기 가능
  let others = prev.filter((a) => !qTexts.has(a.question) && a.answer.trim());
  const othersList = h('ul', { class: 'prev-answers__list' });
  const othersWrap = h('div', { class: 'prev-answers' });

  function build() {
    const current = items
      .map(({ q, ta }) => ({ question_id: str(q.id), question: str(q.question), answer: stripControlChars(ta.value).trim() }))
      .filter((a) => a.answer);
    const used = new Set(current.map((a) => a.question_id));
    const kept = others.map((a, i) => {
      let qid = a.question_id || `prev${i + 1}`;
      if (used.has(qid)) qid = `prev-${qid}`.slice(0, 64);
      let n = 2;
      while (used.has(qid)) qid = `prev${i + 1}-${n++}`;
      used.add(qid);
      return { question_id: qid, question: a.question, answer: a.answer };
    });
    return [...current, ...kept];
  }
  const initialJson = JSON.stringify(build());

  const saveBtn = h('button', { class: 'btn btn--primary', type: 'button' }, '답변 저장');
  const countEl = h('span', { class: 'field__hint qa__count' });
  let running = false;
  let saving = false;

  function update() {
    const list = build();
    const dirty = JSON.stringify(list) !== initialJson;
    saveBtn.disabled = !dirty || running || saving;
    setText(countEl, list.length > ANSWER_COUNT_MAX ? `답변은 ${ANSWER_COUNT_MAX}개까지 저장됩니다. 지난 답변 중 오래된 것부터 빠집니다.` : dirty ? '저장하지 않은 답변이 있습니다.' : '');
  }

  function drawOthers() {
    if (others.length === 0) {
      othersWrap.replaceChildren();
      return;
    }
    mount(
      othersList,
      others.map((a, idx) =>
        h(
          'li',
          { class: 'prev-answers__item' },
          h('div', { class: 'prev-answers__body' }, h('p', { class: 'prev-answers__q' }, a.question || '(질문 없음)'), h('p', { class: 'prev-answers__a' }, a.answer)),
          h(
            'button',
            {
              class: 'btn btn--ghost btn--sm',
              type: 'button',
              'aria-label': `지난 답변 빼기: ${a.question.slice(0, 40)}`,
              onClick: () => {
                others = others.filter((_, i) => i !== idx);
                drawOthers();
                update();
              },
            },
            '빼기',
          ),
        ),
      ),
    );
    mount(
      othersWrap,
      h('h3', { class: 'analysis__title' }, '지난 분석에서 답한 내용'),
      h('p', { class: 'field__hint' }, '지금 질문 목록에는 없지만 다음 분석에도 함께 보냅니다. 필요 없으면 빼 주세요.'),
      othersList,
    );
  }

  for (const { ta } of items) ta.addEventListener('input', update);

  saveBtn.addEventListener('click', async () => {
    if (!input) {
      mount(slot, notice('err', 'STEP 1 입력을 먼저 저장해 주세요.'));
      return;
    }
    const answers = build().slice(0, ANSWER_COUNT_MAX);
    const ok = await confirmDialog({
      title: '답변을 저장할까요?',
      body: [
        h('p', {}, '답변은 STEP 1 입력에 함께 저장되고, 분석을 다시 실행해야 결과에 반영됩니다(↻).'),
        approved ? h('p', { class: 'dialog__warn' }, '이미 승인 ①을 했습니다. 저장하면 재분석 후 다시 승인해야 하고, 뒤 단계도 다시 실행해야 합니다.') : null,
      ],
      confirmText: '저장',
    });
    if (!ok || ws.isStale()) return;
    saving = true;
    const done = setBusy(saveBtn, '저장 중…');
    const res = await ctx.api.saveInput({
      projectId,
      taskName: null,
      problem: stripControlChars(input.payload?.problem ?? ''),
      goal: typeof input.payload?.goal === 'string' && input.payload.goal.trim() ? stripControlChars(input.payload.goal) : null,
      answers, // [] 이면 서버가 답변을 지운다(backend T3)
    });
    if (ws.isStale()) return;
    saving = false;
    if (res.error) {
      done();
      update();
      mount(slot, notice('err', res.error.message));
      return;
    }
    ctx.setFlash('ok', '답변을 저장했습니다. 아래 "재분석 실행"을 눌러야 결과에 반영됩니다(↻).');
    ws.reload();
  });

  drawOthers();
  update();

  const el = h(
    'div',
    { class: 'qa' },
    h('h2', { class: 'section-title' }, `추가 질문 (${questions.length})`),
    h('p', { class: 'field__hint' }, '분석 정확도를 높이기 위한 질문입니다. 답을 저장하면 재분석할 수 있습니다. 개인정보는 적지 마세요.'),
    slot,
    questions.length ? h('ol', { class: 'qa__list' }, items.map((i) => i.el)) : h('p', { class: 'payload__empty' }, '추가 질문이 없습니다.'),
    othersWrap,
    questions.length || others.length ? h('div', { class: 'btn-row' }, saveBtn, countEl) : null,
  );
  return {
    el,
    setRunning(v) {
      running = v;
      for (const { ta } of items) ta.disabled = v;
      update();
    },
  };
}

// ---------------------------------------------------------------------------
// 화면
// ---------------------------------------------------------------------------

/**
 * @param {object} ws workspace 컨텍스트 (ws.run: 실행 추적기, ws.runReady)
 * @returns {Promise<HTMLElement>}
 */
export async function render(ws) {
  const { ctx, projectId } = ws;
  const st = ws.states[1];
  const [artRes, inputRes] = await Promise.all([
    ctx.api.getLatestArtifact(projectId, 'analysis'),
    ctx.api.getLatestArtifact(projectId, 'input'),
    ws.runReady,
  ]);
  if (ws.isStale()) return h('div');
  const { data: art, error } = artRes;
  const input = inputRes.data ?? null;

  const head = stepHeader(2, '업무 입력을 AI가 분석해 AS-IS 프로세스, 문제점, 개선 목표를 정리합니다. 결과를 확인하고 승인 ①을 하면 STEP 3 적합성 판정이 열립니다.');

  if (error) {
    return h(
      'section',
      { class: 'card step-card' },
      ...head,
      notice('err', error.message),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn btn--primary', type: 'button', onClick: () => ws.reload() }, '다시 불러오기')),
    );
  }

  const tracker = ws.run;
  const approved = !!art && !!art.approved_at && st.state === 'done';
  const isStaleStep = st.state === 'stale';
  const valid = !!art && isAnalysisPayload(art.payload);

  // ---- 실행 영역 ----
  let runArea = null;
  if (tracker && !approved) {
    let startLabel = '분석 실행';
    let lead = 'STEP 1 입력으로 AI 분석을 실행합니다. 입력은 개인정보를 가린 뒤 보내며, 보통 1~2분 걸립니다. 진행 상황은 오른쪽 실행 로그에서 볼 수 있습니다.';
    let secondary = false;
    if (art && isStaleStep) {
      startLabel = '재분석 실행';
      lead = 'STEP 1 입력이나 추가 질문 답변이 바뀌었습니다. 분석을 다시 실행해 주세요(↻).';
    } else if (art) {
      startLabel = '다시 분석';
      lead = '결과가 마음에 들지 않으면 다시 분석할 수 있습니다. 새 결과가 최신 버전이 됩니다.';
      secondary = true;
    }
    const control = createRunControl(tracker, {
      api: ctx.api,
      startLabel,
      runningTitle: '분석 실행 중',
      secondary,
      canStart: () => {
        if (!input) return { ok: false, reason: 'STEP 1 입력을 먼저 저장해 주세요.' };
        if (art && !isStaleStep) {
          return {
            ok: true,
            confirm: () =>
              confirmDialog({
                title: '분석을 다시 실행할까요?',
                body: [h('p', {}, '새 분석 결과가 최신 버전이 되고, 지금 결과는 이전 버전으로 남습니다.'), h('p', {}, '오늘 실행 한도를 1회 이상 사용합니다.')],
                confirmText: '다시 분석',
              }),
          };
        }
        return { ok: true };
      },
      onFinished: (run) => {
        if (ws.isStale()) return;
        if (run.status === 'awaiting_approval' || run.status === 'completed') {
          ctx.setFlash('ok', '분석이 끝났습니다. 결과를 확인하고 승인 ①을 해 주세요.');
          ws.reload();
        } else {
          ws.refresh(); // 사이드바·작업 상태만 다시 읽는다
        }
      },
    });
    runArea = h('div', { class: 'run-section' }, h('h2', { class: 'section-title' }, '분석 실행'), h('p', { class: 'field__hint' }, lead), control.el);
  }
  // 승인된 결과에는 실행 버튼을 두지 않는다: 재분석은 STEP 1 입력·답변을 바꾼 뒤(↻)

  if (!art) {
    return h('section', { class: 'card step-card' }, ...head, runArea ?? notice('info', '분석 결과가 아직 없습니다.'));
  }

  // ---- 결과 ----
  const runningNote = h('div', { class: 'message-slot' });
  const resultArea = h(
    'div',
    { class: 'result-section' },
    h('h2', { class: 'section-title' }, '분석 결과'),
    runningNote,
    artifactMeta(art),
    valid ? analysisView(art.payload) : legacyView(art.payload),
  );

  const qa = valid ? questionsSection({ ws, input, questions: art.payload.questions ?? [], approved }) : null;

  // ---- 승인 영역 ----
  const msgSlot = h('div', { class: 'message-slot' });
  const isLatest = st.artifact_id === art.id;
  let approveArea;
  let approveBtn = null;
  let approveBlocked = false;

  if (approved) {
    approveArea = h(
      'div',
      { class: 'approve approve--done' },
      h('span', { class: 'approve__icon', 'aria-hidden': 'true' }, '✓'),
      h('span', {}, `승인 ① 완료 · ${formatDateTime(art.approved_at)}`),
    );
  } else {
    approveBtn = h('button', { class: 'btn btn--primary', type: 'button' }, '승인 ① — 분석 결과 확정');
    let reason = null;
    if (isStaleStep) {
      reason = `${art.approved_at ? '승인 ① 이후 ' : ''}앞 단계(STEP 1 입력 또는 추가 질문 답변)가 바뀌어 분석을 다시 실행해야 합니다(↻). 위의 "재분석 실행"을 눌러 주세요.`;
    } else if (!isLatest) reason = '최신 결과가 아닙니다. 새로고침해 주세요.';
    if (reason) {
      approveBlocked = true;
      approveBtn.disabled = true;
      approveBtn.setAttribute('aria-describedby', 'approve-reason');
    }
    approveBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '분석 결과를 승인할까요? (승인 ①)',
        body: [
          h('p', {}, '승인하면 STEP 3 적합성 판정이 열립니다.'),
          h('p', {}, '승인 후 STEP 1 입력이나 추가 질문 답변을 바꾸면 분석을 다시 실행하고 다시 승인해야 합니다.'),
        ],
        confirmText: '승인',
      });
      if (!ok || ws.isStale()) return;
      const done = setBusy(approveBtn, '승인 중…');
      const res = await ctx.api.approveArtifact(art.id);
      if (ws.isStale()) return;
      if (res.error) {
        done();
        mount(
          msgSlot,
          notice('err', [
            res.error.message,
            ['not_latest', 'stale', 'stage_locked'].includes(res.error.code)
              ? [' ', h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => ws.reload() }, '새로고침')]
              : null,
          ]),
        );
        return;
      }
      ctx.setFlash('ok', '승인 ①을 완료했습니다. STEP 3 적합성 판정이 열렸습니다.');
      ws.reload(); // 사이드바 상태(#19)와 작업 상태를 서버에서 다시 읽는다
    });
    approveArea = h(
      'div',
      { class: 'approve' },
      reason ? h('div', { class: 'notice notice--warn', id: 'approve-reason', role: 'alert' }, reason) : null,
      h('div', { class: 'btn-row' }, approveBtn),
    );
  }

  // 실행 중에는 승인·답변 저장을 막는다(편의. 서버도 최신 버전·stale 로 막는다)
  if (tracker) {
    tracker.subscribe((s) => {
      const running = s.running || s.starting;
      if (approveBtn && !approveBlocked && approveBtn.getAttribute('aria-busy') !== 'true') approveBtn.disabled = running;
      if (qa) qa.setRunning(running);
      if (running) mount(runningNote, notice('info', '새 분석이 진행 중입니다. 끝나면 아래 결과가 새 버전으로 바뀝니다.'));
      else runningNote.replaceChildren();
    });
  }

  return h(
    'section',
    { class: 'card step-card' },
    ...head,
    approved ? null : runArea,
    resultArea,
    qa ? qa.el : null,
    h('h2', { class: 'section-title' }, '사람 확인 (승인 ①)'),
    msgSlot,
    approveArea,
    st.state === 'done' ? h('div', { class: 'btn-row step-card__next' }, h('a', { class: 'btn btn--ghost', href: `#/p/${projectId}/step/3` }, 'STEP 3 적합성 판정으로')) : null,
  );
}
