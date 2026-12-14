import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IconSprite } from '../components/Icons';
import { AIMessage, AssistantConclusion } from '../components/MessageList';
import { DevelopmentActivity } from '../components/DevelopmentActivity';
import { TurnStatus } from '../components/TurnStatus';
import { ResultTaskChanges } from '../components/ResultTaskChanges';
import { MessageActions } from '../components/MessageActions';
import { assistantPresentation, assistantReplyInProcess } from '../lib/assistantPresentation';
import { turnActivity } from '../ideWorkbench/turnActivity';
import { applyEvents, type Turn, type ExecutionEvent } from '../ideWorkbench/protocol';
import type { TaskChangesReport } from '../api/taskChanges';
import '../design.css';
const model = window as unknown as { __turnOutput: Record<string, unknown>; __review: { report: TaskChangesReport; calls: number; fail: boolean }; __copied?: string };
const loadReport = async () => { model.__review.calls++; if (model.__review.fail) { model.__review.fail = false; throw Error('合成读取失败'); } return structuredClone(model.__review.report); };

export function TurnOutputFixture() {
  const [turns, setTurns] = useState<Turn[]>([]), [running, setRunning] = useState(true), [theme, setTheme] = useState('dark');
  const [visible, setVisible] = useState(true);
  const turn = turns.at(-1);
  Object.assign(window, { __turnOutput: {
    events: (events: ExecutionEvent[]) => setTurns(previous => applyEvents(previous, events)), setRunning, visible: setVisible,
    theme: (value?: string) => setTheme(previous => {
      const next = value ?? (previous === 'dark' ? 'light' : 'dark'); document.documentElement.setAttribute('data-theme', next); return next;
    }),
  } });
  const activity = turn ? turnActivity(turn, running) : undefined;
  const content = turn ? assistantPresentation(turn.reply, turn.thinking, running) : undefined;
  return <div id="app" data-theme={theme} style={{ height: '100%', overflow: 'auto' }}><IconSprite />
    <main data-chat-preview-root style={{ width: '100%', maxWidth: 900, boxSizing: 'border-box', margin: '24px auto', padding: 16, position: 'relative' }}>
      {visible && turn && activity && <AIMessage live={running} tail={<TurnStatus activity={activity}
        result={turn.reply ? { t: turn.phase === 'error' ? 'error' : 'text', text: turn.reply,
          ...(turn.phase === 'attention' ? { partialResponse: true } : {}) } : undefined} />}>
        <DevelopmentActivity activity={activity} embedded tailOwned disclosureKey={turn.identity}
          thinking={content?.thinking} thinkingLive={running && turn.phase === 'thinking'} />
        {!assistantReplyInProcess(running, turn.phase) && <AssistantConclusion text={turn.reply} live={running} hideThinking>
          {!running && turn.checkpointRunId && <ResultTaskChanges workspacePath="D:/fixture/project" checkpointRunId={turn.checkpointRunId} revision={0} loadReport={loadReport} />}
          <MessageActions message={{ id: 'fixture-reply', t: 'text', text: turn.reply, live: running }} readOnly={false}
            onCopy={() => { model.__copied = turn.reply; }} onQuote={() => undefined} />
        </AssistantConclusion>}
      </AIMessage>}
    </main></div>;
}
const root = document.createElement('div'); root.style.cssText = 'flex:1;min-height:0;'; document.body.append(root); createRoot(root).render(<TurnOutputFixture />);
