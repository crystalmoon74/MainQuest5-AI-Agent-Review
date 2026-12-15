// 관리자 LLM 설정 — 생성·수정 폼, API Key 교체 대화상자 (LLM-01·02·03·07·08 / AC-12)
//
// API Key 입력칸 규칙 (SEC-01, LLM-03, 작업표 M3a T8 · M3b T13 SEC-F-16/C19)
// - type="text" + 가림 CSS(-webkit-text-security: disc). 브라우저 비밀번호 관리자의 "비밀번호 칸" 휴리스틱과
//   저장 제안을 피하기 위해 password 칸을 쓰지 않는다. 가림 CSS 를 지원하지 않는 브라우저에서만 password 로 되돌린다
//   (화면 가림이 우선).
// - <form> 제출을 쓰지 않는다(div + 버튼 click / Enter 키 처리). 폼 제출 이벤트가 없으면 브라우저가
//   "제출된 자격 증명"이나 자동 완성 기록으로 값을 저장할 계기가 없다.
// - autocomplete="off", spellcheck="false", 미리 채우지 않음(value 속성 없음), name 속성 없음.
// - 제출하는 순간 값을 지역 변수로 읽고 칸을 바로 비운다(검증 실패·서버 실패·성공 모두).
// - 키는 모듈 변수·화면 상태·URL·브라우저 저장소·콘솔·오류 문구 어디에도 남기지 않는다.
//   화면에는 서버 응답의 key_masked(••••abcd)만 보인다.
// - API Key 는 생성 폼과 교체 대화상자에서만 받는다(수정 폼에는 칸이 없다).
import { h, mount, field, messageSlot, notice, setBusy, setText, uid } from '../render.js';
import { FREE_TIER_TEXT } from '../components/banner.js';

/** Provider 목록. Claude·OpenAI 는 어댑터 자리만 있어 선택할 수 없다(판단 5). */
export const PROVIDERS = Object.freeze([
  { value: 'gemini', label: 'Google Gemini', ready: true },
  { value: 'claude', label: 'Anthropic Claude', ready: false },
  { value: 'openai', label: 'OpenAI', ready: false },
]);

/** Provider 별 모델 드롭다운 (C9). 목록에 없으면 "직접 입력". */
export const MODEL_PRESETS = Object.freeze({
  gemini: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
  claude: [],
  openai: [],
});

/** 단계별 모델 (LLM-02 P1, 입력·저장만) */
export const STAGES = Object.freeze([
  { key: 'analyze', label: 'STEP 2 업무 분석', short: '분석' },
  { key: 'assess', label: 'STEP 3 적합성 판정', short: '판정' },
  { key: 'prd', label: 'STEP 4 PRD 생성', short: 'PRD' },
]);

/** 계약 #27 기본값·범위 */
export const LIMIT_DEFAULTS = Object.freeze({ rpm: 10, dailyLimit: 250, perUserDailyLimit: 20 });
const RPM_MAX = 1000;
const DAILY_MAX = 1000000;
const NAME_MAX = 100;
const KEY_MIN = 20;
const KEY_MAX = 512;

/** 계약 llm_settings.model 형식 (슬래시·URL 불가) */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const CUSTOM = '__custom__';

export function providerLabel(value) {
  return PROVIDERS.find((p) => p.value === value)?.label ?? String(value ?? '-');
}

export function tierLabel(tier) {
  return tier === 'paid' ? '유료 티어' : tier === 'free' ? '무료 티어' : '-';
}

/**
 * API Key 형식 검사 (서버 invalid_api_key_format 과 같은 기준). 문구에 키를 넣지 않는다.
 * @param {string} value
 * @returns {string|null}
 */
export function apiKeyError(value) {
  const v = String(value ?? '');
  if (v.length === 0) return 'API Key를 입력해 주세요';
  if (v.length < KEY_MIN || v.length > KEY_MAX || /[\s\p{Cc}]/u.test(v)) return 'API Key 형식이 올바르지 않습니다 (공백 없이 20자 이상)';
  return null;
}

/** -webkit-text-security 지원 여부 (Chromium·Safari·최근 Firefox). 한 번만 계산한다. */
let textSecuritySupported = null;
function supportsTextSecurity() {
  if (textSecuritySupported === null) {
    textSecuritySupported = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-text-security', 'disc');
  }
  return textSecuritySupported;
}

/**
 * 키 입력칸. value·name 속성을 두지 않는다.
 * 가림은 CSSOM(el.style.setProperty)으로 건다 — style 속성 문자열이 아니라서 CSP style-src 'self' 에 걸리지 않는다.
 * (app.css 에 .input--secret 규칙을 두면 이 줄은 지워도 된다 — changes "요청 사항" 참고)
 */
function keyInput() {
  const el = h('input', {
    class: 'input input--secret',
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    autocapitalize: 'off',
    autocorrect: 'off',
    maxlength: String(KEY_MAX),
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    'data-form-type': 'other',
  });
  if (supportsTextSecurity()) el.style.setProperty('-webkit-text-security', 'disc');
  else el.type = 'password'; // 가림을 못 하면 화면 노출보다 password 칸이 낫다
  return el;
}

/**
 * <form> 없이 Enter 로 저장하기. 입력칸(input)에서 Enter 를 누르면 handler 를 부른다.
 * 한글 조합 중(isComposing)의 Enter 는 무시한다.
 * @param {HTMLElement} container
 * @param {(ev: Event) => void} handler
 */
function enterToSubmit(container, handler) {
  container.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
    if (!(ev.target instanceof HTMLInputElement)) return;
    ev.preventDefault();
    handler(ev);
  });
}

function intOrNaN(raw) {
  const s = String(raw ?? '').trim();
  return /^\d{1,7}$/.test(s) ? Number(s) : Number.NaN;
}

/**
 * 생성·수정 폼.
 * @param {object} opts
 * @param {'create'|'edit'} opts.mode
 * @param {object|null} [opts.setting] 수정할 계약 #26 행
 * @param {(values: object, apiKey: string|null) => Promise<{ data: any, error: { code: string, message: string }|null }>} opts.submit
 *   apiKey 는 생성일 때만 문자열. 호출하는 쪽은 api 호출 인자로만 쓴다.
 * @param {(row: object) => void} opts.onDone
 * @param {() => void} opts.onCancel
 * @returns {{ el: HTMLElement, focus: () => void }}
 */
export function createLlmForm({ mode, setting = null, submit, onDone, onCancel }) {
  const isEdit = mode === 'edit';
  const s = setting ?? {};
  const msg = messageSlot();
  const titleId = uid('llm-form-title');

  // ---- 이름 ----
  const nameInput = h('input', { class: 'input', type: 'text', maxlength: String(NAME_MAX), autocomplete: 'off', value: isEdit ? s.name ?? '' : '' });
  const nameF = field({ label: '설정 이름', control: nameInput, hint: `1~${NAME_MAX}자, 다른 설정과 겹치지 않게`, required: true });

  // ---- Provider ----
  const providerSelect = h(
    'select',
    { class: 'select', disabled: isEdit },
    PROVIDERS.map((p) =>
      h('option', { value: p.value, disabled: !p.ready && !(isEdit && s.provider === p.value), selected: isEdit ? s.provider === p.value : p.value === 'gemini' }, p.ready ? p.label : `${p.label} (준비 중)`),
    ),
  );
  const providerF = field({
    label: 'Provider',
    control: providerSelect,
    hint: isEdit ? 'Provider는 만든 뒤 바꿀 수 없습니다. 다른 Provider는 새 설정으로 추가하세요.' : 'MVP는 Google Gemini만 지원합니다. Claude·OpenAI는 준비 중입니다.',
    required: true,
  });

  // ---- 모델 (드롭다운 + 직접 입력) ----
  const modelSelect = h('select', { class: 'select' });
  const modelCustom = h('input', { class: 'input', type: 'text', maxlength: '100', autocomplete: 'off', spellcheck: 'false', 'aria-label': '모델 이름 직접 입력', placeholder: '예: gemini-2.5-flash' });
  const modelCustomWrap = h('div', { class: 'llm-form__custom', hidden: true }, modelCustom);
  const modelF = field({ label: '모델', control: modelSelect, hint: '목록에 없으면 "직접 입력"을 고르세요. 영문·숫자·점·밑줄·하이픈만, 실제 존재 여부는 연결 테스트로 확인합니다.', required: true });
  modelF.el.insertBefore(modelCustomWrap, modelSelect.nextSibling);

  function fillModels(provider, current) {
    const presets = MODEL_PRESETS[provider] ?? [];
    const inList = current ? presets.includes(current) : presets.length > 0;
    mount(
      modelSelect,
      presets.map((m) => h('option', { value: m, selected: inList && (current ? m === current : m === presets[0]) }, m)),
      h('option', { value: CUSTOM, selected: !inList }, '직접 입력…'),
    );
    modelCustom.value = !inList && current ? current : '';
    syncCustom();
  }
  function syncCustom() {
    modelCustomWrap.hidden = modelSelect.value !== CUSTOM;
  }
  modelSelect.addEventListener('change', () => {
    syncCustom();
    if (modelSelect.value === CUSTOM) modelCustom.focus();
  });
  providerSelect.addEventListener('change', () => fillModels(providerSelect.value, null));
  fillModels(isEdit ? s.provider : 'gemini', isEdit ? s.model : null);

  // ---- 단계별 모델 (선택, 접이식) ----
  const datalistId = uid('llm-models');
  const datalist = h('datalist', { id: datalistId }, (MODEL_PRESETS[isEdit ? s.provider : 'gemini'] ?? []).map((m) => h('option', { value: m })));
  const stageInputs = {};
  const stageFields = STAGES.map((st) => {
    const input = h('input', {
      class: 'input',
      type: 'text',
      maxlength: '100',
      autocomplete: 'off',
      spellcheck: 'false',
      list: datalistId,
      placeholder: '비우면 기본 모델',
      value: isEdit ? s.stage_models?.[st.key] ?? '' : '',
    });
    stageInputs[st.key] = input;
    return field({ label: st.label, control: input });
  });
  const stageErr = h('div', { class: 'field__error', role: 'alert', hidden: true });
  const hasStage = isEdit && STAGES.some((st) => s.stage_models?.[st.key]);
  const stageBox = h(
    'details',
    { class: 'llm-form__stages', open: hasStage },
    h('summary', {}, '단계별 모델 (선택)'),
    h('p', { class: 'field__hint' }, '단계마다 다른 모델을 쓰려면 입력하세요. 비운 단계는 위의 기본 모델을 씁니다. 실제 단계별 적용은 에이전트 실행 기능(M3b)부터입니다.'),
    h('div', { class: 'llm-form__grid3' }, stageFields.map((f) => f.el)),
    stageErr,
    datalist,
  );

  // ---- 티어 ----
  const tierName = uid('tier');
  const tierFree = h('input', { type: 'radio', name: tierName, value: 'free', checked: isEdit ? s.tier !== 'paid' : true });
  const tierPaid = h('input', { type: 'radio', name: tierName, value: 'paid', checked: isEdit && s.tier === 'paid' });
  const tierHint = h('div', { class: 'llm-form__tier-hint' });
  const tierErr = h('div', { class: 'field__error', role: 'alert', hidden: true });
  function syncTier() {
    mount(
      tierHint,
      tierFree.checked
        ? notice('warn', ['무료 티어 설정이 활성이면 모든 사용자 화면 맨 위에 "', FREE_TIER_TEXT, '" 배너가 표시됩니다. 무료 티어는 입력이 제공사 서비스 개선에 쓰일 수 있습니다.'])
        : notice('info', '유료 티어로 표시하면 경고 배너가 사라집니다. 입력 데이터가 학습에 쓰이지 않는 조건인지 제공사 약관을 확인한 뒤 선택하세요.'),
    );
  }
  tierFree.addEventListener('change', syncTier);
  tierPaid.addEventListener('change', syncTier);
  syncTier();
  const tierSet = h(
    'fieldset',
    { class: 'llm-form__fieldset' },
    h('legend', { class: 'field__label' }, '티어', h('span', { class: 'field__req', 'aria-hidden': 'true' }, '*')),
    h(
      'div',
      { class: 'llm-form__radios' },
      h('label', { class: 'radio' }, tierFree, h('span', {}, '무료 (free)')),
      h('label', { class: 'radio' }, tierPaid, h('span', {}, '유료 (paid)')),
    ),
    tierHint,
    tierErr,
  );

  // ---- 호출 한도 ----
  const numInput = (val, max) => h('input', { class: 'input', type: 'number', inputmode: 'numeric', min: '1', max: String(max), step: '1', value: String(val) });
  const rpmInput = numInput(isEdit ? s.rpm : LIMIT_DEFAULTS.rpm, RPM_MAX);
  const dailyInput = numInput(isEdit ? s.daily_limit : LIMIT_DEFAULTS.dailyLimit, DAILY_MAX);
  const perUserInput = numInput(isEdit ? s.per_user_daily_limit : LIMIT_DEFAULTS.perUserDailyLimit, DAILY_MAX);
  const rpmF = field({ label: '분당 요청 수 (RPM)', control: rpmInput, hint: `1~${RPM_MAX}`, required: true });
  const dailyF = field({ label: '일일 요청 수', control: dailyInput, hint: '1~1,000,000', required: true });
  const perUserF = field({ label: '사용자별 일일 한도', control: perUserInput, hint: '일일 요청 수 이하', required: true });
  const limitBox = h(
    'fieldset',
    { class: 'llm-form__fieldset' },
    h('legend', { class: 'field__label' }, '호출 한도'),
    h('p', { class: 'field__hint' }, 'Google AI Studio에서 이 모델의 무료 한도를 확인해 입력하세요. 한도 적용(대기열·초과 안내)은 에이전트 실행 기능(M3b)부터입니다.'),
    h('div', { class: 'llm-form__grid3' }, rpmF.el, dailyF.el, perUserF.el),
  );

  // ---- API Key (생성 때만) ----
  let keyF = null;
  let keyEl = null;
  if (!isEdit) {
    keyEl = keyInput();
    keyF = field({
      label: 'API Key',
      control: keyEl,
      hint: '저장하면 서버 Vault에 암호화되어 보관되고, 이후에는 끝 4자리(••••abcd)만 보입니다. 브라우저에는 저장되지 않습니다. 채팅·메일에 붙여 넣지 마세요.',
      required: true,
    });
  } else {
    keyF = {
      el: h(
        'div',
        { class: 'field' },
        h('span', { class: 'field__label' }, 'API Key'),
        h('p', { class: 'llm-form__keyinfo' }, h('code', { class: 'key-mask' }, s.key_masked ?? '••••'), ' — 키는 목록의 "키 교체"로만 바꿀 수 있습니다.'),
      ),
      setError() {},
    };
  }

  // ---- 버튼 ----
  const saveBtn = h('button', { class: 'btn btn--primary', type: 'button', onClick: (ev) => onSubmit(ev) }, isEdit ? '변경 저장' : '설정 저장');
  const cancelBtn = h('button', { class: 'btn btn--ghost', type: 'button', onClick: () => onCancel() }, '취소');

  // <form> 이 아니라 div(role=form): 제출 이벤트를 만들지 않는다 (SEC-F-16, C19).
  const form = h(
    'div',
    { class: 'form llm-form', role: 'form', 'aria-labelledby': titleId },
    msg.el,
    nameF.el,
    h('div', { class: 'llm-form__grid2' }, providerF.el, modelF.el),
    stageBox,
    tierSet,
    limitBox,
    keyF.el,
    h('div', { class: 'btn-row' }, saveBtn, cancelBtn),
  );

  const el = h(
    'section',
    { class: 'card llm-form-card', 'aria-labelledby': titleId },
    h('h2', { class: 'section-title llm-form-card__title', id: titleId, tabindex: '-1' }, isEdit ? `설정 수정 — ${s.name ?? ''}` : '새 LLM 설정'),
    form,
  );
  enterToSubmit(form, onSubmit);

  function clearErrors() {
    for (const f of [nameF, modelF, rpmF, dailyF, perUserF]) f.setError();
    for (const st of STAGES) stageInputs[st.key].removeAttribute('aria-invalid');
    modelCustom.removeAttribute('aria-invalid');
    setText(stageErr, '');
    stageErr.hidden = true;
    setText(tierErr, '');
    tierErr.hidden = true;
    if (keyF) keyF.setError();
  }

  function collect() {
    const errors = [];
    const name = nameInput.value.trim();
    if (!name || name.length > NAME_MAX) errors.push(['name', `설정 이름은 1~${NAME_MAX}자로 입력해 주세요`]);
    const model = (modelSelect.value === CUSTOM ? modelCustom.value : modelSelect.value).trim();
    if (!MODEL_RE.test(model)) errors.push(['model', '모델 이름 형식이 올바르지 않습니다 (영문·숫자·점·밑줄·하이픈)']);
    const stageModels = {};
    for (const st of STAGES) {
      const v = stageInputs[st.key].value.trim();
      if (!v) continue;
      if (!MODEL_RE.test(v)) errors.push(['stage', `${st.label}: 모델 이름 형식이 올바르지 않습니다`, st.key]);
      else stageModels[st.key] = v;
    }
    const tier = tierPaid.checked ? 'paid' : tierFree.checked ? 'free' : null;
    if (!tier) errors.push(['tier', '티어를 선택해 주세요']);
    const rpm = intOrNaN(rpmInput.value);
    const dailyLimit = intOrNaN(dailyInput.value);
    const perUserDailyLimit = intOrNaN(perUserInput.value);
    if (!(rpm >= 1 && rpm <= RPM_MAX)) errors.push(['rpm', `1~${RPM_MAX} 사이 정수로 입력해 주세요`]);
    if (!(dailyLimit >= 1 && dailyLimit <= DAILY_MAX)) errors.push(['daily', '1~1,000,000 사이 정수로 입력해 주세요']);
    if (!(perUserDailyLimit >= 1 && perUserDailyLimit <= DAILY_MAX)) errors.push(['perUser', '1 이상 정수로 입력해 주세요']);
    else if (dailyLimit >= 1 && perUserDailyLimit > dailyLimit) errors.push(['perUser', '사용자별 일일 한도는 일일 요청 수 이하여야 합니다']);
    const provider = isEdit ? s.provider : providerSelect.value;
    return { values: { name, provider, model, stageModels, tier, rpm, dailyLimit, perUserDailyLimit }, errors };
  }

  /** 오류 표시 후 첫 오류 칸에 포커스 */
  function showErrors(errors) {
    /** 단순 칸: 종류 → [field, 포커스 대상] */
    const simple = {
      name: [nameF, nameInput],
      limit: [perUserF, perUserInput],
      rpm: [rpmF, rpmInput],
      daily: [dailyF, dailyInput],
      perUser: [perUserF, perUserInput],
      key: [keyF, keyEl],
    };
    let first = null;
    for (const [kind, text, extra] of errors) {
      let target = null;
      if (simple[kind] && simple[kind][1]) {
        simple[kind][0].setError(text);
        target = simple[kind][1];
      } else if (kind === 'model') {
        modelF.setError(text);
        target = modelSelect.value === CUSTOM ? modelCustom : modelSelect;
        if (target === modelCustom) modelCustom.setAttribute('aria-invalid', 'true');
      } else if (kind === 'stage') {
        stageBox.open = true;
        const input = extra ? stageInputs[extra] : stageInputs.analyze;
        input.setAttribute('aria-invalid', 'true');
        setText(stageErr, stageErr.hidden ? text : `${stageErr.textContent} / ${text}`);
        stageErr.hidden = false;
        target = input;
      } else if (kind === 'tier') {
        setText(tierErr, text);
        tierErr.hidden = false;
        target = tierFree;
      }
      if (!first && target) first = target;
    }
    if (first) first.focus();
  }

  /** 서버 오류 토큰 → 칸 */
  const SERVER_FIELD = {
    invalid_name: 'name',
    duplicate_name: 'name',
    invalid_model: 'model',
    invalid_stage_models: 'stage',
    invalid_tier: 'tier',
    invalid_limit: 'limit',
    invalid_api_key_format: 'key',
  };

  let busy = false;
  async function onSubmit(ev) {
    ev.preventDefault();
    if (busy) return;
    msg.clear();
    clearErrors();

    // API Key: 읽는 즉시 칸을 비운다 (성공·실패 모두).
    let apiKey = null;
    let keyWasEntered = false;
    if (!isEdit && keyEl) {
      apiKey = keyEl.value;
      keyEl.value = '';
      keyWasEntered = apiKey.length > 0;
    }

    const { values, errors } = collect();
    if (!isEdit) {
      const kErr = apiKeyError(apiKey);
      if (kErr) errors.push(['key', keyWasEntered ? `${kErr}. 보안을 위해 칸을 비웠으니 다시 입력해 주세요` : kErr]);
      else if (errors.length > 0) errors.push(['key', '보안을 위해 API Key 칸을 비웠습니다. 다른 항목을 고친 뒤 다시 입력해 주세요']);
    }
    if (errors.length > 0) {
      apiKey = null;
      msg.show('err', '입력값을 확인해 주세요');
      showErrors(errors);
      return;
    }

    busy = true;
    const done = setBusy(saveBtn, '저장 중…');
    cancelBtn.disabled = true;
    let res;
    try {
      res = await submit(values, apiKey);
    } finally {
      apiKey = null;
      busy = false;
      done();
      cancelBtn.disabled = false;
    }
    if (!el.isConnected) return;
    if (res.error) {
      const kind = SERVER_FIELD[res.error.code];
      msg.show('err', isEdit || !keyWasEntered ? res.error.message : `${res.error.message} (보안을 위해 API Key 칸을 비웠습니다. 다시 입력해 주세요)`);
      if (kind) showErrors([[kind, res.error.message]]);
      else if (!isEdit && keyEl) keyEl.focus();
      return;
    }
    onDone(res.data);
  }

  return {
    el,
    focus() {
      nameInput.focus();
    },
  };
}

/**
 * API Key 교체 대화상자 (계약 #29). 확인 대화상자(기본 포커스 취소)를 거친 뒤 연다.
 * @param {{ setting: object, submit: (apiKey: string) => Promise<{ data: any, error: { code: string, message: string }|null }> }} opts
 * @returns {Promise<object|null>} 교체된 #26 행, 취소하면 null
 */
export function keyRotateDialog({ setting, submit }) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const titleId = uid('dlg-key-title');
    const msg = messageSlot();
    const input = keyInput();
    const keyF = field({
      label: '새 API Key',
      control: input,
      hint: '저장 후에는 끝 4자리만 보입니다. 브라우저에는 저장되지 않습니다.',
      required: true,
    });
    const okBtn = h('button', { class: 'btn btn--danger', type: 'button', onClick: (ev) => onSubmit(ev) }, '키 교체');
    const cancelBtn = h('button', { class: 'btn btn--ghost', type: 'button' }, '취소');
    let result = null;
    let busy = false;

    // <form> 이 아니라 div: 제출 이벤트를 만들지 않는다 (SEC-F-16, C19).
    const form = h(
      'div',
      { class: 'form', role: 'form', 'aria-labelledby': titleId },
      msg.el,
      keyF.el,
      h('div', { class: 'btn-row dialog__actions' }, cancelBtn, okBtn),
    );
    enterToSubmit(form, onSubmit);
    const dlg = h(
      'dialog',
      { class: 'dialog', 'aria-labelledby': titleId },
      h('h2', { class: 'dialog__title', id: titleId }, 'API Key 교체'),
      h(
        'div',
        { class: 'dialog__body' },
        h('p', {}, h('strong', {}, setting.name ?? '')),
        h('p', {}, '현재 키 ', h('code', { class: 'key-mask' }, setting.key_masked ?? '••••'), ' 를 새 키로 바꿉니다. 이전 키는 되돌릴 수 없고, 마지막 연결 테스트 결과는 초기화됩니다.'),
      ),
      form,
    );

    async function onSubmit(ev) {
      ev.preventDefault();
      if (busy) return;
      msg.clear();
      keyF.setError();
      // 읽는 즉시 칸을 비운다 (성공·실패 모두).
      let apiKey = input.value;
      input.value = '';
      const entered = apiKey.length > 0;
      const err = apiKeyError(apiKey);
      if (err) {
        apiKey = null;
        keyF.setError(entered ? `${err}. 보안을 위해 칸을 비웠으니 다시 입력해 주세요` : err);
        input.focus();
        return;
      }
      busy = true;
      const done = setBusy(okBtn, '교체 중…');
      cancelBtn.disabled = true;
      let res;
      try {
        res = await submit(apiKey);
      } finally {
        apiKey = null;
        busy = false;
        done();
        cancelBtn.disabled = false;
      }
      if (res.error) {
        msg.show('err', `${res.error.message} (보안을 위해 입력칸을 비웠습니다)`);
        if (res.error.code === 'invalid_api_key_format') keyF.setError(res.error.message);
        input.focus();
        return;
      }
      result = res.data;
      dlg.close();
    }

    cancelBtn.addEventListener('click', () => dlg.close());
    dlg.addEventListener('cancel', (ev) => {
      if (busy) ev.preventDefault(); // 저장 중에는 Esc 로 닫지 않는다
    });
    dlg.addEventListener('close', () => {
      input.value = '';
      dlg.remove();
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
      resolve(result);
    });
    document.body.appendChild(dlg);
    dlg.showModal();
    input.focus();
  });
}
