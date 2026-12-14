export interface ChatHistoryAnchor { index: number; offset: number }

/** 按真实可见消息记住阅读位置，不用整段历史的估算高度生成占位。 */
export function captureHistoryAnchor(viewport: HTMLElement, content: HTMLElement): ChatHistoryAnchor | undefined {
  const bounds = viewport.getBoundingClientRect();
  let placeholder: ChatHistoryAnchor | undefined;
  for (const element of content.querySelectorAll<HTMLElement>('[data-chat-message-index]')) {
    const index = Number(element.dataset.chatMessageIndex), row = element.getBoundingClientRect();
    if (Number.isSafeInteger(index) && index >= 0 && row.height > 0 && row.bottom > bounds.top && row.top < bounds.bottom) {
      const anchor = { index, offset: row.top - bounds.top };
      if (element.dataset.chatHistoryPage === undefined) return anchor;
      placeholder ??= anchor;
    }
  }
  return placeholder;
}

/** DOM提交后只补偿同一锚点的实际位移，原生滚动锚定已补偿时不重复移动。 */
export function restoreHistoryAnchor(viewport: HTMLElement, content: HTMLElement, anchor?: ChatHistoryAnchor): void {
  if (!anchor) return;
  const row = content.querySelector<HTMLElement>(`[data-chat-message-index="${anchor.index}"]`);
  if (!row) return;
  const delta = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset;
  if (Number.isFinite(delta) && Math.abs(delta) > .5) viewport.scrollTop += delta;
}
