import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ExecutionPreferencesSettings } from '../components/ExecutionPreferencesSettings';
import { Settings } from '../ideWorkbench/Settings';
import { receiveReply, type ProviderConfiguration, type WorkbenchSettings } from '../ideWorkbench/protocol';
import { ideConfiguration } from '../api/ideConfiguration';
import { hydratePersistentKv } from '../api/persistentKv';
import { modelEgressTransport } from '../api/dataFlow';
import { SettingsWorkspaceFrame } from '../components/SettingsWorkspaceFrame';
import '../design.css';
import '../globals.css';
import '../ideWorkbench/workbench.css';

await hydratePersistentKv();
const control = { fail: false, readFail: false, theme: 'dark', calls: [] as string[] };
Object.assign(window, { __executionSettings: control });
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (control.fail && command === 'persistent_kv_compare_exchange') throw new Error('合成保存故障，草稿已保留');
  if (control.readFail && command === 'persistent_kv_get' && args?.key === 'codeghost.prefs.v1') throw new Error('合成读取故障');
  return original(command, args);
};
window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
window.codeghostPost = message => {
  control.calls.push(message.type);
  if (message.type === 'inspect' && message.payload?.action === 'modelEgress') {
    const input = message.payload;
    void (input.command === 'read' ? modelEgressTransport.load() : modelEgressTransport.save(input.enabled, input.expected))
      .then(data => receiveReply({ id: message.id, data }), cause => receiveReply({ id: message.id, error: cause.message })); return;
  }
  if (control.readFail && message.type === 'inspect' && message.operation === 'configuration') {
    receiveReply({ type: 'reply', id: message.id, error: '合成配置读取故障' }); return;
  }
  if (message.type !== 'inspect' || message.operation !== 'configuration') {
    receiveReply({ type: 'reply', id: message.id, data: {} }); return;
  }
  void ideConfiguration(message.payload).then(data => receiveReply({ type: 'reply', id: message.id, data }),
    cause => receiveReply({ type: 'reply', id: message.id, error: String(cause.message) }));
};
const configuration = await ideConfiguration();
control.readFail = new URLSearchParams(location.search).has('read-fail');
const initial: WorkbenchSettings = { executable: 'fixture', nodeExecutable: '', proxy: '', noProxy: '', theme: 'dark',
  language: 'zh-CN', fontSize: 13, accent: '#3ec6ff', permissionMode: 'confirm-changes', maxMinutes: 30 };
export function App() {
  const [section, setSection] = useState<'security' | 'capabilities'>('capabilities');
  const [settings, setSettings] = useState<ProviderConfiguration>(configuration);
  const ide = new URLSearchParams(location.search).has('ide');
  return <div id="app" className={ide ? 'ide-workbench' : ''} data-theme="dark">
    {ide ? <Settings configuration={settings} onConfiguration={setSettings} initial={initial} onPreviewSettings={() => {}}
      onClose={() => {}} initialTab="能力设置" /> : <SettingsWorkspaceFrame selected={section}
        onSelect={tab => { if (tab === 'security' || tab === 'capabilities') setSection(tab); }} onBack={() => {}}>
      <ExecutionPreferencesSettings key={section} section={section} />
    </SettingsWorkspaceFrame>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
