import { isTauri } from './keyring';
import { executionErrorSummary, recordExecutionLog } from './executionLog';
import { historyBaseSnapshot, rememberHistoryRevision, rememberSavedHistory, withHistoryRevision } from './historyRevision';
import { mergeHistorySnapshots, HISTORY_REBASED_EVENT, type HistoryRebaseNotice } from './historyRecovery';
import { storageFailure } from './storageFailure';
import { createStorageRecovery } from './storageRecovery';
import { applyHistoryPaging, historyPagingNotice, HISTORY_SAVED_EVENT } from './historyPaging';
import { mergeRecoveredPromptHistory, recoverPromptHistoryKey } from './promptHistory';
import { checkedSharedStorageSnapshot, SHARED_STORAGE_KEYS } from './sharedStorageSnapshot';
import { isPersistentMigrationMarker, persistentMigrationMarker as marker } from './persistentKvKey';

type PersistentKvEntry = { key: string; value: string };
export interface PersistenceIssue { key: string; message: string; code?: string; retryable?: boolean }
export class PersistentKvFlushError extends Error {
  readonly keys: readonly string[];
  constructor(keys: readonly string[]) {
    super('PERSISTENT_KV_UNSAVED: 部分配置未保存到磁盘，当前数据和故障提示均已保留');
    this.name = 'PersistentKvFlushError';
    this.keys = [...keys];
  }
}
const memory = new Map<string, string>();
const dirty = new Map<string, string | null>();
const issues = new Map<string, PersistenceIssue>();
const listeners = new Set<() => void>();
type PersistentFlusher = (keys?: readonly string[]) => void | Promise<void>;
const flushers = new Set<PersistentFlusher>();
const externalRevisions: Record<string, string> = {};
const EXTERNAL_SYNC_FAILURE = '跨端同步读取失败，原记录与未保存内容已保留';
const externalFailures = new Map<string, PersistenceIssue>();
const readFailures = new Map<string, PersistenceIssue>();
const recovery = createStorageRecovery();
const readRecovery = createStorageRecovery();
export function registerPersistentFlusher(flush: PersistentFlusher): () => void { flushers.add(flush); return () => { flushers.delete(flush); }; }
const jsonKeys = new Set(['codeghost.provider-config.v1', 'codeghost.model-routing.v1', 'codeghost.sessions',
  'codeghost.workbench.v1',
  'codeghost.prefs.v1', 'codeghost.agent-settings.v1', 'codeghost.verification-memory.v1', 'codeghost.project-memory.v1', 'codeghost.user-memory.v1', 'codeghost.daily-memory.v1',
  'codeghost.shortcuts.v1', 'codeghost.mcp-audit.v1', 'codeghost.resource-settings.v1', 'codeghost.endpoint-health.v1', 'codeghost.web-preview-browser.v1']);
const preserveInvalidJsonKeys = new Set(['codeghost.prefs.v1', 'codeghost.sessions', 'codeghost.project-memory.v1', 'codeghost.user-memory.v1',
  'codeghost.daily-memory.v1', 'codeghost.workbench.v1']);
let installed = false;
let hydrated = false;
let hydrationFailed = false;
let pending: Promise<void> = Promise.resolve();
let original: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'> | undefined;
type AtomicUpdate = (current: string | null) => string | null;
type AtomicChange = { update: AtomicUpdate; queued: boolean };
type CompareExchangeResult = { swapped: boolean; currentValue: string | null };
const atomicChanges = new Map<string, AtomicChange[]>();
const sharedEvents: Record<string, string> = {
  'codeghost.model-egress.v1': 'codeghost:model-egress-changed',
  'codeghost.workbench.v1': 'codeghost:workbench-state',
  'codeghost.usage-ledger.v1': 'codeghost:usage-ledger',
  'codeghost.user-memory.v1': 'codeghost:memory',
  'codeghost.project-memory.v1': 'codeghost:memory',
  'codeghost.daily-memory.v1': 'codeghost:memory',
  'codeghost.daily-memory-enabled.v1': 'codeghost:memory',
  'codeghost.web-preview-browser.v1': 'codeghost:web-browser',
  'codeghost.endpoint-health.v1': 'codeghost:provider-health',
  'codeghost.endpoint-stats.v1': 'codeghost:provider-stats',
  'codeghost.failover-trace.v1': 'codeghost:failover-trace',
  'codeghost.provider-config.v1': 'codeghost:provider-health',
  'codeghost.model-routing.v1': 'codeghost:routing-config',
};

function reflectAtomic(key: string, committed: string | null): void {
  // 派生索引始终按项目从原生存储读取，避免在 JS 内存和 localStorage 中重复保留所有项目。
  if (key.startsWith('codeghost.project-conventions.') || key.startsWith('codeghost.message-resource.')) return;
  if (dirty.has(key)) committed = dirty.get(key)!;
  const value = (atomicChanges.get(key) ?? []).reduce((current, change) => change.update(current), committed);
  if (value === null) memory.delete(key); else memory.set(key, value);
  memory.set(marker(key), value === null ? 'removed' : 'done');
  try { if (value === null) legacy().removeItem(key); else legacy().setItem(key, value); } catch {}
  const event = sharedEvents[key];
  if (event && typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') window.dispatchEvent?.(new CustomEvent(event));
}

function checkedValue(key: string, value: string | null): void {
  if (!appKey(key)) throw new Error('敏感凭据只能保存到系统凭据库');
  if (value !== null && !valid(key, value)) throw new Error('配置 JSON 无效');
}

function enqueueAtomic(key: string, change: AtomicChange): void {
  if (change.queued) return;
  change.queued = true;
  pending = pending.then(async () => {
    try {
      if (atomicChanges.get(key)?.[0] !== change) return;
      if (hydrationFailed) throw new Error('原生存储读取失败，已暂停写入');
      let current = await nativeInvoke<string | null>('persistent_kv_get', { key });
      for (let attempt = 0; attempt <= 3; attempt += 1) {
        const value = change.update(current);
        checkedValue(key, value);
        const result = await nativeInvoke<CompareExchangeResult>('persistent_kv_compare_exchange', { key, expected: current, value });
        current = result.currentValue;
        if (!result.swapped) continue;
        const remaining = atomicChanges.get(key)!.slice(1);
        if (remaining.length) atomicChanges.set(key, remaining); else atomicChanges.delete(key);
        reflectAtomic(key, current);
        recovery.clear(key); issues.delete(key); notify();
        return;
      }
      throw new Error('并发更新冲突，重试三次后仍未保存');
    } catch (error) {
      // 历史和记忆包含提交后的迁移标记，不能把不确定的多文件提交当成未执行重放。
      const safeRetry = key !== 'codeghost.sessions' && !key.includes('memory');
      if (!safeRetry || !recovery.defer(key, error, () => retryPendingKey(key))) {
        report(key, '原子更新未保存，已保留待重试操作', error);
      }
    }
    finally { change.queued = false; }
  });
}

export function updatePersistentItem(key: string, update: AtomicUpdate): string | null {
  const value = update(persistentGetItem(key));
  checkedValue(key, value);
  if (!isTauri()) {
    if (value === null) persistentRemoveItem(key); else persistentSetItem(key, value);
    return value;
  }
  const change = { update, queued: false };
  atomicChanges.set(key, [...(atomicChanges.get(key) ?? []), change]);
  if (value === null) memory.delete(key); else memory.set(key, value);
  memory.set(marker(key), value === null ? 'removed' : 'done');
  try { if (value === null) legacy().removeItem(key); else legacy().setItem(key, value); } catch {}
  // 配置的新写入也重排先前失败的前序操作；历史/记忆仍禁止重放不确定的提交。
  if (key !== 'codeghost.sessions' && !key.includes('memory')) {
    for (const pendingChange of atomicChanges.get(key)!) enqueueAtomic(key, pendingChange);
  } else enqueueAtomic(key, change);
  return value;
}

function serializePersistent<T>(action: () => Promise<T>): Promise<T> {
  const result = pending.then(action);
  pending = result.then(() => undefined, () => undefined);
  return result;
}

export function readPersistentItem(key: string): Promise<string | null> {
  if (!isTauri()) return Promise.resolve(persistentGetItem(key));
  return serializePersistent(async () => {
    try {
      if (hydrationFailed) throw new Error('原生存储不可用');
      const value = await nativeInvoke<string | null>('persistent_kv_get', { key });
      reflectAtomic(key, value);
      readRecovery.clear(key);
      if (!dirty.has(key) && !atomicChanges.has(key) && readFailures.has(key) && issues.get(key) === readFailures.get(key)) {
        issues.delete(key); notify();
      }
      readFailures.delete(key);
      return value;
    } catch (error) {
      if (!readRecovery.defer(key, error, () => { void readPersistentItem(key).catch(() => undefined); })) {
        report(key, '原生存储读取失败，原记录与未保存操作已保留', error);
        readFailures.set(key, issues.get(key)!);
      }
      throw error;
    }
  });
}

export function compareExchangePersistentItem(key: string, expected: string | null, value: string | null): Promise<CompareExchangeResult> {
  checkedValue(key, value);
  if (!isTauri()) {
    const exchange = () => {
      const currentValue = persistentGetItem(key);
      if (currentValue !== expected) return { swapped: false, currentValue };
      if (value === null) persistentRemoveItem(key); else persistentSetItem(key, value);
      return { swapped: true, currentValue: value };
    };
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (locks) return locks.request(`codeghost-persistent-kv:${key}`, async () => exchange());
    // Without Web Locks, the browser comparison is only atomic within this JS execution context.
    return Promise.resolve(exchange());
  }
  return serializePersistent(async () => {
    if (hydrationFailed) throw new Error('原生存储不可用');
    const result = await nativeInvoke<CompareExchangeResult>('persistent_kv_compare_exchange', { key, expected, value });
    reflectAtomic(key, result.currentValue);
    return result;
  });
}

export function compareExchangePersistentSnapshot(key: string, expected: string | null, value: string | null,
  guards: Array<{ key: string; expected: string | null }>): Promise<CompareExchangeResult> {
  checkedValue(key, value);
  for (const guard of guards) checkedValue(guard.key, guard.expected);
  if (!isTauri()) return Promise.reject(new Error('共享预算需要桌面或原生 CLI 存储，浏览器预览不提供跨进程保证'));
  return serializePersistent(async () => {
    if (hydrationFailed) throw new Error('原生存储不可用');
    const result = await nativeInvoke<CompareExchangeResult>('persistent_kv_compare_exchange_guarded', { key, expected, value, guards });
    reflectAtomic(key, result.currentValue);
    issues.delete(key); notify();
    return result;
  });
}

function nativeInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const fn = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!fn) throw new Error('NOT_IN_TAURI');
  return fn(cmd, args) as Promise<T>;
}
function appKey(key: string): boolean { return key.startsWith('codeghost.') && !key.startsWith('codeghost.key.'); }
function legacy(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'> { return original ?? localStorage; }
function notify(): void { for (const listener of listeners) { try { listener(); } catch { /* UI observers cannot poison writes. */ } } }
function report(key: string, message: string, error?: unknown): void {
  const failure = storageFailure(error);
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (detail.includes('STORAGE_VALUE_TOO_LARGE')) message = key === 'codeghost.sessions'
    ? '会话记录已达 64 MiB 安全上限，请先导出并归档旧会话；原磁盘数据及当前待保存内容均已保留'
    : '存储内容已达 8 MiB 安全上限，原数据及待保存内容均已保留，请导出诊断日志';
  else if (/disk full|not enough space|磁盘空间|空间不足|os error 112/i.test(detail)) message += '（磁盘空间不足）';
  else if (/STORAGE_FILE_BUSY|os error (32|33)\b|sharing violation/i.test(detail)) message += '（存储文件被其他程序占用，请稍后重试保存）';
  else if (/access.*denied|permission denied|拒绝访问|os error 5/i.test(detail)) message += '（存储文件替换被拒绝，请检查文件占用、权限或安全软件）';
  if (failure && failure.code !== 'size') message = failure.message;
  if (issues.get(key)?.message === message) return;
  issues.set(key, { key, message, ...(failure ? { code: failure.code, retryable: failure.retryable } : {}) });
  const operation = key === 'codeghost.sessions' ? 'storage_sessions'
    : key === 'codeghost.usage-budget.v1' ? 'storage_budget'
    : key === 'codeghost.usage-ledger.v1' ? 'storage_ledger'
    : key === 'codeghost.usage-reservations.v1' ? 'storage_reservations'
    : key === 'codeghost.provider-config.v1' ? 'storage_providers' : 'storage_other';
  const code = error === undefined ? 'storage' : executionErrorSummary(error).errorCode;
  recordExecutionLog({ category: 'runtime', phase: 'failure', operation: failure ? `${operation}_${failure.code}` : operation, errorCode: code === 'unknown' ? 'storage' : code });
  console.warn('CodeGhost 存储：' + message + '（' + key + '）');
  notify();
}
function valid(key: string, value: string): boolean {
  if (!jsonKeys.has(key)) return true;
  try { JSON.parse(value); return true; }
  catch { report(key, '配置数据损坏，已使用默认值并保留原数据'); return false; }
}
function enqueue(key: string, value: string | null): void {
  dirty.set(key, value);
  pending = pending.then(async () => {
    if (!dirty.has(key) || dirty.get(key) !== value) return;
    if (hydrationFailed) { report(key, '原生存储读取失败，已暂停写入以保留磁盘配置'); return; }
    try {
      const stored = await protectLegacyHeaders(key, value);
      const receipt = await nativeInvoke(value === null ? 'persistent_kv_remove' : 'persistent_kv_set', value === null ? { key }
        : { key, value: key === 'codeghost.sessions' && stored ? withHistoryRevision(stored) : stored });
      if (key === 'codeghost.sessions' && stored) rememberSavedHistory(stored, receipt);
      const paging = key === 'codeghost.sessions' && stored ? historyPagingNotice(stored, receipt) : undefined;
      const stamp = marker(key);
      const stampValue = value === null ? 'removed' : 'done';
      if (memory.get(stamp) !== stampValue) await nativeInvoke('persistent_kv_set', { key: stamp, value: stampValue });
      memory.set(stamp, stampValue);
      if (dirty.get(key) === value) {
        if (stored !== value && stored !== null) {
          memory.set(key, stored);
          try { legacy().setItem(key, stored); } catch { /* Native copy is persisted. */ }
        }
        dirty.delete(key); recovery.clear(key); issues.delete(key); notify();
        if (paging) {
          memory.set(key, JSON.stringify(applyHistoryPaging({ work: paging.submitted.work ?? [], code: paging.submitted.code }, paging)));
          if (typeof CustomEvent !== 'undefined') window.dispatchEvent?.(new CustomEvent(HISTORY_SAVED_EVENT, { detail: paging }));
        }
      }
    } catch (error) {
      if (!recovery.defer(key, error, () => retryPendingKey(key))) {
        report(key, '原生存储写入失败，当前数据已保留，请重试保存', error);
      }
    }
  });
}

/** 只重排最新脏值和未完成的原子更新，不捕获失败时的旧快照。 */
function retryPendingKey(key: string): void {
  if (dirty.has(key)) enqueue(key, dirty.get(key)!);
  for (const change of atomicChanges.get(key) ?? []) enqueueAtomic(key, change);
}

async function protectLegacyHeaders(key: string, value: string | null): Promise<string | null> {
  if (key !== 'codeghost.agent-settings.v1' || value === null) return value;
  const settings = JSON.parse(value);
  if (!Array.isArray(settings?.mcpServers)) return value;
  let changed = false;
  for (const server of settings.mcpServers) {
    if (server.transport === 'stdio' || !server.headers) continue;
    await nativeInvoke('set_mcp_headers', { serverId: server.id, headers: server.headers });
    if (await nativeInvoke('get_mcp_headers', { serverId: server.id }) !== server.headers) throw new Error('旧请求头读回校验失败');
    server.headers = ''; changed = true;
  }
  return changed ? JSON.stringify(settings) : value;
}

export function readLegacyPersistentItem(key: string): string | null {
  if (!appKey(key)) { throw new Error('无效的应用存储键'); }
  return legacy().getItem(key);
}

export function persistentGetItem(key: string): string | null {
  if (!appKey(key)) { try { return legacy().getItem(key); } catch { return null; } }
  if (isTauri() && memory.has(key)) {
    const value = memory.get(key)!;
    return preserveInvalidJsonKeys.has(key) || valid(key, value) ? value : null;
  }
  if (isTauri() && (dirty.get(key) === null || memory.has(marker(key)))) return null;
  let value: string | null;
  try { value = legacy().getItem(key); } catch { return null; }
  if (value === null) return null;
  if (!preserveInvalidJsonKeys.has(key) && !valid(key, value)) return null;
  if (preserveInvalidJsonKeys.has(key)) {
    try { JSON.parse(value); }
    catch { report(key, key === 'codeghost.sessions' ? '会话数据损坏，已保留原数据' : key === 'codeghost.prefs.v1'
      ? '偏好数据损坏，已保留原数据并暂停写入' : '记忆数据损坏，已保留原数据并暂停写入'); }
  }
  if (isTauri()) { memory.set(key, value); if (!hydrationFailed && valid(key, value)) enqueue(key, value); }
  return value;
}

export function persistentSetItem(key: string, value: string): void {
  if (!appKey(key)) throw new Error('敏感凭据只能保存到系统凭据库');
  value = String(value);
  if (!valid(key, value)) throw new Error('配置 JSON 无效');
  if (isTauri() && atomicChanges.has(key)) { updatePersistentItem(key, () => value); return; }
  try { if (!(hydrated && isTauri() && key === 'codeghost.sessions')) legacy().setItem(key, value); }
  catch (error) {
    if (!isTauri()) { report(key, '浏览器存储写入失败'); throw error; }
  }
  if (isTauri()) { memory.set(key, value); enqueue(key, value); }
}

export function persistentRemoveItem(key: string): void {
  if (!appKey(key)) { legacy().removeItem(key); return; }
  if (isTauri() && atomicChanges.has(key)) { updatePersistentItem(key, () => null); return; }
  try { legacy().removeItem(key); } catch (error) { if (!isTauri()) throw error; }
  if (isTauri()) { memory.delete(key); enqueue(key, null); }
}

// Transitional bridge and explicit consumers share one write queue.
function installLocalStorageBridge(): void {
  if (installed || typeof Storage === 'undefined') return;
  installed = true;
  const proto = Storage.prototype;
  const get = proto.getItem, set = proto.setItem, remove = proto.removeItem, clear = proto.clear;
  original = { getItem: key => get.call(localStorage, key), setItem: (key, value) => set.call(localStorage, key, value),
    removeItem: key => remove.call(localStorage, key), clear: () => clear.call(localStorage) };
  proto.getItem = function (key) { return this === localStorage && appKey(key) ? persistentGetItem(key) : get.call(this, key); };
  proto.setItem = function (key, value) { if (this === localStorage && appKey(key)) persistentSetItem(key, value); else set.call(this, key, value); };
  proto.removeItem = function (key) { if (this === localStorage && appKey(key)) persistentRemoveItem(key); else remove.call(this, key); };
  // WebView clearing is not an instruction to erase durable sessions.
  proto.clear = function () { clear.call(this); };
}

export async function hydratePersistentKv(): Promise<void> {
  if (!isTauri() || hydrated) return;
  try {
    const entries = await nativeInvoke<PersistentKvEntry[]>('persistent_kv_list');
    if (!Array.isArray(entries)) throw new Error('Invalid entries');
    for (const key of memory.keys()) { if (!dirty.has(key)) memory.delete(key); }
    for (const entry of entries) {
      if (!appKey(entry.key)) continue;
      if (dirty.has(entry.key)) continue;
      memory.set(entry.key, entry.value);
      if (entry.key !== 'codeghost.sessions' && !isPersistentMigrationMarker(entry.key) && valid(entry.key, entry.value)) {
        try { legacy().setItem(entry.key, entry.value); } catch { /* Native data remains authoritative. */ }
      }
    }
    hydrated = true;
    hydrationFailed = false;
    issues.delete('codeghost.storage');
    const settings = memory.get('codeghost.agent-settings.v1');
    if (settings && valid('codeghost.agent-settings.v1', settings)) {
      const parsed = JSON.parse(settings);
      if (Array.isArray(parsed?.mcpServers) && parsed.mcpServers.some((server: { transport?: string; headers?: string }) => server.transport !== 'stdio' && server.headers)) {
        enqueue('codeghost.agent-settings.v1', settings);
      }
    }
  } catch { hydrationFailed = true; report('codeghost.storage', '原生存储读取失败，暂时使用旧配置'); }
  try { await nativeInvoke('persistent_kv_migrate_secrets'); issues.delete('codeghost.credentials'); }
  catch { report('codeghost.credentials', '旧凭据迁移未完成，原数据已保留'); }
  installLocalStorageBridge();
  if (hydrated) {
    await import('@tauri-apps/api/event').then(({ listen }) => listen<string>('codeghost:kv-changed', event => {
      if (Object.hasOwn(sharedEvents, event.payload)) void readPersistentItem(event.payload).catch(() => report(event.payload, '跨窗口状态同步失败'));
    })).catch(() => undefined);
  }
  window.__codeghostFlushPersistentKv = flushPersistentKv;
  window.addEventListener?.('pagehide', () => { void flushPersistentKv().catch(() => undefined); }, { once: true });
  notify();
}

export async function flushPersistentKv(keys?: readonly string[]): Promise<void> {
  await Promise.all(Array.from(flushers, flush => flush(keys)));
  let snapshot: Promise<void>;
  do { snapshot = pending; await snapshot; await recovery.wait(keys); } while (snapshot !== pending);
  const unsaved = [...new Set([...dirty.keys(), ...atomicChanges.keys()])].filter(key => !keys || keys.includes(key));
  if (unsaved.length) throw new PersistentKvFlushError(unsaved);
}
export async function retryPersistentKv(): Promise<void> {
  await Promise.all(Array.from(flushers, flush => flush()));
  let settled: Promise<void>;
  do { settled = pending; await settled; } while (settled !== pending);
  if (!hydrated) await hydratePersistentKv();
  for (const key of [...readFailures.keys()]) {
    readRecovery.clear(key);
    try { await readPersistentItem(key); } catch { /* 失败继续由读取恢复队列和对应告警保留。 */ }
  }
  await recoverPendingPromptHistory();
  if (issues.has('codeghost.credentials')) {
    try { await nativeInvoke('persistent_kv_migrate_secrets'); issues.delete('codeghost.credentials'); notify(); } catch { /* Keep the original credential. */ }
  }
  if (issues.get('codeghost.sessions')?.code === 'conflict') await rebasePendingHistory();
  for (const key of new Set([...dirty.keys(), ...atomicChanges.keys()])) recovery.clear(key);
  for (const [key, value] of dirty) if (issues.get(key)?.retryable !== false) enqueue(key, value);
  for (const [key, changes] of atomicChanges) for (const change of changes) enqueueAtomic(key, change);
  await flushPersistentKv();
}

/** 旧输入键必须在合法新键确认落盘后才从失败队列移出，WebView旧副本始终保留。 */
async function recoverPendingPromptHistory(): Promise<void> {
  for (const [key, value] of [...dirty]) {
    const target = recoverPromptHistoryKey(key);
    if (!target || value === null) continue;
    try {
      if (dirty.has(target)) enqueue(target, dirty.get(target)!);
      for (const change of atomicChanges.get(target) ?? []) enqueueAtomic(target, change);
      await flushPersistentKv([target]);
      updatePersistentItem(target, current => mergeRecoveredPromptHistory(current, value));
      await flushPersistentKv([target]);
      if (dirty.get(key) !== value) continue;
      dirty.delete(key); issues.delete(key); memory.delete(key); notify();
    } catch { report(key, '旧输入历史迁移未完成，原记录与待保存内容均已保留'); }
  }
}

async function rebasePendingHistory(): Promise<void> {
  const key = 'codeghost.sessions', local = dirty.get(key), base = historyBaseSnapshot();
  let remote: string | null;
  try { remote = await nativeInvoke<string | null>('persistent_kv_get', { key }); }
  catch (error) { report(key, '读取最新历史失败，当前内容已保留', error); return; }
  if (dirty.get(key) !== local) return;
  const merged = base && local && remote ? mergeHistorySnapshots(base, local, remote) : undefined;
  const notice: HistoryRebaseNotice | undefined = merged && local ? { previous: local, merged } : undefined;
  if (notice && typeof CustomEvent !== 'undefined') window.dispatchEvent?.(new CustomEvent(HISTORY_REBASED_EVENT, { detail: notice }));
  if (!notice || notice.rejected) { report(key, '', new Error('STORAGE_HISTORY_MERGE_CONFLICT')); return; }
  // 读取期间仍可能有新动作；不能把较新的内存改动替换成旧重试快照。
  if (dirty.get(key) !== local) return;
  rememberHistoryRevision(JSON.parse(remote!));
  memory.set(key, merged!); dirty.set(key, merged!);
}
export function persistenceIssues(): PersistenceIssue[] { return [...issues.values()]; }

function reportExternalFailure(key: string, error: unknown): void {
  report(key, EXTERNAL_SYNC_FAILURE, error);
  externalFailures.set(key, issues.get(key)!);
}
function recoverExternalFailure(key: string): void {
  if (externalFailures.has(key) && issues.get(key) === externalFailures.get(key)) { issues.delete(key); notify(); }
  externalFailures.delete(key);
}

/** 桌面定期吸收 CLI 的磁盘变更；未保存、本地运行和同会话竞争仍由原有三方合并保护。 */
export function syncExternalPersistentItems(): Promise<void> {
  if (!isTauri() || !hydrated || hydrationFailed) return Promise.resolve();
  return serializePersistent(async () => {
    const before = new Map(SHARED_STORAGE_KEYS.map(key => [key, memory.get(key) ?? null]));
    const entries = checkedSharedStorageSnapshot(await nativeInvoke('persistent_kv_sync_snapshot', { known: { ...externalRevisions } }));
    for (const entry of entries) {
      const key = entry.key;
      if (dirty.has(key) || atomicChanges.has(key)) continue;
      if (entry.error) { reportExternalFailure(key, new Error(entry.error)); continue; }
      if (!entry.changed) { recoverExternalFailure(key); continue; }
      try {
        const previous = before.get(key) ?? null;
        const remote = Object.hasOwn(entry, 'value') ? entry.value! : await nativeInvoke<string | null>('persistent_kv_get', { key });
        if (dirty.has(key) || atomicChanges.has(key) || (memory.get(key) ?? null) !== previous) continue;
        if (remote === previous) { externalRevisions[key] = entry.revision; recoverExternalFailure(key); continue; }
        if (remote !== null && !valid(key, remote)) throw new Error('跨端同步数据格式无效');
        if (key === 'codeghost.sessions') {
          if (remote === null) throw new Error('共享历史文件已移除，当前记录已保留，请恢复存储后重试');
          const base = historyBaseSnapshot() ?? (previous === null ? '{"work":[]}' : undefined);
          if (!base) continue;
          const notice: HistoryRebaseNotice = { previous: base, merged: remote };
          window.dispatchEvent(new CustomEvent(HISTORY_REBASED_EVENT, { detail: notice }));
          if (notice.rejected) throw new Error('共享会话存在本地并发修改，请等待保存完成后刷新');
          rememberHistoryRevision(JSON.parse(remote));
        }
        reflectAtomic(key, remote);
        externalRevisions[key] = entry.revision;
        recoverExternalFailure(key);
        if (key === 'codeghost.prefs.v1') window.dispatchEvent(new CustomEvent('codeghost:external-model-preference', { detail: remote }));
      } catch (error) { reportExternalFailure(key, error); }
    }
  });
}

/** 显式刷新与续聊发送共用；合并失败必须可见，不能使用陈旧上下文继续请求模型。 */
export async function refreshSharedConversations(): Promise<void> {
  if (!isTauri()) return;
  await flushPersistentKv(['codeghost.sessions', 'codeghost.prefs.v1']);
  await syncExternalPersistentItems();
  if (issues.has('codeghost.sessions')) throw new Error('共享历史尚未同步完成，请刷新后续聊；当前输入与记录已保留');
}

/** 调用方校验失败同样进入现有可见存储告警，不重置损坏数据。 */
export function reportPersistenceIssue(key: string, message: string): void {
  if (!appKey(key)) throw new Error('无效的应用存储键');
  report(key, message);
}
export function resolvePersistenceIssue(key: string, expectedMessage: string): void {
  if (issues.get(key)?.message !== expectedMessage) { return; }
  issues.delete(key);
  notify();
}
export function subscribePersistence(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export const persistentStorage = { getItem: persistentGetItem, setItem: persistentSetItem, removeItem: persistentRemoveItem };

declare global { interface Window { __codeghostFlushPersistentKv?: () => Promise<void> } }
