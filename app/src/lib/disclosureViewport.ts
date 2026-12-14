/** 关闭长详情后保持入口可见，避免内容收缩把用户留在无关消息中。 */
export function restoreDisclosureAnchor(section: HTMLElement | null, heading: HTMLElement | null) {
  if (!section || !heading) return;
  requestAnimationFrame(() => {
    if (!heading.isConnected) return;
    let scroll = section.parentElement;
    while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
    if (scroll) {
      const bounds = heading.getBoundingClientRect(), viewport = scroll.getBoundingClientRect();
      if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) scroll.scrollTop += bounds.top - viewport.top - 12;
    }
    heading.focus({ preventScroll: true });
  });
}
