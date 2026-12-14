import { useCallback, useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import type { ModelCapabilityPresentation } from '../api/modelCapabilityPresentation';
import { ModelBrandIcon } from './ModelBrandIcon';
import { ModelCapabilityBadges } from './ModelCapabilityBadges';
import { Popover, PopoverContent, PopoverTrigger } from './ui/Popover';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from './ui/Command';

export function ModelSettingsCombobox({ value, options, disabled, presentation, onChange }: {
  value: string; options: string[]; disabled: boolean;
  presentation: (model: string) => ModelCapabilityPresentation; onChange: (model: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<HTMLElement>();
  const attach = useCallback((node: HTMLButtonElement | null) => {
    if (node) setContainer(node.closest<HTMLElement>('.settings-workspace') ?? document.getElementById('app') ?? undefined);
  }, []);
  return <Popover open={open && !disabled} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button ref={attach} id="settings-default-model" type="button" role="combobox" aria-expanded={open && !disabled}
        aria-label="选择默认模型" aria-describedby="settings-default-model-hint" disabled={disabled} className="mm-model-combobox">
        {value && <ModelBrandIcon modelId={value} size={20} />}
        <span className="mm-combobox-value" title={value}>{value || '选择默认模型'}</span>
        {value && <ModelCapabilityBadges value={presentation(value)} />}
        <ChevronsUpDown size={16} aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent container={container} className="mm-model-popover" aria-label="选择默认模型" data-codeghost-select-popup=""
      onEscapeKeyDown={event => event.stopPropagation()}>
      <Command loop defaultValue={value} label="可用对话模型" filter={(model, search) => model.toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0}>
        <CommandInput placeholder="搜索模型名称…" aria-label="搜索默认模型" />
        <CommandList aria-label="可选默认模型">
          <CommandEmpty>{options.length ? '未找到匹配模型' : '先刷新列表或手动添加模型'}</CommandEmpty>
          {options.map(model => <CommandItem key={model} value={model} onSelect={() => { onChange(model); setOpen(false); }}>
            <ModelBrandIcon modelId={model} size={20} /><span className="mm-combobox-value" title={model}>{model}</span>
            <ModelCapabilityBadges value={presentation(model)} />
            {model === value && <Check size={15} className="mm-combobox-check" aria-label="当前默认模型" />}
          </CommandItem>)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}
