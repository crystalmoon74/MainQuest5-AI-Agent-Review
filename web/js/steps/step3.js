// STEP 3 적합성 판정: 판정 실행 · 결과(대표 등급·근거·단위 점수표·교정 내역) · 부적합 리포트 · 승인 ② (M3b-2 T26 / AC-05)
//
// - 실행은 STEP 2 와 같은 run-control(계약 #48 stage 'assess') + 실행 로그 패널.
// - 등급은 AI 가 아니라 규칙 엔진(grading_rules.json, rules_version)이 계산한 값이다. 화면에 그렇게 표시한다(§6.2).
// - 승인 ②: "그대로 승인" 또는 "조정"(등급 선택 + 점수 편집 + 사유 10~1,000자) → api.approveAssessment(#53').
//   점수만 바꿔도 등급은 다시 계산되지 않는다(C15) — 화면이 등급도 고르도록 안내한다.
// - D/보류: 부적합 리포트(report_md)를 renderMarkdown 으로 보여 주고 MD 로 내려받는다. 승인 ② 뒤 작업은 종료(부적합), STEP 4 잠김.
// 안전 (SEC-03): payload 는 LLM·규칙 엔진 출력. 텍스트 노드로만 넣고, Markdown 은 renderMarkdown(정화) 한 곳으로만.
import { h, notice, setBusy, mount, renderMarkdown, setText } from '../render.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { createRunControl } from '../components/run-control.js';
import { createScoreTable, adjustmentView, ruleLogView, gradePill, GRADE_FULL_LABELS, setCounter } from '../components/score-table.js';
import { downloadMarkdown, reportFilename } from '../export.js';
import { formatDateTime } from '../format.js';
import { charLength } from '../api.js';
import { stepHeader, payloadView, artifactMeta } from './common.js';

/** SEC-F-25 (M4 T10): 부적합 리포트 .md 는 원문 그대로 내려받는다. 부적합 리포트는 HTML 내려받기가 없어 둘째 문장이 STEP 5 PRD 안내와 다르다. */
const REPORT_MD_RAW_NOTICE = 'Markdown 파일은 원문 그대로입니다. 다른 시스템에 게시할 때는 내용을 확인한 뒤 게시하세요.';

const GRADES = ['A', 'B', 'C', 'D', 'HOLD'];
const CLOSING = new Set(['D', 'HOLD']);
const REASON_MIN = 10;
const REASON_MAX = 1000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v === null || v === undefined ? '' : String(v));

/** 화면 표시용 느슨한 검사 (최종 검증은 서버 validate_schema) */
export function isAssessmentPayload(p) {
  return isObj(p) && GRADES.includes(p.grade) && Array.isArray(p.units) && p.units.every((u) => isObj(u) && Array.isArray(u.scores));
}

/** 문자열·객체가 섞인 목록 → <ul> */
function looseList(items, fmt) {
  const list = Array.isArray(items) ? items.filter((x) => x !== null && x !== undefined && x !== '') : [];
  if (list.length === 0) return null;
  return h(
    'ul',
    { class: 'plain-list' },
    list.map((x) => h('li', {}, typeof x === 'string' ? x : fmt ? fmt(x) : Object.values(isObj(x) ? x : { v: x }).map(str).filter(Boolean).join(' · '))),
  );
}

function section(title, body) {
  if (!body) return null;
  return h('div', { class: 'result-block' }, h('h3', { class: 'result-block__title' }, title), body);
}

function summaryView(p) {
  const m = isObj(p.metrics) ? p.metrics : {};
  const pct = (v) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : '-');
  return h(
    'div',
    { class: 'grade-summary' },
    h(
      'div',
      { class: 'grade-summary__main' },
      h('span', { class: 'grade-summary__label' }, '대표 등급'),
      h('span', { class: `grade-big grade-big--${p.grade.toLowerCase()}` }, p.grade === 'HOLD' ? '보류' : p.grade),
      h('span', { class: 'grade-summary__name' }, str(p.grade_label) || GRADE_FULL_LABELS[p.grade]),
    ),
    h(
      'dl',
      { class: 'meta-list meta-list--inline' },
      h('dt', {}, '신뢰도'),
      h('dd', {}, str(p.confidence) || '-'),
      h('dt', {}, '업무 단위'),
      h('dd', {}, `${Number(m.units ?? p.units.length)}개`),
      h('dt', {}, '미확인 비율'),
      h('dd', {}, pct(m.unknown_ratio)),
      h('dt', {}, 'Hard-stop 단위'),
      h('dd', {}, `${Number(m.hard_stop_count ?? p.units.filter((u) => u.hard_stop).length)}개`),
      p.agent_name ? [h('dt', {}, 'Agent 이름(제안)'), h('dd', {}, str(p.agent_name))] : null,
    ),
    h('p', { class: 'field__hint' }, `등급과 신뢰도는 AI가 아니라 규칙(${str(p.rules_version) || 'grading_rules'})에 따라 코드가 계산했습니다. AI는 단위별 점수와 근거만 제안합니다.`),
  );
}

/** 부적합 리포트 (D/HOLD) */
function reportSection(ws, art) {
  const md = str(art.payload.report_md);
  const box = h('div', { class: 'report-box' }, h('p', { class: 'field__hint' }, '리포트를 불러오는 중…'));
  if (md) renderMarkdown(md).then((el) => mount(box, el));
  else mount(box, notice('info', '부적합 리포트가 아직 없습니다. 승인 ②를 하면 고정 문구 리포트가 만들어집니다.'));
  const dl = md
    ? h(
        'button',
        {
          class: 'btn btn--ghost btn--sm',
          type: 'button',
          onClick: () => downloadMarkdown(reportFilename(ws.project.task_name, art.version), md),
        },
        '리포트 Markdown 내려받기',
      )
    : null;
  return h(
    'div',
    { class: 'result-block report' },
    h('div', { class: 'report__head' }, h('h3', { class: 'result-block__title' }, '부적합 리포트'), dl),
    dl ? h('p', { class: 'field__hint md-raw-notice' }, REPORT_MD_RAW_NOTICE) : null,
    box,
  );
}

/**
 * @param {object} ws workspace 컨텍스트
 * @returns {Promise<HTMLElement>}
 */
export async function render(ws) {
  const { ctx, projectId } = ws;
  const st = ws.states[2];
  const [artRes] = await Promise.all([ctx.api.getLatestArtifact(projectId, 'assessment'), ws.runReady]);
  if (ws.isStale()) return h('div');
  const { data: art, error } = artRes;

  const head = stepHeader(
    3,
    '승인된 분석을 바탕으로 업무 단위별 C1~C8 점수와 Hard-stop 규칙을 보고 등급(A/B/C/D/보류)을 정합니다. 결과를 확인하고 승인 ②를 하면 PRD 생성(A·B·C) 또는 종료(D·보류)로 이어집니다.',
  );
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
  const valid = !!art && isAssessmentPayload(art.payload);

  // ---- 실행 영역 ----
  let runArea = null;
  if (tracker && !approved) {
    let startLabel = '판정 실행';
    let lead = '승인된 분석 결과(와 참고문서 마스킹본)로 적합성 판정을 실행합니다. 보통 1~2분 걸리고, 진행 상황은 오른쪽 실행 로그에서 볼 수 있습니다.';
    let secondary = false;
    if (art && isStaleStep) {
      startLabel = '재판정 실행';
      lead = '앞 단계(분석)가 바뀌었습니다. 판정을 다시 실행해 주세요(↻).';
    } else if (art) {
      startLabel = '다시 판정';
      lead = '다시 판정하면 새 결과가 최신 버전이 됩니다. 점수·등급을 고치려면 아래 승인 ②의 “조정”을 쓰는 편이 빠릅니다.';
      secondary = true;
    }
    const control = createRunControl(tracker, {
      api: ctx.api,
      startLabel,
      runningTitle: '판정 실행 중',
      secondary,
      canStart: () => {
        if (art && !isStaleStep) {
          return {
            ok: true,
            confirm: () =>
              confirmDialog({
                title: '판정을 다시 실행할까요?',
                body: [h('p', {}, '새 판정 결과가 최신 버전이 되고, 지금 결과는 이전 버전으로 남습니다.'), h('p', {}, '오늘 실행 한도를 1회 이상 사용합니다.')],
                confirmText: '다시 판정',
              }),
          };
        }
        return { ok: true };
      },
      onFinished: (run) => {
        if (ws.isStale()) return;
        if (run.status === 'awaiting_approval' || run.status === 'completed') {
          ctx.setFlash('ok', '판정이 끝났습니다. 결과를 확인하고 승인 ②를 해 주세요.');
          ws.reload();
        } else {
          ws.refresh();
        }
      },
    });
    runArea = h('div', { class: 'run-section' }, h('h2', { class: 'section-title' }, '판정 실행'), h('p', { class: 'field__hint' }, lead), control.el);
  }

  if (!art) {
    return h('section', { class: 'card step-card' }, ...head, runArea ?? notice('info', '판정 결과가 아직 없습니다.'));
  }

  if (!valid) {
    return h(
      'section',
      { class: 'card step-card' },
      ...head,
      approved ? null : runArea,
      h(
        'div',
        { class: 'result-section' },
        h('h2', { class: 'section-title' }, '판정 결과'),
        notice('info', '이전 형식의 결과입니다. 판정을 다시 실행하면 새 형식(단위별 점수표)으로 표시됩니다.'),
        artifactMeta(art),
        payloadView(art.payload),
      ),
    );
  }

  const p = art.payload;
  const closing = CLOSING.has(p.grade);
  const table = createScoreTable(p.units);
  const runningNote = h('div', { class: 'message-slot' });

  const resultArea = h(
    'div',
    { class: 'result-section' },
    h('h2', { class: 'section-title' }, '판정 결과'),
    runningNote,
    artifactMeta(art),
    summaryView(p),
    section('등급 근거', looseList(p.grade_rationale)),
    adjustmentView(p.adjustment, p.units),
    closing ? reportSection(ws, art) : null,
    h('h3', { class: 'result-block__title' }, '업무 단위별 점수'),
    table.el,
    ruleLogView(p.rule_log),
    section('사람 승인 지점(HITL)', looseList(p.hitl_points, (x) => [str(x.task), x.approver ? ` — 승인: ${str(x.approver)}` : '', x.reason ? ` (${str(x.reason)})` : ''].join(''))),
    section('위험', looseList(p.risks)),
    section('전제 조건', looseList(p.preconditions)),
    section('대안', looseList(p.alternatives)),
    p.expected_benefit ? section('기대 효과', h('p', {}, str(p.expected_benefit))) : null,
    section('확인이 필요한 질문', looseList(p.questions, (x) => [str(x.question), x.reason ? ` — ${str(x.reason)}` : ''].join(''))),
  );

  // ---- 승인 ② ----
  const msgSlot = h('div', { class: 'message-slot' });
  const isLatest = st.artifact_id === art.id;
  let approveArea;
  let setRunningUi = () => {};

  if (approved) {
    approveArea = h(
      'div',
      {},
      h(
        'div',
        { class: 'approve approve--done' },
        h('span', { class: 'approve__icon', 'aria-hidden': 'true' }, '✓'),
        h('span', {}, `승인 ② 완료 · ${formatDateTime(art.approved_at)} · 등급 `, gradePill(p.grade)),
      ),
      closing
        ? notice('info', '부적합(D·보류)으로 확정되어 작업이 종료(부적합)되었습니다. PRD 생성(STEP 4)은 열리지 않습니다. 부적합 리포트는 위에서 내려받을 수 있습니다.')
        : h('div', { class: 'btn-row step-card__next' }, h('a', { class: 'btn btn--primary', href: `#/p/${projectId}/step/4` }, 'STEP 4 PRD 생성으로')),
    );
  } else {
    let blockReason = null;
    if (isStaleStep) blockReason = '앞 단계(분석)가 바뀌어 판정을 다시 실행해야 합니다(↻). 위의 “재판정 실행”을 눌러 주세요.';
    else if (!isLatest) blockReason = '최신 결과가 아닙니다. 새로고침해 주세요.';

    // 조정 입력
    const gradeSelect = h(
      'select',
      { class: 'select', id: `adj-grade-${art.id.slice(0, 8)}` },
      GRADES.map((g) => h('option', { value: g }, `${GRADE_FULL_LABELS[g]}${g === p.grade ? ' (현재)' : ''}`)),
    );
    gradeSelect.value = p.grade;
    const reasonEl = h('textarea', {
      class: 'input textarea',
      id: `adj-reason-${art.id.slice(0, 8)}`,
      rows: '3',
      maxlength: String(REASON_MAX + 200),
      placeholder: '예: 현업 확인 결과 지급 승인은 담당 팀장이 직접 판단해야 해서 D로 조정',
    });
    const reasonCount = h('span', { class: 'counter' });
    const changeSummary = h('p', { class: 'adjust__summary', 'aria-live': 'polite' });
    const plainBtn = h('button', { class: 'btn btn--primary', type: 'button' }, '그대로 승인 ②');
    const adjustToggle = h('button', { class: 'btn btn--ghost', type: 'button', 'aria-expanded': 'false' }, '등급·점수 조정');
    const adjustBtn = h('button', { class: 'btn btn--primary', type: 'button', disabled: true }, '조정 내용으로 승인 ②');
    const cancelAdjust = h('button', { class: 'btn btn--ghost', type: 'button' }, '조정 취소');
    const adjustBox = h(
      'div',
      { class: 'adjust', hidden: true },
      h('p', { class: 'field__hint' }, '아래 점수표에서 점수를 바꾸고, 필요하면 등급을 고른 뒤 사유를 적어 주세요. 점수를 바꿔도 등급은 자동으로 다시 계산되지 않습니다.'),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: gradeSelect.id }, '최종 등급'), gradeSelect),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: reasonEl.id }, '조정 사유 (변경이 있으면 필수, 10자 이상)'), reasonEl, reasonCount),
      changeSummary,
      h('div', { class: 'btn-row' }, adjustBtn, cancelAdjust),
    );
    let running = false;

    const gradeChanged = () => gradeSelect.value !== p.grade;
    const reasonLen = () => charLength(reasonEl.value.trim());
    function refreshAdjust() {
      const changes = table.getChanges();
      const changed = gradeChanged() || changes.length > 0;
      const n = reasonLen();
      setCounter(reasonCount, n, REASON_MIN, REASON_MAX);
      const parts = [];
      if (gradeChanged()) parts.push(`등급 ${p.grade === 'HOLD' ? '보류' : p.grade} → ${gradeSelect.value === 'HOLD' ? '보류' : gradeSelect.value}`);
      if (changes.length) parts.push(`점수 ${changes.length}건 변경`);
      if (!gradeChanged() && changes.length) parts.push('등급은 그대로(필요하면 위에서 고르세요)');
      setText(changeSummary, changed ? `바뀐 내용: ${parts.join(' · ')}` : '아직 바뀐 내용이 없습니다. 바꾸지 않으려면 “그대로 승인 ②”를 쓰세요.');
      adjustBtn.disabled = running || !!blockReason || !changed || n < REASON_MIN || n > REASON_MAX;
    }
    gradeSelect.addEventListener('change', refreshAdjust);
    reasonEl.addEventListener('input', refreshAdjust);
    table.onChange(refreshAdjust);

    function setAdjusting(on) {
      adjustBox.hidden = !on;
      adjustToggle.setAttribute('aria-expanded', String(on));
      adjustToggle.hidden = on;
      plainBtn.hidden = on;
      table.setEditable(on);
      if (!on) {
        table.reset();
        gradeSelect.value = p.grade;
        reasonEl.value = '';
      }
      refreshAdjust();
      if (on) gradeSelect.focus();
    }
    adjustToggle.addEventListener('click', () => setAdjusting(true));
    cancelAdjust.addEventListener('click', () => setAdjusting(false));

    async function submit({ adjust }) {
      const changes = adjust ? table.getChanges() : [];
      const finalGrade = adjust ? gradeSelect.value : p.grade;
      const reason = adjust ? reasonEl.value.trim() : null;
      const ok = await confirmDialog({
        title: adjust ? '조정한 내용으로 승인할까요? (승인 ②)' : '판정 결과를 승인할까요? (승인 ②)',
        body: [
          adjust ? h('p', {}, `최종 등급: ${GRADE_FULL_LABELS[finalGrade]}${changes.length ? ` · 점수 변경 ${changes.length}건` : ''}`) : h('p', {}, `등급: ${GRADE_FULL_LABELS[p.grade]}`),
          adjust ? h('p', {}, '조정 내용은 새 버전으로 저장되고 사유와 함께 기록됩니다.') : null,
          CLOSING.has(finalGrade)
            ? h('p', {}, h('strong', {}, '이 등급으로 승인하면 작업이 종료(부적합)되고 PRD는 만들지 않습니다.'))
            : h('p', {}, '승인하면 STEP 4 PRD 생성이 열립니다.'),
        ],
        confirmText: '승인',
        danger: CLOSING.has(finalGrade),
      });
      if (!ok || ws.isStale()) return;
      const btn = adjust ? adjustBtn : plainBtn;
      const done = setBusy(btn, '승인 중…');
      const res = await ctx.api.approveAssessment({
        artifactId: art.id,
        grade: adjust && gradeChanged() ? finalGrade : null,
        scoreChanges: changes.length ? changes.map(({ unit, criterion, score }) => ({ unit, criterion, score })) : null,
        reason: adjust ? reason : null,
      });
      if (ws.isStale()) return;
      if (res.error) {
        done();
        refreshAdjust();
        mount(
          msgSlot,
          notice('err', [
            res.error.message,
            ['not_latest', 'stale', 'stage_locked', 'already_approved', 'run_in_progress'].includes(res.error.code)
              ? [' ', h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => ws.reload() }, '새로고침')]
              : null,
          ]),
        );
        if (['reason_required', 'reason_too_long', 'invalid_text'].includes(res.error.code)) reasonEl.focus();
        return;
      }
      const g = res.data?.payload?.grade ?? finalGrade;
      ctx.setFlash('ok', CLOSING.has(g) ? '승인 ②를 완료했습니다. 부적합으로 확정되어 작업이 종료되었습니다.' : '승인 ②를 완료했습니다. STEP 4 PRD 생성이 열렸습니다.');
      ws.reload();
    }
    plainBtn.addEventListener('click', () => submit({ adjust: false }));
    adjustBtn.addEventListener('click', () => submit({ adjust: true }));

    if (blockReason) {
      plainBtn.disabled = true;
      adjustToggle.disabled = true;
    }
    setRunningUi = (on) => {
      running = on;
      if (!blockReason && plainBtn.getAttribute('aria-busy') !== 'true') {
        plainBtn.disabled = on;
        adjustToggle.disabled = on;
      }
      refreshAdjust();
    };

    approveArea = h(
      'div',
      { class: 'approve' },
      blockReason ? h('div', { class: 'notice notice--warn', role: 'alert' }, blockReason) : null,
      closing
        ? notice('warn', `규칙 엔진 판정이 ${p.grade === 'HOLD' ? '보류' : 'D'}입니다. “그대로 승인 ②”를 하면 종료(부적합)가 확정됩니다. 다르게 보면 “등급·점수 조정”으로 사유와 함께 바꿀 수 있습니다.`)
        : null,
      h('div', { class: 'btn-row' }, plainBtn, adjustToggle),
      adjustBox,
    );
    refreshAdjust();
  }

  if (tracker) {
    tracker.subscribe((s) => {
      const on = s.running || s.starting;
      setRunningUi(on);
      if (on) mount(runningNote, notice('info', '새 판정이 진행 중입니다. 끝나면 아래 결과가 새 버전으로 바뀝니다.'));
      else runningNote.replaceChildren();
    });
  }

  return h(
    'section',
    { class: 'card step-card' },
    ...head,
    approved ? null : runArea,
    resultArea,
    h('h2', { class: 'section-title' }, '사람 확인 (승인 ②)'),
    msgSlot,
    approveArea,
  );
}

