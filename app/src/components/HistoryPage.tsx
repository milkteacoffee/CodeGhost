import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Session } from '../data/types';
import type { HistoryReference } from '../api/historyTypes';
import { loadHistoryPage, type HistoryPageItem } from '../api/historyStore';
import { pinViewedHistoryPage } from '../api/historyPaging';
import { abortable, createRequestDeadline } from '../api/requestDeadline';
import './history-page.css';

const HISTORY_PAGE_TIMEOUT_MS = 15_000;
const HISTORY_PREFETCH_MARGIN_PX = 80;

/** 每页一个紧凑入口；向上滚动时仅最近的未加载页自动读取，失败后由用户重试。 */
export function HistoryPage({ session, reference, onLoaded, scrollRef, autoLoad = false }: {
  session: Session; reference: HistoryReference; onLoaded: (items: HistoryPageItem[]) => void;
  scrollRef?: RefObject<HTMLDivElement | null>; autoLoad?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const element = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  const attempted = useRef(false);
  const alive = useRef(true);
  const load = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller; attempted.current = true;
    const deadline = createRequestDeadline(HISTORY_PAGE_TIMEOUT_MS, controller.signal,
      new Error('历史读取超过15秒，请重试；原记录保留'));
    setBusy(true); setError('');
    try {
      const items = await abortable(loadHistoryPage(session, reference, deadline.signal), deadline.signal);
      if (!alive.current || pending.current !== controller) return;
      onLoaded(items); pinViewedHistoryPage(reference);
    } catch (cause) {
      if (alive.current && !controller.signal.aborted) setError(String(cause));
    } finally {
      deadline.dispose();
      if (pending.current === controller) { pending.current = undefined; if (alive.current) setBusy(false); }
    }
  };
  const latestLoad = useRef(load); latestLoad.current = load;
  useEffect(() => {
    alive.current = true; attempted.current = false;
    return () => { alive.current = false; pending.current?.abort(); };
  }, [session.id, session.workspacePath, reference.page]);
  useEffect(() => {
    const root = scrollRef?.current, target = element.current;
    if (!autoLoad || !root || !target) return;
    let previousTop = root.scrollTop, upward = false, visible = false;
    const maybeLoad = () => { if (upward && visible && !attempted.current) void latestLoad.current(); };
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting); maybeLoad();
    }, { root, rootMargin: `${HISTORY_PREFETCH_MARGIN_PX}px 0px 0px` });
    observer?.observe(target);
    const scroll = () => {
      upward = root.scrollTop < previousTop; previousTop = root.scrollTop;
      if (!observer) {
        const bounds = target.getBoundingClientRect(), viewport = root.getBoundingClientRect();
        visible = bounds.bottom >= viewport.top - HISTORY_PREFETCH_MARGIN_PX && bounds.top <= viewport.bottom;
      }
      maybeLoad();
    };
    root.addEventListener('scroll', scroll, { passive: true });
    return () => { observer?.disconnect(); root.removeEventListener('scroll', scroll); };
  }, [autoLoad, scrollRef, session.id, session.workspacePath, reference.page]);
  return <div ref={element} className="chat-history-page" role="group" aria-label="较早历史页面" aria-busy={busy}>
    <button className="history-load-pill" type="button" disabled={busy}
      title={`载入第 ${reference.position + 1} 条起的较早记录（最多64条）`} onClick={() => void load()}
    >{busy ? <><svg className="history-load-spinner" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="18 8" /></svg>载入中…</> : '↑ 加载更早记录'}</button>
    {error && <p role="alert" title={error}>无法载入，请重试：{error}</p>}
  </div>;
}
