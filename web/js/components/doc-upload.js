// STEP 1 참고문서 (M3b-2 T25, AGT-01·SEC-04·SEC-09)
//
// 흐름: 파일 선택(.pdf/.docx/.txt/.md, 10MB) 또는 텍스트 붙여넣기 → 브라우저에서 텍스트 추출 → 글자 수·합계 확인
//       → "문서 추가" → api.addDocument(서버가 마스킹 후 저장, 원문은 저장하지 않음) → 탐지 건수 표시 → 목록 갱신.
// - 파일 원본은 서버로 보내지 않는다. 추출한 텍스트만 add_document 본문으로 보낸다.
// - 추출 텍스트·파일 이름·서버 응답은 모두 textContent 로만 넣는다(SEC-03).
// - 응답의 마스킹 본문은 표시·보관하지 않는다(마스킹 결과는 mask-preview 패널이 mask_preview 로 보여 준다).
// - 라이브러리: web/vendor/ 의 버전 고정 사본(pdf.js 워커는 같은 출처 .mjs, CSP worker-src 'self').
import { h, mount, notice, setText } from '../render.js';
import { confirmDialog } from './confirm-dialog.js';
import { DOC_LIMITS, DOC_TYPE_TAGS, charLength } from '../api.js';
import { stripControlChars } from '../text.js';
import { formatDateTime } from '../format.js';

const PDFJS_URL = '../../vendor/pdfjs-6.5.438/pdf.min.mjs';
const PDFJS_WORKER_URL = new URL('../../vendor/pdfjs-6.5.438/pdf.worker.min.mjs', import.meta.url).href;
const MAMMOTH_URL = '../../vendor/mammoth-1.13.1/mammoth.browser.min.js';

/** 쪽당 평균 글자 수가 이보다 적으면 스캔(이미지) PDF 로 본다 */
const SCAN_CHARS_PER_PAGE = 20;
/** PDF 최대 처리 쪽수 (넘으면 앞부분만) */
const PDF_MAX_PAGES = 500;

export const TYPE_TAG_LABELS = Object.freeze({ sop: '업무 절차(SOP)', policy: '규정·정책', manual: '매뉴얼', other: '기타' });
export const PII_LABELS = Object.freeze({ rrn: '주민번호', phone: '전화번호', email: '이메일', account: '계좌번호', card: '카드번호', passport: '여권번호' });
const SOURCE_LABELS = { pdf: 'PDF', docx: 'Word', txt: '텍스트', md: 'Markdown', paste: '붙여넣기' };

const ACCEPT = '.pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown';

/** findings → "전화번호 2 · 이메일 1" (없으면 "탐지 0건") */
export function findingsText(findings) {
  const list = Array.isArray(findings) ? findings.filter((f) => f.count > 0) : [];
  if (list.length === 0) return '탐지 0건';
  return list.map((f) => `${PII_LABELS[f.type] ?? f.type} ${f.count}`).join(' · ');
}

export function findingsTotal(findings) {
  return (Array.isArray(findings) ? findings : []).reduce((n, f) => n + (Number(f.count) || 0), 0);
}

const fmt = (n) => Number(n || 0).toLocaleString('ko-KR');

/** 확장자 → source */
function sourceOf(file) {
  const m = /\.([a-z0-9]+)$/i.exec(file.name || '');
  const ext = m ? m[1].toLowerCase() : '';
  return ['pdf', 'docx', 'txt', 'md'].includes(ext) ? ext : null;
}

class ExtractError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS_URL)
      .then((mod) => {
        mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        return mod;
      })
      .catch((e) => {
        pdfjsPromise = null;
        throw e;
      });
  }
  return pdfjsPromise;
}

let mammothPromise = null;
function loadMammoth() {
  if (!mammothPromise) {
    // UMD 빌드: 동적 import 하면 window.mammoth 에 붙는다.
    mammothPromise = import(MAMMOTH_URL)
      .then(() => {
        if (!window.mammoth || typeof window.mammoth.extractRawText !== 'function') throw new Error('mammoth 형태가 예상과 다릅니다');
        return window.mammoth;
      })
      .catch((e) => {
        mammothPromise = null;
        throw e;
      });
  }
  return mammothPromise;
}

async function extractPdf(buf, onProgress) {
  const pdfjs = await loadPdfjs();
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true }).promise;
  } catch (e) {
    if (e?.name === 'PasswordException') throw new ExtractError('encrypted', '암호가 걸린 PDF는 읽을 수 없습니다. 암호를 푼 파일을 올리거나 텍스트를 붙여 넣어 주세요.');
    throw new ExtractError('unreadable', 'PDF를 읽지 못했습니다. 파일이 손상되지 않았는지 확인하거나 텍스트를 붙여 넣어 주세요.');
  }
  try {
    const pages = Math.min(doc.numPages, PDF_MAX_PAGES);
    const parts = [];
    let chars = 0;
    for (let i = 1; i <= pages; i += 1) {
      onProgress?.(`PDF 읽는 중… ${i}/${pages}쪽`);
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let line = '';
      for (const item of tc.items) {
        if (typeof item.str !== 'string') continue;
        line += item.str;
        if (item.hasEOL) line += '\n';
      }
      page.cleanup?.();
      parts.push(line.trim());
      chars += line.length;
      if (chars > DOC_LIMITS.maxChars * 2) break; // 한도를 크게 넘으면 더 읽지 않는다(어차피 거부)
    }
    const text = parts.join('\n\n');
    const visible = text.replace(/\s+/g, '').length;
    if (visible < SCAN_CHARS_PER_PAGE * Math.max(1, Math.min(pages, parts.length))) {
      throw new ExtractError('scanned', '텍스트가 거의 없는 PDF입니다(스캔·이미지 문서로 보입니다). 문자 인식(OCR)은 지원하지 않으니 내용을 텍스트로 붙여 넣어 주세요.');
    }
    return { text, pages: doc.numPages, truncatedPages: doc.numPages > pages };
  } finally {
    doc.destroy?.();
  }
}

async function extractDocx(buf) {
  const mammoth = await loadMammoth();
  try {
    const res = await mammoth.extractRawText({ arrayBuffer: buf });
    return { text: String(res?.value ?? '') };
  } catch {
    throw new ExtractError('unreadable', 'Word 문서를 읽지 못했습니다. .docx 파일인지 확인하거나 텍스트를 붙여 넣어 주세요(.doc 는 지원하지 않습니다).');
  }
}

function decodeText(buf) {
  const bytes = new Uint8Array(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // 한국어 Windows 메모장의 ANSI(CP949) 파일
    try {
      return new TextDecoder('euc-kr').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

/**
 * 파일 → 텍스트 (브라우저 안에서만).
 * @returns {Promise<{ text: string, source: string, pages?: number, truncatedPages?: boolean }>}
 */
export async function extractFileText(file, onProgress) {
  const source = sourceOf(file);
  if (!source) throw new ExtractError('type', '지원하는 형식은 PDF·DOCX·TXT·MD입니다.');
  if (file.size > DOC_LIMITS.maxFileBytes) throw new ExtractError('size', '파일 하나는 10MB까지 올릴 수 있습니다.');
  onProgress?.('파일 읽는 중…');
  const buf = await file.arrayBuffer();
  let out;
  if (source === 'pdf') out = await extractPdf(buf, onProgress);
  else if (source === 'docx') out = await extractDocx(buf);
  else out = { text: decodeText(buf) };
  const text = stripControlChars(out.text).replace(/^﻿/, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  if (!text) throw new ExtractError('empty', '문서에서 텍스트를 찾지 못했습니다. 스캔·암호화 문서라면 텍스트를 붙여 넣어 주세요.');
  return { ...out, text, source };
}

/**
 * 참고문서 영역.
 * @param {{ api: object, projectId: string, getStates: () => Array, beforeChange?: () => Promise<any>,
 *   onChanged?: () => void, isStale?: () => boolean }} opts
 *   beforeChange: 추가·삭제 전에 STEP 1 입력을 먼저 저장(자동 저장과 엇갈리지 않게)
 *   onChanged: 추가·삭제 뒤(단계 상태·미리보기 갱신)
 * @returns {{ el: HTMLElement, refresh: () => Promise<void> }}
 */
export function createDocUpload({ api, projectId, getStates, beforeChange, onChanged, isStale = () => false }) {
  let docs = [];
  let busy = false;
  let pending = null; // { name, source, mime, byteSize, text, chars, note }

  const listEl = h('ul', { class: 'doc-list' });
  const summaryEl = h('p', { class: 'doc-upload__summary', 'aria-live': 'polite' });
  const msgSlot = h('div', { class: 'message-slot', 'aria-live': 'polite' });
  const progressEl = h('p', { class: 'doc-upload__progress', hidden: true });

  // ---- 파일 선택 ----
  const fileInput = h('input', { class: 'doc-upload__file', type: 'file', accept: ACCEPT, id: `doc-file-${projectId.slice(0, 8)}` });
  const fileLabel = h('label', { class: 'btn btn--ghost btn--sm', for: fileInput.id }, '파일 선택');
  const pasteToggle = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', 'aria-expanded': 'false' }, '텍스트 붙여넣기');

  // ---- 붙여넣기 ----
  const pasteName = h('input', { class: 'input', type: 'text', maxlength: String(DOC_LIMITS.filename), value: '붙여넣은 텍스트', autocomplete: 'off' });
  const pasteText = h('textarea', { class: 'input textarea', rows: '8', maxlength: String(DOC_LIMITS.maxChars), placeholder: '문서 내용을 붙여 넣어 주세요(최대 100,000자).' });
  const pasteCount = h('span', { class: 'counter' });
  const pasteUse = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '이 텍스트로 준비');
  const pasteBox = h(
    'div',
    { class: 'doc-paste', hidden: true },
    h('label', { class: 'field__label', for: (pasteName.id = `doc-pname-${projectId.slice(0, 8)}`) }, '문서 이름'),
    pasteName,
    h('label', { class: 'field__label', for: (pasteText.id = `doc-ptext-${projectId.slice(0, 8)}`) }, '내용'),
    pasteText,
    h('div', { class: 'doc-paste__foot' }, pasteCount, pasteUse),
  );
  const updatePasteCount = () => {
    const n = charLength(pasteText.value);
    setText(pasteCount, `${fmt(n)} / ${fmt(DOC_LIMITS.maxChars)}자`);
    pasteCount.classList.toggle('counter--near', n >= DOC_LIMITS.maxChars * 0.9);
  };
  updatePasteCount();

  // ---- 준비된 문서(추가 전) ----
  const tagSelect = h(
    'select',
    { class: 'select', id: `doc-tag-${projectId.slice(0, 8)}` },
    DOC_TYPE_TAGS.map((t) => h('option', { value: t }, TYPE_TAG_LABELS[t])),
  );
  tagSelect.value = 'sop';
  const pendingInfo = h('div', { class: 'doc-pending__info' });
  const addBtn = h('button', { class: 'btn btn--primary btn--sm', type: 'button' }, '문서 추가');
  const cancelBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '취소');
  const pendingBox = h(
    'div',
    { class: 'doc-pending', hidden: true },
    pendingInfo,
    h('div', { class: 'doc-pending__row' }, h('label', { class: 'field__label', for: tagSelect.id }, '문서 유형'), tagSelect),
    h('div', { class: 'btn-row' }, addBtn, cancelBtn),
  );

  const totalChars = () => docs.reduce((n, d) => n + (Number(d.chars) || 0), 0);

  function setBusyState(on, text) {
    busy = on;
    for (const el of [fileInput, pasteToggle, pasteUse, addBtn, cancelBtn, tagSelect]) el.disabled = on;
    fileLabel.classList.toggle('is-disabled', on || docs.length >= DOC_LIMITS.maxDocs);
    progressEl.hidden = !on || !text;
    setText(progressEl, text ?? '');
    for (const b of listEl.querySelectorAll('button')) b.disabled = on;
  }

  function drawSummary() {
    const full = docs.length >= DOC_LIMITS.maxDocs;
    setText(summaryEl, `${docs.length} / ${DOC_LIMITS.maxDocs}개 · 합계 ${fmt(totalChars())} / ${fmt(DOC_LIMITS.totalChars)}자 (마스킹 후 기준)`);
    fileInput.disabled = busy || full;
    pasteToggle.disabled = busy || full;
    fileLabel.classList.toggle('is-disabled', busy || full);
    fileLabel.setAttribute('aria-disabled', full ? 'true' : 'false');
  }

  function drawList() {
    if (docs.length === 0) {
      mount(listEl, h('li', { class: 'doc-list__empty' }, '추가한 참고문서가 없습니다.'));
    } else {
      mount(
        listEl,
        docs.map((d) =>
          h(
            'li',
            { class: 'doc-item' },
            h(
              'div',
              { class: 'doc-item__main' },
              h('span', { class: 'doc-item__name' }, d.filename),
              h(
                'span',
                { class: 'doc-item__meta' },
                `${TYPE_TAG_LABELS[d.type_tag] ?? d.type_tag} · ${SOURCE_LABELS[d.source] ?? d.source} · ${fmt(d.chars)}자 · ${formatDateTime(d.created_at)}`,
              ),
              h('span', { class: findingsTotal(d.findings) > 0 ? 'doc-item__pii doc-item__pii--found' : 'doc-item__pii' }, `개인정보 마스킹: ${findingsText(d.findings)}`),
            ),
            h('button', { class: 'btn btn--danger-text btn--sm', type: 'button', disabled: busy, onClick: () => removeDoc(d) }, '삭제'),
          ),
        ),
      );
    }
    drawSummary();
  }

  function showMsg(type, text) {
    mount(msgSlot, notice(type, text));
  }

  function clearPending() {
    pending = null;
    pendingBox.hidden = true;
    fileInput.value = '';
  }

  /** 분석이 있으면 다시 분석·승인이 필요하다는 확인 */
  async function confirmImpact(action) {
    const s2 = (getStates?.() ?? [])[1];
    if (!s2?.artifact_id) return true;
    const approved = !!s2.approved_at;
    return confirmDialog({
      title: `참고문서 ${action}`,
      body: [
        h('p', {}, `문서를 ${action}하면 STEP 2 분석을 다시 실행해야 합니다(↻).`),
        approved ? h('p', {}, '이미 승인 ①을 마쳤으므로 다시 분석한 뒤 승인 ①을 다시 받아야 하고, 뒤 단계(판정·PRD)도 다시 진행해야 합니다.') : null,
      ],
      confirmText: `${action}`,
      danger: action === '삭제',
    });
  }

  function preparePending(p) {
    const chars = charLength(p.text);
    const total = totalChars();
    const issues = [];
    if (chars > DOC_LIMITS.maxChars) issues.push(`문서 하나는 ${fmt(DOC_LIMITS.maxChars)}자까지입니다(지금 ${fmt(chars)}자). 필요한 부분만 붙여 넣어 주세요.`);
    else if (total + chars > DOC_LIMITS.totalChars) issues.push(`참고문서 합계는 ${fmt(DOC_LIMITS.totalChars)}자까지입니다(지금 ${fmt(total)}자 + 이 문서 ${fmt(chars)}자).`);
    if (issues.length) {
      showMsg('err', issues.join(' '));
      clearPending();
      return;
    }
    pending = { ...p, chars };
    mount(
      pendingInfo,
      h('p', { class: 'doc-pending__name' }, p.name),
      h('p', { class: 'field__hint' }, `${SOURCE_LABELS[p.source]} · 추출 ${fmt(chars)}자${p.pages ? ` · ${fmt(p.pages)}쪽` : ''} · 추가하면 합계 약 ${fmt(total + chars)}자`),
      p.note ? notice('warn', p.note) : null,
      h('p', { class: 'field__hint' }, '“문서 추가”를 누르면 추출한 텍스트만 서버로 보내고, 서버가 개인정보를 마스킹한 뒤 저장합니다. 원본 파일과 원문은 저장하지 않습니다.'),
    );
    if (p.source === 'paste') tagSelect.value = 'other';
    pendingBox.hidden = false;
    msgSlot.replaceChildren();
    addBtn.focus();
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file || busy) return;
    if (docs.length >= DOC_LIMITS.maxDocs) {
      showMsg('err', `참고문서는 ${DOC_LIMITS.maxDocs}개까지 추가할 수 있습니다.`);
      fileInput.value = '';
      return;
    }
    clearPending();
    msgSlot.replaceChildren();
    setBusyState(true, '파일 읽는 중…');
    try {
      const out = await extractFileText(file, (t) => setText(progressEl, t));
      if (isStale()) return;
      const note = out.truncatedPages ? `PDF가 길어 앞 ${PDF_MAX_PAGES}쪽만 읽었습니다.` : null;
      preparePending({ name: stripControlChars(file.name).slice(0, DOC_LIMITS.filename), source: out.source, mime: file.type || '', byteSize: file.size, text: out.text, pages: out.pages, note });
    } catch (e) {
      console.error('[doc-upload:extract]', e?.code ?? e?.name ?? 'Error');
      const msg = e instanceof ExtractError ? e.message : '문서를 읽지 못했습니다. 텍스트를 붙여 넣어 주세요.';
      showMsg(e?.code === 'scanned' || e?.code === 'encrypted' || e?.code === 'empty' ? 'warn' : 'err', msg);
      if (e?.code === 'scanned' || e?.code === 'encrypted' || e?.code === 'empty' || e?.code === 'unreadable') openPaste();
      fileInput.value = '';
    } finally {
      setBusyState(false);
      drawSummary();
    }
  });

  function openPaste() {
    pasteBox.hidden = false;
    pasteToggle.setAttribute('aria-expanded', 'true');
  }
  pasteToggle.addEventListener('click', () => {
    const open = pasteBox.hidden;
    pasteBox.hidden = !open;
    pasteToggle.setAttribute('aria-expanded', String(open));
    if (open) pasteText.focus();
  });
  pasteText.addEventListener('input', updatePasteCount);
  pasteUse.addEventListener('click', () => {
    const text = stripControlChars(pasteText.value).trim();
    const name = stripControlChars(pasteName.value).trim() || '붙여넣은 텍스트';
    if (!text) {
      showMsg('err', '붙여 넣은 내용이 없습니다.');
      return;
    }
    const bytes = new TextEncoder().encode(text).length;
    preparePending({ name: name.slice(0, DOC_LIMITS.filename), source: 'paste', mime: 'text/plain', byteSize: Math.min(bytes, DOC_LIMITS.maxFileBytes), text });
  });
  cancelBtn.addEventListener('click', () => {
    clearPending();
    msgSlot.replaceChildren();
  });

  addBtn.addEventListener('click', async () => {
    if (!pending || busy) return;
    if (!(await confirmImpact('추가'))) return;
    const p = pending;
    setBusyState(true, '문서를 보내고 개인정보를 마스킹하는 중…');
    try {
      if (beforeChange) await beforeChange();
      const { data, error } = await api.addDocument({
        projectId,
        filename: p.name,
        source: p.source,
        mime: p.mime,
        typeTag: tagSelect.value,
        byteSize: p.byteSize,
        text: p.text,
      });
      if (isStale()) return;
      if (error) {
        showMsg('err', error.message);
        return;
      }
      clearPending();
      if (p.source === 'paste') {
        pasteText.value = '';
        updatePasteCount();
      }
      const d = data.document;
      showMsg(
        findingsTotal(d.findings) > 0 ? 'warn' : 'ok',
        `“${d.filename}”을(를) 추가했습니다. 저장 ${fmt(d.chars)}자 · 개인정보 마스킹: ${findingsText(d.findings)}. 마스킹 결과는 아래 “LLM 전송 미리보기”에서 확인할 수 있습니다.`,
      );
      await refresh();
      onChanged?.();
    } finally {
      setBusyState(false);
      drawSummary();
    }
  });

  async function removeDoc(d) {
    if (busy) return;
    const ok = (getStates?.() ?? [])[1]?.artifact_id
      ? await confirmImpact('삭제')
      : await confirmDialog({ title: '참고문서 삭제', body: h('p', {}, `“${d.filename}”을(를) 삭제할까요? 저장된 마스킹 텍스트도 지워집니다.`), confirmText: '삭제', danger: true });
    if (!ok) return;
    setBusyState(true, '삭제하는 중…');
    try {
      if (beforeChange) await beforeChange();
      const { error } = await api.deleteDocument(d.id);
      if (isStale()) return;
      if (error) {
        showMsg('err', error.message);
        return;
      }
      showMsg('ok', `“${d.filename}”을(를) 삭제했습니다.`);
      await refresh();
      onChanged?.();
    } finally {
      setBusyState(false);
      drawSummary();
    }
  }

  async function refresh() {
    const { data, error } = await api.listDocuments(projectId);
    if (isStale()) return;
    if (error) {
      mount(listEl, h('li', { class: 'doc-list__empty' }, notice('err', error.message)));
      return;
    }
    docs = data;
    drawList();
  }

  const el = h(
    'div',
    { class: 'doc-upload' },
    h(
      'p',
      { class: 'field__hint' },
      'PDF·DOCX·TXT·MD(파일당 10MB, 최대 5개, 합계 100,000자). 텍스트는 브라우저에서 추출하며, 스캔한 PDF(이미지)는 읽지 못하니 텍스트를 붙여 넣어 주세요.',
    ),
    h('div', { class: 'doc-upload__actions' }, fileInput, fileLabel, pasteToggle, summaryEl),
    progressEl,
    pasteBox,
    pendingBox,
    msgSlot,
    listEl,
  );
  drawList();
  return { el, refresh };
}
