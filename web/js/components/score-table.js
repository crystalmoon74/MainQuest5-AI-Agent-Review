// 판정 단위별 C1~C8 점수표 (M3b-2 T26, AGT-03·§4 승인 ②)
//
// assessment.payload.units[] (T19): {no, name, trigger, inputs, input_form, outputs, decision_type, systems, actor, exceptions,
//   status, evidence, scores:[{code, score, status, rationale, evidence}] ×8, hard_stop, hard_stop_source[], hard_stop_reason,
//   verdict, verdict_reason, unit_grade, avg, unknown_count}
// 편집 모드(승인 ② 조정)에서는 점수를 0~5 로 고를 수 있다. 바뀐 점수는 {unit: 배열 위치(0부터), criterion, score} 로 모은다(D26).
// 모든 값은 LLM·규칙 엔진 출력이라 h() 텍스트 노드로만 넣는다(SEC-03).
import { h, setText } from '../render.js';
import { tagBadge } from '../steps/common.js';
import { formatDateTime } from '../format.js';

/** grading_rules.json criteria (C1~C8 이름) — 표시용 사본 */
export const CRITERIA = Object.freeze([
  ['C1', '반복성·규칙성'],
  ['C2', '입력 데이터 디지털화'],
  ['C3', '판단 복잡도'],
  ['C4', '도구·시스템 접근성'],
  ['C5', '오류 영향도 (역방향)'],
  ['C6', '예외 빈도'],
  ['C7', '책임·규제 제약'],
  ['C8', '대인 상호작용'],
]);
const CRITERIA_NAME = Object.fromEntries(CRITERIA);

/** grading_rules.json grade_labels */
export const GRADE_FULL_LABELS = Object.freeze({
  A: 'A. Agent 수행 가능',
  B: 'B. 사람 검토형 Agent',
  C: 'C. AI 보조 도구 수준',
  D: 'D. 사람 수행 유지',
  HOLD: '보류. 판정 보류',
});
export const GRADE_SHORT = Object.freeze({ A: 'A', B: 'B', C: 'C', D: 'D', HOLD: '보류' });

const HS_SOURCE_LABELS = { llm: 'AI 표시', keyword: '키워드', decision_type: '판단 유형' };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v === null || v === undefined ? '' : String(v));

/** 등급 배지 (등급 문자열은 허용 값만 클래스에 쓴다) */
export function gradePill(grade, { full = false } = {}) {
  const known = Object.prototype.hasOwnProperty.call(GRADE_SHORT, grade);
  const cls = known ? String(grade).toLowerCase() : 'unknown';
  return h('span', { class: `badge badge--grade badge--grade-${cls}` }, known ? (full ? GRADE_FULL_LABELS[grade] : GRADE_SHORT[grade]) : str(grade) || '-');
}

/** units[i].scores → {C1: {score, status, rationale, evidence}, ...} */
function scoreMap(unit) {
  const out = {};
  for (const s of Array.isArray(unit?.scores) ? unit.scores : []) {
    if (isObj(s) && typeof s.code === 'string') out[s.code] = s;
  }
  return out;
}

function detailRow(label, value) {
  if (!str(value).trim()) return null;
  return [h('dt', {}, label), h('dd', {}, str(value))];
}

/**
 * @param {Array<object>} units assessment.payload.units
 * @returns {{ el: HTMLElement, setEditable: (on: boolean) => void, getChanges: () => Array<{unit: number, criterion: string, score: number, from: number|null}>,
 *   reset: () => void, onChange: (fn: () => void) => void }}
 */
export function createScoreTable(units) {
  const list = Array.isArray(units) ? units : [];
  const selects = []; // { unit, code, from, select }
  const listeners = [];
  let editable = false;

  const unitEls = list.map((u, i) => {
    const sm = scoreMap(u);
    const hsSources = (Array.isArray(u?.hard_stop_source) ? u.hard_stop_source : []).map((s) => HS_SOURCE_LABELS[s] ?? str(s));
    const rows = CRITERIA.map(([code, name]) => {
      const s = sm[code] ?? {};
      const from = Number.isInteger(s.score) ? s.score : null;
      const view = h('span', { class: 'score-cell__value' }, from === null ? '-' : String(from));
      const select = h(
        'select',
        { class: 'select select--score', 'aria-label': `${i + 1}번 단위 ${code} ${name} 점수`, hidden: true },
        [0, 1, 2, 3, 4, 5].map((n) => h('option', { value: String(n) }, n === 0 ? '0 (정보 없음)' : String(n))),
      );
      select.value = String(from ?? 0);
      select.addEventListener('change', () => {
        select.closest('tr')?.classList.toggle('score-row--changed', Number(select.value) !== (from ?? 0));
        for (const fn of listeners) fn();
      });
      selects.push({ unit: i, code, from, select, view });
      return h(
        'tr',
        {},
        h('th', { scope: 'row', class: 'score-row__crit' }, h('span', { class: 'score-row__code' }, code), ' ', name),
        h('td', { class: 'score-cell' }, view, select),
        h('td', {}, s.status ? tagBadge(s.status) : null),
        h(
          'td',
          { class: 'score-row__why' },
          str(s.rationale),
          str(s.evidence).trim() ? h('span', { class: 'evidence' }, `인용 “${str(s.evidence)}”`) : null,
        ),
      );
    });

    return h(
      'article',
      { class: `unit-card${u?.hard_stop ? ' unit-card--hs' : ''}` },
      h(
        'header',
        { class: 'unit-card__head' },
        h('h3', { class: 'unit-card__title' }, `${Number.isInteger(u?.no) ? u.no : i + 1}. ${str(u?.name) || '(이름 없음)'}`),
        h(
          'div',
          { class: 'unit-card__badges' },
          h('span', { class: 'unit-card__label' }, '단위 등급'),
          gradePill(u?.unit_grade),
          typeof u?.avg === 'number' ? h('span', { class: 'unit-card__avg' }, `평균 ${u.avg.toFixed(2)}`) : null,
          Number(u?.unknown_count) > 0 ? h('span', { class: 'unit-card__avg' }, `미확인 ${u.unknown_count}`) : null,
          u?.hard_stop ? h('span', { class: 'badge badge--hs', title: str(u.hard_stop_reason) }, `Hard-stop (${hsSources.join('·') || '규칙'})`) : null,
        ),
      ),
      u?.verdict ? h('p', { class: 'unit-card__verdict' }, h('strong', {}, `판정: ${str(u.verdict)}`), u.verdict_reason ? ` — ${str(u.verdict_reason)}` : null) : null,
      u?.hard_stop && u.hard_stop_reason ? h('p', { class: 'unit-card__hs' }, `Hard-stop 사유: ${str(u.hard_stop_reason)}`) : null,
      h(
        'details',
        { class: 'unit-card__details' },
        h('summary', {}, '업무 단위 정보'),
        h(
          'dl',
          { class: 'payload__dl' },
          detailRow('시작 계기', u?.trigger),
          detailRow('입력', u?.inputs),
          detailRow('입력 형태', u?.input_form),
          detailRow('산출물', u?.outputs),
          detailRow('판단 유형', u?.decision_type),
          detailRow('사용 시스템', u?.systems),
          detailRow('수행자', u?.actor),
          detailRow('예외', u?.exceptions),
          detailRow('근거 상태', u?.status),
          detailRow('근거', u?.evidence),
        ),
      ),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'score-table' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '기준'), h('th', { scope: 'col' }, '점수'), h('th', { scope: 'col' }, '근거 상태'), h('th', { scope: 'col' }, '근거·인용'))),
          h('tbody', {}, rows),
        ),
      ),
    );
  });

  const el = h(
    'div',
    { class: 'score-units' },
    list.length ? unitEls : h('p', { class: 'payload__empty' }, '업무 단위가 없습니다.'),
    h('p', { class: 'field__hint' }, '점수 1~5(높을수록 Agent 전환에 유리), 0 = 정보 없음(미확인). C5는 역방향 기준입니다.'),
  );

  return {
    el,
    setEditable(on) {
      editable = !!on;
      for (const s of selects) {
        s.select.hidden = !editable;
        s.view.hidden = editable;
      }
      el.classList.toggle('score-units--edit', editable);
    },
    getChanges() {
      return selects
        .filter((s) => Number(s.select.value) !== (s.from ?? 0))
        .map((s) => ({ unit: s.unit, criterion: s.code, score: Number(s.select.value), from: s.from }));
    },
    reset() {
      for (const s of selects) {
        s.select.value = String(s.from ?? 0);
        s.select.closest('tr')?.classList.remove('score-row--changed');
      }
      for (const fn of listeners) fn();
    },
    onChange(fn) {
      listeners.push(fn);
    },
  };
}

/**
 * Postgres now()::text('2026-12-14 23:22:00.123456+00') 도 ISO 로 바꿔 브라우저 현지 시각(KST)으로 표시되게 한다(QA F3).
 * @param {string} v
 */
export function toIso(v) {
  const s = str(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
  if (!m) return s;
  let tz = m[3] ?? 'Z';
  if (/^[+-]\d{2}$/.test(tz)) tz += ':00';
  else if (/^[+-]\d{4}$/.test(tz)) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`;
  const time = m[2].replace(/(\.\d{3})\d+$/, '$1');
  return `${m[1]}T${time}${tz}`;
}

/** 조정 이력(payload.adjustment) 표시 */
export function adjustmentView(adj, units) {
  if (!isObj(adj)) return null;
  const changes = Array.isArray(adj.changes) ? adj.changes : [];
  const unitName = (i) => {
    const u = Array.isArray(units) ? units[i] : null;
    return u ? `${Number.isInteger(u.no) ? u.no : i + 1}. ${str(u.name)}` : `${Number(i) + 1}번 단위`;
  };
  return h(
    'div',
    { class: 'adjustment' },
    h('h3', { class: 'adjustment__title' }, '사람 조정 이력 (승인 ②)'),
    h(
      'p',
      {},
      adj.from_grade || adj.to_grade ? ['등급 ', gradePill(adj.from_grade), ' → ', gradePill(adj.to_grade)] : null,
      adj.from_version ? ` · 조정 전 v${adj.from_version}` : null,
      adj.at ? ` · ${formatDateTime(toIso(adj.at))}` : null,
    ),
    h('p', { class: 'adjustment__reason' }, `사유: ${str(adj.reason)}`),
    changes.length
      ? h(
          'ul',
          { class: 'adjustment__changes' },
          changes.map((c) => h('li', {}, `${unitName(c.unit)} · ${str(c.criterion)} ${CRITERIA_NAME[c.criterion] ?? ''}: ${str(c.from)} → ${str(c.to)}`)),
        )
      : null,
  );
}

/** rule_log[] → 접이식 목록 */
export function ruleLogView(ruleLog, title = '자동 검증·교정 내역') {
  const list = Array.isArray(ruleLog) ? ruleLog.filter(isObj) : [];
  if (list.length === 0) return null;
  return h(
    'details',
    { class: 'rule-log' },
    h('summary', {}, `${title} (${list.length}건)`),
    h(
      'ul',
      { class: 'rule-log__list' },
      list.map((r) => h('li', {}, h('span', { class: 'rule-log__type' }, str(r.type) || str(r.code)), r.where ? ` · ${str(r.where)}` : null, r.content ? ` — ${str(r.content)}` : null)),
    ),
  );
}

/** 사유 글자 수 표시 갱신용 */
export function setCounter(el, n, min, max) {
  setText(el, `${n.toLocaleString('ko-KR')}자 (${min}~${max.toLocaleString('ko-KR')}자)`);
  el.classList.toggle('counter--near', n < min || n > max);
}

