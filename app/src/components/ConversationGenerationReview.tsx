import { createPortal } from 'react-dom';
import type { ConversationGeneration } from '../api/generation/conversation';
import { generationTimeoutMs } from '../api/generation/request';
import { useDialogFocus } from './useDialogFocus';
import { Tooltip } from './Tooltip';
import './conversation-generation.css';

export function ConversationGenerationReview({ pending, onApprove, onDismiss, onStop }: {
  pending: ConversationGeneration; onApprove: () => void; onDismiss: () => void; onStop: () => void;
}) {
  const item = pending.review.plan.items[0];
  const dialogRef = useDialogFocus<HTMLDivElement>(!pending.busy, onDismiss);
  const content = <section className="conversation-generation" aria-label={pending.busy ? '素材生成进度' : '对话生成确认'}>
    <strong>{pending.busy ? '正在生成…' : '确认生成'} · {item.request.model}</strong>
    <p>{item.endpoint.label} · {item.endpoint.baseUrl}</p>
    <p>{item.estimatedCost === undefined ? '费用未知，可能计费' : `预估 ${item.endpoint.pricing?.currency} ${item.estimatedCost.toFixed(4)}（非实际账单）`}
      {pending.busy ? '；可切换会话，结果仍保存在原对话。' : '；仅发送本次提示词，不发送对话历史。'}</p>
    {pending.busy && <p role="status">正在等待供应商生成，最长等待 {generationTimeoutMs(item.endpoint.kind) / 60_000} 分钟，不会自动重复请求。停止等待不代表远端取消或免费。</p>}
    <details><summary>本次内容与保存位置</summary><p className="conversation-generation-prompt">{item.request.prompt}</p>
      <code>{pending.review.workspacePath}/{item.request.path}</code></details>
    {!pending.busy && <div className="conversation-generation-actions">
      <Tooltip label="取消生成" description="关闭确认，不发送付费请求。"><button type="button" className="btn" data-dialog-initial onClick={onDismiss}>取消</button></Tooltip>
      <Tooltip label="确认生成" description="只批准这次提示词、模型和费用，不自动重复请求。"><button type="button" className="btn btn-primary" onClick={onApprove}>确认生成（可能计费）</button></Tooltip>
    </div>}
    {pending.busy && <Tooltip label="停止等待" description="停止本地等待，不保证供应商已取消或不收费。"><button type="button" className="btn" onClick={onStop}>停止等待</button></Tooltip>}
  </section>;
  if (pending.busy) return <div className="conversation-generation-progress">{content}</div>;
  return createPortal(<div className="modal-mask generation-confirm-overlay">
    <div ref={dialogRef} className="modal generation-confirm-dialog" role="dialog" aria-modal="true" aria-label="确认本次素材生成" tabIndex={-1}>
      <div className="modal-head"><strong>确认本次素材生成</strong><Tooltip label="关闭生成确认" description="取消本次请求，保留输入。"><button type="button" className="icon-btn" aria-label="关闭生成确认" onClick={onDismiss}>×</button></Tooltip></div>
      <div className="modal-body">{content}</div>
    </div>
  </div>, document.getElementById('app') ?? document.body);
}
