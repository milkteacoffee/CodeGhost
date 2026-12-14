import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistentStorage } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import { getAgentSettings, saveAgentSettings, newCustomAgent } from '../api/agentSettings';
import '../design.css';
import '../globals.css';

await hydratePersistentKv();
const workspace = 'D:/fixture/CodeGhost-desktop-long-project-name';
const model = 'synthetic-long-model-name-for-desktop-layout';
saveProviderOverride('openai', { enabled: true, models: [model], flagshipModel: model });
saveAgentSettings({ ...getAgentSettings(), customAgents: [{ ...newCustomAgent(), name: '合成文档助手', enabled: true }] });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'visual', title: '界面降噪验证', model,
  time: '14:00', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], workspaceKind: 'project', workspacePath: workspace,
  messages: [{ t: 'user', text: '整理项目文档，并核对资料来源。', time: '14:00' },
    { t: 'agent', text: '已整理文档入口，验证结果请在执行详情中查看。', runId: 'visual-run', verification: { status: 'failed' },
      artifacts: [{ id: 'check', kind: 'verification', title: '合成检查', status: 'failed' }] }] }] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'openai', model, sidebarCollapsed: false,
  reviewCollapsed: true, themeMode: 'dark', defaultWorkspacePath: workspace }));
setAutoUpdateCheck(false); await flushPersistentKv();
const fixture = { ready: false, dispatch: (_: unknown) => {} };
Object.assign(window, { composerNoise: fixture });
export function Controller() {
  const dispatch = useAppDispatch(); const state = useAppSnapshot();
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: 'visual', workspacePath: workspace } }); }, [dispatch]);
  useEffect(() => { fixture.ready = state().sessionId === 'visual'; fixture.dispatch = dispatch as typeof fixture.dispatch; }, [dispatch, state]);
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
