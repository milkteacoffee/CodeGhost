import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch } from '../store/store';
import { hydratePersistentKv, persistentStorage, flushPersistentKv } from '../api/persistentKv';
import { saveProviderOverride } from '../api/providerConfigStore';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { ErrorBoundary } from '../components/ErrorBoundary';
import '../design.css';

await hydratePersistentKv();
saveProviderOverride('oneapi', { displayName: '合成批量读取', baseUrl: 'https://batch.example.test/v1', protocol: 'openai', models: ['fixture-chat'], flagshipModel: 'fixture-chat' });
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'batch-file-read', title: '批量阅读项目', model: 'fixture-chat', time: '2026-11-03', status: 'done', badge: ['done', '已完成'], meta: '独立合成验收', workspacePath: 'D:/fixture/interaction-project', files: [], chips: [], messages: [] }] }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'oneapi', model: 'fixture-chat', modelSelectionExplicit: true, sidebarCollapsed: false, reviewCollapsed: true, themeMode: 'dark' }));
setAutoUpdateCheck(false);
await flushPersistentKv();
export function Controller() {
  const dispatch = useAppDispatch();
  useEffect(() => { dispatch({ type: 'SET', payload: { sessionId: 'batch-file-read', workspacePath: 'D:/fixture/interaction-project' } }); }, [dispatch]);
  return null;
}
const host = document.createElement('div');
host.id = 'root';
document.body.append(host);
createRoot(host).render(<ErrorBoundary><AppProvider><Controller /><Shell /></AppProvider></ErrorBoundary>);
