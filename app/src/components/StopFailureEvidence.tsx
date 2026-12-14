import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { restoreDesktopStopRecord, type DesktopStopRecord } from '../api/desktopFailure';
import { redactCredentialText } from '../api/credentialRedaction';
import type { GitStopFailure, StopFailureContext, StopFollowupFailure } from '../api/executionFailure';

const stageLabels = { tool_observer: '工具观察', plan_observer: '计划观察', subtask_observer: '子任务观察', activity_observer: '活动终态观察',
  session_persistence: '会话保存', error_event: '错误通知', result_event: '结果通知' };
function Followups({ items }: { items: StopFollowupFailure[] }) {
  return items.length ? <ul>{items.map(item => <li key={item.stage}>{stageLabels[item.stage]}：{item.message}</li>)}</ul> : null;
}
function Fact({ fact }: { fact: GitStopFailure }) {
  const flags = [['直接进程退出', fact.process_exited], ['标准输出结束', fact.stdout_eof], ['标准错误结束', fact.stderr_eof],
    ['进程关闭事件', fact.close_received], ['管道读取错误', fact.stream_error]] as const;
  return <div><p>Git 操作：{fact.operation} · 停止收尾上限：{fact.cleanup_timeout_ms} ms</p>
    <ul>{flags.map(([label, value]) => <li key={label}>{label}：{value ? '已观察到' : '未观察到'}</li>)}</ul>
    {fact.kill_error && <p>终止请求记录：{fact.kill_error}</p>}</div>;
}
function Context({ context }: { context: StopFailureContext }) {
  return <div><p>停止来源任务：{context.sourceTaskId}</p><ul>{context.tasks.map((task, index) => <li key={`${task.id}:${index}`}>
    <p>{task.title}（{task.id}）· 状态：{task.status}{task.stopFailureSourceTaskId ? ` · 停止来源：${task.stopFailureSourceTaskId}` : ''}</p>
    {task.stopFailure && <Fact fact={task.stopFailure} />}
    {task.isolationRecovery && <div className="stop-recovery-location"><p>隔离清理已延期</p><p>恢复 ID：{task.isolationRecovery.id}</p>
      <p>保留路径：<code>{task.isolationRecovery.path}</code></p><p>原工作区：<code>{task.isolationRecovery.workspacePath}</code></p></div>}
    <Followups items={task.stopFollowupFailures ?? []} />
    {task.nested && <Context context={task.nested} />}
  </li>)}</ul></div>;
}

/** 历史事实只有展示用途，无重试、清理、打开路径或授权动作。 */
export function StopFailureEvidence({ record, primaryError, children }: {
  record: DesktopStopRecord; primaryError?: string; children?: ReactNode;
}) {
  const restored = restoreDesktopStopRecord(record);
  if (!restored) return null;
  return <details className="stop-failure-evidence failure-notice-details">
    <summary><ChevronRight size={13} aria-hidden="true" />停止观测与恢复位置</summary>
    <div className="failure-detail-body">
      <p>这是已记录的停止未确认事实。未确认进程已停止，已发生的操作不会自动撤销；请核查进程和工作区。</p>
      <pre>{redactCredentialText(primaryError || restored.primaryError)}</pre>
      <Fact fact={restored.stopFailure} />
      {restored.stopContext && <Context context={restored.stopContext} />}
      {!!restored.stopFollowupFailures.length && <div><p>附加收尾异常</p><Followups items={restored.stopFollowupFailures} /></div>}
      {restored.detailsTruncated && <p>记录超过展示上限，部分明细已省略，不能据此认为其不存在或已处理。</p>}
      <p>恢复路径只作历史展示，不恢复工作区权限，也不会自动重放、合并或丢弃隔离。</p>
      {children}
    </div>
  </details>;
}
