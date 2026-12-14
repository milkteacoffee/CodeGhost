import { invokeNativeOperation } from './nativeOperation';
import { invoke } from '@tauri-apps/api/core';
import type { NativeExecutionMode } from '../data/types';
import { backgroundWork } from './backgroundWork';
import { processOutputDelta, validateProcessOutputCursor, type ProcessOutputCursor, type ProcessOutputDelta } from './processOutput';
import { describeCommand, readRegistry, registryReport, staleProcessNotice, updateRegistryEntry, upsertRegistry,
  type RegisteredProcess, type RegistryReport } from './processRegistry';

export interface ProcessSnapshot {
  id: string;
  pid: number;
  running: boolean;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  pty: boolean;
  rows: number | null;
  cols: number | null;
}

// 仅当前 JS 生命周期有效；不从历史记录恢复控制权，避免原生编号重用。
interface LiveProcess { id: string; pid: number; workspace: string; exited: boolean; exitCode: number | null; command: string; cwd: string; startedAt: number; pty: boolean }
type ProcessStatus = Pick<ProcessSnapshot, 'id' | 'pid' | 'running' | 'exit_code'>;
const liveProcesses = new Map<string, LiveProcess>();
const handlesById = new Map<string, string>();
const processListeners = new Set<() => void>();
let processRevision = 0;
let refreshState = { checking: false, error: '', checkedAt: 0 };
let refreshing: Promise<void> | undefined;
function notifyProcesses() { processRevision++; processListeners.forEach(listener => listener()); }
export function processRefreshSnapshot() { return refreshState; }
export function managedProcesses() {
  return [...liveProcesses].filter(([handle, process]) => handlesById.get(process.id) === handle)
    .map(([handle, process]) => ({ ...process, handle })).sort((left, right) => right.startedAt - left.startedAt);
}
export function subscribeLiveProcesses(listener: () => void): () => void {
  processListeners.add(listener);
  return () => { processListeners.delete(listener); };
}
export function liveProcessRevision(): number { return processRevision; }
export function hasRunningProcesses(): boolean {
  return [...liveProcesses].some(([handle, process]) => !process.exited && handlesById.get(process.id) === handle);
}
export function liveProcessState(handle: string, workspace: string): 'running' | 'exited' | undefined {
  const process = liveProcesses.get(handle);
  if (!process || process.workspace !== workspace) return;
  if (process.exited) return 'exited';
  return handlesById.get(process.id) === handle ? 'running' : undefined;
}

/**
 * 本次应用运行的会话指纹。
 * 进程登记表用它区分「本轮仍可控」与「上次运行遗留」，与控制权判定同源：
 * 只有同一 sessionId 且仍在运行的登记项才允许继续操作。
 */
const sessionId = crypto.randomUUID();
export function processSessionId(): string { return sessionId; }
export function liveProcessHandle(processId: string): string | undefined { return handlesById.get(processId); }
export function resolveLiveProcess(handle: string, workspace: string): Readonly<LiveProcess> {
  const process = liveProcesses.get(handle);
  if (!process || process.workspace !== workspace || handlesById.get(process.id) !== handle) throw new Error('进程不属于当前工作区或本次应用运行，不能恢复控制');
  return process;
}

// 登记表以文件为权威来源，内存副本避免每次读盘；写入失败不影响进程管理主流程。
let registry: RegisteredProcess[] = [];
let registryLoaded = false;

/** 读取登记表并把不属于本次运行的 running 记录收敛为 unknown（不恢复控制权）。 */
export function loadProcessRegistry(): RegistryReport {
  registry = readRegistry(sessionId);
  registryLoaded = true;
  return registryReport(registry, sessionId);
}

/** 启动时调用一次：返回需要提示用户的上次运行遗留进程说明。 */
export function startupProcessNotice(): string | undefined {
  const report = loadProcessRegistry();
  return staleProcessNotice(report.stale);
}

export function registeredProcesses(): readonly RegisteredProcess[] {
  if (!registryLoaded) loadProcessRegistry();
  return registry;
}

function register(snapshot: ProcessSnapshot, command: string, cwd: string, workspacePath: string): void {
  if (!registryLoaded) loadProcessRegistry();
  registry = upsertRegistry(registry, {
    id: snapshot.id, pid: snapshot.pid, command, cwd, workspacePath, pty: snapshot.pty,
    sessionId, startedAt: Date.now(), status: snapshot.running ? 'running' : 'exited', exitCode: snapshot.exit_code ?? undefined,
  });
}

function observeProcess(processId: string, handle: string | undefined, snapshot: ProcessStatus): boolean {
  const process = handle ? liveProcesses.get(handle) : undefined;
  if (!process || handlesById.get(processId) !== handle || process.id !== processId
    || snapshot.id !== processId || snapshot.pid !== process.pid || typeof snapshot.running !== 'boolean') return false;
  // 明确退出后不接受迟到的 running 快照恢复同一生命周期。
  if (process.exited && snapshot.running) return false;
  const changed = !snapshot.running && (!process.exited || process.exitCode !== snapshot.exit_code);
  process.exited = !snapshot.running;
  process.exitCode = snapshot.exit_code;
  reconcile(snapshot);
  if (changed) { notifyProcesses(); }
  return true;
}

/** 同步登记表状态；已退出的条目补齐结束时间与退出码，保留用于审计。 */
function reconcile(snapshot: ProcessStatus): void {
  if (!registryLoaded) return;
  const current = registry.find(item => item.id === snapshot.id && item.sessionId === sessionId);
  if (!current) return;
  const status = snapshot.running ? 'running' : 'exited';
  if (current.status === status && current.exitCode === (snapshot.exit_code ?? undefined)) return;
  registry = updateRegistryEntry(registry, snapshot.id, sessionId, {
    status, endedAt: snapshot.running ? undefined : (current.endedAt ?? Date.now()), exitCode: snapshot.exit_code ?? undefined,
  });
}

const kinds: Record<string, string> = { start_process: 'start', process_write_stdin: 'input', resize_process: 'resize' };

export async function prepareProcessAction(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const { executionMode, ...parameters } = args;
  const ticket = await invoke<string>('prepare_process_action', { executionMode, action: { kind: kinds[command], ...parameters } });
  if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) throw new Error('进程凭据无效，操作未执行');
  if (signal?.aborted) { await discardProcessAction(ticket); signal.throwIfAborted(); }
  return ticket;
}

export async function discardProcessAction(ticket: string) {
  await invoke('discard_process_action', { ticket }).catch(() => undefined);
}

async function invokeAction(command: string, args: Record<string, unknown>, signal?: AbortSignal, prepared?: string) {
  if (!kinds[command]) return invokeNativeOperation<ProcessSnapshot>(command, args, signal);
  const actionTicket = prepared ?? await prepareProcessAction(command, args, signal);
  try { return await invokeNativeOperation<ProcessSnapshot>(command, { ...args, actionTicket }, signal); }
  finally { if (!prepared) await discardProcessAction(actionTicket); }
}

export async function startProcess(cmd: string, args: string[] = [], cwd?: string, pty = false, rows?: number, cols?: number, workspacePath?: string, signal?: AbortSignal, executionMode?: NativeExecutionMode, prepared?: string): Promise<ProcessSnapshot> {
  const controller = new AbortController();
  const finish = backgroundWork.begin({ kind: 'process-start', title: '启动后台进程', workspacePath: workspacePath || '' }, () => controller.abort());
  try {
  const snapshot = await invokeAction('start_process', { cmd, args, cwd, pty, rows, cols, workspacePath, executionMode }, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal, prepared);
  if (workspacePath && snapshot.id && Number.isInteger(snapshot.pid) && snapshot.pid > 0 && typeof snapshot.running === 'boolean') {
    const handle = crypto.randomUUID();
    liveProcesses.set(handle, { id: snapshot.id, pid: snapshot.pid, workspace: workspacePath, exited: !snapshot.running, exitCode: snapshot.exit_code,
      command: describeCommand(cmd, args), cwd: cwd || workspacePath, startedAt: Date.now(), pty: snapshot.pty });
    handlesById.set(snapshot.id, handle);
    register(snapshot, describeCommand(cmd, args), cwd || workspacePath, workspacePath);
    notifyProcesses();
    if (controller.signal.aborted && snapshot.running) { return await controlLiveProcess(handle, workspacePath, 'stop'); }
  }
  return snapshot;
  } finally { finish(); }
}

export function refreshLiveProcesses(): Promise<void> {
  if (refreshing) { return refreshing; }
  const targets = managedProcesses().filter(process => !process.exited);
  refreshState = { ...refreshState, checking: true };
  notifyProcesses();
  refreshing = Promise.resolve().then(async () => {
    try {
      if (targets.length) {
        const statuses = await invokeNativeOperation<ProcessStatus[]>('process_status_summaries', { processIds: targets.map(process => process.id) });
        if (!Array.isArray(statuses) || statuses.length !== targets.length || new Set(statuses.map(status => status.id)).size !== targets.length
          || targets.some(process => !statuses.some(status => status.id === process.id && status.pid === process.pid && typeof status.running === 'boolean'))) {
          throw new Error('后台进程身份或状态无法确认，请刷新后重试');
        }
        for (const process of targets) {
          const status = statuses.find(item => item.id === process.id)!;
          if (handlesById.get(process.id) === process.handle) { observeProcess(process.id, process.handle, status); }
        }
      }
      refreshState = { checking: false, error: '', checkedAt: Date.now() };
    } catch {
      refreshState = { ...refreshState, checking: false, error: '后台进程状态核验失败；未把未知状态当作已退出，请刷新重试。' };
      throw new Error(refreshState.error);
    } finally { refreshing = undefined; notifyProcesses(); }
  });
  return refreshing;
}

/** 可见面板的只读连接和副作用均校验当前生命周期、工作区及 PID。 */
export async function readLiveProcess(handle: string, workspace: string, cursor?: ProcessOutputCursor) {
  const process = resolveLiveProcess(handle, workspace);
  const delta = await getProcessOutputDelta(process.id, cursor);
  if (handlesById.get(process.id) !== handle || delta.snapshot.id !== process.id || delta.snapshot.pid !== process.pid
    || typeof delta.snapshot.running !== 'boolean' || (process.exited && delta.snapshot.running)) throw new Error('进程身份或状态已改变，已拒绝连接');
  return delta;
}

export async function readAgentProcessOutput(processId: string, workspace: string, cursor?: ProcessOutputCursor) {
  const handle = handlesById.get(processId);
  if (!handle) throw new Error('进程不属于本次应用运行，不能读取输出');
  return readLiveProcess(handle, workspace, cursor);
}
const activeControls = new Set<string>();
export async function controlLiveProcess(handle: string, workspace: string, action: 'input' | 'stop', input = '', isCurrent: () => boolean = () => true) {
  resolveLiveProcess(handle, workspace);
  if (activeControls.has(handle)) throw new Error('此进程已有输入或停止操作正在执行，请等待结果');
  if (action === 'input' && (typeof input !== 'string' || input.length > 8192)) throw new Error('终端输入不能超过8192字符');
  activeControls.add(handle);
  try {
    const { snapshot } = await readLiveProcess(handle, workspace);
    if (!isCurrent()) throw new Error('终端面板已切换，未发送操作');
    if (!snapshot.running) throw new Error('进程已退出，不再接受操作');
    return await (action === 'stop' ? stopProcess(snapshot.id) : writeProcessInput(snapshot.id, input, true));
  } finally { activeControls.delete(handle); }
}

export function getProcessStatus(processId: string): Promise<ProcessSnapshot> {
  return invokeProcessSnapshot('process_status', processId);
}

async function invokeProcessSnapshot(command: string, processId: string, args: Record<string, unknown> = {}, signal?: AbortSignal, prepared?: string): Promise<ProcessSnapshot> {
  const handle = handlesById.get(processId);
  const snapshot = await invokeAction(command, { ...args, processId }, signal, prepared);
  if (observeProcess(processId, handle, snapshot)) {
    if (command === 'stop_process' && !snapshot.running && registryLoaded) {
      registry = updateRegistryEntry(registry, processId, sessionId, { status: 'stopped', endedAt: Date.now() });
    }
  }
  return snapshot;
}

export async function getProcessOutputDelta(processId: string, previous?: ProcessOutputCursor): Promise<ProcessOutputDelta & { snapshot: ProcessSnapshot }> {
  validateProcessOutputCursor(previous);
  const snapshot = await getProcessStatus(processId);
  return { ...processOutputDelta(snapshot, previous), snapshot };
}

export function stopProcess(processId: string): Promise<ProcessSnapshot> {
  return invokeProcessSnapshot('stop_process', processId);
}

export function writeProcessInput(processId: string, input: string, appendNewline = true, signal?: AbortSignal, executionMode?: NativeExecutionMode, prepared?: string): Promise<ProcessSnapshot> {
  return invokeProcessSnapshot('process_write_stdin', processId, { input, appendNewline, executionMode }, signal, prepared);
}

export function resizeProcess(processId: string, rows: number, cols: number, signal?: AbortSignal, executionMode?: NativeExecutionMode, prepared?: string): Promise<ProcessSnapshot> {
  return invokeProcessSnapshot('resize_process', processId, { rows, cols, executionMode }, signal, prepared);
}

export { registryReport, staleProcessNotice };
export type { RegisteredProcess, RegistryReport };
