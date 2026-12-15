// 관리자 작업 목록 CSV (ADM-03, C9 (a): 브라우저에서 목록 RPC 결과로 만든다)
//
// 안전
// - 수식 주입 방지: 셀이 = + - @ 탭(\t) 캐리지리턴(\r)으로 시작하면 앞에 작은따옴표(')를 붙인다.
//   스프레드시트가 작업명·이름을 수식으로 실행하지 않게 한다(예: "=HYPERLINK(...)", "@SUM(...)").
// - 쉼표·큰따옴표·줄바꿈이 있는 셀은 큰따옴표로 감싸고 안의 큰따옴표는 두 번 쓴다(RFC 4180).
// - 제어문자는 text.js stripControlChars 로 지운다(탭·줄바꿈은 남는다 → 위 규칙으로 인용).
// - UTF-8 BOM 을 붙여 Excel 이 한글을 깨뜨리지 않게 한다. 줄 끝은 \r\n.
// - 파일 이름은 export.js safeFilename 을 거친다.
import { stripControlChars } from '../text.js';
import { safeFilename } from '../export.js';
import { formatDateTime } from '../format.js';
import { STATUS_LABELS, GRADE_LABELS } from '../components/status-badge.js';

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTE = /[",\r\n]/;

/**
 * 셀 하나를 CSV 문자열로.
 * @param {any} value
 * @returns {string}
 */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // 수식 판정은 제어문자 제거 전에 한다(\t·\r 시작 검사). 그다음 제어문자 제거.
  if (FORMULA_START.test(s)) s = `'${s}`;
  s = stripControlChars(s);
  if (FORMULA_START.test(s)) s = `'${s}`; // 제거 뒤 새로 드러난 시작 문자도 막는다
  return NEEDS_QUOTE.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * 머리글 + 행 → CSV 문자열(BOM 포함).
 * @param {string[]} headers
 * @param {Array<Array<any>>} rows
 * @returns {string}
 */
export function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

export const PROJECT_CSV_HEADERS = Object.freeze(['작업 ID', '작업명', '소유자 이름', '소유자 이메일', '부서', '상태', '등급', '생성 시각', '수정 시각', '삭제 시각']);

/**
 * 계약 #57 행 → CSV 행
 * @param {object} r
 */
export function projectCsvRow(r) {
  return [
    r.id,
    r.task_name,
    r.owner_name,
    r.owner_email,
    r.department_name,
    STATUS_LABELS[r.status] ?? r.status,
    r.grade ? (GRADE_LABELS[r.grade] ?? r.grade) : '',
    r.created_at ? formatDateTime(r.created_at) : '',
    r.updated_at ? formatDateTime(r.updated_at) : '',
    r.deleted_at ? formatDateTime(r.deleted_at) : '',
  ];
}

/** 작업 목록 CSV 문자열 */
export function projectsCsv(rows) {
  return toCsv(PROJECT_CSV_HEADERS, rows.map(projectCsvRow));
}

/** 내려받기 파일 이름: 작업목록_YYYYMMDD-HHMM.csv */
export function projectsCsvFilename(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
  return `${safeFilename(`작업목록_${stamp}`, '작업목록')}.csv`;
}

/**
 * CSV 내려받기 (export.js 와 같은 방식: 화면에 붙이지 않는 <a> → click → 제거, blob 주소 1초 뒤 해제).
 * @param {string} filename
 * @param {string} csvText
 */
export function downloadCsv(filename, csvText) {
  const name = /\.csv$/i.test(filename) ? filename : `${filename}.csv`;
  const url = URL.createObjectURL(new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.hidden = true;
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
