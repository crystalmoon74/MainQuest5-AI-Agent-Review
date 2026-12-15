// 실행 추적기 + 실행 제어 UI (AGT-04 진행 표시·취소, LLM-07 한도 안내 / AC-03·AC-10·AC-15)
//
// createRunTracker — 작업 화면(workspace.js)이 단계마다 하나 만든다.
//   - 최신 run 을 읽고(계약 #49), running 이면 2초 간격(RUN_POLL_MS)으로 runs·run_logs(seq 증가분)를 폴링한다.
//   - 종료 상태(awaiting_approval·completed·failed·cancelled)가 되면 폴링을 멈춘다.
//   - 화면 이동(isStale)·destroy()·페이지 이탈(pagehide)이면 타이머를 정리하고 더 요청하지 않는다.
//   - 로그 패널(log-panel.js)과 구독자(실행 제어 UI)에 상태를 알린다.
// createRunControl — 단계 화면(step2 등)에 넣는 버튼·진행 상태 영역.
//   - 시작(계약 #48 start) · 진행 상태(반복·호출 중인 도구) · 취소(#43) · 종료 상태별 안내 · "다시 시도"
//   - 429 한도: 사용량/한도/초기화 시각 문구를 보여 주고 실행 버튼을 막는다(#48 429, #50 get_my_llm_usage).
//
// 화면 숨김·버튼 비활성은 편의다. 잠금·중복·한도 강제는 서버(agent_start_run, RLS)가 한다.
// 서버 문자열(error_message, 로그 summary)은 textContent 로만 넣는다(SEC-03).
import { h, mount, setText, notice } from '../render.js';
import { RUN_STATUS_LABELS } from './log-panel.js';

/** 폴링 연속 실패 몇 번째부터 경고를 보여 줄지 */
const POLL_WARN_AFTER = 3;
/** 폴링 연속 실패 상한 — 넘으면 멈추고 "다시 확인" 버튼을 보여 준다 */
const POLL_GIVE_UP = 15;

/** 도구 이름 → 진행 문구 */
const TOOL_LABELS = {
  mask_pii: '개인정보 마스킹',
  analyze_task: '업무 분석',
  validate_schema: '결과 형식 검증',
  save_artifact: '결과 저장',
  extract_document: '참고문서 읽기',
  score_suitability: '적합성 점수 산정',
  generate_prd: 'PRD 작성',
};

/** 로그 패널이 비어 있을 때 단계별 안내 */
const EMPTY_TEXT = {
  analyze: '실행 로그는 분석 실행 후 표시됩니다.',
  assess: '실행 로그는 판정 실행 후 표시됩니다.',
  prd: '실행 로그는 PRD 생성 실행 후 표시됩니다.',
};

/**
 * @param {{ api: object, projectId: string, stage: 'analyze'|'assess'|'prd', isStale: () => boolean,
 *   logPanel: ReturnType<import('./log-panel.js').createLogPanel> }} opts
 */
export function createRunTracker({ api, projectId, stage, isStale, logPanel }) {
  const subs = new Set();
  let run = null; // runs 행(계약 #49 열)
  let lastSeq = -1;
  let lastLog = null;
  let timer = null;
  let destroyed = false;
  let polling = false;
  let pollFails = 0;
  let pollGaveUp = false;
  let cancelBusy = false;
  let loadError = null;
  let liveFinished = false; // 이 화면에서 running → 종료를 지켜봤는가
  let starting = false;

  const onPageHide = () => destroy();
  window.addEventListener('pagehide', onPageHide);
  // 해시 이동: 라우터의 hashchange 처리기가 먼저 돌아 isStale() 이 true 가 된 뒤 이 처리기가 돈다.
  const onHashChange = () => {
    if (isStale()) destroy();
  };
  window.addEventListener('hashchange', onHashChange);

  function alive() {
    if (destroyed) return false;
    if (isStale()) {
      destroy();
      return false;
    }
    return true;
  }

  function snapshot() {
    return {
      stage,
      run,
      lastLog,
      starting,
      polling: polling && !pollGaveUp,
      pollWarn: pollFails >= POLL_WARN_AFTER,
      pollGaveUp,
      cancelBusy,
      loadError,
      liveFinished,
      running: run?.status === 'running',
    };
  }

  function emit() {
    if (destroyed) return;
    const s = snapshot();
    // 로그 패널
    logPanel.showRun(run);
    logPanel.setCancel({ visible: s.running, busy: cancelBusy, onCancel: () => cancel() });
    if (loadError) logPanel.setError(loadError);
    else if (pollGaveUp) logPanel.setError('실행 상태를 불러오지 못해 자동 갱신을 멈췄습니다.');
    else if (s.pollWarn) logPanel.setError('실행 상태를 불러오지 못하고 있습니다. 다시 시도 중…');
    else logPanel.setError('');
    for (const fn of subs) {
      try {
        fn(s);
      } catch (e) {
        console.error('[run-control] 구독자 오류', e?.name ?? 'Error');
      }
    }
  }

  function stopPolling() {
    clearTimeout(timer);
    timer = null;
    polling = false;
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (!alive()) return;
    polling = true;
    timer = setTimeout(tick, delay);
  }

  async function fetchLogs() {
    if (!run) return true;
    const runId = run.id;
    const { data, error } = await api.listRunLogs(runId, lastSeq);
    if (!alive() || run?.id !== runId) return true;
    if (error) return false;
    if (data && data.length) {
      for (const l of data) if (Number(l.seq) > lastSeq) lastSeq = Number(l.seq);
      lastLog = data[data.length - 1];
      logPanel.appendLogs(data);
    }
    return true;
  }

  async function tick() {
    timer = null;
    if (!alive() || !run) return stopPolling();
    const runId = run.id;
    const res = await api.getRun(runId);
    if (!alive() || run?.id !== runId) return;
    let ok = !res.error;
    if (ok && !res.data) {
      // 없어짐(삭제된 작업 등) — 더 묻지 않는다
      stopPolling();
      loadError = '실행 기록을 찾을 수 없습니다.';
      emit();
      return;
    }
    if (ok) run = { ...run, ...res.data };
    // 로그는 run 상태를 읽은 다음에 읽는다: 종료 전에 쓴 로그를 이번 회차에서 모두 받는다.
    const logsOk = await fetchLogs();
    if (!alive() || run?.id !== runId) return;
    ok = ok && logsOk;
    pollFails = ok ? 0 : pollFails + 1;

    if (ok && api.isRunTerminal(run.status)) {
      stopPolling();
      cancelBusy = false;
      liveFinished = true;
      emit();
      return;
    }
    if (pollFails >= POLL_GIVE_UP) {
      stopPolling();
      pollGaveUp = true;
      emit();
      return;
    }
    emit();
    schedule(api.RUN_POLL_MS);
  }

  /** 최신 run 을 읽고 running 이면 폴링을 시작한다. */
  async function load() {
    const { data, error } = await api.getLatestRun(projectId, stage);
    if (!alive()) return;
    if (error) {
      loadError = error.message || '실행 기록을 불러오지 못했습니다.';
      logPanel.setEmpty(EMPTY_TEXT[stage] ?? '');
      emit();
      return;
    }
    loadError = null;
    run = data;
    lastSeq = -1;
    lastLog = null;
    logPanel.setEmpty(EMPTY_TEXT[stage] ?? '');
    if (run) {
      logPanel.showRun(run);
      await fetchLogs();
      if (!alive()) return;
      if (!api.isRunTerminal(run.status)) schedule(api.RUN_POLL_MS);
    }
    emit();
  }

  /**
   * 실행 시작 (계약 #48). 성공하면 바로 폴링을 시작한다.
   * @returns {Promise<{ ok: boolean, error?: object }>}
   */
  async function start() {
    if (!alive() || starting) return { ok: false };
    if (run?.status === 'running') return { ok: false, error: { code: 'run_in_progress', message: api.TOKEN_MESSAGES.run_in_progress } };
    starting = true;
    emit();
    const { data, error } = await api.startRun(projectId, stage);
    starting = false;
    if (!alive()) return { ok: false };
    if (error) {
      // 이미 실행 중이면 그 실행을 따라간다
      if (error.code === 'run_in_progress') await load();
      else emit();
      return { ok: false, error };
    }
    stopPolling();
    run = { id: data.run_id, stage, status: data.status || 'running', provider: data.provider, model: data.model, started_at: new Date().toISOString() };
    lastSeq = -1;
    lastLog = null;
    pollFails = 0;
    pollGaveUp = false;
    loadError = null;
    liveFinished = false;
    emit();
    schedule(0);
    return { ok: true };
  }

  /** 취소 요청 (#43, 멱등). 실제 종료는 폴링으로 확인한다. */
  async function cancel() {
    if (!alive() || !run || run.status !== 'running' || cancelBusy) return { ok: false };
    cancelBusy = true;
    emit();
    const runId = run.id;
    const { data, error } = await api.cancelRun(runId);
    if (!alive() || run?.id !== runId) return { ok: false };
    if (error) {
      cancelBusy = false;
      emit();
      return { ok: false, error };
    }
    // D14: heartbeat 가 오래된 run 은 서버가 바로 cancelled 로 끝낸다.
    if (data && typeof data.status === 'string') run = { ...run, status: data.status };
    if (api.isRunTerminal(run.status)) {
      cancelBusy = false;
      await fetchLogs();
      if (!alive()) return { ok: true };
      stopPolling();
      liveFinished = true;
    } else {
      schedule(0);
    }
    emit();
    return { ok: true };
  }

  /** 자동 갱신을 멈춘 뒤 사용자가 다시 확인 */
  function resume() {
    if (!alive() || !run) return;
    pollFails = 0;
    pollGaveUp = false;
    emit();
    schedule(0);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopPolling();
    subs.clear();
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('hashchange', onHashChange);
  }

  return {
    stage,
    load,
    start,
    cancel,
    resume,
    destroy,
    get state() {
      return snapshot();
    },
    get destroyed() {
      return destroyed;
    },
    /** @param {(s: ReturnType<typeof snapshot>) => void} fn @returns {() => void} 구독 해제 */
    subscribe(fn) {
      subs.add(fn);
      fn(snapshot());
      return () => subs.delete(fn);
    },
  };
}

/** 진행 문구: 마지막 로그로 현재 단계를 짐작한다. */
function progressText(s) {
  const r = s.run;
  const iter = Number.isFinite(Number(r?.iteration)) && Number(r.iteration) > 0 ? ` · 반복 ${Number(r.iteration)}회째` : '';
  const log = s.lastLog;
  if (!log) return `실행을 준비하고 있습니다${iter}`;
  const tool = log.tool ? TOOL_LABELS[log.tool] ?? String(log.tool) : null;
  if (log.type === 'plan') return `다음 작업을 계획하고 있습니다${iter}`;
  if (log.type === 'tool_call') return `${tool ?? '도구'} 실행 중${iter}`;
  if (log.type === 'observe') return `${tool ? `${tool} 결과를 ` : '결과를 '}확인하고 있습니다${iter}`;
  if (log.type === 'error') return `오류가 생겨 다시 시도하고 있습니다${iter}`;
  return `실행 중${iter}`;
}

/**
 * 실행 제어 UI.
 * @param {ReturnType<typeof createRunTracker>} tracker
 * @param {object} opts
 * @param {object} opts.api
 * @param {string} opts.startLabel 시작 버튼 문구 (예: '분석 실행')
 * @param {string} [opts.runningTitle] 실행 중 제목 (예: '분석 실행 중')
 * @param {() => { ok: boolean, reason?: string, confirm?: () => Promise<boolean> }} [opts.canStart]
 *   시작 전 화면 조건 (편의). ok=false 면 버튼을 막고 reason 을 보여 준다. confirm 이 있으면 시작 전에 묻는다.
 * @param {(run: object) => void} [opts.onFinished] 이 화면에서 지켜본 실행이 끝났을 때 (한 번)
 * @param {boolean} [opts.secondary] 시작 버튼을 보조(ghost) 모양으로
 * @returns {{ el: HTMLElement, refresh: () => void }}
 */
export function createRunControl(tracker, { api, startLabel, runningTitle = '실행 중', canStart, onFinished, secondary = false }) {
  const statusEl = h('div', { class: 'run-control__status', role: 'status', 'aria-live': 'polite' });
  const msgEl = h('div', { class: 'run-control__msg' });
  const usageEl = h('p', { class: 'run-control__usage', hidden: true });
  const startBtn = h('button', { class: `btn ${secondary ? 'btn--ghost' : 'btn--primary'}`, type: 'button' }, startLabel);
  const cancelBtn = h('button', { class: 'btn btn--danger', type: 'button', hidden: true }, '실행 취소');
  const resumeBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', hidden: true }, '다시 확인');
  const el = h(
    'div',
    { class: 'run-control' },
    statusEl,
    msgEl,
    h('div', { class: 'btn-row run-control__actions' }, startBtn, cancelBtn, resumeBtn),
    usageEl,
  );

  let blocked = null; // { message, until? } — 한도 초과로 시작 버튼을 막는 이유
  let blockTimer = null;
  let startError = null; // 마지막 시작 오류 (문구)
  let finishedReported = false;

  function clearBlock() {
    clearTimeout(blockTimer);
    blockTimer = null;
    blocked = null;
  }

  /** 429 등 시작 오류 → 화면 상태 */
  function applyStartError(error) {
    // 이미 실행 중이면 추적기가 그 실행을 따라간다 — 오류로 보이지 않는다
    if (error?.code === 'run_in_progress') {
      startError = null;
      return;
    }
    startError = error?.message || '실행을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요';
    if (error?.code === 'user_daily_limit' || error?.code === 'daily_limit') {
      blocked = { message: startError };
    } else if (error?.code === 'rate_limited') {
      const sec = Number.isFinite(error.retryAfter) && error.retryAfter > 0 ? Math.min(Math.ceil(error.retryAfter), 120) : 20;
      blocked = { message: startError };
      clearTimeout(blockTimer);
      blockTimer = setTimeout(() => {
        if (tracker.destroyed) return;
        blocked = null;
        startError = null;
        draw(tracker.state);
      }, sec * 1000);
    }
    if (error?.code === 'user_daily_limit') loadUsage();
  }

  async function loadUsage() {
    if (typeof api.getMyLlmUsage !== 'function') return;
    const { data } = await api.getMyLlmUsage();
    if (tracker.destroyed) return;
    if (!data || !data.active || data.limit === null) {
      usageEl.hidden = true;
      return;
    }
    const when = api.formatResetAt(data.reset_at) ?? '내일 0시(한국 시간)';
    setText(usageEl, `오늘 실행 한도 ${data.used}/${data.limit}회 사용 · ${when} 초기화`);
    usageEl.hidden = false;
    if (data.used >= data.limit && !blocked) {
      blocked = { message: api.limitMessage('user_daily_limit', { resetAt: data.reset_at, limit: data.limit, used: data.used }) };
      draw(tracker.state);
    }
  }

  async function onStart() {
    const cond = canStart ? canStart() : { ok: true };
    if (!cond.ok) return;
    if (cond.confirm) {
      const ok = await cond.confirm();
      if (!ok) return;
    }
    startError = null;
    finishedReported = false;
    const res = await tracker.start();
    if (!res.ok && res.error) applyStartError(res.error);
    draw(tracker.state);
    if (res.ok) loadUsage();
  }

  startBtn.addEventListener('click', onStart);
  cancelBtn.addEventListener('click', () => tracker.cancel());
  resumeBtn.addEventListener('click', () => tracker.resume());

  function draw(s) {
    const run = s.run;
    const running = s.running;
    const cond = canStart ? canStart() : { ok: true };

    // 상태 영역
    if (s.starting) {
      mount(statusEl, h('div', { class: 'run-status run-status--running' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), '실행을 요청하고 있습니다…'));
    } else if (running) {
      mount(
        statusEl,
        h(
          'div',
          { class: 'run-status run-status--running' },
          h('span', { class: 'spinner', 'aria-hidden': 'true' }),
          h('div', {}, h('strong', {}, s.cancelBusy ? '취소를 요청했습니다. 현재 작업이 끝나면 멈춥니다' : runningTitle), h('p', { class: 'run-status__detail' }, progressText(s))),
        ),
      );
    } else if (run && s.liveFinished) {
      mount(statusEl, terminalNotice(run));
    } else if (run && (run.status === 'failed' || run.status === 'cancelled')) {
      // 화면을 열었을 때 최신 실행이 실패·취소 상태
      mount(statusEl, terminalNotice(run));
    } else {
      statusEl.replaceChildren();
    }

    // 메시지 (시작 오류·한도·조회 오류)
    const msgs = [];
    if (s.loadError) msgs.push(notice('err', s.loadError));
    if (startError) msgs.push(notice('err', startError));
    else if (blocked) msgs.push(notice('warn', blocked.message));
    if (!cond.ok && cond.reason && !running) msgs.push(notice('warn', cond.reason));
    if (s.pollGaveUp) msgs.push(notice('warn', '실행 상태를 불러오지 못해 자동 갱신을 멈췄습니다. "다시 확인"을 눌러 주세요.'));
    else if (s.pollWarn && running) msgs.push(notice('warn', '실행 상태를 불러오지 못하고 있습니다. 다시 시도 중…'));
    mount(msgEl, msgs);

    // 버튼
    const failedLike = run && (run.status === 'failed' || run.status === 'cancelled');
    setText(startBtn, failedLike && !running ? '다시 시도' : startLabel);
    startBtn.hidden = running;
    startBtn.disabled = s.starting || !!blocked || !cond.ok;
    if (s.starting) setText(startBtn, '시작하는 중…');
    cancelBtn.hidden = !running;
    cancelBtn.disabled = s.cancelBusy;
    setText(cancelBtn, s.cancelBusy ? '취소 요청 중…' : '실행 취소');
    resumeBtn.hidden = !s.pollGaveUp;

    if (s.liveFinished && run && !finishedReported) {
      finishedReported = true;
      if (onFinished) onFinished(run);
    }
  }

  function terminalNotice(run) {
    const label = RUN_STATUS_LABELS[run.status] ?? String(run.status);
    if (run.status === 'awaiting_approval') return notice('ok', '실행이 끝났습니다. 결과를 확인하고 승인해 주세요.');
    if (run.status === 'completed') return notice('ok', '실행이 끝났습니다.');
    if (run.status === 'cancelled') return notice('info', [h('strong', {}, label), ' — ', api.runErrorMessage(run) ?? '실행을 취소했습니다']);
    return notice('err', [h('strong', {}, `${label}: `), api.runErrorMessage(run) ?? '실행이 실패했습니다', h('div', { class: 'run-status__hint' }, '자세한 내용은 실행 로그에서 확인할 수 있습니다.')]);
  }

  tracker.subscribe(draw);
  loadUsage();

  return {
    el,
    /** 화면 조건(canStart)이 바뀌었을 때 다시 그린다. */
    refresh() {
      draw(tracker.state);
    },
  };
}
