import { useEffect, useState, type ReactNode } from 'react';
import { CircleHelp, CirclePause, CircleAlert, Loader2, Check, Clock3 } from 'lucide-react';
import type { RunActivity } from '../api/agentActivity';
import type { Message } from '../data/types';
import { turnStatus } from '../lib/turnStatus';
import './development-activity.css';

/** 只在流程仍活跃时保留时间线末节点，结束状态由结果与 Header 承载。 */
export function TurnStatus({ activity, result, live = false, children, pendingReply = false }: {
  activity?: RunActivity; result?: Message; live?: boolean; children?: ReactNode; pendingReply?: boolean;
}) {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const state = turnStatus(activity, result, live);
  if (!state?.live) return children ? <div className="assistant-turn-actions">{children}</div> : null;
  const waiting = state.phase === 'waiting', stopping = state.phase === 'stopping';
  const warning = ['attention', 'error'].includes(state.phase);
  const Icon = stopping || state.phase === 'stopped' ? CirclePause : waiting ? Clock3
    : warning ? CircleAlert : state.live ? Loader2 : state.phase === 'done' ? Check : CircleHelp;
  return <footer className="assistant-turn-tail development-active-node" data-phase={state.phase}
    data-live={state.live} data-visible={visible}>
    <span role="status" aria-live="polite" aria-atomic="true" className="turn-status-state">
      <Icon size={13} aria-hidden="true" className={'icon' + (state.live && !waiting && !stopping ? ' is-spinning' : '')} />
      <span className="turn-status-label">{pendingReply ? '正在等待模型处理您的选择…' : state.label}</span>
      {state.active > 0 && <span className="turn-status-count">活跃 {state.active}</span>}
    </span>
    {children}
  </footer>;
}
