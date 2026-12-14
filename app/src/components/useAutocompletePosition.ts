import { useLayoutEffect, useRef } from 'react';
import { getEffectiveCSSZoom } from '../lib/floatingGeometry';

const VIEWPORT_MARGIN = 8;
const MAX_HEIGHT = 300;

export function useAutocompletePosition(position: { x: number; y: number }, onClose: () => void) {
  const containerRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ element: HTMLElement; offsetX: number; offsetY: number } | null>(null);
  const previousPosition = useRef(position);

  // 每次渲染后测量，覆盖异步候选项与加载状态引起的尺寸变化。
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      anchorRef.current = null;
      return;
    }
    if (previousPosition.current.x !== position.x || previousPosition.current.y !== position.y) {
      anchorRef.current = null;
      previousPosition.current = position;
    }

    const rememberAnchor = () => {
      if (anchorRef.current) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !active.matches('textarea, input, [contenteditable="true"]')) return;
      const rect = active.getBoundingClientRect();
      // 只接受与传入坐标吻合的输入框，避免跟随其他控件的焦点。
      if (Math.abs(rect.left - position.x) <= VIEWPORT_MARGIN && Math.abs(rect.top - position.y) <= 16) {
        anchorRef.current = { element: active, offsetX: position.x - rect.left, offsetY: position.y - rect.top };
      }
    };
    const updatePosition = () => {
      const scale = getEffectiveCSSZoom(container);
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
      let { x, y } = position;
      let belowY = y;
      const anchor = anchorRef.current;
      if (anchor) {
        if (!anchor.element.isConnected) { onClose(); return; }
        const rect = anchor.element.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= viewportHeight || rect.right <= 0 || rect.left >= viewportWidth) {
          onClose();
          return;
        }
        x = rect.left + anchor.offsetX;
        y = rect.top + anchor.offsetY;
        belowY = rect.bottom + Math.max(0, -anchor.offsetY);
      }

      const availableHeight = Math.max(0, viewportHeight - VIEWPORT_MARGIN * 2);
      container.style.maxWidth = `${Math.max(0, viewportWidth - VIEWPORT_MARGIN * 2) / scale}px`;
      container.style.maxHeight = `${Math.min(MAX_HEIGHT, availableHeight) / scale}px`;
      const rect = container.getBoundingClientRect();
      const above = Math.max(0, Math.min(availableHeight, y - VIEWPORT_MARGIN));
      const below = Math.max(0, Math.min(availableHeight, viewportHeight - VIEWPORT_MARGIN - belowY));
      const placeAbove = above >= rect.height || (below < rect.height && above >= below);
      const maxHeight = Math.min(MAX_HEIGHT, placeAbove ? above : below);
      if (maxHeight <= 2 || rect.width > viewportWidth - VIEWPORT_MARGIN * 2) {
        onClose();
        return;
      }
      const height = Math.min(rect.height, maxHeight);
      const clamp = (value: number, max: number) => Math.max(VIEWPORT_MARGIN, Math.min(value, max));
      container.style.maxHeight = `${maxHeight / scale}px`;
      container.style.left = `${clamp(x, viewportWidth - rect.width - VIEWPORT_MARGIN) / scale}px`;
      container.style.top = `${clamp(placeAbove ? y - height : belowY, viewportHeight - height - VIEWPORT_MARGIN) / scale}px`;
    };
    const handleViewportChange = (event: Event) => {
      // 列表自身滚动（含键盘 scrollIntoView）不影响输入框锚点。
      if (event.type === 'scroll' && event.target instanceof Node && container.contains(event.target)) return;
      if (!anchorRef.current) { onClose(); return; }
      updatePosition();
    };
    const handleFocus = () => {
      if (anchorRef.current) return;
      rememberAnchor();
      updatePosition();
    };

    rememberAnchor();
    updatePosition();
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    document.addEventListener('focusin', handleFocus);
    return () => {
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
      document.removeEventListener('focusin', handleFocus);
    };
  });

  return containerRef;
}
