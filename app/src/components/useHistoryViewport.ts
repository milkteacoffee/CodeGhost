import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Message } from '../data/types';
import { captureHistoryAnchor, restoreHistoryAnchor, type ChatHistoryAnchor } from '../lib/chatHistoryViewport';

/** 在同一会话的分页替换提交后、绘制前保持原消息的屏幕位置。 */
export function useHistoryViewport(key: string, messages: Message[], scrollRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>) {
  const pending = useRef<{ key: string; anchor: ChatHistoryAnchor; message: Message } | undefined>(undefined);
  useLayoutEffect(() => {
    const snapshot = pending.current; pending.current = undefined;
    if (snapshot?.key === key && messages[snapshot.anchor.index] === snapshot.message && scrollRef.current && contentRef.current) {
      restoreHistoryAnchor(scrollRef.current, contentRef.current, snapshot.anchor);
    }
  }, [key, messages, scrollRef, contentRef]);
  return (next: Message[]) => {
    const anchor = scrollRef.current && contentRef.current ? captureHistoryAnchor(scrollRef.current, contentRef.current) : undefined;
    pending.current = anchor && next[anchor.index] ? { key, anchor, message: next[anchor.index] } : undefined;
  };
}
