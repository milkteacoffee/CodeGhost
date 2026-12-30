import { executeWithReadRecovery } from './toolRecovery';
import type { ToolResult } from './tools';
import { MAX_WEB_URLS, readWebContext, uniqueWebUrls, webCharLimit, webHost, type WebContext } from './webContext';

// 为来源、标题和逐项错误预留工具结果空间。长页可用单个 url 继续查看。
const BATCH_TEXT_CHARS = 9_000;
const MAX_URL_LENGTH = 8192;
const CACHE_MS = 15_000;
const MAX_ENTRIES = 20;
interface RecentPage { page: WebContext; at: number }
// 只缓存同一任务内无查询串的短时读取结果。新回合和其他会话不会使用旧结果。
const recent = new WeakMap<AbortSignal, Map<string, RecentPage>>();

function pageCache(signal?: AbortSignal) {
  if (!signal) return;
  const now = Date.now();
  const cache = recent.get(signal) ?? new Map<string, RecentPage>();
  for (const [id, entry] of cache) if (now - entry.at >= CACHE_MS || now < entry.at) cache.delete(id);
  recent.set(signal, cache);
  return cache;
}

async function readPage(url: string, chars: number, cache: Map<string, RecentPage> | undefined, signal?: AbortSignal): Promise<ToolResult> {
  const key = url.split('#')[0];
  const saved = cache?.get(key);
  if (saved && (!saved.page.truncated || saved.page.text.length >= chars)) {
    const page = saved.page;
    return { success: true, result: { ...page, text: page.text.slice(0, chars), truncated: page.truncated || page.text.length > chars, cached: true } };
  }
  // 仅重试失败的来源，保留每个地址的 Retry-After 和取消边界。
  const result = await executeWithReadRecovery({ name: 'web_fetch', arguments: { url } }, async () => {
    try { return { success: true, result: await readWebContext(url, signal, chars) }; }
    catch (error) {
      signal?.throwIfAborted();
      return { success: false, error: error instanceof Error ? error.message : String(error),
        retryAfterMs: (error as { retryAfterMs?: number } | null)?.retryAfterMs };
    }
  }, signal);
  if (cache && result.success && !key.includes('?') && !result.result.url.includes('?')) {
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, { page: result.result, at: Date.now() });
  }
  return result;
}

export async function fetchWebPages(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
  signal?.throwIfAborted();
  const { url, urls } = args;
  const maxChars = webCharLimit(args.max_chars);
  const valid = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= MAX_URL_LENGTH;
  if (urls === undefined && valid(url)) {
    return { success: true, result: await readWebContext(url, signal, maxChars) };
  }
  if (url !== undefined || !Array.isArray(urls) || !urls.length || urls.length > MAX_WEB_URLS || !urls.every(valid)) {
    throw new Error(`参数应提供一个 url 或包含 1–${MAX_WEB_URLS} 个 HTTPS 地址的 urls 数组，不能同时提供，地址最长 ${MAX_URL_LENGTH} 字符。`);
  }
  const unique = uniqueWebUrls(urls);
  const cache = pageCache(signal);
  const chars = Math.min(maxChars, Math.floor(BATCH_TEXT_CHARS / unique.length));
  const pages = await Promise.all(unique.map(async ({ url, index }) => {
    const outcome = await readPage(url, chars, cache, signal);
    return outcome.success
      ? { index, success: true, ...outcome.result }
      : { index, success: false, host: webHost(url), error: outcome.error };
  }));
  signal?.throwIfAborted();
  const failed = pages.filter(page => !page.success).length;
  const result = { requested: urls.length, duplicates: urls.length - unique.length, succeeded: pages.length - failed, failed, pages };
  return { success: !failed, result, ...(failed ? { error: `${failed} 个网页读取失败，已保留 ${result.succeeded} 个结果。按原始序号核对来源和错误。` } : {}) };
}
