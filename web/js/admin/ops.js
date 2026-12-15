// #/admin/ops — 관리자: 운영 (§10, ADM-04·ADM-05 / AC-09 감사 확인 화면)
//
// 계약 #60 admin_ops_summary(집계만, 업무 내용 없음, 감사 없음), #68 audit_logs 최근 100건(관리자 직접 select),
// #61 profiles(감사 로그의 수행자 id → 이름 표시용, 감사 없음 C11).
// - 차트 라이브러리 없이 표 + <progress> 막대로 보인다(인라인 style 없이 — CSP style-src 'self').
// - 감사 detail 은 JSON 텍스트로만 보인다(textContent). 해석·링크·HTML 없음(SEC-03).
// - 한도 "설정"은 LLM 설정 화면(#/admin/llm)에 있다. 이 화면은 읽기만 한다.
import { h, mount, notice, setText } from '../render.js';
import { AUDIT_ACTION_PREFIXES, OPS_DAYS } from '../api.js';
import { RUN_STATUS_LABELS } from '../components/log-panel.js';
import { formatDateTime } from '../format.js';
import { adminShell, adminHead, handleAdminForbidden } from './nav.js';

const DAY_LABELS = { 1: '오늘(24시간)', 7: '최근 7일', 30: '최근 30일' };
const STAGE_LABELS = [
  ['analyze', '분석'],
  ['assess', '판정'],
  ['prd', 'PRD'],
];
const PREFIX_LABELS = {
  'admin.': '관리자 열람 (admin.)',
  'auth.login': '로그인 (auth.login)',
  'profile.': '사용자 변경 (profile.)',
  'department.': '부서 변경 (department.)',
  'llm_setting.': 'LLM 설정 (llm_setting.)',
  'project.delete': '작업 삭제 (project.delete)',
};
/** 감사 detail 표시 최대 글자 */
const DETAIL_MAX = 1000;

/** 화면 상태 (메모리에만) */
const view = { days: 7, prefix: '' };

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 * @param {() => boolean} isStale
 */
export async function render(container, ctx, isStale) {
  const flash = ctx.takeFlash();

  const [sumRes, auditRes, usersRes] = await Promise.all([
    ctx.api.adminOpsSummary(view.days),
    ctx.api.adminListAuditLogs({ prefix: view.prefix || null }),
    ctx.api.adminListUsers(),
  ]);
  if (isStale()) return;
  if (handleAdminForbidden(ctx, sumRes.error) || handleAdminForbidden(ctx, auditRes.error) || handleAdminForbidden(ctx, usersRes.error)) return;

  const names = new Map((usersRes.data ?? []).map((u) => [u.user_id, u.name || u.email]));

  // ---- 기간 선택 ----
  const dayButtons = OPS_DAYS.map((d) => {
    const b = h('button', { class: 'btn btn--ghost btn--sm admin-seg__btn', type: 'button', 'aria-pressed': String(d === view.days), dataset: { days: String(d) } }, DAY_LABELS[d]);
    b.addEventListener('click', () => changeDays(d, b));
    return b;
  });
  const summaryEl = h('div', { class: 'admin-ops', 'aria-live': 'polite' });

  async function changeDays(d, btn) {
    if (d === view.days) return;
    view.days = d;
    for (const b of dayButtons) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === d));
    btn.setAttribute('aria-busy', 'true');
    const res = await ctx.api.adminOpsSummary(d);
    if (isStale()) return;
    btn.removeAttribute('aria-busy');
    if (handleAdminForbidden(ctx, res.error)) return;
    drawSummary(res);
  }

  function drawSummary(res) {
    if (res.error) {
      mount(summaryEl, notice('err', `운영 지표를 불러오지 못했습니다 — ${res.error.message}`));
      return;
    }
    const s = res.data;
    mount(summaryEl, statCards(s), h('div', { class: 'admin-ops__grid' }, statusBlock(s), errorBlock(s), stageBlock(s)), tokenBlock(s));
  }

  // ---- 감사 로그 ----
  const prefixSel = h(
    'select',
    { class: 'select', name: 'audit_prefix', id: 'audit-prefix' },
    h('option', { value: '' }, '모든 종류'),
    AUDIT_ACTION_PREFIXES.map((p) => h('option', { value: p }, PREFIX_LABELS[p] ?? p)),
  );
  prefixSel.value = view.prefix;
  const refreshBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '새로고침');
  const auditCount = h('p', { class: 'project-list__count', role: 'status', 'aria-live': 'polite' });
  const auditEl = h('div', { class: 'admin-list' });

  async function loadAudit() {
    refreshBtn.disabled = true;
    const res = await ctx.api.adminListAuditLogs({ prefix: view.prefix || null });
    if (isStale()) return;
    refreshBtn.disabled = false;
    if (handleAdminForbidden(ctx, res.error)) return;
    drawAudit(res);
  }
  prefixSel.addEventListener('change', () => {
    view.prefix = prefixSel.value;
    loadAudit();
  });
  refreshBtn.addEventListener('click', () => loadAudit());

  function drawAudit(res) {
    if (res.error) {
      setText(auditCount, '');
      mount(auditEl, notice('err', res.error.message));
      return;
    }
    const rows = res.data;
    setText(auditCount, rows.length === 0 ? '기록이 없습니다' : `최근 ${rows.length}건 (최대 100건, 최신순)`);
    if (rows.length === 0) {
      auditEl.replaceChildren();
      return;
    }
    mount(
      auditEl,
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'admin-table admin-table--audit' },
          h('caption', { class: 'visually-hidden' }, '최근 감사 로그'),
          h('thead', {}, h('tr', {}, ['시각', '종류', '수행자', '대상', '상세'].map((t) => h('th', { scope: 'col' }, t)))),
          h(
            'tbody',
            {},
            rows.map((r) =>
              h(
                'tr',
                { class: 'admin-row' },
                h('td', { class: 'admin-cell--nowrap' }, formatDateTime(r.at)),
                h('td', {}, h('code', {}, r.action)),
                h('td', { class: 'admin-cell--wrap' }, actorLabel(r.actor_id)),
                h('td', { class: 'admin-cell--wrap' }, r.target ? h('code', { class: 'admin-id' }, r.target) : '-'),
                h('td', {}, detailNode(r.detail)),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function actorLabel(id) {
    if (!id) return h('span', { class: 'admin-cell__sub' }, '시스템·SQL Editor');
    const n = names.get(id);
    return n ? [n, h('span', { class: 'admin-cell__sub' }, shortId(id))] : h('code', { class: 'admin-id' }, shortId(id));
  }

  drawSummary(sumRes);
  drawAudit(auditRes);

  container.append(
    adminShell(
      ctx,
      '/admin/ops',
      h(
        'section',
        { class: 'card' },
        adminHead('운영', '에이전트 실행 성공률·오류·토큰 사용량과 최근 감사 로그를 봅니다. 호출 한도 설정은 "LLM 설정"에서 바꿉니다.'),
        flash ? notice(flash.type, flash.text) : null,
        h('div', { class: 'admin-seg', role: 'group', 'aria-label': '기간' }, dayButtons),
        summaryEl,
      ),
      h(
        'section',
        { class: 'card card--list', 'aria-labelledby': 'admin-audit-title' },
        h('div', { class: 'project-list__head' }, h('h2', { class: 'section-title', id: 'admin-audit-title' }, '최근 감사 로그')),
        h(
          'div',
          { class: 'admin-filters' },
          h('div', { class: 'admin-filters__item' }, h('label', { class: 'field__label', for: 'audit-prefix' }, '종류'), prefixSel),
          h('div', { class: 'admin-filters__actions' }, refreshBtn),
        ),
        h('p', { class: 'field__hint' }, '관리자의 작업 열람(admin.view_project·admin.view_run·admin.list_projects), 로그인, 사용자·부서·LLM 설정 변경, 작업 삭제가 기록됩니다. 감사 로그는 수정·삭제할 수 없습니다.'),
        auditCount,
        auditEl,
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// 그리기 조각
// ---------------------------------------------------------------------------

function fmt(n) {
  return Number.isFinite(n) ? n.toLocaleString('ko-KR') : '-';
}

/** success_rate: 0~1 비율(소수 4자리) → 백분율. null(끝난 실행 없음) → '—' (backend 8절) */
export function percentText(rate) {
  if (rate === null || rate === undefined || rate === '' || !Number.isFinite(Number(rate))) return '—';
  const pct = Number(rate) * 100;
  return `${(Math.round(pct * 10) / 10).toLocaleString('ko-KR')}%`;
}

function statCards(s) {
  const t = s.today;
  const usage = t.used !== null ? (t.daily_limit !== null ? `${fmt(t.used)} / ${fmt(t.daily_limit)}회` : `${fmt(t.used)}회 (한도 없음)`) : '-';
  return h(
    'div',
    { class: 'stat-cards' },
    statCard('실행 수', fmt(s.runs.total), DAY_LABELS[view.days]),
    statCard('성공률', percentText(s.runs.success_rate), s.runs.success_rate === null ? '기간 내 끝난 실행 없음' : '기간 내 끝난 실행 기준 (서버 집계)'),
    statCard(
      '오늘 LLM 사용량',
      usage,
      t.active_model ? `활성 모델 ${t.active_model} · 한국 시간 0시 기준` : '활성 설정 없음',
      t.used !== null && t.daily_limit ? h('progress', { class: 'bar', max: String(t.daily_limit), value: String(Math.min(t.used, t.daily_limit)), 'aria-label': `일일 한도 대비 사용량 ${usage}` }) : null,
    ),
  );
}

function statCard(label, value, sub, extra = null) {
  return h('div', { class: 'stat-card' }, h('p', { class: 'stat-card__label' }, label), h('p', { class: 'stat-card__value' }, value), sub ? h('p', { class: 'stat-card__sub' }, sub) : null, extra);
}

function block(title, body) {
  return h('div', { class: 'admin-ops__block' }, h('h3', { class: 'result-block__title' }, title), body);
}

function statusBlock(s) {
  const entries = Object.entries(s.runs.by_status);
  if (entries.length === 0) return block('상태별 실행', h('p', { class: 'payload__empty' }, '기간 내 실행이 없습니다.'));
  return block(
    '상태별 실행',
    h(
      'ul',
      { class: 'plain-list admin-kv' },
      entries.map(([k, v]) => h('li', {}, h('span', {}, RUN_STATUS_LABELS[k] ?? k), h('strong', {}, `${fmt(v)}건`))),
    ),
  );
}

function errorBlock(s) {
  if (s.error_top.length === 0) return block('오류 코드 Top 5', h('p', { class: 'payload__empty' }, '기간 내 오류가 없습니다.'));
  return block(
    '오류 코드 Top 5',
    h(
      'ol',
      { class: 'plain-list admin-kv' },
      s.error_top.slice(0, 5).map((e) => h('li', {}, h('code', {}, e.error_code), h('strong', {}, `${fmt(e.count)}건`))),
    ),
  );
}

function stageBlock(s) {
  return block(
    '단계별 평균 소요',
    h(
      'ul',
      { class: 'plain-list admin-kv' },
      STAGE_LABELS.map(([k, label]) => {
        const ms = s.stage_avg_ms[k];
        return h('li', {}, h('span', {}, label), h('strong', {}, ms === null ? '-' : `${(Math.round(ms / 100) / 10).toLocaleString('ko-KR')}초`));
      }),
    ),
  );
}

function tokenBlock(s) {
  const rows = [...s.tokens].sort((a, b) => (a.day === b.day ? a.model.localeCompare(b.model) : b.day.localeCompare(a.day)));
  if (rows.length === 0) return block('일별·모델별 토큰', h('p', { class: 'payload__empty' }, '기간 내 토큰 사용 기록이 없습니다.'));
  const max = Math.max(1, ...rows.map((r) => r.tokens_in + r.tokens_out));
  const sumIn = rows.reduce((a, r) => a + r.tokens_in, 0);
  const sumOut = rows.reduce((a, r) => a + r.tokens_out, 0);
  return block(
    '일별·모델별 토큰',
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'admin-table' },
        h('caption', { class: 'visually-hidden' }, '일별·모델별 토큰 사용량'),
        h('thead', {}, h('tr', {}, ['날짜', '모델', '입력', '출력', '합계', ''].map((t) => h('th', { scope: 'col' }, t)))),
        h(
          'tbody',
          {},
          rows.map((r) => {
            const total = r.tokens_in + r.tokens_out;
            return h(
              'tr',
              { class: 'admin-row' },
              h('td', { class: 'admin-cell--nowrap' }, r.day || '-'),
              h('td', {}, h('code', {}, r.model || '-')),
              h('td', { class: 'admin-cell--num' }, fmt(r.tokens_in)),
              h('td', { class: 'admin-cell--num' }, fmt(r.tokens_out)),
              h('td', { class: 'admin-cell--num' }, fmt(total)),
              h('td', { class: 'admin-cell--bar' }, h('progress', { class: 'bar', max: String(max), value: String(total), 'aria-label': `${r.day} ${r.model} 합계 ${fmt(total)} 토큰` })),
            );
          }),
        ),
        h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', colspan: '2' }, '기간 합계'), h('td', { class: 'admin-cell--num' }, fmt(sumIn)), h('td', { class: 'admin-cell--num' }, fmt(sumOut)), h('td', { class: 'admin-cell--num' }, fmt(sumIn + sumOut)), h('td', {}))),
      ),
    ),
  );
}

function shortId(id) {
  const s = String(id ?? '');
  return s.length > 8 ? `${s.slice(0, 8)}…` : s;
}

/** 감사 detail → JSON 텍스트(접이식). 값은 해석하지 않는다. */
function detailNode(detail) {
  if (detail === null || detail === undefined || (typeof detail === 'object' && !Array.isArray(detail) && Object.keys(detail).length === 0)) return '-';
  let text;
  try {
    text = JSON.stringify(detail);
  } catch {
    return '-';
  }
  if (text.length <= 80) return h('code', { class: 'admin-detail' }, text);
  const shown = text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}… (${(text.length - DETAIL_MAX).toLocaleString('ko-KR')}자 생략)` : text;
  return h('details', { class: 'admin-detail-box' }, h('summary', {}, `${text.slice(0, 60)}…`), h('pre', { class: 'admin-detail' }, shown));
}
