import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { verificationDigest } from './verificationIdentity';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { sanitizeSessionStorage } from './sessionPersistence';
import { isTauri } from './keyring';
import { readWorkspaceCodeVersion, restoreWorkspaceCodeVersion, type WorkspaceCodeVersion } from './workspaceVersion';
import type { ContinuationState } from './continuationState';
import type { Session } from '../data/types';
import { getStopUnconfirmed } from './executionFailure';

export interface ContinuationCheckpointSummary { id: string; sequence: number; taskId: string; createdAt: number }
interface Checkpoint { version: 1; sequence: number; digest: string; state: ContinuationState; workspaceVersion?: WorkspaceCodeVersion;
  createdAt?: number; history?: ContinuationCheckpointSummary[] }
export const MAX_CONTINUATION_CHECKPOINT_HISTORY = 32;
interface CheckpointStore {
  read(key: string): Promise<string | null>;
  exchange(key: string, before: string | null, after: string): Promise<{ swapped: boolean }>;
  codeVersion?: () => Promise<WorkspaceCodeVersion | undefined>;
  remove?: (key: string, expected: string) => Promise<void>;
}

/** 单运行的检查点写入队列；跨窗口 CAS 冲突拒绝覆盖，而非把旧任务写回新任务。 */
export class ContinuationCheckpoints {
  readonly key: string;
  private readonly sessionId: string;
  private readonly workspace: string;
  private readonly store: CheckpointStore;
  private expected: string | null = null;
  private latest?: Checkpoint;
  private pending: Promise<void> = Promise.resolve();
  constructor(sessionId: string, workspace: string, store: CheckpointStore) {
    const root = sessionWorkspaceKey(workspace);
    if (!sessionId || !root) throw new Error('检查点缺少会话或工作区身份');
    this.sessionId = sessionId; this.workspace = root; this.store = store;
    this.key = 'codeghost.continuation.' + verificationDigest(JSON.stringify([sessionId, root]));
  }
  async open(): Promise<void> {
    this.expected = await this.store.read(this.key);
    if (this.expected === null) return;
    if (this.expected.length > 512000) throw new Error('检查点超过上限，原始记录已保留');
    this.latest = this.parse(this.expected);
  }
  private parse(raw: string): Checkpoint {
    if (raw.length > 512000) throw new Error('检查点超过上限，原始记录已保留');
    const saved = JSON.parse(raw) as Checkpoint;
    if (saved.version !== 1 || !Number.isSafeInteger(saved.sequence) || saved.sequence < 1
      || saved.state?.version !== 1 || saved.state.sessionId !== this.sessionId || sessionWorkspaceKey(saved.state.workspace) !== this.workspace
      || typeof saved.state.taskId !== 'string' || !saved.state.taskId || !Array.isArray(saved.state.edits) || !Array.isArray(saved.state.commands)
      || saved.digest !== verificationDigest(JSON.stringify(saved.state))
      || saved.workspaceVersion !== undefined && !restoreWorkspaceCodeVersion(saved.workspaceVersion)
      || saved.createdAt !== undefined && (!Number.isSafeInteger(saved.createdAt) || saved.createdAt < 0)
      || saved.history !== undefined && (!Array.isArray(saved.history) || saved.history.length > MAX_CONTINUATION_CHECKPOINT_HISTORY
        || saved.history.some(item => !item || !/^[a-f0-9]{64}$/.test(item.id) || !Number.isSafeInteger(item.sequence)
          || item.sequence < 1 || item.sequence > saved.sequence || typeof item.taskId !== 'string' || !item.taskId
          || !Number.isSafeInteger(item.createdAt) || item.createdAt < 0)
        || new Set(saved.history.map(item => item.id)).size !== saved.history.length
        || saved.history.some((item, index, items) => index > 0 && item.sequence <= items[index - 1].sequence)
        || saved.history.at(-1)?.id !== verificationDigest(JSON.stringify({ ...saved, history: undefined })))) {
      throw new Error('检查点损坏或绑定不一致，不能自动恢复');
    }
    return saved;
  }
  restored(): { state?: ContinuationState; workspaceVersion?: WorkspaceCodeVersion } {
    return structuredClone({ state: this.latest?.state, workspaceVersion: this.latest?.workspaceVersion });
  }
  private record(checkpoint: Checkpoint): { raw: string; summary: ContinuationCheckpointSummary } {
    const raw = JSON.stringify({ ...checkpoint, history: undefined });
    return { raw, summary: { id: verificationDigest(raw), sequence: checkpoint.sequence,
      taskId: checkpoint.state.taskId, createdAt: checkpoint.createdAt ?? 0 } };
  }
  history(): ContinuationCheckpointSummary[] {
    return structuredClone(this.latest?.history ?? (this.latest ? [this.record(this.latest).summary] : [])).reverse();
  }
  private async readHistory(id: string): Promise<Checkpoint> {
    const summary = this.history().find(item => item.id === id);
    if (!summary) throw new Error('CHECKPOINT_NOT_AVAILABLE: 检查点已变化或不在保留范围，请刷新列表');
    const current = this.latest && this.record(this.latest);
    const raw = current?.summary.id === id ? current.raw : await this.store.read(this.key + '.history.' + id);
    if (!raw || verificationDigest(raw) !== id) throw new Error('历史检查点缺失或摘要不匹配，请刷新后重试；未执行恢复');
    const saved = this.parse(raw);
    if (saved.sequence !== summary.sequence || saved.state.taskId !== summary.taskId || (saved.createdAt ?? 0) !== summary.createdAt) throw new Error('历史检查点身份不一致');
    return saved;
  }
  /** 选择旧任务入口时仍使用该任务的最新执行事实，避免回退预算、未知回执或完成步骤。 */
  async select(id: string): Promise<{ state: ContinuationState; workspaceVersion?: WorkspaceCodeVersion;
    selectedSequence: number; factsSequence: number }> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('历史检查点标识无效');
    const selected = await this.readHistory(id);
    const newest = this.history().find(item => item.taskId === selected.state.taskId)!;
    const facts = newest.id === id ? selected : await this.readHistory(newest.id);
    return structuredClone({ state: facts.state, workspaceVersion: selected.workspaceVersion,
      selectedSequence: selected.sequence, factsSequence: facts.sequence });
  }
  private async archive(checkpoint: Checkpoint): Promise<ContinuationCheckpointSummary> {
    const { raw, summary } = this.record(checkpoint);
    const key = this.key + '.history.' + summary.id;
    if (!(await this.store.exchange(key, null, raw)).swapped && await this.store.read(key) !== raw) {
      throw new Error('历史检查点发生冲突，停止覆盖');
    }
    return summary;
  }
  enqueue(state: ContinuationState, refreshVersion = false, onSaved?: () => void): void {
    const saved = sanitizeSessionStorage({ work: [{ id: this.sessionId, workspacePath: state.workspace, messages: [], continuationState: state } as unknown as Session] }).work[0].continuationState!;
    this.pending = this.pending.then(async () => {
      if (saved.sessionId !== this.sessionId || sessionWorkspaceKey(saved.workspace) !== this.workspace) throw new Error('检查点不能跨会话或项目保存');
      const digest = verificationDigest(JSON.stringify(saved));
      if (!refreshVersion && this.latest?.digest === digest) { onSaved?.(); return; }
      if (!Number.isSafeInteger((this.latest?.sequence ?? 0) + 1)) throw new Error('检查点序号达到上限，已停止后续执行');
      const workspaceVersion = refreshVersion && this.store.codeVersion ? await this.store.codeVersion() : this.latest?.workspaceVersion;
      const previous = this.latest?.history ?? (this.latest ? [await this.archive(this.latest)] : []);
      const checkpoint: Checkpoint = { version: 1, sequence: (this.latest?.sequence ?? 0) + 1, digest, state: saved, createdAt: Date.now(),
        ...(workspaceVersion ? { workspaceVersion } : {}) };
      const refs = [...previous, await this.archive(checkpoint)];
      checkpoint.history = refs.slice(-MAX_CONTINUATION_CHECKPOINT_HISTORY);
      const after = JSON.stringify(checkpoint);
      if (after.length > 512000) throw new Error('检查点超过上限，已停止后续执行');
      if (!(await this.store.exchange(this.key, this.expected, after)).swapped) throw new Error('CHECKPOINT_CONFLICT: 检查点已被其他运行更新，停止覆盖');
      this.expected = after; this.latest = checkpoint;
      onSaved?.();
      if (this.store.remove) for (const removed of refs.slice(0, -MAX_CONTINUATION_CHECKPOINT_HISTORY)) {
        const key = this.key + '.history.' + removed.id;
        const raw = await this.store.read(key);
        if (raw && verificationDigest(raw) === removed.id) await this.store.remove(key, raw);
      }
    });
    // 延后到执行门禁或最终收尾上抛，避免等待期间产生未处理的 Promise 拒绝。
    void this.pending.catch(() => undefined);
  }
  async flush(): Promise<void> { await this.pending; }
}

export async function openContinuationCheckpoints(sessionId?: string, workspace?: string): Promise<ContinuationCheckpoints | undefined> {
  if (!sessionId || !workspace || !isTauri()) return;
  const checkpoints = new ContinuationCheckpoints(sessionId, workspace, { read: readPersistentItem, exchange: compareExchangePersistentItem,
    remove: async (key, expected) => { await compareExchangePersistentItem(key, expected, null); },
    codeVersion: () => readWorkspaceCodeVersion(workspace).catch(error => { if (getStopUnconfirmed(error)) throw error; return undefined; }) });
  await checkpoints.open(); return checkpoints;
}

export function resumeCheckpointSelection(args: string): string | undefined {
  if (!/^checkpoint:/i.test(args)) return;
  const match = /^checkpoint:([a-f0-9]{64})$/.exec(args);
  if (!match) throw new Error('检查点恢复指令无效，请从历史列表重新选择');
  return match[1];
}

export async function loadContinuationHistory(sessionId: string, workspace: string): Promise<ContinuationCheckpointSummary[]> {
  const saved = await openContinuationCheckpoints(sessionId, workspace);
  if (!saved) throw new Error('当前宿主不支持任务检查点历史');
  return saved.history();
}
