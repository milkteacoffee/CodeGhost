import { invoke } from '@tauri-apps/api/core';
import { artifactFileActions } from './artifactOpen';
import type { TaskArtifact } from './artifacts';
import { persistentStorage, flushPersistentKv } from './persistentKv';
import { checkTaskPreview, type TaskPreview } from './taskCompletion';

export type WebBrowserId = 'default' | 'edge' | 'chrome';
export interface InstalledWebBrowser { id: 'edge' | 'chrome'; name: string; path: string; source: 'system' | 'user' | 'registry' }
export interface WebBrowserChoice { browser: WebBrowserId; path?: string }
export type WebBrowserTarget = { kind: 'file'; workspacePath: string; artifact: TaskArtifact }
  | { kind: 'preview'; workspacePath: string; url: string; process: NonNullable<TaskPreview['process']> };
export const WEB_BROWSER_KEY = 'codeghost.web-preview-browser.v1';
export const WEB_BROWSER_LABELS: Record<WebBrowserId, string> = { default: '系统默认浏览器', edge: 'Microsoft Edge', chrome: 'Google Chrome' };

function validChoice(value: unknown): value is WebBrowserChoice {
  if (!value || typeof value !== 'object') return false;
  const choice = value as WebBrowserChoice;
  return choice.browser === 'default' ? choice.path === undefined
    : (choice.browser === 'edge' || choice.browser === 'chrome') && typeof choice.path === 'string'
      && choice.path.length <= 4096 && !Array.from(choice.path).some(character => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127)
      && /^(?:[a-z]:[\\/]|\\\\\?\\[a-z]:\\)/i.test(choice.path)
      && choice.path.split(/[\\/]/).at(-1)?.toLowerCase() === (choice.browser === 'edge' ? 'msedge.exe' : 'chrome.exe');
}

export function getWebBrowserChoice(): WebBrowserChoice | undefined {
  try {
    const value: unknown = JSON.parse(persistentStorage.getItem(WEB_BROWSER_KEY) ?? 'null');
    return validChoice(value) ? value : undefined;
  } catch { return undefined; }
}

export function isWebFile(artifact: TaskArtifact | undefined, workspacePath?: string): artifact is TaskArtifact & { path: string } {
  return Boolean(artifact?.path && /\.html?$/i.test(artifact.path) && artifactFileActions(artifact, workspacePath).reveal);
}

export function webBrowserAvailable(choice: WebBrowserChoice, installed: InstalledWebBrowser[]): boolean {
  return validChoice(choice) && (choice.browser === 'default' || installed.some(item => item.id === choice.browser && item.path === choice.path));
}

export class WebBrowserError extends Error {
  readonly kind: 'detect' | 'missing' | 'save' | 'target' | 'open';
  constructor(kind: WebBrowserError['kind'], message: string) { super(message); this.kind = kind; }
}

interface BrowserDependencies {
  discover: (workspacePath?: string) => Promise<unknown>;
  read: () => WebBrowserChoice | undefined;
  write: (choice: WebBrowserChoice) => void;
  flush: () => Promise<void>;
  launch: (command: string, args: Record<string, unknown>) => Promise<unknown>;
  checkPreview: typeof checkTaskPreview;
  timeoutMs: number;
}

export function createWebBrowserService(overrides: Partial<BrowserDependencies> = {}) {
  const dependencies: BrowserDependencies = { discover: workspacePath => invoke('detect_web_browsers', { workspacePath }), read: getWebBrowserChoice,
    write: choice => persistentStorage.setItem(WEB_BROWSER_KEY, JSON.stringify(choice)), flush: flushPersistentKv,
    launch: (command, args) => invoke(command, args), checkPreview: checkTaskPreview, timeoutMs: 8000, ...overrides };
  const detect = async (workspacePath?: string): Promise<InstalledWebBrowser[]> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([dependencies.discover(workspacePath), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), dependencies.timeoutMs);
      })]);
      if (!Array.isArray(result) || result.length > 2 || result.some(item => !item || !validChoice({ browser: item.id, path: item.path })
        || item.id === 'default' || !['system', 'user', 'registry'].includes(item.source))
        || new Set(result.map(item => item.id)).size !== result.length) throw new Error('invalid');
      return result.map(item => ({ ...item, name: WEB_BROWSER_LABELS[item.id as WebBrowserId] }));
    } catch { throw new WebBrowserError('detect', '浏览器识别失败或超时，未配置、未打开。请重新识别；不会自动安装浏览器。'); }
    finally { clearTimeout(timer); }
  };
  const confirm = async (choice: WebBrowserChoice, workspacePath?: string, current = () => true): Promise<boolean> => {
    if (!validChoice(choice)) throw new WebBrowserError('missing', '请选择已识别的浏览器。');
    if (choice.browser !== 'default' && !webBrowserAvailable(choice, await detect(workspacePath))) {
      throw new WebBrowserError('missing', '所选浏览器已移除或路径已变化，请重新识别并确认。');
    }
    if (!current()) return false;
    try { dependencies.write(choice); await dependencies.flush(); }
    catch { throw new WebBrowserError('save', '配置尚未确认保存到磁盘，未打开网页。请重试确认；不会静默切换浏览器。'); }
    return current();
  };
  const open = async (target: WebBrowserTarget, choice: WebBrowserChoice, current = () => true): Promise<boolean> => {
    if (!validChoice(choice)) throw new WebBrowserError('missing', '请先确认网页浏览器配置。');
    if (target.kind === 'file' && !isWebFile(target.artifact, target.workspacePath)) throw new WebBrowserError('target', '只能打开已授权项目内成功生成的 HTML 网页。');
    if (target.kind === 'preview') {
      let url: URL;
      try { url = new URL(target.url); } catch { throw new WebBrowserError('target', '网页预览地址无效。'); }
      if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        || url.username || url.password || target.process.workspace !== target.workspacePath) throw new WebBrowserError('target', '只能打开本轮项目的本机网页预览。');
      const status = await dependencies.checkPreview(target.process);
      if (!current()) return false;
      if (status !== 'running') throw new WebBrowserError('target', status === 'exited' ? '网页预览已停止，可以准备重新运行。' : '暂时无法确认网页预览是否仍在运行。请先在运行终端核对进程状态。');
    }
    if (choice.browser !== 'default' && !webBrowserAvailable(choice, await detect(target.workspacePath))) {
      throw new WebBrowserError('missing', '已确认的浏览器未检测到或路径已变化，请重新识别并确认；不会自动改用其他浏览器。');
    }
    if (!current()) return false;
    try {
      await dependencies.flush();
      if (!current()) return false;
      const args = { browser: choice.browser, browserPath: choice.path, workspacePath: target.workspacePath };
      await dependencies.launch(target.kind === 'file' ? 'open_artifact_web' : 'open_local_preview_url', target.kind === 'file'
        ? { ...args, path: target.artifact.path } : { ...args, url: target.url });
    } catch { throw new WebBrowserError('open', '未能将网页交给所选浏览器。请确认配置和文件或服务仍可用；不会静默切换或自动重试。'); }
    return current();
  };
  return { detect, confirm, open, read: dependencies.read };
}

export const webBrowserService = createWebBrowserService();
