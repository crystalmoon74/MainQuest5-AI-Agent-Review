// #/admin/departments — 관리자: 부서 (§10, ADM-02 / AC-01 회귀). C8: 사용자 화면과 별도 메뉴.
//
// 계약 #63 departments 전체 목록·추가·이름 수정·활성/비활성(관리자 직접 쓰기 RLS, 감사는 서버 트리거 #65),
// #61 profiles 목록(부서별 소속 사용자 수 표시용, 감사 없음 C11).
//
// - 부서는 지우지 않고 비활성으로만 바꾼다(소속 사용자·과거 작업이 참조). 비활성 부서는 가입 드롭다운에서 빠진다.
// - 부서 이름은 관리자 입력이지만 다른 화면(가입·상단바)에도 보이므로 h() 텍스트 노드로만 넣는다(SEC-03).
import { h, mount, field, messageSlot, notice, setBusy, setText } from '../render.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { formatDateTime } from '../format.js';
import { DEPARTMENT_NAME_MAX, charLength } from '../api.js';
import { adminShell, adminHead, handleAdminForbidden } from './nav.js';

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export async function render(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  const [deptRes, usersRes] = await Promise.all([ctx.api.listAllDepartments(), ctx.api.adminListUsers()]);
  if (isStale()) return;
  if (handleAdminForbidden(ctx, deptRes.error) || handleAdminForbidden(ctx, usersRes.error)) return;

  let departments = deptRes.data ?? [];
  let loadError = deptRes.error;
  let users = usersRes.data ?? [];
  const usersError = usersRes.error;
  /** 이름 수정 중인 부서 id */
  let editingId = null;

  // ---- 추가 폼 ----
  const nameInput = h('input', {
    class: 'input',
    type: 'text',
    name: 'department_name',
    maxlength: String(DEPARTMENT_NAME_MAX),
    autocomplete: 'off',
    placeholder: '예: 재무팀',
  });
  const nameField = field({ label: '새 부서 이름', control: nameInput, hint: `1~${DEPARTMENT_NAME_MAX}자. 같은 이름은 만들 수 없습니다.` });
  const addBtn = h('button', { class: 'btn btn--primary', type: 'submit' }, '부서 추가');
  const addForm = h(
    'form',
    { class: 'new-project', novalidate: true, onSubmit: onAdd },
    h('div', { class: 'new-project__field' }, nameField.el),
    h('div', { class: 'new-project__action' }, addBtn),
  );

  function nameError(value) {
    const n = charLength(value.trim());
    if (n === 0) return '부서 이름을 입력해 주세요';
    if (n > DEPARTMENT_NAME_MAX) return `부서 이름은 1~${DEPARTMENT_NAME_MAX}자로 입력해 주세요`;
    return null;
  }

  async function onAdd(ev) {
    ev.preventDefault();
    msg.clear();
    const err = nameError(nameInput.value);
    nameField.setError(err);
    if (err) {
      nameInput.focus();
      return;
    }
    const done = setBusy(addBtn, '추가 중…');
    const res = await ctx.api.createDepartment(nameInput.value);
    if (isStale()) return;
    done();
    if (res.error) {
      if (handleAdminForbidden(ctx, res.error)) return;
      if (res.error.code === 'duplicate_department' || res.error.code === 'invalid_department_name') nameField.setError(res.error.message);
      else msg.show('err', res.error.message);
      nameInput.focus();
      return;
    }
    nameInput.value = '';
    nameField.setError(null);
    msg.show('ok', `"${res.data?.name ?? ''}" 부서를 추가했습니다. 가입 화면의 부서 목록에 바로 보입니다.`);
    await reload();
    nameInput.focus();
  }

  // ---- 목록 ----
  const countEl = h('p', { class: 'project-list__count', role: 'status', 'aria-live': 'polite' });
  const listEl = h('div', { class: 'admin-list' });

  function memberCount(id) {
    return users.filter((u) => u.department_id === id).length;
  }

  function drawList() {
    if (loadError) {
      setText(countEl, '');
      mount(listEl, notice('err', [loadError.message, ' ', h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: () => reload() }, '다시 불러오기')]));
      return;
    }
    const active = departments.filter((d) => d.active).length;
    setText(countEl, `전체 ${departments.length}개 (활성 ${active} · 비활성 ${departments.length - active})`);
    if (departments.length === 0) {
      mount(listEl, h('div', { class: 'empty' }, h('p', { class: 'empty__text' }, '부서가 없습니다. 위에서 부서를 추가해 주세요.')));
      return;
    }
    // 활성 먼저, 그다음 이름순
    const rows = [...departments].sort((a, b) => (a.active === b.active ? a.name.localeCompare(b.name, 'ko') : a.active ? -1 : 1));
    mount(
      listEl,
      usersError ? notice('warn', '소속 사용자 수를 불러오지 못했습니다. 숫자는 "-"로 표시합니다.') : null,
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'admin-table' },
          h('caption', { class: 'visually-hidden' }, '부서 목록'),
          h('thead', {}, h('tr', {}, ['부서 이름', '상태', '소속 사용자', '마지막 변경', '동작'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, rows.map((d) => (d.id === editingId ? editRow(d) : deptRow(d)))),
        ),
      ),
    );
  }

  function deptRow(d) {
    const editBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', dataset: { action: 'edit' }, 'aria-label': `${d.name} 이름 수정` }, '이름 수정');
    editBtn.addEventListener('click', () => {
      msg.clear();
      editingId = d.id;
      drawList();
      const input = listEl.querySelector('input[name="edit_department_name"]');
      if (input) {
        input.focus();
        input.select();
      }
    });
    const toggleBtn = h(
      'button',
      {
        class: `btn btn--ghost btn--sm${d.active ? ' btn--danger-text' : ''}`,
        type: 'button',
        dataset: { action: 'toggle' },
        'aria-label': `${d.name} ${d.active ? '비활성으로 바꾸기' : '다시 활성으로 바꾸기'}`,
      },
      d.active ? '비활성' : '재활성',
    );
    toggleBtn.addEventListener('click', () => onToggle(d, toggleBtn));
    return h(
      'tr',
      { class: d.active ? 'admin-row' : 'admin-row admin-row--inactive', dataset: { id: d.id } },
      h('td', { class: 'admin-cell--strong admin-cell--wrap' }, d.name),
      h('td', {}, d.active ? h('span', { class: 'badge badge--user badge--user-active' }, '활성') : h('span', { class: 'badge badge--user badge--user-suspended' }, '비활성')),
      h('td', {}, usersError ? '-' : `${memberCount(d.id).toLocaleString('ko-KR')}명`),
      h('td', { class: 'admin-cell--nowrap' }, formatDateTime(d.updated_at)),
      h('td', {}, h('div', { class: 'admin-row-actions' }, editBtn, toggleBtn)),
    );
  }

  function editRow(d) {
    const input = h('input', {
      class: 'input input--sm',
      type: 'text',
      name: 'edit_department_name',
      value: d.name,
      maxlength: String(DEPARTMENT_NAME_MAX),
      autocomplete: 'off',
      'aria-label': `${d.name} 새 이름`,
    });
    const errEl = h('p', { class: 'field__error', hidden: true });
    const saveBtn = h('button', { class: 'btn btn--primary btn--sm', type: 'submit' }, '저장');
    const cancelBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '취소');
    const cancel = () => {
      editingId = null;
      drawList();
      focusRow(d.id, 'edit');
    };
    cancelBtn.addEventListener('click', cancel);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') cancel();
    });
    const form = h(
      'form',
      {
        class: 'admin-inline-form',
        novalidate: true,
        onSubmit: async (ev) => {
          ev.preventDefault();
          const err = nameError(input.value);
          if (err) {
            setText(errEl, err);
            errEl.hidden = false;
            input.setAttribute('aria-invalid', 'true');
            input.focus();
            return;
          }
          if (input.value.trim() === d.name) {
            cancel();
            return;
          }
          const done = setBusy(saveBtn, '저장 중…');
          const res = await ctx.api.updateDepartment(d.id, { name: input.value });
          if (isStale()) return;
          done();
          if (res.error) {
            if (handleAdminForbidden(ctx, res.error)) return;
            setText(errEl, res.error.message);
            errEl.hidden = false;
            input.setAttribute('aria-invalid', 'true');
            input.focus();
            return;
          }
          editingId = null;
          msg.show('ok', `부서 이름을 "${d.name}"에서 "${res.data.name}"(으)로 바꿨습니다. 소속 사용자의 부서 표시도 함께 바뀝니다.`);
          await reload({ id: d.id, action: 'edit' });
        },
      },
      input,
      saveBtn,
      cancelBtn,
    );
    return h(
      'tr',
      { class: 'admin-row admin-row--editing', dataset: { id: d.id } },
      h('td', { colspan: '5' }, form, errEl),
    );
  }

  async function onToggle(d, btn) {
    msg.clear();
    const n = memberCount(d.id);
    const ok = await confirmDialog(
      d.active
        ? {
            title: '부서를 비활성으로 바꿀까요?',
            body: [
              h('p', {}, h('strong', {}, d.name), usersError ? '' : ` · 소속 사용자 ${n.toLocaleString('ko-KR')}명`),
              h('p', {}, '비활성 부서는 가입 화면의 부서 드롭다운에서 빠집니다. 이미 소속된 사용자와 작업은 그대로 남습니다.'),
            ],
            confirmText: '비활성',
            danger: true,
          }
        : {
            title: '부서를 다시 활성으로 바꿀까요?',
            body: [h('p', {}, h('strong', {}, d.name)), h('p', {}, '가입 화면의 부서 드롭다운에 다시 보입니다.')],
            confirmText: '재활성',
          },
    );
    if (!ok || isStale()) return;
    const done = setBusy(btn, '처리 중…');
    const res = await ctx.api.updateDepartment(d.id, { active: !d.active });
    if (isStale()) return;
    done();
    if (res.error) {
      if (handleAdminForbidden(ctx, res.error)) return;
      msg.show('err', res.error.message);
      await reload();
      return;
    }
    msg.show('ok', d.active ? `"${d.name}" 부서를 비활성으로 바꿨습니다. 가입 드롭다운에서 빠집니다.` : `"${d.name}" 부서를 다시 활성으로 바꿨습니다.`);
    await reload({ id: d.id, action: 'toggle' });
  }

  function focusRow(id, action) {
    const row = [...listEl.querySelectorAll('tr.admin-row')].find((tr) => tr.dataset.id === id);
    const btn = row?.querySelector(`[data-action="${action}"]`);
    if (btn) btn.focus();
  }

  async function reload(focus = null) {
    const [res, ures] = await Promise.all([ctx.api.listAllDepartments(), ctx.api.adminListUsers()]);
    if (isStale()) return;
    if (handleAdminForbidden(ctx, res.error)) return;
    loadError = res.error;
    if (!res.error) departments = res.data;
    if (!ures.error) users = ures.data;
    drawList();
    if (focus) focusRow(focus.id, focus.action);
  }

  drawList();
  container.append(
    adminShell(
      ctx,
      '/admin/departments',
      h(
        'section',
        { class: 'card' },
        adminHead('부서', '가입 화면의 부서 목록을 관리합니다. 부서는 지우지 않고 비활성으로 바꿉니다. 모든 변경은 감사 로그에 기록됩니다.'),
        msg.el,
        addForm,
      ),
      h(
        'section',
        { class: 'card card--list', 'aria-labelledby': 'admin-dept-title' },
        h('div', { class: 'project-list__head' }, h('h2', { class: 'section-title', id: 'admin-dept-title' }, '부서 목록')),
        countEl,
        listEl,
      ),
    ),
  );
}
