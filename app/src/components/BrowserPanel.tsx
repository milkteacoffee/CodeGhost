import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react';
import { listen } from '@tauri-apps/api/event';
import { ArrowLeft, ArrowRight, ArrowUpRight, Bot, ExternalLink, Pin, PinOff } from 'lucide-react';
import { MAX_TABS } from '../api/browserTabs';
import { browserViewport, normalizeWebsiteAddress } from '../api/embeddedBrowser';
import { BrowserTabs } from './BrowserTabs';
import { I } from './Icons';
import { useEmbeddedBrowser } from './useEmbeddedBrowser';

interface Shortcut { owner: string; action: 'new' | 'close' | 'next' | 'previous' | 'address' }
const PHASES = { idle: '尚未打开网页', creating: '正在创建隔离浏览器…', loading: '正在加载…',
  interactive: '网页已显示，部分资源仍在加载…', ready: '网页已加载', stopped: '已停止加载', error: '网页加载失败' };

export function BrowserPanel({ active, sessionId }: { active: boolean; sessionId?: string }) {
  const browser = useEmbeddedBrowser(active, sessionId);
  const { snapshot, host, error, busy, loading, act, available, tabs, activeId, selectTab, addTab,
    closeTab, togglePin, sharing, toggleSharing, localOrigin, canShareLocal, toggleLocal } = browser;
  const index = tabs.findIndex(tab => tab.id === activeId);
  const tab = tabs[index];
  const pinLabel = tab.pinned ? '取消固定标签页' : '固定标签页';
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ id: string; value: string; error?: string }>();
  const editing = draft?.id === activeId ? draft : undefined;
  const address = editing?.value ?? snapshot.url;
  const focusAddress = () => { input.current?.focus(); input.current?.select(); };
  const focusTab = () => input.current?.closest('.embedded-browser')
    ?.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]')?.focus();
  const create = () => {
    if (tabs.length >= MAX_TABS) return;
    addTab();
    requestAnimationFrame(focusAddress);
  };
  const close = (id: string) => {
    if (tabs.find(item => item.id === id)?.pinned) return;
    closeTab(id);
    if (draft?.id === id) setDraft(undefined);
    requestAnimationFrame(focusTab);
  };
  const shortcut = (action: Shortcut['action']) => {
    switch (action) {
      case 'address': focusAddress(); break;
      case 'new': create(); break;
      case 'close': close(activeId); break;
      case 'previous':
      case 'next':
        selectTab(tabs[(index + (action === 'next' ? 1 : -1) + tabs.length) % tabs.length].id);
        requestAnimationFrame(focusTab);
        break;
    }
  };
  const onNative = useEffectEvent(({ owner, action }: Shortcut) => {
    if (active && owner === snapshot.owner && snapshot.visible && host.current && browserViewport(host.current, true).visible) {
      shortcut(action);
    }
  });
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!active || !event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.defaultPrevented
      || !(event.target instanceof Element) || !event.target.closest('.embedded-browser, #right-browser-tab')) return;
    const key = event.key.toLowerCase();
    const action = key === 'tab' ? (event.shiftKey ? 'previous' : 'next') : event.shiftKey ? undefined
      : key === 'w' ? 'close' : key === 't' ? 'new' : key === 'l' ? 'address' : undefined;
    if (!action) return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) shortcut(action);
  });
  useEffect(() => {
    if (!active || !available) return;
    let disposed = false;
    const key = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', key, true);
    // 原生网页内的按键不会冒泡到工作台。只接受当前可见标签发出的指令。
    const listener = listen<Shortcut>('embedded-browser-shortcut', event => {
      if (!disposed) onNative(event.payload);
    }).catch(() => undefined);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', key, true);
      void listener.then(remove => remove?.()).catch(() => undefined);
    };
  }, [active, available]);

  const open = (event: FormEvent) => {
    event.preventDefault();
    try {
      const url = normalizeWebsiteAddress(address);
      setDraft(undefined);
      if (tab.agent) addTab(url);
      else void act('navigate', url);
    } catch (failure) {
      setDraft({ id: activeId, value: address, error: failure instanceof Error ? failure.message : '网站地址无效。' });
    }
  };
  const navigate = (action: 'forward' | 'back' | 'stop' | 'reload') => {
    setDraft(undefined);
    void act(action);
  };
  return <section className="embedded-browser" aria-label="内置网站浏览器" hidden={!active}>
    <BrowserTabs tabs={tabs} activeId={activeId} available={available} selectTab={selectTab}
      moveTab={browser.moveTab} onNew={create} onClose={close} />
    <div id="browser-current-page" role="tabpanel" aria-labelledby={'browser-tab-' + activeId} className="browser-current">
      <div className="browser-tools">
        <div className="browser-toolbar" role="toolbar" aria-label="网页导航">
          <button className="icon-btn" aria-label="网页后退" title="后退" disabled={tab.agent || !snapshot.canGoBack || busy}
            onClick={() => navigate('back')}><ArrowLeft size={15} /></button>
          <button className="icon-btn" aria-label="网页前进" title="前进" disabled={tab.agent || !snapshot.canGoForward || busy}
            onClick={() => navigate('forward')}><ArrowRight size={15} /></button>
          <button className="icon-btn" aria-label={loading ? '停止加载网页' : '刷新网页'} title={loading ? '停止' : '刷新'}
            disabled={tab.agent || !snapshot.url || busy} onClick={() => navigate(loading ? 'stop' : 'reload')}>
            <I name={loading ? 'i-x' : 'i-refresh'} size={14} /></button>
        </div>
        <form className="browser-address" onSubmit={open}>
          <label className="sr-only" htmlFor="website-address">网站地址</label>
          <input id="website-address" ref={input} value={address} placeholder="网址或 localhost:3000" autoComplete="off"
            spellCheck={false} aria-keyshortcuts="Control+l" onChange={event => setDraft({ id: activeId, value: event.target.value })}
            onKeyDown={event => { if (event.key === 'Escape') setDraft(undefined); }} />
          <button className="icon-btn browser-go" aria-label="打开" type="submit"
            title={tab.agent ? '在个人标签页中打开' : '打开 (Enter)'}
            disabled={busy || !address.trim() || !available || (tab.agent && tabs.length >= MAX_TABS)}>
            <ArrowUpRight size={15} /></button>
        </form>
        <div className="browser-toolbar browser-view-actions">
          {!tab.agent && <button className="icon-btn" aria-label={pinLabel} title={pinLabel} aria-pressed={tab.pinned}
            disabled={!available} onClick={() => togglePin(activeId)}>
            {tab.pinned ? <PinOff size={14} /> : <Pin size={14} />}</button>}
          <button className="icon-btn" aria-label="用系统浏览器打开网页" title="用系统浏览器打开"
            disabled={!snapshot.url || busy} onClick={() => void act('external', snapshot.url)}><ExternalLink size={14} /></button>
        </div>
      </div>
      {(editing?.error || error) && <div className="browser-error" role="alert">{editing?.error || error}</div>}
      {snapshot.notice && <div className="browser-notice" role="status">{snapshot.notice}
        {snapshot.popupUrl && <button className="browser-inline-action" title={snapshot.popupUrl} disabled={tabs.length >= MAX_TABS}
          onClick={() => addTab(snapshot.popupUrl!)}>在新标签页打开</button>}
      </div>}
      {tab.agent && <div className="browser-agent-note"><Bot size={14} />Agent 可读取此页截图，请勿输入隐私信息</div>}
      {snapshot.phase !== 'idle' && <div className={['ready', 'loading', 'interactive', 'creating'].includes(snapshot.phase)
        ? 'sr-only' : 'browser-state'} role="status" aria-live="polite">{PHASES[snapshot.phase]}</div>}
      <div className="browser-viewport" ref={host} aria-label="网站显示区域">
        {snapshot.phase === 'idle' && <div className="browser-empty"><I name="i-globe" size={30} /><b>网页与本地预览</b>
          <p>{available ? '输入地址，按 Enter 打开' : '内置浏览器仅在 Windows 桌面版可用。'}</p></div>}
        {snapshot.phase === 'creating' && <div className="browser-empty">正在启动系统 WebView2…</div>}
      </div>
    </div>
    <div className="browser-access">
      <button type="button" className="browser-vision" aria-pressed={sharing} disabled={!sessionId || !available}
        title={sharing ? '停止视觉检索并关闭所有 Agent 标签页' : !sessionId ? '请先打开对话' : '允许当前对话通过独立标签页检索公开网页并接收截图'}
        onClick={toggleSharing}><I name="i-eye" size={14} />{sharing ? '停止视觉检索' : '视觉检索'}</button>
      {sharing && (canShareLocal || localOrigin) && <button type="button" className="browser-vision" aria-pressed={!!localOrigin}
        title={localOrigin ? '撤销对 ' + localOrigin + ' 的验收权限' : '允许 Agent 在隔离标签中查看 ' + new URL(snapshot.url).origin + ' 下的网页并接收截图'}
        onClick={toggleLocal}><I name="i-desktop" size={14} />{localOrigin ? '停止验收' : '本地验收'}</button>}
      <details className="browser-privacy">
        <summary title="浏览会话与截图权限"><I name="i-info" size={14} />权限说明</summary>
        <p>普通标签页仅你可见。开启视觉检索后，当前对话可在独立的 Agent 标签页中查阅公开网页并接收截图。本地验收仅允许访问授权的本地站点。切换对话、离开预览或停止检索会关闭 Agent 标签页。</p>
      </details>
    </div>
  </section>;
}
