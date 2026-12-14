import { Button } from '../components/ui/Button';
import { ActionButton } from '../components/ActionTooltip';
import { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { workspaceRequest } from './Management';
import { PanelState } from './PanelState';
interface Hook { id: string; name: string; event: string; kind: string; command: string; promptText: string;
  agentProfileId: string; mcpServerId: string; mcpToolName: string; mcpArguments: string; enabled: boolean }
interface Catalog { revision: string; hooks: Hook[]; events: string[] }
export function Hooks() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [editor, setEditor] = useState<Hook>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : '操作未完成'); }
    finally { setBusy(false); }
  }
  async function load() { setCatalog(await workspaceRequest<Catalog>({ action: 'hooks' })); }
  useEffect(() => { void run(load); }, []);
  return <section aria-label="钩子"><div className="settings-title"><h2>钩子</h2><Button disabled={busy} onClick={() => setEditor({ id: '', name: '', event: 'task_complete', kind: 'prompt', command: '',
    promptText: '', agentProfileId: '', mcpServerId: '', mcpToolName: '', mcpArguments: '', enabled: true })}><Plus size={13} />添加</Button></div>
    <p className="muted">在任务事件发生时执行已配置动作。</p>
    {notice && <PanelState kind="error" title="未能完成操作" description={notice} onRetry={() => void run(load)} />}
    {busy && <PanelState kind="loading" title="正在读取钩子…" />}
    {!busy && !notice && catalog && !catalog.hooks.length && !editor && <PanelState title="暂无钩子" description="点击添加，配置任务完成等事件的动作。" />}
    {!editor && catalog?.hooks.map(hook => <article className="provider-card" key={hook.id}><div><strong>{hook.name}</strong><small className="muted">{hook.event}</small>
      <ActionButton aria-label={'编辑钩子 ' + hook.name} disabled={busy} onClick={() => setEditor(hook)}><Pencil size={13} /></ActionButton><ActionButton aria-label={'删除钩子 ' + hook.name} disabled={busy} onClick={() => void run(async () => {
        setCatalog(await workspaceRequest<Catalog>({ action: 'deleteHook', revision: catalog.revision, item: hook }));
      })}><Trash2 size={13} /></ActionButton></div></article>)}
    {editor && <form onSubmit={event => { event.preventDefault(); void run(async () => {
      setCatalog(await workspaceRequest<Catalog>({ action: 'saveHook', revision: catalog?.revision, item: editor })); setEditor(undefined);
    }); }}><label>名称<input required maxLength={80} value={editor.name} onChange={event => setEditor({ ...editor, name: event.target.value })} /></label>
      <label>触发事件<select value={editor.event} onChange={event => setEditor({ ...editor, event: event.target.value })}>{catalog?.events.map(name => <option key={name}>{name}</option>)}</select></label>
      <label>动作<select value={editor.kind} onChange={event => setEditor({ ...editor, kind: event.target.value })}><option value="prompt">追加提示</option><option value="command">本地命令</option><option value="http">HTTP请求</option><option value="agent">Agent评估</option><option value="mcp_tool">MCP工具</option></select></label>
      {editor.kind === 'prompt' ? <label>提示内容<textarea required rows={6} value={editor.promptText} onChange={event => setEditor({ ...editor, promptText: event.target.value })} /></label>
        : editor.kind === 'agent' ? <label>Agent ID<input required value={editor.agentProfileId} onChange={event => setEditor({ ...editor, agentProfileId: event.target.value })} /></label>
        : editor.kind === 'mcp_tool' ? <>{[['mcpServerId', 'MCP Server ID'], ['mcpToolName', '工具名称'], ['mcpArguments', '参数 JSON']].map(([key, label]) => <label key={key}>{label}<input value={editor[key as keyof Hook] as string} onChange={event => setEditor({ ...editor, [key]: event.target.value })} /></label>)}</>
        : <label>{editor.kind === 'http' ? '请求地址' : '命令'}<input required value={editor.command} onChange={event => setEditor({ ...editor, command: event.target.value })} /></label>}
      <label className="horizontal">启用<input type="checkbox" checked={editor.enabled} onChange={event => setEditor({ ...editor, enabled: event.target.checked })} /></label>
      <div className="settings-footer"><Button type="button" onClick={() => setEditor(undefined)}>取消</Button><Button variant="primary" type="submit" disabled={busy}>保存</Button></div>
    </form>}
  </section>;
}
