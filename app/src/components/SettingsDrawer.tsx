import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useDialogFocus } from './useDialogFocus';
import './memory-workspace.css';

/** 复用设置焦点栈，支持键盘关闭、焦点返回与保留草稿。 */
export function SettingsDrawer({ open, title, description, busy = false, closeLabel = '关闭记忆编辑', onClose, children }: {
  open: boolean; title: string; description: string; busy?: boolean; closeLabel?: string;
  onClose: () => void; children: ReactNode;
}) {
  const dismiss = () => { if (!busy) onClose(); };
  const focus = useDialogFocus<HTMLDivElement>(open, dismiss);
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) dismiss(); }}>
    <Dialog.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app') ?? undefined}><Dialog.Overlay className="memory-drawer-overlay" />
      <Dialog.Content ref={focus} className="memory-drawer" onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()} onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
        onPointerDownOutside={event => { if (busy) event.preventDefault(); }}>
        <header><div><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description></div>
          <button type="button" className="icon-btn" aria-label={closeLabel} disabled={busy} onClick={dismiss}><X size={17} /></button></header>
        <div className="memory-drawer-content">{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
