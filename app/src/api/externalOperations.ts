import { compareExchangePersistentItem, readPersistentItem } from './persistentKv';
import { verificationDigest, verificationIdentity } from './verificationIdentity';
import { sessionWorkspaceKey } from './sessionWorkspace';
import { isTauri } from './keyring';
import { commandDidNotStart } from './commandOutcome';
import { classifyToolFailure, mcpFailureIdentity } from './toolRecovery';
import type { ToolCall, ToolResult } from './tools';
import { getStopUnconfirmed } from './executionFailure';
import { validRemoteEvidence, type RemoteRefEvidence } from './gitPushReceipt';
import { operationArgumentsDigest, validMcpOperationProof, type McpOperationProof } from './externalOperationProof';

import { validShellOperationProof, shellArgumentsDigest, shellCommandIdentity, shellWorkspaceDigest, type ShellOperationProof } from './externalShellProof';
import { containerOperationProof,validContainerProof,type ContainerOperationProof,type ContainerOperationState } from './containerOperationRecovery';

export type OperationState = 'started' | 'confirmed' | 'failed' | 'not-started' | 'unknown';
export interface ExternalOperation {
  id: string; signature: string; tool: string; state: OperationState; updatedAt: number;
  remoteRef?: RemoteRefEvidence;
  mcpProof?: McpOperationProof;
  shellProof?: ShellOperationProof;
  containerProof?:ContainerOperationProof;
  startedRevision?: number;
  lastInspectedAt?: number;
}
interface Journal { version: 1; scope: string; revision: number; entries: ExternalOperation[] }
interface JournalStore {
  read(key: string): Promise<string | null>;
  exchange(key: string, before: string | null, after: string): Promise<{ swapped: boolean }>;
}
const TRACKED = new Set(['exec_command', 'mcp_call_tool', 'git_push']);
const UNSETTLED = new Set<OperationState>(['started', 'unknown']);
const MAX_ENTRIES = 256;
const operationIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
}

function operationSignature(call: ToolCall, root: string, remoteRef?: RemoteRefEvidence): string {
  const args = call.arguments;
  const identity = call.name === 'exec_command'
    ? [call.name, verificationIdentity(args.cmd, args.args || [], args.cwd, root)]
    : call.name === 'git_push' ? [call.name, verificationIdentity('git', ['push'], args.repo_path, root), remoteRef]
      : [call.name, args.server_id, args.tool_name, args.arguments || {}];
  return verificationDigest(JSON.stringify(canonical(identity)));
}

function pendingMatch(journal: Journal, snapshot: ExternalOperation): ExternalOperation | undefined {
  const current = journal.entries.find(item => item.id === snapshot.id);
  if (!current || !UNSETTLED.has(current.state) || current.tool !== snapshot.tool
    || current.signature !== snapshot.signature || current.startedRevision !== snapshot.startedRevision
    || current.lastInspectedAt !== snapshot.lastInspectedAt) return;
  const proofs = (item: ExternalOperation) => JSON.stringify([item.remoteRef, item.mcpProof, item.shellProof, item.containerProof]);
  return proofs(current) === proofs(snapshot) ? current : undefined;
}

/** 写前日志只保存身份摘要，不能把命令、MCP 参数或凭据写入长期存储。 */
export class ExternalOperationJournal {
  readonly key: string;
  private readonly scope: string;
  private readonly root: string;
  private readonly store: JournalStore;
  // 签收权只保留在发起调用的内存实例中，不从磁盘或交接快照恢复。
  private readonly issued = new Map<string, number>();
  constructor(sessionId: string, workspace: string, store: JournalStore) {
    this.store = store;
    this.root = workspace;
    const root = sessionWorkspaceKey(workspace);
    if (!sessionId || !root) throw new Error('操作日志缺少会话或工作区身份');
    this.scope = verificationDigest(JSON.stringify([sessionId, root]));
    this.key = `codeghost.operations.${this.scope}`;
  }

  private parse(raw: string | null, scope = this.scope): Journal {
    if (raw === null) return { version: 1, scope: this.scope, revision: 0, entries: [] };
    const value = JSON.parse(raw) as Journal;
    if (value.version !== 1 || value.scope !== scope || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES
      || value.entries.some(item => !item || typeof item.id !== 'string' || !operationIdPattern.test(item.id)
        || typeof item.signature !== 'string' || !/^[a-f0-9]{64}$/.test(item.signature)
        || !TRACKED.has(item.tool) || !['started', 'confirmed', 'failed', 'not-started', 'unknown'].includes(item.state)
        || !Number.isSafeInteger(item.updatedAt) || item.updatedAt < 0
        || item.startedRevision !== undefined && (!Number.isSafeInteger(item.startedRevision) || item.startedRevision < 1 || item.startedRevision > value.revision)
        || item.lastInspectedAt !== undefined && (!Number.isSafeInteger(item.lastInspectedAt) || item.lastInspectedAt < 0)
        || item.remoteRef !== undefined && (item.tool !== 'git_push' || !validRemoteEvidence(item.remoteRef))
        || item.mcpProof !== undefined && (item.tool !== 'mcp_call_tool' || item.remoteRef !== undefined || !item.startedRevision || !validMcpOperationProof(item.mcpProof))
        || item.shellProof !== undefined && (item.tool !== 'exec_command' || item.remoteRef !== undefined || item.mcpProof !== undefined || !item.startedRevision || !validShellOperationProof(item.shellProof))
        || item.containerProof!==undefined&&(item.tool!=='exec_command'||item.shellProof!==undefined||item.remoteRef!==undefined||item.mcpProof!==undefined||!item.startedRevision
          ||!validContainerProof(item.containerProof)||item.containerProof.operationId!==item.id
          ||scope===this.scope&&item.containerProof.workspaceDigest!==shellWorkspaceDigest(this.root)))
      || new Set(value.entries.map(item => item.id)).size !== value.entries.length) {
      throw new Error('操作日志损坏或身份不匹配；已阻止未核对的执行');
    }
    return value;
  }

  private async update(change: (journal: Journal) => void | false, active?: () => boolean): Promise<boolean> {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (active && !active()) return false;
      const before = await this.store.read(this.key);
      if (active && !active()) return false;
      const journal = this.parse(before);
      if (!Number.isSafeInteger(journal.revision + 1)) throw new Error('操作日志序号达到上限；已阻止执行');
      if (change(journal) === false) return false;
      journal.revision++;
      const after = JSON.stringify(journal);
      if (active && !active()) return false;
      if ((await this.store.exchange(this.key, before, after)).swapped) return true;
    }
    throw new Error('操作日志并发更新未完成；本次执行已阻止');
  }

  async pending(checkpoint?: { operationJournalKey?: string; operationReceipts?: string[]; operationOutcomeUnknown?: boolean }): Promise<ExternalOperation[]> {
    const entries = this.parse(await this.store.read(this.key)).entries;
    const receipts = checkpoint?.operationReceipts ?? [];
    if (checkpoint && checkpoint.operationJournalKey !== this.key) {
      if (receipts.length || checkpoint.operationOutcomeUnknown) {
        throw new Error('OPERATION_OUTCOME_UNKNOWN: 原工作区仍有未核对的操作，请先回到原工作区核对，未在新目录重放');
      }
      // 发送后可能还没来得及把操作 ID 写进检查点。旧日志只用于阻止接手，不能签收新目录的操作。
      if (checkpoint.operationJournalKey) {
        const previous = checkpoint.operationJournalKey;
        if (!/^codeghost\.operations\.[a-f0-9]{64}$/.test(previous)) throw new Error('原工作区的操作日志身份无效');
        const raw = await this.store.read(previous);
        if (raw !== null) {
          const prior = this.parse(raw, previous.slice('codeghost.operations.'.length));
          if (prior.entries.some(item => UNSETTLED.has(item.state))) {
            throw new Error('OPERATION_OUTCOME_UNKNOWN: 原工作区的操作未核实，已阻止跨目录接手');
          }
        }
      }
    } else if (receipts.some(id => !entries.some(entry => entry.id === id))) {
      throw new Error('OPERATION_OUTCOME_UNKNOWN: 检查点中的操作回执缺失，未清除原记录，请先核对结果');
    }
    return entries.filter(item => UNSETTLED.has(item.state));
  }

  /** 根任务取得独占租约后调用。未配置查询器或超出查询预算的操作也须收回旧签收权。 */
  async takeOver(entries: readonly ExternalOperation[], signal?: AbortSignal): Promise<void> {
    const started = entries.filter(entry => entry.state === 'started');
    if (!started.length) return;
    await this.update(journal => {
      signal?.throwIfAborted();
      let changed = false;
      for (const entry of started) {
        const current = pendingMatch(journal, entry);
        if (current?.state !== 'started') continue;
        current.state = 'unknown';
        current.updatedAt = Date.now();
        changed = true;
      }
      if (!changed) return false;
    });
  }

  async begin(call: ToolCall, remoteRef?: RemoteRefEvidence, mcpProof?: McpOperationProof, shellProof?: ShellOperationProof,
    preparedCommandId?: string): Promise<string> {
    if (!TRACKED.has(call.name) || preparedCommandId !== undefined && (call.name !== 'exec_command'
      || typeof preparedCommandId !== 'string' || !operationIdPattern.test(preparedCommandId))) throw new Error('操作工具或预备身份无效');
    if (remoteRef && (call.name !== 'git_push' || !validRemoteEvidence(remoteRef))) throw new Error('操作目标证据无效');
    if (mcpProof && (call.name !== 'mcp_call_tool' || remoteRef || !validMcpOperationProof(mcpProof)
      || mcpProof.serverId !== call.arguments.server_id || mcpProof.writeTool !== call.arguments.tool_name
      || mcpProof.argumentsDigest !== operationArgumentsDigest(call.arguments.arguments || {}) || mcpProof.failureIdentity !== mcpFailureIdentity(call))) throw new Error('MCP操作核对证据无效');
    if (shellProof && (call.name !== 'exec_command' || remoteRef || mcpProof || !validShellOperationProof(shellProof)
      || shellProof.commandIdentity !== shellCommandIdentity(call, this.root) || shellProof.argumentsDigest !== shellArgumentsDigest(call, this.root)
      || shellProof.workspaceDigest !== shellWorkspaceDigest(this.root))) throw new Error('Shell操作核对证据无效');
    const signature = operationSignature(call, this.root, remoteRef);
    const id = preparedCommandId ?? crypto.randomUUID();
    let revision = 0;
    await this.update(journal => {
      if (journal.entries.some(entry => entry.id === id)) throw new Error('操作身份重复，已阻止执行');
      if (journal.entries.some(item => UNSETTLED.has(item.state) && (item.signature === signature
        || !!shellProof && item.shellProof?.commandIdentity === shellProof.commandIdentity))) {
        throw new Error('OPERATION_OUTCOME_UNKNOWN: 相同操作仍有未核对的历史回执，禁止自动重放');
      }
      const pending = journal.entries.filter(item => UNSETTLED.has(item.state));
      if (pending.length >= MAX_ENTRIES) throw new Error('未核对操作达到上限；请先核对历史状态');
      const keep = Math.min(63, MAX_ENTRIES - pending.length - 1);
      const completed = keep ? journal.entries.filter(item => !UNSETTLED.has(item.state)).slice(-keep) : [];
      revision = journal.revision + 1;
      journal.entries = [...pending, ...completed, { id, signature, tool: call.name, state: 'started', startedRevision: revision,
        updatedAt: Date.now(), ...(remoteRef ? { remoteRef } : {}), ...(mcpProof ? { mcpProof } : {}), ...(shellProof ? { shellProof } : {}),
        ...(call.name==='exec_command'&&!shellProof?{containerProof:containerOperationProof(id,this.root)}:{}) }];
    });
    this.issued.set(id, revision);
    return id;
  }

  /** 核对器来自可信宿主，模型不能直接签发确认。查询失败仍保留旧记录。 */
  async reconcile(inspect: (evidence: RemoteRefEvidence, signal: AbortSignal) => Promise<boolean>,
    options: { signal?: AbortSignal; maximumQueries?: number; maximumMs?: number;
      inspectMcp?: (proof: McpOperationProof, signal: AbortSignal) => Promise<boolean>;
      inspectShell?: (proof: ShellOperationProof, signal: AbortSignal) => Promise<boolean>;
      inspectContainer?:(proof:ContainerOperationProof,signal:AbortSignal)=>Promise<ContainerOperationState> } = {}): Promise<void> {
    const maximumQueries = Math.min(8, Math.max(1, Math.floor(options.maximumQueries ?? 4)));
    const maximumMs = Math.min(30000, Math.max(1, Math.floor(options.maximumMs ?? 15000)));
    if (!Number.isFinite(maximumQueries) || !Number.isFinite(maximumMs)) throw new Error('恢复查询预算无效');
    const stop = new AbortController();
    const cancel = () => stop.abort(options.signal?.reason);
    options.signal?.throwIfAborted();
    options.signal?.addEventListener('abort', cancel, { once: true });
    const deadline = performance.now() + maximumMs;
    const expire = () => stop.abort(new DOMException('恢复查询预算耗尽', 'TimeoutError'));
    const timer = setTimeout(expire, maximumMs);
    const active = () => {
      options.signal?.throwIfAborted();
      if (performance.now() >= deadline) expire();
      return !stop.signal.aborted;
    };
    let queries = 0;
    try {
      const pending = (await this.pending()).sort((a, b) => (a.lastInspectedAt ?? 0) - (b.lastInspectedAt ?? 0));
      for (const entry of pending) {
        if (!active() || queries >= maximumQueries) break;
        if (!entry.remoteRef && !(entry.mcpProof && options.inspectMcp) && !(entry.shellProof && options.inspectShell)
          && !(entry.containerProof && options.inspectContainer)) continue;

        // 同一毫秒内的并发恢复也必须能区分先后两次核对。
        const inspectedAt = Math.max(Date.now(), (entry.lastInspectedAt ?? 0) + 1);
        const claimed = await this.update(journal => {
          const current = pendingMatch(journal, entry);
          if (!current) return false;
          if (!Number.isSafeInteger(inspectedAt)) throw new Error('操作核对时间达到上限');
          current.lastInspectedAt = inspectedAt;
        }, active);
        if (!active()) break;
        if (!claimed) continue;
        queries++;
        let resolved: ContainerOperationState;
        try {
          if (entry.containerProof) {
            resolved = await options.inspectContainer!(entry.containerProof, stop.signal);
          } else {
            const matched = entry.remoteRef ? await inspect(entry.remoteRef, stop.signal)
              : entry.mcpProof ? await options.inspectMcp!(entry.mcpProof, stop.signal)
                : await options.inspectShell!(entry.shellProof!, stop.signal);
            resolved = matched === true ? 'confirmed' : 'unknown';
          }
        } catch (error) {
          if (getStopUnconfirmed(error)) throw error;
          if (!active()) break;
          throw error;
        }
        if (!active()) break;
        if (!['confirmed', 'failed', 'not-started'].includes(resolved)) continue;
        await this.update(journal => {
          const current = pendingMatch(journal, { ...entry, lastInspectedAt: inspectedAt });
          if (!current) return false;
          current.state = resolved;
          current.updatedAt = Date.now();
        }, active);
      }
      options.signal?.throwIfAborted();
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', cancel); }
  }

  /** 仅返回本次待核对集合中确实已确认的Shell记录；不伪造本地命令或验证通过。 */
  async confirmedShellOperations(ids: readonly string[]): Promise<string[]> {
    const selected = new Set(ids);
    return this.parse(await this.store.read(this.key)).entries
      .filter(entry => selected.has(entry.id) && entry.shellProof && entry.state === 'confirmed').map(entry => entry.id);
  }

  async settledContainerOperations(ids:readonly string[]):Promise<Array<{id:string;state:OperationState}>> {
    const selected=new Set(ids);
    return this.parse(await this.store.read(this.key)).entries.filter(entry=>selected.has(entry.id)&&entry.containerProof&&!UNSETTLED.has(entry.state))
      .map(entry=>({id:entry.id,state:entry.state}));
  }

  async confirmedMcpFailures(): Promise<string[]> {
    const latest = new Map<string, ExternalOperation>();
    const unresolved = new Set<string>();
    for (const entry of this.parse(await this.store.read(this.key)).entries) {
      if (!entry.mcpProof) continue;
      const key = entry.mcpProof.failureIdentity;
      if (UNSETTLED.has(entry.state)) unresolved.add(key);
      if ((entry.startedRevision ?? 0) > (latest.get(key)?.startedRevision ?? -1)) latest.set(key, entry);
    }
    return [...latest.entries()].filter(([key, entry]) => entry.state === 'confirmed' && !unresolved.has(key)).map(([key]) => key);
  }

  async settle(id: string, call: ToolCall, result?: ToolResult): Promise<void> {
    await this.update(journal => {
      const entry = journal.entries.find(item => item.id === id);
      if (!entry || entry.tool !== call.name || entry.signature !== operationSignature(call, this.root, entry.remoteRef)) {
        throw new Error('操作回执缺少原始身份');
      }
      const state: OperationState = !result || result.outcomeUnknown || result.stopFailure ? 'unknown'
        : commandDidNotStart(result) ? 'not-started'
          : result.success ? 'confirmed' : classifyToolFailure(call, result) === 'outcome-unknown' ? 'unknown' : 'failed';
      if (entry.state === state) return false;
      if (!UNSETTLED.has(entry.state)) throw new Error('已终结操作不能被旧回执覆盖');
      // 超时或只读核对开始后，原执行方已失去签收权。CAS 重试时也要重新检查。
      if (entry.state === 'unknown' || entry.lastInspectedAt !== undefined) {
        throw new Error('OPERATION_OUTCOME_UNKNOWN: 操作已进入核对阶段，旧回执不能解除未知状态');
      }
      if (state !== 'unknown' && (!entry.startedRevision || this.issued.get(id) !== entry.startedRevision)) {
        throw new Error('OPERATION_OUTCOME_UNKNOWN: 仅原执行方可以签收本次操作，接手后请先只读核对');
      }
      entry.state = state;
      entry.updatedAt = Date.now();
    });
    this.issued.delete(id);
  }
}

/** 原生持久存储成功落盘后才允许发送；浏览器演示不提供跨重启执行保证。 */
export function operationJournal(sessionId?: string, workspace?: string): ExternalOperationJournal | undefined {
  if (!sessionId || !workspace || !isTauri()) return;
  return new ExternalOperationJournal(sessionId, workspace, { read: readPersistentItem, exchange: compareExchangePersistentItem });
}

export function journalsTool(name: string): boolean { return TRACKED.has(name); }
