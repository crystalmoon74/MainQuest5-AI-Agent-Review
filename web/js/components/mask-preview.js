// "LLM 전송 미리보기(마스킹)" 패널 (M3b-2 T25, AGT-02·SEC-05①)
//
// api.maskPreview(#48-P): 서버가 최신 입력·답변·살아 있는 문서를 마스킹한 결과를 돌려준다. 저장·LLM 호출·한도 소비 없음.
// 마스킹 토큰([전화번호] 등)은 <mark> 로 강조하되, 모든 글자는 텍스트 노드로만 넣는다(SEC-03).
import { h, mount, notice } from '../render.js';
import { PII_LABELS, TYPE_TAG_LABELS, findingsText } from './doc-upload.js';

/** mask.ts PII_TOKENS 와 같은 표기 */
const TOKEN_RE = /\[(?:주민번호|전화번호|이메일|계좌번호|카드번호|여권번호)\]/g;
/** 미리보기에 보여 줄 최대 글자 수(문서 하나) — 넘으면 앞부분만 */
const PREVIEW_MAX = 20000;

/** 텍스트를 마스킹 토큰 기준으로 나눠 <mark> 노드와 텍스트 노드로 만든다. */
function maskedTextNodes(text) {
  const s = String(text ?? '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(TOKEN_RE)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(h('mark', { class: 'pii-token' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

function maskedBlock(text) {
  const s = String(text ?? '');
  if (!s) return h('p', { class: 'payload__empty' }, '(비어 있음)');
  const cut = s.length > PREVIEW_MAX;
  return [
    h('pre', { class: 'mask-preview__text' }, maskedTextNodes(cut ? s.slice(0, PREVIEW_MAX) : s)),
    cut ? h('p', { class: 'field__hint' }, `길어서 앞 ${PREVIEW_MAX.toLocaleString('ko-KR')}자만 보여 줍니다(전송·저장되는 것은 전체).`) : null,
  ];
}

function findingChips(findings) {
  const list = Array.isArray(findings) ? findings.filter((f) => f.count > 0) : [];
  if (list.length === 0) return h('span', { class: 'mask-chip mask-chip--none' }, '탐지 0건');
  return list.map((f) => h('span', { class: 'mask-chip' }, `${PII_LABELS[f.type] ?? f.type} ${f.count}`));
}

/**
 * @param {{ api: object, projectId: string, beforeLoad?: () => Promise<any>, isStale?: () => boolean }} opts
 *   beforeLoad: 미리보기 전에 STEP 1 입력을 저장(화면에 친 내용이 미리보기에 반영되게)
 * @returns {{ el: HTMLElement, invalidate: () => void }}
 */
export function createMaskPreview({ api, projectId, beforeLoad, isStale = () => false }) {
  const body = h('div', { class: 'mask-preview__body', 'aria-live': 'polite' });
  const loadBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, '미리보기 열기');
  let loaded = false;
  let loading = false;

  async function load() {
    if (loading) return;
    loading = true;
    loadBtn.disabled = true;
    mount(body, h('p', { class: 'field__hint' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' 마스킹 결과를 불러오는 중…'));
    try {
      if (beforeLoad) await beforeLoad();
      const { data, error } = await api.maskPreview(projectId);
      if (isStale()) return;
      if (error) {
        mount(body, notice('err', error.message));
        return;
      }
      loaded = true;
      loadBtn.textContent = '다시 불러오기';
      const inp = data.input;
      mount(
        body,
        h(
          'p',
          { class: 'mask-preview__total' },
          `LLM으로 보내기 전에 개인정보 ${data.total_findings.toLocaleString('ko-KR')}건을 마스킹합니다.`,
        ),
        h(
          'section',
          { class: 'mask-preview__section' },
          h('h3', { class: 'mask-preview__h' }, '업무 입력', ' ', findingChips(inp.findings)),
          h('p', { class: 'mask-preview__label' }, '업무명'),
          maskedBlock(inp.task_name),
          h('p', { class: 'mask-preview__label' }, '현재 업무 및 문제점'),
          maskedBlock(inp.problem),
          inp.goal ? [h('p', { class: 'mask-preview__label' }, '개선 희망 사항'), maskedBlock(inp.goal)] : null,
          inp.answers.length
            ? [
                h('p', { class: 'mask-preview__label' }, `추가 질문 답변 (${inp.answers.length}개)`),
                inp.answers.map((a) => h('div', { class: 'mask-preview__answer' }, h('p', { class: 'field__hint' }, a.question), maskedBlock(a.answer))),
              ]
            : null,
        ),
        data.docs.length
          ? data.docs.map((d) =>
              h(
                'details',
                { class: 'mask-preview__section mask-preview__doc' },
                h('summary', { class: 'mask-preview__h' }, `참고문서 · ${d.filename} (${TYPE_TAG_LABELS[d.type_tag] ?? d.type_tag}) · ${findingsText(d.findings)}`),
                maskedBlock(d.masked_text),
              ),
            )
          : h('p', { class: 'field__hint' }, '참고문서 없음'),
      );
    } finally {
      loading = false;
      loadBtn.disabled = false;
    }
  }

  loadBtn.addEventListener('click', () => load());

  const el = h(
    'section',
    { class: 'mask-preview', 'aria-label': 'LLM 전송 미리보기(마스킹)' },
    h('div', { class: 'mask-preview__head' }, h('h2', { class: 'mask-preview__title' }, 'LLM 전송 미리보기 (마스킹)'), loadBtn),
    h(
      'ul',
      { class: 'mask-preview__notes' },
      h('li', {}, '분석·판정 때 AI(LLM)로 보내는 내용을 미리 봅니다. 개인정보 마스킹은 끌 수 없습니다.'),
      h('li', {}, '주민번호·전화번호·이메일·계좌번호·카드번호·여권번호를 [전화번호] 같은 표시로 바꿉니다.'),
      h('li', {}, '이름·주소·회사 고유 정보는 자동으로 잡지 못합니다. 보내면 안 되는 내용은 직접 지워 주세요.'),
    ),
    body,
  );

  return {
    el,
    /** 입력·문서가 바뀌었을 때: 열려 있었으면 다시 불러오고, 아니면 그대로 둔다 */
    invalidate() {
      if (loaded) load();
    },
  };
}
