import { useRef, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import './context-menu.css';

export interface ContextMenuPosition { x: number; y: number }

/** 右键菜单使用同一浮层、焦点与屏幕碰撞处理；支持键盘菜单键和方向导航。 */
export function ContextMenu({ position, onClose, children, label }: {
  position: ContextMenuPosition | null; onClose: () => void; children: ReactNode; label: string;
}) {
  const anchor = useRef({ getBoundingClientRect: () => new DOMRect() });
  anchor.current = { getBoundingClientRect: () => new DOMRect(position?.x ?? 0, position?.y ?? 0, 1, 1) };
  return <Popover.Root open={Boolean(position)} onOpenChange={open => { if (!open) onClose(); }}>
    <Popover.Anchor virtualRef={anchor} />
    <Popover.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app')}>
      <Popover.Content className="cg-context-menu" side="bottom" align="start" sideOffset={0} collisionPadding={8}
        role="menu" aria-label={label} onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.target instanceof HTMLInputElement) return;
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'));
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          event.preventDefault(); items[next]?.focus();
        }}>{children}</Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
