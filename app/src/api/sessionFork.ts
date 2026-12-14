import type { Message, Session } from '../data/types';
import { restoreActivity } from './activityPersistence';
import { createContinuationTracker, selectContinuation } from './continuationState';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { sessionProjectRoot } from './sessionProjectBinding';
import { countUserTurns } from './sessionMemory';

/**
 * 会话级分叉（fork / side conversation）。
 *
 * 与「复制会话」的区别：
 *   - 复制：整段对话照搬到新会话，用于开一个平行主题。
 *   - 分叉：**从某条消息处截断**，只保留该点之前的上下文，用于「回到那个决策点重来」。
 *     这是这次新增的能力，原实现只能整段复制。
 *
 * 分叉后的会话是**独立会话**，不是原会话的子线程：
 *   1. 不共享消息列表。原会话后续变化不会影响分叉，反之亦然。
 *   2. 工作区默认沿用原会话。若原会话处于运行态，分叉会拒绝，
 *      避免两条会话同时对同一目录写入。
 *   3. 保留 forkPoint 元数据，便于界面显示「从某处分支」并追溯来源。
 */

export const MAX_FORK_TITLE = 120;

export interface CopyOptions {
  id: string;
  title?: string;
  workspacePath?: string;
  now?: string;
}

export function copySession(source: Session, options: CopyOptions): Session {
  if (source.messages.some(message => message.historyRef)) throw new Error('请先读取完整历史，再复制会话');
  const check = canForkSession(source);
  if (!check.allowed) throw new Error(check.reason!);
  if (!options.id.trim() || options.id === source.id) throw new Error('副本必须使用独立的会话标识');
  const workspacePath = options.workspacePath ?? source.workspacePath;
  const workspace = sessionWorkspaceKey(workspacePath || '');
  const sameWorkspace = workspace !== undefined && workspace === sessionWorkspaceKey(source.workspacePath || '');
  const seed = sameWorkspace ? selectContinuation(source, '', true) : undefined;
  if (seed) createContinuationTracker(source.id, sessionProjectRoot(source), seed);
  const now = options.now ?? new Date().toISOString();
  const copied = structuredClone(source) as Session & { forkOrigin?: ForkOrigin };
  delete copied.forkOrigin;
  return {
    ...copied,
    id: options.id, parentSessionId: source.id, workspacePath,
    projectRootPath: sameWorkspace ? sessionProjectRoot(source) : workspacePath,
    title: cleanTitle(options.title || `${source.title}（副本）`),
    createdAt: now, updatedAt: now, startedAt: undefined, completedAt: undefined,
    pendingTasks: undefined, archivedAt: undefined, attention: false,
    status: 'done', badge: ['done', '已复制'], meta: `从 ${source.title} 创建`,
    continuationState: seed ? { ...seed, sessionId: options.id, taskId: `copy:${options.id}` }
      : sameWorkspace && source.continuationState !== null ? undefined : null,
    lastVerification: sameWorkspace ? structuredClone(source.lastVerification) : undefined,
    messages: source.messages.map(message => ({ ...structuredClone(message), live: false, activity: restoreActivity(message.activity) })),
    files: sameWorkspace ? structuredClone(source.files) : [],
    streamText: '', streamThinking: '',
  };
}
/** 分叉元数据键；放在会话对象上而非消息里，便于导出与持久化统一处理。 */
export interface ForkOrigin {
  /** 分叉来源会话 id。 */
  sessionId: string;
  /** 分叉起点在原会话 messages 中的下标；0 表示从头分叉（等价于空上下文）。 */
  messageIndex: number;
  /** 起点消息的 id，便于原会话消息被重排后仍能定位。 */
  messageId?: string;
  createdAt: string;
}

export interface ForkOptions {
  /** 从第几条消息之后开始新对话：取 messages.slice(0, messageIndex)。 */
  messageIndex: number;
  /** 新会话标题；为空时按来源自动生成。 */
  title?: string;
  /** 新会话 id；测试可注入，生产由调用方生成。 */
  id: string;
  /** 自定义分叉时间戳。 */
  now?: string;
}

export interface ForkResult {
  session: Session & { forkOrigin?: ForkOrigin };
  /** 被保留的消息数量，便于界面提示「已带回 N 条上下文」。 */
  keptMessages: number;
  /** 被丢弃的消息数量。 */
  droppedMessages: number;
}

/** 会话是否允许被分叉：运行中禁止，避免同目录并发写入。 */
export function canForkSession(session: Pick<Session, 'status'> & { streamText?: string }): { allowed: boolean; reason?: string } {
  if (session.status === 'run') return { allowed: false, reason: '会话正在运行，请等待本轮任务结束后再分叉' };
  if (session.streamText) return { allowed: false, reason: '会话仍在生成回复，请等待结束' };
  return { allowed: true };
}

/** 可用于分叉的切点：用户消息位置（Agent 回复中点分叉语义不清晰）。 */
export function forkableIndexes(messages: readonly Message[]): number[] {
  const indexes: number[] = [];
  messages.forEach((message, index) => {
    if (message.t === 'user') indexes.push(index);
  });
  return indexes;
}

function cleanTitle(value: string): string {
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, MAX_FORK_TITLE);
}

export function defaultForkTitle(source: Session, messageIndex: number): string {
  const base = cleanTitle(source.title) || '会话';
  // 序号用「第几轮」表达，比消息下标更贴近用户心智。
  const round = forkableIndexes(source.messages).indexOf(messageIndex);
  const suffix = round > 0 ? `第 ${round + 1} 轮前` : '起点';
  return cleanTitle(`${base}（分叉 · ${suffix}）`);
}

/**
 * 从指定位置分叉会话。
 *
 * 保留判定：`messages.slice(0, messageIndex)`。
 * messageIndex 必须指向一条用户消息——从 Agent 回复中间切开会让新会话以「助手刚说完」
 * 结尾，下一轮缺少用户意图。越界或指向非用户消息时抛错，不静默纠正。
 */
export function forkSession(source: Session, options: ForkOptions): ForkResult {
  if (source.messages.some(message => message.historyRef)) throw new Error('请先读取完整历史，再分叉会话');
  const check = canForkSession(source);
  if (!check.allowed) throw new Error(check.reason!);
  const index = options.messageIndex;
  if (!Number.isInteger(index) || index < 0 || index > source.messages.length) throw new Error('分叉位置超出会话范围');
  // index 指向的那条消息不进入新会话；它前面的内容才是"分叉点之前的上下文"。
  // 因此 index 必须是一条用户消息（或等于长度，表示整段保留）。
  const boundary = index < source.messages.length ? source.messages[index] : undefined;
  if (boundary && boundary.t !== 'user') throw new Error('请选择一条用户消息作为分叉起点');
  if (index === 0 && source.messages.length === 0) throw new Error('空会话无需分叉');

  const kept = source.messages.slice(0, index).map(message => ({
    ...structuredClone(message),
    // 历史记录不能带 live 标记：分叉出来的会话没有正在运行的工具。
    live: false,
    activity: restoreActivity(message.activity),
  }));
  const now = options.now ?? new Date().toISOString();
  const session: Session & { forkOrigin?: ForkOrigin } = {
    ...copySession(index === source.messages.length ? source : { ...source, messages: kept,
      continuationState: undefined, lastVerification: undefined, memory: undefined,
      turnCount: countUserTurns(kept), contextUsage: undefined, recordedUsage: undefined, memoryRecall: undefined },
    { id: options.id, now }),
    id: options.id,
    title: cleanTitle(options.title || '') || defaultForkTitle(source, index),
    createdAt: now,
    updatedAt: now,
    // 分叉出来的是新的起点，不能继承上一轮的开始/完成时间与中断提醒。
    startedAt: undefined,
    pendingTasks: undefined,
    completedAt: undefined,
    attention: false,
    archivedAt: undefined,
    status: 'done',
    badge: ['done', '分叉'],
    meta: `从「${cleanTitle(source.title) || '会话'}」分叉`,
    parentSessionId: source.id,
    messages: kept,
    forkOrigin: {
      sessionId: source.id,
      messageIndex: index,
      messageId: boundary?.id,
      createdAt: now,
    },
    streamText: '',
    streamThinking: '',
  };
  return { session, keptMessages: kept.length, droppedMessages: source.messages.length - kept.length };
}

/** 分叉会话能否安全沿用原工作区：仅当没有并发运行的同目录会话时才提示风险。 */
export function forkWorkspaceNote(source: Session, siblings: readonly Session[]): string | undefined {
  if (!source.workspacePath) return '原会话未绑定工作区，分叉后需要重新选择目录。';
  const active = siblings.filter(sibling =>
    sibling.id !== source.id && sibling.workspacePath === source.workspacePath && sibling.status === 'run');
  if (!active.length) return undefined;
  return `同一目录还有 ${active.length} 个会话在运行；分叉会话与原会话会写入同一目录，请避免同时修改相同文件。`;
}

/** 生成分叉链：从当前会话向上追溯到根，供界面展示来源路径。 */
export function forkLineage(session: Session, all: readonly Session[]): Session[] {
  const byId = new Map(all.map(item => [item.id, item]));
  const chain: Session[] = [session];
  const seen = new Set([session.id]);
  let cursor = session.parentSessionId;
  while (cursor && !seen.has(cursor)) {
    const parent = byId.get(cursor);
    if (!parent) break;
    seen.add(cursor);
    chain.unshift(parent);
    cursor = parent.parentSessionId;
  }
  return chain;
}
