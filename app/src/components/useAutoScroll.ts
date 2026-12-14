import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ChatScrollFollower } from '../lib/chatScrollFollow';

/** 桌面与IDE共用跟随控制，用户查看历史、引用或编辑时暂停。 */
export function useAutoScroll(scrollRef: RefObject<HTMLDivElement | null>, contentRef: RefObject<HTMLDivElement | null>,
  followingRef: RefObject<boolean>, mountKey = '') {
  const [following, setFollowing] = useState(true);
  const controller = useRef<ChatScrollFollower | null>(null);
  useLayoutEffect(() => {
    const viewport = scrollRef.current, content = contentRef.current;
    if (!viewport || !content) return;
    setFollowing(true);
    controller.current = new ChatScrollFollower({ viewport, content, followingRef, onFollowingChange: setFollowing });
    return () => { controller.current?.dispose(); controller.current = null; };
  }, [scrollRef, contentRef, followingRef, mountKey]);
  return { following, scrollToLatest: () => controller.current?.scrollToLatest(), pauseFollowing: () => controller.current?.pauseFollowing() };
}
