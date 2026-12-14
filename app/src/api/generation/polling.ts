import { providerFetch } from '../chat';
import { decodeGeneratedBase64 } from './media';
import { boundedResponseBytes, downloadGeneratedOutput, responseField, responseJson } from './transport';
import type { GenerationEndpoint, GenerationPolling } from './types';

const MIN_POLL_INTERVAL_MS = 1000;
const MAX_POLL_INTERVAL_MS = 30_000;
const MAX_POLL_COUNT = 60;
const MAX_POLL_WAIT_MS = 120_000;
const MAX_JOB_RESPONSE_BYTES = 1024 * 1024;
const MAX_TASK_ID_CHARACTERS = 128;
const POLL_REQUEST_TIMEOUT_MS = 30_000;

export function generationVideoMapping(endpoint: GenerationEndpoint): GenerationEndpoint['custom'] {
  if (endpoint.shape !== 'qwen-video') { return endpoint.custom; }
  return {
    route: '/api/v1/services/aigc/video-generation/video-synthesis', auth: 'bearer', body: {},
    output: { encoding: 'url', field: 'output.video_url' },
    polling: { taskIdField: 'output.task_id', route: '/api/v1/tasks/$task_id', statusField: 'output.task_status',
      pending: ['PENDING', 'RUNNING'], succeeded: ['SUCCEEDED'], failed: ['FAILED', 'CANCELED', 'UNKNOWN'],
      intervalMs: 15000, maxPolls: 9 },
  };
}

function validResponsePath(path: unknown): path is string {
  return typeof path === 'string' && /^[a-zA-Z0-9_.]{1,180}$/.test(path)
    && path.split('.').every(part => Boolean(part) && !['__proto__', 'prototype', 'constructor'].includes(part));
}

export function validateGenerationPolling(value: GenerationPolling): GenerationPolling {
  if (!value || !validResponsePath(value.taskIdField) || !validResponsePath(value.statusField)) {
    throw new Error('异步任务必须明确配置安全的任务ID与状态字段');
  }
  if (typeof value.route !== 'string' || !/^\/(?:[a-zA-Z0-9_-]+\/)*\$task_id(?:\/[a-zA-Z0-9_-]+)*$/.test(value.route)) {
    throw new Error('轮询路由必须是同源相对路径且仅包含一个独立的 $task_id 路径段');
  }
  const statuses: string[] = [];
  for (const values of [value.pending, value.succeeded, value.failed]) {
    if (!Array.isArray(values) || !values.length || values.length > 16
      || values.some(status => typeof status !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(status))) {
      throw new Error('异步任务必须明确声明非空的等待、成功与失败状态集合');
    }
    statuses.push(...values);
  }
  if (new Set(statuses).size !== statuses.length) { throw new Error('异步任务状态集合不能重叠或重复'); }
  if (!Number.isSafeInteger(value.intervalMs) || value.intervalMs < MIN_POLL_INTERVAL_MS
    || value.intervalMs > MAX_POLL_INTERVAL_MS || !Number.isSafeInteger(value.maxPolls)
    || value.maxPolls < 1 || value.maxPolls > MAX_POLL_COUNT
    || value.intervalMs * Math.max(0, value.maxPolls - 1) > MAX_POLL_WAIT_MS) {
    throw new Error('轮询间隔须为1000至30000毫秒，次数1至60，计划等待总量不超过120秒');
  }
  return { taskIdField: value.taskIdField, route: value.route, statusField: value.statusField,
    pending: [...value.pending], succeeded: [...value.succeeded], failed: [...value.failed],
    intervalMs: value.intervalMs, maxPolls: value.maxPolls };
}

function waitForPoll(delayMs: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delayMs);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function createdTaskId(response: Response, polling: GenerationPolling, signal: AbortSignal): Promise<string> {
  const bytes = await boundedResponseBytes(response, MAX_JOB_RESPONSE_BYTES, signal);
  let json: unknown;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('异步创建响应不是有效JSON；正文未写入日志'); }
  const value = responseField(json, polling.taskIdField);
  if (typeof value !== 'string' || value.length > MAX_TASK_ID_CHARACTERS || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value)) {
    throw new Error('异步任务ID无效；只允许有界字母、数字、下划线和连字符，不访问响应中任意URL');
  }
  return value;
}

async function pollTask(endpoint: GenerationEndpoint, taskId: string, key: string, signal: AbortSignal): Promise<Uint8Array> {
  const mapping = generationVideoMapping(endpoint)!;
  const polling = mapping.polling!;
  const url = `${endpoint.baseUrl}${polling.route.replace('$task_id', taskId)}`;
  const headers = mapping.auth === 'bearer' ? { Authorization: `Bearer ${key}` } : { [mapping.auth]: key };
  for (let attempt = 0; attempt < polling.maxPolls; attempt++) {
    if (attempt > 0) { await waitForPoll(polling.intervalMs, signal); }
    signal.throwIfAborted();
    const response = await providerFetch(url, { method: 'GET', headers, signal, redirect: 'error' },
      { replay: false, binary: true, timeoutMs: POLL_REQUEST_TIMEOUT_MS });
    const json = await responseJson(response, signal);
    signal.throwIfAborted();
    const status = responseField(json, polling.statusField);
    if (typeof status !== 'string') { throw new Error('轮询响应缺少已声明的字符串状态，停止轮询'); }
    if (polling.succeeded.includes(status)) {
      const value = responseField(json, mapping.output.field!);
      return mapping.output.encoding === 'base64' ? decodeGeneratedBase64(value)
        : downloadGeneratedOutput(value, signal, endpoint);
    }
    if (polling.failed.includes(status)) { throw new Error(`异步任务返回失败状态 ${status}`); }
    if (!polling.pending.includes(status)) { throw new Error('轮询响应返回未声明状态，不猜测成功或无限等待'); }
  }
  throw new Error('异步任务达到已审批轮询次数上限');
}

export async function pollGeneratedVideo(response: Response, endpoint: GenerationEndpoint, key: string, signal: AbortSignal): Promise<Uint8Array> {
  let taskId = '';
  try {
    taskId = await createdTaskId(response, generationVideoMapping(endpoint)!.polling!, signal);
    return await pollTask(endpoint, taskId, key, signal);
  } catch (error) {
    const reason = signal.aborted ? '本地等待已取消或超时' : error instanceof Error ? error.message : '异步视频轮询失败';
    throw new Error(`${reason}；${taskId ? `远端任务ID ${taskId}；` : '任务ID未取得；'}已发送的创建请求可能计费。`
      + '未重复创建，未发送远端取消请求；本地停止不代表供应商任务已停止，请核对供应商任务与账单。');
  }
}
