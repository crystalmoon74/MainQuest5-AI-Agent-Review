// #/signup — 회원가입 (계약 #1 부서 목록, #2 가입) · AUTH-01, AUTH-05 / AC-01
//
// 화면 검증은 1차 안내다. 부서·이름·동의가 빠진 가입은 서버 handle_new_user() 트리거가 거부한다(우회 차단).
import { h, field, messageSlot, setBusy, authCard, mount, notice, setText, uid } from '../render.js';
import { checkEmail, checkNewPassword, checkPasswordConfirm, PASSWORD_HINT, NAME_MAX } from './validate.js';

// 동의 고지 문구 — 초안 (작업표 C5). 사내 법무·개인정보 담당 검토 문구를 받으면 이 상수만 교체한다.
const CONSENT_TITLE = '개인정보 수집·이용 및 작업 내용 열람 고지';
const CONSENT_ITEMS = [
  ['수집 항목', '이메일, 이름, 소속 부서, 서비스에서 작성한 작업 내용(업무 설명, 업로드 문서에서 추출한 텍스트, 분석·판정 결과, PRD), 로그인 기록'],
  ['이용 목적', '사내 사용자 확인과 가입 승인, AI Agent 전환 검토 서비스 제공, 보안 감사와 서비스 운영 개선'],
  [
    '보관 기간',
    '계정 정보와 작업 내용은 회원 탈퇴 또는 계정 삭제 시까지 보관한 뒤 삭제합니다. 업로드한 원본 파일은 30일 후 자동 삭제하고 추출한 텍스트만 보관합니다. 감사 기록은 사내 보안 정책이 정한 기간 동안 보관합니다.',
  ],
  ['관리자 열람', '서비스 관리자는 운영·품질 관리·보안 점검을 위해 사용자가 작성한 작업 내용을 열람할 수 있습니다. 관리자의 열람은 감사 기록으로 남습니다.'],
  [
    '외부 AI 처리',
    '작업 내용은 개인정보를 가린(마스킹) 뒤 외부 AI 모델로 보내 분석합니다. 무료 이용 조건에서는 입력 내용이 AI 서비스 제공자의 모델 개선에 쓰일 수 있으므로 기밀 정보는 입력하지 마십시오.',
  ],
];
const CONSENT_REFUSAL = '동의를 거부할 수 있으나, 거부하면 서비스에 가입하고 이용할 수 없습니다.';
const CONSENT_LABEL = '위 내용을 읽었으며, 개인정보 수집·이용과 관리자의 작업 내용 열람에 동의합니다. (필수)';

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export function render(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  // ---- 필드 ----
  const email = field({
    label: '이메일',
    required: true,
    hint: '사내 이메일 주소를 입력하세요',
    control: h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'email', inputmode: 'email' }),
  });
  const password = field({
    label: '비밀번호',
    required: true,
    hint: PASSWORD_HINT,
    control: h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'new-password' }),
  });
  const password2 = field({
    label: '비밀번호 확인',
    required: true,
    control: h('input', { class: 'input', type: 'password', name: 'password2', autocomplete: 'new-password' }),
  });
  const name = field({
    label: '이름',
    required: true,
    control: h('input', { class: 'input', type: 'text', name: 'name', autocomplete: 'name', maxlength: String(NAME_MAX) }),
  });

  const deptSelect = h('select', { class: 'select', name: 'department', disabled: true });
  const department = field({ label: '부서', required: true, hint: '목록에 소속 부서가 없으면 관리자에게 문의하세요', control: deptSelect });
  const deptStatus = h('div', { class: 'dept-status' });
  let departments = [];

  // ---- 동의 ----
  const consentBoxId = uid('consent');
  const consentBox = h(
    'section',
    { class: 'consent-box', id: consentBoxId, tabindex: '0', 'aria-label': CONSENT_TITLE },
    h('h3', {}, CONSENT_TITLE),
    h(
      'ol',
      {},
      CONSENT_ITEMS.map(([title, body]) => h('li', {}, h('strong', {}, title), ': ', body)),
    ),
    h('p', {}, CONSENT_REFUSAL),
  );
  const consentInput = h('input', { type: 'checkbox', name: 'consent', 'aria-describedby': consentBoxId, 'aria-required': 'true' });
  const consentLabel = h('label', { class: 'checkbox' }, consentInput, h('span', {}, CONSENT_LABEL));
  const consentErr = h('div', { class: 'field__error', hidden: true, role: 'alert' });

  function setConsentError(text) {
    setText(consentErr, text || '');
    consentErr.hidden = !text;
    if (text) consentLabel.setAttribute('aria-invalid', 'true');
    else consentLabel.removeAttribute('aria-invalid');
  }

  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit', disabled: true }, '가입 신청');

  const form = h(
    'form',
    { class: 'form', novalidate: true, onSubmit },
    msg.el,
    email.el,
    password.el,
    password2.el,
    name.el,
    department.el,
    deptStatus,
    h('div', { class: 'field' }, consentBox, consentLabel, consentErr),
    submit,
  );

  const body = h('div', {}, form);

  // ---- 부서 목록 (계약 #1) ----
  async function loadDepartments() {
    deptSelect.disabled = true;
    submit.disabled = true;
    mount(deptSelect, h('option', { value: '' }, '불러오는 중…'));
    mount(deptStatus);

    const { data, error } = await ctx.api.listDepartments();
    if (isStale()) return;

    if (error) {
      mount(deptSelect, h('option', { value: '' }, '부서 목록 없음'));
      mount(
        deptStatus,
        notice('err', [
          error.message,
          ' ',
          h('button', { class: 'btn btn--ghost', type: 'button', onClick: loadDepartments }, '다시 불러오기'),
        ]),
      );
      return;
    }
    departments = data;
    if (departments.length === 0) {
      mount(deptSelect, h('option', { value: '' }, '등록된 부서 없음'));
      mount(deptStatus, notice('warn', '선택할 수 있는 부서가 없습니다. 관리자에게 문의하세요.'));
      return;
    }
    mount(
      deptSelect,
      h('option', { value: '' }, '부서를 선택하세요'),
      departments.map((d) => h('option', { value: d.id }, d.name)),
    );
    deptSelect.disabled = false;
    submit.disabled = false;
  }

  // ---- 제출 ----
  async function onSubmit(ev) {
    ev.preventDefault();
    msg.clear();

    const values = {
      email: email.control.value.trim(),
      password: password.control.value,
      password2: password2.control.value,
      name: name.control.value.trim(),
      departmentId: deptSelect.value,
      consent: consentInput.checked,
    };

    const errors = [
      [email, checkEmail(values.email)],
      [password, checkNewPassword(values.password)],
      [password2, checkPasswordConfirm(values.password, values.password2)],
      [name, !values.name ? '이름을 입력해 주세요' : values.name.length > NAME_MAX ? `이름은 ${NAME_MAX}자 이하로 입력해 주세요` : null],
      [department, !values.departmentId || !departments.some((d) => d.id === values.departmentId) ? '부서를 선택해 주세요' : null],
    ];
    let firstInvalid = null;
    const summary = [];
    for (const [f, err] of errors) {
      f.setError(err);
      if (err) {
        summary.push(err);
        firstInvalid ??= f.control;
      }
    }
    const consentErrText = values.consent ? null : '개인정보 수집·이용 및 관리자 열람 고지에 동의해야 가입할 수 있습니다';
    setConsentError(consentErrText);
    if (consentErrText) {
      summary.push(consentErrText);
      firstInvalid ??= consentInput;
    }

    if (summary.length > 0) {
      msg.show('err', ['입력 내용을 확인해 주세요.', h('ul', {}, summary.map((s) => h('li', {}, s)))]);
      firstInvalid.focus();
      return;
    }

    const done = setBusy(submit, '가입 신청 중…');
    const { data, error } = await ctx.api.signUp({
      email: values.email,
      password: values.password,
      name: values.name,
      departmentId: values.departmentId,
    });
    if (isStale()) return;
    if (error) {
      done();
      msg.show('err', error.message);
      if (error.code === 'user_already_exists' || error.code === 'email_exists') email.setError(error.message);
      if (error.code === 'weak_password') password.setError(error.message);
      return;
    }

    if (data.session) {
      // Confirm email 끔: 바로 세션이 생기고, 프로필이 pending 이므로 #/pending 으로 간다 (AC-02).
      ctx.afterSignIn(data.session);
      return;
    }

    // Confirm email 켬: 세션 없음 → 메일 확인 안내 (계약 #2)
    mount(
      body,
      notice('ok', [
        h('strong', {}, '가입 신청이 접수되었습니다.'),
        h('p', {}, '입력한 주소로 보낸 확인 메일의 링크를 열어 이메일 인증을 마친 뒤 로그인해 주세요. 로그인 후에는 관리자 승인이 끝날 때까지 승인 대기 상태로 표시됩니다.'),
      ]),
      h('div', { class: 'links' }, h('a', { href: '#/login' }, '로그인 화면으로')),
    );
  }

  container.append(
    authCard(
      { title: '회원가입', lead: '가입 신청 후 관리자가 승인하면 서비스를 이용할 수 있습니다.', wide: true },
      body,
      h('div', { class: 'links' }, h('span', {}, '이미 계정이 있나요? ', h('a', { href: '#/login' }, '로그인'))),
    ),
  );

  loadDepartments();
}
