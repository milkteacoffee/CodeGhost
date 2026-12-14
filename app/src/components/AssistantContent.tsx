import { memo, useMemo } from 'react';
import { splitThinkingContent } from '../lib/thinkingContent';
import { ReasoningDetails } from './ReasoningMarkdown';
import { ModelMarkdown } from './ModelMarkdown';

/** 仅处理模型的可见内容；用户消息/成果原文继续使用原Markdown渲染器。 */
export const AssistantContent = memo(function AssistantContent({ text, live = false, hideThinking = false }: { text: string; live?: boolean; hideThinking?: boolean }) {
  const content = useMemo(() => splitThinkingContent(text, live), [text, live]);
  return <>{content.segments.map((segment, index) => segment.kind === 'thinking'
    ? hideThinking ? null : <ReasoningDetails key={index} text={segment.text} live={live && content.pending && index === content.segments.length - 1} />
    : <ModelMarkdown key={index} text={segment.text} live={live} />)}</>;
});
