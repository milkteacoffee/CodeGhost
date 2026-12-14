import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch } from '../store/store';
import { ModalModels } from '../components/ModalModels';
import { IconSprite } from '../components/Icons';
import { Settings } from '../ideWorkbench/Settings';
import { ideConfiguration } from '../api/ideConfiguration';
import { receiveReply, type ProviderConfiguration, type WorkbenchSettings } from '../ideWorkbench/protocol';
import { hydratePersistentKv, flushPersistentKv } from '../api/persistentKv';
import { getProviderOverride, saveProviderOverride } from '../api/providerConfig';
import { TaskResultDetails } from '../components/TaskResultDetails';
import { TurnStatus } from '../components/TurnStatus';
import { SettingsWorkspaceFrame } from '../components/SettingsWorkspaceFrame';
import { succeedEndpoint, failEndpoint } from '../api/providerHealth';
import '../design.css';
import '../ideWorkbench/workbench.css';

await hydratePersistentKv();
saveProviderOverride('oneapi-ui-fixture', { displayName: '界面合成站', enabled: true, baseUrl: 'https://fixture.invalid/v1',
  models: ['fixture-chat', 'fixture-vision'], flagshipModel: 'fixture-chat',
  modelCapabilities: { 'fixture-vision': { vision: true, contextTokens: 1000000 } } });
saveProviderOverride('oneapi-ui-other', { displayName: '另一合成站', enabled: true, baseUrl: 'https://other.invalid/v1', models: ['other'] });
await flushPersistentKv();
const controls = { getProviderOverride, succeedEndpoint, failEndpoint, failSave: false, failDelete: false, operations: [] as unknown[], network: 0 };
Object.assign(window, { __hierarchy: controls });
const settings: WorkbenchSettings = { executable: 'fixture', nodeExecutable: 'fixture', proxy: '', noProxy: '', theme: 'dark',
  language: 'zh-CN', fontSize: 13, accent: '#3ec6ff', maxMinutes: 30, permissionMode: 'confirm-changes' };
window.codeghostPost = message => {
  controls.operations.push({ ...message, ...(message.apiKey ? { apiKey: '[REDACTED]' } : {}) });
  if (message.type === 'inspect' && message.operation === 'configuration') {
    void ideConfiguration(message.payload as Parameters<typeof ideConfiguration>[0]).then(
      data => receiveReply({ id: String(message.id), data }),
      error => receiveReply({ id: String(message.id), error: String(error.message) }));
  } else receiveReply({ id: String(message.id), error: '夹具拒绝非模型配置操作' });
};

export function Fixture() {
  const dispatch = useAppDispatch();
  const [configuration, setConfiguration] = useState<ProviderConfiguration>();
  const [ready, setReady] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(true);
  const ide = new URLSearchParams(location.search).has('ide');
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mmProvider: 'oneapi-ui-fixture', providerId: 'oneapi-ui-fixture', model: 'fixture-chat' } });
    void ideConfiguration().then(value => { setConfiguration(value); setReady(true); });
  }, [dispatch]);
  return <main id="app" data-theme="dark" style={{ height: '100vh', overflow: 'auto', padding: ide ? 0 : 24 }}><IconSprite />
    {ready && (ide ? <div className="ide-workbench" style={{ height: '100%' }}><Settings initial={settings} configuration={configuration} onConfiguration={setConfiguration}
      onClose={() => {}} initialTab="模型" /></div> : modelsOpen && <SettingsWorkspaceFrame selected="models" onSelect={() => {}} onBack={() => {
        controls.operations.push('outer-close'); setModelsOpen(false);
      }}><ModalModels /></SettingsWorkspaceFrame>)}
    {!ide && ready && <div style={{ marginTop: 24 }} id="summary-fixture">
      <TaskResultDetails message={{ t: 'agent', verification: { status: 'not-run' }, artifacts: [
        { id: 'pending', kind: 'change', path: 'pending.ts', title: 'pending.ts', status: 'pending' }] }}
        onPrepare={() => { controls.operations.push('prepare'); }} followupReason={() => undefined}>
        {() => <pre>独立执行证据</pre>}
      </TaskResultDetails><TurnStatus result={{ t: 'agent', verification: { status: 'not-run' } }} />
    </div>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
