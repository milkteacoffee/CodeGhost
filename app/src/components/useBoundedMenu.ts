import { useLayoutEffect, useRef, type RefObject } from 'react';
import { getEffectiveCSSZoom } from '../lib/floatingGeometry';
import './useBoundedMenu.css';

const VIEWPORT_MARGIN = 8;
const MODAL_MASK_SELECTOR = '.modal-mask, .command-palette-mask';

type MenuOptions = {
  anchorRef?: RefObject<HTMLElement | null>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  gap?: number;
  onDismiss?: () => void;
};

type MenuBinding = {
  menu: HTMLElement;
  anchor: HTMLElement;
  side: 'top' | 'bottom';
  align: 'start' | 'end';
  gap: number;
  update: () => void;
  dispose: () => void;
};

function bindMenu(menu: HTMLElement, anchor: HTMLElement, side: 'top' | 'bottom', align: 'start' | 'end', gap: number, onDismiss: () => void): MenuBinding {
  const properties = ['--bounded-menu-left', '--bounded-menu-top', '--bounded-menu-max-width', '--bounded-menu-max-height'];
  const previousStyles = properties.map(name => [name, menu.style.getPropertyValue(name), menu.style.getPropertyPriority(name)]);
  const previousMarker = menu.getAttribute('data-bounded-menu');
  const previousPopover = menu.getAttribute('popover');
  const previousInert = menu.inert;
  let dismissed = false;
  let promoted = false;
  const hidePopover = () => {
    if (!promoted || typeof menu.hidePopover !== 'function') return;
    try { if (menu.matches(':popover-open')) menu.hidePopover(); } catch { /* 卸载时浏览器可能已撤销 top layer。 */ }
  };
  menu.setAttribute('data-bounded-menu', '');

  // 保持原 DOM 祖先关系，让已有 contains、外侧点击与焦点处理继续生效。
  if (typeof menu.showPopover === 'function' && typeof menu.hidePopover === 'function') {
    menu.setAttribute('popover', 'manual');
    try {
      menu.showPopover();
      promoted = true;
    } catch {
      if (previousPopover === null) menu.removeAttribute('popover');
      else menu.setAttribute('popover', previousPopover);
    }
  }

  const update = () => {
    if (dismissed || !menu.isConnected || !anchor.isConnected) return;
    const scale = getEffectiveCSSZoom(menu);
    const viewport = window.visualViewport;
    const leftEdge = (viewport?.offsetLeft ?? 0) + VIEWPORT_MARGIN;
    const topEdge = (viewport?.offsetTop ?? 0) + VIEWPORT_MARGIN;
    const width = Math.max(0, (viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth)) - VIEWPORT_MARGIN * 2);
    const height = Math.max(0, (viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight)) - VIEWPORT_MARGIN * 2);
    const rightEdge = leftEdge + width;
    const bottomEdge = topEdge + height;

    // 暂时放宽限高测量时，保留菜单及内部滚动列的位置。
    const scrolled = [menu, ...menu.querySelectorAll<HTMLElement>('*')]
      .filter(element => element.scrollTop || element.scrollLeft)
      .map(element => ({ element, top: element.scrollTop, left: element.scrollLeft }));
    // rect 和视口均为视觉坐标，写回 style 时统一还原为元素的 CSS 像素。
    menu.style.setProperty('--bounded-menu-max-width', `${width / scale}px`);
    menu.style.setProperty('--bounded-menu-max-height', `${height / scale}px`);
    const anchorRect = anchor.getBoundingClientRect();
    const naturalHeight = menu.getBoundingClientRect().height;
    const above = Math.max(0, Math.min(height, anchorRect.top - gap - topEdge));
    const below = Math.max(0, Math.min(height, bottomEdge - anchorRect.bottom - gap));
    const preferAbove = side === 'top';
    const preferredSpace = preferAbove ? above : below;
    const otherSpace = preferAbove ? below : above;
    const placeAbove = preferredSpace >= naturalHeight || preferredSpace >= otherSpace
      ? preferAbove
      : !preferAbove;
    menu.style.setProperty('--bounded-menu-max-height', `${(placeAbove ? above : below) / scale}px`);
    const menuRect = menu.getBoundingClientRect();
    const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(value, maximum));
    const left = align === 'end' ? anchorRect.right - menuRect.width : anchorRect.left;
    const top = placeAbove ? anchorRect.top - gap - menuRect.height : anchorRect.bottom + gap;
    menu.style.setProperty('--bounded-menu-left', `${clamp(left, leftEdge, rightEdge - menuRect.width) / scale}px`);
    menu.style.setProperty('--bounded-menu-top', `${clamp(top, topEdge, bottomEdge - menuRect.height) / scale}px`);
    for (const { element, top: scrollTop, left: scrollLeft } of scrolled) {
      element.scrollTop = scrollTop;
      element.scrollLeft = scrollLeft;
    }
  };

  const onScroll = (event: Event) => {
    const target = event.target;
    if (target === window || target === document || (target instanceof Element && target.contains(anchor))) update();
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  observer?.observe(menu);
  observer?.observe(anchor);
  window.addEventListener('resize', update);
  window.addEventListener('scroll', onScroll, true);
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', update);
  viewport?.addEventListener('scroll', update);

  // 只在 app 内遮罩增删或遮罩祖先的可见性变化时检查，忽略定位样式等无关 mutation。
  const app = menu.closest('#app') ?? document.getElementById('app');
  const checkModal = () => {
    if (dismissed || !app || !menu.isConnected) return;
    const masks = Array.from(app.querySelectorAll<HTMLElement>(MODAL_MASK_SELECTOR)).filter(mask => {
      const style = getComputedStyle(mask);
      return !mask.closest('[hidden],[inert],[aria-hidden="true"]') && mask.getClientRects().length > 0
        && style.display !== 'none' && style.visibility !== 'hidden';
    });
    // 同级遮罩以 DOM 后出现者优先；显式 z-index 更高者优先。
    const mask = masks.reduce<HTMLElement | null>((top, candidate) => !top
      || (Number(getComputedStyle(candidate).zIndex) || 0) >= (Number(getComputedStyle(top).zIndex) || 0) ? candidate : top, null);
    const dialog = mask?.querySelector('[role="dialog"],[role="alertdialog"]') ?? mask;
    if (!dialog || dialog.contains(menu)) return;
    dismissed = true;
    menu.inert = true;
    hidePopover();
    onDismiss();
  };
  const hasMask = (node: Node) => node instanceof Element && (node.matches(MODAL_MASK_SELECTOR) || Boolean(node.querySelector(MODAL_MASK_SELECTOR)));
  const modalObserver = app ? new MutationObserver(records => {
    if (records.some(record => record.type === 'attributes' ? hasMask(record.target)
      : (record.target instanceof Element && Boolean(record.target.closest(MODAL_MASK_SELECTOR)))
        || [...record.addedNodes, ...record.removedNodes].some(hasMask))) checkModal();
  }) : null;
  if (app) modalObserver?.observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden'] });
  checkModal();

  return {
    menu, anchor, side, align, gap, update,
    dispose: () => {
      modalObserver?.disconnect();
      observer?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, true);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      hidePopover();
      menu.inert = previousInert;
      if (previousPopover === null) menu.removeAttribute('popover');
      else menu.setAttribute('popover', previousPopover);
      if (previousMarker === null) menu.removeAttribute('data-bounded-menu');
      else menu.setAttribute('data-bounded-menu', previousMarker);
      for (const [name, value, priority] of previousStyles) {
        if (value) menu.style.setProperty(name, value, priority);
        else menu.style.removeProperty(name);
      }
    },
  };
}

export function useBoundedMenu(menuRef: RefObject<HTMLElement | null>, { anchorRef, side = 'bottom', align = 'start', gap = 8, onDismiss }: MenuOptions = {}) {
  const binding = useRef<MenuBinding | null>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  // 每次 React 提交后核对菜单自身 ref，覆盖条件挂载且不反复关闭 top layer。
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const anchor = anchorRef?.current ?? menu?.parentElement;
    const current = binding.current;
    if (current?.menu !== menu || current?.anchor !== anchor || current?.side !== side || current?.align !== align || current?.gap !== gap) {
      current?.dispose();
      binding.current = menu && anchor ? bindMenu(menu, anchor, side, align, gap, () => dismissRef.current?.()) : null;
    }
    binding.current?.update();
  });

  useLayoutEffect(() => () => {
    binding.current?.dispose();
    binding.current = null;
  }, []);
}
