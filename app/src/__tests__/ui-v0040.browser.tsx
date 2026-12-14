import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { hydratePersistentKv, flushPersistentKv, persistentStorage, persistentSetItem } from '../api/persistentKv';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { saveProviderOverride } from '../api/providerConfig';
import { getAgentSettings, saveAgentSettings, newUserSkill, newMcpServer } from '../api/agentSettings';
import '../design.css';
import '../globals.css';

await hydratePersistentKv();
const workspace = 'D:/fixture/visual-v0040';
saveProviderOverride('openai', { enabled: true, models: Array.from({ length: 40 }, (_, i) => 'fixture-model-' + i), flagshipModel: 'fixture-model-0' });
saveAgentSettings({ ...getAgentSettings(), skillsEnabled: true, userSkills: [{ ...newUserSkill(), name: '合成文档整理', description: '只整理指定的文档，保留来源和未确认项。', enabled: true }],
  mcpServers: [{ ...newMcpServer(), name: '合成 MCP 服务', transport: 'http', endpoint: 'https://mcp.example.invalid', autoConnect: false, enabled: false }] });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'visual', title: 'v0.0.4.0 界面验收', model: 'fixture-model-0',
  time: '14:00', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [], workspacePath: workspace,
  messages: [{ t: 'user', text: '整理项目文档，并核对资料来源。', time: '14:00' }, { t: 'agent', text: '已梳理文档入口。\n\n- 核对项目说明\n- 整理来源与未确认项\n\n当前页面使用独立的合成数据。' }] }] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'openai', model: 'fixture-model-0', sidebarCollapsed: false, reviewCollapsed: true, themeMode: 'dark', defaultWorkspacePath: workspace }));
setAutoUpdateCheck(false); await flushPersistentKv();
const fixture = { ready: false, dispatch: (_: unknown) => {}, settings: getAgentSettings, failStorage: async () => {} };
Object.assign(window, { visualV0040: fixture });
export function Controller() {
  const dispatch = useAppDispatch(); const state = useAppSnapshot();
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: 'visual', workspacePath: workspace } }); }, [dispatch]);
  useEffect(() => { fixture.ready = state().sessionId === 'visual'; fixture.dispatch = dispatch as typeof fixture.dispatch; }, [dispatch, state]);
  return null;
}
fixture.failStorage = async () => {
  const original = window.__TAURI_INTERNALS__!.invoke;
  const invoke = async (name: string, args?: Record<string, unknown>) => {
    if (name === 'persistent_kv_set' && args?.key === 'codeghost.ui-storage-fixture') throw Error('os error 112');
    return original(name, args);
  };
  window.__TAURI_INTERNALS__!.invoke = invoke;
  if (window.__TAURI__?.core) window.__TAURI__.core.invoke = invoke;
  persistentSetItem('codeghost.ui-storage-fixture', 'synthetic unsaved');
  await flushPersistentKv().catch(() => undefined);
};
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /></AppProvider>);
