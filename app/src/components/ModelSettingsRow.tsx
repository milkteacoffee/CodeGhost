import type { ReactNode } from 'react';
import type { ModelOutputType } from '../api/modelOutputTypes';
import type { ModelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { ModelBrandIcon } from './ModelBrandIcon';
import { ModelCapabilityBadges } from './ModelCapabilityBadges';
import { ModelConnectionTest } from './ModelConnectionTest';
import { I } from './Icons';
import { Settings2 } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import './model-settings-row.css';

export function ModelSettingsRow({ model, selected, isDefault, capabilities, types, testDisabled, onToggle, onDefault, onEdit, onRemove, editor, editing = false }: {
  model: string; selected: boolean; isDefault: boolean; capabilities: ModelCapabilityPresentation; types: readonly ModelOutputType[];
  testDisabled: boolean; onToggle: () => void; onDefault: () => void; onEdit: () => void; onRemove: () => void; editor?: ReactNode;
  editing?: boolean;
}) {
  return <div className={`mm-model-choice model-settings-row ${selected ? 'selected' : ''}`} data-model={model}>
    <div className="model-row-identity">
      <label><input type="checkbox" checked={selected} onChange={onToggle} />
        <ModelBrandIcon modelId={model} size={20} /><span className="mm-model-name" title={model}>{model}</span></label>
      <ModelCapabilityBadges value={capabilities} />
    </div>
    <ModelConnectionTest compact model={model} types={types} disabled={testDisabled} />
    <div className="model-row-actions">
      {isDefault ? <span className="model-row-default" title="当前默认模型" aria-label="当前默认模型"><I name="i-check" size={14} /></span>
        : selected && capabilities.outputType === 'text' && <ActionButton className="model-row-action" aria-label={`将 ${model} 设为默认`} onClick={onDefault}><I name="i-check" size={14} /></ActionButton>}
      <ActionButton className="model-row-action" aria-label={`编辑 ${model} 的能力`} hint="模型设置" aria-haspopup="dialog" aria-expanded={editing || Boolean(editor)} onClick={onEdit}><Settings2 size={15} /></ActionButton>
      {selected && <ActionButton className="model-row-action is-remove" aria-label={`移除可用模型 ${model}`} hint="从可用模型中移除，不删除供应商模型" onClick={onRemove}><I name="i-trash" size={14} /></ActionButton>}
    </div>
    {editor && <div className="model-row-editor">{editor}</div>}
  </div>;
}
