import * as Dialog from '@radix-ui/react-dialog';
import { useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { ModelCapabilities, ModelProtocol } from '../api/providerConfig';
import { MODEL_OUTPUT_LABELS, MODEL_OUTPUT_TYPES, type ModelOutputType } from '../api/modelOutputTypes';
import { parseContextTokens, validateModelForm } from '../api/modelFormValidation';
import { BoundedSelect } from './BoundedSelect';
import { SettingsDisclosure } from './SettingsDisclosure';
import { ReasoningProfileField } from './ModelCapabilitySettings';
import { useDialogFocus } from './useDialogFocus';
import './model-settings-drawer.css';

/** 模型配置独立展示，Radix 管理焦点、键盘关闭及返回触发器。 */
export function ModelFormDialog({ title, description, onClose, busy = false, children, footer }: {
  title: string; description: string; onClose: () => void; busy?: boolean; children: ReactNode; footer?: ReactNode;
}) {
  const dismiss = () => { if (!busy) onClose(); };
  const focus = useDialogFocus<HTMLDivElement>(true, dismiss);
  return <Dialog.Root open onOpenChange={open => { if (!open) dismiss(); }}>
    <Dialog.Portal container={typeof document === 'undefined' ? undefined : document.getElementById('app') ?? undefined}>
      <Dialog.Overlay className="model-form-overlay" />
      <Dialog.Content ref={focus} className="model-form-dialog" onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()} onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
        onPointerDownOutside={event => { if (busy) event.preventDefault(); }}>
        <header><div><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description></div>
          <button className="icon-btn" type="button" aria-label={'关闭' + title} disabled={busy} onClick={dismiss}><X size={17} /></button></header>
        <div className="model-form-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** 新模型先保留在局部表单；保存时一次性加入原有自动保存队列。 */
export function AddModelDialog({ existing, protocol, onClose, onSave, basicOnly = false, contextRange }: {
  existing: readonly string[]; protocol: ModelProtocol; onClose: () => void;
  basicOnly?: boolean;
  contextRange?: { minimum: number; maximum: number };
  onSave: (model: string, capabilities: ModelCapabilities) => void;
}) {
  const [model, setModel] = useState('');
  const [context, setContext] = useState('');
  const [output, setOutput] = useState('');
  const [capabilities, setCapabilities] = useState<ModelCapabilities>({});
  const [error, setError] = useState('');
  const reset = () => { setModel(''); setContext(''); setOutput(''); setCapabilities({}); setError(''); };
  const save = () => {
    const contextTokens = parseContextTokens(context);
    const problem = validateModelForm({ model, context, output, existing }) || (contextRange && contextTokens
      && (contextTokens < contextRange.minimum || contextTokens > contextRange.maximum) ? '上下文窗口需为 1K 至 2M。' : '');
    setError(problem);
    if (!problem) onSave(model.trim(), { ...capabilities,
      contextTokens: parseContextTokens(context) ?? undefined, maxOutputTokens: parseContextTokens(output) ?? undefined });
  };
  return <ModelFormDialog title="添加模型" description="填写供应商提供的模型 ID，保存后加入当前供应商。" onClose={onClose}
    footer={<><button type="button" className="btn ghost" onClick={reset}>重置表单</button>
      <button type="submit" form="add-model-form" className="btn primary">保存</button></>}>
    <form id="add-model-form" className="model-settings-drawer" onSubmit={event => { event.preventDefault(); save(); }}>
      <section aria-label="基础配置"><h3>基础配置</h3>
        <label>模型 ID<input data-dialog-initial value={model} onChange={event => setModel(event.target.value)} placeholder="如 gpt-4.1" /></label>
        <div className="model-drawer-grid">
          <label>上下文窗口<input value={context} onChange={event => setContext(event.target.value)} placeholder="自动识别，如 128K" /></label>
          <label>最大输出 Token<input value={output} onChange={event => setOutput(event.target.value)} placeholder="自动识别" /></label>
        </div>
      </section>
      <SettingsDisclosure label="高级配置">
        <fieldset className="model-form-checks"><legend>输入类型与能力</legend>
          <label><input type="checkbox" checked disabled />文本</label>
          {([['vision', '图片'], ['audioInput', '音频'], ['tools', '工具调用']] as const).filter(([key]) => !basicOnly || key !== 'audioInput').map(([key, label]) =>
            <label key={key}><input type="checkbox" checked={capabilities[key] === true}
              onChange={event => setCapabilities(value => ({ ...value, [key]: event.target.checked ? true : undefined }))} />{label}</label>)}
        </fieldset>
        <p className="hint">未勾选的能力沿用自动识别，请以供应商文档为准。</p>
        {!basicOnly && <ReasoningProfileField model={model} protocol={protocol} value={capabilities.reasoning}
          onChange={reasoning => setCapabilities(value => ({ ...value, reasoning }))} />}
        {!basicOnly && <label>输出类型<BoundedSelect aria-label="自定义模型输出类型" value={capabilities.outputType ?? ''}
          onChange={event => setCapabilities(value => ({ ...value, outputType: event.target.value as ModelOutputType || undefined }))}>
          <option value="">自动识别类型</option>{MODEL_OUTPUT_TYPES.map(type => <option key={type} value={type}>{MODEL_OUTPUT_LABELS[type]}</option>)}
        </BoundedSelect></label>}
      </SettingsDisclosure>
      {error && <p role="alert" className="mm-field-error">{error}</p>}
    </form>
  </ModelFormDialog>;
}
