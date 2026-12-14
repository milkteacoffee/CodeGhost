import { verificationDigest } from './verificationIdentity';
import { sessionWorkspaceKey } from './sessionWorkspace';

export type ContextEpochReason = 'automatic-window' | 'automatic-summary' | 'forced-window' | 'manual-summary' | 'manual-reset' | 'background-summary';
export interface ContextEpoch {
  revision: 1;
  id: string;
  scopeDigest: string;
  sequence: number;
  reason: ContextEpochReason;
  createdAt: number;
  droppedMessages: number;
  beforeTokens: number;
  afterTokens: number;
}
export interface ContextEpochBinding { sessionId?: string; workspace?: string }
export interface CommittedContextChange {
  committed: boolean;
  reason: ContextEpochReason;
  droppedMessages: number;
  beforeTokens: number;
  afterTokens: number;
}
const reasons = new Set<ContextEpochReason>(['automatic-window', 'automatic-summary', 'forced-window', 'manual-summary', 'manual-reset', 'background-summary']);
const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

/** 只记录会话与工作区身份，不授予权限、不修改缓存键，也不证明供应商命中。 */
export function contextEpochScope(binding: ContextEpochBinding): string | undefined {
  if (typeof binding.sessionId !== 'string' || !binding.sessionId.trim() || binding.sessionId.length > 256
    || typeof binding.workspace !== 'string' || !binding.workspace.trim()) return;
  const workspace = sessionWorkspaceKey(binding.workspace);
  if (!workspace) return;
  return verificationDigest(JSON.stringify(['context-epoch-v1', binding.sessionId, workspace]));
}

/** 遗留及损坏数据保持未知，仅接纳固定标量字段。 */
export function restoreContextEpoch(raw: unknown, expectedScope?: string): ContextEpoch | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as ContextEpoch;
  if (value.revision !== 1 || !uuid(value.id) || !digest(value.scopeDigest)
    || expectedScope !== undefined && value.scopeDigest !== expectedScope
    || !count(value.sequence) || value.sequence < 1 || !reasons.has(value.reason)
    || !count(value.createdAt) || !count(value.droppedMessages) || value.droppedMessages === 0 && value.reason !== 'background-summary'
    || !count(value.beforeTokens) || !count(value.afterTokens)) return;
  return { revision: 1, id: value.id, scopeDigest: value.scopeDigest, sequence: value.sequence,
    reason: value.reason, createdAt: value.createdAt, droppedMessages: value.droppedMessages,
    beforeTokens: value.beforeTokens, afterTokens: value.afterTokens };
}

/** 同一个已准入运行的各阶段共用记录器；仅实际提交的上下文变化产生新身份。 */
export function createContextEpochTracker(binding: ContextEpochBinding, seed?: unknown,
  dependencies: { now?: () => number; id?: () => string } = {}) {
  const scope = contextEpochScope(binding);
  let current = scope ? restoreContextEpoch(seed, scope) : undefined;
  let exhausted = false;
  return {
    read: () => current ? { ...current } : undefined,
    commit(event: CommittedContextChange): ContextEpoch | undefined {
      // 测量、失败摘要、归档拒绝和未变窗口不能冒充实际提交。
      if (event.committed !== true || event.droppedMessages === 0 && event.reason !== 'background-summary') return current ? { ...current } : undefined;
      if (exhausted || current?.sequence === Number.MAX_SAFE_INTEGER) { exhausted = true; current = undefined; return; }
      if (!scope || !reasons.has(event.reason) || !count(event.droppedMessages)
        || !count(event.beforeTokens) || !count(event.afterTokens)) { current = undefined; return; }
      try {
        const value: ContextEpoch = { revision: 1, id: (dependencies.id ?? (() => crypto.randomUUID()))(), scopeDigest: scope,
          sequence: (current?.sequence ?? 0) + 1, reason: event.reason, createdAt: (dependencies.now ?? Date.now)(),
          droppedMessages: event.droppedMessages, beforeTokens: event.beforeTokens, afterTokens: event.afterTokens };
        current = value.id === current?.id ? undefined : restoreContextEpoch(value, scope);
      } catch { current = undefined; }
      return current ? { ...current } : undefined;
    },
  };
}

export type ContextEpochTracker = ReturnType<typeof createContextEpochTracker>;

/** 恢复会话自己的整理身份；复制到另一会话或工作区后不能沿用原身份。 */
export function sessionContextEpoch(session: { id: string; workspacePath?: string; projectRootPath?: string; contextEpoch?: unknown }): ContextEpoch | undefined {
  const scope = contextEpochScope({ sessionId: session.id, workspace: session.projectRootPath || session.workspacePath });
  return scope ? restoreContextEpoch(session.contextEpoch, scope) : undefined;
}
