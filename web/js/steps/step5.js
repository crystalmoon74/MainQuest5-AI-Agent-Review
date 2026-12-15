// STEP 5 결과·내보내기 (M3b-2 T27, PRD-04 / AC-06·AC-05)
//
// - 요약: 업무명·등급·패턴·승인 버전.
// - PRD: 승인 ③된 버전만 Markdown·HTML로 내려받는다. 파일명 `업무명_PRD_v{n}.md|html`(금지 문자 제거, export.js).
//   HTML 은 화면과 같은 정화 결과를 스크립트 없는 독립 파일(내부 CSP)로 만든다.
// - 부적합(D·보류) 작업: 부적합 리포트 Markdown 만.
import { h, notice, mount } from '../render.js';
import { downloadMarkdown, downloadHtml, prdFilename, reportFilename } from '../export.js';
import { gradePill, GRADE_FULL_LABELS } from '../components/score-table.js';
import { isPrdPayload, patternLabel } from '../components/prd-view.js';
import { formatDateTime } from '../format.js';
import { stepHeader } from './common.js';

/** SEC-F-25: .md 는 원문 보존이 목적이라 이스케이프하지 않는다. 대신 게시용으로는 HTML 을 쓰라고 안내한다(M4 T10). */
export const MD_RAW_NOTICE = 'Markdown 파일은 원문 그대로입니다. 다른 시스템에 게시할 때는 HTML 파일을 쓰세요.';
/** 부적합 리포트는 HTML 내려받기가 없어 둘째 문장만 다르다. */
export const REPORT_MD_RAW_NOTICE = 'Markdown 파일은 원문 그대로입니다. 다른 시스템에 게시할 때는 내용을 확인한 뒤 게시하세요.';

const str = (v) => (v === null || v === undefined ? '' : String(v));

export async function render(ws) {
  const { ctx, projectId } = ws;
  const [prdRes, asRes] = await Promise.all([ctx.api.getLatestArtifact(projectId, 'prd'), ctx.api.getLatestArtifact(projectId, 'assessment')]);
  if (ws.isStale()) return h('div');
  const head = stepHeader(5, '확정된 PRD를 Markdown 또는 HTML로 내려받습니다.');
  const err = prdRes.error || asRes.error;
  if (err) {
    return h(
      'section',
      { class: 'card step-card' },
      ...head,
      notice('err', err.message),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn btn--primary', type: 'button', onClick: () => ws.reload() }, '다시 불러오기')),
    );
  }

  const taskName = ws.project.task_name;
  const prd = prdRes.data;
  const as = asRes.data;
  const grade = as?.payload?.grade ?? ws.project.grade ?? null;
  const closing = grade === 'D' || grade === 'HOLD' || ws.project.status === 'closed';
  const msgSlot = h('div', { class: 'message-slot' });

  // ---- 부적합 작업: 리포트만 ----
  if (closing) {
    const md = str(as?.payload?.report_md);
    return h(
      'section',
      { class: 'card step-card' },
      ...head,
      h(
        'dl',
        { class: 'meta-list' },
        h('dt', {}, '업무명'),
        h('dd', {}, taskName),
        h('dt', {}, '판정'),
        h('dd', {}, gradePill(grade), ' ', GRADE_FULL_LABELS[grade] ?? ''),
        as ? [h('dt', {}, '판정 버전'), h('dd', {}, `v${as.version}${as.approved_at ? ` · 승인 ${formatDateTime(as.approved_at)}` : ' · 승인 전'}`)] : null,
      ),
      notice('info', '부적합(D·보류) 작업은 PRD를 만들지 않습니다. 부적합 리포트만 내려받을 수 있습니다.'),
      md
        ? h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn btn--primary', type: 'button', onClick: () => downloadMarkdown(reportFilename(taskName, as.version), md) }, '부적합 리포트 Markdown 내려받기'),
          )
        : notice('warn', '부적합 리포트가 아직 없습니다. STEP 3에서 승인 ②를 해 주세요.'),
      md ? h('p', { class: 'field__hint md-raw-notice' }, REPORT_MD_RAW_NOTICE) : null,
    );
  }

  // ---- PRD ----
  if (!prd || !prd.approved_at) {
    return h(
      'section',
      { class: 'card step-card' },
      ...head,
      notice('info', prd ? `최신 PRD(v${prd.version})가 아직 승인 ③ 전입니다. 승인한 버전만 내려받을 수 있습니다.` : 'PRD가 아직 없습니다.'),
      h('div', { class: 'btn-row' }, h('a', { class: 'btn btn--ghost', href: `#/p/${projectId}/step/4` }, 'STEP 4 PRD 생성으로')),
    );
  }
  const p = prd.payload;
  if (!isPrdPayload(p)) {
    return h('section', { class: 'card step-card' }, ...head, notice('warn', '이전 형식의 PRD라 내려받을 수 없습니다. STEP 4에서 다시 생성해 주세요.'));
  }

  const sections = Array.isArray(p.sections) ? p.sections : [];
  const present = sections.filter((s) => s && s.present === true).length;
  const mdName = prdFilename(taskName, prd.version, 'md');
  const htmlName = prdFilename(taskName, prd.version, 'html');
  const htmlBtn = h('button', { class: 'btn btn--ghost', type: 'button' }, 'HTML 내려받기');
  htmlBtn.addEventListener('click', async () => {
    htmlBtn.disabled = true;
    const { error } = await downloadHtml(htmlName, {
      title: `${taskName} PRD v${prd.version}`,
      markdown: p.prd_md,
      meta: [
        `등급 ${GRADE_FULL_LABELS[p.grade] ?? str(p.grade)} · ${str(p.prd_type)}`,
        `추천 패턴: ${patternLabel(p.pattern)}`,
        `승인 ③ ${formatDateTime(prd.approved_at)} · 필수 섹션 ${present}/${sections.length}`,
      ],
    });
    htmlBtn.disabled = false;
    if (error) mount(msgSlot, notice('err', error.message));
    else msgSlot.replaceChildren();
  });

  return h(
    'section',
    { class: 'card step-card' },
    ...head,
    h(
      'dl',
      { class: 'meta-list' },
      h('dt', {}, '업무명'),
      h('dd', {}, taskName),
      h('dt', {}, '등급'),
      h('dd', {}, gradePill(p.grade), ' ', str(p.grade_label) || GRADE_FULL_LABELS[p.grade] || ''),
      h('dt', {}, '추천 패턴'),
      h('dd', {}, patternLabel(p.pattern)),
      h('dt', {}, '확정 버전'),
      h('dd', {}, `PRD v${prd.version} · 승인 ③ ${formatDateTime(prd.approved_at)}${as ? ` · 판정 v${as.version}` : ''}`),
      h('dt', {}, '필수 섹션'),
      h('dd', {}, `${present}/${sections.length}`),
    ),
    msgSlot,
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn btn--primary', type: 'button', onClick: () => downloadMarkdown(mdName, p.prd_md) }, 'Markdown 내려받기'),
      htmlBtn,
    ),
    h('p', { class: 'field__hint' }, `파일 이름: ${mdName} / ${htmlName}. HTML은 스크립트 없는 독립 파일이라 브라우저로 열거나 인쇄(PDF 저장)할 수 있습니다.`),
    h('p', { class: 'field__hint md-raw-notice' }, MD_RAW_NOTICE),
  );
}
