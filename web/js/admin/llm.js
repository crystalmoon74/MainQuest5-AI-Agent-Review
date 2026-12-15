// #/admin/llm — 관리자: LLM 설정 (§10, LLM-01~08 / AC-12, AC-16)
//
// 계약 #26 목록, #27 생성, #28 수정, #29 키 교체, #30 활성 지정, #31 삭제, #33 연결 테스트(Edge Function llm-proxy).
// main.js 가 role=admin AND status=active 일 때만 이 화면을 연다(보조). 서버 RPC 가 42501 forbidden 이면
// 목록으로 돌려보낸다 — 최종 판정은 서버다.
//
// 표시 규칙
// - 키는 서버 응답의 key_masked(••••abcd)만 보인다. 키 원문은 생성 폼·교체 대화상자의 입력칸에만 잠깐 있다(llm-form.js).
// - 이름·모델 등 서버 값은 모두 텍스트 노드로 넣는다(SEC-03).
// - 연결 테스트 실패 사유는 오류 코드를 정해진 한국어 문구로만 바꿔 보인다(Provider 응답 원문 없음).
// - 활성 지정·tier 변경 뒤에는 ctx.refreshNotice({ force: true }) 로 무료 티어 배너를 바로 갱신한다.
import { h, mount, messageSlot, notice, setBusy, setText } from '../render.js';
import { createTopbar } from '../components/topbar.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { FREE_TIER_TEXT } from '../components/banner.js';
import { formatDateTime } from '../format.js';
import { llmErrorMessage } from '../api.js';
import { createAdminNav } from './nav.js';
import { createLlmForm, keyRotateDialog, providerLabel, tierLabel, STAGES } from './llm-form.js';

const DEFAULT_THROTTLE_SEC = 10;

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export async function render(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const first = await ctx.api.listLlmSettings();
  if (isStale()) return;
  if (first.error?.code === 'forbidden') {
    ctx.setFlash('err', '관리자만 볼 수 있습니다');
    ctx.navigate('/projects', { replace: true });
    return;
  }

  /** @type {Array<object>} */
  let settings = first.data ?? [];
  let loadError = first.error;
  /** 행별 안내 (연결 테스트 결과 등): id → { type, text } */
  const rowNotes = new Map();
  /** 서버가 test_throttled 로 돌려준 설정: id → 다시 시험할 수 있는 시각(ms) */
  const throttleUntil = new Map();
  /** 최근에 그린 연결 테스트 버튼: id → button */
  const testButtons = new Map();
  /** 열린 폼: null | { mode: 'create' } | { mode: 'edit', id } */
  let openForm = null;

  // ---- 상단 ----
  const summaryEl = h('div', { class: 'llm-summary' });
  const addBtn = h('button', { class: 'btn btn--primary', type: 'button', onClick: () => showForm('create', null, addBtn) }, '새 설정 추가');
  const formSlot = h('div', { class: 'llm-form-slot' });
  const countEl = h('p', { class: 'project-list__count', role: 'status', 'aria-live': 'polite' });
  const listEl = h('div', { class: 'llm-list' });

  // ---- 그리기 ----
  function drawSummary() {
    if (loadError) {
      summaryEl.replaceChildren();
      return;
    }
    const active = settings.find((s) => s.is_active);
    if (!active) {
      mount(
        summaryEl,
        notice('warn', [
          h('strong', {}, '활성 설정이 없습니다. '),
          settings.length === 0
            ? '"새 설정 추가"로 설정을 만들고 연결 테스트를 마친 뒤 "활성으로 지정"을 눌러 주세요. 활성 설정이 없으면 분석을 실행할 수 없습니다.'
            : '연결 테스트에 성공한 설정을 "활성으로 지정"해 주세요. 활성 설정이 없으면 분석을 실행할 수 없습니다.',
        ]),
      );
      return;
    }
    mount(
      summaryEl,
      notice(active.tier === 'free' ? 'warn' : 'ok', [
        h('strong', {}, '활성 설정: '),
        `${active.name} (${providerLabel(active.provider)} · ${active.model} · ${tierLabel(active.tier)})`,
        active.tier === 'free' ? h('span', { class: 'llm-summary__sub' }, `모든 사용자 화면에 "${FREE_TIER_TEXT}" 배너가 표시되고 있습니다.`) : null,
      ]),
    );
  }

  function drawList() {
    testButtons.clear();
    if (loadError) {
      setText(countEl, '');
      mount(listEl, notice('err', [loadError.message, ' ', h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => reload() }, '다시 불러오기')]));
      return;
    }
    if (settings.length === 0) {
      setText(countEl, '');
      mount(
        listEl,
        h(
          'div',
          { class: 'empty' },
          h('p', { class: 'empty__title' }, '아직 LLM 설정이 없습니다'),
          h('p', { class: 'empty__text' }, '"새 설정 추가"를 눌러 Provider·모델·API Key·호출 한도를 입력하세요.'),
        ),
      );
      return;
    }
    setText(countEl, `전체 ${settings.length}개`);
    mount(listEl, h('ul', { class: 'llm-list__items' }, settings.map(settingRow)));
  }

  function lastTestView(s) {
    if (!s.last_test_at) return h('span', { class: 'llm-test llm-test--none' }, '아직 시험하지 않음');
    const when = formatDateTime(s.last_test_at);
    if (s.last_test_ok === true) {
      const ms = Number.isFinite(Number(s.last_test_latency_ms)) ? ` · ${Math.round(Number(s.last_test_latency_ms))}ms` : '';
      return h('span', { class: 'llm-test llm-test--ok' }, h('span', { 'aria-hidden': 'true' }, '✓ '), `성공${ms}`, h('span', { class: 'llm-test__when' }, ` · ${when}`));
    }
    return h(
      'span',
      { class: 'llm-test llm-test--err' },
      h('span', { 'aria-hidden': 'true' }, '✕ '),
      `실패 · ${llmErrorMessage(s.last_test_error)}`,
      h('span', { class: 'llm-test__when' }, ` · ${when}`),
    );
  }

  function stageText(s) {
    const parts = STAGES.filter((st) => s.stage_models?.[st.key]).map((st) => `${st.short} ${s.stage_models[st.key]}`);
    return parts.length ? parts.join(' · ') : null;
  }

  function settingRow(s) {
    const busyTest = throttleUntil.has(s.id) && throttleUntil.get(s.id) > Date.now();
    const testBtn = h(
      'button',
      { class: 'btn btn--ghost btn--sm', type: 'button', dataset: { action: 'test' }, disabled: busyTest, 'aria-label': `${s.name} 연결 테스트` },
      '연결 테스트',
    );
    testBtn.addEventListener('click', () => onTest(s, testBtn));
    testButtons.set(s.id, testBtn);

    const activateBtn = s.is_active
      ? null
      : h('button', { class: 'btn btn--ghost btn--sm', type: 'button', dataset: { action: 'activate' }, 'aria-label': `${s.name} 활성으로 지정` }, '활성으로 지정');
    if (activateBtn) activateBtn.addEventListener('click', () => onActivate(s, activateBtn));

    const editBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', dataset: { action: 'edit' }, 'aria-label': `${s.name} 수정` }, '수정');
    editBtn.addEventListener('click', () => showForm('edit', s, editBtn));

    const rotateBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', dataset: { action: 'rotate' }, 'aria-label': `${s.name} 키 교체` }, '키 교체');
    rotateBtn.addEventListener('click', () => onRotate(s, rotateBtn));

    const delReasonId = `llm-del-reason-${s.id}`;
    const deleteBtn = h(
      'button',
      {
        class: 'btn btn--ghost btn--sm btn--danger-text',
        type: 'button',
        dataset: { action: 'delete' },
        disabled: s.is_active,
        title: s.is_active ? '활성 설정은 삭제할 수 없습니다' : null,
        'aria-describedby': s.is_active ? delReasonId : null,
        'aria-label': `${s.name} 삭제`,
      },
      '삭제',
    );
    deleteBtn.addEventListener('click', () => onDelete(s, deleteBtn));

    const note = rowNotes.get(s.id);
    const stages = stageText(s);
    return h(
      'li',
      { class: s.is_active ? 'llm-item llm-item--active' : 'llm-item', dataset: { id: s.id } },
      h(
        'div',
        { class: 'llm-item__head' },
        h('h3', { class: 'llm-item__name' }, s.name),
        h(
          'div',
          { class: 'llm-item__badges' },
          s.is_active ? h('span', { class: 'badge badge--active' }, '활성') : null,
          h('span', { class: `badge ${s.tier === 'free' ? 'badge--tier-free' : 'badge--tier-paid'}` }, tierLabel(s.tier)),
        ),
      ),
      h(
        'dl',
        { class: 'llm-item__meta' },
        h('dt', {}, 'Provider'),
        h('dd', {}, providerLabel(s.provider)),
        h('dt', {}, '모델'),
        h('dd', {}, h('code', { class: 'llm-code' }, s.model ?? '-')),
        stages ? [h('dt', {}, '단계별 모델'), h('dd', {}, stages)] : null,
        h('dt', {}, 'API Key'),
        h('dd', {}, h('code', { class: 'key-mask' }, s.key_masked)),
        h('dt', {}, '호출 한도'),
        h('dd', {}, `분당 ${fmtNum(s.rpm)}회 · 일일 ${fmtNum(s.daily_limit)}회 · 사용자별 일일 ${fmtNum(s.per_user_daily_limit)}회`),
        h('dt', {}, '연결 테스트'),
        h('dd', {}, lastTestView(s)),
        h('dt', {}, '마지막 변경'),
        h('dd', {}, `${s.updated_by_name || '-'} · ${formatDateTime(s.updated_at)}`),
      ),
      h('div', { class: 'llm-item__note', role: 'status', 'aria-live': 'polite' }, note ? notice(note.type, note.text) : null),
      h('div', { class: 'llm-item__actions' }, testBtn, activateBtn, editBtn, rotateBtn, deleteBtn),
      s.is_active ? h('p', { class: 'visually-hidden', id: delReasonId }, '활성 설정은 삭제할 수 없습니다. 다른 설정을 먼저 활성으로 지정해 주세요.') : null,
    );
  }

  function drawAll() {
    drawSummary();
    drawList();
  }

  /** 목록을 다시 읽어 그린다. focus: { id, action } 이면 그 행의 버튼에 포커스 */
  async function reload(focus = null) {
    const res = await ctx.api.listLlmSettings();
    if (isStale()) return;
    if (res.error?.code === 'forbidden') {
      ctx.setFlash('err', '관리자만 볼 수 있습니다');
      ctx.navigate('/projects', { replace: true });
      return;
    }
    loadError = res.error;
    if (!res.error) settings = res.data;
    drawAll();
    if (focus) focusRowAction(focus.id, focus.action);
  }

  function focusRowAction(id, action) {
    const row = [...listEl.querySelectorAll('.llm-item')].find((li) => li.dataset.id === id);
    const btn = row?.querySelector(`[data-action="${action}"]:not([disabled])`) || row?.querySelector('[data-action="test"]');
    if (btn) btn.focus();
  }

  // ---- 폼 ----
  function showForm(mode, s, opener) {
    msg.clear();
    const form = createLlmForm({
      mode,
      setting: s,
      submit: (values, apiKey) =>
        mode === 'create'
          ? ctx.api.createLlmSetting({ ...values, apiKey })
          : ctx.api.updateLlmSetting({ ...values, id: s.id }),
      onDone: async (row) => {
        closeForm();
        if (mode === 'create') {
          msg.show('ok', `"${row?.name ?? ''}" 설정을 만들었습니다 (API Key ${row?.key_masked ?? '••••'}). 연결 테스트를 실행한 뒤 활성으로 지정하세요.`);
        } else {
          msg.show('ok', `"${row?.name ?? s.name}" 설정을 저장했습니다.`);
          if (s.is_active) ctx.refreshNotice({ force: true }); // 활성 설정의 tier 가 바뀌었을 수 있다
        }
        await reload(row?.id ? { id: row.id, action: 'test' } : null);
      },
      onCancel: () => {
        closeForm();
        if (opener && document.contains(opener)) opener.focus();
      },
    });
    openForm = { mode, id: s?.id ?? null };
    mount(formSlot, form.el);
    addBtn.disabled = true;
    form.el.scrollIntoView({ block: 'start' });
    form.focus();
  }

  function closeForm() {
    openForm = null;
    formSlot.replaceChildren();
    addBtn.disabled = false;
  }

  // ---- 연결 테스트 (#33) ----
  async function onTest(s, btn) {
    rowNotes.set(s.id, { type: 'info', text: '연결 테스트 중… (최대 15초)' });
    updateRowNote(s.id);
    const done = setBusy(btn, '시험 중…');
    const res = await ctx.api.testLlmConnection(s.id);
    if (isStale()) return;
    done();
    if (res.error) {
      if (res.error.code === 'test_throttled') {
        const sec = Number(res.error.retryAfter) > 0 ? Number(res.error.retryAfter) : DEFAULT_THROTTLE_SEC;
        throttle(s.id, sec);
        rowNotes.set(s.id, { type: 'warn', text: res.error.message });
        updateRowNote(s.id);
        return; // 서버 기록이 바뀌지 않았으므로 목록을 다시 읽지 않는다
      }
      if (res.error.code === 'forbidden') {
        ctx.setFlash('err', '관리자만 볼 수 있습니다');
        ctx.navigate('/projects', { replace: true });
        return;
      }
      rowNotes.set(s.id, { type: 'err', text: `연결 테스트를 실행하지 못했습니다 — ${res.error.message}` });
      updateRowNote(s.id);
      return;
    }
    const d = res.data;
    if (d.ok) {
      rowNotes.set(s.id, { type: 'ok', text: `성공 · ${d.latency_ms ?? '-'}ms` });
    } else {
      rowNotes.set(s.id, { type: 'err', text: `실패 — ${d.message}${d.latency_ms !== null ? ` (${d.latency_ms}ms)` : ''}` });
    }
    await reload({ id: s.id, action: 'test' }); // last_test_* 갱신
  }

  function updateRowNote(id) {
    const row = [...listEl.querySelectorAll('.llm-item')].find((li) => li.dataset.id === id);
    const slot = row?.querySelector('.llm-item__note');
    if (!slot) return;
    const note = rowNotes.get(id);
    if (note) mount(slot, notice(note.type, note.text));
    else slot.replaceChildren();
  }

  function throttle(id, sec) {
    throttleUntil.set(id, Date.now() + sec * 1000);
    const btn = testButtons.get(id);
    if (btn) btn.disabled = true;
    setTimeout(() => {
      throttleUntil.delete(id);
      const b = testButtons.get(id);
      if (b && b.isConnected && b.getAttribute('aria-busy') !== 'true') b.disabled = false;
    }, sec * 1000);
  }

  // ---- 활성 지정 (#30) ----
  async function onActivate(s, btn) {
    msg.clear();
    const current = settings.find((x) => x.is_active);
    const ok = await confirmDialog({
      title: '이 설정을 활성으로 지정할까요?',
      body: [
        h('p', {}, h('strong', {}, s.name), ` (${providerLabel(s.provider)} · ${s.model} · ${tierLabel(s.tier)})`),
        h('p', {}, current ? `다음 실행부터 이 설정을 씁니다. 지금 활성인 "${current.name}"은(는) 비활성으로 바뀝니다.` : '다음 실행부터 이 설정을 씁니다.'),
        s.tier === 'free'
          ? h('p', {}, `무료 티어 설정이므로 모든 사용자 화면에 "${FREE_TIER_TEXT}" 배너가 표시됩니다.`)
          : h('p', {}, '유료 티어 설정이므로 무료 티어 경고 배너가 사라집니다.'),
        s.last_test_ok === true ? null : h('p', { class: 'dialog__warn' }, '이 설정은 연결 테스트에 성공한 기록이 없습니다. 먼저 연결 테스트를 권장합니다.'),
      ],
      confirmText: '활성으로 지정',
    });
    if (!ok || isStale()) return;
    const done = setBusy(btn, '지정 중…');
    const res = await ctx.api.activateLlmSetting(s.id);
    if (isStale()) return;
    done();
    if (res.error) {
      msg.show('err', res.error.message);
      await reload(); // forbidden 이면 reload 가 목록으로 돌려보낸다
      return;
    }
    msg.show('ok', `"${s.name}"을(를) 활성 설정으로 지정했습니다. 다음 실행부터 적용됩니다.`);
    ctx.refreshNotice({ force: true });
    await reload({ id: s.id, action: 'test' });
  }

  // ---- 키 교체 (#29) ----
  async function onRotate(s, btn) {
    msg.clear();
    const ok = await confirmDialog({
      title: 'API Key를 교체할까요?',
      body: [
        h('p', {}, h('strong', {}, s.name), ` · 현재 키 ${s.key_masked}`),
        h('p', {}, '다음 화면에서 새 키를 입력합니다. 교체하면 이전 키는 되돌릴 수 없고, 마지막 연결 테스트 결과가 초기화됩니다.'),
        s.is_active ? h('p', { class: 'dialog__warn' }, '활성 설정입니다. 새 키가 올바르지 않으면 다음 실행부터 LLM 호출이 실패합니다.') : null,
      ],
      confirmText: '계속',
      danger: true,
    });
    if (!ok || isStale()) return;
    const row = await keyRotateDialog({ setting: s, submit: (apiKey) => ctx.api.rotateLlmKey(s.id, apiKey) });
    if (isStale()) return;
    if (!row) {
      if (document.contains(btn)) btn.focus();
      return;
    }
    rowNotes.delete(s.id);
    msg.show('ok', `"${s.name}"의 API Key를 교체했습니다 (${row.key_masked}). 연결 테스트를 다시 실행해 주세요.`);
    await reload({ id: s.id, action: 'test' });
  }

  // ---- 삭제 (#31) ----
  async function onDelete(s, btn) {
    msg.clear();
    if (s.is_active) {
      msg.show('err', '활성 설정은 삭제할 수 없습니다. 다른 설정을 먼저 활성으로 지정해 주세요');
      return;
    }
    const ok = await confirmDialog({
      title: '설정을 삭제할까요?',
      body: [
        h('p', {}, h('strong', {}, s.name), ` (${providerLabel(s.provider)} · ${s.model})`),
        h('p', {}, '설정과 저장된 API Key가 함께 삭제되며 되돌릴 수 없습니다.'),
      ],
      confirmText: '삭제',
      danger: true,
    });
    if (!ok || isStale()) return;
    const done = setBusy(btn, '삭제 중…');
    const res = await ctx.api.deleteLlmSetting(s.id);
    if (isStale()) return;
    if (res.error) {
      done();
      msg.show('err', res.error.message);
      await reload();
      return;
    }
    rowNotes.delete(s.id);
    if (openForm?.mode === 'edit' && openForm.id === s.id) closeForm();
    msg.show('ok', `"${s.name}" 설정을 삭제했습니다.`);
    await reload();
    addBtn.focus();
  }

  // ---- 조립 ----
  drawAll();
  container.append(
    h(
      'div',
      { class: 'admin' },
      h('a', { class: 'skip-link', href: '#admin-main', onClick: skipToMain }, '본문으로 건너뛰기'),
      createTopbar(ctx, {
        adminActive: true,
        middle: h(
          'div',
          { class: 'ws-title' },
          h('span', { class: 'ws-title__sep', 'aria-hidden': 'true' }, '/'),
          h('span', { class: 'ws-title__name' }, '관리자'),
        ),
      }),
      h(
        'div',
        { class: 'admin__body' },
        h('aside', { class: 'admin__side' }, createAdminNav('/admin/llm')),
        h(
          'main',
          { class: 'admin__main', id: 'admin-main' },
          h(
            'section',
            { class: 'card' },
            h('p', { class: 'step-card__eyebrow' }, '관리자'),
            h(
              'div',
              { class: 'llm-head' },
              h(
                'div',
                { class: 'llm-head__text' },
                h('h1', { class: 'card__title', tabindex: '-1' }, 'LLM 설정'),
                h(
                  'p',
                  { class: 'card__lead' },
                  'Provider·모델·API Key·호출 한도를 관리합니다. 활성 설정 1개가 다음 실행부터 모든 사용자에게 적용됩니다. API Key는 저장 후 다시 볼 수 없고 끝 4자리만 표시됩니다.',
                ),
              ),
              h('div', { class: 'llm-head__action' }, addBtn),
            ),
            msg.el,
            summaryEl,
          ),
          formSlot,
          h(
            'section',
            { class: 'card card--list', 'aria-labelledby': 'llm-list-title' },
            h('div', { class: 'project-list__head' }, h('h2', { class: 'section-title', id: 'llm-list-title' }, '설정 목록')),
            countEl,
            listEl,
          ),
        ),
      ),
    ),
  );
}

function fmtNum(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('ko-KR') : '-';
}

function skipToMain(ev) {
  ev.preventDefault();
  const heading = document.querySelector('#admin-main h1');
  if (heading) heading.focus();
}
