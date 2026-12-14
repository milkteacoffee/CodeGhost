import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { flushPersistentKv, hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import type { Session } from '../data/types';
import '../design.css';

await hydratePersistentKv();
setAutoUpdateCheck(false);
if (!persistentStorage.getItem('codeghost.fixture.pending-seeded')) {
  const session: Session = { id: 'queue-main', title: '任务队列与目标合成验证', model: 'fixture-model',
    time: '12:00', status: 'done', badge: ['done', '已完成'], meta: '不代表真实Provider验收',
    chips: [], files: [], workspacePath: 'D:/fixture/interaction-project', workspaceKind: 'project',
    messages: [{ t: 'user', text: 'OLD_CONTEXT_ANCHOR' }, { t: 'text', text: '合成历史回复' }],
    pendingTasks: Array.from({ length: 6 }, (_, index) => ({ id: 'task-' + index,
      text: '合成排队任务' + index, time: '12:00', workspacePath: 'D:/fixture/interaction-project',
      executionMode: 'fullauto', attachments: [], references: [], paused: false })),
  };
  persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [session] }));
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: true,
    providerId: 'qwen', model: 'fixture-model', modelSelectionExplicit: true, exec: 'fullauto',
    themeMode: 'dark', ctxMax: 200000 }));
  persistentStorage.setItem('codeghost.fixture.pending-seeded', 'true');
}
await flushPersistentKv();

export function Controller() {
  const dispatch = useAppDispatch();
  const snapshot = useAppSnapshot();
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mode: 'work', sessionId: 'queue-main' } });
    Object.assign(window, { __queue: { dispatch, snapshot, flush: flushPersistentKv } });
    return () => { Reflect.deleteProperty(window, '__queue'); };
  }, [dispatch, snapshot]);
  return null;
}
const host = document.createElement('div'); document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
