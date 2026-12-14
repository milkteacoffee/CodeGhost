import type { ReactNode } from 'react';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { ResponseMarkdown } from '../components/ResponseMarkdown';
import { AssistantContent } from '../components/AssistantContent';
import { assistantPresentation, assistantReplyInProcess } from '../lib/assistantPresentation';
import { turnActivity } from './turnActivity';
import type { Turn } from './protocol';

/** 插件只适配已有事件，思考、工具、状态及折叠规则完全使用PC过程组件。 */
export function TurnProcess({ turn, running, detailActions }: { turn: Turn; running: boolean; detailActions?: ReactNode }) {
  const activity = turnActivity(turn, running);
  const content = assistantPresentation(turn.reply, turn.thinking, !activity.ended);
  const commentary = content.body && assistantReplyInProcess(!activity.ended, turn.phase);
  const details = Boolean(commentary || turn.notices?.length || detailActions);
  if (activity.ended && !turn.tools.length && !content.thinking && !details && turn.phase !== 'error') return null;
  return <DevelopmentActivity activity={activity} embedded thinking={content.thinking}
    thinkingLive={!activity.ended && (turn.phase === 'thinking' || content.pending)} tailOwned disclosureKey={turn.identity}>
    {details ? <>
      {commentary && <div className="development-commentary" aria-label="模型进展"><div className="development-commentary-content"><AssistantContent text={content.body} hideThinking /></div></div>}
      {!!turn.notices?.length && <details className="collapsible-details development-notices"><summary>过程记录 · {turn.notices.length}</summary>
        {turn.notices.map((notice, index) => <ResponseMarkdown key={index} text={notice} />)}</details>}
      {detailActions}
    </> : undefined}
  </DevelopmentActivity>;
}
