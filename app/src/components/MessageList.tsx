import { useState, type ReactNode, type Ref } from 'react';
import { I } from './Icons';
import { AssistantContent } from './AssistantContent';
import { createHistoryMarkdownCache, HistoryMarkdownContext } from './historyMarkdownCache';

/** 双端结论保持相同正文容器；补充信息、文件审查和操作按此顺序放在children中。 */
export function AssistantConclusion({ text, live = false, hideThinking = false, before, children }: {
  text: string; live?: boolean; hideThinking?: boolean; before?: ReactNode; children?: ReactNode;
}) {
  return <div className="assistant-response assistant-conclusion">{before}<AssistantContent text={text} live={live} hideThinking={hideThinking} />{children}</div>;
}

export function MessageList({ ref, children }: { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  const [cache] = useState(createHistoryMarkdownCache);
  return <div ref={ref} className="chat-message-list mx-auto flex w-full min-w-0 max-w-[var(--chat-max)] shrink-0 flex-col gap-8">
    <HistoryMarkdownContext.Provider value={cache}>{children}</HistoryMarkdownContext.Provider>
  </div>;
}

export function AIMessage({ live = false, children, tail }: { live?: boolean; children: ReactNode; tail?: ReactNode }) {
  return <article className="msg-agent assistant-turn flex w-full min-w-0 flex-col gap-2 bg-transparent text-left"
    data-live={live} aria-label="CodeGhost 本轮回复">
    <header className="assistant-turn-heading flex items-center gap-2 text-xs font-medium text-muted">
      <I name="i-logo" size={20} />
      <span>CodeGhost</span>
      {live && <span className="assistant-progress" role="status">进行中</span>}
    </header>
    {children}
    {tail}
  </article>;
}
