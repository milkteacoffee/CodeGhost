import { Files, Terminal, ListChecks } from 'lucide-react';
import { ActionButton } from '../components/ActionTooltip';
import type { ExecutionEvent, Turn } from './protocol';
import type { FileStatistics } from './taskStatistics';

/** 任务摘要只依赖当前轮次的工具、计划和文件比较回执，不启动额外查询。 */
export function TaskStatusBar({ turn, progress, files, running, onReview, onActivity, english = false }: {
  turn?: Turn; progress?: ExecutionEvent['plan']; files?: FileStatistics; running: boolean;
  onReview: () => void; onActivity?: () => void; english?: boolean;
}) {
  const commands = turn?.tools.filter(tool => tool.name === 'exec_command') ?? [];
  const active = commands.filter(tool => tool.success === undefined).length;
  const completed = progress?.steps.filter(step => step.s === 'done').length ?? 0;
  return <div className="ide-task-status" aria-label={english ? 'Task status' : '任务状态'}>
    {commands.length > 0 && <ActionButton aria-label="查看执行记录" onClick={onActivity}><Terminal size={12} />{active && running ? `${active} ${english ? 'running' : '执行中'}`
      : `${commands.length} ${english ? 'commands' : '次命令'}`}</ActionButton>}
    {progress && <ActionButton aria-label="查看任务计划" onClick={onActivity}><ListChecks size={12} />{english ? 'Tasks' : '任务'} {completed}/{progress.steps.length}</ActionButton>}
    {files ? <ActionButton aria-label={english ? 'Review task changes' : '查看本轮变更'} hint={english ? 'Review actual file changes' : '查看本轮文件改动'}
      onClick={onReview}><Files size={12} /><span>{files.files}{english ? ' files' : '个文件'}</span>
      <span className="additions">{files.exact ? '' : '≈'}+{files.additions}</span><span className="deletions">−{files.deletions}</span>
    </ActionButton> : !commands.length && !progress && <span>{running ? english ? 'Running' : '执行中' : english ? 'Ready' : '就绪'}</span>}
  </div>;
}
