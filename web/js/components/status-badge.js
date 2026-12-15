// 작업 상태·등급 배지 (WS-04). 표기는 PRD §5.2 WS-04 한국어 그대로.
import { h } from '../render.js';

export const STATUS_LABELS = {
  draft: '작성중',
  analyzed: '분석완료',
  judged: '판정완료',
  prd_final: 'PRD확정',
  closed: '종료(부적합)',
};

export const GRADE_LABELS = { A: 'A', B: 'B', C: 'C', D: 'D', HOLD: '보류' };

/** @param {string} status */
export function statusBadge(status) {
  const known = Object.prototype.hasOwnProperty.call(STATUS_LABELS, status);
  const label = known ? STATUS_LABELS[status] : '알 수 없음';
  return h('span', { class: `badge badge--status badge--${known ? status : 'unknown'}`, title: `상태: ${label}` }, label);
}

/** 등급이 없으면 null (화면에 아무것도 넣지 않음) */
export function gradeBadge(grade) {
  if (!grade) return null;
  const known = Object.prototype.hasOwnProperty.call(GRADE_LABELS, grade);
  const label = known ? GRADE_LABELS[grade] : String(grade);
  return h(
    'span',
    { class: `badge badge--grade badge--grade-${known ? grade.toLowerCase() : 'unknown'}`, title: `등급: ${label}` },
    `등급 ${label}`,
  );
}
