// 결과 내보내기 (M3b-2 T24, PRD-04·SEC-03)
//
// - Markdown: 원문 Markdown 을 그대로 .md 파일로 (text/markdown; charset=utf-8).
// - HTML: render.js markdownToSafeHtml()(화면과 같은 정화 결과)을 스크립트 없는 독립 파일에 넣는다.
//   파일 안 CSP `default-src 'none'; style-src 'unsafe-inline'` → 외부 요청·스크립트·이미지 0, 인라인 style 만 허용.
//   만든 문자열에 스크립트·이벤트 속성 모양이 있으면 내려받지 않는다(마지막 점검).
// - 파일 이름은 safeFilename() 으로 금지 문자·제어문자·예약 이름을 지운다.
// - 내려받기용 <a> 는 화면에 붙이지 않고 click() 뒤 바로 지운다. blob: 주소는 1초 뒤 해제한다.
import { markdownToSafeHtml, escapeHtml } from './render.js';
import { stripControlChars } from './text.js';

/** 파일 이름 최대 길이(확장자 제외, 코드 포인트) */
const NAME_MAX = 80;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/**
 * 파일 이름 정리: 제어문자·경로 구분자·Windows 금지 문자(\ / : * ? " < > |) 제거, 공백 정리,
 * 앞뒤 점·공백 제거, 예약 이름 회피, 80자 제한. 비면 fallback.
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string}
 */
export function safeFilename(name, fallback = '문서') {
  let s = stripControlChars(name)
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  s = Array.from(s).slice(0, NAME_MAX).join('').trim();
  if (!s || WINDOWS_RESERVED.test(s)) return fallback;
  return s;
}

function versionPart(version) {
  const v = Number(version);
  return Number.isInteger(v) && v > 0 ? `_v${v}` : '';
}

/**
 * PRD 파일 이름: `업무명_PRD_v{n}.md|html` (T27 규칙)
 * @param {string} taskName @param {number} version @param {'md'|'html'} ext
 */
export function prdFilename(taskName, version, ext) {
  return `${safeFilename(taskName, '업무')}_PRD${versionPart(version)}.${ext === 'html' ? 'html' : 'md'}`;
}

/**
 * 부적합 리포트 파일 이름: `업무명_부적합리포트_v{n}.md`
 * @param {string} taskName @param {number} version
 */
export function reportFilename(taskName, version) {
  return `${safeFilename(taskName, '업무')}_부적합리포트${versionPart(version)}.md`;
}

function triggerDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; // blob: 주소 — 코드가 만든 값이므로 safeUrl 대상이 아니다
  a.download = filename;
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

/**
 * Markdown 파일 내려받기.
 * @param {string} filename safeFilename 을 거친 이름 권장(여기서도 한 번 더 정리)
 * @param {string} markdown
 */
export function downloadMarkdown(filename, markdown) {
  const name = ensureExt(filename, 'md');
  triggerDownload(name, new Blob([String(markdown ?? '')], { type: 'text/markdown;charset=utf-8' }));
}

function ensureExt(filename, ext) {
  const raw = String(filename ?? '');
  const base = raw.toLowerCase().endsWith(`.${ext}`) ? raw.slice(0, -(ext.length + 1)) : raw;
  return `${safeFilename(base)}.${ext}`;
}

/** 독립 HTML 안 CSP (스크립트·외부 요청 없음) */
export const EXPORT_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const EXPORT_STYLE = `
:root{--bg:#faf9f7;--surface:#fff;--border:#e7e5e0;--text:#1f1e1c;--muted:#6b6862;--accent:#c96442}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.7 "Pretendard",system-ui,-apple-system,"Segoe UI","Malgun Gothic",sans-serif}
main{max-width:860px;margin:32px auto;padding:32px 40px;background:var(--surface);border:1px solid var(--border);border-radius:12px}
header{border-bottom:1px solid var(--border);margin-bottom:24px;padding-bottom:12px}
header h1{margin:0 0 4px;font-size:1.6rem}
header p{margin:0;color:var(--muted);font-size:.9rem}
h1,h2,h3,h4{line-height:1.35;margin:1.6em 0 .6em}
h2{border-bottom:1px solid var(--border);padding-bottom:4px}
a{color:var(--accent);word-break:break-all}
table{border-collapse:collapse;width:100%;margin:1em 0;font-size:.95rem}
th,td{border:1px solid var(--border);padding:6px 10px;vertical-align:top;text-align:left}
th{background:#f6e7e1}
code{background:#f3f1ed;padding:1px 4px;border-radius:4px;font-size:.92em}
pre{background:#f3f1ed;padding:12px;border-radius:8px;overflow:auto;white-space:pre-wrap;word-break:break-word}
pre code{background:none;padding:0}
blockquote{margin:1em 0;padding:4px 16px;border-left:4px solid var(--border);color:var(--muted)}
@media print{body{background:#fff}main{border:0;margin:0;max-width:none}}
`;

/** 스크립트·이벤트 속성·위험 스킴 모양 검사 (직렬화 규칙상 나올 수 없지만 마지막 점검) */
const ACTIVE_CONTENT_RE = /<\s*(script|iframe|object|embed|svg|math|img|form|link|base)\b|\son[a-z]+\s*=|(href|src)\s*=\s*["']?\s*(javascript|data|vbscript):/i;

/**
 * 스크립트 없는 독립 HTML 문서 문자열을 만든다.
 * @param {{ title: string, markdown: string, meta?: string[] }} input meta: 머리에 한 줄씩 보일 글(예: "버전 v3 · 승인 2026-12-15")
 * @returns {Promise<string>}
 */
export async function buildStandaloneHtml({ title, markdown, meta = [] }) {
  const body = await markdownToSafeHtml(markdown);
  const safeTitle = escapeHtml(stripControlChars(title).slice(0, 200) || '문서');
  const metaHtml = (Array.isArray(meta) ? meta : [])
    .slice(0, 5)
    .map((m) => `<p>${escapeHtml(stripControlChars(m).slice(0, 300))}</p>`)
    .join('');
  const html = [
    '<!doctype html>',
    '<html lang="ko">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${EXPORT_HTML_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${safeTitle}</title>`,
    `<style>${EXPORT_STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<header><h1>${safeTitle}</h1>${metaHtml}</header>`,
    body,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
  if (ACTIVE_CONTENT_RE.test(html)) throw new Error('export: 활성 콘텐츠가 감지되어 내보내기를 중단했습니다');
  return html;
}

/**
 * 독립 HTML 내려받기. 실패하면 { error } 를 돌려준다(화면이 안내).
 * @param {string} filename
 * @param {{ title: string, markdown: string, meta?: string[] }} input
 * @returns {Promise<{ error: null|{ code: string, message: string } }>}
 */
export async function downloadHtml(filename, input) {
  try {
    const html = await buildStandaloneHtml(input);
    triggerDownload(ensureExt(filename, 'html'), new Blob([html], { type: 'text/html;charset=utf-8' }));
    return { error: null };
  } catch (e) {
    console.error('[export:html]', e?.name ?? 'Error');
    return { error: { code: 'export_failed', message: 'HTML 파일을 만들지 못했습니다. Markdown 으로 내려받아 주세요' } };
  }
}
