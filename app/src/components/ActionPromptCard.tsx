import { useRef, useState } from 'react';
import { CircleHelp, Check } from 'lucide-react';
import type { ActionPromptRecord } from '../api/actionPrompt';
import './action-prompt-card.css';

/** 内联提问与选择事实共用卡片，只有当前活跃回调可接受选择。 */
export function ActionPromptCard({ prompt, onChoose }: { prompt: ActionPromptRecord; onChoose?: (value: string) => boolean | void }) {
  const locked = useRef(false), [selected, setSelected] = useState<string>();
  const answer = prompt.selected ?? selected, disabled = prompt.status !== 'pending' || !onChoose || !!selected;
  if (answer || disabled) return <section className="cg-action-prompt is-resolved" aria-label="Agent提问记录" title={prompt.question}>
    {answer ? <Check size={13} /> : <CircleHelp size={13} />}<span>{answer ? '您已确认：' + (prompt.actions.find(action => action.value === answer)?.label ?? answer) : '提问已结束，未作选择'}</span>
  </section>;
  return <section className="cg-action-prompt" aria-label="Agent提问">
    <div className="cg-action-prompt-heading"><CircleHelp size={14} /><span>{answer ? '已确认' : disabled ? '提问已结束' : '需要您的选择'}</span></div>
    <p>{prompt.question}</p>
    <div className="cg-action-prompt-actions">{prompt.actions.map(action => <button type="button" key={action.value}
      className={action.variant} disabled={disabled} data-selected={answer === action.value}
      onClick={() => { if (locked.current || disabled) return; locked.current = true;
        if (onChoose?.(action.value) === false) { locked.current = false; return; } setSelected(action.value); }}>
      {answer === action.value && <Check size={12} />}{action.label}</button>)}</div>
  </section>;
}
