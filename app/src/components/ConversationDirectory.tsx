import { useMemo, useState, type RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { FileText, ListTree, MessageSquare, Paperclip, Terminal, X } from 'lucide-react';
import type { Message } from '../data/types';

type Entry = { label: string; detail?: string; index: number; status?: 'pending' | 'failed' | 'ok' };
const groups = [
  ['files', '对话产物', FileText], ['resources', '对话附件', Paperclip],
  ['actions', '执行与验证', Terminal], ['requests', '用户请求', MessageSquare],
] as const;
const statuses = { pending: '待确认', failed: '失败', ok: '成功' };
const pageSize = 6;

function summarizeConversation(messages: readonly Message[]) {
  const entries: Record<typeof groups[number][0], Entry[]> = { files: [], resources: [], actions: [], requests: [] };
  const seen = new Set<string>();
  let partial = false;
  for (let index = messages.length - 1; index >= 0; index--) {
    const msg = messages[index];
    if (msg.historyRef) { partial = true; continue; }
    if (msg.t === 'user' && msg.text?.trim()) {
      entries.requests.push({ label: msg.text.trim().slice(0, 160), index });
    }
    for (const item of msg.attachments ?? []) {
      const key = 'resource:' + (item.resourceId || index + ':' + item.name);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.resources.push({ label: item.name, index });
    }
    for (const item of msg.artifacts ?? []) {
      const action = item.kind === 'command' || item.kind === 'verification' || item.kind === 'attempt';
      const key = JSON.stringify([item.kind, item.status, msg.taskWorkspacePath, item.path, action || !item.path ? item.title : undefined]);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = item.path?.split(/[\\/]/).filter(Boolean).pop();
      const label = action || !name ? item.title : (item.kind === 'deletion' ? '删除 · ' : '') + name;
      entries[action ? 'actions' : 'files'].push({ label, detail: item.path || item.title, status: item.status, index });
    }
  }
  return { entries, partial };
}

function SummaryGroup({ group: [id, title, Icon], items, locate }: {
  group: typeof groups[number]; items: Entry[]; locate: (index: number) => void;
}) {
  const [limit, setLimit] = useState(pageSize);
  return <section data-group={id}>
    <h3>{title}<span>{items.length}</span></h3>
    {items.slice(0, limit).map(({ label, detail, index, status }, i) =>
      <button key={index + ':' + i} type="button" title={'定位到原消息 · ' + (detail || label)} onClick={() => locate(index)}>
        <Icon size={15} aria-hidden="true" /><span>{label}</span>
        {status && <small data-status={status}>{statuses[status]}</small>}
      </button>)}
    {items.length > pageSize && <button className="summary-more" type="button"
      onClick={() => setLimit(limit < items.length ? limit + pageSize : pageSize)}>
      {limit < items.length ? '显示更多' : '收起'}</button>}
  </section>;
}

export function ConversationDirectory({ messages, menuButton, onDismiss, onLocate }: {
  messages: readonly Message[];
  menuButton: RefObject<HTMLButtonElement | null>;
  onDismiss: () => void;
  onLocate: (index: number) => void;
}) {
  const { entries, partial } = useMemo(() => summarizeConversation(messages), [messages]);
  const visible = groups.filter(([id]) => entries[id].length);
  return <Dialog.Root open onOpenChange={open => { if (!open) onDismiss(); }}>
    <Dialog.Portal container={document.getElementById('app') ?? undefined}>
      <Dialog.Overlay className="conversation-directory-overlay" />
      <Dialog.Content className="conversation-directory" aria-describedby={undefined}
        onCloseAutoFocus={event => {
          event.preventDefault();
          // 跳转时聊天区已经接管焦点，仅在普通关闭后返回会话菜单按钮。
          if (document.activeElement === document.body) menuButton.current?.focus({ preventScroll: true });
        }}>
        <header>
          <ListTree size={18} aria-hidden="true" />
          <Dialog.Title>对话目录</Dialog.Title>
          <Dialog.Close asChild><button type="button" className="icon-btn" aria-label="关闭对话目录"><X size={16} /></button></Dialog.Close>
        </header>
        <div className="conversation-summary">
          {partial && <p>目录仅包含已加载的消息</p>}
          {!visible.length && <div className="summary-empty">暂无可定位的消息</div>}
          {visible.map(group => <SummaryGroup key={group[0]} group={group} items={entries[group[0]]} locate={onLocate} />)}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
