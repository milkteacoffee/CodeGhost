import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { flushPersistentKv, hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import type { Session } from '../data/types';
import '../design.css';

await hydratePersistentKv();
setAutoUpdateCheck(false);
if (persistentStorage.getItem('codeghost.fixture.interrupted-seeded') !== 'true') {
  const sessions: Session[] = ['partial-main', 'partial-other'].map(id => ({
    id, title: id === 'partial-main' ? '中断回复验证' : '独立对照会话', model: 'fixture-model',
    time: '12:00', status: 'done', badge: ['done', '完成'], meta: '隔离合成验证', chips: [], files: [],
    workspacePath: `D:/fixture/${id}`, workspaceKind: 'project',
    messages: [{ t: 'user', text: `原始历史 ${id}` }],
  }));
  persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: sessions }));
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false,
    reviewCollapsed: true, model: 'fixture-model', providerId: 'openai', themeMode: 'dark', ctxMax: 200000 }));
  persistentStorage.setItem('codeghost.fixture.interrupted-seeded', 'true');
  saveProviderOverride('openai', { enabled: true, models: ['fixture-model'], flagshipModel: 'fixture-model' });
}
await flushPersistentKv();

export function Controller() {
  const dispatch = useAppDispatch();
  const snapshot = useAppSnapshot();
  useEffect(() => {
    dispatch({ type: 'SET', payload: { sessionId: 'partial-main', modelSelectionExplicit: true } });
    Object.assign(window, { __interruptedResponse: { dispatch, snapshot, flush: flushPersistentKv } });
    return () => { Reflect.deleteProperty(window, '__interruptedResponse'); };
  }, [dispatch, snapshot]);
  return null;
}

const host = document.createElement('div');
document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
