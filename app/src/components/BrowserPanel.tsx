import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { browserViewport, normalizeWebsiteAddress } from '../api/embeddedBrowser';
import { authorizeWebView } from '../api/webViewTool';
import { I } from './Icons';
import { useEmbeddedBrowser } from './useEmbeddedBrowser';

export function BrowserPanel({ active, sessionId }: { active: boolean; sessionId?: string }) {
  const { snapshot, host, error, busy, loading, act, readPage, available } = useEmbeddedBrowser(active);
  const [authorized, setAuthorized] = useState<string>();
  const sharing = !!sessionId && authorized === sessionId && active && available;
  if (authorized && !sharing) setAuthorized(undefined);
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState('');
  const editing = useRef(false);
  useLayoutEffect(() => {
    if (!sharing || !sessionId) return;
    return authorizeWebView(sessionId, {
      visible: () => !!host.current && browserViewport(host.current, true).visible,
      snapshot: readPage,
      navigate: (action, url) => {
        editing.current = false;
        setAddressError('');
        return act(action, url);
      },
    });
  }, [sharing, sessionId, host, act, readPage]);
  useEffect(() => { if (!editing.current) { setAddress(snapshot.url); } }, [snapshot.url]);
  const open = (event?: FormEvent) => {
    event?.preventDefault();
    try {
      const url = normalizeWebsiteAddress(address);
      editing.current = false; setAddress(url); setAddressError('');
      void act('navigate', url).then(opened => { if (!opened && !editing.current) { setAddress(snapshot.url); } });
    } catch (error) { setAddressError(error instanceof Error ? error.message : '网站地址无效。'); }
  };
  const phase = { idle: '尚未打开网页', creating: '正在创建隔离浏览器…', loading: '正在加载…',
    interactive: '网页已显示，部分资源仍在加载…',
    ready: '网页已加载', stopped: '已停止加载', error: '网页加载失败' }[snapshot.phase];
  return <section className="embedded-browser" aria-label="内置网站浏览器" hidden={!active}>
    <form className="browser-address" onSubmit={open}>
      <label className="sr-only" htmlFor="website-address">网站地址</label>
      <input id="website-address" value={address} placeholder="网址或 localhost:3000" autoComplete="off" spellCheck={false}
        onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }} onChange={event => setAddress(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') { editing.current = false; setAddress(snapshot.url); setAddressError(''); } }} />
      <button className="btn browser-go" type="submit" disabled={busy || !address.trim() || !available}>打开</button>
    </form>
    <div className="browser-toolbar" role="toolbar" aria-label="网页导航">
      <button className="icon-btn browser-back" aria-label="网页后退" title="后退" disabled={!snapshot.canGoBack || busy} onClick={() => void act('back')}><I name="i-chev-r" size={15} /></button>
      <button className="icon-btn" aria-label="网页前进" title="前进" disabled={!snapshot.canGoForward || busy} onClick={() => void act('forward')}><I name="i-chev-r" size={15} /></button>
      <button className="icon-btn" aria-label={loading ? '停止加载网页' : '刷新网页'} title={loading ? '停止' : '刷新'} disabled={!snapshot.url || busy}
        onClick={() => void act(loading ? 'stop' : 'reload')}><I name={loading ? 'i-x' : 'i-refresh'} size={14} /></button>
      <span className="browser-page-title" title={snapshot.title || snapshot.url}>{snapshot.title || '网站浏览器'}</span>
      <button className="icon-btn" aria-label="用系统浏览器打开网页" title="用系统浏览器打开" disabled={!snapshot.url || busy} onClick={() => void act('external', snapshot.url)}><I name="i-share" size={14} /></button>
      <button className="icon-btn" aria-label="关闭网页并清除浏览会话" title="关闭网页，清除本次浏览会话" disabled={!snapshot.url || busy} onClick={() => { setAuthorized(undefined); editing.current = false; setAddressError(''); void act('close'); }}><I name="i-x" size={14} /></button>
    </div>
    {(addressError || error) && <div className="browser-error" role="alert">{addressError || error}</div>}
    {snapshot.notice && <div className="browser-notice" role="status">{snapshot.notice}
      {snapshot.popupUrl && <button className="browser-inline-action" title={snapshot.popupUrl} disabled={busy} onClick={() => void act('navigate', snapshot.popupUrl!)}>在当前栏打开新链接</button>}
    </div>}
    {snapshot.phase !== 'idle' && <div className="browser-state" role="status" aria-live="polite"><span className={loading ? 'browser-loading-dot' : ''} />{phase}</div>}
    <div className="browser-viewport" ref={host} aria-label="网站显示区域">
      {snapshot.phase === 'idle' && <div className="browser-empty"><I name="i-globe" size={30} /><b>网页与本地预览</b>
        <p>{available ? '输入地址，按 Enter 打开' : '内置浏览器仅在 Windows 桌面版可用。'}</p></div>}
      {snapshot.phase === 'creating' && <div className="browser-empty">正在启动系统 WebView2…</div>}
    </div>
    <div className="browser-access">
      <button type="button" className="browser-vision" aria-pressed={sharing} disabled={!sessionId || !available}
        title={sharing ? '停止本次对话的网页视觉检索' : !sessionId ? '请先打开对话' : '允许本次对话的视觉模型打开网页、通过必应搜索、翻页并接收网页截图'}
        onClick={() => setAuthorized(sharing ? undefined : sessionId)}><I name="i-eye" size={14} />{sharing ? '停止视觉检索' : '视觉检索'}</button>
      <details className="browser-privacy"><summary title="浏览会话、文件和下载权限说明"><I name="i-globe" size={12} />独立浏览会话<I name="i-info" size={12} /></summary>
      <p>开启视觉检索后，当前对话的视觉模型可接收网页截图，包括可见的登录信息。切换对话或离开面板即停止。关闭网页清除登录状态。</p>
    </details>
    </div>
  </section>;
}
