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
const fixture = {
  calls: [] as BrowserRequest[], state: emptyBrowserSnapshot(), history: [] as string[], index: -1,
  visuals: [] as VisualRequest[], operateWebView, sessionId: '', holdFrame: false, releaseFrame: undefined as (() => void) | undefined,
  failNext: '', failures: [] as string[], complete: true, documentReady: false, fastTimeout: false, unsupported: false,
  change: (_values: { active?: boolean; mounted?: boolean; dialog?: boolean; menu?: boolean; width?: number; sessionId?: string }) => {},
};
const originalTimeout = window.setTimeout.bind(window);
window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
  originalTimeout(handler, timeout === 30_000 && fixture.fastTimeout ? 50 : timeout, ...args)) as typeof window.setTimeout;
const invoke = async (command: string, args: { request?: BrowserRequest | VisualRequest } = {}) => {
  if (command === 'persistent_kv_get') { return null; }
  if (command === 'persistent_kv_list') { return []; }
  if (command === 'persistent_kv_set' || command === 'persistent_kv_migrate_secrets') { return null; }
  if (command === 'embedded_browser_visual' && args.request && (args.request.action === 'observe' || args.request.action === 'scroll')) {
    const request = args.request;
    fixture.visuals.push(request);
    if (!fixture.state.visible || fixture.state.owner !== request.owner || fixture.state.url !== request.url) {
      throw new Error('Unexpected synthetic browser owner, visibility or URL');
    }
    if (fixture.holdFrame) {
      fixture.holdFrame = false;
      await new Promise<void>(resolve => { fixture.releaseFrame = resolve; });
      fixture.releaseFrame = undefined;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 24;
    canvas.getContext('2d')!.fillRect(0, 0, 32, 24);
    return { imageBase64: canvas.toDataURL().split(',')[1], width: canvas.width, height: canvas.height,
      url: request.url, title: '合成网页标题' };
  }
  if (command !== 'embedded_browser_command' || !args.request || args.request.action === 'observe' || args.request.action === 'scroll') {
    throw new Error('Unsupported synthetic IPC ' + command);
  }
  const request = args.request; fixture.calls.push(request);
  const queuedFailure = fixture.failures[0] === request.action;
  if (queuedFailure) { fixture.failures.shift(); }
  if (fixture.failNext === request.action || queuedFailure) { fixture.failNext = ''; throw new Error('synthetic-only failure /private/no-leak'); }
  if (request.action === 'external') { return emptyBrowserSnapshot(request.owner); }
  if (request.action === 'navigate') {
    fixture.state = { ...emptyBrowserSnapshot(request.owner), url: request.url!, phase: fixture.documentReady ? 'interactive' : 'loading' };
    fixture.history.splice(fixture.index + 1); fixture.history.push(request.url!); fixture.index++;
  } else if (request.action === 'close') {
    fixture.state = emptyBrowserSnapshot(request.owner); fixture.history = []; fixture.index = -1;
  } else if (request.action === 'layout' && fixture.state.url) {
    fixture.state.visible = Boolean(request.visible);
    if (fixture.complete && fixture.state.phase === 'loading') {
      fixture.state.phase = 'ready'; fixture.state.title = '本地网站 · 合成导航状态';
    }
  } else if (request.action === 'back' || request.action === 'forward') {
    fixture.index += request.action === 'back' ? -1 : 1; fixture.state.url = fixture.history[fixture.index];
    fixture.state.phase = 'ready';
  } else if (request.action === 'stop') { fixture.state.phase = 'stopped'; }
  else if (request.action === 'reload') { fixture.state.phase = 'loading'; fixture.state.notice = null; }
  fixture.state.canGoBack = fixture.index > 0; fixture.state.canGoForward = fixture.index < fixture.history.length - 1;
  return { ...fixture.state };
};
Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 }, __embeddedBrowserFixture: fixture });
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
