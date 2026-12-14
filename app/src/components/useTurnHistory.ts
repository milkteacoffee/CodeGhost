import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Message, Session } from '../data/types';
import type { HistoryReference } from '../api/historyTypes';
import { loadHistoryPage, mergeHistoryPage, type HistoryPageItem } from '../api/historyStore';
import { historyContinuation, HISTORY_VIEW_CHARACTER_LIMIT, HISTORY_VIEW_PAGE_LIMIT, type HistoryContinuation } from '../api/historyPaging';

export interface TurnHistoryOptions { session: Session; revision?: string; paused?: boolean }
export interface TurnHistorySnapshot {
  messages: Message[];
  loading: boolean;
  error?: string;
  continuation?: HistoryContinuation;
}

const viewIdentity = ({ session, revision, paused }: TurnHistoryOptions) =>
  JSON.stringify([session.id, session.workspacePath ?? '', revision ?? null, Boolean(paused)]);
const sameMessages = (left: Message[], right: Message[]) => left === right
  || left.length === right.length && left.every((message, index) => message === right[index]);
const sameSnapshot = (left: TurnHistorySnapshot, right: TurnHistorySnapshot) => sameMessages(left.messages, right.messages)
  && left.loading === right.loading && left.error === right.error
  && JSON.stringify(left.continuation) === JSON.stringify(right.continuation);
const initialSnapshot = ({ session }: TurnHistoryOptions): TurnHistorySnapshot => ({ messages: session.messages, loading: false,
  continuation: historyContinuation(session.messages) });

/** 纯展示副本：绝不调用 setSession、持久化、记忆恢复或模型回灌。 */
export function createTurnHistoryView(initial: TurnHistoryOptions, loadPage: typeof loadHistoryPage = loadHistoryPage) {
  let options = initial;
  let pages: Array<{ reference: HistoryReference; items: HistoryPageItem[] }> = [];
  let controller: AbortController | undefined;
  let generation = 0;
  let before = initial.session.messages.length;
  const listeners = new Set<() => void>();
  let disposed = false;
  let snapshot = initialSnapshot(initial);
  const publish = (next: TurnHistorySnapshot) => {
    if (disposed || sameSnapshot(snapshot, next)) return;
    snapshot = next; listeners.forEach(listener => listener());
  };
  const sourcesChanged = (next: TurnHistoryOptions) => pages.some(page =>
    JSON.stringify(next.session.messages[page.reference.position]?.historyRef) !== JSON.stringify(page.reference));
  const render = (next = options): Message[] => pages.reduce((messages, page) =>
    mergeHistoryPage({ ...next.session, messages }, page.reference, page.items), next.session.messages);
  // render阶段只读投影：相同身份的stream删改/追加也以当前索引为准，不返回上一commit正文。
  const project = (next: TurnHistoryOptions): TurnHistorySnapshot => {
    if (disposed || viewIdentity(options) !== viewIdentity(next) || sourcesChanged(next)) return initialSnapshot(next);
    try {
      const messages = render(next);
      const result = { ...snapshot, messages, continuation: historyContinuation(messages, before) };
      return sameSnapshot(snapshot, result) ? snapshot : result;
    } catch { return initialSnapshot(next); }
  };
  const reset = () => {
    generation++; controller?.abort(); controller = undefined; pages = []; before = options.session.messages.length;
    publish({ messages: options.session.messages, loading: false, continuation: historyContinuation(options.session.messages) });
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => snapshot,
    project,
    update(next: TurnHistoryOptions) {
      const previous = options;
      const changed = viewIdentity(previous) !== viewIdentity(next) || sourcesChanged(next);
      options = next;
      if (changed) { reset(); return; }
      if (!sameMessages(previous.session.messages, next.session.messages)) publish(project(next));
    },
    reset,
    activate() {
      if (!disposed) return;
      disposed = false;
      reset();
    },
    dispose() { disposed = true; generation++; controller?.abort(); controller = undefined; pages = []; },
    async loadMore(reference?: HistoryReference): Promise<void> {
      if (disposed || options.paused || snapshot.loading) return;
      const ref = reference ?? snapshot.continuation?.reference;
      if (!ref) return;
      const source = options.session.messages[ref.position]?.historyRef;
      if (!source || JSON.stringify(source) !== JSON.stringify(ref) || ref.sessionId !== options.session.id) {
        publish({ ...snapshot, error: '历史来源已变化，请重新打开会话' }); return;
      }
      const expected = ++generation;
      controller?.abort(); controller = new AbortController();
      const signal = controller.signal;
      const session = options.session;
      publish({ ...snapshot, loading: true, error: undefined });
      try {
        const items = await loadPage(session, ref, signal);
        signal.throwIfAborted();
        if (expected !== generation || options.paused) return;
        if (options.session.id !== session.id || (options.session.workspacePath ?? '') !== (session.workspacePath ?? '')
          || JSON.stringify(options.session.messages[ref.position]?.historyRef) !== JSON.stringify(ref)) {
          throw new Error('历史来源已变化，请重新打开会话');
        }
        if (JSON.stringify(items).length > HISTORY_VIEW_CHARACTER_LIMIT) {
          throw new Error('该历史页超过展示预算，未载入正文；请用历史来源按片查看或从桌面版导出');
        }
        pages = [...pages.filter(page => page.reference.page !== ref.page), { reference: ref, items }].slice(-HISTORY_VIEW_PAGE_LIMIT);
        while (pages.length > 1 && JSON.stringify(pages.flatMap(page => page.items)).length > HISTORY_VIEW_CHARACTER_LIMIT) pages.shift();
        const messages = render();
        before = ref.position - ref.index;
        publish({ messages, loading: false, continuation: historyContinuation(messages, before) });
      } catch (error) {
        if (expected !== generation || signal.aborted) return;
        publish({ ...snapshot, loading: false, error: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}

export function useTurnHistory({ session, revision, paused }: TurnHistoryOptions) {
  const options = { session, revision, paused };
  const identity = viewIdentity(options);
  const [binding, setBinding] = useState(() => ({ identity, view: createTurnHistoryView(options) }));
  let current = binding;
  if (binding.identity !== identity) {
    // 只调整本组件的绑定；新view没有副作用，旧view留到commit清理，放弃render不会误取消当前请求。
    current = { identity, view: createTurnHistoryView(options) };
    setBinding(current);
  }
  const { view } = current;
  useLayoutEffect(() => { view.activate(); return () => view.dispose(); }, [view]);
  // 提交阶段才推进外部store；等价空消息与等价snapshot不会通知订阅者。
  useLayoutEffect(() => { view.update({ session, revision, paused }); }, [view, session, revision, paused]);
  useSyncExternalStore(view.subscribe, view.getSnapshot, view.getSnapshot);
  const snapshot = view.project(options);
  return { ...snapshot, loadMore: view.loadMore, reset: view.reset };
}
