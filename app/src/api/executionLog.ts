import { invoke } from '@tauri-apps/api/core';
import { providerRequestIssue, type ProviderRequestIssue } from './providerRequestError';

export type LogCategory = 'app' | 'task' | 'tool' | 'model' | 'generation' | 'runtime';
export type LogPhase = 'start' | 'success' | 'failure' | 'cancelled' | 'info';
export type LogErrorCode = ProviderRequestIssue | 'authentication' | 'quota' | 'rate_limit' | 'model_missing' | 'network' | 'tls' | 'timeout'
  | 'request' | 'stream' | 'configuration' | 'permission' | 'not_found' | 'not_file' | 'conflict' | 'cancelled' | 'runtime' | 'storage' | 'budget' | 'unknown';
export interface LogEvent {
  category: LogCategory; phase: LogPhase; operation: string; clientId?: number; traceId?: number; parentTraceId?: number;
  providerRef?: number; modelRef?: number; sessionRef?: number; protocol?: string; durationMs?: number;
  httpStatus?: number; errorCode?: LogErrorCode; cacheHit?: boolean; count?: number;
  maxOutputTokens?: number; thinkingBudgetTokens?: number; reasoningEffort?: string;
  reasoningEnabled?: boolean; replayItems?: number;
  estimatedInputTokens?: number; calibratedInputTokens?: number; contextWindowTokens?: number;
  recoveryInputTokens?: number; inputTokens?: number;
}
export interface ExecutionLogStatus {
  directory: string; defaultDirectory: string; configured: boolean; active: boolean; lastError?: string | null;
  fileCount: number; totalBytes: number; retentionDays: number; maxTotalBytes: number; droppedEvents?: number;
}
export interface LogExportReceipt { fileCount: number; eventCount: number; skippedRecords: number; bytes: number }
interface LogContext extends Pick<LogEvent, 'maxOutputTokens' | 'thinkingBudgetTokens' | 'reasoningEffort'
  | 'reasoningEnabled' | 'replayItems' | 'estimatedInputTokens' | 'calibratedInputTokens' | 'contextWindowTokens' | 'recoveryInputTokens'> {
  providerId?: string; model?: string; sessionId?: string; protocol?: string; parentTraceId?: number;
}
interface LogCompletion { error?: unknown; signal?: AbortSignal; httpStatus?: number; cacheHit?: boolean; count?: number; inputTokens?: number }

const MAX_QUEUE = 500;
const MAX_BATCH = 100;
const FLUSH_MS = 250;
const CLIENT_ID = Date.now();
const operations = new Set(('startup ready shutdown configure export panic uncaught unhandled_rejection error_boundary boot_failure request model_call history_replay task generate dropped other storage_sessions storage_budget storage_ledger storage_reservations storage_providers storage_other '
  + 'action_prompt remove_empty_dir batch_replace call_hierarchy command_exists create_dir delete_file detect_toolchains discover_project_checks dispatch_subagents exec_command find_references '
  + 'generate_asset_batch generate_audio generate_image generate_video get_cwd get_runtime_environment git_commit git_diff git_discard_file git_init git_list_branches '
  + 'git_list_commits git_list_files git_push git_clone git_pull git_stage_file git_status language_definition language_references list_dir list_project_files list_generation_endpoints list_skills '
  + 'mcp_call_tool mcp_get_prompt mcp_list_prompts mcp_list_resources mcp_list_tools mcp_search_tools mcp_read_resource process_status process_write_stdin project_overview read_file read_files '
  + 'read_knowledge read_skill read_skill_resource read_tool_output rename_symbol replace_text resize_process review_changes search_code search_content search_files '
  + 'search_history read_history list_project_facts propose_project_fact search_memory search_knowledge search_symbols start_process stop_process web_fetch web_search write_binary_file write_file write_knowledge').split(' '));
const protocols = new Set(('openai anthropic responses openai-images openai-speech openai-transcription gemini-image gemini-content-image '
  + 'openrouter-image qwen-wanx qwen-speech qwen-video volc-visual custom other').split(' '));
const categories = new Set<LogCategory>(['app', 'task', 'tool', 'model', 'generation', 'runtime']);
const reasoningEfforts = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const phases = new Set<LogPhase>(['start', 'success', 'failure', 'cancelled', 'info']);
const errorCodes = new Set<LogErrorCode>(['authentication', 'quota', 'rate_limit', 'model_missing', 'network', 'tls', 'timeout',
  'request', 'request_context', 'request_output', 'request_reasoning', 'request_tools', 'request_parameter', 'request_content',
  'stream', 'configuration', 'permission', 'not_found', 'not_file', 'conflict', 'cancelled', 'runtime', 'storage', 'budget', 'unknown']);
const references = { provider: new Map<string, number>(), model: new Map<string, number>(), session: new Map<string, number>() };
const listeners = new Set<() => void>();
let recording = false;
let traceCounter = CLIENT_ID * 1000;
let queue: LogEvent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | undefined;
let clientError: string | undefined;
let droppedEvents = 0;
let retryDelay = 0;
let retryAfter = 0;
let statusRequest: Promise<ExecutionLogStatus> | undefined;
let statusRevision = 0;

const nativeAvailable = () => typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__;
const bounded = (value: number | undefined, maximum: number) => typeof value === 'number' && Number.isFinite(value)
  ? Math.min(maximum, Math.max(0, Math.round(value))) : undefined;
const reference = (kind: keyof typeof references, value?: string) => {
  if (!value) return undefined;
  const map = references[kind];
  if (!map.has(value) && map.size < 100_000) map.set(value, map.size + 1);
  return map.get(value);
};
function notify() {
  for (const listener of listeners) {
    try { listener(); } catch { clientError ||= '日志状态界面更新失败，请重新打开帮助与诊断'; }
  }
}
export function subscribeExecutionLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setClientError(error: string | undefined) {
  if (clientError === error) return;
  clientError = error;
  notify();
}
function scheduleFlush(immediate = false) {
  if (timer || !recording || !queue.length) return;
  timer = setTimeout(() => { timer = undefined; void flushExecutionLogs().catch(() => undefined); },
    Math.max(retryAfter - Date.now(), immediate ? 0 : FLUSH_MS));
}
async function nativeCall<Result>(command: string, args?: Record<string, unknown>, timeoutMs = 5000): Promise<Result> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([invoke<Result>(command, args), new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('日志操作超时；请检查磁盘状态，勿重复导出到同一文件')), timeoutMs);
    })]);
  } finally { clearTimeout(timeout); }
}

export function executionErrorSummary(error: unknown): { errorCode: LogErrorCode; httpStatus?: number } {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const status = message.match(/\b(?:API_|HTTP[\s_:]*)([45]\d{2})\b/i);
  const httpStatus = status ? Number(status[1]) : undefined;
  let errorCode: LogErrorCode = 'unknown';
  if (error instanceof Error && error.name === 'AbortError') errorCode = 'cancelled';
  else if (/^(?:USAGE_BUDGET(?:_UNAVAILABLE)?|TASK_USAGE_BUDGET)\b/.test(message) || /^(?:日|月)预算已达上限/.test(message)) errorCode = 'budget';
  else if (/^(?:PERSISTENT_KV_UNSAVED\b|STORAGE_[A-Z_]+\b|存储键无效|任务和检查点保存均未完成|中断状态尚未完成持久化)/.test(message)) errorCode = 'storage';
  else if (httpStatus === 401 || /unauthorized|authentication|invalid.api.key|鉴权|密钥无效/i.test(message)) errorCode = 'authentication';
  else if (httpStatus === 402 || /insufficient|balance|quota.exhaust|余额|欠费/i.test(message)) errorCode = 'quota';
  else if (httpStatus === 429 || /rate.limit|限流/i.test(message)) errorCode = 'rate_limit';
  else if (providerRequestIssue(message)) errorCode = providerRequestIssue(message)!;
  else if (/model[^\n]*(?:not.found|does.not.exist)|模型[^\n]*(?:不存在|未找到)/i.test(message)) errorCode = 'model_missing';
  else if (/timeout|timed.out|deadline|超时|时限/i.test(message)) errorCode = 'timeout';
  else if (/tls|ssl|certificate|handshake|证书/i.test(message)) errorCode = 'tls';
  else if (/network|fetch.failed|econn|dns|网络|连接失败/i.test(message)) errorCode = 'network';
  else if (/\bstream(?:_|\b)|\bsse\b|流式/i.test(message)) errorCode = 'stream';
  else if (/not.a.file|is.a.directory|不是文件|是目录|普通文件/i.test(message)) errorCode = 'not_file';
  else if (httpStatus === 403 || /permission|denied|eacces|权限|拒绝访问/i.test(message)) errorCode = 'permission';
  else if (/configuration|provider_capability|endpoint_not_found|api.key|未配置|配置|未授权|审批/i.test(message)) errorCode = 'configuration';
  else if (/enoent|not.found|不存在|找不到/i.test(message)) errorCode = 'not_found';
  else if (/conflict|already.exists|已存在|冲突/i.test(message)) errorCode = 'conflict';
  else if (httpStatus) errorCode = 'request';
  return { errorCode, ...(httpStatus ? { httpStatus } : {}) };
}

function budgetField(value: unknown, maximum: number, minimum = 1): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum
    ? Number(value) : undefined;
}

function safeEvent(event: LogEvent): LogEvent {
  return { category: categories.has(event.category) ? event.category : 'runtime', phase: phases.has(event.phase) ? event.phase : 'failure', operation: operations.has(event.operation) ? event.operation : 'other', clientId: CLIENT_ID,
    traceId: bounded(event.traceId, Number.MAX_SAFE_INTEGER), parentTraceId: bounded(event.parentTraceId, Number.MAX_SAFE_INTEGER),
    providerRef: bounded(event.providerRef, 100_000), modelRef: bounded(event.modelRef, 100_000), sessionRef: bounded(event.sessionRef, 100_000),
    protocol: event.protocol ? protocols.has(event.protocol) ? event.protocol : 'other' : undefined,
    durationMs: bounded(event.durationMs, 86_400_000), httpStatus: event.httpStatus && event.httpStatus >= 100 && event.httpStatus <= 599 ? Math.round(event.httpStatus) : undefined,
    errorCode: event.errorCode ? errorCodes.has(event.errorCode) ? event.errorCode : 'unknown' : undefined,
    cacheHit: typeof event.cacheHit === 'boolean' ? event.cacheHit : undefined, count: bounded(event.count, 0xffffffff),
    maxOutputTokens: budgetField(event.maxOutputTokens, 1_000_000),
    thinkingBudgetTokens: budgetField(event.thinkingBudgetTokens, 1_000_000),
    reasoningEffort: event.reasoningEffort && reasoningEfforts.has(event.reasoningEffort) ? event.reasoningEffort : undefined,
    reasoningEnabled: typeof event.reasoningEnabled === 'boolean' ? event.reasoningEnabled : undefined,
    replayItems: budgetField(event.replayItems, 100_000, 0),
    estimatedInputTokens: budgetField(event.estimatedInputTokens, 1_000_000_000, 0),
    calibratedInputTokens: budgetField(event.calibratedInputTokens, 1_000_000_000, 0),
    contextWindowTokens: budgetField(event.contextWindowTokens, 1_000_000_000),
    recoveryInputTokens: budgetField(event.recoveryInputTokens, 1_000_000_000),
    inputTokens: budgetField(event.inputTokens, 1_000_000_000, 0) };
}
export function recordExecutionLog(event: LogEvent): void {
  if (!recording || !nativeAvailable()) return;
  if (queue.length >= MAX_QUEUE) { queue.shift(); droppedEvents += 1; if (!clientError) setClientError('日志写入队列已满，部分记录未保存'); }
  queue.push(safeEvent(event));
  scheduleFlush(event.phase === 'failure');
}

async function drain(): Promise<void> {
  while (queue.length) {
    const events = queue.splice(0, MAX_BATCH);
    try { await nativeCall<void>('append_execution_logs', { events }); }
    catch {
      droppedEvents += events.length;
      retryDelay = Math.min(30000, retryDelay ? retryDelay * 2 : 1000);
      retryAfter = Date.now() + retryDelay;
      setClientError('执行日志写入失败，部分记录未保存；请检查日志目录权限、空间或重新选择目录');
      throw new Error(clientError);
    }
  }
  retryDelay = 0; retryAfter = 0;
  setClientError(undefined);
}
export function flushExecutionLogs(): Promise<void> {
  clearTimeout(timer); timer = undefined;
  if (flushing) return flushing;
  if (!queue.length) return Promise.resolve();
  flushing = drain().finally(() => { flushing = undefined; scheduleFlush(); });
  return flushing;
}
export function beginExecutionLog(category: LogCategory, operation: string, context: LogContext = {}) {
  const traceId = ++traceCounter;
  const started = performance.now();
  const shared = { category, operation, traceId, parentTraceId: context.parentTraceId,
    maxOutputTokens: context.maxOutputTokens, thinkingBudgetTokens: context.thinkingBudgetTokens,
    reasoningEffort: context.reasoningEffort, reasoningEnabled: context.reasoningEnabled, replayItems: context.replayItems,
    estimatedInputTokens: context.estimatedInputTokens, calibratedInputTokens: context.calibratedInputTokens,
    contextWindowTokens: context.contextWindowTokens, recoveryInputTokens: context.recoveryInputTokens,
    providerRef: reference('provider', context.providerId), modelRef: reference('model', context.model), sessionRef: reference('session', context.sessionId), protocol: context.protocol };
  recordExecutionLog({ ...shared, phase: 'start' });
  let finished = false;
  return { traceId, finish: (phase: Exclude<LogPhase, 'start'>, completion: LogCompletion = {}) => {
    if (finished) return;
    finished = true;
    const cancelled = completion.signal?.aborted || phase === 'cancelled';
    const detail: { errorCode?: LogErrorCode; httpStatus?: number } = completion.error !== undefined ? executionErrorSummary(completion.error) : {};
    recordExecutionLog({ ...shared, phase: cancelled ? 'cancelled' : phase, durationMs: performance.now() - started, ...detail,
      ...(cancelled ? { errorCode: 'cancelled' as const } : {}), httpStatus: completion.httpStatus ?? detail.httpStatus,
      cacheHit: completion.cacheHit, count: completion.count, inputTokens: completion.inputTokens });
  } };
}

export async function getExecutionLogStatus(): Promise<ExecutionLogStatus> {
  const revision = statusRevision;
  if (!statusRequest) {
    const pending = nativeCall<ExecutionLogStatus>('execution_log_status');
    statusRequest = pending;
    void pending.finally(() => { if (statusRequest === pending) statusRequest = undefined; }).catch(() => undefined);
  }
  const status = await statusRequest;
  if (revision !== statusRevision) return getExecutionLogStatus();
  return { ...status, ...(clientError ? { lastError: clientError, active: false } : {}), droppedEvents };
}
export async function configureExecutionLog(directory: string): Promise<ExecutionLogStatus> {
  await flushExecutionLogs().catch(() => undefined);
  const status = await nativeCall<ExecutionLogStatus>('configure_execution_log', { directory });
  statusRevision += 1; statusRequest = undefined;
  retryDelay = 0; retryAfter = 0; clientError = undefined;
  notify();
  return { ...status, droppedEvents };
}
export async function exportExecutionLogs(path: string, productVersion: string): Promise<LogExportReceipt> {
  await flushExecutionLogs().catch(() => undefined);
  return nativeCall<LogExportReceipt>('export_execution_logs', { path, productVersion, droppedEvents }, 30000);
}

export function initializeExecutionLogging(): () => void {
  if (recording || !nativeAvailable()) return () => undefined;
  recording = true;
  const uncaught = (event: ErrorEvent) => recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'uncaught', ...executionErrorSummary(event.error ?? event.message) });
  const rejection = (event: PromiseRejectionEvent) => recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'unhandled_rejection', ...executionErrorSummary(event.reason) });
  const flush = () => { void flushExecutionLogs().catch(() => undefined); };
  window.addEventListener('error', uncaught);
  window.addEventListener('unhandledrejection', rejection);
  window.addEventListener('pagehide', flush);
  recordExecutionLog({ category: 'app', phase: 'start', operation: 'startup' });
  return () => {
    recording = false;
    clearTimeout(timer); timer = undefined;
    window.removeEventListener('error', uncaught);
    window.removeEventListener('unhandledrejection', rejection);
    window.removeEventListener('pagehide', flush);
  };
}
