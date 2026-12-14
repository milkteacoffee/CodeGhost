import { MessageSquare, Copy, Pencil, Trash2, X, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { ContextMenu, type ContextMenuPosition } from '../components/ContextMenu';
import { post, request, type Snapshot } from './protocol';

/** 二级会话只显示名称；右键针对点击的会话操作，不借用当前选中项。 */
export function ConversationTabs({ snapshot, onError }: { snapshot?: Snapshot; onError?: (message: string) => void }) {
  const [menu, setMenu] = useState<(ContextMenuPosition & { id: string }) | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  if (!snapshot?.conversations) return null;
  const blocked = snapshot.running || snapshot.querying || busy;
  const target = snapshot.conversations.find(item => item.id === menu?.id);
  async function manage(action: 'rename' | 'delete' | 'copy' | 'close' | 'reopen') {
    if (!target || blocked) return;
    setBusy(true);
    try {
      if (action === 'close' || action === 'reopen' || !target.sessionId) {
        await request('conversationAction', { action: action === 'delete' ? 'close' : action === 'copy' ? 'duplicate' : action,
          conversationId: target.id, targetId: name });
      } else {
        const info = await request<{ revision: string }>('inspect', { operation: 'workspace', payload: { action: 'sessionInfo', sessionId: target.sessionId } });
        const result = await request<{ sessionId?: string }>('inspect', { operation: 'workspace', payload: {
          action: action === 'delete' ? 'sessionDelete' : action === 'copy' ? 'sessionFork' : 'sessionRename',
          sessionId: target.sessionId, revision: info.revision, title: name,
        } });
        if (action === 'copy' && result.sessionId) await request('openSession', { sessionId: result.sessionId, draft: '' });
        else post('refresh');
      }
      setMenu(null);
    } catch (cause) { onError?.(cause instanceof Error ? cause.message : '会话操作未完成'); }
    finally { setBusy(false); }
  }
  return <div className="ide-conversation-bar"><span className="muted">会话</span><div role="tablist" aria-label="当前标签内的对话" className="ide-conversation-tabs">
    {snapshot.conversations.map(item => <div key={item.id} className="ide-conversation-tab" draggable={!blocked}
      onDragStart={event => event.dataTransfer.setData('application/x-codeghost-conversation', item.id)}
      onDragOver={event => { if (event.dataTransfer.types.includes('application/x-codeghost-conversation')) event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); const source = event.dataTransfer.getData('application/x-codeghost-conversation');
        if (source && source !== item.id) post('conversationAction', { action: 'move', conversationId: source, targetId: item.id }); }}>
      <button type="button" role="tab" aria-selected={item.selected} disabled={blocked && !item.selected}
        onContextMenu={event => { if (blocked) return; event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: event.clientX || rect.left, y: event.clientY || rect.bottom, id: item.id }); setRenaming(false); }}
        onClick={() => { if (!item.selected) post('conversationSwitch', { conversationId: item.id }); }}><MessageSquare size={12} /><span>{item.label}</span></button>
    </div>)}
  </div><ContextMenu position={menu} label="会话操作" onClose={() => { if (!busy) setMenu(null); }}>
    {renaming ? <form onSubmit={event => { event.preventDefault(); void manage('rename'); }}><label>会话名称<input autoFocus value={name} maxLength={120} onChange={event => setName(event.target.value)} /></label>
      <button role="menuitem" disabled={blocked || !name.trim()}>确定重命名</button></form> : <>
      <button role="menuitem" disabled={blocked} onClick={() => { setName(target?.label ?? ''); setRenaming(true); }}><Pencil />重命名</button>
      <button role="menuitem" disabled={blocked} onClick={() => void manage('copy')}><Copy />复制会话</button>
      <button role="menuitem" disabled={blocked} onClick={() => void manage('close')}><X />关闭会话窗口</button>
      <button role="menuitem" disabled={blocked} onClick={() => void manage('reopen')}><RotateCcw />恢复关闭的会话</button>
      {target?.sessionId && <button role="menuitem" className="danger" disabled={blocked} onClick={() => void manage('delete')}><Trash2 />删除共享对话</button>}
      <p>关闭保留历史；删除会同步到 PC，需确认后执行。</p>
    </>}
  </ContextMenu></div>;
}
