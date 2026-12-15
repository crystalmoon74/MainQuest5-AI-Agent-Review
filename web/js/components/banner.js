// 무료 티어 경고 배너 (LLM-08, SEC-05 ② / AC-16)
//
// - 앱 셸(main.js)이 한 개만 만들어 #app 바깥(body 맨 앞)에 둔다. 화면이 바뀌어도 같은 자리(최상단)에 남는다.
// - 문구는 고정이다(PRD LLM-08 원문). 서버 값이나 사용자 입력을 문구에 넣지 않는다(텍스트 노드만, SEC-03).
// - 닫기 버튼 없음: SEC-05 ② 위험 수용 조건이라 사용자가 끌 수 없다.
// - 표시 여부는 main.js 의 refreshNotice() 가 정한다(free → 표시, paid·활성 없음 → 숨김, 조회 실패 → 표시).
// - 처음에는 "표시"(data-notice=pending)로 시작한다(SEC-F-18, M3b T13). 첫 조회 응답 전에 화면이 그려져도
//   경고가 먼저 보이고, paid·활성 없음 응답이 와야 숨긴다. 깜빡임은 숨겨도 되는 환경에서만 생긴다.
import { h } from '../render.js';

export const FREE_TIER_TEXT = '무료 티어 사용 중 — 기밀·개인정보 입력 금지';

/**
 * @returns {{ el: HTMLElement, set: (visible: boolean, reason: string) => void }}
 *   reason 은 QA 확인용 data-notice 값(free|paid|none|error|pending)이다. 화면 문구에는 쓰지 않는다.
 */
export function createBanner() {
  const el = h(
    'div',
    { class: 'app-banner', role: 'region', 'aria-label': '무료 티어 경고', hidden: false, dataset: { notice: 'pending' } },
    h(
      'p',
      { class: 'app-banner__text' },
      h('span', { class: 'app-banner__icon', 'aria-hidden': 'true' }, '⚠'),
      h('span', {}, FREE_TIER_TEXT),
    ),
  );
  return {
    el,
    set(visible, reason) {
      el.hidden = !visible;
      el.dataset.notice = String(reason);
    },
  };
}
