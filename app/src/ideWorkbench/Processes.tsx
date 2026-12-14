import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Square, ArrowUpRight } from 'lucide-react';
import { ActionButton } from '../components/ActionTooltip';
import { PanelState } from './PanelState';
import { post, request } from './protocol';

interface ProcessEntry { panelId: string; requestId: string; label: string; model: string; pid?: number;
  running: boolean; children: Array<{ pid: number; running: boolean; startedAt?: string }> }

/** 只控制宿主当前持有的任务；不从历史 PID 恢复权限。 */
export function Processes() {
  const [items, setItems] = useState<ProcessEntry[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const refresh=useCallback(async () => {
    setBusy(true); setError('');
    try { setItems((await request<{items: ProcessEntry[]}>('processes')).items); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '进程读取失败'); }
    finally { setBusy(false); }
  },[]);
  useEffect(() => {
    let mounted=true;
    void request<{items:ProcessEntry[]}>('processes').then(result=>{if(mounted)setItems(result.items);})
      .catch(failure=>{if(mounted)setError(failure instanceof Error?failure.message:'进程读取失败');})
      .finally(()=>{if(mounted)setBusy(false);});
    return ()=>{mounted=false;};
  },[]);
  return <section aria-label="进程管理"><div className="settings-title"><h2>进程</h2>
    <ActionButton aria-label="刷新进程" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} /></ActionButton></div>
    <p className="muted">当前项目中由插件持有的任务与子进程。</p>
    {error && <PanelState kind="error" title="进程读取失败" description={error} onRetry={() => void refresh()} />}
    {busy && <PanelState kind="loading" title="正在读取进程…" />}
    {!busy && !error && !items.length && <PanelState title="没有正在运行的任务" description="任务启动后可在这里查看和停止。" />}
    {items.map(item => <article className="provider-card" key={item.requestId}><div><strong>{item.label}</strong>
      <small className="capability">{item.running ? '运行中' : '已结束'}</small>
      <ActionButton aria-label={'定位任务 ' + item.label} onClick={() => post('selectPanel', {panelId:item.panelId})}><ArrowUpRight size={14} /></ActionButton>
      <ActionButton aria-label={'停止任务 ' + item.label} disabled={busy || !item.running} onClick={() => {
        setBusy(true); void request('stopPanelProcess', {panelId:item.panelId,requestId:item.requestId})
          .then(refresh).catch(failure => { setError(failure.message); setBusy(false); });
      }}><Square size={13} /></ActionButton></div>
      <p className="muted">{item.model || '模型连接准备中'}{item.pid ? ` · PID ${item.pid}` : ''}</p>
      {!!item.children.length && <details><summary>子进程 {item.children.length}</summary>{item.children.map(child => <p key={child.pid} className="muted">PID {child.pid} · {child.running ? '运行中' : '已退出'}</p>)}</details>}
    </article>)}
  </section>;
}
