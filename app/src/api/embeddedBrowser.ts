import { invoke, isTauri } from '@tauri-apps/api/core';

export type BrowserPhase = 'idle' | 'creating' | 'loading' | 'interactive' | 'ready' | 'stopped' | 'error';
export type BrowserAction = 'navigate' | 'back' | 'forward' | 'reload' | 'stop' | 'layout' | 'snapshot' | 'close' | 'external';
export interface BrowserBounds { x: number; y: number; width: number; height: number }
export interface BrowserSnapshot {
  owner: string; url: string; title: string; phase: BrowserPhase; canGoBack: boolean; canGoForward: boolean;
  notice: string | null; popupUrl: string | null; visible: boolean;
}
export interface BrowserRequest { owner: string; action: BrowserAction; url?: string; bounds?: BrowserBounds; visible?: boolean }
const URL_LIMIT = 8192;
const COMMAND_TIMEOUT_MS = 10_000;
const BLOCKING_UI = '[role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"], .modal-mask, .command-palette-mask, .panel-resizer.dragging';
const PHASES: BrowserPhase[] = ['idle', 'creating', 'loading', 'interactive', 'ready', 'stopped', 'error'];
let commandQueue: Promise<unknown> = Promise.resolve();

export function normalizeWebsiteAddress(input: string): string {
  if (Array.from(input).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new Error('网站地址不能包含控制字符。');
  }
  const value = input.trim();
  if (!value || value.length > URL_LIMIT || /[\\\s]/u.test(value)) {
    throw new Error('请输入有效的网站地址，例如 https://example.com 或 localhost:3000。');
  }
  const explicit = /^[a-z][a-z\d+.-]*:/i.test(value) && !/^(?:localhost|[^/:]+\.[^/:]+):\d+(?:[/?#]|$)/i.test(value);
  const local = /^(?:localhost|127(?:\.\d+){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(value);
  let url: URL;
  try { url = new URL(explicit ? value : (local ? 'http://' : 'https://') + value); }
  catch { throw new Error('网站地址格式不正确，请检查后重试。'); }
  const reserved = /(?:^|\.)(?:tauri|ipc)\.localhost\.?$/i.test(url.hostname);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || reserved) {
    throw new Error('仅支持 HTTP/HTTPS 网站，不支持文件、系统协议、平台内部地址或带账号密码的网址。');
  }
  return url.href;
}

export function emptyBrowserSnapshot(owner = ''): BrowserSnapshot {
  return { owner, url: '', title: '', phase: 'idle', canGoBack: false, canGoForward: false,
    notice: null, popupUrl: null, visible: false };
}

export function browserViewport(host: HTMLElement, active: boolean): { visible: boolean; bounds?: BrowserBounds } {
  if (!active || document.visibilityState === 'hidden') { return { visible: false }; }
  const blocked = Array.from(document.querySelectorAll<HTMLElement>(BLOCKING_UI)).some(element => {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (blocked) { return { visible: false }; }
  const rectangle = host.getBoundingClientRect();
  const scale = window.devicePixelRatio;
  const x = Math.max(0, Math.round(rectangle.left * scale));
  const y = Math.max(0, Math.round(rectangle.top * scale));
  const width = Math.min(Math.round(rectangle.width * scale), Math.floor(innerWidth * scale) - x);
  const height = Math.min(Math.round(rectangle.height * scale), Math.floor(innerHeight * scale) - y);
  if (rectangle.left < 0 || rectangle.top < 0 || width < 80 || height < 60) { return { visible: false }; }
  return { visible: true, bounds: { x, y, width, height } };
}

function browserSnapshot(value: unknown, owner: string): BrowserSnapshot {
  if (!value || typeof value !== 'object') { throw new Error('内置浏览器返回了无效状态，请重新打开。'); }
  const snapshot = value as BrowserSnapshot;
  if (snapshot.owner !== owner || !PHASES.includes(snapshot.phase) || typeof snapshot.url !== 'string'
      || snapshot.url.length > URL_LIMIT || typeof snapshot.title !== 'string' || snapshot.title.length > 640
      || typeof snapshot.canGoBack !== 'boolean' || typeof snapshot.canGoForward !== 'boolean'
      || typeof snapshot.visible !== 'boolean' || (snapshot.notice !== null && typeof snapshot.notice !== 'string')
      || (snapshot.popupUrl !== null && typeof snapshot.popupUrl !== 'string')) {
    throw new Error('内置浏览器状态不同步，请关闭网页后重试。');
  }
  if (snapshot.url) { normalizeWebsiteAddress(snapshot.url); }
  if (snapshot.popupUrl) { normalizeWebsiteAddress(snapshot.popupUrl); }
  return { ...snapshot };
}

interface BrowserDependencies {
  call: (request: BrowserRequest) => Promise<unknown>;
  available: () => boolean;
  owner: () => string;
  timeoutMs: number;
}

export function createEmbeddedBrowserClient(overrides: Partial<BrowserDependencies> = {}) {
  const dependencies: BrowserDependencies = { call: request => invoke('embedded_browser_command', { request }),
    available: isTauri, owner: () => crypto.randomUUID(), timeoutMs: COMMAND_TIMEOUT_MS, ...overrides };
  let owner = dependencies.owner();
  let closed = false;
  const send = (action: BrowserAction, options: Omit<BrowserRequest, 'action' | 'owner'> = {}): Promise<BrowserSnapshot> => {
    if (!dependencies.available()) { return Promise.reject(new Error('请在 Windows 桌面版使用内置浏览器；网页预览不会伪装成可用浏览器。')); }
    if (closed && action !== 'navigate') { return Promise.resolve(emptyBrowserSnapshot(owner)); }
    if (closed) { owner = dependencies.owner(); closed = false; }
    const captured = owner;
    const url = options.url === undefined ? undefined : normalizeWebsiteAddress(options.url);
    if (action === 'close') { closed = true; }
    const operation = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const value = await Promise.race([dependencies.call({ ...options, url, owner: captured, action }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('内置浏览器响应超时，请关闭网页后重试。')), dependencies.timeoutMs); })]);
        return browserSnapshot(value, captured);
      } catch (error) {
        throw new Error(error instanceof Error && error.message.startsWith('内置浏览器') ? error.message
          : '内置浏览器操作失败，请重试或使用外部浏览器。');
      } finally { clearTimeout(timer); }
    };
    const result = commandQueue.catch(() => undefined).then(operation);
    commandQueue = result.catch(() => undefined);
    return result;
  };
  return { send, available: dependencies.available };
}
