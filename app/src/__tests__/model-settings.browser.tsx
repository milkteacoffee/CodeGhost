import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Shell } from '../App';
import { FunctionHelp } from '../components/FunctionHelp';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { flushPersistentKv, hydratePersistentKv, persistentStorage } from '../api/persistentKv';
import { appUpdate, type AppUpdateSnapshot } from '../api/appUpdate';
import { setAutoUpdateCheck } from '../api/clientConfig';
import * as config from '../api/providerConfig';
import { getGenerationEndpoints, saveGenerationEndpoints } from '../api/generation/registry';
import { accountGenerationLedger } from '../api/generation/usageAccounting';
import { readUsageLedger, recordUsage } from '../api/usageLedger';
import { streamChatDetailed } from '../api/chat';
import '../design.css';
import { GenerationSettings } from '../components/GenerationSettings';
import { ModelGenerationSettings } from '../components/ModelGenerationSettings';
import { ModelPricingSettings } from '../components/ModelPricingSettings';
import { ContextWindowInput } from '../components/ContextWindowInput';
import type { ModelGenerationDraft } from '../api/modelGenerationConfig';
import type { PricingDraft } from '../api/modelPricing';

await hydratePersistentKv();
setAutoUpdateCheck(false);
let fixtureUpdate = appUpdate.getSnapshot();
const updateSubscribers = new Set<() => void>();
Object.assign(appUpdate, { getSnapshot: () => fixtureUpdate, subscribe: (listener: () => void) => {
  updateSubscribers.add(listener); return () => updateSubscribers.delete(listener);
} });
const showUpdate = (change: Partial<AppUpdateSnapshot>) => {
  fixtureUpdate = { ...fixtureUpdate, ...change }; for (const subscriber of updateSubscribers) subscriber();
};
if (!persistentStorage.getItem('codeghost.fixture.model-settings')) {
  config.saveProviderOverride('oneapi-fixture', { displayName: '合成中转站', baseUrl: 'https://relay.example.test/v1',
    protocol: 'openai', enabled: true, models: ['fixture-chat', 'gpt-image-1', 'video-alias', 'native-image-alias'], flagshipModel: 'fixture-chat',
    catalogCapabilities: { 'native-image-alias': { outputTypes: ['text', 'image'], tools: true } },
    modelCapabilities: { 'video-alias': { outputType: 'video' } },
    pricing: { 'fixture-chat': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 6 } } });
  config.saveProviderOverride('oneapi-fixture-group', { parentProviderId: 'oneapi-fixture', groupName: '第二密钥组',
    enabled: true, models: ['gpt-image-1'], pricing: { 'gpt-image-1': { currency: 'CNY', multiplier: 3, media: { amount: 1, currency: 'CNY', unit: 'artifact' } } } });
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'oneapi-fixture', model: 'fixture-chat', themeMode: 'dark', reviewCollapsed: true }));
  persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'fixture-conversation', title: '合成历史会话', model: 'fixture-chat',
    status: 'done', badge: ['done', '已完成'], chips: [], files: [], time: '12:00', meta: '模型配置浏览器夹具',
    messages: [{ t: 'user', text: '合成历史', time: '12:00' }, { t: 'agent', text: '## 设置已整理\n\n**保留当前会话**，只调整模型连接展示。\n\n- 基础连接：地址、密钥和模型\n- 高级功能：分组、路由与诊断\n\n错误与费用提醒始终可见。', time: '12:01' }] }] }));
  persistentStorage.setItem('codeghost.fixture.model-settings', 'true');
}
await flushPersistentKv();

function Controller() {
  const dispatch = useAppDispatch();
  const snapshot = useAppSnapshot();
  const [compatibility, setCompatibility] = useState('');
  const [capabilities, setCapabilities] = useState<Record<string, config.ModelCapabilities>>({});
  const [generation, setGeneration] = useState<Record<string, ModelGenerationDraft>>({});
  const [prices, setPrices] = useState<Record<string, PricingDraft>>({});
  const [contextTokens, setContextTokens] = useState<number>();
  useEffect(() => {
    dispatch({ type: 'SET', payload: { sessionId: 'fixture-conversation', mmProvider: 'oneapi-fixture' } });
  }, [dispatch]);
  useEffect(() => {
    Object.assign(window, { __models: { dispatch, snapshot, config, endpoints: getGenerationEndpoints, saveEndpoints: saveGenerationEndpoints,
      account: accountGenerationLedger, ledger: readUsageLedger, record: recordUsage, flush: flushPersistentKv, showUpdate,
      showCompatibility: setCompatibility,
      sendFixture: () => {
        const { providerId, model, thinking, power } = snapshot();
        return streamChatDetailed(providerId, model, [{ role: 'user', content: 'fixture' }], () => {},
          undefined, [], undefined, undefined, thinking ? power : undefined);
      } } });
  }, [dispatch, snapshot]);
  const app = document.getElementById('app');
  return compatibility && app ? createPortal(<div id="model-compat" style={{ position: 'fixed', inset: 0, zIndex: 1000,
    padding: 24, overflow: 'auto', background: 'var(--surface-1)' }}>
    {compatibility === 'generation' && <GenerationSettings initialEndpoint={getGenerationEndpoints().find(item => item.id === 'manual-image')} />}
    {compatibility === 'output' && <ModelGenerationSettings providerId="oneapi-fixture" models={['fixture-chat', 'gpt-image-1']}
      baseUrl="https://relay.example.test/v1" capabilities={capabilities} catalog={{}} endpoints={[]} value={generation}
      onChange={setGeneration} onCapabilitiesChange={setCapabilities} advanced />}
    {compatibility === 'pricing' && <ModelPricingSettings providerId="oneapi-fixture" models={['fixture-chat']}
      defaultModel="fixture-chat" value={prices} onChange={setPrices} />}
    {compatibility === 'context' && <ContextWindowInput value={contextTokens} label="兼容上下文"
      onChange={setContextTokens} />}
  </div>, app) : null;
}
const host = document.createElement('div'); host.id = 'root'; document.body.append(host);
createRoot(host).render(<AppProvider><Controller /><Shell /><FunctionHelp /></AppProvider>);
