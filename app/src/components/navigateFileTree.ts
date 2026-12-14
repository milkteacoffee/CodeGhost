import type { KeyboardEvent } from 'react';

export function navigateFileTree(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.cg-file-tree-open');
  const item = button?.closest('[role="treeitem"]');
  if (!button || !item || button.disabled) return;
  event.preventDefault();
  const open = item.getAttribute('aria-expanded');
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const right = event.key === 'ArrowRight';
    if (open === String(!right)) { button.click(); return; }
    const target = right ? item.querySelector('[role="treeitem"]') : item.parentElement?.closest('[role="treeitem"]');
    target?.querySelector<HTMLButtonElement>('.cg-file-tree-open')?.focus();
    return;
  }
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.cg-file-tree-open'));
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
    rows.indexOf(button) + (event.key === 'ArrowDown' ? 1 : -1);
  rows[index]?.focus();
}
