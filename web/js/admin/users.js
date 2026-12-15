// #/admin/users — 관리자: 사용자 (§10, ADM-01, AUTH-02 / AC-01·02 회귀). 관리자 첫 화면(ADMIN_HOME, C10).
//
// 계약 #61 profiles 목록(관리자 직접 select, 감사 없음 C11), #62 admin_update_profile(승인·정지·재활성·역할 변경),
// #63 departments 목록(필터용). 상태·역할 변경 감사는 서버 트리거(#64)가 남긴다 — 화면은 audit_logs 에 쓰지 않는다.
//
// - 승인 대기를 맨 위에 둔다. 필터(상태·부서·검색)는 받은 목록을 화면에서 거른다(서버 호출 없음).
// - 행 동작은 모두 확인 대화상자(기본 포커스 취소)를 거친다. 본인 행은 동작 버튼을 비활성으로 두고 이유를 보인다.
//   본인 행 비활성은 편의다 — 서버가 cannot_change_own_role·cannot_change_own_status 로 최종 거부한다.
// - 이름·이메일·부서명은 사용자 입력이다. 모두 h() 텍스트 노드로 넣는다(SEC-03).
import { h, mount, messageSlot, notice, setBusy, setText } from '../render.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { formatDateTime } from '../format.js';
import { adminShell, adminHead, handleAdminForbidden, USER_STATUS_LABELS, ROLE_LABELS } from './nav.js';

const STATUS_ORDER = { pending: 0, active: 1, suspended: 2 };

/** 화면 필터 상태 (메모리에만, 새로고침하면 초기화) */
const filters = { status: '', departmentId: '', q: '' };

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export async function render(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const [usersRes, deptRes] = await Promise.all([ctx.api.adminListUsers(), ctx.api.listAllDepartments()]);
  if (isStale()) return;
  if (handleAdminForbidden(ctx, usersRes.error) || handleAdminForbidden(ctx, deptRes.error)) return;

  let users = usersRes.data ?? [];
  let loadError = usersRes.error;
  const departments = deptRes.data ?? [];
  const myId = ctx.state.session?.user?.id ?? ctx.state.profile?.user_id ?? null;

  // ---- 필터 ----
  const statusSel = h(
    'select',
    { class: 'select', name: 'status', 'aria-label': '상태로 거르기' },
    h('option', { value: '' }, '모든 상태'),
    Object.entries(USER_STATUS_LABELS).map(([v, label]) => h('option', { value: v }, label)),
  );
  const deptSel = h(
    'select',
    { class: 'select', name: 'department', 'aria-label': '부서로 거르기' },
    h('option', { value: '' }, '모든 부서'),
    departments.map((d) => h('option', { value: d.id }, d.active ? d.name : `${d.name} (비활성)`)),
  );
  const searchInput = h('input', {
    class: 'input',
    type: 'search',
    name: 'q',
    autocomplete: 'off',
    placeholder: '이름·이메일 검색',
    'aria-label': '이름 또는 이메일 검색',
    maxlength: '100',
  });
  statusSel.value = filters.status;
  deptSel.value = departments.some((d) => d.id === filters.departmentId) ? filters.departmentId : '';
  searchInput.value = filters.q;
  for (const [el, key] of [
    [statusSel, 'status'],
    [deptSel, 'departmentId'],
  ]) {
    el.addEventListener('change', () => {
      filters[key] = el.value;
      drawList();
    });
  }
  searchInput.addEventListener('input', () => {
    filters.q = searchInput.value;
    drawList();
  });

  const pendingEl = h('div', { class: 'admin-pending' });
  const countEl = h('p', { class: 'project-list__count', role: 'status', 'aria-live': 'polite' });
  const listEl = h('div', { class: 'admin-list' });

  function sorted(list) {
    return [...list].sort((a, b) => {
      const sa = STATUS_ORDER[a.status] ?? 9;
      const sb = STATUS_ORDER[b.status] ?? 9;
      if (sa !== sb) return sa - sb;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });
  }

  function filtered() {
    const q = filters.q.trim().toLowerCase();
    return sorted(users).filter(
      (u) =>
        (!filters.status || u.status === filters.status) &&
        (!filters.departmentId || u.department_id === filters.departmentId) &&
        (!q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)),
    );
  }

  function drawPending() {
    const n = users.filter((u) => u.status === 'pending').length;
    if (loadError || n === 0) {
      pendingEl.replaceChildren();
      return;
    }
    const showBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '승인 대기만 보기');
    showBtn.addEventListener('click', () => {
      filters.status = 'pending';
      statusSel.value = 'pending';
      drawList();
      statusSel.focus();
    });
    mount(pendingEl, notice('warn', [h('strong', {}, `승인 대기 ${n}명`), ' — 가입 정보를 확인한 뒤 승인해 주세요. 승인 전에는 서비스를 쓸 수 없습니다. ', showBtn]));
  }

  function drawList() {
    drawPending();
    if (loadError) {
      setText(countEl, '');
      mount(listEl, notice('err', [loadError.message, ' ', h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => reload() }, '다시 불러오기')]));
      return;
    }
    const shown = filtered();
    setText(countEl, shown.length === users.length ? `전체 ${users.length}명` : `${shown.length}명 / 전체 ${users.length}명`);
    if (shown.length === 0) {
      mount(listEl, h('div', { class: 'empty' }, h('p', { class: 'empty__text' }, users.length === 0 ? '사용자가 없습니다.' : '조건에 맞는 사용자가 없습니다.')));
      return;
    }
    mount(
      listEl,
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'admin-table' },
          h('caption', { class: 'visually-hidden' }, '사용자 목록 (승인 대기 먼저)'),
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['부서', '이름', '이메일', '상태', '역할', '가입일', '동작'].map((t) => h('th', { scope: 'col' }, t)),
            ),
          ),
          h('tbody', {}, shown.map(userRow)),
        ),
      ),
    );
  }

  function statusPill(status) {
    const known = Object.prototype.hasOwnProperty.call(USER_STATUS_LABELS, status);
    return h('span', { class: `badge badge--user badge--user-${known ? status : 'unknown'}` }, known ? USER_STATUS_LABELS[status] : '알 수 없음');
  }

  function rowButton(label, onClick, { danger = false, user } = {}) {
    const btn = h(
      'button',
      { class: `btn btn--ghost btn--sm${danger ? ' btn--danger-text' : ''}`, type: 'button', 'aria-label': `${user.name} ${label}` },
      label,
    );
    btn.addEventListener('click', () => onClick(btn));
    return btn;
  }

  function userRow(u) {
    const isSelf = myId !== null && u.user_id === myId;
    let actions;
    if (isSelf) {
      actions = h('span', { class: 'admin-self-note' }, '본인 계정은 상태·역할을 바꿀 수 없습니다');
    } else {
      const btns = [];
      if (u.status === 'pending') {
        btns.push(rowButton('승인', (b) => change(u, { status: 'active' }, b), { user: u }));
        btns.push(rowButton('정지', (b) => change(u, { status: 'suspended' }, b), { danger: true, user: u }));
      } else if (u.status === 'active') {
        btns.push(rowButton('정지', (b) => change(u, { status: 'suspended' }, b), { danger: true, user: u }));
      } else if (u.status === 'suspended') {
        btns.push(rowButton('재활성', (b) => change(u, { status: 'active' }, b), { user: u }));
      }
      if (u.role === 'admin') btns.push(rowButton('일반 사용자로 변경', (b) => change(u, { role: 'user' }, b), { user: u }));
      else if (u.role === 'user') btns.push(rowButton('관리자로 지정', (b) => change(u, { role: 'admin' }, b), { danger: true, user: u }));
      actions = h('div', { class: 'admin-row-actions' }, btns);
    }
    return h(
      'tr',
      { class: u.status === 'pending' ? 'admin-row admin-row--pending' : 'admin-row', dataset: { id: u.user_id } },
      h('td', {}, u.department_name || '-'),
      h('td', { class: 'admin-cell--strong' }, u.name || '-', isSelf ? h('span', { class: 'badge badge--muted admin-self-badge' }, '나') : null),
      h('td', { class: 'admin-cell--wrap' }, u.email || '-'),
      h('td', {}, statusPill(u.status)),
      h('td', {}, u.role === 'admin' ? h('span', { class: 'badge badge--active' }, ROLE_LABELS.admin) : ROLE_LABELS[u.role] ?? (u.role || '-')),
      h('td', { class: 'admin-cell--nowrap' }, formatDateTime(u.created_at)),
      h('td', {}, actions),
    );
  }

  /** 확인 대화상자 문구 */
  function describe(u, change) {
    const who = h('p', {}, h('strong', {}, u.name || '(이름 없음)'), ` · ${u.email}${u.department_name ? ` · ${u.department_name}` : ''}`);
    if (change.status === 'active' && u.status === 'pending') {
      return { title: '가입을 승인할까요?', body: [who, h('p', {}, '승인하면 이 사용자가 바로 로그인해 작업을 만들 수 있습니다.')], confirmText: '승인', danger: false };
    }
    if (change.status === 'active') {
      return { title: '계정을 다시 활성으로 바꿀까요?', body: [who, h('p', {}, '다시 활성으로 바꾸면 이 사용자가 서비스를 다시 쓸 수 있습니다.')], confirmText: '재활성', danger: false };
    }
    if (change.status === 'suspended') {
      return {
        title: '계정을 정지할까요?',
        body: [who, h('p', {}, '정지하면 이 사용자는 로그인해도 작업 목록·실행을 쓸 수 없습니다. 작업 데이터는 지우지 않습니다.')],
        confirmText: '정지',
        danger: true,
      };
    }
    if (change.role === 'admin') {
      return {
        title: '관리자로 지정할까요?',
        body: [
          who,
          h('p', {}, '관리자는 모든 사용자의 작업을 열람하고, 사용자 승인·정지와 LLM 설정을 바꿀 수 있습니다.'),
          h('p', { class: 'dialog__warn' }, '꼭 필요한 사람에게만 지정해 주세요. 이 변경은 감사 로그에 남습니다.'),
        ],
        confirmText: '관리자로 지정',
        danger: true,
      };
    }
    return { title: '일반 사용자로 바꿀까요?', body: [who, h('p', {}, '관리자 메뉴를 더 이상 쓸 수 없게 됩니다.')], confirmText: '일반 사용자로 변경', danger: false };
  }

  async function change(u, patch, btn) {
    msg.clear();
    const d = describe(u, patch);
    const ok = await confirmDialog(d);
    if (!ok || isStale()) return;
    const done = setBusy(btn, '처리 중…');
    const res = await ctx.api.adminUpdateProfile({ userId: u.user_id, status: patch.status ?? null, role: patch.role ?? null });
    if (isStale()) return;
    done();
    if (res.error) {
      if (handleAdminForbidden(ctx, res.error)) return;
      msg.show('err', res.error.message);
      await reload(u.user_id);
      return;
    }
    const what = patch.role
      ? `역할을 "${ROLE_LABELS[patch.role]}"(으)로 바꿨습니다`
      : u.status === 'pending' && patch.status === 'active'
        ? '가입을 승인했습니다'
        : `상태를 "${USER_STATUS_LABELS[patch.status]}"(으)로 바꿨습니다`;
    msg.show('ok', `${u.name || u.email}: ${what}.`);
    await reload(u.user_id);
  }

  async function reload(focusId = null) {
    const res = await ctx.api.adminListUsers();
    if (isStale()) return;
    if (handleAdminForbidden(ctx, res.error)) return;
    loadError = res.error;
    if (!res.error) users = res.data;
    drawList();
    if (focusId) {
      const row = [...listEl.querySelectorAll('tr.admin-row')].find((tr) => tr.dataset.id === focusId);
      const target = row?.querySelector('button:not([disabled])');
      if (target) target.focus();
    }
  }

  drawList();
  container.append(
    adminShell(
      ctx,
      '/admin/users',
      h(
        'section',
        { class: 'card' },
        adminHead('사용자', '가입한 사용자를 승인하고, 계정을 정지·재활성하거나 역할을 바꿉니다. 모든 변경은 감사 로그에 기록됩니다.'),
        msg.el,
        pendingEl,
      ),
      h(
        'section',
        { class: 'card card--list', 'aria-labelledby': 'admin-users-title' },
        h('div', { class: 'project-list__head' }, h('h2', { class: 'section-title', id: 'admin-users-title' }, '사용자 목록')),
        h(
          'div',
          { class: 'admin-filters', role: 'search', 'aria-label': '사용자 거르기' },
          h('div', { class: 'admin-filters__item' }, statusSel),
          h('div', { class: 'admin-filters__item' }, deptSel),
          h('div', { class: 'admin-filters__item admin-filters__item--grow' }, searchInput),
        ),
        countEl,
        listEl,
      ),
    ),
  );
}
