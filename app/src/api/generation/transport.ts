import { providerFetch } from '../chat';
import { assertFreshGlobalUsageBudget } from '../usageBudget';
import { assertUnboundedUsageRequest } from '../usageReservations';
import { validateWebContextUrl } from '../webContext';
import { MAX_GENERATED_BYTES, decodeGeneratedBase64 } from './media';
import type { GenerationEndpoint } from './types';
import { requestGenerationResponse } from './request';
import { observeGenerationUsage } from './usageCapture';
import { generationConnectionHeaders } from './connectionHeaders';

export async function boundedResponseBytes(response: Response, maximum: number, signal?: AbortSignal): Promise<Uint8Array> {
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error(`API_${response.status}: 生成请求失败（响应正文未写入日志或上下文）`), { retryAfter: Number(response.headers.get('retry-after')) || undefined });
  }
  if (Number(response.headers.get('content-length')) > maximum) { await response.body?.cancel(); throw new Error('生成响应超过大小上限'); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('生成响应为空');
  const chunks: Uint8Array[] = [];
  let length = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > maximum) throw new Error('生成响应超过大小上限');
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } finally { signal?.removeEventListener('abort', abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export async function generationRequest(endpoint: GenerationEndpoint, route: string, body: unknown, key: string, signal: AbortSignal, auth = 'bearer'): Promise<Response> {
  const { beginExecutionLog } = await import('../executionLog');
  const log = beginExecutionLog('generation', 'request', { providerId: endpoint.providerId ?? endpoint.id, protocol: endpoint.shape });
  try {
    const response = await generationRequestInternal(endpoint, route, body, key, signal, auth);
    log.finish(response.ok ? 'success' : 'failure', { signal, httpStatus: response.status,
      error: response.ok ? undefined : 'API_' + response.status });
    return response;
  } catch (error) {
    log.finish('failure', { error, signal });
    throw error;
  }
}
async function generationRequestInternal(endpoint: GenerationEndpoint, route: string, body: unknown, key: string, signal: AbortSignal, auth: string): Promise<Response> {
  signal.throwIfAborted();
  await assertFreshGlobalUsageBudget(signal);
  await assertUnboundedUsageRequest(signal, '媒体生成或转写');
  const headers: Record<string, string> = { ...Object.fromEntries(Object.entries(generationConnectionHeaders(endpoint))
    .filter(([name]) => !['authorization', 'x-api-key', 'x-goog-api-key', auth.toLowerCase(), 'content-type'].includes(name.toLowerCase()))),
    ...(auth === 'bearer' ? { Authorization: `Bearer ${key}` } : { [auth]: key }) };
  if (endpoint.shape === 'qwen-video') headers['X-DashScope-Async'] = 'enable';
  const multipart = body instanceof FormData;
  if (!multipart) headers['Content-Type'] = 'application/json';
  return requestGenerationResponse(`${endpoint.baseUrl}${route}`, { method: 'POST', headers, body: multipart ? body : JSON.stringify(body), signal, redirect: 'error' }, endpoint.kind, endpoint.insecureHttpOrigin,
    { providerId: endpoint.providerId ?? endpoint.id, protocol: endpoint.shape, model: typeof body === 'object' && body && 'model' in body && typeof body.model === 'string' ? body.model : undefined });
}
export async function responseJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const bytes = await boundedResponseBytes(response, Math.ceil(MAX_GENERATED_BYTES / 3) * 4 + 65536, signal);
  try {
    const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    observeGenerationUsage(signal, payload);
    return payload;
  }
  catch { throw new Error('生成端点未返回有效JSON，未落盘'); }
}
export function responseField(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.split('.')) {
    if (['__proto__', 'prototype', 'constructor'].includes(part) || !current || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}
export async function downloadGeneratedOutput(value: unknown, signal: AbortSignal, endpoint?: GenerationEndpoint): Promise<Uint8Array> {
  if (typeof value !== 'string' || value.length > 8192) throw new Error('端点未提供有效产物URL');
  const url = new URL(validateWebContextUrl(value));
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('生成产物只允许无凭据的公开HTTPS地址');
  const allowed = endpoint ? [new URL(endpoint.baseUrl).hostname, ...(endpoint.downloadHosts || [])] : [];
  if (!allowed.some(host => host.startsWith('*.') ? url.hostname.endsWith(host.slice(1)) : url.hostname === host)) throw new Error('产物下载域名未授权；请核实供应商文档并配置下载域名白名单，不自动访问模型返回的任意地址');
  const response = await providerFetch(url.href, { method: 'GET', signal, redirect: 'error', credentials: 'omit' }, { replay: false, binary: true, timeoutMs: 60000 });
  return boundedResponseBytes(response, MAX_GENERATED_BYTES, signal);
}
export async function mappedOutput(response: Response, mapping: { encoding: 'base64' | 'url' | 'binary' | 'text'; field?: string }, signal: AbortSignal, endpoint?: GenerationEndpoint): Promise<Uint8Array> {
  if (mapping.encoding === 'text') { await response.body?.cancel(); throw new Error('ASR 文本不能当作二进制素材落盘'); }
  if (mapping.encoding === 'binary') return boundedResponseBytes(response, MAX_GENERATED_BYTES, signal);
  const value = responseField(await responseJson(response, signal), mapping.field || '');
  return mapping.encoding === 'base64' ? decodeGeneratedBase64(value) : downloadGeneratedOutput(value, signal, endpoint);
}
