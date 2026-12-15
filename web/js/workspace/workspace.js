// #/p/{id}, #/p/{id}/step/{n} — 작업 화면 셸 (§10 레이아웃, WS-04, AGT-03 잠금 표시 / AC-04)
//
// 구성: (무료 티어 배너는 앱 셸 main.js 가 #app 위에 그린다) · 상단바(브랜드·작업명·상태 배지·목록으로·로그아웃)
//       · 좌측 사이드바(STEP 1~5) · 중앙 작업 영역 · 우측 접이식 실행 로그 패널
//
// 잠금은 서버 project_step_states(계약 #19) 결과로만 판단한다. 잠긴 단계를 주소로 직접 열어도
// 내용 대신 잠금 안내를 보여 준다(단계 결과 조회도 하지 않음). 실제 강제는 서버(RLS·RPC)가 한다.
import { h, mount, notice, setText } from '../render.js';
import { projectPath } from '../router.js';
import { statusBadge, gradeBadge } from '../components/status-badge.js';
import { createTopbar } from '../components/topbar.js';
import { createLogPanel } from '../components/log-panel.js';
import { createRunTracker } from '../components/run-control.js';
import { createSidebar, STEP_NAMES, lockMessage } from '../components/sidebar.js';
import * as step1 from '../steps/step1.js';
import * as step2 from '../steps/step2.js';
import * as step3 from '../steps/step3.js';
import * as step4 from '../steps/step4.js';
import * as step5 from '../steps/step5.js';

const STEP_VIEWS = { 1: step1, 2: step2, 3: step3, 4: step4, 5: step5 };

/** 단계 → 에이전트 실행 stage (계약 #48). STEP 1·5 는 실행이 없다. */
export const STEP_RUN_STAGE = { 2: 'analyze', 3: 'assess', 4: 'prd' };

/** 잠금 이유별로 "먼저 할 단계" */
const UNLOCK_STEP = { need_input: 1, need_approval_1: 2, need_approval_2: 3, grade_not_eligible: 3, need_approval_3: 4 };

/**
 * 화면 표시용 단계 상태 (M3b-2 재작업 1, QA F4).
 * 종료(부적합) 작업은 서버 #19 가 STEP 5 를 locked(need_approval_3·grade_not_eligible)로 주지만, STEP 5 는 부적합 리포트
 * 내려받기 화면이므로 열어 둔다(표시 규칙일 뿐 — STEP 5 에는 서버 쓰기·실행이 없고, 리포트는 RLS 로 읽는 본인 assessment 다).
 * @param {{ status: string }} project
 * @param {Array<object>} states 서버 #19 결과
 */
export function displayStates(project, states) {
  if (project?.status !== 'closed' || !Array.isArray(states)) return states;
  return states.map((s) => (s.step === 5 && s.state === 'locked' ? { ...s, state: 'done', lock_reason: null, display_override: 'closed_report' } : s));
}

/**
 * #/p/{id} 로 열었을 때 갈 단계: 잠기지 않은 단계 중 첫 번째 '진행 중'·'재실행 필요' 단계,
 * 없으면 잠기지 않은 마지막 단계.
 * @param {Array<{ step: number, state: string }>} states
 */
export function progressStep(states) {
  const open = (states ?? []).filter((s) => s.state !== 'locked');
  const pending = open.find((s) => s.state === 'current' || s.state === 'stale');
  return (pending ?? open[open.length - 1] ?? { step: 1 }).step;
}

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 * @param {{ projectId: string, step: number|null }} params
 */
export async function render(container, ctx, isStale, params) {
  const { projectId } = params;
  const flash = ctx.takeFlash();
  const [pRes, sRes] = await Promise.all([ctx.api.getProject(projectId), ctx.api.getStepStates(projectId)]);
  if (isStale()) return;

  // 없음·타인·삭제 → 구별하지 않고 목록으로 (계약 #16·#19)
  const notFound = (!pRes.error && !pRes.data) || pRes.error?.code === 'not_found' || sRes.error?.code === 'not_found';
  if (notFound) {
    ctx.setFlash('err', '작업을 찾을 수 없습니다');
    ctx.navigate('/projects', { replace: true });
    return;
  }
  if (pRes.error || sRes.error) {
    // 단계 상태 RPC 가 아직 없거나(백엔드 미적용) 네트워크 오류인 경우
    renderLoadError(container, ctx, (pRes.error || sRes.error).message);
    return;
  }

  let project = pRes.data;
  let states = displayStates(project, sRes.data);

  if (!params.step) {
    if (flash) ctx.setFlash(flash.type, flash.text); // 진행 단계 화면에서 보여 준다
    ctx.navigate(projectPath(projectId, progressStep(states)), { replace: true });
    return;
  }
  const step = params.step;

  // ---- 상단바 ----
  const taskNameEl = h('span', { class: 'ws-title__name' }, project.task_name);
  const badgesEl = h('span', { class: 'ws-title__badges' });
  const drawBadges = () => mount(badgesEl, statusBadge(project.status), gradeBadge(project.grade));
  drawBadges();
  const topbar = createTopbar(ctx, {
    middle: h(
      'div',
      { class: 'ws-title' },
      h('a', { class: 'ws-title__back', href: '#/projects' }, '← 목록으로'),
      h('span', { class: 'ws-title__sep', 'aria-hidden': 'true' }, '/'),
      taskNameEl,
      badgesEl,
    ),
  });

  // ---- 사이드바·로그 패널 ----
  const sidebar = createSidebar({ projectId, activeStep: step, states });
  const logPanel = createLogPanel();

  // ---- 실행 추적기 (현재 단계의 최신 run → 로그 패널, 2초 폴링, 화면 이동 시 정지) ----
  const stepState0 = states[step - 1];
  const runStage = STEP_RUN_STAGE[step];
  let tracker = null;
  let runReady = Promise.resolve();
  if (runStage && stepState0.state !== 'locked') {
    tracker = createRunTracker({ api: ctx.api, projectId, stage: runStage, isStale, logPanel });
    runReady = tracker.load();
  } else {
    logPanel.setEmpty(
      stepState0.state === 'locked'
        ? '잠긴 단계입니다. 앞 단계를 마치면 실행 로그가 여기에 표시됩니다.'
        : step === 1
          ? '이 단계는 실행이 없습니다. STEP 2 분석을 실행하면 로그가 여기에 표시됩니다.'
          : '이 단계는 실행이 없습니다. STEP 2~4 실행 로그는 각 단계 화면에서 볼 수 있습니다.',
    );
  }

  const listeners = [];
  function setDocTitle() {
    document.title = `STEP ${step} ${STEP_NAMES[step]} · ${project.task_name} · AI Agent 전환 검토`;
  }

  /** 단계 화면에 넘기는 작업 컨텍스트 */
  const ws = {
    ctx,
    projectId,
    step,
    isStale,
    get project() {
      return project;
    },
    get states() {
      return states;
    },
    /** 작업 행과 단계 상태를 다시 읽어 상단바·사이드바를 갱신한다(화면은 다시 그리지 않음). */
    async refresh() {
      const [p, s] = await Promise.all([ctx.api.getProject(projectId), ctx.api.getStepStates(projectId)]);
      if (isStale()) return;
      if (p.data) project = p.data;
      if (s.data) states = displayStates(project, s.data);
      setText(taskNameEl, project.task_name);
      drawBadges();
      sidebar.update(states);
      setDocTitle();
      for (const fn of listeners) fn({ project, states });
    },
    /** 상태가 바뀌면 호출할 함수 등록 */
    onChange(fn) {
      listeners.push(fn);
    },
    /** 현재 단계 화면 전체를 다시 그린다. */
    reload() {
      ctx.navigate(projectPath(projectId, step), { replace: true });
    },
    goStep(n) {
      ctx.navigate(projectPath(projectId, n));
    },
    /** 현재 단계의 실행 추적기 (STEP 2~4, 잠기지 않았을 때만. 아니면 null) */
    run: tracker,
    /** 추적기의 첫 조회(최신 run·로그)가 끝나면 풀리는 Promise */
    runReady,
  };

  // ---- 중앙 ----
  const stepState = states[step - 1];
  let content;
  if (stepState.state === 'locked') {
    content = lockedView(step, stepState, ws);
  } else {
    content = await STEP_VIEWS[step].render(ws);
    if (isStale()) {
      if (tracker) tracker.destroy();
      return;
    }
  }

  const main = h(
    'main',
    { class: 'ws__main', id: 'ws-main' },
    flash ? notice(flash.type, flash.text) : null,
    content,
  );

  setDocTitle();
  container.append(
    h(
      'div',
      { class: 'ws' },
      h('a', { class: 'skip-link', href: '#ws-main', onClick: skipToMain }, '본문으로 건너뛰기'),
      topbar,
      h('div', { class: 'ws__body' }, h('div', { class: 'ws__side' }, sidebar.el), main, logPanel.el),
    ),
  );
}

/** 해시 라우터와 충돌하지 않게 건너뛰기 링크는 스크립트로 포커스만 옮긴다. */
function skipToMain(ev) {
  ev.preventDefault();
  const heading = document.querySelector('#ws-main h1');
  if (heading) heading.focus();
}

function lockedView(step, stepState, ws) {
  const unlock = UNLOCK_STEP[stepState.lock_reason] ?? 1;
  return h(
    'section',
    { class: 'card step-card step-card--locked' },
    h('p', { class: 'step-card__eyebrow' }, `STEP ${step}`),
    h('h1', { class: 'card__title', tabindex: '-1' }, h('span', { 'aria-hidden': 'true' }, '🔒 '), `${STEP_NAMES[step]} — 잠겨 있습니다`),
    notice('warn', lockMessage(stepState.lock_reason)),
    h(
      'div',
      { class: 'btn-row step-card__actions' },
      h('a', { class: 'btn btn--primary', href: `#${projectPath(ws.projectId, unlock)}` }, `STEP ${unlock} ${STEP_NAMES[unlock]}(으)로 가기`),
    ),
  );
}

function renderLoadError(container, ctx, message) {
  container.append(
    createTopbar(ctx),
    h(
      'main',
      { class: 'page' },
      h(
        'div',
        { class: 'card' },
        h('h1', { class: 'card__title', tabindex: '-1' }, '작업을 불러오지 못했습니다'),
        notice('err', message),
        h(
          'div',
          { class: 'btn-row' },
          h('button', { class: 'btn btn--primary', type: 'button', onClick: () => window.location.reload() }, '다시 시도'),
          h('a', { class: 'btn btn--ghost', href: '#/projects' }, '목록으로'),
        ),
      ),
    ),
  );
}
