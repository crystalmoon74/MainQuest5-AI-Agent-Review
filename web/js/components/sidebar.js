// 좌측 단계 메뉴 (STEP 1~5) — §4, §10, frontend-conventions §2
//
// - 상태 아이콘: 완료 ✓ · 진행 중 ● · 잠김 🔒 · 재실행 필요 ↻ (+ 글자 상태: 스크린리더용 텍스트)
// - 잠금은 서버 project_step_states(계약 #19) 결과로만 표시한다. 화면에서 따로 계산하지 않는다.
//   (화면 표시는 편의일 뿐이고, 실제 승인 가능 여부는 서버 approve_artifact 가 다시 검사한다.)
// - 잠긴 단계를 누르면 이동하지 않고 이유를 안내한다.
// - 키보드: Tab 으로 각 단계에 들어가고, ↑/↓/Home/End 로 단계 사이를 옮기며, Enter/Space 로 연다.
//   현재 보고 있는 단계는 aria-current="step".
import { h, setText } from '../render.js';
import { projectPath } from '../router.js';

export const STEP_NAMES = {
  1: '업무 입력',
  2: '업무 분석',
  3: '적합성 판정',
  4: 'PRD 생성',
  5: '결과·내보내기',
};

export const STATE_META = {
  done: { icon: '✓', label: '완료' },
  current: { icon: '●', label: '진행 중' },
  locked: { icon: '🔒', label: '잠김' },
  stale: { icon: '↻', label: '재실행 필요' },
};

/** 계약 #19 lock_reason → 안내 문구 */
export const LOCK_MESSAGES = {
  need_input: 'STEP 1에서 현재 업무 및 문제점을 입력하면 열립니다.',
  need_approval_1: '승인 ① (STEP 2 분석 결과 승인) 후 열립니다.',
  need_approval_2: '승인 ② (STEP 3 판정 결과 승인) 후 열립니다.',
  grade_not_eligible: '판정 등급이 D 또는 보류라 PRD를 만들지 않습니다.',
  need_approval_3: '승인 ③ (STEP 4 PRD 확정) 후 열립니다.',
};

/** @param {string|null} reason */
export function lockMessage(reason) {
  return LOCK_MESSAGES[reason] ?? '앞 단계를 마친 뒤 열립니다.';
}

// 사이드바에서 이동했으면 다음 화면에서도 사이드바의 같은 위치에 포커스를 둔다(키보드 사용자가 다시 찾아오지 않게).
let refocusStep = null;

/**
 * @param {{ projectId: string, activeStep: number, states: Array<object> }} opts
 * @returns {{ el: HTMLElement, update: (states: Array<object>) => void }}
 */
export function createSidebar({ projectId, activeStep, states }) {
  const live = h('p', { class: 'step-nav__msg', role: 'status', 'aria-live': 'polite' });
  const items = [];

  const list = h('ol', { class: 'step-nav__list' });
  for (let step = 1; step <= 5; step += 1) {
    const icon = h('span', { class: 'step-nav__icon', 'aria-hidden': 'true' });
    const stateText = h('span', { class: 'visually-hidden' });
    const link = h(
      'a',
      {
        class: 'step-nav__link',
        href: `#${projectPath(projectId, step)}`,
        dataset: { step: String(step) },
        'aria-current': step === activeStep ? 'step' : false,
      },
      icon,
      h('span', { class: 'step-nav__text' }, h('span', { class: 'step-nav__num' }, `STEP ${step}`), h('span', { class: 'step-nav__name' }, STEP_NAMES[step])),
      stateText,
    );
    link.addEventListener('click', (ev) => onActivate(ev, step));
    link.addEventListener('keydown', (ev) => onKeydown(ev, step));
    const li = h('li', { class: 'step-nav__item' }, link);
    list.append(li);
    items.push({ step, li, link, icon, stateText, state: null, reason: null });
  }

  if (refocusStep === activeStep) {
    items[activeStep - 1].link.setAttribute('data-autofocus', '');
  }
  refocusStep = null;

  function onActivate(ev, step) {
    const item = items[step - 1];
    if (item.state === 'locked') {
      ev.preventDefault();
      setText(live, `STEP ${step} ${STEP_NAMES[step]}은(는) 잠겨 있습니다. ${lockMessage(item.reason)}`);
      return;
    }
    setText(live, '');
    refocusStep = step;
    // 같은 단계를 다시 누르면 hashchange 가 없으므로 그대로 둔다.
  }

  function onKeydown(ev, step) {
    let target = null;
    if (ev.key === 'ArrowDown') target = step < 5 ? step + 1 : 1;
    else if (ev.key === 'ArrowUp') target = step > 1 ? step - 1 : 5;
    else if (ev.key === 'Home') target = 1;
    else if (ev.key === 'End') target = 5;
    else if (ev.key === ' ' || ev.key === 'Spacebar') {
      ev.preventDefault();
      items[step - 1].link.click();
      return;
    }
    if (target !== null) {
      ev.preventDefault();
      items[target - 1].link.focus();
    }
  }

  function update(nextStates) {
    for (const item of items) {
      const s = (nextStates ?? []).find((r) => r.step === item.step) ?? { state: 'locked', lock_reason: null };
      const meta = STATE_META[s.state] ?? STATE_META.locked;
      item.state = s.state in STATE_META ? s.state : 'locked';
      item.reason = s.lock_reason ?? null;
      setText(item.icon, meta.icon);
      setText(item.stateText, `, ${meta.label}${item.state === 'locked' ? ` — ${lockMessage(item.reason)}` : ''}`);
      item.li.className = `step-nav__item step-nav__item--${item.state}`;
      if (item.state === 'locked') item.link.setAttribute('aria-disabled', 'true');
      else item.link.removeAttribute('aria-disabled');
      item.link.title = item.state === 'locked' ? `${meta.label}: ${lockMessage(item.reason)}` : meta.label;
    }
  }

  update(states);

  const el = h(
    'nav',
    { class: 'step-nav', 'aria-label': '작업 단계' },
    h('p', { class: 'step-nav__heading', 'aria-hidden': 'true' }, '단계'),
    list,
    h(
      'p',
      { class: 'step-nav__legend', 'aria-hidden': 'true' },
      '✓ 완료 · ● 진행 중 · 🔒 잠김 · ↻ 재실행 필요',
    ),
    live,
  );
  return { el, update };
}
