// 관리자 공용 하위 메뉴 (§10 관리자 화면). M3a "LLM 설정" + M4 사용자·부서·작업 열람·운영.
// 라우트는 router.js ADMIN_ROUTES, 화면 모듈은 main.js ADMIN_VIEWS 에 같이 등록한다.
// M4 화면 공통 틀(adminShell)과 권한 거부 처리(handleAdminForbidden)도 여기 둔다(llm.js 는 자기 틀을 그대로 쓴다).
// 메뉴 노출은 편의 기능이다. 관리자 권한은 서버 RPC(is_admin)가 강제한다.
import { h } from '../render.js';
import { createTopbar } from '../components/topbar.js';

/** @type {ReadonlyArray<{ path: string, label: string, desc: string }>} */
export const ADMIN_NAV = Object.freeze([
  { path: '/admin/users', label: '사용자', desc: '가입 승인·정지·역할 변경' },
  { path: '/admin/departments', label: '부서', desc: '부서 추가·이름 수정·비활성' },
  { path: '/admin/projects', label: '작업 열람', desc: '사용자·부서별 작업 열람·CSV' },
  { path: '/admin/ops', label: '운영', desc: '실행 성공률·오류·토큰·감사 로그' },
  { path: '/admin/llm', label: 'LLM 설정', desc: 'Provider·모델·API Key·호출 한도' },
]);

/**
 * @param {string} activePath 현재 경로 (예: '/admin/llm')
 * @returns {HTMLElement}
 */
export function createAdminNav(activePath) {
  return h(
    'nav',
    { class: 'admin-nav', 'aria-label': '관리자 메뉴' },
    h('p', { class: 'admin-nav__heading' }, '관리자'),
    h(
      'ul',
      { class: 'admin-nav__list' },
      ADMIN_NAV.map((item) =>
        h(
          'li',
          {},
          h(
            'a',
            {
              class: 'admin-nav__link',
              href: `#${item.path}`,
              'aria-current': item.path === activePath ? 'page' : null,
            },
            h('span', { class: 'admin-nav__label' }, item.label),
            h('span', { class: 'admin-nav__desc' }, item.desc),
          ),
        ),
      ),
    ),
    h('a', { class: 'admin-nav__back', href: '#/projects' }, '← 내 작업으로'),
  );
}

/** 프로필이 관리자 화면을 열 수 있는지 (화면 분기용 보조 검사, 최종 판정은 서버) */
export function isAdminProfile(profile) {
  return !!profile && profile.role === 'admin' && profile.status === 'active';
}

/**
 * M4 관리자 화면 공통 틀: 건너뛰기 링크 · 상단바 · 좌측 관리자 메뉴 · 본문.
 * @param {object} ctx main.js 컨텍스트
 * @param {string} activePath 메뉴에서 강조할 경로 (예: '/admin/users')
 * @param {...any} main 본문(main) 안에 넣을 노드
 * @returns {HTMLElement}
 */
export function adminShell(ctx, activePath, ...main) {
  return h(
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
      h('aside', { class: 'admin__side' }, createAdminNav(activePath)),
      h('main', { class: 'admin__main admin__main--wide', id: 'admin-main' }, ...main),
    ),
  );
}

function skipToMain(ev) {
  ev.preventDefault();
  const heading = document.querySelector('#admin-main h1');
  if (heading) heading.focus();
}

/**
 * 서버가 forbidden(42501)을 돌려주면 작업 목록으로 보낸다(화면 가드는 보조, 서버가 최종). 처리했으면 true.
 * @param {object} ctx
 * @param {{ code?: string }|null} error
 */
export function handleAdminForbidden(ctx, error) {
  if (error?.code !== 'forbidden') return false;
  ctx.setFlash('err', '관리자만 볼 수 있습니다');
  ctx.navigate('/projects', { replace: true });
  return true;
}

/** 관리자 화면 머리: eyebrow · h1(포커스 대상) · 설명 */
export function adminHead(title, lead, action = null) {
  return h(
    'div',
    { class: 'admin-head' },
    h(
      'div',
      { class: 'admin-head__text' },
      h('p', { class: 'step-card__eyebrow' }, '관리자'),
      h('h1', { class: 'card__title', tabindex: '-1' }, title),
      lead ? h('p', { class: 'card__lead' }, lead) : null,
    ),
    action ? h('div', { class: 'admin-head__action' }, action) : null,
  );
}

/** 사용자 상태 → 표시 이름 */
export const USER_STATUS_LABELS = Object.freeze({ pending: '승인 대기', active: '활성', suspended: '정지' });
/** 역할 → 표시 이름 */
export const ROLE_LABELS = Object.freeze({ user: '일반 사용자', admin: '관리자' });
