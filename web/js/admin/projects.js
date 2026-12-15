// #/admin/projects — 관리자: 작업 열람 목록 (§10, ADM-03·ADM-05 / AC-09)
//
// 계약 #57 admin_list_projects(감사 admin.list_projects, purpose 'list'|'csv'), #61 profiles·#63 departments(필터 선택지).
// - 다른 사용자의 작업은 이 RPC 로만 읽는다. projects 테이블을 직접 select 하지 않는다(C1, SEC-F-13).
// - 조회할 때마다 서버가 감사 로그를 남기므로, 필터를 바꿀 때마다 부르지 않고 "조회" 버튼·페이지 이동 때만 부른다.
// - CSV 는 같은 필터로 purpose 'csv' 를 불러 브라우저에서 만든다(C9, csv.js: 수식 주입 이스케이프·BOM).
// - 작업명·이름·이메일·부서명은 사용자 입력이다. h() 텍스트 노드로만 넣는다(SEC-03).
import { h, mount, messageSlot, notice, setBusy, setText } from '../render.js';
import { adminProjectPath } from '../router.js';
import { ADMIN_LIST_LIMITS, ASSESSMENT_GRADES, PROJECT_STATUSES, charLength } from '../api.js';
import { statusBadge, gradeBadge, STATUS_LABELS, GRADE_LABELS } from '../components/status-badge.js';
import { formatDateTime } from '../format.js';
import { adminShell, adminHead, handleAdminForbidden } from './nav.js';
import { projectsCsv, projectsCsvFilename, downloadCsv } from './csv.js';

const PAGE_SIZE = 50;

export const AUDIT_NOTICE = '이 화면의 조회와 CSV는 감사 로그에 기록됩니다.';

/** 마지막 조회 조건·페이지 (메모리에만 — 상세에서 돌아와도 유지, 새로고침하면 초기화) */
const saved = { departmentId: '', ownerId: '', grade: '', status: '', includeDeleted: false, query: '', offset: 0 };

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
  const departments = deptRes.data ?? [];
  const users = [...(usersRes.data ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  if (deptRes.error || usersRes.error) msg.show('warn', '필터 선택지(부서·사용자)를 모두 불러오지 못했습니다. 검색어·등급·상태로는 조회할 수 있습니다.');

  // ---- 필터 ----
  const deptSel = h(
    'select',
    { class: 'select', name: 'department', id: 'apf-dept' },
    h('option', { value: '' }, '모든 부서'),
    departments.map((d) => h('option', { value: d.id }, d.active ? d.name : `${d.name} (비활성)`)),
  );
  const ownerSel = h(
    'select',
    { class: 'select', name: 'owner', id: 'apf-owner' },
    h('option', { value: '' }, '모든 사용자'),
    users.map((u) => h('option', { value: u.user_id }, `${u.name} (${u.email})`)),
  );
  const gradeSel = h(
    'select',
    { class: 'select', name: 'grade', id: 'apf-grade' },
    h('option', { value: '' }, '모든 등급'),
    ASSESSMENT_GRADES.map((g) => h('option', { value: g }, GRADE_LABELS[g] ?? g)),
  );
  const statusSel = h(
    'select',
    { class: 'select', name: 'status', id: 'apf-status' },
    h('option', { value: '' }, '모든 상태'),
    PROJECT_STATUSES.map((s) => h('option', { value: s }, STATUS_LABELS[s] ?? s)),
  );
  const queryInput = h('input', {
    class: 'input',
    type: 'search',
    name: 'q',
    id: 'apf-q',
    autocomplete: 'off',
    maxlength: String(ADMIN_LIST_LIMITS.queryMax),
    placeholder: '작업명 검색 (1~100자)',
  });
  const deletedChk = h('input', { type: 'checkbox', name: 'include_deleted', id: 'apf-deleted' });
  const queryErr = h('p', { class: 'field__error', hidden: true, id: 'apf-q-err' });
  queryInput.setAttribute('aria-describedby', 'apf-q-err');

  deptSel.value = departments.some((d) => d.id === saved.departmentId) ? saved.departmentId : '';
  ownerSel.value = users.some((u) => u.user_id === saved.ownerId) ? saved.ownerId : '';
  gradeSel.value = saved.grade;
  statusSel.value = saved.status;
  queryInput.value = saved.query;
  deletedChk.checked = saved.includeDeleted;

  const searchBtn = h('button', { class: 'btn btn--primary', type: 'submit' }, '조회');
  const resetBtn = h('button', { class: 'btn btn--ghost', type: 'button' }, '조건 초기화');
  const csvBtn = h('button', { class: 'btn btn--ghost', type: 'button' }, 'CSV 내보내기');
  const filterForm = h(
    'form',
    { class: 'admin-filters admin-filters--form', role: 'search', 'aria-label': '작업 조회 조건', novalidate: true, onSubmit: onSearch },
    filterItem('부서', deptSel),
    filterItem('사용자', ownerSel),
    filterItem('등급', gradeSel),
    filterItem('상태', statusSel),
    h('div', { class: 'admin-filters__item admin-filters__item--grow' }, h('label', { class: 'field__label', for: 'apf-q' }, '검색어'), queryInput, queryErr),
    h('div', { class: 'admin-filters__item admin-filters__item--check' }, h('label', { class: 'checkbox' }, deletedChk, ' 삭제된 작업 포함')),
    h('div', { class: 'admin-filters__actions' }, searchBtn, resetBtn, csvBtn),
  );

  function filterItem(label, control) {
    return h('div', { class: 'admin-filters__item' }, h('label', { class: 'field__label', for: control.id }, label), control);
  }

  resetBtn.addEventListener('click', () => {
    deptSel.value = '';
    ownerSel.value = '';
    gradeSel.value = '';
    statusSel.value = '';
    queryInput.value = '';
    deletedChk.checked = false;
    showQueryError(null);
    deptSel.focus();
  });

  function showQueryError(text) {
    setText(queryErr, text ?? '');
    queryErr.hidden = !text;
    if (text) queryInput.setAttribute('aria-invalid', 'true');
    else queryInput.removeAttribute('aria-invalid');
  }

  /** 폼 값 → 조건. 검색어가 100자를 넘으면 null */
  function readFilters() {
    const q = queryInput.value.trim();
    if (charLength(q) > ADMIN_LIST_LIMITS.queryMax) {
      showQueryError(`검색어는 ${ADMIN_LIST_LIMITS.queryMax}자 이하로 입력해 주세요`);
      return null;
    }
    showQueryError(null);
    return {
      departmentId: deptSel.value,
      ownerId: ownerSel.value,
      grade: gradeSel.value,
      status: statusSel.value,
      includeDeleted: deletedChk.checked,
      query: q,
    };
  }

  // ---- 결과 ----
  const countEl = h('p', { class: 'project-list__count', role: 'status', 'aria-live': 'polite' });
  const listEl = h('div', { class: 'admin-list' });
  const pagerEl = h('div', { class: 'admin-pager' });
  /** @type {{ total: number, rows: object[] }|null} */
  let result = null;
  /** 지금 보이는 결과의 조건 (CSV 는 이 조건으로 만든다) */
  let current = { ...saved };

  async function onSearch(ev) {
    ev.preventDefault();
    msg.clear();
    const f = readFilters();
    if (!f) {
      queryInput.focus();
      return;
    }
    const done = setBusy(searchBtn, '조회 중…');
    await load({ ...f, offset: 0 });
    done();
  }

  async function load(f) {
    const res = await ctx.api.adminListProjects({ ...f, limit: PAGE_SIZE, offset: f.offset, purpose: 'list' });
    if (isStale()) return;
    if (handleAdminForbidden(ctx, res.error)) return;
    if (res.error) {
      result = null;
      setText(countEl, '');
      pagerEl.replaceChildren();
      mount(listEl, notice('err', res.error.message));
      if (res.error.code === 'invalid_filter') showQueryError(res.error.message);
      return;
    }
    current = { ...f };
    Object.assign(saved, current);
    result = res.data;
    drawResult();
  }

  function drawResult() {
    if (!result) return;
    const { total, rows } = result;
    const from = total === 0 ? 0 : current.offset + 1;
    const to = current.offset + rows.length;
    setText(countEl, total === 0 ? '조건에 맞는 작업이 없습니다' : `전체 ${total.toLocaleString('ko-KR')}건 중 ${from.toLocaleString('ko-KR')}~${to.toLocaleString('ko-KR')}건`);
    if (rows.length === 0) {
      mount(listEl, h('div', { class: 'empty' }, h('p', { class: 'empty__text' }, '조건에 맞는 작업이 없습니다. 조건을 바꿔 다시 조회해 주세요.')));
    } else {
      mount(
        listEl,
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'admin-table' },
            h('caption', { class: 'visually-hidden' }, '작업 목록 (수정 시각 최신순)'),
            h('thead', {}, h('tr', {}, ['작업명', '소유자', '부서', '상태', '등급', '수정 시각'].map((t) => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, rows.map(projectRow)),
          ),
        ),
      );
    }
    drawPager();
  }

  function projectRow(p) {
    return h(
      'tr',
      { class: p.deleted_at ? 'admin-row admin-row--inactive' : 'admin-row' },
      h(
        'td',
        { class: 'admin-cell--strong admin-cell--wrap' },
        h('a', { href: `#${adminProjectPath(p.id)}`, 'aria-label': `${p.task_name} 상세 열람` }, p.task_name || '(업무명 없음)'),
        p.deleted_at ? h('span', { class: 'badge badge--muted admin-deleted' }, `삭제됨 ${formatDateTime(p.deleted_at)}`) : null,
      ),
      h('td', { class: 'admin-cell--wrap' }, p.owner_name || '-', h('span', { class: 'admin-cell__sub' }, p.owner_email)),
      h('td', {}, p.department_name || '-'),
      h('td', {}, statusBadge(p.status)),
      h('td', {}, gradeBadge(p.grade) ?? '-'),
      h('td', { class: 'admin-cell--nowrap' }, formatDateTime(p.updated_at)),
    );
  }

  function drawPager() {
    if (!result || result.total <= PAGE_SIZE) {
      pagerEl.replaceChildren();
      return;
    }
    const prev = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', disabled: current.offset === 0 }, '← 이전');
    const next = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', disabled: current.offset + PAGE_SIZE >= result.total }, '다음 →');
    const page = Math.floor(current.offset / PAGE_SIZE) + 1;
    const pages = Math.ceil(result.total / PAGE_SIZE);
    const go = async (btn, offset) => {
      const done = setBusy(btn, '불러오는 중…');
      await load({ ...current, offset });
      done();
      listEl.querySelector('a')?.focus();
    };
    prev.addEventListener('click', () => go(prev, Math.max(0, current.offset - PAGE_SIZE)));
    next.addEventListener('click', () => go(next, current.offset + PAGE_SIZE));
    mount(pagerEl, prev, h('span', { class: 'admin-pager__info' }, `${page} / ${pages} 쪽`), next);
  }

  // ---- CSV (#57 purpose 'csv') ----
  csvBtn.addEventListener('click', async () => {
    msg.clear();
    const f = readFilters();
    if (!f) {
      queryInput.focus();
      return;
    }
    const done = setBusy(csvBtn, 'CSV 만드는 중…');
    // 한 번만 호출한다(감사 1건, backend 8절: purpose 'csv' 는 limit 1~2000).
    const res = await ctx.api.adminListProjects({ ...f, limit: ADMIN_LIST_LIMITS.csvMaxLimit, offset: 0, purpose: 'csv' });
    if (isStale()) return;
    done();
    if (res.error) {
      if (handleAdminForbidden(ctx, res.error)) return;
      msg.show('err', `CSV를 만들지 못했습니다 — ${res.error.message}`);
      return;
    }
    const { total, rows } = res.data;
    if (rows.length === 0) {
      msg.show('info', '조건에 맞는 작업이 없어 CSV를 만들지 않았습니다.');
      return;
    }
    const out = rows.slice(0, ADMIN_LIST_LIMITS.csvMaxLimit);
    downloadCsv(projectsCsvFilename(), projectsCsv(out));
    msg.show(
      total > out.length ? 'warn' : 'ok',
      total > out.length
        ? `전체 ${total.toLocaleString('ko-KR')}건 중 앞 ${out.length.toLocaleString('ko-KR')}건만 CSV로 내보냈습니다. 조건을 좁혀 나눠 내보내 주세요.`
        : `${out.length.toLocaleString('ko-KR')}건을 CSV로 내보냈습니다. 내보내기는 감사 로그에 기록됩니다.`,
    );
  });

  container.append(
    adminShell(
      ctx,
      '/admin/projects',
      h(
        'section',
        { class: 'card' },
        adminHead('작업 열람', '사용자·부서별 작업을 읽기 전용으로 열람합니다. 작업명을 누르면 입력·분석·판정·PRD와 실행 기록을 볼 수 있습니다.'),
        notice('info', [h('strong', {}, AUDIT_NOTICE), ' 작업 상세와 실행 로그를 여는 것도 각각 기록됩니다.']),
        msg.el,
        filterForm,
      ),
      h(
        'section',
        { class: 'card card--list', 'aria-labelledby': 'admin-projects-title' },
        h('div', { class: 'project-list__head' }, h('h2', { class: 'section-title', id: 'admin-projects-title' }, '작업 목록')),
        countEl,
        listEl,
        pagerEl,
      ),
    ),
  );

  // 처음 열 때 마지막 조건으로 1회 조회(감사 1건). 조건을 바꾸면 "조회"를 눌러야 다시 부른다.
  setText(countEl, '불러오는 중…');
  await load({ ...saved });
}
