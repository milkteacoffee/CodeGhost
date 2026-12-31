import { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { browserViewport, type BrowserAction } from '../api/embeddedBrowser';
import { BrowserTabs } from '../api/browserTabs';
import { authorizeWebView, previewOrigin } from '../api/webViewTool';

const HEARTBEAT_MS = 500;

export function useEmbeddedBrowser(active: boolean, sessionId?: string) {
  const [browser] = useState(() => new BrowserTabs());
  const [, refresh] = useReducer(x => x + 1, 0);
  const host = useRef<HTMLDivElement>(null);
  const [permission, setPermission] = useState<{ session: string; local?: string }>();
  const { snapshot, busy, error, client, agent } = browser.selected;
  const available = client.available();
  const sharing = !!sessionId && permission?.session === sessionId && active && available;
  if (permission && !sharing) setPermission(undefined);
  const localOrigin = sharing ? permission?.local : undefined;
  const candidateOrigin = !agent && (snapshot.phase === 'interactive' || snapshot.phase === 'ready')
    ? previewOrigin(snapshot.url) : undefined;

  useLayoutEffect(() => {
    const unsubscribe = browser.subscribe(refresh);
    const element = host.current;
    if (!element) return unsubscribe;
    const update = () => { void browser.sync(); };
    const resize = new ResizeObserver(update);
    resize.observe(element);
    const mutations = new MutationObserver(update);
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['class', 'hidden', 'aria-modal', 'style'] });
    const timer = window.setInterval(update, HEARTBEAT_MS);
    window.addEventListener('resize', update);
    window.addEventListener('focus', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      unsubscribe();
      resize.disconnect();
      mutations.disconnect();
      window.clearInterval(timer);
      window.removeEventListener('resize', update);
      window.removeEventListener('focus', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [browser]);

  useLayoutEffect(() => {
    browser.layout(() => host.current ? browserViewport(host.current, active) : { visible: false });
  }, [browser, active]);

  useLayoutEffect(() => {
    if (!sharing || !sessionId) return;
    const revoke = authorizeWebView(sessionId, { ...browser.agentPanel, localOrigin });
    return () => { revoke(); browser.revoke(); };
  }, [browser, sharing, sessionId, localOrigin]);

  const toggleSharing = () => setPermission(sharing || !sessionId || !active || !available ? undefined : { session: sessionId });
  const toggleLocal = () => {
    if (sharing && sessionId) setPermission({ session: sessionId, local: localOrigin ? undefined : candidateOrigin });
  };
  const closeTab = useCallback((id: string) => {
    if (browser.items.length === 1) setPermission(undefined);
    browser.close(id);
  }, [browser]);
  const act = useCallback((action: BrowserAction, url?: string) => {
    if (action === 'close') { closeTab(browser.selected.id); return Promise.resolve(true); }
    if (action === 'navigate' && browser.selected.agent) { browser.addTab(url); return Promise.resolve(true); }
    return browser.act(action, url);
  }, [browser, closeTab]);
  const loading = ['creating', 'loading', 'interactive'].includes(snapshot.phase);
  return { snapshot, host, error: error || browser.layoutWarning, busy, loading, act, available, activeId: browser.selected.id,
    tabs: [...browser.items], addTab: browser.addTab, selectTab: browser.selectTab, closeTab, togglePin: browser.togglePin,
    moveTab: browser.moveTab, sharing, toggleSharing, localOrigin, canShareLocal: Boolean(candidateOrigin), toggleLocal };
}
