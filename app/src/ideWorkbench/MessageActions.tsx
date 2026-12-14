import { useState } from 'react';
import { Check, Copy, Pencil, Quote, RotateCcw, GitBranch } from 'lucide-react';
import { ActionButton } from '../components/ActionTooltip';
import { request, type Turn } from './protocol';
import { copyMessageContent } from '../api/messageClipboard';
import { restoreMessageAttachment, type SavedAttachment } from '../api/messageResources';
import { MessageClipboardMenu } from '../components/MessageClipboardMenu';

/** 所有写历史动作由 CLI 按源位置和修订校验；未落盘的流式消息不可分支。 */
export function MessageActions({ turn, assistant = false, live = false, disabled = false, onEdit, onRetry, onQuote, onBranch, onError }: {
  turn: Turn; assistant?: boolean; live?: boolean; disabled?: boolean; onEdit?: () => void; onRetry?: () => void;
  onQuote: () => void; onBranch?: () => void; onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState<{x:number;y:number}|null>(null);
  const copy = () => {
    void copyMessageContent(assistant ? turn.reply : turn.text, assistant ? [] : turn.attachments as SavedAttachment[], restoreMessageAttachment).then(result => {
      setCopied(true); setTimeout(() => setCopied(false), 1600);
      if (result.previews) onError(`已复制，其中${result.previews}张旧图片仅保留预览`);
    }, error => onError(error instanceof Error ? error.message : '复制失败，请重试'));
  };
  const stable = Boolean(turn.sessionId && turn.revision && (assistant ? turn.replyIndex : turn.sourceIndex) !== undefined);
  if (assistant && (live || turn.phase && !['done','error','stopped','attention'].includes(turn.phase) || !turn.reply.trim())) return null;
  return <><div className="ide-message-actions">
    <ActionButton aria-label={assistant ? '复制回复' : '复制输入'} onClick={copy} onContextMenu={event=>{event.preventDefault();setMenu({x:event.clientX,y:event.clientY});}}>{copied ? <Check size={13} /> : <Copy size={13} />}</ActionButton>
    <ActionButton aria-label={assistant ? '引用回复' : '引用输入'} onClick={onQuote}><Quote size={13} /></ActionButton>
    {!assistant && <><ActionButton aria-label="重新编辑" disabled={disabled || !stable} hint={!stable ? '记录保存后可编辑' : '编辑后在独立分支中发送，保留原记录'} onClick={onEdit}><Pencil size={13} /></ActionButton>
      <ActionButton aria-label="重试这条输入" disabled={disabled || !stable} onClick={onRetry}><RotateCcw size={13} /></ActionButton></>}
    {assistant && <ActionButton aria-label="从此回复新建标签页" disabled={disabled || !stable} onClick={onBranch}><GitBranch size={13} /></ActionButton>}
  </div><MessageClipboardMenu position={menu} onClose={()=>setMenu(null)} onCopy={copy}
    onText={()=>{void request('copy',{text:assistant?turn.reply:turn.text}).catch(error=>onError(String(error)));}}/></>;
}
