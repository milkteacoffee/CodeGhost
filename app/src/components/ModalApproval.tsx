// ══════════════════════════════════════════════════
// 工具执行审批弹窗：计划模式逐步确认 / 高风险操作确认
// ══════════════════════════════════════════════════
import { useEffect } from 'react';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { useDialogFocus } from './useDialogFocus';
import type { ExecutionNotice } from '../api/commandBoundary';

export interface PendingApproval {
  execution?: ExecutionNotice;
  summary: string;
  toolName: string;
  highRisk: boolean;
  mandatory?: boolean;
  detail: string;
}

interface Props {
  pending: PendingApproval;
  onApprove: () => void;
  onReject: () => void;
  /** 本轮剩余步骤全部放行，不再逐个打断。只读工具不占用该通道，故始终提供。 */
  onApproveAll?: () => void;
}

export function ModalApproval({ pending, onApprove, onReject, onApproveAll }: Props) {
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onReject);
  const taskBudget = pending.toolName === 'task_budget_continue';
  const knowledgeWrite = pending.toolName === 'write_knowledge';
  const metered = ['task_budget_continue', 'transcribe_audio', 'generate_image', 'generate_audio', 'generate_video', 'generate_asset_batch'].includes(pending.toolName);
  const execution = pending.execution;
  const command = ['exec_command', 'start_process', 'process_write_stdin', 'resize_process'].includes(pending.toolName);
  const title = taskBudget ? '继续当前任务？' : knowledgeWrite ? '确认保存长期项目知识'
    : metered ? '确认付费请求' : command ? '确认执行命令' : '确认操作';
  const warning = taskBudget ? '' : knowledgeWrite ? '只新建这一份，不覆盖已有知识。请检查正文是否包含密钥。'
    : metered ? '仅授权当前费用、端点和输入内容。失败或取消仍可能计费。'
    : pending.highRisk ? '操作可能不可撤销，请核对目标和内容。' : '';
  const policy = taskBudget ? '确认后再给这个任务同样额度，从当前位置继续。每个任务花费上限填0时，只允许当前这一次请求，下一次仍会询问。每天、每月花费上限和工具权限确认仍然有效。正在处理的请求和没有价格的用量可能让实际账单更高。' : pending.mandatory ? '放手去做、许愿模式、权限 allow 规则和此前的“全部放行”都不能跳过这次确认。' : metered ? '不会自动重试。下次付费请求仍需单独确认。'
    : knowledgeWrite ? '其他知识需单独确认。请勿保存一次性日志或未经确认的结论。' : '';
  const description = ['approval-operation', (execution || command) && 'approval-boundary', warning && 'approval-warning'].filter(Boolean).join(' ');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || event.defaultPrevented || !dialogRef.current?.contains(document.activeElement)) return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        onApprove();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onApprove, dialogRef]);

  return (
    <div className="modal-mask">
      <div ref={dialogRef} className="modal modal-sm approval-modal" data-risk={pending.highRisk} role="dialog" aria-modal="true" aria-labelledby="approval-title" aria-describedby={description} tabIndex={-1}>
        <div className="modal-head">
          <span className="modal-title" id="approval-title">{title}</span>
          <div className="flex-sp" />
          {pending.highRisk && <span className="approval-risk">{taskBudget ? '花费已到上限' : pending.mandatory || knowledgeWrite ? '需逐次确认' : '高风险'}</span>}
        </div>
        <div className="modal-body">
          <div className="approval-summary" id="approval-operation">
            <I name={pending.highRisk ? 'i-stop' : 'i-edit'} size={14} />
            <span>{execution?.operation ?? pending.summary}</span>
          </div>
          {execution ? <dl id="approval-boundary" className="approval-boundary" aria-label="本次执行范围">
            {execution.rows.map(([label, value]) =>
              <div key={label}><dt>{label}</dt><dd><bdi>{value}</bdi></dd></div>)}
          </dl> : command && <div id="approval-boundary" className="execution-environment">执行范围未核实，请按无沙箱隔离处理。</div>}
          {warning && <div className="approval-tip" id="approval-warning">{warning}</div>}
          {pending.detail && pending.detail !== '{}' && <pre className="approval-detail" tabIndex={0}>{pending.detail}</pre>}
          {policy && <details className="approval-policy">
            <summary tabIndex={0}>确认规则</summary>
            <p>{policy}</p>
          </details>}
        </div>
        <div className="modal-foot">
          <Tooltip label={taskBudget ? '停止任务' : '拒绝这一步'} description={taskBudget ? '保留已完成的操作。' : '跳过这一步，停止自动推进。'} shortcut="Esc" placement="top">
            <button className="btn btn-secondary" data-dialog-initial={pending.highRisk || undefined} onClick={onReject}>{taskBudget ? '停止任务' : '拒绝'}</button>
          </Tooltip>
          {onApproveAll && !pending.mandatory && !metered && !knowledgeWrite && (
            <Tooltip label="本轮全部放行" description="仅本轮跳过常规确认。须确认、禁止规则及费用确认仍有效。" placement="top">
              <button className="btn" onClick={onApproveAll}>全部放行</button>
            </Tooltip>
          )}
          {knowledgeWrite ? <Tooltip label="确认保存这一份" description="仅批准当前知识正文，修改后的候选必须重新确认。" shortcut="Ctrl+Enter" placement="top">
            <button className="btn btn-primary" data-dialog-initial={!pending.highRisk || undefined} onClick={onApprove}>确认保存这一份</button>
          </Tooltip> : <Tooltip label={taskBudget ? '确认并继续' : '允许执行'} description={taskBudget ? '按设定额度继续。填0只放行当前一次。' : '仅允许这一步，随后继续任务。'} shortcut="Ctrl+Enter" placement="top">
            <button className="btn btn-primary" data-dialog-initial={!pending.highRisk || undefined} onClick={onApprove}>{taskBudget ? '确认并继续' : '允许执行'}</button>
          </Tooltip>}
        </div>
      </div>
    </div>
  );
}
