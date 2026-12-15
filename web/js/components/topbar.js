// 로그인 후 공통 상단바: 브랜드 · (가운데 슬롯) · [관리자] · 사용자 이름·부서 · 로그아웃
// "관리자" 링크는 role=admin AND status=active 일 때만 보인다(편의 기능, 권한은 서버가 강제). 대상은 router.js ADMIN_HOME(M4: #/admin/users).
import { h } from '../render.js';
import { isAdminProfile } from '../admin/nav.js';
import { ADMIN_HOME } from '../router.js';

/**
 * @param {object} ctx main.js 컨텍스트
 * @param {{ middle?: Node|Node[]|null, extra?: Node|Node[]|null, adminActive?: boolean }} [slots]
 */
export function createTopbar(ctx, { middle = null, extra = null, adminActive = false } = {}) {
  const profile = ctx.state.profile ?? {};
  const adminLink = isAdminProfile(profile)
    ? h(
        'a',
        {
          class: adminActive ? 'btn btn--ghost btn--sm topbar__admin topbar__admin--active' : 'btn btn--ghost btn--sm topbar__admin',
          href: `#${ADMIN_HOME}`,
          'aria-current': adminActive ? 'page' : null,
        },
        '관리자',
      )
    : null;
  return h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'topbar__left' },
      h('a', { class: 'brand brand--link', href: '#/projects' }, h('span', { class: 'brand__dot', 'aria-hidden': 'true' }), 'AI Agent 전환 검토'),
      middle,
    ),
    h(
      'div',
      { class: 'topbar__user' },
      extra,
      adminLink,
      h('span', {}, profile.name || ''),
      profile.department?.name ? h('span', { class: 'badge' }, profile.department.name) : null,
      h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => ctx.logout() }, '로그아웃'),
    ),
  );
}
