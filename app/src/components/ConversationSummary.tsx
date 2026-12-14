import { useMemo, useState, type RefObject } from 'react';
import { FileText, ListTree, MessageSquare, Paperclip, Terminal } from 'lucide-react';
import type { Message } from '../data/types';
import { useAppSelector } from '../store/store';

export type SummaryTarget = (sessionId: string, index: number, message: Message) => void;
export type SummaryTargetRef = RefObject<SummaryTarget | null>;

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

export function ConversationSummary({ targetRef }: { targetRef: SummaryTargetRef }) {
  const session = useAppSelector(state => state.sessions[state.mode].find(item => item.id === state.sessionId));
  const { entries, partial } = useMemo(() => summarizeConversation(session?.messages ?? []), [session?.messages]);
  const visible = groups.filter(([id]) => entries[id].length);
  return <div className="conversation-summary">
    {partial && <p>摘要仅包含已加载的消息</p>}
    {!visible.length && <div className="summary-empty"><ListTree size={26} />暂无可定位的消息</div>}
    {session && visible.map(group => <SummaryGroup key={session.id + group[0]} group={group} items={entries[group[0]]}
      locate={index => targetRef.current?.(session.id, index, session.messages[index])} />)}
  </div>;
}
