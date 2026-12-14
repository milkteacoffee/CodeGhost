// ══════════════════════════════════════════════════
// 上下文压缩进度条
//
// 阶段是确定的，所以进度条按阶段推进；「生成摘要」要等网络请求，
// 时长不可预知，这一段必须用不确定态而不是平滑推进的假百分比。
// 具体取舍见 api/compactionProgress.ts 的模块注释。
// ══════════════════════════════════════════════════
import { useEffect, useState } from 'react';
import {
  COMPACTION_STAGES,
  COMPACTION_STAGE_LABELS,
  compactionElapsedMs,
  compactionOverdue,
  compactionPercent,
  describeCompactionResult,
  describeCompactionStage,
  describeCompactionSummary,
  type CompactionProgress,
} from '../api/compactionProgress';
import { formatDuration } from '../lib/displayUnits';
import { Tooltip } from './Tooltip';
import { I } from './Icons';

/** 秒表只在压缩进行中跑，避免完成后的历史卡片反复重渲染。 */
function useElapsed(progress: CompactionProgress): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!progress.active) return;
    const timer = window.setInterval(() => tick(value => value + 1), 250);
    return () => window.clearInterval(timer);
  }, [progress.active]);
  return compactionElapsedMs(progress);
}

export function CompactionProgressBar({ progress }: { progress: CompactionProgress }) {
  const elapsed = useElapsed(progress);
  const percent = compactionPercent(progress);
  const overdue = compactionOverdue(progress);
  const currentIndex = progress.stage ? COMPACTION_STAGES.indexOf(progress.stage) : COMPACTION_STAGES.length;
  return <section className="compaction-progress" data-active={progress.active} data-degraded={progress.degraded} data-failed={progress.failed || undefined} aria-label="整理对话记忆进度">
    <div className="compaction-head">
      <I name="i-neuron" size={12} />
      <strong>{progress.failed ? '对话记忆整理未完成' : progress.active ? '正在整理对话记忆' : '对话记忆已整理'}</strong>
      <span className="compaction-elapsed">{progress.active ? formatDuration(elapsed) : formatDuration(compactionElapsedMs(progress))}</span>
    </div>
    {!progress.failed && <><Tooltip label={describeCompactionSummary(progress)} description="整理较早的对话，让任务继续；等待时不猜完成时间。">
      <div className={`compaction-track ${percent === null ? 'indeterminate' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-valuetext={progress.active ? describeCompactionStage(progress) : '已完成'}>
        <div className="compaction-fill" style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
    </Tooltip>
    <ol className="compaction-stages">
      {COMPACTION_STAGES.map((stage, index) => <li key={stage} data-state={index < currentIndex ? 'done' : index === currentIndex && progress.active ? 'doing' : 'todo'}>
        <span className="compaction-stage-dot" aria-hidden="true" />
        {COMPACTION_STAGE_LABELS[stage]}
      </li>)}
    </ol></>}
    <p className="compaction-detail" role={progress.failed ? 'status' : undefined}>
      {describeCompactionSummary(progress)}
      {overdue && <span className="compaction-overdue">等待已超过 {Math.round(progress.timeoutMs / 1000)} 秒；若模型未返回，将在本机整理</span>}
    </p>
    {!progress.active && !progress.failed && <details className="compaction-statistics">
      <summary>查看整理细节</summary>
      <p>{describeCompactionResult(progress)}</p>
      <p>数量为本次归纳的较早消息。手动整理会用摘要替换会话原文；自动整理会缩减后续请求内容。整理结果不保证保留每处细节。</p>
      {progress.source === 'local' && <p>本机结果不代表从未请求模型；此前失败或超时的请求仍可能产生用量。</p>}
    </details>}
  </section>;
}
