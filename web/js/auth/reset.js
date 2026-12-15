// #/reset — 비밀번호 재설정 · AUTH-03
//   요청 모드: 이메일 입력 → 재설정 메일 (계약 #9)
//   새 비밀번호 모드: 메일 링크로 들어와 PASSWORD_RECOVERY 세션이 있을 때 (계약 #10)
import { h, field, messageSlot, setBusy, authCard, mount, notice } from '../render.js';
import { checkEmail, checkNewPassword, checkPasswordConfirm, PASSWORD_HINT } from './validate.js';

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export function render(container, ctx, isStale) {
  if (ctx.state.recovery) renderNewPassword(container, ctx, isStale);
  else renderRequest(container, ctx, isStale);
}

function renderRequest(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const email = field({
    label: '이메일',
    required: true,
    hint: '가입한 이메일 주소를 입력하세요',
    control: h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email' }),
  });
  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit' }, '재설정 메일 보내기');
  const form = h('form', { class: 'form', novalidate: true, onSubmit }, msg.el, email.el, submit);
  const body = h('div', {}, form);

  async function onSubmit(ev) {
    ev.preventDefault();
    msg.clear();
    const err = checkEmail(email.control.value);
    email.setError(err);
    if (err) {
      email.control.focus();
      return;
    }
    const done = setBusy(submit, '보내는 중…');
    const { error } = await ctx.api.requestPasswordReset(email.control.value.trim());
    if (isStale()) return;
    if (error) {
      done();
      msg.show('err', error.message);
      return;
    }
    // 가입 여부와 관계없이 같은 안내 (계정 존재 여부 노출 방지)
    mount(
      body,
      notice('ok', [
        h('strong', {}, '메일을 보냈습니다.'),
        h(
          'p',
          {},
          '입력한 주소로 가입된 계정이 있으면 비밀번호 재설정 링크가 담긴 메일이 도착합니다. 보안을 위해 링크는 재설정을 요청한 이 브라우저에서 열어 주세요.',
        ),
      ]),
    );
  }

  container.append(
    authCard(
      { title: '비밀번호 재설정', lead: '가입한 이메일로 재설정 링크를 보내 드립니다.' },
      body,
      h('div', { class: 'links' }, h('a', { href: '#/login' }, '로그인 화면으로')),
    ),
  );
}

function renderNewPassword(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const password = field({
    label: '새 비밀번호',
    required: true,
    hint: PASSWORD_HINT,
    control: h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'new-password' }),
  });
  const password2 = field({
    label: '새 비밀번호 확인',
    required: true,
    control: h('input', { class: 'input', type: 'password', name: 'password2', autocomplete: 'new-password' }),
  });
  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit' }, '비밀번호 변경');
  const form = h('form', { class: 'form', novalidate: true, onSubmit }, msg.el, password.el, password2.el, submit);

  async function onSubmit(ev) {
    ev.preventDefault();
    msg.clear();
    const pwErr = checkNewPassword(password.control.value);
    const pw2Err = checkPasswordConfirm(password.control.value, password2.control.value);
    password.setError(pwErr);
    password2.setError(pw2Err);
    if (pwErr || pw2Err) {
      (pwErr ? password.control : password2.control).focus();
      return;
    }
    const done = setBusy(submit, '변경 중…');
    const { error } = await ctx.api.updatePassword(password.control.value);
    if (isStale()) return;
    if (error) {
      done();
      msg.show('err', error.message);
      if (error.code === 'same_password' || error.code === 'weak_password') password.setError(error.message);
      if (error.code === 'session_missing' || error.code === 'session_not_found') {
        // 재설정 세션이 없으면 요청 화면으로 돌려보낸다.
        ctx.endRecovery();
        ctx.setFlash('err', error.message);
        ctx.navigate('/reset', { replace: true });
      }
      return;
    }
    // 계약 #10: 성공 → #/login. 재설정 세션은 닫고 새 비밀번호로 다시 로그인하게 한다.
    await ctx.logout({ type: 'ok', text: '비밀번호를 변경했습니다. 새 비밀번호로 로그인해 주세요.' });
  }

  container.append(
    authCard(
      { title: '새 비밀번호 설정', lead: '사용할 새 비밀번호를 입력하세요.' },
      form,
      h('div', { class: 'links' }, h('button', { class: 'btn btn--ghost', type: 'button', onClick: () => ctx.logout() }, '취소하고 로그인 화면으로')),
    ),
  );
}
