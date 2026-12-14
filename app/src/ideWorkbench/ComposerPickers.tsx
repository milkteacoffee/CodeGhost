import * as Popover from '@radix-ui/react-popover';
import { useState, type KeyboardEvent } from 'react';
import { Check, Search, RefreshCw, Settings2 } from 'lucide-react';
import { ExecutionModeMenu } from '../components/ExecutionModeMenu';
import { ComposerModelButton } from '../components/ComposerButtons';
import { ModelReasoningOptions } from '../components/ModelReasoningOptions';
import { composerReasoningLabel } from '../lib/composerReasoning';
import { ActionButton } from '../components/ActionTooltip';
import { ModelBrandIcon } from '../components/ModelBrandIcon';
import type { ProviderConfiguration } from './protocol';
import { modelOptionValue } from './modelSelection';

/** 自定义选单保留方向键、首尾定位和 Escape 的原生键盘习惯。 */
function moveFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(selector));
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  event.preventDefault(); items[next].focus();
}

export function ModePicker({ value, disabled, onChange }: {
  value: string; disabled: boolean; onChange: (value: string) => void; english: boolean;
}) {
  return <ExecutionModeMenu ide value={value} disabled={disabled} onChange={onChange} />;
}

export function ModelPicker({ configuration, value, disabled, running, onChange, onConfigure, english, onRefresh, refreshing, reasoning = '', onReasoning }: {
  configuration?: ProviderConfiguration; value?: { providerId: string; model: string };
  disabled: boolean; running: boolean; english: boolean;
  onChange: (providerId: string, model: string) => void; onConfigure: () => void;
  onRefresh?: (catalog?: boolean) => Promise<void>; refreshing?: boolean;
  reasoning?: string; onReasoning?: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const provider = configuration?.providers.find(provider => provider.id === value?.providerId);
  const modelConfig = provider?.models.find(model => model.id === value?.model);
  const capability = modelConfig?.reasoning ?? { kind: 'unknown', canDisable: false, levels: [] };
  const summary = ['effort', 'toggle', 'always'].includes(capability.kind) ? composerReasoningLabel(capability.kind === 'always' ? 'always' : reasoning, english) : '';
  const label = [value?.model, summary].filter(Boolean).join(' · ');
  const providers = configuration?.providers.filter(provider => provider.enabled).map(provider => ({ ...provider,
    models: provider.models.filter(model => (provider.name + ' ' + model.id).toLowerCase().includes(query.toLowerCase()))
  })).filter(provider => provider.models.length) ?? [];
  return <Popover.Root open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(''); }}>
    <Popover.Trigger asChild><ComposerModelButton model={value?.model ?? ''}
      label={label || (english ? 'Choose model' : '选择模型')} aria-label="执行模型"
      hint={[label, modelConfig?.contextTokens ? `${modelConfig.contextTokens.toLocaleString()} Tokens` : '',
        english ? 'Choose model' : '选择模型'].filter(Boolean).join(' · ')} disabled={disabled}>
    </ComposerModelButton></Popover.Trigger><Popover.Portal container={document.getElementById('app')}>
      <Popover.Content className="ide-control-popover ide-model-menu" side="top" align="start" sideOffset={8} collisionPadding={10}
        onKeyDown={event => moveFocus(event, '[role=option]')}>
        {onReasoning && <ModelReasoningOptions capability={capability} value={reasoning} defaults english={english}
          disabled={disabled || running} onChange={onReasoning} />}
        <div className="model-picker-toolbar"><span>{english?'Models':'供应商与模型'}</span>
          <ActionButton aria-label="刷新供应商与模型" hint="重新读取本机配置，并刷新当前供应商的模型目录；保留原选择" disabled={!onRefresh || refreshing || running} onClick={() => void onRefresh?.()}><RefreshCw size={14} className={refreshing ? 'ide-spinner' : ''} /></ActionButton>
          <ActionButton aria-label="管理模型" onClick={()=>{setOpen(false);onConfigure();}}><Settings2 size={14}/></ActionButton>
        </div>
        <label className="ide-picker-search"><Search size={14} /><input aria-label="搜索执行模型" value={query}
          placeholder={english ? 'Search models' : '搜索模型或供应商'} onChange={event => setQuery(event.target.value)} /></label>
        <div className="ide-model-options" role="listbox" aria-label="可用执行模型">
          {providers.map(provider => <div key={provider.id} role="group" aria-label={provider.name}>
            <p>{provider.name}</p>{provider.models.map(model => <button type="button" key={model.id} role="option"
              data-value={modelOptionValue(provider.id, model.id)} aria-selected={value?.providerId === provider.id && value.model === model.id}
              onClick={() => { onChange(provider.id, model.id); setOpen(false); }}>
              <ModelBrandIcon modelId={model.id} size={17} /><span>{model.id}</span>
              {model.vision && <small>{english ? 'Vision' : '视觉'}</small>}
              {value?.providerId === provider.id && value.model === model.id && <Check size={14} />}
            </button>)}</div>)}
          {!providers.length && <div className="ide-picker-empty">{english ? 'No matching models' : '没有可选模型'}
            <button type="button" onClick={() => { setOpen(false); onConfigure(); }}>{english ? 'Configure models' : '配置模型'}</button></div>}
        </div>
        {running && <p className="ide-picker-note">{english ? 'Model changes apply to the next task' : '模型更改用于下一轮任务'}</p>}
      </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
