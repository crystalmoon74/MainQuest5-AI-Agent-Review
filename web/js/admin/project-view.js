// #/admin/projects/{id} — 관리자: 작업 열람 상세 (읽기 전용, §10, ADM-03·ADM-05 / AC-09, AC-14 표시 재사용)
//
// 계약 #58 admin_view_project(감사 admin.view_project), #59 admin_view_run(감사 admin.view_run).
// - 화면을 열 때 #58 을 한 번만 부른다(열람 1회 = 감사 1건). 실행 로그는 사용자가 "로그 보기"를 누를 때만 #59 를 부른다.
// - 편집·승인·실행 버튼이 없다. 단계 결과는 작업 화면과 같은 안전 렌더러로 그린다:
//   입력·분석 → h() 텍스트(common.js payloadView), 판정 → score-table.js, PRD → prd-view.js(renderMarkdown),
//   부적합 리포트 → renderMarkdown. 실행 로그 → log-panel.js(모델명 포함, 서버 마스킹본 + 화면 비밀값 가림).
// - 참고문서는 메타데이터만(마스킹된 파일명·유형·글자 수·삭제 여부, C6). 본문은 받지도 보이지도 않는다.
// - 모든 값은 사용자 입력·LLM 출력의 영향을 받는다. textContent/renderMarkdown 으로만 넣는다(SEC-03).
import { h, mount, notice, renderMarkdown, setBusy } from '../render.js';
import { statusBadge, gradeBadge } from '../components/status-badge.js';
import { createScoreTable, adjustmentView, ruleLogView, gradePill, GRADE_FULL_LABELS } from '../components/score-table.js';
import { isPrdPayload, prdSummary, validationView, prdBody } from '../components/prd-view.js';
import { createLogPanel, RUN_STATUS_LABELS } from '../components/log-panel.js';
import { TYPE_TAG_LABELS } from '../components/doc-upload.js';
import { payloadView } from '../steps/common.js';
import { isAssessmentPayload } from '../steps/step3.js';
import { formatDateTime } from '../format.js';
import { ADMIN_VIEW_LIMITS } from '../api.js';
import { adminShell, adminHead, handleAdminForbidden } from './nav.js';

const STAGE_SECTIONS = Object.freeze([
  ['input', 'STEP 1 업무 입력'],
  ['analysis', 'STEP 2 업무 분석'],
  ['assessment', 'STEP 3 적합성 판정'],
  ['prd', 'STEP 4 PRD'],
]);
/** log-panel.js 의 화면 최대 줄 수와 같은 값 */
const LOG_PANEL_ROWS = 400;
const RUN_STAGE_LABELS = Object.freeze({ analyze: '분석', assess: '판정', prd: 'PRD' });

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v === null || v === undefined ? '' : String(v));
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 * @param {{ projectId: string }} params
 */
export async function render(container, ctx, isStale, params) {
  const projectId = params?.projectId;
  const res = await ctx.api.adminViewProject(projectId);
  if (isStale()) return;
  if (handleAdminForbidden(ctx, res.error)) return;

  const back = h('a', { class: 'admin-back', href: '#/admin/projects' }, '← 작업 열람 목록으로');

  if (res.error) {
    container.append(
      adminShell(
        ctx,
        '/admin/projects',
        h(
          'section',
          { class: 'card' },
          back,
          adminHead('작업 상세', null),
          notice('err', res.error.code === 'not_found' ? '작업을 찾을 수 없습니다. 목록을 새로고침해 주세요.' : res.error.message),
        ),
      ),
    );
    return;
  }

  const { project: p, artifacts, documents, runs } = res.data;
  const byStage = new Map(artifacts.map((a) => [a.stage, a]));

  // ---- 실행 로그 (#59) ----
  const logPanel = createLogPanel();
  logPanel.setEmpty('실행을 고르면 로그를 보여 줍니다. 로그 열람은 감사 로그에 기록됩니다.');
  const logWrap = h('div', { class: 'admin-run-log', id: 'admin-run-log' }, logPanel.el);
  let shownRunId = null;

  async function openRun(run, btn) {
    const done = setBusy(btn, '불러오는 중…');
    const r = await ctx.api.adminViewRun(run.id);
    if (isStale()) return;
    done();
    if (handleAdminForbidden(ctx, r.error)) return;
    if (r.error) {
      logPanel.showRun(null);
      logPanel.setError(r.error.code === 'not_found' ? '실행 기록을 찾을 수 없습니다.' : r.error.message);
      return;
    }
    logPanel.setError('');
    logPanel.showRun(r.data.run);
    logPanel.appendLogs(r.data.logs);
    if (r.data.logs.length === 0) logPanel.setEmpty('이 실행에는 로그가 없습니다.');
    // 로그 패널은 최근 400줄만 화면에 둔다(log-panel.js MAX_ROWS). 서버는 최대 500줄을 준다(backend 8절).
    if (r.data.logs.length > LOG_PANEL_ROWS) logPanel.setError(`로그 ${r.data.logs.length.toLocaleString('ko-KR')}줄 중 마지막 ${LOG_PANEL_ROWS}줄만 표시합니다.`);
    else if (r.data.logs.length >= ADMIN_VIEW_LIMITS.logs) logPanel.setError(`로그는 최대 ${ADMIN_VIEW_LIMITS.logs}줄까지 받습니다.`);
    shownRunId = run.id;
    for (const tr of runsTable.querySelectorAll('tr[data-id]')) tr.classList.toggle('admin-row--selected', tr.dataset.id === shownRunId);
    logWrap.scrollIntoView({ block: 'nearest' });
  }

  const runsTable = runsView(runs, openRun);

  container.append(
    adminShell(
      ctx,
      '/admin/projects',
      h(
        'section',
        { class: 'card' },
        back,
        adminHead(p.task_name || '(업무명 없음)', '읽기 전용 열람입니다. 편집·승인·실행은 작업 소유자만 할 수 있습니다.'),
        notice('info', '이 열람은 감사 로그(admin.view_project)에 기록되었습니다.'),
        p.deleted_at ? notice('warn', `소유자가 삭제한 작업입니다 (${formatDateTime(p.deleted_at)}).`) : null,
        projectMeta(p),
      ),
      ...STAGE_SECTIONS.map(([stage, title]) => stageSection(stage, title, byStage.get(stage), p)),
      h(
        'section',
        { class: 'card', 'aria-labelledby': 'admin-docs-title' },
        h('h2', { class: 'section-title', id: 'admin-docs-title' }, '참고문서'),
        h('p', { class: 'field__hint' }, '관리자 화면에는 메타데이터만 표시합니다(파일명은 마스킹본). 문서 본문은 열람하지 않습니다.'),
        documentsView(documents),
      ),
      h(
        'section',
        { class: 'card', 'aria-labelledby': 'admin-runs-title' },
        h('h2', { class: 'section-title', id: 'admin-runs-title' }, '실행 기록'),
        runs.length >= ADMIN_VIEW_LIMITS.runs ? h('p', { class: 'field__hint' }, `최근 실행 ${ADMIN_VIEW_LIMITS.runs}건까지 표시합니다.`) : null,
        runsTable,
        logWrap,
      ),
    ),
  );
}

function projectMeta(p) {
  return h(
    'dl',
    { class: 'meta-list' },
    h('dt', {}, '소유자'),
    h('dd', {}, `${p.owner_name || '-'} · ${p.owner_email || '-'}`),
    h('dt', {}, '부서'),
    h('dd', {}, p.department_name || '-'),
    h('dt', {}, '상태'),
    h('dd', {}, statusBadge(p.status), ' ', gradeBadge(p.grade)),
    h('dt', {}, '생성 · 수정'),
    h('dd', {}, `${formatDateTime(p.created_at)} · ${formatDateTime(p.updated_at)}`),
  );
}

function artifactLine(a) {
  return h(
    'dl',
    { class: 'meta-list meta-list--inline' },
    h('dt', {}, '버전'),
    h('dd', {}, a.version !== null ? `v${a.version}` : '-'),
    h('dt', {}, '생성'),
    h('dd', {}, formatDateTime(a.created_at)),
    h('dt', {}, '승인'),
    h('dd', {}, a.approved_at ? `${formatDateTime(a.approved_at)}${a.approved_by_name ? ` · ${a.approved_by_name}` : ''}` : '아직 승인 전'),
  );
}

function stageSection(stage, title, art, project) {
  const id = `admin-stage-${stage}`;
  let body;
  if (!art) body = h('p', { class: 'payload__empty' }, '아직 결과가 없습니다.');
  else if (stage === 'input') body = inputView(art.payload, project);
  else if (stage === 'assessment') body = assessmentView(art.payload);
  else if (stage === 'prd') body = prdView(art.payload);
  else body = payloadView(art.payload);
  return h(
    'section',
    { class: 'card admin-stage', 'aria-labelledby': id },
    h('h2', { class: 'section-title', id }, title),
    art ? artifactLine(art) : null,
    body,
  );
}

function inputView(payload, project) {
  if (!isObj(payload)) return payloadView(payload);
  const answers = Array.isArray(payload.answers) ? payload.answers.filter(isObj) : [];
  return h(
    'dl',
    { class: 'payload__dl admin-input' },
    h('dt', {}, '업무명'),
    h('dd', {}, project.task_name || '-'),
    h('dt', {}, '문제점'),
    h('dd', { class: 'admin-pre' }, str(payload.problem) || '(없음)'),
    h('dt', {}, '개선 희망 사항'),
    h('dd', { class: 'admin-pre' }, str(payload.goal) || '(없음)'),
    answers.length
      ? [
          h('dt', {}, '추가 질문 답변'),
          h(
            'dd',
            {},
            h(
              'ol',
              { class: 'plain-list' },
              answers.map((a) => h('li', {}, h('strong', {}, str(a.question) || str(a.question_id)), h('span', { class: 'admin-pre admin-answer' }, str(a.answer) || '(답 없음)'))),
            ),
          ),
        ]
      : null,
  );
}

function assessmentView(payload) {
  if (!isAssessmentPayload(payload)) {
    return h('div', {}, notice('info', '이전 형식의 판정 결과입니다. 저장된 내용을 그대로 보여 줍니다.'), payloadView(payload));
  }
  const table = createScoreTable(payload.units); // 기본이 읽기 전용(편집 모드는 setEditable(true) 일 때만)
  const md = str(payload.report_md);
  let report = null;
  if (md) {
    const box = h('div', { class: 'report-box' }, h('p', { class: 'field__hint' }, '리포트를 불러오는 중…'));
    renderMarkdown(md).then((el) => mount(box, el));
    report = h('div', { class: 'result-block report' }, h('h3', { class: 'result-block__title' }, '부적합 리포트'), box);
  }
  return h(
    'div',
    { class: 'admin-assessment' },
    h('p', { class: 'admin-grade' }, h('span', { class: 'field__label' }, '대표 등급 '), gradePill(payload.grade), ' ', str(payload.grade_label) || GRADE_FULL_LABELS[payload.grade] || ''),
    adjustmentView(payload.adjustment, payload.units),
    table.el,
    ruleLogView(payload.rule_log),
    report,
  );
}

function prdView(payload) {
  if (!isPrdPayload(payload)) {
    return h('div', {}, notice('info', '이전 형식의 PRD입니다. 저장된 내용을 그대로 보여 줍니다.'), payloadView(payload));
  }
  return h('div', { class: 'admin-prd' }, prdSummary(payload), validationView(payload), prdBody(payload));
}

function documentsView(docs) {
  if (docs.length === 0) return h('p', { class: 'payload__empty' }, '참고문서가 없습니다.');
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'admin-table' },
      h('caption', { class: 'visually-hidden' }, '참고문서 메타데이터'),
      h('thead', {}, h('tr', {}, ['파일명(마스킹)', '유형', '글자 수', '추가', '삭제'].map((t) => h('th', { scope: 'col' }, t)))),
      h(
        'tbody',
        {},
        docs.map((d) =>
          h(
            'tr',
            { class: d.deleted_at ? 'admin-row admin-row--inactive' : 'admin-row' },
            h('td', { class: 'admin-cell--wrap' }, d.filename || '(이름 없음)'),
            h('td', {}, TYPE_TAG_LABELS[d.type_tag] ?? (d.type_tag || '-')),
            h('td', { class: 'admin-cell--num' }, d.chars !== null ? `${d.chars.toLocaleString('ko-KR')}자` : '-'),
            h('td', { class: 'admin-cell--nowrap' }, formatDateTime(d.created_at)),
            h('td', { class: 'admin-cell--nowrap' }, d.deleted_at ? formatDateTime(d.deleted_at) : '-'),
          ),
        ),
      ),
    ),
  );
}

function runsView(runs, onOpen) {
  if (runs.length === 0) return h('p', { class: 'payload__empty' }, '실행 기록이 없습니다.');
  const sorted = [...runs].sort((a, b) => String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')));
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'admin-table' },
      h('caption', { class: 'visually-hidden' }, '실행 기록 (최신순)'),
      h('thead', {}, h('tr', {}, ['시작', '단계', '상태', '모델', '반복', '토큰(입력→출력)', '오류 코드', ''].map((t) => h('th', { scope: 'col' }, t)))),
      h(
        'tbody',
        {},
        sorted.map((r) => {
          const btn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', 'aria-controls': 'admin-run-log', 'aria-label': `${formatDateTime(r.started_at)} ${RUN_STAGE_LABELS[r.stage] ?? r.stage} 실행 로그 보기` }, '로그 보기');
          btn.addEventListener('click', () => onOpen(r, btn));
          const tin = num(r.tokens_in);
          const tout = num(r.tokens_out);
          return h(
            'tr',
            { class: 'admin-row', dataset: { id: r.id } },
            h('td', { class: 'admin-cell--nowrap' }, formatDateTime(r.started_at)),
            h('td', {}, RUN_STAGE_LABELS[r.stage] ?? (r.stage || '-')),
            h('td', {}, RUN_STATUS_LABELS[r.status] ?? (r.status || '-')),
            h('td', { class: 'admin-cell--wrap' }, [r.provider, r.model].filter(Boolean).join(' · ') || '-', r.prompt_version ? h('span', { class: 'admin-cell__sub' }, `프롬프트 ${r.prompt_version}`) : null),
            h('td', { class: 'admin-cell--num' }, r.iteration !== null ? String(r.iteration) : '-'),
            h('td', { class: 'admin-cell--num' }, tin !== null || tout !== null ? `${(tin ?? 0).toLocaleString('ko-KR')}→${(tout ?? 0).toLocaleString('ko-KR')}` : '-'),
            h('td', {}, r.error_code ? h('code', {}, r.error_code) : '-'),
            h('td', {}, btn),
          );
        }),
      ),
    ),
  );
}
