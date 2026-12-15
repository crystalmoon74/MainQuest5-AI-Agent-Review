// 우측 접이식 실행 로그 패널 (§10 실행 로그, §11.1, AGT-04 / AC-03·AC-10)
//
// - run_logs 를 seq 순으로 보여 준다. 한 줄: 시간 · type 배지 · 도구 · 요약 · 소요 ms · 토큰.
// - error 는 빨간 배지, 재시도 로그("재시도 n/3")는 "재시도" 표시를 덧붙인다.
// - 머리에 실행 상태·provider·model(LLM-10)과, 실행 중이면 취소 버튼을 보여 준다.
// - 갱신(폴링)은 run-control.js 의 실행 추적기가 한다. 이 패널은 받은 값을 그리기만 한다.
//
// 안전 (SEC-03, SEC-05)
// - summary·payload·tool 은 LLM 출력·사용자 입력의 영향을 받는다. 모두 h()/setText() 로 textContent 로만 넣는다.
// - payload 는 서버가 마스킹해 저장한다(logger 강제 지점 ②). 화면은 한 번 더 방어로 키·토큰 모양 값과
//   키 이름이 비밀값인 항목을 가린 뒤, 펼쳤을 때만 텍스트로 보여 준다. 콘솔에는 아무 값도 남기지 않는다.
// 접힘 상태는 메모리에만 둔다 (브라우저 저장소 사용 안 함). 새로고침하면 기본값(펼침)으로 돌아간다.
import { h, mount, setText } from '../render.js';

let collapsed = false;

/** run_logs.type → 표시 이름 */
const TYPE_LABELS = { plan: '계획', tool_call: '도구 호출', observe: '관찰', error: '오류', approval: '승인' };
/** runs.status → 표시 이름 */
export const RUN_STATUS_LABELS = {
  running: '실행 중',
  awaiting_approval: '승인 대기',
  completed: '완료',
  failed: '실패',
  cancelled: '취소됨',
};

/** 한 번에 화면에 두는 최대 줄 수 (오래된 줄부터 뺀다) */
const MAX_ROWS = 400;
/** 펼친 상세(payload) 텍스트 최대 길이 */
const MAX_DETAIL = 6000;

/** 비밀값으로 보이는 문자열 모양 (화면 방어용. 서버 마스킹이 기본이다) */
const SECRET_VALUE_RE = /(AIza[0-9A-Za-z_-]{20,}|sk-(?:ant-)?[0-9A-Za-z_-]{16,}|Bearer\s+[0-9A-Za-z._-]{16,}|eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,})/g;
/** 값 자체를 숨길 키 이름 */
const SECRET_KEY_RE = /^(api[_-]?key|apikey|key|secret|token|access[_-]?token|refresh[_-]?token|authorization|password|x-goog-api-key)$/i;

/** 문자열 안의 키·토큰 모양을 가린다. */
export function redactText(value) {
  return String(value ?? '').replace(SECRET_VALUE_RE, '[숨김]');
}

/** payload(JSON)를 깊이 제한을 두고 복사하며 비밀값을 가린다. */
function redactPayload(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (depth > 8) return '[생략]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redactPayload(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY_RE.test(k) ? '[숨김]' : redactPayload(v, depth + 1);
  }
  return out;
}

function payloadText(payload) {
  if (payload === null || payload === undefined) return '';
  if (typeof payload === 'object' && !Array.isArray(payload) && Object.keys(payload).length === 0) return '';
  let text;
  try {
    text = typeof payload === 'string' ? redactText(payload) : JSON.stringify(redactPayload(payload), null, 2);
  } catch {
    return '';
  }
  if (!text) return '';
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}\n… (${(text.length - MAX_DETAIL).toLocaleString('ko-KR')}자 생략)` : text;
}

function hms(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function num(v) {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : null;
}

/** 재시도 로그인가 (게이트웨이가 남기는 error 행 "재시도 n/3", payload.attempt) */
function retryLabel(log) {
  if (log.type !== 'error') return null;
  const p = log.payload && typeof log.payload === 'object' ? log.payload : {};
  const attempt = num(p.attempt ?? p.retry);
  const max = num(p.max_attempts ?? p.max_retries);
  if (attempt !== null) return max !== null ? `재시도 ${attempt}/${max}` : `재시도 ${attempt}`;
  const m = /재시도\s*(\d+)\s*\/\s*(\d+)/.exec(String(log.summary ?? ''));
  return m ? `재시도 ${m[1]}/${m[2]}` : null;
}

function logRow(log) {
  const type = String(log.type ?? '');
  const typeClass = Object.prototype.hasOwnProperty.call(TYPE_LABELS, type) ? type.replace('_', '-') : 'other';
  const ms = num(log.latency_ms);
  const tin = num(log.tokens_in);
  const tout = num(log.tokens_out);
  const tokens = tin !== null || tout !== null ? `${(tin ?? 0).toLocaleString('ko-KR')}→${(tout ?? 0).toLocaleString('ko-KR')} tok` : null;
  const retry = retryLabel(log);
  const detail = payloadText(log.payload);

  return h(
    'li',
    { class: `log-row log-row--${typeClass}`, dataset: { seq: String(log.seq) } },
    h(
      'div',
      { class: 'log-row__meta' },
      h('time', { class: 'log-row__time', datetime: String(log.created_at ?? '') }, hms(log.created_at)),
      h('span', { class: `log-badge log-badge--${typeClass}` }, TYPE_LABELS[type] ?? (type || '기타')),
      log.tool ? h('span', { class: 'log-row__tool' }, redactText(log.tool)) : null,
      retry ? h('span', { class: 'log-badge log-badge--retry' }, retry) : null,
      h(
        'span',
        { class: 'log-row__nums' },
        ms !== null ? h('span', {}, `${ms.toLocaleString('ko-KR')} ms`) : null,
        tokens ? h('span', {}, tokens) : null,
      ),
    ),
    log.summary ? h('p', { class: 'log-row__summary' }, redactText(log.summary)) : null,
    detail
      ? h('details', { class: 'log-row__details' }, h('summary', {}, '상세'), h('pre', { class: 'log-row__payload' }, detail))
      : null,
  );
}

/**
 * @returns {{ el: HTMLElement, setEmpty: (text: string) => void, setError: (text: string) => void,
 *   showRun: (run: object|null) => void, appendLogs: (logs: object[]) => void,
 *   setCancel: (opts: { visible: boolean, busy?: boolean, onCancel?: () => void }) => void }}
 */
export function createLogPanel() {
  const bodyId = 'log-panel-body';
  const toggle = h('button', {
    class: 'btn btn--ghost btn--sm log-panel__toggle',
    type: 'button',
    'aria-controls': bodyId,
  });

  const runHead = h('div', { class: 'log-panel__run', hidden: true });
  const cancelBtn = h('button', { class: 'btn btn--danger-text btn--sm log-panel__cancel', type: 'button', hidden: true }, '실행 취소');
  const msgEl = h('div', { class: 'log-panel__msg' });
  const list = h('ol', { class: 'log-list', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  const emptyEl = h('p', { class: 'log-panel__empty' }, '실행 로그는 분석 실행 후 표시됩니다.');
  const body = h('div', { class: 'log-panel__body', id: bodyId }, runHead, cancelBtn, msgEl, emptyEl, list);

  const el = h(
    'aside',
    { class: 'log-panel', 'aria-label': '실행 로그' },
    h('div', { class: 'log-panel__head' }, h('h2', { class: 'log-panel__title' }, '실행 로그'), toggle),
    body,
  );

  let seen = new Set();
  let currentRunId = null;
  let onCancel = null;

  function apply() {
    el.classList.toggle('log-panel--collapsed', collapsed);
    body.hidden = collapsed;
    toggle.setAttribute('aria-expanded', String(!collapsed));
    setText(toggle, collapsed ? '펼치기' : '접기');
    toggle.setAttribute('aria-label', collapsed ? '실행 로그 펼치기' : '실행 로그 접기');
  }
  toggle.addEventListener('click', () => {
    collapsed = !collapsed;
    apply();
  });
  cancelBtn.addEventListener('click', () => {
    if (onCancel) onCancel();
  });
  apply();

  function refreshEmpty() {
    emptyEl.hidden = list.childElementCount > 0 || !emptyEl.textContent;
  }

  return {
    el,
    /** 실행이 없을 때 안내 문구 */
    setEmpty(text) {
      setText(emptyEl, text);
      refreshEmpty();
    },
    /** 조회 오류 등 패널 안내 (빈 문자열이면 지움) */
    setError(text) {
      if (text) mount(msgEl, h('p', { class: 'log-panel__error', role: 'status' }, text));
      else msgEl.replaceChildren();
    },
    /**
     * 실행 머리(상태·모델) 표시. 다른 run 이면 목록을 비운다.
     * @param {{ id: string, status: string, provider?: string, model?: string, iteration?: number,
     *   tokens_in?: number, tokens_out?: number, started_at?: string }|null} run
     */
    showRun(run) {
      if (!run) {
        currentRunId = null;
        seen = new Set();
        list.replaceChildren();
        runHead.hidden = true;
        runHead.replaceChildren();
        refreshEmpty();
        return;
      }
      if (run.id !== currentRunId) {
        currentRunId = run.id;
        seen = new Set();
        list.replaceChildren();
      }
      const status = String(run.status ?? '');
      const model = [run.provider, run.model].filter(Boolean).map((v) => redactText(v)).join(' · ');
      const tin = num(run.tokens_in);
      const tout = num(run.tokens_out);
      const iter = num(run.iteration);
      mount(
        runHead,
        h(
          'div',
          { class: 'log-panel__run-line' },
          h('span', { class: `log-badge log-badge--status log-badge--${status.replace('_', '-') || 'other'}` }, RUN_STATUS_LABELS[status] ?? (status || '알 수 없음')),
          run.started_at ? h('span', { class: 'log-panel__run-time' }, `시작 ${hms(run.started_at)}`) : null,
        ),
        model ? h('p', { class: 'log-panel__model' }, h('span', { class: 'log-panel__model-label' }, '모델 '), model) : null,
        iter !== null || tin !== null || tout !== null
          ? h(
              'p',
              { class: 'log-panel__run-nums' },
              [
                iter !== null ? `반복 ${iter}회` : null,
                tin !== null || tout !== null ? `토큰 ${(tin ?? 0).toLocaleString('ko-KR')}→${(tout ?? 0).toLocaleString('ko-KR')}` : null,
              ]
                .filter(Boolean)
                .join(' · '),
            )
          : null,
      );
      runHead.hidden = false;
      refreshEmpty();
    },
    /** 새 로그 줄 추가 (seq 중복은 무시, seq 순 유지) */
    appendLogs(logs) {
      if (!Array.isArray(logs) || logs.length === 0) return;
      const fresh = logs
        .filter((l) => l && Number.isFinite(Number(l.seq)) && !seen.has(Number(l.seq)))
        .sort((a, b) => Number(a.seq) - Number(b.seq));
      for (const log of fresh) {
        seen.add(Number(log.seq));
        list.append(logRow(log));
      }
      while (list.childElementCount > MAX_ROWS) list.firstElementChild.remove();
      refreshEmpty();
      if (fresh.length && !collapsed) body.scrollTop = body.scrollHeight;
    },
    /** 실행 중 취소 버튼 */
    setCancel({ visible, busy = false, onCancel: fn } = {}) {
      onCancel = fn ?? onCancel;
      cancelBtn.hidden = !visible;
      cancelBtn.disabled = !!busy;
      setText(cancelBtn, busy ? '취소 요청 중…' : '실행 취소');
    },
  };
}
