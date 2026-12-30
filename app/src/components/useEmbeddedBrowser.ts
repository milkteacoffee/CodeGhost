import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { browserViewport, createEmbeddedBrowserClient, emptyBrowserSnapshot, type BrowserAction } from '../api/embeddedBrowser';

const HEARTBEAT_MS = 500;
const LOAD_TIMEOUT_MS = 30_000;

export function useEmbeddedBrowser(active: boolean) {
  const [client] = useState(() => createEmbeddedBrowserClient());
  const [snapshot, setSnapshot] = useState(emptyBrowserSnapshot);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const current = useRef({ mounted: true, active, opened: false, sequence: 0, locked: false });
  const schedule = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => { current.current.active = active; schedule.current?.(); }, [active]);
  useEffect(() => {
    const lifecycle = current.current;
    lifecycle.mounted = true;
    return () => {
      lifecycle.mounted = false; lifecycle.opened = false; lifecycle.sequence++;
      void client.send('close').catch(() => undefined);
    };
  }, [client]);
  useEffect(() => {
    const element = host.current;
    if (!element || !client.available()) { return; }
    let disposed = false;
    let pending = false;
    let dirty = false;
    const update = async () => {
      if (disposed || !current.current.opened || current.current.locked) { return; }
      if (pending) { dirty = true; return; }
      pending = true;
      const sequence = current.current.sequence;
      try {
        const result = await client.send('layout', browserViewport(element, current.current.active));
        if (!disposed && sequence === current.current.sequence) { setSnapshot(result); }
      } catch {
        if (!disposed && sequence === current.current.sequence) {
          current.current.opened = false;
          void client.send('layout', { visible: false }).catch(() => undefined);
          setError('无法同步浏览器区域，网页已暂停显示；请关闭后重新打开。');
        }
      } finally {
        pending = false;
        if (dirty && !disposed) { dirty = false; void update(); }
      }
    };
    const updateHandler = () => { void update(); };
    schedule.current = updateHandler;
    const resize = new ResizeObserver(() => { void update(); }); resize.observe(element);
    const mutations = new MutationObserver(() => { void update(); });
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-modal', 'style'] });
    const timer = window.setInterval(() => { void update(); }, HEARTBEAT_MS);
    window.addEventListener('resize', updateHandler);
    window.visualViewport?.addEventListener('resize', updateHandler);
    window.visualViewport?.addEventListener('scroll', updateHandler);
    document.addEventListener('visibilitychange', updateHandler);
    return () => {
      disposed = true; resize.disconnect(); mutations.disconnect(); window.clearInterval(timer);
      window.removeEventListener('resize', updateHandler);
      window.visualViewport?.removeEventListener('resize', updateHandler);
      window.visualViewport?.removeEventListener('scroll', updateHandler);
      document.removeEventListener('visibilitychange', updateHandler);
      schedule.current = undefined;
    };
  }, [client]);
  const act = useCallback(async (action: BrowserAction, url?: string) => {
    if (current.current.locked) { return false; }
    current.current.locked = true;
    const sequence = ++current.current.sequence;
    setBusy(true); setError('');
    if (action === 'navigate') { current.current.opened = true; }
    if (action === 'close') { current.current.opened = false; }
    try {
      const result = await client.send(action, { url });
      if (current.current.mounted && sequence === current.current.sequence) {
        if (action !== 'external') { setSnapshot(result); }
      }
      return true;
    } catch (failure) {
      if (current.current.mounted && sequence === current.current.sequence) {
        if (action !== 'external') {
          current.current.opened = false;
          void client.send('layout', { visible: false }).catch(() => undefined);
        }
        setError(failure instanceof Error ? failure.message : '浏览器操作失败，请重试。');
      }
      return false;
    } finally {
      current.current.locked = false;
      if (current.current.mounted && sequence === current.current.sequence) {
        setBusy(false); schedule.current?.();
      }
    }
  }, [client]);
  const waitingForDocument = snapshot.phase === 'creating' || snapshot.phase === 'loading';
  const loading = waitingForDocument || snapshot.phase === 'interactive';
  useEffect(() => {
    if (!waitingForDocument) { return; }
    const timer = window.setTimeout(() => {
      void act('stop').then(() => {
        if (current.current.mounted) { setError('网页加载超过 30 秒，已停止等待。可刷新重试，或用外部浏览器打开。'); }
      });
    }, LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [act, waitingForDocument, snapshot.url]);
  const readPage = useCallback(() => client.send('snapshot'), [client]);
  return { snapshot, host, error, busy, loading, act, readPage, available: client.available() };
}
