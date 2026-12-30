import { ContextMenu, type ContextMenuPosition } from './ContextMenu';
import { requestComposerPaste } from '../api/messageClipboard';

interface EditorActions {
  undo?: () => void;
  redo?: () => void;
  cut?: () => void;
  copy?: () => void;
  select: () => void;
  pasteText: () => void;
}

/** 消息、图片及输入栏复用同一右键菜单；粘贴只回填当前输入，不发送任务。 */
export function MessageClipboardMenu({ position, onClose, onCopy, onText, onPaste = requestComposerPaste, label = '消息复制粘贴', editor }: {
  position: ContextMenuPosition | null; onClose: () => void; onCopy: () => void; onText?: () => void; onPaste?: () => void; label?: string;
  editor?: EditorActions;
}) {
  const item = (name: string, shortcut: string, action?: () => void) =>
    <button type="button" role="menuitem" disabled={!action} onClick={() => { onClose(); action?.(); }}>
      {name}<kbd aria-hidden="true">{shortcut}</kbd>
    </button>;
  return <ContextMenu position={position} onClose={onClose} label={label}>
    {editor && <>
      {item('撤销', 'Ctrl+Z', editor.undo)}
      {item('重做', 'Ctrl+Y', editor.redo)}
      {item('剪切', 'Ctrl+X', editor.cut)}
      {item('复制', 'Ctrl+C', editor.copy)}
      {item('粘贴到输入框', 'Ctrl+V', onPaste)}
      {item('粘贴纯文本', 'Ctrl+Shift+V', editor.pasteText)}
      {item('全选', 'Ctrl+A', editor.select)}
    </>}
    <button type="button" role="menuitem" onClick={() => { onClose(); onCopy(); }}>{label === '图片复制粘贴' ? '复制图片' : '复制全部内容'}</button>
    {onText && <button type="button" role="menuitem" onClick={() => { onClose(); onText(); }}>仅复制文字</button>}
    {!editor && <button type="button" role="menuitem" onClick={() => { onClose(); onPaste(); }}>粘贴到输入框</button>}
  </ContextMenu>;
}
