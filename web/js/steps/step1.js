// STEP 1 업무 입력 (WS-02 자동 저장 / AC-07)
//
// 입력: 업무명 · 현재 업무 및 문제점 · (선택) 개선 희망 사항 · (선택) 참고문서(M3b-2 T25, components/doc-upload.js)
//       + "LLM 전송 미리보기(마스킹)" 패널(components/mask-preview.js).
// 저장: 계약 #21 save_input. 서버가 버전 규칙을 적용한다(하위 결과 전이면 같은 버전 덮어쓰기).
// 자동 저장 시점 (작업표 C6)
//   - 입력을 멈추고 1.5초 뒤 (디바운스)
//   - 입력 칸을 벗어날 때(blur)
//   - 화면 이동·로그아웃 직전 (main.js leave guard 가 flush 를 기다림)
//   - 탭이 숨겨질 때(visibilitychange) — main.js 에서 flush 호출
// 저장은 한 번에 하나만 보낸다. 보내는 동안 바뀐 내용은 끝난 뒤 이어서 저장한다(마지막 입력이 이김).
import { h, field, notice, setText, mount } from '../render.js';
import { LIMITS } from '../api.js';
import { STEP_NAMES } from '../components/sidebar.js';
import { stepHeader, stripControlChars } from './common.js';
import { formatTime as hhmm } from '../format.js';
import { createDocUpload } from '../components/doc-upload.js';
import { createMaskPreview } from '../components/mask-preview.js';

const DEBOUNCE_MS = 1500;


function checkTaskName(value) {
  const v = value.trim();
  if (!v) return '업무명을 입력해 주세요';
  if (v.length > LIMITS.taskName) return `업무명은 1~${LIMITS.taskName}자로 입력해 주세요`;
  return null;
}

/** 글자 수 표시 */
function counter(control, max) {
  const el = h('span', { class: 'counter', 'aria-live': 'off' });
  const update = () => {
    const n = control.value.length;
    setText(el, `${n.toLocaleString('ko-KR')} / ${max.toLocaleString('ko-KR')}자`);
    el.classList.toggle('counter--near', n >= max * 0.9);
  };
  update();
  return { el, update };
}

/**
 * @param {object} ws workspace 컨텍스트
 * @returns {Promise<HTMLElement>}
 */
export async function render(ws) {
  const { ctx, projectId } = ws;
  const { data: input, error: loadError } = await ctx.api.getLatestArtifact(projectId, 'input');
  if (ws.isStale()) return h('div');

  if (loadError) {
    return h(
      'section',
      { class: 'card step-card' },
      ...stepHeader(1),
      notice('err', loadError.message),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn btn--primary', type: 'button', onClick: () => ws.reload() }, '다시 불러오기')),
    );
  }

  // ---- 입력 칸 ----
  const nameEl = h('input', {
    class: 'input',
    type: 'text',
    name: 'task_name',
    maxlength: String(LIMITS.taskName),
    autocomplete: 'off',
    value: ws.project.task_name ?? '',
  });
  const problemEl = h('textarea', {
    class: 'input textarea textarea--lg',
    name: 'problem',
    rows: '10',
    maxlength: String(LIMITS.problem),
    placeholder: '지금 이 업무를 누가, 어떤 순서로, 어떤 도구로 하는지와 불편한 점을 적어 주세요.',
  });
  problemEl.value = input?.payload?.problem ?? '';
  const goalEl = h('textarea', {
    class: 'input textarea',
    name: 'goal',
    rows: '5',
    maxlength: String(LIMITS.goal),
    placeholder: '예: 취합 시간을 하루에서 1시간으로 줄이고 싶다',
  });
  goalEl.value = input?.payload?.goal ?? '';

  const nameCount = counter(nameEl, LIMITS.taskName);
  const problemCount = counter(problemEl, LIMITS.problem);
  const goalCount = counter(goalEl, LIMITS.goal);

  const nameField = field({ label: '업무명', control: nameEl, required: true });
  const problemField = field({
    label: '현재 업무 및 문제점',
    control: problemEl,
    required: true,
    hint: '이 칸을 채우면 STEP 1이 완료(✓)되고 STEP 2가 열립니다. 개인정보·기밀은 적지 마세요.',
  });
  const goalField = field({ label: '개선 희망 사항 (선택)', control: goalEl });
  nameField.el.append(nameCount.el);
  problemField.el.append(problemCount.el);
  goalField.el.append(goalCount.el);

  // ---- 저장 상태 표시 ----
  const statusText = h('span', { class: 'save-status__text' });
  const retryBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', hidden: true }, '다시 시도');
  const statusEl = h('div', { class: 'save-status', role: 'status', 'aria-live': 'polite' }, statusText, retryBtn);
  const errorSlot = h('div', { class: 'message-slot' });

  function setStatus(kind, text) {
    statusEl.className = `save-status save-status--${kind}`;
    setText(statusText, text);
    retryBtn.hidden = kind !== 'error';
  }

  if (input) setStatus('saved', `저장됨 ${hhmm(new Date(input.updated_at ?? input.created_at))}`);
  else setStatus('idle', '아직 저장 전');

  // ---- 저장 로직 ----
  let saved = {
    taskName: (ws.project.task_name ?? '').trim(),
    problem: problemEl.value,
    goal: goalEl.value,
  };
  let timer = null;
  let running = null;
  let blocked = false; // 삭제·없음 등으로 더 저장할 수 없는 상태

  function snapshot() {
    return { taskName: nameEl.value.trim(), problem: problemEl.value, goal: goalEl.value };
  }
  function nameChanged(s) {
    return !checkTaskName(s.taskName) && s.taskName !== saved.taskName;
  }
  function isDirty() {
    if (blocked) return false;
    const s = snapshot();
    return s.problem !== saved.problem || s.goal !== saved.goal || nameChanged(s);
  }

  async function saveOnce(s) {
    setStatus('saving', '저장 중…');
    // 보내기 전에 제어문자를 지운다(SEC-F-15 유사 경로). 비교용 saved 값은 화면 원문 그대로 둔다.
    // answers 는 넘기지 않는다: 생략하면 서버가 최신 입력의 추가 질문 답변을 유지한다(backend T3 결정).
    const { data, error } = await ctx.api.saveInput({
      projectId,
      taskName: nameChanged(s) ? stripControlChars(s.taskName) : null,
      problem: stripControlChars(s.problem),
      goal: s.goal.trim() ? stripControlChars(s.goal) : null,
    });
    if (error) {
      setStatus('error', '저장 실패');
      mount(errorSlot, notice('err', error.message));
      if (error.code === 'invalid_task_name') nameField.setError(error.message);
      if (['project_deleted', 'not_found', 'forbidden'].includes(error.code)) {
        blocked = true;
        retryBtn.hidden = true;
        for (const el of [nameEl, problemEl, goalEl]) el.disabled = true;
      }
      return false;
    }
    const changedName = nameChanged(s);
    saved = { taskName: changedName ? s.taskName : saved.taskName, problem: s.problem, goal: s.goal };
    errorSlot.replaceChildren();
    setStatus('saved', `저장됨 ${hhmm(data?.updated_at ? new Date(data.updated_at) : new Date())}`);
    // 단계 상태(STEP 1 ✓, STEP 2 ↻ 등)·작업 상태·업무명을 서버에서 다시 읽는다.
    ws.refresh();
    return true;
  }

  async function loop() {
    let ok = true;
    while (isDirty()) {
      ok = await saveOnce(snapshot());
      if (!ok) break;
    }
    return ok;
  }

  /** 지금 바로 저장 (진행 중이면 그 저장이 끝날 때까지 기다리며, 그 사이 바뀐 내용도 이어서 저장) */
  function saveNow() {
    clearTimeout(timer);
    timer = null;
    if (!running) running = loop().finally(() => (running = null));
    return running;
  }

  function schedule() {
    clearTimeout(timer);
    if (blocked) return;
    if (isDirty()) setStatus('pending', '입력 중… 잠시 후 자동 저장됩니다');
    timer = setTimeout(() => saveNow(), DEBOUNCE_MS);
  }

  // SEC-F-22: 붙여 넣은 제어문자(NUL 등)를 입력 칸에서도 지워 화면 값과 저장 값이 같게 한다(api.js 가 보낼 때 한 번 더).
  for (const el of [nameEl, problemEl, goalEl]) {
    el.addEventListener('input', () => {
      const clean = stripControlChars(el.value);
      if (clean !== el.value) {
        const pos = Math.max(0, (el.selectionStart ?? clean.length) - (el.value.length - clean.length));
        el.value = clean;
        try {
          el.setSelectionRange(pos, pos);
        } catch {
          /* 선택 범위를 지원하지 않는 입력 */
        }
      }
    });
  }

  nameEl.addEventListener('input', () => {
    nameCount.update();
    nameField.setError(checkTaskName(nameEl.value));
    schedule();
  });
  problemEl.addEventListener('input', () => {
    problemCount.update();
    schedule();
  });
  goalEl.addEventListener('input', () => {
    goalCount.update();
    schedule();
  });
  for (const el of [nameEl, problemEl, goalEl]) el.addEventListener('blur', () => saveNow());
  retryBtn.addEventListener('click', () => saveNow());

  // 화면 이동·로그아웃·탭 닫기 직전 처리 (main.js)
  ctx.setLeaveGuard({
    isDirty: () => isDirty() || !!running,
    flush: () => saveNow(),
  });

  // ---- 다음 단계 안내 (상태가 바뀌면 갱신) ----
  const nextSlot = h('div', { class: 'step-card__next' });
  function drawNext(states) {
    const s2 = states[1];
    const parts = [];
    if (s2.artifact_id) {
      parts.push(
        h('p', { class: 'field__hint' }, '이미 분석 결과가 있습니다. 문제점·개선 희망 사항을 고치면 STEP 2 분석을 다시 실행해야 합니다(↻).'),
      );
    }
    if (s2.state !== 'locked') {
      parts.push(h('a', { class: 'btn btn--primary', href: `#/p/${projectId}/step/2` }, `STEP 2 ${STEP_NAMES[2]}(으)로`));
    }
    mount(nextSlot, parts);
  }
  drawNext(ws.states);
  ws.onChange(({ states }) => drawNext(states));

  const form = h(
    'form',
    { class: 'form', novalidate: true, onSubmit: (ev) => { ev.preventDefault(); saveNow(); } },
    nameField.el,
    problemField.el,
    goalField.el,
  );

  // ---- 참고문서·마스킹 미리보기 (M3b-2 T25) ----
  // 추가·삭제·미리보기 전에 입력을 먼저 저장한다(문서 RPC 도 input 버전을 바꾸므로 자동 저장과 엇갈리지 않게).
  const maskPreview = createMaskPreview({ api: ctx.api, projectId, beforeLoad: () => saveNow(), isStale: ws.isStale });
  const docUpload = createDocUpload({
    api: ctx.api,
    projectId,
    getStates: () => ws.states,
    beforeChange: () => saveNow(),
    onChanged: () => {
      ws.refresh();
      maskPreview.invalidate();
    },
    isStale: ws.isStale,
  });
  docUpload.refresh();
  const docsField = h(
    'section',
    { class: 'field doc-field', 'aria-label': '참고문서' },
    h('span', { class: 'field__label' }, '참고문서 (선택)'),
    docUpload.el,
  );

  return h(
    'section',
    { class: 'card step-card' },
    h('div', { class: 'step-card__head' }, h('div', {}, ...stepHeader(1, '검토할 업무를 적어 주세요. 입력하는 대로 자동 저장됩니다.')), statusEl),
    errorSlot,
    form,
    docsField,
    maskPreview.el,
    nextSlot,
  );
}
