// #/projects — 내 작업 목록 (WS-01, WS-04 / AC-07)
//
// 계약 #14 목록, #15 생성, #17 소프트 삭제, #18 복제.
// 검색은 화면에서 업무명 부분 일치로 거른다(서버 호출 없음).
// active 사용자만 이 화면에 온다(main.js 분기). 데이터 권한은 서버 RLS 가 강제한다.
import { h, mount, field, messageSlot, notice, setBusy, setText } from '../render.js';
import { projectPath } from '../router.js';
import { LIMITS } from '../api.js';
import { statusBadge, gradeBadge } from '../components/status-badge.js';
import { createTopbar } from '../components/topbar.js';
import { confirmDialog } from '../components/confirm-dialog.js';
import { formatDateTime } from '../format.js';

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export async function render(container, ctx, isStale) {
  const msg = messageSlot();
  const flash = ctx.takeFlash();
  if (flash) msg.show(flash.type, flash.text);

  // ---- 새 작업 (계약 #15) ----
  const nameInput = h('input', {
    class: 'input',
    type: 'text',
    name: 'task_name',
    maxlength: String(LIMITS.taskName),
    autocomplete: 'off',
    placeholder: '예: 월말 정산 보고서 취합',
  });
  const nameField = field({ label: '새 작업 업무명', control: nameInput, hint: `1~${LIMITS.taskName}자` });
  const createBtn = h('button', { class: 'btn btn--primary', type: 'submit' }, '새 작업 만들기');
  const createForm = h(
    'form',
    { class: 'new-project', novalidate: true, onSubmit: onCreate },
    h('div', { class: 'new-project__field' }, nameField.el),
    h('div', { class: 'new-project__action' }, createBtn),
  );

  async function onCreate(ev) {
    ev.preventDefault();
    msg.clear();
    const name = nameInput.value.trim();
    const err = !name ? '업무명을 입력해 주세요' : name.length > LIMITS.taskName ? `업무명은 1~${LIMITS.taskName}자로 입력해 주세요` : null;
    nameField.setError(err);
    if (err) {
      nameInput.focus();
      return;
    }
    const done = setBusy(createBtn, '만드는 중…');
    const { data, error } = await ctx.api.createProject(name);
    if (isStale()) return;
    if (error) {
      done();
      msg.show('err', error.message);
      if (error.code === 'invalid_task_name') nameField.setError(error.message);
      return;
    }
    ctx.setFlash('ok', '새 작업을 만들었습니다. 업무 내용을 입력하면 자동으로 저장됩니다.');
    ctx.navigate(projectPath(data.id, 1));
  }

  // ---- 검색 (화면 필터) ----
  const searchInput = h('input', {
    class: 'input',
    type: 'search',
    name: 'q',
    autocomplete: 'off',
    placeholder: '업무명으로 검색',
    'aria-label': '업무명 검색',
  });
  const countEl = h('p', { class: 'project-list__count', role: 'status', 'aria-live': 'polite' });
  const listEl = h('div', { class: 'project-list' });
  let projects = [];

  searchInput.addEventListener('input', () => drawList());

  function drawList() {
    const q = searchInput.value.trim().toLowerCase();
    const shown = q ? projects.filter((p) => String(p.task_name ?? '').toLowerCase().includes(q)) : projects;
    if (projects.length === 0) {
      setText(countEl, '');
      mount(
        listEl,
        h(
          'div',
          { class: 'empty' },
          h('p', { class: 'empty__title' }, '아직 작업이 없습니다'),
          h('p', { class: 'empty__text' }, '위에 업무명을 입력하고 "새 작업 만들기"를 눌러 첫 검토를 시작하세요.'),
        ),
      );
      return;
    }
    setText(countEl, q ? `검색 결과 ${shown.length}건 / 전체 ${projects.length}건` : `전체 ${projects.length}건`);
    if (shown.length === 0) {
      mount(listEl, h('div', { class: 'empty' }, h('p', { class: 'empty__text' }, '검색어와 일치하는 작업이 없습니다.')));
      return;
    }
    mount(listEl, h('ul', { class: 'project-list__items' }, shown.map(projectRow)));
  }

  function projectRow(p) {
    const openHref = `#${projectPath(p.id)}`;
    const dupBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '복제');
    const delBtn = h('button', { class: 'btn btn--ghost btn--sm btn--danger-text', type: 'button' }, '삭제');
    dupBtn.setAttribute('aria-label', `${p.task_name} 복제`);
    delBtn.setAttribute('aria-label', `${p.task_name} 삭제`);
    dupBtn.addEventListener('click', () => onDuplicate(p, dupBtn));
    delBtn.addEventListener('click', () => onDelete(p, delBtn));
    return h(
      'li',
      { class: 'project-row' },
      h(
        'div',
        { class: 'project-row__main' },
        h('a', { class: 'project-row__title', href: openHref }, p.task_name),
        h(
          'div',
          { class: 'project-row__meta' },
          statusBadge(p.status),
          gradeBadge(p.grade),
          h('span', { class: 'project-row__date' }, `수정 ${formatDateTime(p.updated_at)}`),
        ),
      ),
      h(
        'div',
        { class: 'project-row__actions' },
        h('a', { class: 'btn btn--ghost btn--sm', href: openHref, 'aria-label': `${p.task_name} 열기` }, '열기'),
        dupBtn,
        delBtn,
      ),
    );
  }

  async function onDuplicate(p, btn) {
    msg.clear();
    const done = setBusy(btn, '복제 중…');
    const { data, error } = await ctx.api.duplicateProject(p.id);
    if (isStale()) return;
    done();
    if (error) {
      msg.show('err', error.message);
      return;
    }
    msg.show('ok', `"${data.task_name}" 작업을 만들었습니다. 업무 입력만 복사되며 분석·판정은 다시 실행해야 합니다.`);
    await load();
  }

  async function onDelete(p, btn) {
    msg.clear();
    const ok = await confirmDialog({
      title: '작업을 삭제할까요?',
      body: [
        h('p', {}, h('strong', {}, p.task_name)),
        h('p', {}, '삭제하면 목록에서 사라지며 화면에서 되살릴 수 없습니다.'),
      ],
      confirmText: '삭제',
      danger: true,
    });
    if (!ok || isStale()) return;
    const done = setBusy(btn, '삭제 중…');
    const { error } = await ctx.api.deleteProject(p.id);
    if (isStale()) return;
    if (error) {
      done();
      msg.show('err', error.message);
      await load();
      return;
    }
    msg.show('ok', '작업을 삭제했습니다.');
    await load();
    searchInput.focus();
  }

  // ---- 목록 (계약 #14) ----
  async function load() {
    const { data, error } = await ctx.api.listProjects();
    if (isStale()) return;
    if (error) {
      setText(countEl, '');
      mount(
        listEl,
        notice('err', [error.message, ' ', h('button', { class: 'btn btn--ghost btn--sm', type: 'button', onClick: load }, '다시 불러오기')]),
      );
      return;
    }
    projects = data;
    drawList();
  }

  mount(listEl, h('p', { class: 'loading loading--inline', role: 'status' }, '작업 목록을 불러오는 중…'));
  await load();
  if (isStale()) return;

  // 무료 티어 배너는 앱 셸(main.js)이 그린다 (M3a-T7).
  container.append(
    createTopbar(ctx),
    h(
      'main',
      { class: 'page' },
      h(
        'div',
        { class: 'card' },
        h('h1', { class: 'card__title', tabindex: '-1' }, '내 작업'),
        h('p', { class: 'card__lead' }, '업무 1건이 작업 1건입니다. 단계 결과는 자동으로 저장되어 다시 로그인해도 이어서 진행할 수 있습니다.'),
        msg.el,
        createForm,
      ),
      h(
        'section',
        { class: 'card card--list', 'aria-labelledby': 'project-list-title' },
        h(
          'div',
          { class: 'project-list__head' },
          h('h2', { class: 'section-title', id: 'project-list-title' }, '작업 목록'),
          h('div', { class: 'project-list__search' }, searchInput),
        ),
        countEl,
        listEl,
      ),
    ),
  );
}
