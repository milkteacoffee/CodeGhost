import type { Message, SessionMemory } from '../data/types';
import { MEMORY_MAX_CHARS } from './sessionMemory';

export function escapeMemoryBoundaries(value: string): string {
  return value.replace(/<\/?(?:session_memory|project_memory|user_memory|project_knowledge|knowledge)\b/gi, match => '&lt;' + match.slice(1));
}

export function portableCount(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(field + '必须是非负安全整数');
  return value;
}

export function parsePortableMemory(value: unknown, turnCount: number | undefined,
  messages: readonly Message[]): SessionMemory | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('会话记忆格式无效');
  const row = value as Record<string, unknown>;
  if (typeof row.text !== 'string' || !row.text.trim()) throw new Error('会话记忆正文不能为空');
  const text = escapeMemoryBoundaries(row.text);
  if (text.length > MEMORY_MAX_CHARS) throw new Error('会话记忆正文或边界转义后超过6000字符，未截断导入');
  const turnAt = portableCount(row.turnAt, '记忆覆盖轮次');
  if (turnAt === undefined || turnCount === undefined || turnAt > turnCount) throw new Error('会话记忆缺少匹配的累计轮次');
  if (typeof row.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(row.updatedAt) || !Number.isFinite(Date.parse(row.updatedAt))) {
    throw new Error('会话记忆更新时间无效');
  }
  if (row.degraded !== undefined && typeof row.degraded !== 'boolean') throw new Error('会话记忆降级状态无效');
  if (row.windowReset !== undefined && typeof row.windowReset !== 'boolean') throw new Error('会话换窗状态无效');
  const failedAtTurn = portableCount(row.failedAtTurn, '记忆失败轮次');
  if (failedAtTurn !== undefined && failedAtTurn > turnCount) throw new Error('记忆失败轮次超过累计轮次');
  const coveredMessages = portableCount(row.coveredMessages, '会话摘要覆盖消息数');
  const throughMessageId = row.throughMessageId;
  if ((coveredMessages !== undefined && (coveredMessages <= 0 || coveredMessages > messages.length
      || coveredMessages === messages.length && row.windowReset !== true))
    || (throughMessageId !== undefined && (!coveredMessages || typeof throughMessageId !== 'string'
      || throughMessageId !== messages[coveredMessages - 1]?.id))) throw new Error('会话摘要覆盖位置与原文不匹配');
  return {
    text, turnAt, updatedAt: row.updatedAt,
    ...(row.windowReset === true ? { windowReset: true } : {}),
    ...(row.beforeTokens !== undefined ? { beforeTokens: portableCount(row.beforeTokens, '压缩前上下文估算') } : {}),
    ...(row.inputBudget !== undefined ? { inputBudget: portableCount(row.inputBudget, '压缩时输入预算') } : {}),
    ...(coveredMessages !== undefined ? { coveredMessages } : {}),
    ...(typeof throughMessageId === 'string' ? { throughMessageId } : {}),
    ...(row.degraded !== undefined ? { degraded: row.degraded } : {}),
    ...(row.foldedMessages !== undefined ? { foldedMessages: portableCount(row.foldedMessages, '累计折叠消息数') } : {}),
    ...(failedAtTurn !== undefined ? { failedAtTurn } : {}),
    ...(row.failureCount !== undefined ? { failureCount: portableCount(row.failureCount, '记忆失败次数') } : {}),
  };
}
