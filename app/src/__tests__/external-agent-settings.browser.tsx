import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProvider, useAppDispatch } from '../store/store';
import { ModalModels } from '../components/ModalModels';
import { IconSprite } from '../components/Icons';
import { Settings } from '../ideWorkbench/Settings';
import { SettingsWorkspaceFrame } from '../components/SettingsWorkspaceFrame';
import { receiveReply, type ProviderConfiguration, type WorkbenchSettings } from '../ideWorkbench/protocol';
import { ideConfiguration } from '../api/ideConfiguration';
import { hydratePersistentKv } from '../api/persistentKv';
import '../design.css';
import '../ideWorkbench/workbench.css';

await hydratePersistentKv();
const settings: WorkbenchSettings = { executable: 'fixture', nodeExecutable: '', proxy: '', noProxy: '', theme: 'dark',
  language: 'zh-CN', fontSize: 13, accent: '#3ec6ff', maxMinutes: 30, permissionMode: 'confirm-changes' };
window.codeghostPost = message => {
  if (message.type !== 'inspect') return;
  const payload = message.payload as { action?: string; request?: unknown };
  const promise = payload?.action === 'externalAgent' ? window.__TAURI_INTERNALS__.invoke('external_agent', { request: payload.request, workspacePath: 'D:/isolated-fixture' })
    : ideConfiguration(payload as Parameters<typeof ideConfiguration>[0]);
  void promise.then(data => receiveReply({ id: String(message.id), data }),
    error => receiveReply({ id: String(message.id), error: String(error.message) }));
};

function Fixture() {
  const dispatch = useAppDispatch();
  const [configuration, setConfiguration] = useState<ProviderConfiguration>();
  const ide = new URLSearchParams(location.search).has('ide');
  useEffect(() => {
    dispatch({ type: 'SET', payload: { mmProvider: 'anthropic', workspacePath: 'D:/isolated-fixture' } });
    void ideConfiguration().then(setConfiguration);
  }, [dispatch]);
  return <main id="app" data-theme="dark" style={{ height: '100vh', overflow: 'auto' }}><IconSprite />
    {configuration && (ide ? <div className="ide-workbench" style={{ height: '100%' }}><Settings initial={settings} configuration={configuration} onConfiguration={setConfiguration}
      onClose={() => {}} workspacePath="D:/isolated-fixture" initialTab="模型" /></div>
      : <SettingsWorkspaceFrame selected="models" onSelect={() => {}} onBack={() => {}}><ModalModels /></SettingsWorkspaceFrame>)}
  </main>;
}
createRoot(document.getElementById('root')!).render(<AppProvider><Fixture /></AppProvider>);
