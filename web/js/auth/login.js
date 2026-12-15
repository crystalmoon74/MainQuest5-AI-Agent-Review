// #/login — 로그인 (계약 #4, 로그인 성공 시 api.signIn 이 #7 record_login 호출)
import { h, field, messageSlot, setBusy, authCard } from '../render.js';
import { checkEmail } from './validate.js';

/**
 * @param {HTMLElement} container
 * @param {object} ctx main.js 컨텍스트
 */
export function render(container, ctx) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const email = field({
    label: '이메일',
    required: true,
    control: h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email' }),
  });
  const password = field({
    label: '비밀번호',
    required: true,
    control: h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'current-password' }),
  });
  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit' }, '로그인');

  const form = h('form', { class: 'form', novalidate: true, onSubmit: onSubmit }, msg.el, email.el, password.el, submit);

  async function onSubmit(ev) {
    ev.preventDefault();
    msg.clear();
    const emailErr = checkEmail(email.control.value);
    const pwErr = password.control.value ? null : '비밀번호를 입력해 주세요';
    email.setError(emailErr);
    password.setError(pwErr);
    if (emailErr || pwErr) {
      (emailErr ? email.control : password.control).focus();
      return;
    }

    const done = setBusy(submit, '로그인 중…');
    const { data, error } = await ctx.api.signIn({
      email: email.control.value.trim(),
      password: password.control.value,
    });
    if (error) {
      done();
      msg.show('err', error.message);
      password.control.value = '';
      password.control.focus();
      return;
    }
    // 프로필 status 에 따라 main.js 가 #/pending 또는 #/projects 로 보낸다.
    ctx.afterSignIn(data.session);
  }

  container.append(
    authCard(
      { title: '로그인', lead: '사내 계정으로 로그인하세요. 가입 후 관리자 승인이 있어야 이용할 수 있습니다.' },
      form,
      h(
        'div',
        { class: 'links' },
        h('a', { href: '#/signup' }, '회원가입'),
        h('a', { href: '#/reset' }, '비밀번호를 잊으셨나요?'),
      ),
    ),
  );
}
