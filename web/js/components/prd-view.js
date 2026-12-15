// PRD 결과 표시 조각 (M3b-2 T27, PRD-01~04 / AC-06)
//
// prd.payload (T19): {grade, grade_label, prd_type, title, pattern, prd, prd_md, sections[15]{no,key,title,present},
//   validation{valid, missing[{no,key,path}], auto_filled, filled_keys[]}, rule_log[], based_on{analysis_version, assessment_version}, rules_version}
// prd_md 는 코드가 만든 Markdown 이지만 LLM 출력이 들어 있다 → renderMarkdown(정화)으로만 HTML 이 된다(SEC-03).
import { h, mount, renderMarkdown } from '../render.js';
import { gradePill } from './score-table.js';

export const PATTERN_LABELS = Object.freeze({
  pipeline: '파이프라인 (순차 처리)',
  fan_out_fan_in: '팬아웃·팬인 (병렬 처리 후 취합)',
  expert_pool: '전문가 풀 (상황별 전문 Agent 선택)',
  generate_verify: '생성·검증 (생성 Agent + 검증 Agent)',
  supervisor: '감독자 (조정 Agent가 작업 배분)',
  hierarchical_delegation: '계층적 위임 (상위 Agent가 하위 Agent에 위임)',
});
export const SECTION_COUNT = 15;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (v === null || v === undefined ? '' : String(v));

/** 화면 표시용 느슨한 검사 (최종 검증은 서버) */
export function isPrdPayload(p) {
  return isObj(p) && typeof p.prd_md === 'string' && Array.isArray(p.sections) && isObj(p.validation);
}

export function patternLabel(pattern) {
  if (!pattern) return '미정(9절 누락)';
  return PATTERN_LABELS[pattern] ?? str(pattern);
}

/** 요약: 등급·PRD 유형·패턴·근거 버전 */
export function prdSummary(p) {
  const arch = isObj(p.prd?.architecture) ? p.prd.architecture : {};
  const agents = Array.isArray(arch.agents) ? arch.agents.filter(isObj) : [];
  return h(
    'div',
    { class: 'prd-summary' },
    h(
      'dl',
      { class: 'meta-list' },
      h('dt', {}, '제목'),
      h('dd', {}, str(p.title) || '(제목 없음)'),
      h('dt', {}, '기준 등급'),
      h('dd', {}, gradePill(p.grade), ' ', str(p.grade_label)),
      h('dt', {}, 'PRD 유형'),
      h('dd', {}, str(p.prd_type) || '-'),
      h('dt', {}, '추천 오케스트레이션 패턴'),
      h('dd', {}, h('strong', {}, patternLabel(p.pattern))),
      arch.pattern_rationale ? [h('dt', {}, '패턴 선택 근거'), h('dd', {}, str(arch.pattern_rationale))] : null,
      agents.length
        ? [
            h('dt', {}, '권장 Agent 구성'),
            h(
              'dd',
              {},
              h(
                'ul',
                { class: 'plain-list' },
                agents.map((a) =>
                  h(
                    'li',
                    {},
                    h('strong', {}, str(a.name)),
                    a.role ? ` — ${str(a.role)}` : null,
                    Array.isArray(a.skills) && a.skills.length ? h('span', { class: 'field__hint' }, ` (도구: ${a.skills.map(str).join(', ')})`) : null,
                  ),
                ),
              ),
            ),
          ]
        : null,
      isObj(p.based_on) ? [h('dt', {}, '근거 버전'), h('dd', {}, `분석 v${str(p.based_on.analysis_version)} · 판정 v${str(p.based_on.assessment_version)}`)] : null,
    ),
  );
}

/** 필수 섹션 15개 점검 결과 */
export function validationView(p) {
  const sections = Array.isArray(p.sections) ? p.sections.filter(isObj) : [];
  const present = sections.filter((s) => s.present === true).length;
  const v = p.validation;
  const missing = Array.isArray(v.missing) ? v.missing.filter(isObj) : [];
  const ok = v.valid === true && missing.length === 0;
  return h(
    'div',
    { class: `prd-validation${ok ? ' prd-validation--ok' : ' prd-validation--warn'}` },
    h(
      'p',
      { class: 'prd-validation__head', role: ok ? 'status' : 'alert' },
      h('strong', {}, `필수 섹션 ${present}/${sections.length || SECTION_COUNT}`),
      ok ? ' — 모든 필수 섹션이 채워졌습니다.' : ` — 누락 ${missing.length}건. 빈 섹션을 TBD로 채우지 않고 그대로 표시합니다. 승인 전에 확인해 주세요.`,
    ),
    v.auto_filled
      ? h(
          'p',
          { class: 'field__hint' },
          `누락 섹션 자동 보완을 1회 요청했습니다${Array.isArray(v.filled_keys) && v.filled_keys.length ? ` (요청한 항목: ${v.filled_keys.map(str).join(', ')})` : ''}.`,
        )
      : null,
    missing.length
      ? h(
          'ul',
          { class: 'plain-list prd-validation__missing' },
          missing.map((m) => {
            const sec = sections.find((s) => s.no === m.no);
            return h('li', {}, `${str(m.no)}. ${str(sec?.title ?? m.key)}${m.path ? ` (${str(m.path)})` : ''}`);
          }),
        )
      : null,
    sections.length
      ? h(
          'details',
          { class: 'prd-sections' },
          h('summary', {}, '섹션별 점검'),
          h(
            'ol',
            { class: 'prd-sections__list' },
            sections.map((s) =>
              h('li', { class: s.present ? 'prd-sections__item' : 'prd-sections__item prd-sections__item--missing' }, `${s.present ? '✓' : '✗'} ${str(s.no)}. ${str(s.title)}`),
            ),
          ),
        )
      : null,
  );
}

/** PRD 본문 (비동기 렌더링 — 자리표시를 먼저 돌려주고 바꾼다) */
export function prdBody(p) {
  const box = h('div', { class: 'prd-body' }, h('p', { class: 'field__hint' }, 'PRD 본문을 불러오는 중…'));
  renderMarkdown(p.prd_md).then((el) => mount(box, el));
  return box;
}
