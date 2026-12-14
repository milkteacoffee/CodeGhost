import { captureOwnerStack, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistenceIssues, persistentStorage } from '../api/persistentKv';
import { legacyPromptHistoryKey, promptHistoryKey } from '../api/promptHistory';
import { usePromptHistory } from '../components/usePromptHistory';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { appUpdate } from '../api/appUpdate';
import { getAgentSettings, saveAgentSettings, newUserSkill, newMcpServer } from '../api/agentSettings';
import '../design.css';
import '../globals.css';

const consoleErrors: { message: string; owner: string | null }[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push({ message: args.map(String).join(' '), owner: captureOwnerStack() });
  originalConsoleError(...args);
};
Object.assign(window, { fullscreenSettingsConsoleErrors: consoleErrors });

const promptProbeWorkspace = 'D:/fixture/prompt-probe';
for (const workspace of ['', 'D:/fixture/interaction-project', 'D:/fixture/CodeGhost-desktop-long-project-name', promptProbeWorkspace]) {
  localStorage.setItem(legacyPromptHistoryKey(workspace), JSON.stringify(['合成旧输入历史保留']));
}
await hydratePersistentKv();
const skill = { ...newUserSkill(), id: 'fixture-guide', name: '合成文档助手', description: '按项目规则整理文档与检索来源', enabled: true };
const mcp = { ...newMcpServer(), id: 'fixture-mcp', name: '合成本地文档服务', enabled: false, autoConnect: false };
saveAgentSettings({ ...getAgentSettings(), autoVerifyAfterEdits: true, skillsEnabled: true,
  autoDiscoverSkills: true, userSkills: [skill], mcpServers: [mcp] });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'settings-visual', title: '设置界面验证', model: '',
  time: '14:00', status: 'done', badge: ['done', '已回复'], meta: '', chips: [], files: [], messages: [] }] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ sidebarCollapsed: false, reviewCollapsed: true, themeMode: 'dark' }));
setAutoUpdateCheck(false); await flushPersistentKv();
const fixture = { ready: false, dispatch: (_: unknown) => {}, settings: getAgentSettings, flush: flushPersistentKv,
  storage: persistentStorage, issues: persistenceIssues, promptKey: promptHistoryKey(promptProbeWorkspace), update: appUpdate,
  legacyPromptKey: legacyPromptHistoryKey('D:/fixture/update-recovery'), recoveryPromptKey: promptHistoryKey('D:/fixture/update-recovery'), remember: (_: string) => {} };
Object.assign(window, { fullscreenSettings: fixture });
export function Controller() {
  const dispatch = useAppDispatch(); const state = useAppSnapshot();
  const history = usePromptHistory(promptProbeWorkspace);
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: 'settings-visual' } }); }, [dispatch]);
  useEffect(() => { fixture.remember = history.remember; fixture.ready = state().sessionId === 'settings-visual'; fixture.dispatch = dispatch as typeof fixture.dispatch; }, [dispatch, state, history.remember]);
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
