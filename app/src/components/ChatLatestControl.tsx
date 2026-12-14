import { useImperativeHandle, type Ref, type RefObject } from 'react';
import { useAutoScroll } from './useAutoScroll';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

export interface ChatLatestHandle { scrollToLatest: () => void; pauseFollowing: () => void }

export function ChatLatestControl({ ref, scrollRef, contentRef, followLatestRef, pending, sessionKey }: {
  ref: Ref<ChatLatestHandle>; scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  followLatestRef: RefObject<boolean>; pending: boolean; sessionKey: string;
}) {
  const { following, scrollToLatest, pauseFollowing } = useAutoScroll(scrollRef, contentRef, followLatestRef, sessionKey);
  useImperativeHandle(ref, () => ({ scrollToLatest, pauseFollowing }));
  if (following) { return null; }
  return <div className="chat-latest"><Tooltip label="回到最新消息"
    description={pending ? '有操作等待确认，点击查看并继续跟随输出。' : '继续跟随实时输出。'} placement="top">
    <button className="icon-btn" type="button" aria-label="回到最新消息"
      onClick={scrollToLatest}>
      <I name="i-chev-d" size={19} />
      {pending && <span className="chat-latest-pending" role="status" aria-label="有操作等待确认" />}
    </button>
  </Tooltip></div>;
}
