import { ArrowDown, ArrowUp, Check, CornerDownLeft, FileCode2, Folder, Info, MonitorCog, Plus, RefreshCw, Search, TextSearch, Braces, X } from 'lucide-react';
import { displayLocalPath } from '../api/localFileBrowser';
import { fileComposerBinding } from '../api/fileSnippetReference';
import { MAX_PROJECT_LOCATIONS, PROJECT_SELECTION_EVENT, projectLocation, type ProjectLocation, type ProjectSelection } from '../api/projectLocations';
import { createPortal } from 'react-dom';
import { useDialogFocus } from './useDialogFocus';
import './interaction-polish.css';
import { useEffect, useRef, useState } from 'react';
import { searchFiles, searchSymbols, refreshWorkspaceIndex, type IndexStatus } from '../api/indexer';
import { searchContentReport } from '../api/fs';
import { useAppSelector, useAppState } from '../store/store';
import { ProjectLanguageStatus } from './LanguageSupportSettings';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import './project-tools.css';

type SearchKind = 'files' | 'content' | 'symbols';
type SearchResult = ProjectLocation & { text?: string };
const scopes = [
  { id: 'files', name: '文件', label: '文件名 / 路径', Icon: FileCode2, hint: '搜索文件名或路径' },
  { id: 'content', name: '内容', label: '文件内容', Icon: TextSearch, hint: '搜索项目内的文字' },
  { id: 'symbols', name: '符号', label: '代码符号', Icon: Braces, hint: '查找函数、类或变量' },
] as const;
const LIMIT = 50;

export function ProjectTools() {
  const workspacePath = useAppSelector(state => state.sessions[state.mode].find(session => session.id === state.sessionId)?.workspacePath || state.workspacePath);
  const { mode, sessionId, draftRevision } = useAppState(['mode', 'sessionId', 'draftRevision']);
  const binding = fileComposerBinding(sessionId || '', workspacePath, mode);
  const identity = binding + ':' + draftRevision;
  const [openedFor, setOpenedFor] = useState('');
  const open = Boolean(workspacePath && openedFor === identity);
  const close = () => setOpenedFor('');
  const restoreTarget = useRef<HTMLElement | null>(null);
  const panel = useDialogFocus<HTMLDivElement>(open, close, restoreTarget);
  const inserted = () => {
    restoreTarget.current = document.getElementById('chatInput');
    close();
  };
  useEffect(() => { if (!open && openedFor) setOpenedFor(''); }, [open, openedFor]);

  return <div className="project-tools">
    <Tooltip label="项目工具" description={workspacePath ? "搜索并引用代码，查看本机组件。" : "选择项目文件夹后可用。"} placement="bottom"><button type="button" className="icon-btn project-tools-trigger" disabled={!workspacePath} aria-label="项目搜索与组件" aria-expanded={open} onClick={() => { restoreTarget.current = null; setOpenedFor(open ? '' : identity); }}><I name="i-toolbox" size={16} /></button></Tooltip>
    {open && createPortal(<div className="modal-mask project-tools-mask" onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div ref={panel} className="project-tools-panel" role="dialog" aria-modal="true" aria-label="当前项目工具" tabIndex={-1}>
        <ProjectToolsContent key={identity} binding={binding} workspacePath={workspacePath} onClose={close} onInsert={inserted} />
      </div>
    </div>, document.getElementById('app') ?? document.body)}
  </div>;
}

function ProjectToolsContent({ workspacePath, binding, onClose, onInsert }: { binding: string; workspacePath: string; onClose: () => void; onInsert: () => void }) {
  const [tab, setTab] = useState<'search' | 'components'>('search');
  const [kind, setKind] = useState<SearchKind>('files');
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<ProjectLocation[]>([]);
  const [help, setHelp] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [index, setIndex] = useState<IndexStatus | null>(null);
  const [indexError, setIndexError] = useState('');
  const [indexing, setIndexing] = useState(false);
  useEffect(() => {
    let current = true;
    setCursor(0); setResults([]); setError(''); setNote('');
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
    setIndexing(true); setIndexError('');
    try { setIndex(await refreshWorkspaceIndex(workspacePath)); }
    catch (reason) { setIndexError(String(reason)); }
    finally { setIndexing(false); }
  };
  const displayPath = displayLocalPath(workspacePath);
  const name = displayPath.split(/[\\/]/).filter(Boolean).pop() || displayPath;
  const scope = scopes.find(item => item.id === kind)!;
  const toggle = ({ path, line }: ProjectLocation) => {
    const key = projectLocation({ path, line });
    if (!key) { setError('这个位置无法引用'); return; }
    const chosen = selected.some(item => projectLocation(item) === key);
    if (!chosen && selected.length >= MAX_PROJECT_LOCATIONS) { setError('一次最多引用 ' + MAX_PROJECT_LOCATIONS + ' 个位置'); return; }
    setError('');
    setSelected(chosen ? selected.filter(item => projectLocation(item) !== key) : [...selected, { path, line }]);
    input.current?.focus();
  };
  const insert = () => {
    if (!selected.length) return;
    const detail: ProjectSelection = { binding, locations: selected };
    window.dispatchEvent(new CustomEvent(PROJECT_SELECTION_EVENT, { detail }));
    if (detail.accepted) onInsert();
    else setError('当前输入框不可用，请回到原对话后再试');
  };
  return <>
    <header className="project-tools-head">
      <div className="project-tools-path" title={displayPath}><Folder size={16} /><strong>{name}</strong></div>
      <div className="project-tools-tabs" role="group" aria-label="项目工具页面">
        <button type="button" aria-label="搜索项目文件" aria-pressed={tab === 'search'} onClick={() => { setTab('search'); requestAnimationFrame(() => input.current?.focus()); }}><Search />搜索</button>
        <button type="button" aria-label="语言与本机组件" title="识别本机组件，不安装工具链" aria-pressed={tab === 'components'} onClick={() => setTab('components')}><MonitorCog />环境</button>
      </div>
      <button type="button" className="project-tools-icon" aria-label="关闭项目工具" onClick={onClose}><X /></button>
    </header>
    {tab === 'search' ? <>
      <div className="project-tools-search">
        <Search size={19} />
        <input ref={input} data-dialog-initial type="search" aria-label="搜索当前项目" maxLength={256}
          aria-controls="project-results" aria-activedescendant={results[cursor] ? 'project-hit-' + cursor : undefined}
          placeholder={scope.hint} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              if (event.repeat) return;
              if (event.ctrlKey || event.metaKey) insert();
              else if (results[cursor]) toggle(results[cursor]);
            }
            if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              const next = (cursor + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
              setCursor(next);
              list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
            }
          }} />
        <div className="project-tools-kinds" role="group" aria-label="项目搜索类型">
          {scopes.map(({ id, name: title, label, Icon }) =>
            <button type="button" key={id} aria-label={label} aria-pressed={kind === id} onClick={() => { setKind(id); input.current?.focus(); }}><Icon />{title}</button>)}
        </div>
      </div>
      <div className="project-tools-results" id="project-results" aria-busy={busy}>
        {busy ? <p role="status">搜索中…</p> : !query.trim() ? null : !error && !results.length ? <p role="status">未找到匹配项</p> :
          <ol ref={list}>{results.map((result, position) => {
            const key = projectLocation(result);
            const chosen = selected.some(item => projectLocation(item) === key);
            return <li key={key + ':' + position}>
              <button type="button" id={'project-hit-' + position} data-current={cursor === position} aria-pressed={chosen}
                onClick={() => { setCursor(position); toggle(result); }}>
                <scope.Icon size={16} /><span><code>{result.path}{result.line ? ':' + result.line : ''}</code>
                {result.text && <pre>{result.text}</pre>}</span>{chosen ? <Check size={16} /> : <Plus size={16} />}
              </button>
            </li>;
          })}</ol>}
      </div>
      {note && <p>{note}</p>}
      {Boolean(selected.length) && <div className="project-tools-selection" aria-label="已选引用">
        {selected.map(item => {
          const key = projectLocation(item);
          return <button key={key} type="button" title={key} aria-label={'移除 ' + key} onClick={() => toggle(item)}><span>{key}</span><X /></button>;
        })}
      </div>}
      <footer className="project-tools-index">
        <button type="button" aria-label="搜索说明" aria-expanded={help} onClick={() => setHelp(!help)}><Info />本地</button>
        <button type="button" aria-label="刷新代码索引" disabled={indexing} onClick={() => void refresh()}><RefreshCw />{indexing ? '刷新中' : '刷新索引'}</button>
        <span role="status">{index ? `${index.files} 个源码文件 · ${index.symbols} 个符号` : ''}</span>
        {selected.length ? <button className="project-tools-insert" type="button" aria-keyshortcuts="Control+Enter" onClick={insert}>引用 {selected.length} 项<kbd>Ctrl ↵</kbd></button>
          : results.length > 0 && <span className="project-tools-keys"><ArrowUp /><ArrowDown />选择<CornerDownLeft />加入</span>}
      </footer>
      {indexError && <p role="alert" className="project-tools-error">{indexError}</p>}
      {help && <p className="project-tools-help">只搜本项目，遵循忽略规则，最多显示 {LIMIT} 条。索引用于定位符号。搜索不上传代码，引用只把位置放入草稿。</p>}
    </> : <div className="project-tools-environment"><ProjectLanguageStatus defaultOpen workspacePath={workspacePath} index={index} /></div>}
    {tab === 'search' && error && <p role="alert" className="project-tools-error">{error}</p>}
  </>;
}
