import { useRef, useState } from 'react';
import { Settings2 } from 'lucide-react';
import type { GenerationEndpoint } from '../api/generation/types';
import { SettingsDrawer } from './SettingsDrawer';
import { GenerationSettings } from './GenerationSettings';
import { MODEL_OUTPUT_LABELS } from '../api/modelOutputTypes';
import { useAutoSave, type SaveLeaveGuard } from './useAutoSave';

/** 保留独立端点的身份和凭据，将历史连接纳入供应商选择与模型抽屉。 */
export function StandaloneModelSettings({ endpoint, onBeforeLeave }: { endpoint: GenerationEndpoint; onBeforeLeave?: SaveLeaveGuard }) {
  const saveBoundary = useAutoSave(undefined, onBeforeLeave);
  const [model, setModel] = useState('');
  const leave = useRef<() => Promise<boolean>>(() => Promise.resolve(true));
  const label = endpoint.kind === 'audio-transcription' ? '音频转文字'
    : MODEL_OUTPUT_LABELS[endpoint.kind === 'image-edit' ? 'image' : endpoint.kind];
  return <section className="mm-setup-section" aria-label="专用模型连接">
    <h3>{endpoint.label}</h3><p className="hint">{endpoint.baseUrl}</p>
    <div className="mm-model-selection" role="group" aria-label="模型列表">
      {endpoint.models.map(name => <div key={name} className="mm-standalone-model">
        <span>{name}</span><small>{label}</small>
        <button type="button" className="icon-btn" aria-label={`编辑 ${name} 的能力`} onClick={() => setModel(name)}>
          <Settings2 size={16} />
        </button>
      </div>)}
    </div>
    {model && <SettingsDrawer open title={model} description={endpoint.label + ' · 模型设置'}
      closeLabel="关闭模型设置" onClose={() => { void leave.current().then(saved => { if (saved) setModel(''); }); }}>
      <div className="model-settings-drawer"><GenerationSettings initialEndpoint={endpoint} simplified fixedEndpoint
        onBeforeLeave={guard => { leave.current = guard ?? (() => Promise.resolve(true));
          saveBoundary.register('endpoint', guard); }} /></div>
    </SettingsDrawer>}
  </section>;
}
