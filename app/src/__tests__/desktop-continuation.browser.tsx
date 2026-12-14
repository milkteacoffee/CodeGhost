import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import type { Session } from '../data/types';
import '../design.css';

await hydratePersistentKv();
const session: Session = { id: 'plugin-original', title: '来自插件的任务', model: 'fixture-chat', status: 'done',
  time: '', meta: '', badge: ['done', '已回复'], chips: [], files: [], workspacePath: 'D:/fixture/interaction-project',
  workspaceKind: 'project', messages: [{ t: 'user', text: 'PLUGIN_ORIGINAL_CONTEXT' }, { t: 'text', text: '保留插件原始结果' }] };
saveProviderOverride('openai', { enabled: true, models: ['fixture-chat'], flagshipModel: 'fixture-chat', protocol: 'openai', baseUrl: 'http://127.0.0.1:12345/v1' });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [session] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: true,
  model: 'fixture-chat', providerId: 'openai', themeMode: 'dark', exec: 'autoedit', thinking: false }));
persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ hooksEnabled: false, skillsEnabled: false,
  projectRulesEnabled: false, memoryRecallEnabled: false, autoVerifyAfterEdits: false, executionRoundBudget: 3 }));
setAutoUpdateCheck(false); await flushPersistentKv();
export function Controller() {
  const dispatch = useAppDispatch(), snapshot = useAppSnapshot();
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: session.id } });
    Object.assign(window, { __continuation: { dispatch, snapshot } }); }, [dispatch, snapshot]);
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
