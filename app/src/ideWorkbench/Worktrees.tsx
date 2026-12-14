import { Button } from '../components/ui/Button';
import { ActionButton } from '../components/ActionTooltip';
import { useEffect, useState } from 'react';
import { FolderOpen, Plus, Trash2, RefreshCw } from 'lucide-react';
import { request } from './protocol';
import { workspaceRequest } from './Management';
import { PanelState } from './PanelState';

interface Worktree { path: string; branch: string; clean: boolean; isMain: boolean; isCurrent: boolean; locked: boolean }
export function Worktrees() {
  const [items, setItems] = useState<Worktree[]>([]);
  const [destination, setDestination] = useState('');
  const [branch, setBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : '操作未完成'); }
    finally { setBusy(false); }
  }
  async function load() { setItems((await workspaceRequest<{ items: Worktree[] }>({ action: 'worktrees' })).items); }
  useEffect(() => { void run(load); }, []);
  return <section aria-label="工作副本"><div className="settings-title"><h2>工作副本</h2><ActionButton disabled={busy} aria-label="刷新工作副本" onClick={() => void run(load)}><RefreshCw size={14} /></ActionButton></div>
    <p className="muted">为并行任务创建独立目录。</p>
    {notice && <PanelState kind="error" title="未能完成操作" description={notice} onRetry={() => void run(load)} />}
    {busy && <PanelState kind="loading" title="正在读取工作副本…" />}
    {!busy && !notice && !items.length && <PanelState title="暂无工作副本" description="可在下方创建独立工作目录。" />}
    {items.map(item => <article className="provider-card" key={item.path}><div><strong>{item.branch || '游离提交'}</strong><small className="capability">{item.isCurrent ? '当前' : item.isMain ? '主工程' : item.clean ? '干净' : '有改动'}</small>
      {!item.isMain && !item.isCurrent && <ActionButton aria-label={'移除副本 ' + item.branch} disabled={busy || !item.clean || item.locked} onClick={() => void run(async () => {
        await workspaceRequest({ action: 'worktreeRemove', path: item.path }); await load();
      })}><Trash2 size={14} /></ActionButton>}</div><p className="muted">{item.path}</p></article>)}
    <form onSubmit={event => { event.preventDefault(); void run(async () => {
      await workspaceRequest({ action: 'worktreeCreate', branch, destination }); setBranch(''); setDestination(''); await load();
    }); }}><label>新分支名称<input required value={branch} maxLength={180} onChange={event => setBranch(event.target.value)} /></label>
      <label>副本目录<div className="field-action"><input required value={destination} onChange={event => setDestination(event.target.value)} placeholder="选择项目外的空目录" />
        <ActionButton type="button" disabled={busy} aria-label="浏览副本目录" onClick={() => void run(async () => {
          const result = await request<{ path: string }>('chooseDirectory'); setDestination(result.path);
        })}><FolderOpen size={14} /></ActionButton></div></label>
      <div className="settings-footer"><Button variant="primary" type="submit" disabled={busy}><Plus size={13} />创建副本</Button></div></form>
  </section>;
}
