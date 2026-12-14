import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { History, RefreshCw, X } from 'lucide-react';
import { ActionTooltip } from './ActionTooltip';
import { loadContinuationHistory, MAX_CONTINUATION_CHECKPOINT_HISTORY, type ContinuationCheckpointSummary } from '../api/continuationCheckpoint';
import './continuation-checkpoint-history.css';

/** 仅选择恢复入口；实际发送仍经过正常会话、工作区、预算与执行授权检查。 */
export function ContinuationCheckpointHistory({ sessionId, workspace, disabled, onSelect, load = loadContinuationHistory }: {
  sessionId: string; workspace: string; disabled?: boolean; onSelect: (id: string) => boolean;
  load?: typeof loadContinuationHistory;
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [items, setItems] = useState<ContinuationCheckpointSummary[]>([]);
  const lifecycle = useRef({ generation: 0, active: true });
  useEffect(() => { const state = lifecycle.current; state.active = true; return () => { state.active = false; state.generation++; }; }, []);
  const refresh = async () => {
    const state = lifecycle.current, current = ++state.generation; setBusy(true); setError('');
    try { const value = await load(sessionId, workspace); if (state.active && current === state.generation) setItems(value); }
    catch (cause) { if (state.active && current === state.generation) setError(cause instanceof Error ? cause.message : '读取任务检查点失败'); }
    finally { if (state.active && current === state.generation) setBusy(false); }
  };
  const portal = typeof document === 'undefined' ? undefined : document.getElementById('app') ?? undefined;
  return <Dialog.Root open={open} onOpenChange={value => { setOpen(value); if (value) void refresh(); }}>
    <ActionTooltip label="恢复任务检查点"><Dialog.Trigger asChild><button className="icon-btn" type="button"
      aria-label="恢复任务检查点" disabled={disabled || !sessionId || !workspace}><History size={15} /></button></Dialog.Trigger></ActionTooltip>
    <Dialog.Portal container={portal}><Dialog.Overlay className="cg-continuation-overlay" />
      <Dialog.Content className="cg-continuation-history"><header><Dialog.Title>任务检查点历史</Dialog.Title>
        <button type="button" aria-label="刷新任务检查点" disabled={busy} onClick={() => void refresh()}><RefreshCw size={15} /></button>
        <Dialog.Close asChild><button type="button" aria-label="关闭任务检查点"><X size={16} /></button></Dialog.Close></header>
        <Dialog.Description>保留最近 {MAX_CONTINUATION_CHECKPOINT_HISTORY} 个任务快照。选择后填入恢复指令；续办保留该任务之后的执行事实和费用归属，按当前文件核对，不撤销文件或重放操作。</Dialog.Description>
        {busy && <p role="status">正在读取任务检查点…</p>}
        {error && <p role="alert">{error}</p>}
        {!busy && !error && !items.length && <p>当前会话尚无已保存的任务检查点。</p>}
        {!busy && !error && <ul>{items.map(item => <li key={item.id}><button type="button" disabled={disabled} onClick={() => {
          if (onSelect(item.id)) setOpen(false);
        }}><span>检查点 #{item.sequence} · 任务 {item.taskId.slice(0, 12)}</span>
          <small>{item.createdAt ? new Date(item.createdAt).toLocaleString('zh-CN') : '历史时间未记录'}</small></button></li>)}</ul>}
      </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
