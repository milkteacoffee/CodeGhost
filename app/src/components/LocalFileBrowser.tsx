import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, Search, RefreshCw, X, Copy, Trash2, FilePlus, FolderPlus, Scissors, Pencil, Link, PanelLeftClose, Expand, Minimize2, Crosshair, Navigation } from 'lucide-react';
import { ActionButton, ActionTooltip } from './ActionTooltip';
import { ChatFileDialog } from './ChatFileDialog';
import { LocalFilePreviewTabs } from './LocalFilePreviewTabs';
import { closePreviewTab } from '../api/filePreviewTabs';
import { performArtifactFileAction } from '../api/artifactOpen';
import { ContextMenu, type ContextMenuPosition } from './ContextMenu';
import { navigateFileTree } from './navigateFileTree';
import { LocalFileTree } from './LocalFileTree';
import { expandLocalDirectories, fileAncestorPaths, refreshLocalDirectories } from '../api/localFileTreeActions';
import { useAppSnapshot, useAppState } from '../store/store';
import { activeWorkspacePath } from '../api/gitPresentation';
import { browseLocalFiles as browse, displayLocalPath, LOCAL_FILE_REFERENCE_EVENT,
  type LocalDirectory, type LocalFileEntry, type LocalFilePreview, type LocalFileReference } from '../api/localFileBrowser';

type Operation = 'createFile' | 'createFolder' | 'rename' | 'copy' | 'move' | 'delete';
const FILE_ACTIONS = [
  ['createFile', '新建文件', FilePlus], ['createFolder', '新建文件夹', FolderPlus],
  ['rename', '重命名', Pencil], ['copy', '复制到…', Copy], ['move', '移动到…', Scissors], ['delete', '删除到恢复区', Trash2],
] as const;

/** 浏览授权独立于模型权限；文件管理必须显式操作，引用仅写入当前会话草稿。 */
export function LocalFileBrowser({ onCollapse }: { onCollapse?: () => void }) {
  const state = useAppState(['sessionId', 'workspacePath', 'sessions']);
  const workspace = activeWorkspacePath(state) || '';
  const getCurrentState = useAppSnapshot();
  const [directory, setDirectory] = useState<LocalDirectory>();
  const [cache, setCache] = useState<Record<string, LocalDirectory>>({});
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const needle = query.toLowerCase().trim();
    if (!needle || !directory) return;
    return [directory, ...Object.values(cache)].flatMap(dir => dir.entries.filter(entry =>
      !entry.directory && entry.path.toLowerCase().includes(needle)));
  }, [directory, cache, query]);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [selected, setSelected] = useState('');
  const [previews, setPreviews] = useState<LocalFilePreview[]>([]);
  const [activePath, setActivePath] = useState('');
  const preview = previews.find(item => item.path === activePath);
  const closePreviews = useCallback(() => { previewRequest.current++; setPreviews([]); setActivePath(''); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [followCurrent, setFollowCurrent] = useState(true);
  const tree = useRef<HTMLDivElement>(null);
  const expansion = useRef(0);
  const [menu, setMenu] = useState<(ContextMenuPosition & { entry: LocalFileEntry }) | null>(null);
  const [operation, setOperation] = useState<{ action: Operation; fingerprint: string }>();
  const [target, setTarget] = useState('');
  const token = useRef('');
  const generation = useRef(0);
  const occupied = useRef(false);
  const operationId = useRef(0);
  const directoryQueue = useRef<Promise<void>>(Promise.resolve());
  const previewRequest = useRef(0);
  useEffect(() => {
    if (!followCurrent || !activePath) return;
    const frame = requestAnimationFrame(() => {
      Array.from(tree.current?.querySelectorAll<HTMLElement>('[data-file-path]') ?? [])
        .find(element => element.dataset.filePath === activePath)?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [activePath, followCurrent]);
  const replaceDirectory = useCallback((root: string | undefined, expectedGeneration: number) => {
    const pending = directoryQueue.current.catch(() => undefined).then(async () => {
      if (generation.current !== expectedGeneration) { return; }
      setQuery(''); setDirectory(undefined); setCache({}); setExpanded(new Set()); setSelected(''); closePreviews();
      const previousToken = token.current;
      token.current = '';
      if (previousToken) { await browse({ action: 'close', token: previousToken }).catch(() => undefined); }
      if (generation.current !== expectedGeneration || !root) { return; }
      const value = await browse<LocalDirectory>({ action: 'open', root });
      if (generation.current !== expectedGeneration) {
        if (value.token) { await browse({ action: 'close', token: value.token }).catch(() => undefined); }
        return;
      }
      token.current = value.token ?? '';
      setDirectory(value); setCache({}); setExpanded(new Set());
    });
    directoryQueue.current = pending;
    return pending;
  }, [closePreviews]);
  useEffect(() => {
    const requestGeneration = ++generation.current;
    if (!workspace && !token.current) { return () => { if (generation.current === requestGeneration) { generation.current++; } }; }
    const currentOperation = ++operationId.current;
    occupied.current = true; setBusy(true); setError(''); setNotice('');
    void replaceDirectory(workspace || undefined, requestGeneration).catch(cause => {
      if (generation.current === requestGeneration) { setError(cause instanceof Error ? cause.message : String(cause)); }
    }).finally(() => {
      if (operationId.current === currentOperation) { occupied.current = false; setBusy(false); }
    });
    return () => { if (generation.current === requestGeneration) { generation.current++; } };
  }, [workspace, closePreviews, replaceDirectory]);
  useEffect(() => () => { generation.current++; operationId.current++; occupied.current = false; if (token.current) void browse({ action: 'close', token: token.current })
    .catch(() => { console.warn('文件浏览临时授权未完成释放，下次选目录将替换授权'); }); }, []);
  async function run(action: () => Promise<void>) {
    if (occupied.current) return; occupied.current = true; const currentOperation = ++operationId.current; setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (cause) { if (operationId.current === currentOperation) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (operationId.current === currentOperation) { occupied.current = false; setBusy(false); } }
  }
  async function choose(root?: string) {
    const expectedWorkspace = workspace;
    const chosen = root || await open({ directory: true, multiple: false, title: '选择要浏览的本机目录' });
    if (typeof chosen !== 'string' || (activeWorkspacePath(getCurrentState()) || '') !== expectedWorkspace) return;
    const requestGeneration = ++generation.current;
    await replaceDirectory(chosen, requestGeneration);
  }
  async function refresh() {
    if (!directory) return;
    const current = generation.current, grant = token.current, id = ++expansion.current;
    const cancelled = () => generation.current !== current || expansion.current !== id;
    const result = await refreshLocalDirectories(directory, cache, expanded,
      path => browse<LocalDirectory>({ action: 'list', token: grant, path }), cancelled);
    if (!result || cancelled()) return;
    setDirectory({ ...result.root, root: directory.root, token: directory.token });
    setCache(result.cache); setExpanded(result.expanded);
    if (result.skipped) setNotice(`有 ${result.skipped} 个目录未能刷新，已保留可用的历史列表。`);
  }
  async function expandAll() {
    if (!directory) return;
    const current = generation.current, id = ++expansion.current;
    const result = await expandLocalDirectories(directory, cache,
      path => browse<LocalDirectory>({ action: 'list', token: token.current, path }),
      () => current !== generation.current || id !== expansion.current);
    if (!result) return;
    setCache(result.cache); setExpanded(result.expanded);
    if (result.limited) setNotice('已展开本批目录；为保持响应，每次最多读取 100 个目录、10000 个条目。可继续逐层展开。');
  }
  async function revealCurrent() {
    if (!activePath) return;
    const current = generation.current;
    let loaded = { ...cache };
    for (const path of fileAncestorPaths(activePath)) {
      if (!loaded[path]) {
        const value = await browse<LocalDirectory>({ action: 'list', token: token.current, path });
        loaded = { ...loaded, [path]: value };
      }
      if (current !== generation.current) return;
    }
    setCache(loaded); setSelected(activePath); setExpanded(old => new Set([...old, ...fileAncestorPaths(activePath)]));
    requestAnimationFrame(() => Array.from(tree.current?.querySelectorAll<HTMLElement>('[data-file-path]') ?? [])
      .find(element => element.dataset.filePath === activePath)?.scrollIntoView({ block: 'nearest' }));
  }
  async function openEntry(entry: LocalFileEntry) {
    const currentGeneration = generation.current;
    const request = ++previewRequest.current;
    if (entry.directory) {
      setSelected(entry.path);
      if (expanded.has(entry.path)) { setExpanded(old => { const next = new Set(old); next.delete(entry.path); return next; }); return; }
      if (!cache[entry.path]) {
        const value = await browse<LocalDirectory>({ action: 'list', token: token.current, path: entry.path });
        if (currentGeneration !== generation.current) return;
        setCache(old => ({ ...old, [entry.path]: value }));
      }
      setExpanded(old => new Set([...old, entry.path])); return;
    }
    if (previews.some(item => item.path === entry.path)) { activatePath(entry.path); setSelected(entry.path); return; }
    const value = await browse<LocalFilePreview>({ action: 'read', token: token.current, path: entry.path });
    if (currentGeneration !== generation.current || request !== previewRequest.current) return;
    setSelected(entry.path); activatePath(entry.path); setPreviews(previous => [...previous, value]);
  }
  function activatePath(path: string) {
    setActivePath(path);
    if (followCurrent && path) setExpanded(old => new Set([...old, ...fileAncestorPaths(path)]));
  }
  async function reference(entry: LocalFileEntry, copy = false) {
    const sessionId = state.sessionId;
    const value = await browse<{ path: string }>({ action: 'reference', token: token.current, path: entry.path });
    if (copy) { await navigator.clipboard.writeText(displayLocalPath(value.path)); setNotice('路径已复制'); }
    else {
      if (getCurrentState().sessionId !== sessionId) throw new Error('会话已切换，路径未加入输入，请重新操作');
      const detail: LocalFileReference = { sessionId, path: value.path };
      window.dispatchEvent(new CustomEvent(LOCAL_FILE_REFERENCE_EVENT, { detail }));
      if (!detail.accepted) throw new Error('请先打开可编辑的对话输入框，再引用路径');
      setNotice('路径已加入当前输入，尚未发送');
    }
    setMenu(null);
  }
  async function prepare(action: Operation) {
    if (!menu) return;
    const entry = menu.entry;
    const creating = action === 'createFile' || action === 'createFolder';
    const result = creating ? { fingerprint: '' } : await browse<{ fingerprint: string }>({ action: 'prepare', token: token.current, path: entry.path });
    const parent = entry.directory ? entry.path : entry.path.split(/[\\/]/).slice(0, -1).join('/');
    setTarget(creating ? (parent ? parent + '/' : '') : entry.path);
    setOperation({ action, fingerprint: result.fingerprint });
  }
  async function commit() {
    if (!menu || !operation) return;
    const result = await browse<{ recoveryPath?: string }>({ action: operation.action, token: token.current,
      path: menu.entry.path, target, fingerprint: operation.fingerprint });
    setMenu(null); setOperation(undefined); closePreviews(); await refresh();
    setNotice(result.recoveryPath ? '已移至恢复区：' + displayLocalPath(result.recoveryPath) : '文件操作已完成');
  }
  const showMenu = (event: MouseEvent, entry: LocalFileEntry) => {
    if (busy) return; event.preventDefault(); event.stopPropagation(); setSelected(entry.path);
    const bounds = event.currentTarget.getBoundingClientRect();
    setMenu({ x: event.clientX || bounds.left + 12, y: event.clientY || bounds.top + 16, entry }); setOperation(undefined);
  };
  return <section className="cg-local-files" aria-label="工作区文件"><header><strong>文件</strong><span />
    {onCollapse && <ActionButton aria-label="收起工作区文件树" onClick={onCollapse}><PanelLeftClose size={14} /></ActionButton>}
    <ActionButton aria-label="选择本机目录" disabled={busy} onClick={() => void run(() => choose())}><FolderOpen size={15} /></ActionButton>
    <ActionButton aria-label="刷新文件列表" hint="刷新文件列表（保留展开目录）" disabled={busy || !directory} onClick={() => void run(refresh)}><RefreshCw size={14} /></ActionButton>
    <ActionButton aria-label="全部展开文件路径" disabled={busy || !directory} onClick={() => void run(expandAll)}><Expand size={14} /></ActionButton>
    <ActionButton aria-label="全部收缩文件路径" disabled={!directory} onClick={() => { expansion.current++; setExpanded(new Set()); }}><Minimize2 size={14} /></ActionButton>
    <ActionButton aria-label="定位当前浏览文件" disabled={busy || !activePath} onClick={() => void run(revealCurrent)}><Crosshair size={14} /></ActionButton>
    <ActionButton aria-label="追踪当前浏览文件" aria-pressed={followCurrent} onClick={() => {
      setFollowCurrent(value => !value);
      if (!followCurrent && activePath) setExpanded(old => new Set([...old, ...fileAncestorPaths(activePath)]));
    }}><Navigation size={14} /></ActionButton>
    {directory && <ActionButton aria-label="关闭目录" disabled={busy} onClick={() => void run(async () => {
      await browse({ action: 'close', token: token.current }); token.current = ''; generation.current++;
      setDirectory(undefined); setCache({}); closePreviews(); setMenu(null);
    })}><X size={14} /></ActionButton>}
  </header>
    {!directory ? <div className="cg-panel-empty"><FolderOpen size={22} />
      {workspace && <button className="btn" disabled={busy} onClick={() => void run(() => choose(workspace))}>浏览当前项目</button>}
      <button className="btn ghost" disabled={busy} onClick={() => void run(() => choose())}>选择目录</button></div> : <>
      <ActionTooltip label={displayLocalPath(directory.root ?? '')}><p tabIndex={0} className="cg-file-root" onContextMenu={event => showMenu(event, { name: '根目录', path: '', directory: true })}>{displayLocalPath(directory.root ?? '')}</p></ActionTooltip>
      <label className="workspace-filter"><Search size={14} aria-hidden="true" />
        <input type="search" aria-label="筛选已加载文件" placeholder="筛选已加载文件" value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
              event.stopPropagation(); event.preventDefault(); setQuery('');
            }
          }} />
      </label>
      {matches && <div className="workspace-filter-results">
        <span role="status">{matches.length} 个匹配文件</span>
        {matches.map(entry => <button type="button" key={entry.path} title={entry.path} disabled={busy}
          onClick={() => void run(async () => { await openEntry(entry); setQuery(''); })}>{entry.path}</button>)}
      </div>}
      <div hidden={Boolean(matches)} ref={tree} role="tree" aria-label="项目目录树" aria-busy={busy} onKeyDown={navigateFileTree}><LocalFileTree directory={directory} cache={cache} expanded={expanded}
        selected={selected} root={directory.root ?? ''} disabled={busy} onOpen={entry => void run(() => openEntry(entry))}
        onMenu={showMenu} /></div>
      {directory.omitted && <p className="muted">目录较大，仅展示部分文件；请展开子目录浏览。</p>}
    </>}
    {busy && <p className="muted" role="status">正在处理本机文件…</p>}{error && !menu && <p className="browser-error" role="alert">{error}</p>}
    {notice && <p className="browser-notice" role="status">{notice}</p>}
    <ContextMenu position={menu} label="文件操作" onClose={() => { if (!busy) { setMenu(null); setOperation(undefined); } }}>
      {error && <p role="alert">{error}</p>}
      {operation ? <form onSubmit={event => { event.preventDefault(); void run(commit); }}><strong>{FILE_ACTIONS.find(item => item[0] === operation.action)?.[1]}</strong>
        {operation.action === 'delete' ? <p>将 {menu?.entry.name} 移入所选目录的 .codeghost-file-trash，可在系统文件管理器中恢复。不会覆盖已有文件。</p>
          : <><label htmlFor="local-file-target">相对所选根目录的目标路径</label><input id="local-file-target" autoFocus value={target} onChange={event => setTarget(event.target.value)} required /></>}
        <div className="compact-actions"><button type="button" disabled={busy} onClick={() => setOperation(undefined)}>取消</button><button type="submit" disabled={busy}>确认{operation.action === 'delete' ? '删除' : '操作'}</button></div>
      </form> : <>
        <button role="menuitem" disabled={busy} onClick={() => menu && void run(() => reference(menu.entry))}><Link size={14} />引用路径到对话输入</button>
        <button role="menuitem" disabled={busy} onClick={() => menu && void run(() => reference(menu.entry, true))}><Copy size={14} />复制完整路径</button>
        {FILE_ACTIONS.map(([action, label, Icon]) => <button role="menuitem" key={action} disabled={busy || (!menu?.entry.path && !action.startsWith('create'))}
          className={action === 'delete' ? 'danger' : ''} onClick={() => void run(() => prepare(action))}><Icon size={14} />{label}</button>)}
      </>}
    </ContextMenu>
    {preview && <ChatFileDialog path={preview.path} sourceRoot={directory?.root}
      onOpenFile={() => performArtifactFileAction({ id: preview.path, kind: 'change', status: 'ok',
        title: preview.path, path: preview.path }, directory?.root, 'openWith')}
      navigation={{ items: Array.from(new Set([
        ...[directory, ...Object.values(cache)].flatMap(value => value?.entries || [])
          .filter(entry => !entry.directory).map(entry => entry.path),
        ...previews.map(item => item.path)])).map(path => ({ path })), busy, error,
        opened: previews.map(item => item.path),
        onCloseTabs: (paths, nextActive) => {
          const closing = new Set(paths);
          setPreviews(previous => previous.filter(item => !closing.has(item.path)));
          activatePath(nextActive); setSelected(nextActive);
        },
        onCloseTab: path => {
          const next = closePreviewTab(previews.map(item => item.path), activePath, path);
          setPreviews(previous => previous.filter(item => item.path !== path)); activatePath(next.active);
          setSelected(next.active);
        },
        onSelect: path => { const entry = [directory, ...Object.values(cache)].flatMap(value => value?.entries || [])
          .find(item => !item.directory && item.path === path);
          if (previews.some(item => item.path === path)) { activatePath(path); setSelected(path); }
          else if (entry) { void run(() => openEntry(entry)); } },
        externalTree: true }}
      onClose={closePreviews}><LocalFilePreviewTabs previews={previews} active={activePath} token={directory?.token ?? ''} /></ChatFileDialog>}
  </section>;
}
