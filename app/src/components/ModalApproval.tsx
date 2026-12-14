// ══════════════════════════════════════════════════
// 工具执行审批弹窗：计划模式逐步确认 / 高风险操作确认
// ══════════════════════════════════════════════════
import { useEffect, useState } from 'react';
import { companionInteractions } from '../api/companionInteraction';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { useDialogFocus } from './useDialogFocus';
import { executionEnvironmentNote, useSandboxStatus } from '../api/sandboxState';
import type { ExecMode } from '../data/types';

export interface PendingApproval {
  executionMode?: ExecMode;
  summary: string;
  toolName: string;
  highRisk: boolean;
  mandatory?: boolean;
  detail: string;
}

interface Props {
  companionRun?: { sessionKey: string; runId: number };
  pending: PendingApproval;
  onApprove: () => void;
  onReject: () => void;
  /** 本轮剩余步骤全部放行，不再逐个打断。只读工具不占用该通道，故始终提供。 */
  onApproveAll?: () => void;
}

export function ModalApproval({ pending, onApprove, onReject, onApproveAll, companionRun }: Props) {
  const [comforted, setComforted] = useState(false);
  const dialogRef = useDialogFocus<HTMLDivElement>(true, onReject);
  const sandboxStatus = useSandboxStatus();
  const taskBudget = pending.toolName === 'task_budget_continue';
  const knowledgeWrite = pending.toolName === 'write_knowledge';
  const metered = ['task_budget_continue', 'transcribe_audio', 'generate_image', 'generate_audio', 'generate_video', 'generate_asset_batch'].includes(pending.toolName);
  // 只有 exec_command 走沙箱路径；托管进程（start_process / process_write_stdin）
  // 走的是 PTY 管理器，不受沙箱开关影响 —— 这里必须说清楚，否则开了沙箱的用户会被误导。
  const environmentNote = pending.toolName === 'exec_command'
    ? executionEnvironmentNote(sandboxStatus, pending.executionMode)
    : '执行环境：本机 · 托管进程不经过命令沙箱';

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
      <div ref={dialogRef} className="modal modal-sm approval-modal" data-risk={pending.highRisk} role="dialog" aria-modal="true" aria-labelledby="approval-title" aria-describedby="approval-operation" tabIndex={-1}>
        <div className="modal-head">
          <span className="modal-title" id="approval-title">{knowledgeWrite ? '确认保存长期项目知识' : '等待你确认这一步'}</span>
          <div className="flex-sp" />
          {pending.highRisk && <span className="approval-risk">{taskBudget ? '花费已到上限' : pending.mandatory || knowledgeWrite ? '需逐次确认' : '高风险'}</span>}
        </div>
        <div className="modal-body">
          {['exec_command', 'start_process', 'process_write_stdin'].includes(pending.toolName) && <div className="execution-environment">{environmentNote}</div>}
          <div className="approval-summary" id="approval-operation">
            <I name={pending.highRisk ? 'i-stop' : 'i-edit'} size={14} />
            <span>{pending.summary}</span>
          </div>
          <div className="approval-tip">
            {taskBudget ? '确认后再给这个任务同样额度，从当前位置继续。每个任务花费上限填0时，只允许当前这一次请求，下一次仍会询问。每天、每月花费上限和工具权限确认仍然有效；正在处理的请求和没有价格的用量可能让实际账单更高。' : pending.mandatory ? '这是必须逐次确认的危险操作。完全控制模式、权限 allow 规则和此前的“全部放行”都不能跳过这次确认。' : metered ? '这次确认仅授权当前费用、端点和输入内容。失败或取消仍可能计费；不会自动重试或用“全部放行”跳过下一次费用确认。' : pending.highRisk
              ? '该操作会删除文件、提交推送或执行命令，可能不可撤销。确认前请核对目标路径与内容。'
              : '该操作会修改项目文件。执行后可以在右侧「变更审查」查看具体 Diff。'}
          </div>
          {pending.detail && <pre className="approval-detail">{pending.detail}</pre>}
          {knowledgeWrite && <p className="desc">只新建这一份Markdown，不覆盖已有知识。不应包含密钥、一次性日志或未经确认的结论；其他知识仍需单独确认。</p>}
          {companionRun && <div className="approval-companion">
            <Tooltip label="审批时陪我一会儿" description="只让代码幽灵回应，不允许执行，也不改变审批状态。" placement="top">
              <button type="button" className="btn" onClick={() => {
                setComforted(companionInteractions.comfort(companionRun.sessionKey, companionRun.runId));
              }}>陪我一会儿</button>
            </Tooltip>
            <span role="status" aria-live="polite">{comforted ? '我在，慢慢决定。这一步仍未执行。' : '不急，确认之前也可以让精灵陪陪你。'}</span>
          </div>}
        </div>
        <div className="modal-foot">
          <Tooltip label={taskBudget ? '停止任务' : '拒绝这一步'} description={taskBudget ? '停止当前任务，保留已经完成的操作。' : '不执行该操作，并把结果反馈给 Agent，本轮任务停止自动推进。'} shortcut="Esc" placement="top">
            <button className="btn btn-secondary" data-dialog-initial={pending.highRisk || undefined} onClick={onReject}>{taskBudget ? '停止任务' : '拒绝'}</button>
          </Tooltip>
          {onApproveAll && !pending.mandatory && !metered && !knowledgeWrite && (
            <Tooltip label="本轮全部放行" description="本轮后续操作省去默认逐次确认；须确认、禁止规则及费用确认仍有效。切换任务或重新发送后恢复默认确认。" placement="top">
              <button className="btn" onClick={onApproveAll}>全部放行</button>
            </Tooltip>
          )}
          {knowledgeWrite ? <Tooltip label="确认保存这一份" description="仅批准当前知识正文，修改后的候选必须重新确认。" shortcut="Ctrl+Enter" placement="top">
            <button className="btn btn-primary" data-dialog-initial={!pending.highRisk || undefined} onClick={onApprove}>确认保存这一份</button>
          </Tooltip> : <Tooltip label={taskBudget ? '确认并继续' : '允许执行'} description={taskBudget ? '按花费上限设置继续任务；填0只放行当前一次。' : '执行该操作并继续任务。文件改动会同步到右侧审查区。'} shortcut="Ctrl+Enter" placement="top">
            <button className="btn btn-primary" data-dialog-initial={!pending.highRisk || undefined} onClick={onApprove}>{taskBudget ? '确认并继续' : '允许执行'}</button>
          </Tooltip>}
        </div>
      </div>
    </div>
  );
}
