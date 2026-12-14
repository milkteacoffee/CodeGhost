import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { flushPersistentKv, hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { saveProviderOverride } from '../api/providerConfigStore';
import { saveGenerationEndpoints } from '../api/generation/registry';
import { accountGenerationLedger } from '../api/generation/usageAccounting';
import { readUsageLedger } from '../api/usageLedger';
import { setAutoUpdateCheck } from '../api/clientConfig';
import { ErrorBoundary } from '../components/ErrorBoundary';
import '../design.css';

await hydratePersistentKv();
setAutoUpdateCheck(false);
saveProviderOverride('oneapi', { displayName: '合成桌面回归', baseUrl: 'https://reliability.example.test/v1', protocol: 'openai', enabled: true,
  models: ['fixture-chat', 'gpt-image-1'], flagshipModel: 'fixture-chat',
  pricing: { 'gpt-image-1': { currency: 'CNY', billingMode: 'tokens', inputPerMillion: 2, outputPerMillion: 6, cacheReadPerMillion: 0.2, multiplier: 2 } } });
saveGenerationEndpoints([{ id: 'fixture-image', providerId: 'oneapi', label: '合成图片接口', kind: 'image', shape: 'openai-images', enabled: true, verified: false,
  baseUrl: 'https://reliability.example.test/v1', models: ['gpt-image-1'] }]);
persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: Array.from({ length: 120 }, (_, index) => ({
  id: 'history-' + index, title: '合成历史会话 ' + index, model: 'fixture-chat', status: 'done', badge: ['done', '已完成'],
  chips: [], files: [], time: '12:00', meta: '合成性能历史', messages: Array.from({ length: 24 }, (_, number) => ({
    t: number % 2 ? 'agent' : 'user', text: '无真实项目和凭据的历史消息。'.repeat(20), time: '12:00',
  })),
})) }));
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'oneapi', model: 'fixture-chat', modelSelectionExplicit: true, sidebarCollapsed: false, reviewCollapsed: true, themeMode: 'dark' }));
await flushPersistentKv();
export function Controller() {
  const dispatch = useAppDispatch();
  const snapshot = useAppSnapshot();
  Object.assign(window, { __reliability: { dispatch, snapshot, flush: flushPersistentKv, ledger: readUsageLedger, account: accountGenerationLedger } });
  return null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<ErrorBoundary><AppProvider><Controller /><Shell /></AppProvider></ErrorBoundary>);
