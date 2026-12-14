import type { Message } from '../data/types';
import { Tooltip } from './Tooltip';
import { I } from './Icons';
import { useState } from 'react';
import { MessageClipboardMenu } from './MessageClipboardMenu';
import { copyMessageContent } from '../api/messageClipboard';

export function MessageActions({ message, onCopy, onQuote, onEdit, onRetry, onFork, readOnly }: {
  message: Message;
  onCopy: () => void;
  onQuote: () => void;
  onEdit?: () => void;
  onRetry?: () => void;
  /** 从这条消息处分叉出新会话；仅用户消息提供。 */
  onFork?: () => void;
  readOnly: boolean;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [notice, setNotice] = useState('');
  if (!message.id || !message.text && !message.attachments?.length || message.live) return null;
  return <><div className="message-actions" aria-label="消息操作">
    <Tooltip label="复制全部内容" placement="top"><button type="button" aria-label="复制正文" onClick={onCopy} onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}><I name="i-copy" size={14} /></button></Tooltip>
    <Tooltip label="引用消息" placement="top"><button type="button" aria-label="引用消息" disabled={readOnly} onClick={onQuote}><I name="i-quote" size={14} /></button></Tooltip>
    {onEdit && <Tooltip label="编辑并重发" description="在这条消息处编辑。" placement="top"><button type="button" aria-label="编辑并重发" disabled={readOnly} onClick={onEdit}><I name="i-edit" size={14} /></button></Tooltip>}
    {onRetry && <Tooltip label="重试此消息" placement="top"><button type="button" aria-label="重试此消息" disabled={readOnly} onClick={onRetry}><I name="i-refresh" size={14} /></button></Tooltip>}
    {onFork && <Tooltip label="从这里分叉" description="新建分支，原会话不变。" placement="top"><button type="button" aria-label="从这里分叉" disabled={readOnly} onClick={onFork}><I name="i-branch" size={14} /></button></Tooltip>}
  </div><MessageClipboardMenu position={menu} onClose={() => setMenu(null)} onCopy={onCopy}
    onText={() => { void copyMessageContent(message.text || '').catch(() => setNotice('复制失败，请重试')); }} />
    {notice && <small role="status">{notice}</small>}</>;
}
