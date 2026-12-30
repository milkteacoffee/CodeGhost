import { invoke } from '@tauri-apps/api/core';
import { normalizeWebsiteAddress, type BrowserSnapshot } from './embeddedBrowser';
import { validateWebContextUrl } from './webContext';
import type { ToolResult } from './tools';

interface Frame { imageBase64: string; width: number; height: number; url: string }
interface VisualRequest { owner: string; url: string; action: 'observe' | 'scroll'; direction?: 'up' | 'down' }
interface Panel {
  visible(): boolean;
  snapshot(): Promise<BrowserSnapshot>;
  navigate(action: 'navigate' | 'back', url?: string): Promise<boolean>;
  capture?(request: VisualRequest): Promise<Frame>;
}
interface Grant { sessionId: string; panel: Panel; busy: boolean }
let current: Grant | undefined;

// Grants are tied to this mounting of the visible panel, including across reopens of the same session.
export function authorizeWebView(sessionId: string, panel: Panel) {
  const grant = { sessionId, panel, busy: false };
  current = grant;
  return () => { if (current === grant) current = undefined; };
}

export function webViewGrant(sessionId?: string) {
  return sessionId && current?.sessionId === sessionId && current.panel.visible() ? current : undefined;
}

function publicUrl(input: string) {
  const url = validateWebContextUrl(normalizeWebsiteAddress(input));
  if (!url.hostname.includes('.') || /\.(?:lan|internal|home|corp)\.?$/i.test(url.hostname)
    || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(url.hostname)) throw new Error();
  return url;
}

function fail(error: string): ToolResult { return { success: false, changed: false, error }; }

export async function operateWebView(args: Record<string, unknown>, sessionId?: string, signal?: AbortSignal): Promise<ToolResult> {
  const grant = webViewGrant(sessionId);
  if (!grant || signal?.aborted) return fail('网页视觉检索未开启或已停止。');
  if (grant.busy) return fail('网页操作尚未结束，请稍后再试。');
  const { panel } = grant;
  const valid = () => !signal?.aborted && grant === webViewGrant(sessionId);
  const stopped = () => fail('网页视觉检索已停止，未发送截图。');
  const { action, direction } = args;
  if (action !== 'observe' && action !== 'navigate' && action !== 'search' && action !== 'back' && action !== 'scroll')
    return fail('不支持的网页操作。');
  if (action === 'scroll' && direction !== 'up' && direction !== 'down') return fail('请指定翻页方向 up 或 down。');
  let destination: string | undefined;
  if (action === 'search') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query || query.length > 300 || /\p{Cc}/u.test(query)) return fail('请输入 1 至 300 个字符的搜索词。');
    destination = 'https://www.bing.com/search?' + new URLSearchParams({ q: query });
  } else if (action === 'navigate') {
    try { destination = publicUrl(typeof args.url === 'string' ? args.url : '').href; }
    catch { return fail('仅支持公开 HTTPS 网页。'); }
  }
  grant.busy = true;
  try {
    if (destination || action === 'back') {
      if (!await panel.navigate(destination ? 'navigate' : 'back', destination)) return fail('网页导航失败或浏览器正忙。');
    }
    const deadline = Date.now() + 12_000;
    while (valid()) {
      const page = await panel.snapshot();
      if (!valid()) return stopped();
      if (page.phase === 'idle') return fail('尚未打开网页，请先搜索或打开网址。');
      if (page.phase === 'error' || page.phase === 'stopped') return fail('网页加载失败或已停止。');
      if (page.visible && (page.phase === 'ready' || page.phase === 'interactive')) {
        let host: string;
        try { host = publicUrl(page.url).host; } catch { return fail('仅可查看公开 HTTPS 网页。'); }
        const request: VisualRequest = { owner: page.owner, url: page.url, action: action === 'scroll' ? 'scroll' : 'observe',
          ...(action === 'scroll' ? { direction: direction as 'up' | 'down' } : {}) };
        const frame = await (panel.capture ? panel.capture(request) : invoke<Frame>('embedded_browser_visual', { request }));
        if (!valid()) return stopped();
        if (frame.url !== page.url || !frame.imageBase64.startsWith('iVBORw0KGgo') || frame.imageBase64.length > 12_000_000
          || !(frame.width > 0 && frame.height > 0)) return fail('网页已变化或截图无效，请重新观察。');
        return { success: true, changed: false, result: { action, host, width: frame.width, height: frame.height },
          images: ['data:image/png;base64,' + frame.imageBase64] };
      }
      if (Date.now() >= deadline) return fail('网页尚未显示，请稍后重新观察。');
      await new Promise(resolve => setTimeout(resolve, 180));
    }
    return stopped();
  } catch { return fail('无法读取网页，请检查网页是否可见且已加载。'); }
  finally { grant.busy = false; }
}
