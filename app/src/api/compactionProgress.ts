// ══════════════════════════════════════════════════
// CodeGhost · 上下文压缩进度
//
// 解决的问题：自动压缩此前只在活动区打一行字（「上下文压缩」），
// 下一行活动一来就被覆盖——用户看不到它在做什么、卡在哪、等了多久、
// 最后到底丢了多少。这就是「黑盒」。
//
// 一条硬规则：**不伪造百分比。**
//
// 压缩有三个真实阶段，但其中「生成摘要」要等一次网络请求（上限 20 秒，
// 可能 1 秒返回也可能撞超时）。给这一段画一条平滑推进的进度条，
// 等于用一个新的谎言去修一个「看不见」的问题——用户会以为还剩 3 秒，
// 实际可能还要等 18 秒。所以：
//
//   - 判定 / 应用：确定阶段，进度按「已完成阶段数」推进；
//   - 生成摘要：**不确定进度**，只给已用时间与已知上限。
//
// 这也是本模块唯一需要被测试守住的不变量（见 compaction-progress.test.ts）。
// ══════════════════════════════════════════════════
import { formatTokenCount } from '../lib/displayUnits';
import type { ContextCompaction } from './agentTypes';

export type CompactionStage = 'measuring' | 'summarizing' | 'applying';
export type CompactionSource = 'model' | 'local' | 'none';

/** 阶段顺序即进度顺序。 */
export const COMPACTION_STAGES: readonly CompactionStage[] = ['measuring', 'summarizing', 'applying'];

export const COMPACTION_STAGE_LABELS: Record<CompactionStage, string> = {
  measuring: '检查并保存记录',
  summarizing: '整理对话要点',
  applying: '继续使用整理结果',
};

/** 与 `contextSummary.ts` 的默认超时保持一致，界面用它显示「最长 N 秒」。 */
export const COMPACTION_SUMMARY_TIMEOUT_MS = 20_000;

export interface CompactionProgress {
  windowReset?: boolean;
  /** 是否正在压缩（完成后为 false，但仍保留结果供展示）。 */
  active: boolean;
  /** 当前阶段；已结束时为 undefined。 */
  stage?: CompactionStage;
  /** 已完成阶段数（0..total）。 */
  completed: number;
  total: number;
  /**
   * 是否处于时长不可预知的阶段。
   * 为 true 时界面必须显示不确定进度，不能画确定百分比。
   */
  indeterminate: boolean;
  /** 摘要来源；未结束时为 undefined。 */
  source?: CompactionSource;
  droppedMessages: number;
  beforeTokens: number;
  afterTokens: number;
  startedAt: number;
  finishedAt?: number;
  timeoutMs: number;
  /** 是否因超时或失败退回了本地摘要。 */
  degraded: boolean;
  /** 手动整理失败，原会话未被摘要替换。 */
  failed?: boolean;
}

/** 由 agent 的压缩事件创建初始进度。 */
export function startCompaction(event: ContextCompaction, now = Date.now(), timeoutMs = COMPACTION_SUMMARY_TIMEOUT_MS): CompactionProgress {
  return reduceCompaction(undefined, event, now, timeoutMs);
}

/**
 * 纯 reducer：把 `ContextCompaction` 事件累积成可展示的进度。
 *
 * 事件只来自真实的阶段切换（agent.ts 在判定前发 `measuring`、
 * 摘要开始时发 `started`、成功发 `completed`、失败或超时发 `fallback`），
 * 这里不引入任何计时器驱动的中间态。
 */
export function reduceCompaction(
  previous: CompactionProgress | undefined,
  event: ContextCompaction,
  now = Date.now(),
  timeoutMs = COMPACTION_SUMMARY_TIMEOUT_MS,
): CompactionProgress {
  const startsNew = previous && !previous.active && (event.status === 'measuring' || event.status === 'started');
  const base: CompactionProgress = (startsNew ? undefined : previous) ?? {
    active: true,
    completed: 0,
    total: COMPACTION_STAGES.length,
    indeterminate: false,
    droppedMessages: 0,
    beforeTokens: 0,
    afterTokens: 0,
    startedAt: now,
    timeoutMs,
    degraded: false,
  };
  const merged: CompactionProgress = {
    ...base,
    windowReset: event.windowReset,
    failed: false,
    droppedMessages: event.droppedMessages,
    beforeTokens: event.beforeTokens,
    afterTokens: event.afterTokens,
  };
  switch (event.status) {
    // 判定与存档：窗口预算已算完，pre_compact Hook 正在跑。
    case 'measuring':
      return { ...merged, active: true, stage: 'measuring', completed: 0, indeterminate: false };
    // 摘要请求已发出：进入唯一时长不可预知的阶段。
    case 'started':
      return { ...merged, active: true, stage: 'summarizing', completed: 1, indeterminate: true };
    case 'completed':
      return { ...merged, active: false, stage: undefined, completed: 3, indeterminate: false, source: 'model', finishedAt: now };
    case 'failed':
      return { ...merged, active: false, stage: undefined, completed: 1, indeterminate: false,
        source: 'none', failed: true, degraded: false, droppedMessages: 0,
        afterTokens: event.beforeTokens, finishedAt: now };
    // 回退：没有廉价模型、超时、空回复或预算不足时走本地机械摘要。
    case 'fallback':
      return { ...merged, active: false, stage: undefined, completed: 3, indeterminate: false, source: 'local', degraded: true, finishedAt: now };
    default:
      return merged;
  }
}

/**
 * 确定进度百分比。
 *
 * 不确定阶段返回 `null`，调用方必须据此改用不确定态展示——
 * 不要在这里「补一个估计值」，那正是本模块要避免的东西。
 */
export function compactionPercent(progress: CompactionProgress): number | null {
  if (progress.indeterminate || progress.failed) return null;
  if (!progress.total) return null;
  return Math.round((progress.completed / progress.total) * 100);
}

export function describeCompactionStage(progress: CompactionProgress): string {
  if (progress.failed) return '整理未完成，原始消息已保留，可稍后重试。';
  if (!progress.active) return '整理对话记忆已完成';
  if (progress.stage === 'measuring') return '正在检查对话并保存记录…';
  if (progress.stage === 'summarizing') return `正在请模型整理要点（最长 ${Math.round(progress.timeoutMs / 1000)} 秒）…`;
  return '正在使用整理后的对话记忆…';
}

export function describeCompactionSource(source: CompactionSource | undefined): string {
  if (source === 'model') return '模型摘要';
  if (source === 'local') return '本地摘要（使用本机规则）';
  return '未记录来源';
}

/** 默认结论保留来源与移出数量；详细用量由独立折叠区展示。 */
export function describeCompactionSummary(progress: CompactionProgress): string {
  if (progress.active || progress.failed) return describeCompactionStage(progress);
  const source = progress.source === 'model' ? '已用模型整理'
    : progress.source === 'local' ? '已在本机整理' : '未记录整理来源';
  return `${source} · 已归纳 ${progress.droppedMessages} 条较早消息${progress.windowReset ? ' · 已开启新窗口' : ''}`;
}

/** 已完成的详细统计；整理中返回进度描述。 */
export function describeCompactionResult(progress: CompactionProgress): string {
  if (progress.active || progress.failed) return describeCompactionStage(progress);
  const saved = progress.beforeTokens - progress.afterTokens;
  const ratio = progress.beforeTokens > 0 ? Math.round((saved / progress.beforeTokens) * 100) : 0;
  return `丢弃 ${progress.droppedMessages} 条消息 · ${formatTokenCount(progress.beforeTokens)} → ${formatTokenCount(progress.afterTokens)} tokens（省 ${ratio}%） · ${describeCompactionSource(progress.source)}`;
}

/** 已用时长（毫秒）；未开始或未结束时按当前时间计。 */
export function compactionElapsedMs(progress: CompactionProgress, now = Date.now()): number {
  return Math.max(0, (progress.finishedAt ?? now) - progress.startedAt);
}

/** 摘要阶段是否已越过已知上限（用于提示「已超时，将退回本地摘要」）。 */
export function compactionOverdue(progress: CompactionProgress, now = Date.now()): boolean {
  return progress.active && progress.stage === 'summarizing' && compactionElapsedMs(progress, now) > progress.timeoutMs;
}
