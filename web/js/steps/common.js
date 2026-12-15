// 단계 화면 공통 조각: 제목 머리, 단계 결과(payload) 읽기 전용 표시
//
// payload 는 M3 에서 LLM 출력(공격자가 조작한 참고문서의 영향을 받을 수 있음)이 된다.
// 그래서 모든 값은 h() 의 텍스트 노드로만 넣고, 링크·HTML 로 해석하지 않는다 (SEC-03).
import { h } from '../render.js';
import { STEP_NAMES } from '../components/sidebar.js';
import { formatDateTime } from '../format.js';

/** 단계 화면 머리 (h1 은 화면 전환 시 포커스 대상) */
export function stepHeader(step, lead) {
  return [
    h('p', { class: 'step-card__eyebrow' }, `STEP ${step}`),
    h('h1', { class: 'card__title', tabindex: '-1' }, STEP_NAMES[step]),
    lead ? h('p', { class: 'card__lead' }, lead) : null,
  ];
}

/** 알려진 키의 한국어 이름. 모르는 키는 키 이름 그대로 보여 준다. */
const KEY_LABELS = {
  as_is: 'AS-IS 프로세스',
  problems: '문제점',
  goals: '개선 목표',
  questions: '추가 질문',
  grade: '등급',
  scores: '점수',
  reasons: '근거',
  hard_stops: 'Hard-stop',
  summary: '요약',
  markdown: '본문',
  tag: '태그',
  text: '내용',
};
const HIDDEN_KEYS = new Set(['fixture']);
const MAX_DEPTH = 4;

function labelFor(key) {
  return KEY_LABELS[key] ?? key;
}

function valueNode(value, depth) {
  if (value === null || value === undefined) return h('span', { class: 'payload__empty' }, '(없음)');
  if (typeof value === 'string') return h('span', { class: 'payload__text' }, value);
  if (typeof value === 'number' || typeof value === 'boolean') return h('span', {}, String(value));
  if (depth >= MAX_DEPTH) return h('code', { class: 'payload__raw' }, JSON.stringify(value));
  if (Array.isArray(value)) {
    if (value.length === 0) return h('span', { class: 'payload__empty' }, '(없음)');
    return h('ul', { class: 'payload__list' }, value.map((v) => h('li', {}, valueNode(v, depth + 1))));
  }
  if (typeof value === 'object') return objectNode(value, depth + 1);
  return h('span', {}, String(value));
}

function objectNode(obj, depth) {
  const entries = Object.entries(obj).filter(([k]) => !HIDDEN_KEYS.has(k));
  if (entries.length === 0) return h('span', { class: 'payload__empty' }, '(없음)');
  return h(
    'dl',
    { class: 'payload__dl' },
    entries.map(([k, v]) => [h('dt', {}, labelFor(k)), h('dd', {}, valueNode(v, depth))]),
  );
}

/**
 * 단계 결과 payload 를 키·값 목록으로 표시 (읽기 전용).
 * @param {any} payload
 */
export function payloadView(payload) {
  const isFixture = payload && typeof payload === 'object' && payload.fixture === true;
  return h(
    'div',
    { class: 'payload' },
    isFixture ? h('p', { class: 'payload__fixture' }, h('span', { class: 'badge badge--muted' }, '테스트 데이터'), ' M2 검증용으로 넣은 예시 결과입니다.') : null,
    payload && typeof payload === 'object' && !Array.isArray(payload) ? objectNode(payload, 0) : valueNode(payload, 0),
  );
}

/** 버전·생성·승인 정보 한 줄 */
export function artifactMeta(artifact) {
  return h(
    'dl',
    { class: 'meta-list meta-list--inline' },
    h('dt', {}, '버전'),
    h('dd', {}, `v${artifact.version}`),
    h('dt', {}, '생성'),
    h('dd', {}, formatDateTime(artifact.created_at)),
    h('dt', {}, '승인'),
    h('dd', {}, artifact.approved_at ? formatDateTime(artifact.approved_at) : '아직 승인 전'),
  );
}

/**
 * 판정·PRD 단계(STEP 3·4) 읽기 전용 화면: 결과가 있으면 표시, 없으면 "M3 준비 중".
 * @param {object} ws workspace 컨텍스트
 * @param {{ step: number, stage: string, lead: string, emptyText: string }} opts
 */
export async function readOnlyStage(ws, { step, stage, lead, emptyText }) {
  const { data, error } = await ws.ctx.api.getLatestArtifact(ws.projectId, stage);
  const st = ws.states[step - 1];
  let body;
  if (error) {
    body = h('div', {}, h('div', { class: 'notice notice--err', role: 'alert' }, error.message));
  } else if (!data) {
    body = h('div', { class: 'notice notice--info', role: 'status' }, emptyText);
  } else {
    body = h(
      'div',
      {},
      st.state === 'stale'
        ? h('div', { class: 'notice notice--warn', role: 'alert' }, '앞 단계가 바뀌어 이 결과는 다시 실행해야 합니다. 재실행은 다음 단계(M3)에서 제공합니다.')
        : null,
      artifactMeta(data),
      payloadView(data.payload),
    );
  }
  return h('section', { class: 'card step-card' }, ...stepHeader(step, lead), body);
}

// ---------------------------------------------------------------------------
// M3b T12 — 입력 정리, 근거 태그 배지
// ---------------------------------------------------------------------------

// stripControlChars 는 M3b-2 T34(SEC-F-22)에서 web/js/text.js 로 옮겼다. api.js 가 사용자 텍스트를 보내는
// 모든 호출에서 보내기 직전에 적용한다. 기존 화면(step1·step2)이 쓰던 이름은 여기서 그대로 재수출한다.
export { stripControlChars } from '../text.js';

/** 근거 태그(확인/추정/미확인) → 배지 모양 */
const TAG_CLASS = { 확인: 'tag--confirmed', 추정: 'tag--estimated', 미확인: 'tag--unconfirmed' };
const TAG_HELP = {
  확인: '입력·참고문서에 명시된 내용',
  추정: '입력을 바탕으로 추론한 내용',
  미확인: '입력·참고문서에 정보가 없음',
};

/**
 * 근거 태그 배지. 알 수 없는 값은 회색으로 그대로 보여 준다.
 * @param {string} tag
 */
export function tagBadge(tag) {
  const t = String(tag ?? '');
  return h('span', { class: `tag ${TAG_CLASS[t] ?? 'tag--unknown'}`, title: TAG_HELP[t] ?? '' }, t || '태그 없음');
}
