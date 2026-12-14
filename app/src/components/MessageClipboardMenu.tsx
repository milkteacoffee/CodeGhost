import { ContextMenu, type ContextMenuPosition } from './ContextMenu';
import { requestComposerPaste } from '../api/messageClipboard';

/** 消息、图片及输入栏复用同一右键菜单；粘贴只回填当前输入，不发送任务。 */
export function MessageClipboardMenu({ position, onClose, onCopy, onText, onPaste = requestComposerPaste, label = '消息复制粘贴' }: {
  position: ContextMenuPosition | null; onClose: () => void; onCopy: () => void; onText?: () => void; onPaste?: () => void; label?: string;
}) {
  return <ContextMenu position={position} onClose={onClose} label={label}>
    <button type="button" role="menuitem" onClick={() => { onClose(); onCopy(); }}>{label === '图片复制粘贴' ? '复制图片' : '复制全部内容'}</button>
    {onText && <button type="button" role="menuitem" onClick={() => { onClose(); onText(); }}>仅复制文字</button>}
    <button type="button" role="menuitem" onClick={() => { onClose(); onPaste(); }}>粘贴到输入框</button>
  </ContextMenu>;
}
