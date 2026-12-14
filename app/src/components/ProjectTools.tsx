import { Select } from './ui/Select';
import { createPortal } from 'react-dom';
import { useDialogFocus } from './useDialogFocus';
import './interaction-polish.css';
import { useEffect, useRef, useState } from 'react';
import { searchFiles, searchSymbols, refreshWorkspaceIndex, type IndexStatus } from '../api/indexer';
import { searchContentReport } from '../api/fs';
import { useAppSelector } from '../store/store';
import { ProjectLanguageStatus } from './LanguageSupportSettings';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import './project-tools.css';

type SearchKind = 'files' | 'content' | 'symbols';
type SearchResult = { path: string; line?: number; text?: string };
const LIMIT = 50;

export function ProjectTools() {
  const workspacePath = useAppSelector(state => state.sessions[state.mode].find(session => session.id === state.sessionId)?.workspacePath || state.workspacePath);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useDialogFocus<HTMLDivElement>(open, () => setOpen(false));
  useEffect(() => { setOpen(false); }, [workspacePath]);

  return <div className="project-tools">
    <Tooltip label="项目工具" description={workspacePath ? "搜索项目文件、内容与符号，查看本机组件。" : "选择项目文件夹后可用。"} placement="bottom"><button ref={anchor} type="button" className="icon-btn project-tools-trigger" disabled={!workspacePath} aria-label="项目搜索与组件" aria-expanded={open} onClick={() => setOpen(value => !value)}><I name="i-toolbox" size={16} /></button></Tooltip>
    {open && createPortal(<div className="modal-mask project-tools-mask" onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div ref={panel} className="project-tools-panel" role="dialog" aria-modal="true" aria-label="当前项目工具" tabIndex={-1}>
        <ProjectToolsContent key={workspacePath} workspacePath={workspacePath} onClose={() => setOpen(false)} />
      </div>
    </div>, document.getElementById('app') ?? document.body)}
  </div>;
}

function ProjectToolsContent({ workspacePath, onClose }: { workspacePath: string; onClose: () => void }) {
  const [tab, setTab] = useState<'search' | 'components'>('search');
  const [kind, setKind] = useState<SearchKind>('files');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [index, setIndex] = useState<IndexStatus | null>(null);
  const [indexing, setIndexing] = useState(false);
  useEffect(() => {
    let current = true;
    setResults([]); setError(''); setNote('');
    const trimmed = query.trim();
    if (!trimmed || tab !== 'search') { setBusy(false); return; }
    setBusy(true);
    const timer = window.setTimeout(() => {
      const run = async () => {
        if (kind === 'files') return { items: (await searchFiles(workspacePath, trimmed, LIMIT)).map(file => ({ path: file.relative_path })) };
        if (kind === 'symbols') return { items: (await searchSymbols(trimmed, LIMIT, workspacePath)).map(symbol => ({ path: symbol.relative_path, line: symbol.line, text: symbol.signature })) };
        const report = await searchContentReport(trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), '.', LIMIT, workspacePath);
        return { items: report.items, note: report.note };
      };
      void run().then(report => { if (current) { setResults(report.items); setNote('note' in report ? report.note ?? '' : ''); } }, reason => { if (current) setError(String(reason)); }).finally(() => { if (current) setBusy(false); });
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [workspacePath, query, kind, tab]);
  const refresh = async () => {
    if (indexing) return;
    setIndexing(true); setError('');
    try { setIndex(await refreshWorkspaceIndex(workspacePath)); }
    catch (reason) { setError(String(reason)); }
    finally { setIndexing(false); }
  };
  return <>
    <header><strong>当前项目工具</strong><button type="button" className="btn ghost" aria-label="关闭项目工具" onClick={onClose}>关闭</button></header>
    <p className="project-tools-path" title={workspacePath}>{workspacePath}</p>
    <div className="project-tools-tabs" role="group" aria-label="项目工具页面"><button type="button" className="btn" aria-pressed={tab === 'search'} onClick={() => setTab('search')}>搜索项目文件</button><button type="button" className="btn" aria-pressed={tab === 'components'} onClick={() => setTab('components')}>语言与本机组件</button></div>
    {tab === 'search' ? <>
      <div className="project-tools-search"><Select aria-label="项目搜索类型" value={kind} onChange={event => setKind(event.target.value as SearchKind)}><option value="files">文件名 / 路径</option><option value="content">文件内容</option><option value="symbols">代码符号</option></Select><input data-dialog-initial type="search" aria-label="搜索当前项目" maxLength={256} placeholder="输入文件名、内容或符号" value={query} onChange={event => setQuery(event.target.value)} /></div>
      <p>仅搜索当前项目，遵循忽略规则；依赖、构建产物、敏感文件等可能被跳过。最多显示 {LIMIT} 条结果。</p>
      <div className="project-tools-results" aria-busy={busy}>
        {busy ? <p role="status">正在搜索…</p> : !query.trim() ? <p>输入关键词即可搜索，不会调用模型或上传项目。</p> : !error && results.length === 0 ? <p role="status">未找到匹配项。</p> : <ol>{results.map((result, position) => <li key={`${result.path}:${result.line ?? ''}:${position}`}><code>{result.path}{result.line ? `:${result.line}` : ''}</code>{result.text && <pre>{result.text}</pre>}</li>)}</ol>}
      </div>
      {note && <p>{note}</p>}
      <div className="project-tools-index"><button type="button" className="btn" aria-label="刷新代码索引" disabled={indexing} onClick={() => void refresh()}>{indexing ? '正在刷新索引…' : '刷新代码索引'}</button><span>{index ? `${index.files} 个源码文件 · ${index.symbols} 个符号` : '代码索引用于定位符号、辅助 Agent 理解项目，不是把整个项目装入上下文。'}</span></div>
    </> : <><p>仅打开此页时识别本机组件；不会自动安装工具链。</p><ProjectLanguageStatus workspacePath={workspacePath} index={index} /></>}
    {error && <p role="alert" className="project-tools-error">{error}</p>}
  </>;
}
