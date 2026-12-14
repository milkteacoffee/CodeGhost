import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './keyring';
import { traceEndpoint, traceRequestBody, traceSecrets, traceText } from './modelTraceRedaction';

export type ModelTraceMode = 'off' | 'metadata' | 'content';
export interface ModelTracePolicy { mode: ModelTraceMode; retentionDays: number }
export interface ModelTraceStatus extends ModelTracePolicy { directory: string; fileCount: number; totalBytes: number; maxTotalBytes: number; maxFiles: number }
export interface ModelTraceContext { contextEpoch?: import('./contextEpoch').ContextEpoch; providerId?: string; model?: string; protocol?: string; sessionId?: string; requestId?: string; probe?: boolean; traceId?: string }
export interface ModelTraceEvent {
  traceId: string; phase: 'request' | 'headers' | 'transport-end' | 'result'; timestamp: number;
  context: ModelTraceContext; endpoint?: string; operation?: string; bodyState?: string; requestBody?: unknown;
  requestParameters?: Record<string, unknown>; httpStatus?: number; upstreamRequestId?: string; durationMs?: number; responseBytes?: number; outcome?: string;
  inputTokens?: number; outputTokens?: number; estimated?: boolean; errorCode?: string;
}
export interface ModelTraceHealth { mode: ModelTraceMode; error?: string; droppedEvents: number }
const listeners = new Set<() => void>();
const resultContexts = new WeakMap<ModelTraceContext, { traceId: string; context: ModelTraceContext }>();
let health: ModelTraceHealth = { mode: 'off', droppedEvents: 0 };
export const modelTraceHealth = () => ({ ...health });
export const subscribeModelTrace = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function notify() { for (const listener of listeners) { try { listener(); } catch {} } }
function failed() { health = { ...health, error: '部分模型 Trace 未保存，请检查本机存储；本次模型任务仍继续。', droppedEvents: health.droppedEvents + 1 }; notify(); }
export async function getModelTraceStatus(): Promise<ModelTraceStatus> {
  const status = await invoke<ModelTraceStatus>('model_trace_status');
  health = { ...health, mode: status.mode }; notify(); return status;
}
export async function configureModelTrace(policy: ModelTracePolicy, contentAcknowledged: boolean): Promise<ModelTraceStatus> {
  const status = await invoke<ModelTraceStatus>('configure_model_trace', { policy, contentAcknowledged });
  health = { ...health, mode: status.mode, error: health.droppedEvents ? health.error : undefined }; notify(); return status;
}
export const exportModelTrace = (path: string, productVersion: string) => invoke<{ events: number; bytes: number }>('export_model_trace',
  { path, productVersion, clientDroppedEvents: health.droppedEvents });

async function write(event: ModelTraceEvent) {
  try { await invoke('append_model_trace', { event }); } catch { failed(); }
}
export interface ModelTraceSpan {
  headers(response: Response): Promise<void>;
  end(outcome: 'completed' | 'error' | 'cancelled', bytes?: number): Promise<void>;
}
export async function startModelTrace(input: string, init: RequestInit, context: ModelTraceContext = {}): Promise<ModelTraceSpan | undefined> {
  if (!isTauri() || (init.method ?? 'GET').toUpperCase() !== 'POST') return;
  let policy: ModelTracePolicy;
  try {
    policy = await invoke<ModelTracePolicy>('model_trace_policy');
    if (!policy || !['off', 'metadata', 'content'].includes(policy.mode)) throw new Error('INVALID_TRACE_POLICY');
  } catch { failed(); return; }
  if (policy.mode !== health.mode) { health = { ...health, mode: policy.mode }; notify(); }
  if (policy.mode === 'off') return;
  const secrets = traceSecrets(input, init.headers);
  const identity = Object.fromEntries(Object.entries(context).map(([key, value]) => [key, typeof value === 'string' ? traceText(value, secrets).slice(0, 200) : value]));
  const traceId = context.traceId ?? crypto.randomUUID();
  resultContexts.set(context, { traceId, context: identity });
  const started = performance.now();
  let ended = false;
  await write({ traceId, phase: 'request', timestamp: Date.now(), context: identity, ...traceEndpoint(input),
    ...traceRequestBody(init.body, policy.mode === 'content', secrets) });
  return {
    headers: response => write({ traceId, phase: 'headers', timestamp: Date.now(), context: identity, httpStatus: response.status,
      upstreamRequestId: traceText(response.headers.get('x-request-id') ?? response.headers.get('request-id') ?? '', secrets).slice(0, 200), durationMs: Math.round(performance.now() - started) }),
    end: async (outcome, responseBytes = 0) => {
      if (ended) return; ended = true;
      await write({ traceId, phase: 'transport-end', timestamp: Date.now(), context: identity, outcome, responseBytes, durationMs: Math.round(performance.now() - started) });
    },
  };
}

export async function recordModelTraceResult(context: ModelTraceContext, result: { outcome: string; usage?: { inputTokens: number; outputTokens: number; estimated?: boolean } }) {
  const identity = resultContexts.get(context);
  if (!identity) return;
  resultContexts.delete(context);
  await write({ traceId: identity.traceId, phase: 'result', timestamp: Date.now(), context: identity.context, outcome: result.outcome,
    inputTokens: result.usage?.inputTokens, outputTokens: result.usage?.outputTokens, estimated: result.usage?.estimated });
}
