interface ChatScrollFollowOptions {
  viewport: HTMLElement;
  content: HTMLElement;
  followingRef: { current: boolean };
  onFollowingChange: (following: boolean) => void;
}

export const CHAT_SCROLL_LATEST_EVENT = 'codeghost:chat-follow-latest';

const BOTTOM_TOLERANCE = 50;
const POSITION_TOLERANCE = 2;
const SCROLLBAR_HIT_AREA = 16;
const HISTORY_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

export class ChatScrollFollower {
  private frame: number | undefined;
  private scrollbarDragging = false;
  private disposed = false;
  private following = true;
  private lastTop = 0;
  private lastTarget = -1;
  private interrupting = false;
  private resize: ResizeObserver;
  private options: ChatScrollFollowOptions;

  constructor(options: ChatScrollFollowOptions) {
    this.options = options;
    const { viewport, content } = options;
    this.lastTop = viewport.scrollTop;
    viewport.addEventListener('scroll', this.handleScroll, { passive: true });
    viewport.addEventListener('wheel', this.handleWheel, { passive: true });
    viewport.addEventListener('keydown', this.handleKeyDown);
    content.addEventListener('focusin', this.handleEditingFocus);
    viewport.addEventListener('pointerdown', this.handlePointerDown, { passive: true });
    window.addEventListener('pointerup', this.handlePointerEnd);
    window.addEventListener('pointercancel', this.handlePointerEnd);
    window.addEventListener('blur', this.handlePointerEnd);
    window.addEventListener('focus', this.handleReturn);
    document.addEventListener('visibilitychange', this.handleReturn);
    this.resize = new ResizeObserver(this.handleLayout);
    this.resize.observe(content);
    this.resize.observe(viewport);
    this.scrollToLatest();
  }

  private distance = () => {
    const { viewport } = this.options;
    return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  };

  /** 隐藏页面的滚动归零属于布局变化，不是用户回看历史。 */
  private visible = () => !document.hidden && this.options.viewport.clientHeight > 0;

  private handleLayout = () => {
    if (!this.visible()) return;
    this.lastTarget = -1;
    this.schedule();
  };

  private handleReturn = () => {
    if (!this.disposed && this.visible() && this.options.followingRef.current) this.scrollToLatest();
  };

  private setFollowing(following: boolean) {
    this.options.followingRef.current = following;
    if (this.following !== following) {
      this.following = following;
      this.options.onFollowingChange(following);
      if (!following) {
        const { viewport } = this.options;
        this.interrupting = true;
        try { viewport.scrollTo({ top: viewport.scrollTop, behavior: 'instant' }); }
        finally { this.interrupting = false; }
        this.lastTarget = -1;
      }
    }
  }

  private schedule = () => {
    if (this.disposed || !this.visible() || !this.options.followingRef.current || this.frame !== undefined) {
      return;
    }
    this.frame = window.requestAnimationFrame(() => {
      this.frame = undefined;
      if (!this.disposed && this.visible() && this.options.followingRef.current && this.distance() > POSITION_TOLERANCE) {
        const { viewport } = this.options;
        const target = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        if (this.lastTarget !== target) {
          this.lastTarget = target;
          const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
          viewport.scrollTo({ top: viewport.scrollHeight, behavior: reduced ? 'instant' : 'smooth' });
        }
      }
    });
  };

  private nestedScrollConsumes(target: EventTarget | null) {
    let element = target instanceof Element ? target : null;
    while (element && element !== this.options.viewport) {
      const overflow = window.getComputedStyle(element).overflowY;
      if (/(auto|scroll)/.test(overflow) && element.scrollTop > POSITION_TOLERANCE
        && element.scrollHeight > element.clientHeight) {
        return true;
      }
      element = element.parentElement;
    }
    return false;
  }

  private handleScroll = () => {
    if (this.interrupting || !this.visible()) return;
    const bottom = this.distance() <= BOTTOM_TOLERANCE;
    const currentTop = this.options.viewport.scrollTop;
    if ((this.scrollbarDragging || currentTop < this.lastTop - POSITION_TOLERANCE) && !bottom) {
      this.setFollowing(false);
    } else if (bottom) {
      this.setFollowing(true);
    }
    this.lastTop = currentTop;
    if (bottom) this.schedule();
  };

  private handleEditingFocus = (event: FocusEvent) => {
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) {
      this.setFollowing(false);
    }
  };

  private handleWheel = (event: WheelEvent) => {
    const { viewport } = this.options;
    if (!event.ctrlKey && event.deltaY < 0 && !this.nestedScrollConsumes(event.target)
      && viewport.scrollHeight > viewport.clientHeight + BOTTOM_TOLERANCE) {
      this.setFollowing(false);
    }
  };

  private handleKeyDown = (event: KeyboardEvent) => {
    const target = event.target;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey
      || target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')
      || this.nestedScrollConsumes(target)) {
      return;
    }
    if (HISTORY_KEYS.has(event.key) || event.key === ' ' && event.shiftKey) {
      this.setFollowing(false);
    } else if (event.key === 'End') {
      this.scrollToLatest();
    }
  };

  private handlePointerDown = (event: PointerEvent) => {
    const { viewport } = this.options;
    const bounds = viewport.getBoundingClientRect();
    const scrollbarWidth = Math.max(SCROLLBAR_HIT_AREA, bounds.width - viewport.clientWidth);
    this.scrollbarDragging = event.button === 0 && event.target === viewport
      && (event.clientX >= bounds.right - scrollbarWidth || event.clientX <= bounds.left + scrollbarWidth);
  };

  private handlePointerEnd = () => {
    if (this.scrollbarDragging) {
      this.handleScroll();
      this.scrollbarDragging = false;
    }
  };

  scrollToLatest = () => {
    if (!this.disposed) {
      this.lastTarget = -1;
      this.setFollowing(true);
      if (!this.visible()) return;
      // 主动定位必须立即完成，避免长历史的平滑滚动途中仍停在旧轮次。
      const { viewport } = this.options;
      this.interrupting = true;
      try { viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'instant' }); }
      finally { this.interrupting = false; }
      this.lastTop = viewport.scrollTop;
      this.options.viewport.dispatchEvent(new Event(CHAT_SCROLL_LATEST_EVENT));
      this.schedule();
    }
  };

  /** 用户主动定位历史后暂停跟随，后续流式更新不能抢回阅读位置。 */
  pauseFollowing = () => { this.setFollowing(false); };

  dispose() {
    this.disposed = true;
    const { viewport } = this.options;
    this.resize.disconnect();
    if (this.frame !== undefined) {
      window.cancelAnimationFrame(this.frame);
    }
    viewport.removeEventListener('scroll', this.handleScroll);
    viewport.removeEventListener('wheel', this.handleWheel);
    viewport.removeEventListener('keydown', this.handleKeyDown);
    this.options.content.removeEventListener('focusin', this.handleEditingFocus);
    viewport.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointerup', this.handlePointerEnd);
    window.removeEventListener('pointercancel', this.handlePointerEnd);
    window.removeEventListener('blur', this.handlePointerEnd);
    window.removeEventListener('focus', this.handleReturn);
    document.removeEventListener('visibilitychange', this.handleReturn);
  }
}
