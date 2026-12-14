import type { ActivityEntry } from '../api/agentActivity';
import { RequestCostLine } from './RequestCostLine';
import { formatDuration } from '../lib/displayUnits';
import './parallel-agent-grid.css';

const STATUS: Record<ActivityEntry['status'], string> = {
  pending: '排队中', running: '运行中', completed: '已返回', failed: '失败', blocked: '未执行', interrupted: '已中断',
};

/** 根据真实批次状态呈现并发；不推测加速比例，不展开完整stdout或重复模型回复。 */
export function ParallelAgentGrid({ entries, now }: { entries: ActivityEntry[]; now: number }) {
  if (!entries.length) return null;
  const running = entries.filter(entry => entry.status === 'running').length;
  const pending = entries.filter(entry => entry.status === 'pending').length;
  return <section className="parallel-agent-group" aria-label="子 Agent 并行任务">
    <header><strong>已分发 {entries.length} 个子 Agent</strong><span>{running} 运行中{pending ? ` · ${pending} 等待依赖或调度` : ''}</span></header>
    <div className="parallel-agent-grid grid grid-cols-2 gap-2">
      {entries.map(entry => {
        const action = entry.subAgentActions?.at(-1);
        const target = action?.command?.command || [action?.tool, action?.target].filter(Boolean).join(' ');
        const end = entry.finishedAt ?? (entry.status === 'running' ? now : undefined);
        const elapsed = entry.timingKnown === false || entry.status === 'pending' || entry.status === 'blocked' || end === undefined ? undefined
          : formatDuration(Math.max(0, end - entry.startedAt));
        return <details className="parallel-agent-card rounded-lg p-3" key={entry.taskKey ?? entry.id} data-status={entry.status}>
          <summary>
            <span className="parallel-agent-title"><i aria-hidden="true" /><strong>{entry.label.replace(/^子 Agent · /, '')}</strong></span>
            <span className="parallel-agent-state">{STATUS[entry.status]}</span>
            {target && <code className="parallel-agent-current" title={target}>{target}</code>}
            <span className="parallel-agent-meta">{entry.subAgentWrites === undefined ? '子任务' : entry.subAgentWrites ? '隔离写入' : '只读任务'}{elapsed ? ` · ${elapsed}` : ''} · 查看记录</span>
            {entry.subAgentModel && <span className="parallel-agent-meta" title={entry.subAgentModel}>模型：{entry.subAgentModel}</span>}
          </summary>
          {(entry.status === 'failed' || entry.status === 'interrupted') && <RequestCostLine value={entry.requestCosts} />}
          <p>{entry.status === 'failed' && entry.summary === '子任务未完成：执行异常、权限阻断或预算耗尽；以主任务回复为准'
            ? '这条旧记录未保存具体失败分类，请查看当时执行日志；不会自动重跑任务。' : entry.summary}</p>
          {(entry.subAgentOmittedActions ?? 0) > 0 && <p>较早 {entry.subAgentOmittedActions} 项动作未在卡片保留，当前展示最近 {entry.subAgentActions?.length ?? 0} 项。</p>}
          {entry.subAgentActions?.map((item, index) => <div className="parallel-agent-log" key={index}>
            <span>{item.tool} · {item.status === 'failed' ? '失败' : item.status === 'running' ? '执行中' : item.status === 'interrupted' ? '未收到最终结果' : '已返回'}</span>
            <code>{item.command?.command || item.target || item.tool}</code>
            {(item.command?.stdout || item.command?.stderr) && <pre>{[item.command.stdout, item.command.stderr].filter(Boolean).join('\n')}</pre>}
            {item.command?.truncated && <small>输出为有界摘录，不能视为完整日志。</small>}
          </div>)}
        </details>;
      })}
    </div>
  </section>;
}
