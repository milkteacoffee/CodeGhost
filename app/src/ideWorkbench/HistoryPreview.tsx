import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { ActionButton } from '../components/ActionTooltip';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import type { IdeHistoryMessage } from '../api/ideInspection';
import { workspaceRequest } from './Management';
import { request } from './protocol';
import { PanelState } from './PanelState';
import { TurnProcess } from './TurnProcess';
import { MarkdownResources } from '../components/MarkdownResources';
import { loadIdeImage } from './imageResource';

interface Preview {
  sessionId: string; title: string; revision: string; messages: IdeHistoryMessage[];
  before: number | null; workspacePath: string; workspaceKind: string; canContinue: boolean;
}

/** 其他项目只预览正文，禁止把其文件资源映射到当前IDE工作区。 */
export function HistoryPreview({ sessionId, onBack, onOpen }: {
  sessionId: string; onBack: () => void; onOpen: () => void;
}) {
  const [page, setPage] = useState<Preview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  async function load(before?: number) {
    const token = ++epoch.current;
    setBusy(true); setError('');
    try {
      const next = await workspaceRequest<Preview>({ action: 'sessionPreview', sessionId, ...(before === undefined ? {} : { before }) });
      if (token !== epoch.current) return;
      if (next.sessionId !== sessionId || !Array.isArray(next.messages)) throw new Error('历史回执身份无效，请刷新');
      if (before !== undefined && page?.revision !== next.revision) throw new Error('此会话已在另一端更新，请刷新后重新读取');
      setPage(before === undefined ? next : { ...next, messages: [...next.messages, ...page!.messages] });
    } catch (error) { if (token === epoch.current) setError(error instanceof Error ? error.message : '历史读取失败'); }
    finally { if (token === epoch.current) setBusy(false); }
  }
  useEffect(() => { void load(); return () => { epoch.current++; }; }, [sessionId]);
  return <section className="ide-history" aria-label="历史会话预览">
    <div className="settings-title"><ActionButton aria-label="返回历史列表" onClick={onBack}><ArrowLeft size={15} /></ActionButton>
      <h2>{page?.title || '会话预览'}</h2><ActionButton aria-label="刷新预览" disabled={busy} onClick={() => void load()}><RefreshCw size={14} /></ActionButton></div>
    {page && <p className="history-scope">{page.workspaceKind === 'project' ? '项目对话' : '普通对话'}{page.workspacePath ? ` · ${page.workspacePath}` : ''}</p>}
    {page?.canContinue ? <button disabled={busy} onClick={() => { void request('openSession', { sessionId }).then(onOpen).catch(error => setError(String(error))); }}>在当前项目续聊</button>
      : page && <p className="history-scope">只读预览。{page.workspacePath ? '在对应项目打开插件，或在PC端选择此会话续聊。' : '可在PC端选择此普通对话续聊。'}</p>}
    {error && <PanelState kind="error" title="历史读取未完成" description={error} onRetry={() => void load()} />}
    {page?.before != null && <button disabled={busy} onClick={() => void load(page.before!)}>加载更早消息</button>}
    {busy && <PanelState kind="loading" title="正在读取会话…" />}
    <MarkdownResources loadImage={page?.canContinue ? loadIdeImage : undefined}>
    {page?.messages.map(message => <article className="ide-history-preview-message" key={`${message.sourceIndex}:${message.role}`}>
      <small>{message.role === 'user' ? '你' : message.role === 'assistant' ? 'CodeGhost' : '过程记录'}</small>
      {message.role === 'thinking' || message.role === 'tool-history' || message.role === 'notice'
        ? <TurnProcess running={false} turn={{ id: message.sourceIndex, text: '', reply: '', attachments: [],
          thinking: message.role === 'thinking' ? message.text : message.thinking ?? '', tools: message.tools ?? [],
          notices: message.tools?.length || message.role === 'thinking' ? [] : [message.text], phase: 'done' }} />
        : <>{message.thinking && <TurnProcess running={false} turn={{ id: message.sourceIndex, text: '', reply: '',
          attachments: [], thinking: message.thinking, tools: [], phase: 'done' }} />}<ResponseMarkdown text={message.text} /></>}
      {message.truncated && <p className="history-scope">此条较长，当前为有界预览，完整正文保留在共享历史中。</p>}
      {message.attachments?.map((attachment, index) => <p key={index} className="history-scope">附件：{attachment.name}</p>)}
    </article>)}
    </MarkdownResources>
    {!busy && page && !page.messages.length && <PanelState title="此会话暂无消息" />}
  </section>;
}
