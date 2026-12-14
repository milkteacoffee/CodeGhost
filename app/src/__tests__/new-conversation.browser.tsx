import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import type { Session } from '../data/types';
import '../design.css';

const empty = new URL(location.href).searchParams.has('empty');
const sessions: Session[] = empty ? [] : [{ id: 'saved', title: '原项目历史', model: 'fixture', time: '12:00', status: 'done',
  badge: ['done', '完成'], meta: '合成测试', chips: [], files: [], workspacePath: 'D:/fixture/original', workspaceKind: 'project',
  messages: [{ t: 'user', text: '只属于原项目的合成历史' }, { t: 'agent', text: '保留原会话，不调用真实模型。' }] }];
await hydratePersistentKv();
saveProviderOverride('openai', { enabled: true, models: ['fixture-chat'], flagshipModel: 'fixture-chat' });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: sessions }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: true,
  model: '', providerId: 'openai', defaultWorkspacePath: '', themeMode: 'dark' }));
setAutoUpdateCheck(false);
await flushPersistentKv();

export function Controller() {
  const dispatch = useAppDispatch(); const snapshot = useAppSnapshot();
  useEffect(() => {
    if (!empty) dispatch({ type: 'SET', payload: { sessionId: 'saved' } });
    Object.assign(window, { __newConversation: { dispatch, snapshot } });
    return () => { Reflect.deleteProperty(window, '__newConversation'); };
  }, [dispatch, snapshot]);
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
