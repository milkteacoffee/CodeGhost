import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch, useAppSelector } from '../store/store';
import { RightPanel } from '../components/RightPanel';
import { IconSprite } from '../components/Icons';
import { emptyBrowserSnapshot, type BrowserRequest } from '../api/embeddedBrowser';
import { operateWebView } from '../api/webViewTool';
import '../design.css';

interface VisualRequest {
  owner: string; url: string; action: 'observe' | 'scroll'; direction?: 'up' | 'down';
}
const tabs = new Map<string, { state: ReturnType<typeof emptyBrowserSnapshot>; history: string[]; index: number }>();
const handlers = new Map<number, (event: { payload: unknown }) => void>();
const shortcutIds = new Set<number>();
let nextHandler = 1;
const fixture = {
  calls: [] as BrowserRequest[], tabs,
  failLayouts: { visible: 0, hidden: 0 }, appliedLayout: undefined as BrowserRequest | undefined,
  setMinimized(minimized: boolean) {
    if (minimized) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    } else {
      Reflect.deleteProperty(document, 'visibilityState');
      Reflect.deleteProperty(document, 'hidden');
    }
    document.dispatchEvent(new Event('visibilitychange'));
  },
  get state() { return Array.from(tabs.values()).find(tab => tab.state.visible)?.state ?? emptyBrowserSnapshot(); },
  shortcut(owner: string, action: string) {
    for (const id of shortcutIds) handlers.get(id)?.({ payload: { owner, action } });
  },
  visuals: [] as VisualRequest[], images: new Map<string, string>(), operateWebView, sessionId: '',
  holdFrame: false, releaseFrame: undefined as (() => void) | undefined,
  failNext: '', complete: true, documentReady: false, fastTimeout: false, unsupported: false,
  change: (_values: { active?: boolean; mounted?: boolean; dialog?: boolean; menu?: boolean; width?: number; sessionId?: string }) => {},
};
const originalTimeout = window.setTimeout.bind(window);
window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
  originalTimeout(handler, timeout === 30_000 && fixture.fastTimeout ? 50 : timeout, ...args)) as typeof window.setTimeout;
const invoke = async (command: string, args: { request?: BrowserRequest | VisualRequest; event?: string; handler?: number } = {}) => {
  if (command === 'plugin:event|listen' && args.handler) {
    if (args.event === 'embedded-browser-shortcut') shortcutIds.add(args.handler);
    return args.handler;
  }
  if (command === 'plugin:event|unlisten') return;
  if (command === 'persistent_kv_get') { return null; }
  if (command === 'persistent_kv_list') { return []; }
  if (command === 'persistent_kv_set' || command === 'persistent_kv_migrate_secrets') { return null; }
  if (command === 'embedded_browser_visual' && args.request && (args.request.action === 'observe' || args.request.action === 'scroll')) {
    const request = args.request;
    fixture.visuals.push(request);
    const tab = tabs.get(request.owner);
    if (!tab || !request.owner.startsWith('agent-') || tab.state.url !== request.url) {
      throw new Error('Unexpected synthetic browser owner, visibility or URL');
    }
    if (fixture.holdFrame) {
      fixture.holdFrame = false;
      await new Promise<void>(resolve => { fixture.releaseFrame = resolve; });
      fixture.releaseFrame = undefined;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 24;
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'rgb(' + fixture.images.size + ', 0, 0)';
    context.fillRect(0, 0, 32, 24);
    const image = canvas.toDataURL();
    fixture.images.set(request.url, image);
    return { imageBase64: image.split(',')[1], width: canvas.width, height: canvas.height,
      diagnostics: { viewportWidth: 420, viewportHeight: 700, brokenImages: 1, overflowX: false },
      url: request.url, title: '合成网页标题' };
  }
  if (command !== 'embedded_browser_command' || !args.request || args.request.action === 'observe' || args.request.action === 'scroll') {
    throw new Error('Unsupported synthetic IPC ' + command);
  }
  const request = args.request; fixture.calls.push(request);
  if (request.action === 'layout') {
    const kind = request.visible ? 'visible' : 'hidden';
    if (fixture.failLayouts[kind] > 0) {
      fixture.failLayouts[kind]--;
      throw new Error('synthetic-only layout failure /private/no-leak');
    }
  }
  if (fixture.failNext === request.action) { fixture.failNext = ''; throw new Error('synthetic-only failure /private/no-leak'); }
  if (request.action === 'external') { return emptyBrowserSnapshot(request.owner); }
  if (request.action === 'close') {
    tabs.delete(request.owner);
    return emptyBrowserSnapshot(request.owner);
  }
  let tab = tabs.get(request.owner);
  if (!tab) {
    if (request.action !== 'navigate') return emptyBrowserSnapshot(request.owner);
    tab = { state: emptyBrowserSnapshot(request.owner), history: [], index: -1 };
    tabs.set(request.owner, tab);
  }
  const { state, history } = tab;
  if (request.action === 'navigate') {
    Object.assign(state, { url: request.url!, title: '', notice: null, popupUrl: null, phase: fixture.documentReady ? 'interactive' : 'loading' });
    history.splice(tab.index + 1); history.push(request.url!); tab.index++;
  } else if (request.action === 'layout' || request.action === 'snapshot') {
    if (request.action === 'layout') fixture.appliedLayout = request;
    if (fixture.complete && state.phase === 'loading') {
      state.phase = 'ready'; state.title = new URL(state.url).host;
    }
  } else if (request.action === 'back' || request.action === 'forward') {
    tab.index += request.action === 'back' ? -1 : 1; state.url = history[tab.index];
    state.phase = 'ready'; state.title = new URL(state.url).host;
  } else if (request.action === 'stop') { state.phase = 'stopped'; }
  else if (request.action === 'reload') { state.phase = 'loading'; state.notice = null; }
  if (request.visible !== undefined) {
    if (request.visible) for (const other of tabs.values()) other.state.visible = false;
    state.visible = request.visible;
  }
  state.canGoBack = tab.index > 0; state.canGoForward = tab.index < history.length - 1;
  return { ...state };
};
Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke, transformCallback(callback: (event: { payload: unknown }) => void) {
  const id = nextHandler++; handlers.set(id, callback); return id;
} }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(_event: string, id: number) { shortcutIds.delete(id); handlers.delete(id); } },
  __embeddedBrowserFixture: fixture });
export function Fixture() {
  const dispatch = useAppDispatch();
  const sessionId = useAppSelector(state => state.sessionId);
  useEffect(() => { fixture.sessionId = sessionId || ''; }, [sessionId]);
  const [active, setActive] = useState(true); const [mounted, setMounted] = useState(true);
  const [dialog, setDialog] = useState(false); const [menu, setMenu] = useState(false); const [width, setWidth] = useState(420);
  useEffect(() => { fixture.change = values => {
    if (values.active !== undefined) { setActive(values.active); }
    if (values.mounted !== undefined) { setMounted(values.mounted); }
    if (values.dialog !== undefined) { setDialog(values.dialog); }
    if (values.menu !== undefined) { setMenu(values.menu); }
    if (values.width !== undefined) { setWidth(values.width); }
    if (values.sessionId !== undefined) { dispatch({ type: 'SET', payload: { sessionId: values.sessionId } }); }
  }; }, [dispatch]);
  return <div id="app"><IconSprite /><header className="fixture-title">右侧浏览器 · 桌面交互验收（合成 IPC）</header>
    <main className="fixture-workbench"><section className="fixture-chat"><h1>项目任务</h1><p>网页没有发送给模型；本页面不访问真实网站、配置或凭据。</p>
      <button className="btn" onClick={() => setDialog(true)}>打开设置确认</button><button className="btn" onClick={() => setActive(value => !value)}>切换右栏</button>
      <p className="fixture-note">右栏空白处由真实 EXE 中的原生 WebView2 覆盖。当前截图只验证布局，不代表真实网站截图。</p></section>
      <aside className="fixture-right" style={{ width, flexBasis: width }}>
        {mounted && <RightPanel active={active} />}
      </aside></main>
    {dialog && <div className="fixture-mask"><section role="dialog" aria-modal="true" aria-label="合成安全确认" className="fixture-dialog">
      <h2>平台确认窗口</h2><p>内置浏览器必须隐藏，不能挡住此窗口。</p><button className="btn" onClick={() => setDialog(false)}>关闭确认窗口</button></section></div>}
    {menu && <div role="menu" aria-label="合成菜单" className="fixture-dialog">需隐藏原生区域的菜单</div>}
  </div>;
}
const root = document.createElement('div'); root.id = 'root'; document.body.append(root);
createRoot(root).render(<AppProvider><Fixture /></AppProvider>);
