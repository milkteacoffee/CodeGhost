import { useContext, useEffect, useRef, type RefObject } from 'react';
import { DialogReturnFocus } from './DialogReturnFocus';
import { canRestoreDialogFocus } from '../lib/dialogRestore';

const dialogStack: symbol[] = [];
const FOCUSABLE = [
  '[data-dialog-initial]',
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element => {
    if (element.getAttribute('aria-hidden') === 'true' || element.closest('[hidden],[aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

/** 为桌面弹窗统一提供初始焦点、Tab 循环、Esc 关闭与关闭后焦点恢复。 */
export function useDialogFocus<T extends HTMLElement>(active: boolean, onDismiss?: () => void, restoreTarget?: RefObject<HTMLElement | null>): RefObject<T | null> {
  const rootRef = useRef<T>(null);
  const returnFocus = useContext(DialogReturnFocus);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!active) return;
    const id = Symbol('dialog');
    const origin = returnFocus || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    dialogStack.push(id);
    const focusTimer = window.setTimeout(() => {
      const root = rootRef.current;
      if (!root || dialogStack.at(-1) !== id) return;
      const elements = focusableElements(root);
      const preferred = root.querySelector<HTMLElement>('[data-dialog-initial]');
      (preferred && elements.includes(preferred) ? preferred : elements[0] || root).focus();
    }, 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (dialogStack.at(-1) !== id) return;
      const root = rootRef.current;
      if (!root) return;
      if (root.querySelector('[data-codeghost-select-popup][data-state="open"]')) return;
      if (event.target instanceof Element && event.target.closest('[data-codeghost-select-popup]')) return;
      // 提示是当前最上层交互；本次 Escape 交给提示所有者，不连带关闭设置或抽屉。
      if (event.key === 'Escape' && document.querySelector('[role="tooltip"]')) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape' && dismissRef.current) {
        event.preventDefault();
        event.stopPropagation();
        dismissRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = focusableElements(root);
      if (!elements.length) {
        event.preventDefault();
        root.focus();
        return;
      }
      const current = document.activeElement;
      const index = elements.indexOf(current as HTMLElement);
      if (event.shiftKey && (index <= 0 || !root.contains(current))) {
        event.preventDefault();
        elements.at(-1)?.focus();
      } else if (!event.shiftKey && (index === elements.length - 1 || !root.contains(current))) {
        event.preventDefault();
        elements[0].focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown, true);
      const index = dialogStack.lastIndexOf(id);
      const wasTop = dialogStack.at(-1) === id;
      if (index >= 0) dialogStack.splice(index, 1);
      const expectedTop = dialogStack.at(-1);
      const previous = restoreTarget?.current ?? origin;
      if (previous?.isConnected) window.setTimeout(() => {
        if (canRestoreDialogFocus(wasTop, expectedTop, dialogStack.at(-1), previous.isConnected)) previous.focus();
      }, 0);
    };
  }, [active, returnFocus, restoreTarget]);

  return rootRef;
}
