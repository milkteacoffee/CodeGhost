import { HelpDetails } from './HelpDetails';
import { Children, useEffect, useRef, useState, type ComponentProps } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { useAppDispatch, useAppState } from '../store/store';
import { exportMemoryArchive, prepareMemoryArchive, readMemoryArchive } from '../api/memoryArchive';
import { importMemoryArchiveSelection, memoryArchiveRows, memoryTargetKey, type MemoryImportProgress } from '../api/memoryArchiveImport';
import type { MemoryArchivePreview } from '../api/memoryArchiveData';
import { memoryArchiveSources } from '../api/memoryArchiveSources';
import { MAX_USER_MEMORIES, readUserMemories } from '../api/userMemory';
import { MAX_PROJECT_MEMORIES, readProjectMemories } from '../api/projectMemory';
import { redactCredentialText } from '../api/credentialRedaction';
import { Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';
import './memory-transfer.css';

function TransferAction({ label, description = '备份只在本机处理；导入前请核对范围与完整内容。', ...props }: ComponentProps<'button'> & { label?: string; description?: string }) {
  const text = Children.toArray(props.children).filter(child => typeof child === 'string' || typeof child === 'number').join('');
  return <Tooltip label={label ?? text} description={description} placement="top"><button {...props} /></Tooltip>;
}

const kindLabels = { user: '个人记忆', project: '项目记忆', session: '会话记忆', knowledge: '项目知识' };

export function MemoryTransferSettings({ onChanged }: { onChanged?: () => void }) {
  const state = useAppState(['sending', 'sessions', 'workspacePath']);
  const dispatch = useAppDispatch();
  const latest = useRef(state); latest.current = state;
  const alive = useRef(true);
  const operation = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<MemoryArchivePreview>();
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<'export' | 'import'>('export');
  const [sourceProject, setSourceProject] = useState('');
  const [sourceDirectories, setSourceDirectories] = useState<string[]>(() => state.workspacePath ? [state.workspacePath] : []);
  const [targetWorkspace, setTargetWorkspace] = useState(state.workspacePath);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [targetConfirmed, setTargetConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState<MemoryImportProgress[]>([]);
  const [capacity, setCapacity] = useState<{ users: number; projects: number }>();
  useEffect(() => { alive.current = true; return () => { alive.current = false; operation.current?.abort(); }; }, []);

  const active = state.sending || state.sessions.work.some(session => session.status === 'run');
  useEffect(() => { if (active) operation.current?.abort(); }, [active]);
  const rows = preview ? memoryArchiveRows(preview) : [];
  const sourceProjects = [...new Set([...(preview?.scope.knowledgeWorkspaces ?? []), ...rows.flatMap(row => row.workspace ? [row.workspace] : [])])];
  const visible = rows.filter(row => !row.workspace || row.workspace === sourceProject);
  const scopedSelection = rows.some(row => selected.includes(row.key) && row.workspace);
  const handled = new Set(progress.filter(item => item.status !== 'failed').map(item => item.key));
  const remaining = selected.filter(key => !handled.has(key));
  const refreshCapacity = async (workspace = targetWorkspace) => {
    const [users, projects] = await Promise.all([readUserMemories(), readProjectMemories(workspace)]);
    if (alive.current) setCapacity({ users: MAX_USER_MEMORIES - users.length, projects: MAX_PROJECT_MEMORIES - projects.length });
  };
  const begin = () => {
    operation.current?.abort(); operation.current = new AbortController();
    setBusy(true); setError(''); setNotice('');
    return operation.current.signal;
  };
  const load = (next: MemoryArchivePreview, nextMode: 'export' | 'import', nextContent = '') => {
    setPreview(next); setContent(nextContent); setMode(nextMode); setSelected([]); setProgress([]);
    setConfirmed(false); setTargetConfirmed(false);
    setSourceProject(next.scope.knowledgeWorkspaces[0] ?? next.projects[0]?.workspace ?? '');
  };
  const changeSources = (paths: string[]) => {
    try {
      setSourceDirectories(memoryArchiveSources(paths).map(source => source.path));
      if (mode === 'export') { setPreview(undefined); setContent(''); setConfirmed(false); }
      setError(''); setNotice('知识来源已变更，请重新准备备份；未选择的项目不会读取。');
    } catch (error) { setError(redactCredentialText(String(error))); }
  };
  const chooseSources = async () => {
    const signal = begin();
    try {
      const paths = await open({ title: '选择要备份知识的项目（最多12个）', directory: true, multiple: true });
      signal.throwIfAborted();
      if (paths && alive.current) changeSources([...sourceDirectories, ...(Array.isArray(paths) ? paths : [paths])]);
    } catch (error) { if (alive.current) setError(redactCredentialText(String(error))); }
    finally { if (alive.current) setBusy(false); }
  };
  const chooseTarget = async () => {
    const signal = begin();
    try {
      const path = await open({ title: '选择所选来源项目的本机导入目标', directory: true, multiple: false });
      signal.throwIfAborted();
      if (!path || Array.isArray(path) || !alive.current) return;
      const workspace = memoryArchiveSources([path])[0].path;
      setTargetWorkspace(workspace); setTargetConfirmed(false); setConfirmed(false);
      setSelected(keys => keys.filter(key => !rows.find(row => row.key === key)?.workspace));
      setProgress(items => items.filter(item => !rows.find(row => row.key === item.key)?.workspace));
      await refreshCapacity(workspace);
      if (alive.current) setNotice('目标已切换，请重新选择项目条目并确认目标；此前已保存的数据不受影响。');
    } catch (error) { if (alive.current) setError(redactCredentialText(String(error))); }
    finally { if (alive.current) setBusy(false); }
  };
  const prepare = async () => {
    const signal = begin();
    setPreview(undefined); setContent(''); setConfirmed(false);
    try {
      const result = await prepareMemoryArchive(latest.current.sessions.work, sourceDirectories, signal);
      signal.throwIfAborted();
      if (alive.current) load(result.preview, 'export', result.content);
    } catch (error) { if (alive.current) setError(redactCredentialText(String(error))); }
    finally { if (alive.current) setBusy(false); }
  };
  const chooseArchive = async () => {
    const signal = begin();
    try {
      const path = await open({ title: '预览本地记忆备份', multiple: false, filters: [{ name: 'CodeGhost记忆备份', extensions: ['zip'] }] });
      signal.throwIfAborted();
      if (!path || Array.isArray(path)) return;
      const next = await readMemoryArchive(path);
      signal.throwIfAborted();
      if (alive.current) { load(next, 'import'); await refreshCapacity(); }
    } catch (error) { if (alive.current) setError(redactCredentialText(String(error))); }
    finally { if (alive.current) setBusy(false); }
  };
  const saveBackup = async () => {
    const signal = begin();
    try {
      const path = await save({ title: '保存本地记忆备份（不覆盖已有文件）', defaultPath: 'CodeGhost-' + new Date().toISOString().slice(0, 10) + '.codeghost-memory.zip',
        filters: [{ name: 'CodeGhost记忆备份', extensions: ['zip'] }] });
      signal.throwIfAborted();
      if (!path) return;
      await exportMemoryArchive(path, content);
      if (alive.current) setNotice('ZIP已保存到你选择的位置。已知凭据已脱敏，但备份仍可能包含私人内容，请仅通过可信介质迁移。');
    } catch (error) { if (alive.current) setError(redactCredentialText(String(error))); }
    finally { if (alive.current) setBusy(false); }
  };
  const importSelected = async () => {
    if (!preview || !confirmed || !remaining.length || (scopedSelection && !targetConfirmed)) return;
    if (latest.current.sending || latest.current.sessions.work.some(session => session.status === 'run')) { setError('请先等待所有运行中会话结束。'); return; }
    const signal = begin();
    try {
      const result = await importMemoryArchiveSelection(preview, remaining, targetWorkspace, {
        signal, progress: item => { if (alive.current) setProgress(items => [...items.filter(previous => previous.key !== item.key), item]); },
        sessionsCommitted: sessions => dispatch({ type: 'SET', payload: { sessions: { work: sessions } } }),
      });
      if (alive.current) {
        const imported = result.filter(item => item.status === 'imported').length;
        const existing = result.filter(item => item.status === 'already-present').length;
        const failed = result.filter(item => item.status === 'failed').length;
        const pending = remaining.length - result.length;
        setNotice('本次新增' + imported + '项，相同内容' + existing + '项，失败' + failed + '项，未开始' + pending + '项。逐项提交，不是跨层原子事务；失败时保留已保存项，不自动重试。');
        onChanged?.();
        await refreshCapacity();
      }
    } catch (error) { if (alive.current) setError(redactCredentialText(String(error))); }
    finally { if (alive.current) setBusy(false); }
  };

  return <section className="memory-transfer" aria-labelledby="memory-transfer-heading">
    <div className="settings-section-head"><div><h3 id="memory-transfer-heading">记忆备份与迁移</h3></div></div>
    <HelpDetails label="备份范围与限制"><p className="memory-transfer-scope">范围：全部个人与哈希项目短记忆、全部会话的累积记忆锚点，以及<strong>下方明确选择的项目</strong>知识。不扫描其他目录，不从哈希反查路径；完整会话历史仍使用会话菜单单独导出。单包32MiB、总计2048项，超限明确拒绝。备份是逐层读取的观测快照，不是跨项目原子快照。</p></HelpDetails>
    <div className="memory-transfer-sources">
      <h4>备份哪些项目的知识</h4>
      <p className="memory-transfer-meta">已选 {sourceDirectories.length}/12 个项目</p><HelpDetails label="备份隐私"><p>本地ZIP，不联网、不调用模型，不携带模型配置、密钥或工具授权。备份只保存来源哈希；内容中的私人路径需自行核对。任一所选知识库不可读时，整次备份停止。</p></HelpDetails>
      <div className="memory-transfer-actions">
        <TransferAction className="btn" type="button" disabled={busy || active} onClick={() => void chooseSources()}>添加项目文件夹</TransferAction>
        <TransferAction className="btn" type="button" disabled={busy || active || !state.workspacePath} onClick={() => changeSources([...sourceDirectories, state.workspacePath])}>添加当前项目</TransferAction>
      </div>
      <ul>{sourceDirectories.map(directory => <li key={directory}><div><code>{redactCredentialText(directory)}</code><span>{memoryTargetKey(directory)}</span></div><TransferAction className="btn" type="button" label={'移除知识来源 ' + directory} disabled={busy || active} onClick={() => changeSources(sourceDirectories.filter(item => item !== directory))}>移除</TransferAction></li>)}</ul>
      {!sourceDirectories.length && <p className="memory-transfer-meta">未选择知识来源：仍可备份个人、项目短记忆与会话锚点，不读取项目知识。</p>}
    </div>
    <div className="memory-transfer-actions">
      <TransferAction className="btn" type="button" disabled={busy || active} onClick={() => void prepare()}>准备本机备份</TransferAction>
      <TransferAction className="btn" type="button" disabled={busy || active} onClick={() => void chooseArchive()}>选择ZIP预览</TransferAction>
      {busy && <span role="status">正在本机处理…关闭设置将停止后续条目，正在落盘的一项可能已保存。</span>}
    </div>
    {error && <p className="memory-transfer-alert" role="alert">{error}</p>}
    {notice && <p className="memory-transfer-notice" role="status">{notice}</p>}
    {active && <p className="memory-transfer-alert">运行中暂不备份或导入，请先等待任务结束。</p>}
    {preview && <div className="memory-transfer-preview">
      <h4>{mode === 'export' ? '待保存备份' : '待导入备份'}</h4>
      <p>v{preview.version} · 个人{preview.users.length}条 · 项目{preview.projects.reduce((sum, group) => sum + group.memories.length, 0)}条（{preview.projects.length}组） · 会话锚点{preview.sessions.length}份 · 知识{preview.knowledge.length}份（{preview.scope.knowledgeWorkspaces.length}个来源）</p>
      <p className="memory-transfer-meta">内容指纹 <code>{preview.identity}</code></p>
      <label className="memory-transfer-source">查看来源项目<BoundedSelect aria-label="查看来源项目" value={sourceProject} disabled={busy} onChange={event => {
        setSourceProject(event.target.value); setSelected(keys => keys.filter(key => !rows.find(row => row.key === key)?.workspace)); setTargetConfirmed(false);
      }}><option value="">仅个人与会话记忆</option>{sourceProjects.map(workspace => <option key={workspace} value={workspace}>{workspace}{preview.scope.knowledgeWorkspaces.includes(workspace) ? ' · 已选知识来源' : ''}</option>)}</BoundedSelect></label>
      <p className="memory-transfer-meta">本范围展示{visible.length}项，其他项目{rows.length - visible.length}项未展示，不代表不存在。切换来源会取消原项目的勾选，不会删除数据。</p>
      {mode === 'import' && <>
        <p>本机目标：<code>{redactCredentialText(targetWorkspace || '尚未选择项目文件夹')}</code>{targetWorkspace && <span>（{memoryTargetKey(targetWorkspace)}）</span>}</p>
        <div className="memory-transfer-actions"><TransferAction className="btn" type="button" disabled={busy || active} onClick={() => void chooseTarget()}>选择本机目标项目</TransferAction></div>
        <p>可用容量：个人{capacity?.users ?? '未知'}条，目标项目{capacity?.projects ?? '未知'}条。每次只导入一个来源，其他来源需分别选择本机目标。超容量时请自行勾选保留项，不会静默截断或淘汰。</p>
        <label className="memory-transfer-check"><input type="checkbox" checked={targetConfirmed} disabled={busy || !targetWorkspace} onChange={event => setTargetConfirmed(event.target.checked)} />我确认把所选来源项目的短记忆和知识写入上述本机项目；不恢复备份中的原路径。</label>
      </>}
      <div className="memory-transfer-list">
        {visible.map(row => {
          const result = progress.find(item => item.key === row.key);
          return <div className="memory-transfer-item" key={row.key}>
            <div className="memory-transfer-item-head">{mode === 'import' && <input aria-label={'选择导入 ' + row.label} type="checkbox" checked={selected.includes(row.key)} disabled={busy || handled.has(row.key)} onChange={event => setSelected(keys => event.target.checked ? [...keys, row.key] : keys.filter(key => key !== row.key))} />}<span className="memory-transfer-kind">{kindLabels[row.kind]}</span><strong>{row.label}</strong></div>
            <details><summary>查看完整内容</summary><pre>{row.content || '（空内容）'}</pre></details>
            {result && <p role={result.status === 'failed' ? 'alert' : 'status'} className={result.status === 'failed' ? 'memory-transfer-alert' : 'memory-transfer-meta'}>{redactCredentialText(result.message)}</p>}
          </div>;
        })}
        {!visible.length && <p className="settings-empty">此范围没有可迁移记忆；未压缩的会话没有累积记忆锚点。</p>}
      </div>
      <label className="memory-transfer-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />{mode === 'export'
        ? '我已核对范围与所选来源；备份包含私人内容，未选项目知识和完整会话历史不在其中。v2需使用支持多项目归档的新版客户端。'
        : '我已逐项核对内容；短记忆默认暂停注入，知识保存为Markdown，会话锚点进入未绑定的历史。不会覆盖已有内容或恢复原授权。'}</label>
      <div className="memory-transfer-actions">{mode === 'export'
        ? <TransferAction className="btn primary" type="button" disabled={busy || active || !confirmed} onClick={() => void saveBackup()}>保存ZIP备份</TransferAction>
        : <TransferAction className="btn primary" type="button" disabled={busy || active || !confirmed || !remaining.length || (scopedSelection && !targetConfirmed)} onClick={() => void importSelected()}>确认导入所选{remaining.length}项</TransferAction>}
      </div>
    </div>}
  </section>;
}
