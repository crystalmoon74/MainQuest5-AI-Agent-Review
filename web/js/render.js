// 안전한 렌더링 유틸 (PRD SEC-03, frontend-conventions §4)
//
// 원칙
// - 모든 화면은 이 파일의 h() 로 DOM 노드를 만든다. 문자열은 항상 텍스트 노드(textContent)로 들어간다.
// - HTML 문자열을 DOM 에 직접 넣는 속성/메서드(inner/outer HTML 대입, insertAdjacent-HTML, document 쓰기)는 쓰지 않는다.
// - 이벤트 핸들러는 함수로만 받고 addEventListener 로 연결한다. 문자열 on* 속성은 거부한다.
// - 링크 주소는 safeUrl() 로 검사한다 (javascript:, data: 등 차단).
// - Markdown(LLM 출력·사용자 입력)은 이 파일의 renderMarkdown()/markdownToSafeHtml() 로만 HTML 이 된다(M3b-2 T24):
//   marked(raw HTML 은 글자로 이스케이프) → DOMPurify(허용 목록) → 이 파일의 2차 허용 목록 재구성(createElement).
//   HTML 문자열을 DOM 에 대입하는 코드는 이 파일에도 없다. DOMPurify 가 돌려준 DocumentFragment 를 걸어 다니며
//   허용 태그·속성만 새 노드로 다시 만든다. 링크는 safeLinkUrl()(http·https·mailto 절대 주소만) + rel="noopener noreferrer nofollow",
//   target 은 두지 않는다(SEC-F-08).

const BLOCKED_PROP = /^(inner|outer)html$|^srcdoc$/i;
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href']);

/**
 * 앱 화면(코드가 만든 링크)용 주소 검사. 허용: 같은 출처 상대 경로, #해시, http(s) 절대 주소(외부 링크 허용), mailto.
 * 스크립트 실행 스킴(javascript:, data:, vbscript: 등)은 '#'.
 * SEC-F-08: 이 함수는 "외부 링크 차단" 수단이 아니다(http(s) 를 허용한다). LLM·사용자 텍스트에서 나온 링크는
 * 이 함수가 아니라 safeLinkUrl() 을 쓴다(renderMarkdown 이 그렇게 한다).
 * 역슬래시가 들어간 값과 '//'·'/\' 로 시작하는 값은 브라우저가 다른 호스트로 해석할 수 있어 '#' 로 바꾼다.
 * @param {string} url
 * @returns {string} 안전하면 원래 값, 아니면 '#'
 */
export function safeUrl(url) {
  const value = String(url ?? '').trim();
  if (value === '') return '#';
  if (value.includes('\\')) return '#';
  if (value.startsWith('#') || value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) {
    // 프로토콜 상대 URL(//evil) 은 허용하지 않는다.
    return value.startsWith('//') ? '#' : value;
  }
  try {
    const parsed = new URL(value, window.location.href);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return value;
  } catch {
    /* 잘못된 URL */
  }
  return '#';
}

function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

/**
 * 요소 생성기.
 *   h('button', { class: 'btn', type: 'button', onClick: fn }, '저장')
 * attrs
 *   - class / className: 클래스 문자열
 *   - text: textContent 로 설정
 *   - on<Event>: 함수만 허용 (addEventListener)
 *   - dataset: { key: value }
 *   - value / checked / disabled / selected / hidden: DOM 속성으로 설정
 *   - 그 외: setAttribute (false/null/undefined 는 생략, true 는 빈 값)
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {...any} children 문자열·숫자(텍스트로 처리), Node, 배열, null
 * @returns {HTMLElement}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs ?? {})) {
    if (BLOCKED_PROP.test(key)) {
      throw new Error(`render.h: '${key}' 는 사용할 수 없습니다 (SEC-03)`);
    }
    if (val === null || val === undefined || val === false) continue;

    if (key === 'class' || key === 'className') {
      el.className = String(val);
    } else if (key === 'text') {
      el.textContent = String(val);
    } else if (key === 'dataset') {
      for (const [dk, dv] of Object.entries(val)) el.dataset[dk] = String(dv);
    } else if (/^on[A-Z]/.test(key)) {
      if (typeof val !== 'function') throw new Error(`render.h: ${key} 는 함수여야 합니다`);
      el.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (/^on/i.test(key)) {
      throw new Error(`render.h: 문자열 이벤트 속성 '${key}' 는 사용할 수 없습니다`);
    } else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') {
      el[key] = val;
    } else if (key === 'style') {
      throw new Error('render.h: style 속성 대신 CSS 클래스를 사용하세요 (CSP)');
    } else {
      const strVal = val === true ? '' : String(val);
      el.setAttribute(key, URL_ATTRS.has(key.toLowerCase()) ? safeUrl(strVal) : strVal);
    }
  }
  appendChildren(el, children);
  return el;
}

/** 컨테이너 내용을 비우고 새 노드로 교체한다. */
export function mount(container, ...children) {
  container.replaceChildren();
  appendChildren(container, children);
}

/** 텍스트만 설정 (기존 자식 제거). */
export function setText(el, text) {
  el.textContent = text === null || text === undefined ? '' : String(text);
}

let idSeq = 0;
/** 접근성 연결용 고유 id */
export function uid(prefix = 'f') {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

/**
 * 안내 메시지 상자. type: info | ok | warn | err
 * 오류(err)와 경고(warn)는 role="alert" 로 스크린리더에 즉시 읽힌다.
 * @param {'info'|'ok'|'warn'|'err'} type
 * @param {string|Node|Array} content
 */
export function notice(type, content) {
  const role = type === 'err' || type === 'warn' ? 'alert' : 'status';
  return h('div', { class: `notice notice--${type}`, role }, content);
}

/**
 * 메시지 슬롯: 폼 위에 하나 두고 show/clear 로 갱신한다.
 */
export function messageSlot() {
  const el = h('div', { class: 'message-slot' });
  return {
    el,
    show(type, content) {
      mount(el, notice(type, content));
    },
    clear() {
      el.replaceChildren();
    },
  };
}

/**
 * 라벨·입력·힌트·오류가 묶인 폼 필드.
 * @param {object} opts
 * @param {string} opts.label
 * @param {HTMLElement} opts.control input/select 요소 (id 가 없으면 부여)
 * @param {string} [opts.hint]
 * @param {boolean} [opts.required]
 * @returns {{ el: HTMLElement, control: HTMLElement, setError: (msg?: string) => void }}
 */
export function field({ label, control, hint, required = false }) {
  if (!control.id) control.id = uid('in');
  const hintId = hint ? uid('hint') : null;
  const errId = uid('err');
  const errEl = h('div', { class: 'field__error', id: errId, hidden: true });
  const describedBy = [hintId, errId].filter(Boolean).join(' ');
  control.setAttribute('aria-describedby', describedBy);
  if (required) control.setAttribute('aria-required', 'true');

  const el = h(
    'div',
    { class: 'field' },
    h('label', { class: 'field__label', for: control.id }, label, required ? h('span', { class: 'field__req', 'aria-hidden': 'true' }, '*') : null),
    control,
    hint ? h('div', { class: 'field__hint', id: hintId }, hint) : null,
    errEl,
  );

  return {
    el,
    control,
    setError(msg) {
      if (msg) {
        setText(errEl, msg);
        errEl.hidden = false;
        control.setAttribute('aria-invalid', 'true');
      } else {
        setText(errEl, '');
        errEl.hidden = true;
        control.removeAttribute('aria-invalid');
      }
    },
  };
}

/**
 * 버튼을 처리 중 상태로 바꾸고, 되돌리는 함수를 돌려준다.
 * @param {HTMLButtonElement} btn
 * @param {string} busyText
 */
export function setBusy(btn, busyText) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  setText(btn, busyText);
  return () => {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    setText(btn, original);
  };
}

/** 인증 화면 공통 틀: 브랜드 + 카드. 제목(h1)은 포커스 이동 대상(tabindex=-1). */
export function authCard({ title, lead, wide = false }, ...body) {
  return h(
    'main',
    { class: wide ? 'auth-wrap auth-wrap--wide' : 'auth-wrap' },
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'brand' }, h('span', { class: 'brand__dot', 'aria-hidden': 'true' }), 'AI Agent 전환 검토'),
      h('h1', { class: 'card__title', tabindex: '-1' }, title),
      lead ? h('p', { class: 'card__lead' }, lead) : null,
      ...body,
    ),
  );
}

// ===========================================================================
// Markdown (M3b-2 T24, SEC-03·SEC-F-04·SEC-F-08)
// ===========================================================================
//
// 라이브러리는 자기 출처의 버전 고정 사본(web/vendor/, README 에 sha384)만 쓴다. CDN 을 쓰지 않으므로
// index.html CSP 의 script-src 'self' 로 충분하다(SEC-F-04). 처음 Markdown 을 그릴 때 동적 import 한다 —
// 라이브러리를 못 불러와도 앱 나머지는 동작하고, Markdown 자리에는 원문을 글자(<pre> textContent)로 보여 준다.

const MD_VENDOR = Object.freeze({
  marked: '../vendor/marked-18.4.1/marked.esm.js',
  purify: '../vendor/dompurify-3.5.1/purify.es.mjs',
});

/** Markdown 결과에 남길 수 있는 태그 (DOMPurify 와 재구성 단계 모두 이 목록) */
const MD_TAGS = Object.freeze([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a',
]);
const MD_TAG_SET = new Set(MD_TAGS);
/** 허용 목록 밖이면서 내용까지 버리는 태그 (그 밖의 허용 밖 태그는 글자만 남긴다) */
const MD_DROP_WITH_CONTENT = new Set(['script', 'style', 'template', 'iframe', 'object', 'embed', 'svg', 'math', 'noscript', 'textarea', 'title', 'select', 'form']);
/** 렌더링할 최대 글자 수 (넘으면 잘라서 표시) */
export const MD_MAX_CHARS = 300000;
/** 중첩 깊이 상한 (넘는 부분은 글자로 평탄화) */
const MD_MAX_DEPTH = 64;

const PURIFY_CONFIG = Object.freeze({
  ALLOWED_TAGS: MD_TAGS,
  ALLOWED_ATTR: ['href', 'title', 'align', 'start'],
  FORBID_TAGS: ['img', 'iframe', 'style', 'form', 'svg', 'math', 'script', 'object', 'embed', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base', 'video', 'audio', 'source', 'picture'],
  FORBID_ATTR: ['style', 'target', 'srcset', 'id', 'name', 'class'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  // DOMPurify 3.5 는 URI-safe 목록 밖 속성(align·start 포함)에도 이 정규식을 적용한다. 그래서 정렬 값과 짧은 숫자를 함께 허용한다.
  // href 는 재구성 단계의 safeLinkUrl()(http·https·mailto 절대 주소만)이 최종 판단한다.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|(?:left|center|right|\d{1,5})$)/i,
  KEEP_CONTENT: true,
  WHOLE_DOCUMENT: false,
  RETURN_DOM_FRAGMENT: true,
});

/**
 * LLM·사용자 텍스트에서 나온 링크 주소 검사 (SEC-F-08). http·https·mailto **절대 주소**만 허용.
 * 상대 경로·#해시·프로토콜 상대(//, /\)·역슬래시·제어문자·공백이 들어간 값은 거부한다.
 * @param {string} url
 * @returns {string|null} 정규화된 주소 또는 null(링크로 만들지 않음)
 */
export function safeLinkUrl(url) {
  const value = String(url ?? '').trim();
  if (value === '' || value.length > 2048) return null;
  if (/[\u0000- \u007F-\u009F\\]/.test(value)) return null;
  let parsed;
  try {
    parsed = new URL(value); // 기준 주소 없이 — 절대 주소만 통과
  } catch {
    return null;
  }
  if (parsed.protocol === 'mailto:') return parsed.href;
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) return parsed.href;
  return null;
}

/** HTML 이스케이프 (export 용 직렬화·marked raw HTML 처리). '=' 와 따옴표까지 바꾼다. */
export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"'=`]/g, (c) => `&#${c.charCodeAt(0)};`);
}

let mdLibsPromise = null;

/**
 * Markdown 라이브러리 준비 (한 번만 불러오고 실패하면 다음 호출에 다시 시도).
 * @returns {Promise<{ parse: (md: string) => string, purify: any }>}
 */
export function loadMarkdownLibs() {
  if (!mdLibsPromise) {
    mdLibsPromise = Promise.all([import(MD_VENDOR.marked), import(MD_VENDOR.purify)])
      .then(([markedMod, purifyMod]) => {
        const Marked = markedMod?.Marked;
        const factory = purifyMod?.default ?? purifyMod?.DOMPurify;
        if (typeof Marked !== 'function' || typeof factory !== 'function') throw new Error('markdown vendor 형태가 예상과 다릅니다');
        const marked = new Marked({ gfm: true, breaks: false, async: false });
        marked.use({
          // QA F1: GFM 은 단일 '~'도 취소선으로 본다 → "3~4시간 … 1~2회"가 "34시간 … 12회"+<del> 로 바뀐다.
          // 방침: 취소선은 '~~텍스트~~'(이중, 앞뒤 공백 없음)만 인정하고, 그 밖의 '~'(단일·짝 없는 이중·3개 이상)는 글자 그대로 둔다.
          tokenizer: {
            del(src) {
              if (src[0] !== '~') return false;
              const dbl = /^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?!~)/.exec(src);
              if (dbl) return { type: 'del', raw: dbl[0], text: dbl[1], tokens: this.lexer.inlineTokens(dbl[1]) };
              const run = /^~+/.exec(src)[0];
              return { type: 'text', raw: run, text: run, escaped: false };
            },
          },
          renderer: {
            // 원문 HTML 은 실행·해석하지 않고 글자로 보여 준다(<script> 원문 유지 — 정화는 FE, T22).
            html(token) {
              return escapeHtml(typeof token === 'string' ? token : token?.text ?? '');
            },
            // 이미지는 넣지 않는다(외부 요청·추적 픽셀 방지). 대체 글만 남긴다.
            image(token) {
              const alt = typeof token === 'object' && token ? token.text : '';
              return escapeHtml(alt ? `[이미지: ${alt}]` : '[이미지]');
            },
          },
        });
        // 이 모듈 전용 인스턴스(전역 DOMPurify 설정·훅과 섞이지 않게).
        const purify = factory(window);
        if (!purify || purify.isSupported === false || typeof purify.sanitize !== 'function') throw new Error('DOMPurify 를 쓸 수 없는 환경입니다');
        return { parse: (md) => String(marked.parse(md, { async: false }) ?? ''), purify };
      })
      .catch((e) => {
        mdLibsPromise = null;
        throw e;
      });
  }
  return mdLibsPromise;
}

/** 허용 목록으로 노드를 다시 만든다(DOMPurify 결과도 그대로 믿지 않는 2차 방어). */
function rebuildAllowed(src, parent, depth) {
  for (const node of Array.from(src.childNodes)) {
    if (node.nodeType === 3) {
      parent.appendChild(document.createTextNode(node.data));
      continue;
    }
    if (node.nodeType !== 1) continue; // 주석·처리 명령 등은 버린다
    const tag = String(node.nodeName).toLowerCase();
    if (MD_DROP_WITH_CONTENT.has(tag)) continue;
    if (!MD_TAG_SET.has(tag) || depth >= MD_MAX_DEPTH) {
      if (depth >= MD_MAX_DEPTH) parent.appendChild(document.createTextNode(node.textContent ?? ''));
      else rebuildAllowed(node, parent, depth + 1);
      continue;
    }
    const el = document.createElement(tag);
    if (tag === 'a') {
      const href = safeLinkUrl(node.getAttribute('href'));
      if (href) {
        el.setAttribute('href', href);
        el.setAttribute('rel', 'noopener noreferrer nofollow');
        el.setAttribute('referrerpolicy', 'no-referrer');
        el.setAttribute('title', href); // 실제 주소를 보여 준다(링크 글과 주소가 다를 수 있음, SEC-F-08)
      }
      // 주소가 허용되지 않으면 href 없는 <a>(글자만) 로 남는다.
    } else if (tag === 'th' || tag === 'td') {
      const align = String(node.getAttribute('align') ?? '').toLowerCase();
      if (align === 'left' || align === 'center' || align === 'right') el.setAttribute('align', align);
    } else if (tag === 'ol') {
      const start = Number(node.getAttribute('start'));
      if (Number.isInteger(start) && start >= 0 && start < 100000) el.setAttribute('start', String(start));
    }
    rebuildAllowed(node, el, depth + 1);
    parent.appendChild(el);
  }
}

/**
 * Markdown → 정화된 DocumentFragment (내부 공용).
 * @returns {Promise<{ fragment: DocumentFragment, truncated: boolean }>}
 */
async function markdownToFragment(markdown) {
  let md = String(markdown ?? '');
  const truncated = md.length > MD_MAX_CHARS;
  if (truncated) md = md.slice(0, MD_MAX_CHARS);
  const { parse, purify } = await loadMarkdownLibs();
  const dirty = parse(md);
  const cleaned = purify.sanitize(dirty, PURIFY_CONFIG);
  const fragment = document.createDocumentFragment();
  rebuildAllowed(cleaned, fragment, 0);
  return { fragment, truncated };
}

/**
 * Markdown 을 안전한 DOM 으로 그린다. **화면에서 Markdown 을 HTML 로 보여 주는 유일한 경로.**
 * 라이브러리를 못 불러오면 원문을 글자로 보여 준다(실패해도 XSS 없음).
 * @param {string} markdown LLM 출력·코드가 만든 Markdown (prd_md, report_md 등)
 * @param {{ className?: string }} [opts]
 * @returns {Promise<HTMLElement>}
 */
export async function renderMarkdown(markdown, { className = 'md' } = {}) {
  const box = h('div', { class: className });
  try {
    const { fragment, truncated } = await markdownToFragment(markdown);
    box.appendChild(fragment);
    if (truncated) box.appendChild(notice('warn', `문서가 길어 앞 ${MD_MAX_CHARS.toLocaleString('ko-KR')}자만 표시했습니다. 전체는 내려받아 확인해 주세요.`));
  } catch (e) {
    console.error('[render:markdown]', e?.name ?? 'Error');
    box.classList.add('md--plain');
    box.appendChild(notice('warn', '서식을 불러오지 못해 원문 그대로 표시합니다.'));
    box.appendChild(h('pre', { class: 'md__plain' }, String(markdown ?? '').slice(0, MD_MAX_CHARS)));
  }
  return box;
}

/** 정화된 트리를 HTML 문자열로 (속성·텍스트 모두 escapeHtml — '=' 도 바꾸므로 on*= 모양이 남지 않는다). */
function serializeClean(node) {
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      out += escapeHtml(child.data);
    } else if (child.nodeType === 1) {
      const tag = String(child.nodeName).toLowerCase();
      if (!MD_TAG_SET.has(tag)) {
        out += serializeClean(child);
        continue;
      }
      let attrs = '';
      for (const name of ['href', 'title', 'rel', 'referrerpolicy', 'align', 'start']) {
        if (child.hasAttribute(name)) attrs += ` ${name}="${escapeHtml(child.getAttribute(name))}"`;
      }
      out += tag === 'br' || tag === 'hr' ? `<${tag}${attrs}>` : `<${tag}${attrs}>${serializeClean(child)}</${tag}>`;
    }
  }
  return out;
}

/**
 * Markdown → 정화된 HTML 문자열 (내보내기 파일 전용, export.js 가 사용). DOM 에 넣는 데 쓰지 않는다.
 * 라이브러리를 못 불러오면 원문을 이스케이프한 <pre> 를 돌려준다.
 * @param {string} markdown
 * @returns {Promise<string>}
 */
export async function markdownToSafeHtml(markdown) {
  try {
    const { fragment } = await markdownToFragment(markdown);
    return serializeClean(fragment);
  } catch (e) {
    console.error('[render:markdownHtml]', e?.name ?? 'Error');
    return `<pre>${escapeHtml(String(markdown ?? ''))}</pre>`;
  }
}
