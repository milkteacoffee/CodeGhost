import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch, useAppSnapshot } from '../store/store';
import { ModalModels } from '../components/ModalModels';
import { IconSprite } from '../components/Icons';
import { hydratePersistentKv, flushPersistentKv, persistentStorage } from '../api/persistentKv';
import * as config from '../api/providerConfig';
import { readUsageLedger } from '../api/usageLedger';
import '../design.css';

await hydratePersistentKv();
config.saveProviderOverride('oneapi-probe-station', { displayName: '合成测试站', baseUrl: 'https://saved.example.test/v1',
  groupName: '标准组', protocol: 'openai', enabled: true, models: ['model-alpha', 'model-beta', 'gpt-image-1', 'video-model', 'audio-model', 'native-image-model'],
  flagshipModel: 'model-alpha', headers: { 'X-Group': 'synthetic-saved-header' },
  catalogCapabilities: { 'native-image-model': { outputTypes: ['text', 'image'] } },
  modelCapabilities: { 'video-model': { outputType: 'video' }, 'audio-model': { outputType: 'audio-speech' } },
  pricing: { 'model-beta': { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 5 } } });
config.saveProviderOverride('oneapi-probe-station-group', { parentProviderId: 'oneapi-probe-station', groupName: '第二密钥组',
  enabled: true, models: ['model-alpha', 'model-beta'], flagshipModel: 'model-beta' });
await flushPersistentKv();

export function Fixture() {
  const dispatch = useAppDispatch();
  const snapshot = useAppSnapshot();
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mmProvider: 'oneapi-probe-station', providerId: 'oneapi-probe-station', model: 'model-alpha' } });
    setReady(true);
  }, [dispatch]);
  useEffect(() => {
    Object.assign(window, { __probe: { snapshot, config, ledger: readUsageLedger,
      rawConfig: () => persistentStorage.getItem('codeghost.provider-config.v1') } });
  }, [snapshot]);
  return <main id="app" data-theme="dark" style={{ padding: 24, minHeight: '100vh' }}><IconSprite />
    <h1>单模型连接测试 · 独立合成配置</h1>
    <button type="button" onClick={() => setVisible(value => !value)}>{visible ? '离开模型设置' : '返回模型设置'}</button>
    {ready && visible && <ModalModels advanced />}
  </main>;
}
const host = document.createElement('div'); document.body.append(host);
createRoot(host).render(<AppProvider><Fixture /></AppProvider>);
