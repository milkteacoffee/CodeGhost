import type { ModelCapabilities } from '../api/providerConfigStore';
import { type ModelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { BoundedSelect } from './BoundedSelect';
import { I } from './Icons';
import { ContextWindowInput } from './ContextWindowInput';

export function ModelCapabilityEditor({ model, value, presentation, onChange, onClose }: {
  model: string; value: ModelCapabilities; presentation: ModelCapabilityPresentation;
  onChange: (patch: ModelCapabilities) => void; onClose: () => void;
}) {
  return <section aria-label={`编辑 ${model} 的能力`}>
    <header><strong>{model} · 模型能力</strong><button type="button" className="icon-btn" aria-label="关闭模型能力编辑" onClick={onClose}><I name="i-x" size={13} /></button></header>
    <div className="model-capability-fields">
      <label>图片输入<BoundedSelect aria-label={`${model} 图片输入`} value={value.vision === undefined ? '' : String(value.vision)}
        onChange={event => onChange({ vision: event.target.value === '' ? undefined : event.target.value === 'true' })}>
        <option value="">跟随目录或参考</option><option value="true">支持文本与图片</option><option value="false">不支持图片输入</option>
      </BoundedSelect></label>
      <label>上下文窗口<ContextWindowInput label={`${model} 上下文窗口`} value={value.contextTokens} effectiveTokens={presentation.contextTokens}
        onChange={contextTokens => onChange({ contextTokens })} /></label>
      <label>响应档位<BoundedSelect aria-label={`${model} 响应档位`} value={value.flash === undefined ? '' : String(value.flash)}
        onChange={event => onChange({ flash: event.target.value === '' ? undefined : event.target.value === 'true' })}>
        <option value="">自动识别</option><option value="true">快速档</option><option value="false">常规</option>
      </BoundedSelect></label>
    </div>
  </section>;
}
