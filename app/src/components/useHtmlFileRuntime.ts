import { useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { browserViewport } from '../api/embeddedBrowser';
import { prepareInteractiveDocument, type HtmlPreviewAssets } from '../api/htmlFilePreview';

export function useHtmlFileRuntime(host: RefObject<HTMLDivElement | null>, markup: string | undefined, path: string, loadText: HtmlPreviewAssets['loadText']) {
  const hasText = !!loadText;
  const read = useEffectEvent((...args: Parameters<NonNullable<typeof loadText>>) => loadText!(...args));
  const [running, setRunning] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = host.current;
    if (!running || !element || !markup) return;
    const owner = crypto.randomUUID();
    const controller = new AbortController();
    const { signal } = controller;
    const command = (request: Record<string, unknown>) =>
      invoke<'ready' | 'loading' | 'closed'>('html_file_preview', { owner, request });
    let started = false, pending = false, dirty = false;
    const fail = (reason: unknown) => {
      if (signal.aborted) return;
      setError(reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '交互预览不可用');
      setRunning(false);
    };
    const timeout = window.setTimeout(() => fail('交互预览启动超时，请用本机浏览器打开'), 20_000);
    const update = async () => {
      if (signal.aborted) return;
      // File tabs stay mounted when inactive. Do not keep hidden scripts alive.
      if (element.closest('[hidden]') || !element.getClientRects().length) {
        setRunning(false);
        return;
      }
      if (!started) return;
      if (pending) { dirty = true; return; }
      pending = true;
      try {
        const { bounds } = browserViewport(element, true);
        const phase = await command({ action: 'layout', bounds });
        if (phase === 'ready' && !signal.aborted) {
          window.clearTimeout(timeout);
          setReady(true);
        }
      } catch (reason) { fail(reason); }
      finally {
        pending = false;
        if (dirty) { dirty = false; void update(); }
      }
    };
    const resize = new ResizeObserver(update);
    resize.observe(element);
    const mutations = new MutationObserver(update);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'aria-modal'] });
    const timer = window.setInterval(update, 600);
    window.addEventListener('resize', update);
    document.addEventListener('visibilitychange', update);
    void prepareInteractiveDocument(markup, { path, loadText: hasText ? (...args) => read(...args) : undefined, signal }).then(async html => {
      if (signal.aborted) return;
      const { bounds } = browserViewport(element, true);
      if (!bounds) throw new Error('预览区域不可见，请调整窗口后重试');
      await command({ action: 'start', html, bounds });
      if (signal.aborted) { await command({ action: 'close' }); return; }
      started = true;
      void update();
    }).catch(fail);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      window.clearInterval(timer);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('visibilitychange', update);
      if (started) void command({ action: 'close' }).catch(() => undefined);
    };
  }, [running, markup, path, hasText, host]);
  return { running, ready, error, toggle: () => { setError(''); setReady(false); setRunning(value => !value); } };
}
