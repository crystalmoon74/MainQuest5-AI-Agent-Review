// 확인 대화상자 (<dialog> + showModal). 되돌릴 수 없는 동작(삭제·승인) 전에 쓴다.
// 문구는 모두 텍스트 노드로 들어간다 (SEC-03).
import { h } from '../render.js';

/**
 * @param {{ title: string, body: string|Node|Array, confirmText: string, cancelText?: string, danger?: boolean }} opts
 * @returns {Promise<boolean>} 확인이면 true
 */
export function confirmDialog({ title, body, confirmText, cancelText = '취소', danger = false }) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const titleId = `dlg-title-${Date.now()}`;
    const cancelBtn = h('button', { class: 'btn btn--ghost', type: 'button', value: 'cancel' }, cancelText);
    const okBtn = h('button', { class: `btn ${danger ? 'btn--danger' : 'btn--primary'}`, type: 'button', value: 'ok' }, confirmText);
    const dlg = h(
      'dialog',
      { class: 'dialog', 'aria-labelledby': titleId },
      h('h2', { class: 'dialog__title', id: titleId }, title),
      h('div', { class: 'dialog__body' }, body),
      h('div', { class: 'btn-row dialog__actions' }, cancelBtn, okBtn),
    );
    let result = false;
    cancelBtn.addEventListener('click', () => dlg.close());
    okBtn.addEventListener('click', () => {
      result = true;
      dlg.close();
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
      resolve(result);
    });
    document.body.appendChild(dlg);
    dlg.showModal();
    cancelBtn.focus(); // 기본 포커스는 안전한 쪽(취소)
  });
}
