// STEP 4 PRD 생성: 실행 · 결과(검증·패턴·본문) · 승인 ③ (M3b-2 T27, PRD-01~04 / AC-06)
//
// - 실행은 run-control(계약 #48 stage 'prd'). 서버는 A/B/C 로 승인된 판정만 받는다(D/보류는 STEP 4 잠김, AC-05).
// - 결과는 prd.payload(T19): 필수 섹션 15개 점검(validation), 추천 패턴, prd_md(renderMarkdown 으로만 표시).
// - 승인 ③은 approve_artifact(#22). 승인한 버전이 STEP 5 내보내기 대상이다.
import { h, notice, setBusy, mount } from '../render.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { createRunControl } from '../components/run-control.js';
import { ruleLogView } from '../components/score-table.js';
import { isPrdPayload, prdSummary, validationView, prdBody } from '../components/prd-view.js';
import { formatDateTime } from '../format.js';
import { stepHeader, payloadView, artifactMeta } from './common.js';

/**
 * @param {object} ws workspace 컨텍스트
 * @returns {Promise<HTMLElement>}
 */
export async function render(ws) {
  const { ctx, projectId } = ws;
  const st = ws.states[3];
  const [artRes] = await Promise.all([ctx.api.getLatestArtifact(projectId, 'prd'), ws.runReady]);
  if (ws.isStale()) return h('div');
  const { data: art, error } = artRes;

  const head = stepHeader(4, '승인된 분석·판정으로 PRD(15개 섹션)를 만듭니다. 필수 섹션 점검과 추천 Agent 구성을 확인하고 승인 ③을 하면 버전이 확정되어 STEP 5에서 내려받을 수 있습니다.');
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
  const valid = !!art && isPrdPayload(art.payload);

  // ---- 실행 영역 ----
  let runArea = null;
  if (tracker && !approved) {
    let startLabel = 'PRD 생성';
    let lead = '승인된 분석과 판정으로 PRD를 만듭니다. 보통 1~2분 걸리며, 필수 섹션이 비면 한 번 자동 보완을 요청합니다. 진행 상황은 오른쪽 실행 로그에서 볼 수 있습니다.';
    let secondary = false;
    if (art && isStaleStep) {
      startLabel = 'PRD 다시 생성';
      lead = '앞 단계(판정)가 바뀌었습니다. PRD를 다시 생성해 주세요(↻).';
    } else if (art) {
      startLabel = '다시 생성';
      lead = '다시 생성하면 새 PRD가 최신 버전이 됩니다.';
      secondary = true;
    }
    const control = createRunControl(tracker, {
      api: ctx.api,
      startLabel,
      runningTitle: 'PRD 생성 중',
      secondary,
      canStart: () => {
        if (art && !isStaleStep) {
          return {
            ok: true,
            confirm: () =>
              confirmDialog({
                title: 'PRD를 다시 생성할까요?',
                body: [h('p', {}, '새 PRD가 최신 버전이 되고, 지금 PRD는 이전 버전으로 남습니다.'), h('p', {}, '오늘 실행 한도를 1회 이상 사용합니다.')],
                confirmText: '다시 생성',
              }),
          };
        }
        return { ok: true };
      },
      onFinished: (run) => {
        if (ws.isStale()) return;
        if (run.status === 'awaiting_approval' || run.status === 'completed') {
          ctx.setFlash('ok', 'PRD 생성이 끝났습니다. 필수 섹션 점검을 확인하고 승인 ③을 해 주세요.');
          ws.reload();
        } else {
          ws.refresh();
        }
      },
    });
    runArea = h('div', { class: 'run-section' }, h('h2', { class: 'section-title' }, 'PRD 생성'), h('p', { class: 'field__hint' }, lead), control.el);
  }

  if (!art) {
    return h('section', { class: 'card step-card' }, ...head, runArea ?? notice('info', 'PRD가 아직 없습니다.'));
  }

  const p = art.payload;
  const runningNote = h('div', { class: 'message-slot' });
  const resultArea = h(
    'div',
    { class: 'result-section' },
    h('h2', { class: 'section-title' }, 'PRD'),
    runningNote,
    artifactMeta(art),
    valid
      ? [prdSummary(p), validationView(p), ruleLogView(p.rule_log, 'PRD 가드레일·보완 내역'), h('h3', { class: 'result-block__title' }, '본문'), prdBody(p)]
      : [notice('info', '이전 형식의 결과입니다. PRD를 다시 생성하면 새 형식으로 표시됩니다.'), payloadView(p)],
  );

  // ---- 승인 ③ ----
  const msgSlot = h('div', { class: 'message-slot' });
  const isLatest = st.artifact_id === art.id;
  let approveArea;
  let approveBtn = null;
  let approveBlocked = false;
  if (approved) {
    approveArea = h(
      'div',
      {},
      h(
        'div',
        { class: 'approve approve--done' },
        h('span', { class: 'approve__icon', 'aria-hidden': 'true' }, '✓'),
        h('span', {}, `승인 ③ 완료 · v${art.version} 확정 · ${formatDateTime(art.approved_at)}`),
      ),
      h('div', { class: 'btn-row step-card__next' }, h('a', { class: 'btn btn--primary', href: `#/p/${projectId}/step/5` }, 'STEP 5 결과·내보내기로')),
    );
  } else {
    approveBtn = h('button', { class: 'btn btn--primary', type: 'button' }, '승인 ③ — PRD 확정');
    let reason = null;
    if (isStaleStep) reason = '앞 단계(판정)가 바뀌어 PRD를 다시 생성해야 합니다(↻).';
    else if (!isLatest) reason = '최신 결과가 아닙니다. 새로고침해 주세요.';
    if (reason) {
      approveBlocked = true;
      approveBtn.disabled = true;
    }
    const missing = valid && Array.isArray(p.validation.missing) ? p.validation.missing.length : 0;
    approveBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'PRD를 확정할까요? (승인 ③)',
        body: [
          h('p', {}, `승인하면 v${art.version}이 확정 버전이 되고 STEP 5에서 Markdown·HTML로 내려받을 수 있습니다.`),
          missing ? h('p', {}, h('strong', {}, `필수 섹션 ${missing}개가 비어 있습니다. 비어 있는 채로 확정됩니다.`)) : null,
          h('p', {}, '승인 후 앞 단계를 바꾸면 PRD를 다시 생성하고 다시 승인해야 합니다.'),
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
      ctx.setFlash('ok', '승인 ③을 완료했습니다. STEP 5에서 PRD를 내려받을 수 있습니다.');
      ws.reload();
    });
    approveArea = h('div', { class: 'approve' }, reason ? h('div', { class: 'notice notice--warn', role: 'alert' }, reason) : null, h('div', { class: 'btn-row' }, approveBtn));
  }

  if (tracker) {
    tracker.subscribe((s) => {
      const running = s.running || s.starting;
      if (approveBtn && !approveBlocked && approveBtn.getAttribute('aria-busy') !== 'true') approveBtn.disabled = running;
      if (running) mount(runningNote, notice('info', '새 PRD를 만드는 중입니다. 끝나면 아래 결과가 새 버전으로 바뀝니다.'));
      else runningNote.replaceChildren();
    });
  }

  return h(
    'section',
    { class: 'card step-card' },
    ...head,
    approved ? null : runArea,
    resultArea,
    h('h2', { class: 'section-title' }, '사람 확인 (승인 ③)'),
    msgSlot,
    approveArea,
  );
}
