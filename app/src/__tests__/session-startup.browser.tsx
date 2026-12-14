import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch, useAppSnapshot, useAppState } from '../store/store';
import { flushPersistentKv, persistenceIssues } from '../api/persistentKv';
import '../design.css';

export function Probe() {
  const state = useAppState();
  const read = useAppSnapshot();
  const dispatch = useAppDispatch();
  useEffect(() => { Object.assign(window, { __startup: { read, flush: flushPersistentKv, issues: persistenceIssues } }); }, [read]);
  return <main aria-label="合成工作台">
    <output>{state.sessions.work.map(session => session.id).join('|')}</output>
    <button onClick={() => dispatch({ type: 'CREATE_SESSION', payload: {
      id: 'created', title: '合成新对话', model: 'fixture', time: '', status: 'done', badge: ['done', '完成'],
      meta: '', chips: [], files: [], messages: [{ t: 'user', text: '只用于本地回归' }],
    } })}>创建合成会话</button>
  </main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><AppProvider><Probe /></AppProvider></StrictMode>);
