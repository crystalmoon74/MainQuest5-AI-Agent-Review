// #/pending — 승인 대기(pending) / 이용 정지(suspended) 화면 · AUTH-02 / AC-02
// 이 화면은 안내일 뿐이다. pending·suspended 사용자의 업무 데이터 접근은 서버 RLS 가 거부한다.
import { h, messageSlot, setBusy, authCard } from '../render.js';

const COPY = {
  pending: {
    icon: '…',
    iconClass: 'status-icon status-icon--pending',
    title: '승인 대기 중입니다',
    lead: '가입 신청이 접수되었습니다. 관리자가 승인하면 서비스를 이용할 수 있습니다. 승인이 늦어지면 관리자에게 문의해 주세요.',
  },
  suspended: {
    icon: '!',
    iconClass: 'status-icon status-icon--blocked',
    title: '이용이 정지된 계정입니다',
    lead: '이 계정은 현재 서비스를 이용할 수 없습니다. 자세한 내용은 관리자에게 문의해 주세요.',
  },
};

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export function render(container, ctx, isStale) {
  const profile = ctx.state.profile ?? {};
  const copy = profile.status === 'suspended' ? COPY.suspended : COPY.pending;
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const meta = h(
    'dl',
    { class: 'meta-list' },
    h('dt', {}, '이름'),
    h('dd', {}, profile.name || '-'),
    h('dt', {}, '이메일'),
    h('dd', {}, profile.email || ctx.state.session?.user?.email || '-'),
    h('dt', {}, '부서'),
    h('dd', {}, profile.department?.name || '-'),
  );

  const recheck = h('button', { class: 'btn btn--primary', type: 'button', onClick: onRecheck }, '승인 상태 다시 확인');
  const logout = h('button', { class: 'btn btn--ghost', type: 'button', onClick: () => ctx.logout() }, '로그아웃');

  async function onRecheck() {
    msg.clear();
    const done = setBusy(recheck, '확인 중…');
    const { data, error } = await ctx.reloadProfile();
    if (isStale()) return;
    done();
    if (error) {
      msg.show('err', error.message);
      return;
    }
    if (data.status === 'active') {
      ctx.navigate('/projects', { replace: true });
      return;
    }
    // 상태가 바뀌었으면(pending ↔ suspended) 화면을 다시 그린다.
    if (data.status !== profile.status) {
      ctx.navigate('/pending', { replace: true });
      return;
    }
    msg.show('info', data.status === 'suspended' ? '아직 이용 정지 상태입니다.' : '아직 승인되지 않았습니다. 승인 후 다시 확인해 주세요.');
  }

  container.append(
    authCard(
      { title: copy.title },
      h('div', { class: copy.iconClass, 'aria-hidden': 'true' }, copy.icon),
      h('p', { class: 'card__lead' }, copy.lead),
      msg.el,
      meta,
      h('div', { class: 'btn-row' }, profile.status === 'suspended' ? null : recheck, logout),
    ),
  );
}
