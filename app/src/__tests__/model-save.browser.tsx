import './model-settings.browser';
import '../ideWorkbench/workbench.css';
import '../ideWorkbench/narrow-layout.css';
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Settings } from '../ideWorkbench/Settings';
import { ModelPicker } from '../ideWorkbench/ComposerPickers';
import { ideConfiguration, type IdeConfigurationRequest } from '../api/ideConfiguration';
import { receiveReply, type ProviderConfiguration, type WorkbenchSettings } from '../ideWorkbench/protocol';

const initial: WorkbenchSettings = { executable: 'D:/fixture/CodeGhost.exe', nodeExecutable: '', proxy: '', noProxy: '',
  theme: 'dark', language: 'zh-CN', fontSize: 14, accent: '#54a8ef', maxMinutes: 30, permissionMode: 'fullauto' };
let root: Root | undefined;
const calls: Array<{ action: string; name?: string }> = [];
const controls = { fail: false, closed: 0, calls };
window.codeghostPost = message => {
  void (async () => {
    try {
      if (message.type !== 'inspect' || message.operation !== 'configuration') throw new Error('夹具拒绝未声明操作');
      const payload = (message.payload ?? {}) as IdeConfigurationRequest;
      calls.push({ action: payload.action ?? 'read', name: payload.name });
      if (controls.fail && payload.action === 'saveProvider') throw new Error('合成保存失败，草稿保留');
      const data = await ideConfiguration(payload);
      receiveReply({ id: String(message.id), data });
    } catch (cause) { receiveReply({ id: String(message.id), error: String(cause) }); }
  })();
};
export function IdeProbe({ initialConfiguration, picker }: { initialConfiguration: ProviderConfiguration; picker: boolean }) {
  const [configuration, setConfiguration] = useState(initialConfiguration);
  const [closed, setClosed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  if (closed) return <p>设置已关闭</p>;
  return picker ? <ModelPicker configuration={configuration} value={{ providerId: 'oneapi-fixture', model: 'fixture-chat' }}
    disabled={false} running={false} english={false} refreshing={refreshing} onChange={() => {}} onConfigure={() => {}}
    onRefresh={async () => { setRefreshing(true); try { await ideConfiguration(); } finally { setRefreshing(false); } }} />
    : <Settings initial={initial} configuration={configuration} onConfiguration={setConfiguration} initialTab="模型"
      onClose={() => { controls.closed++; setClosed(true); }} />;
}
Object.assign(window, { __modelSave: { controls, mountIde: async (picker = false) => {
  root?.unmount(); document.getElementById('model-save-ide')?.remove();
  const host = document.createElement('div'); host.id = 'model-save-ide';
  host.style.cssText = 'position:fixed;inset:0;z-index:200;background:var(--canvas);overflow:auto;';
  document.getElementById('app')!.append(host); root = createRoot(host);
  root.render(<IdeProbe initialConfiguration={await ideConfiguration()} picker={picker} />);
}, unmountIde: () => { root?.unmount(); root = undefined; document.getElementById('model-save-ide')?.remove(); } } });
