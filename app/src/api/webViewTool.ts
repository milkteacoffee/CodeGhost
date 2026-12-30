import { invoke } from '@tauri-apps/api/core';
import { normalizeWebsiteAddress, type BrowserSnapshot } from './embeddedBrowser';
import { validateWebContextUrl } from './webContext';
import type { ToolResult } from './tools';

interface Diagnostics { overflowX: boolean; brokenImages: number; viewportWidth: number; viewportHeight: number }
interface Frame { imageBase64: string; width: number; height: number; url: string; diagnostics?: Diagnostics }
interface VisualRequest { owner: string; url: string; action: 'observe' | 'scroll'; direction?: 'up' | 'down' }
interface Panel {
  visible(): boolean;
  localOrigin?: string;
  tabs?: { create(): string; has(id: string): boolean; close(id: string): void; working(id: string, busy: boolean): void };
  snapshot(id?: string): Promise<BrowserSnapshot>;
  navigate(action: 'navigate' | 'back' | 'reload', url?: string, id?: string): Promise<boolean>;
  capture?(request: VisualRequest): Promise<Frame>;
}
interface Grant {
  sessionId: string;
  panel: Panel;
  supportsTabs: boolean;
  busy: Set<string>;
  owners: Map<string, string>;
  latest: Map<string, string>;
}
let current: Grant | undefined;
const MAX_VISUAL = 3;

export function authorizeWebView(sessionId: string, panel: Panel) {
  const grant: Grant = { sessionId, panel, supportsTabs: !!panel.tabs, busy: new Set(), owners: new Map(), latest: new Map() };
  current = grant;
  return () => { if (current === grant) current = undefined; };
}

export function webViewGrant(sessionId?: string) {
  return sessionId && current?.sessionId === sessionId && current.panel.visible() ? current : undefined;
}

export function isWebImageCurrent(grant: Grant, tabId?: string): boolean {
  return grant === webViewGrant(grant.sessionId) && (!grant.panel.tabs
    || (!!tabId && grant.owners.has(tabId) && grant.panel.tabs.has(tabId)));
}

export function previewOrigin(value: string) {
  try {
    const url = new URL(normalizeWebsiteAddress(value));
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return url.origin;
  } catch { /* No grant for invalid addresses. */ }
  return undefined;
}

function allowedUrl(input: unknown, grant: Grant, actor: string) {
  if (typeof input !== 'string') throw new Error();
  const value = normalizeWebsiteAddress(input);
  // A local development grant is for the main model and the exact selected origin only.
  if (!actor && grant.panel.localOrigin && previewOrigin(value) === grant.panel.localOrigin) return new URL(value);
  const url = validateWebContextUrl(value);
  if (!url.hostname.includes('.') || /\.(?:lan|internal|home|corp)\.?$/i.test(url.hostname)
    || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(url.hostname)) throw new Error();
  return url;
}

function fail(error: string): ToolResult { return { success: false, changed: false, error }; }
const stopped = () => fail('网页视觉检索已停止，未发送截图。');

async function inspect(grant: Grant, actor: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
  const { panel } = grant;
  const { tabs } = panel;
  const { action, direction } = args;
  if (typeof action !== 'string' || !['observe', 'navigate', 'search', 'back', 'scroll', 'reload', 'close'].includes(action)) return fail('不支持的网页操作。');
  if (action === 'scroll' && direction !== 'up' && direction !== 'down') return fail('请指定翻页方向 up 或 down。');
  let destination: string | undefined;
  if (action === 'search') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query || query.length > 300 || /\p{Cc}/u.test(query)) return fail('请输入 1 至 300 个字符的搜索词。');
    destination = 'https://www.bing.com/search?' + new URLSearchParams({ q: query });
  } else if (action === 'navigate') {
    try { destination = allowedUrl(args.url, grant, actor).href; }
    catch { return fail('仅支持公开 HTTPS 网页或单独授权的本地预览。'); }
  }
  if (args.tabId !== undefined && (typeof args.tabId !== 'string' || !args.tabId)) return fail('网页标签无效。');
  let tabId = args.tabId as string | undefined;
  const create = !!tabs && !!destination && !tabId;
  if (tabs && !create) {
    tabId ??= grant.latest.get(actor);
    if (!tabId || grant.owners.get(tabId) !== actor || !tabs.has(tabId)) return fail('请先打开自己的网页标签。');
  }
  if (!tabs && (tabId || actor || action === 'close')) return fail('当前面板不支持多标签。');
  if (grant.busy.has(tabId ?? '') || grant.busy.size >= MAX_VISUAL) return fail('网页操作尚未结束，请稍后再试。');
  if (action === 'close' && tabs && tabId) {
    tabs.close(tabId);
    grant.owners.delete(tabId);
    if (grant.latest.get(actor) === tabId) grant.latest.delete(actor);
    return { success: true, changed: false, result: { action, tabId } };
  }
  if (create && tabs) {
    try { tabId = tabs.create(); }
    catch { return fail('标签页已满，请先关闭不再使用的 Agent 标签。'); }
    grant.owners.set(tabId, actor);
  }
  const key = tabId ?? '';
  const valid = () => !signal?.aborted && isWebImageCurrent(grant, tabId);
  grant.busy.add(key);
  tabs?.working(key, true);
  let keep = false;
  try {
    if (!valid()) return stopped();
    if (destination || action === 'back' || action === 'reload') {
      if (!await panel.navigate(action === 'back' || action === 'reload' ? action : 'navigate', destination, tabId)) {
        return fail('网页导航失败或浏览器正忙。');
      }
    }
    const deadline = Date.now() + 15_000;
    while (valid()) {
      const page = await panel.snapshot(tabId);
      if (!valid() || (tabId && page.owner !== tabId)) return stopped();
      if (page.phase === 'idle') return fail('尚未打开网页，请先搜索或打开网址。');
      if (page.phase === 'error' || page.phase === 'stopped') return fail('网页加载失败或已停止。');
      if ((tabs || page.visible) && (page.phase === 'ready' || page.phase === 'interactive')) {
        let host: string;
        try { host = allowedUrl(page.url, grant, actor).host; }
        catch { return fail('当前页面未获授权。'); }
        const request: VisualRequest = { owner: page.owner, url: page.url, action: action === 'scroll' ? 'scroll' : 'observe',
          ...(action === 'scroll' ? { direction: direction as 'up' | 'down' } : {}) };
        const frame = await (panel.capture ? panel.capture(request) : invoke<Frame>('embedded_browser_visual', { request }));
        if (!valid()) return stopped();
        if (frame.url !== page.url || !frame.imageBase64.startsWith('iVBORw0KGgo') || frame.imageBase64.length > 12_000_000
          || !(frame.width > 0 && frame.height > 0)) return fail('网页已变化或截图无效，请重新观察。');
        keep = true;
        if (tabId) grant.latest.set(actor, tabId);
        const info = { tabId, host, width: frame.width, height: frame.height, diagnostics: frame.diagnostics };
        return { success: true, changed: false, result: { action, ...info, frames: [info] },
          images: ['data:image/png;base64,' + frame.imageBase64] };
      }
      if (Date.now() >= deadline) return fail('网页尚未显示，请稍后重新观察。');
      await new Promise(resolve => setTimeout(resolve, 180));
    }
    return stopped();
  } catch { return fail('无法读取网页，请检查网页是否可见且已加载。'); }
  finally {
    grant.busy.delete(key);
    tabs?.working(key, false);
    if (create && !keep) { tabs?.close(key); grant.owners.delete(key); }
  }
}

export async function operateWebView(args: Record<string, unknown>, sessionId?: string, signal?: AbortSignal, actor = ''): Promise<ToolResult> {
  const grant = webViewGrant(sessionId);
  if (!grant || signal?.aborted) return fail('网页视觉检索未开启或已停止。');
  if (args.action !== 'compare') return inspect(grant, actor, args, signal);
  if (!grant.supportsTabs || args.tabId !== undefined || !Array.isArray(args.urls) || args.urls.length < 2 || args.urls.length > MAX_VISUAL) {
    return fail('请提供 2 至 3 个不同网址进行对比。');
  }
  let urls: string[];
  try { urls = args.urls.map(value => allowedUrl(value, grant, actor).href); }
  catch { return fail('对比网址中有未授权的地址。'); }
  if (new Set(urls).size !== urls.length) return fail('对比网址不能重复。');
  if (grant.busy.size + urls.length > MAX_VISUAL) return fail('有网页正在检索，请稍后再试。');
  const results = await Promise.all(urls.map(url => inspect(grant, actor, { action: 'navigate', url }, signal)));
  if (signal?.aborted || grant !== webViewGrant(sessionId)) return stopped();
  const images: string[] = [];
  const frames: Array<{ tabId: string; index: number }> = [];
  const errors: Array<{ index: number; error?: string }> = [];
  results.forEach((result, index) => {
    const frame = result.result?.frames?.[0];
    if (result.success && result.images?.[0] && frame && isWebImageCurrent(grant, frame.tabId)) {
      frames.push({ ...frame, index: index + 1 });
      images.push(result.images[0]);
    } else errors.push({ index: index + 1, error: result.error || '标签已关闭' });
  });
  if (!images.length) return fail(errors.map(item => item.error).join('，'));
  grant.latest.set(actor, frames[frames.length - 1].tabId);
  return { success: true, changed: false, images, result: { action: 'compare', frames, errors, complete: !errors.length } };
}
