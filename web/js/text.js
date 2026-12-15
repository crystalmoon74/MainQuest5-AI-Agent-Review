// 텍스트 정리 공통 유틸 (SEC-F-22, M3b-2 T34)
//
// 사용자가 붙여 넣은 텍스트에 NUL 등 제어문자가 섞이면, PostgREST 가 RPC 인자 JSON 을 바꾸는 단계에서
// 22P05 로 거부하면서 직전 입력 약 50자(원문)를 Postgres 오류 로그 CONTEXT 에 남긴다.
// 그래서 사용자 텍스트를 서버로 보내는 모든 호출은 api.js 안에서 보내기 직전에 이 함수를 지난다.
// (화면 쪽에서 미리 지워도 되며, 같은 함수를 두 번 적용해도 결과는 같다 — 멱등.)
//
// 남은 위험(C25 (a), 수용): REST 를 직접 호출하는 비 UI 클라이언트는 이 경로를 지나지 않는다.

// 제어문자: C0(탭·줄바꿈 제외)·DEL·C1, 그리고 BOM(U+FEFF).
const CONTROL_RE = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F' + String.fromCharCode(0xfeff) + ']', 'g');
/** 줄·문단 구분자 U+2028·U+2029 → 줄바꿈 */
const LINE_SEP_RE = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
/** 짝 없는 서로게이트 (JSON 직렬화·DB 저장에서 깨지는 문자) */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * 저장·전송 전 텍스트 정리: 줄바꿈을 \n 으로 맞추고 제어문자·짝 없는 서로게이트를 지운다.
 * null·undefined 는 빈 문자열이 된다.
 * @param {string} value
 * @returns {string}
 */
export function stripControlChars(value) {
  return String(value ?? '')
    .replace(LONE_SURROGATE_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(LINE_SEP_RE, '\n')
    .replace(CONTROL_RE, '');
}

/**
 * null·undefined 는 그대로 두고 문자열만 정리한다(선택 인자용).
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function stripOrNull(value) {
  if (value === null || value === undefined) return null;
  return stripControlChars(value);
}
