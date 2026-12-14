import { useCallback, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './ui/Popover';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from './ui/Command';

/** 搜索目录使用显式拼音别名；弹层复用设置页主题、缩放和Radix边界。 */
export function PersonalizationChoice({ label, value, options, onChange }: {
  label: string; value: string; options: readonly { id: string; label: string; keywords: string }[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false), [container, setContainer] = useState<HTMLElement>();
  const attach = useCallback((node: HTMLButtonElement | null) => {
    if (node) { setContainer(node.closest<HTMLElement>('.settings-workspace') ?? document.getElementById('app') ?? undefined); }
  }, []);
  return <Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild>
    <button ref={attach} type="button" role="combobox" aria-label={label} aria-expanded={open} className="persona-choice-trigger">
      <span>{options.find(item => item.id === value)?.label}</span><ChevronDown size={14} />
    </button></PopoverTrigger>
    <PopoverContent container={container} className="persona-choice-popover" data-codeghost-select-popup=""
      onEscapeKeyDown={event => event.stopPropagation()}>
      <Command loop label={'搜索' + label} filter={(id, search) => {
        const item = options.find(option => option.id === id), query = search.trim().toLowerCase();
        return item && `${item.label} ${item.keywords} ${item.id}`.toLowerCase().includes(query) ? 1 : 0;
      }} onKeyDownCapture={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) { event.stopPropagation(); }
      }}>
        <CommandInput placeholder="搜索名称、拼音或首字母…" aria-label={'搜索' + label} />
        <CommandList aria-label={label + '选项'}><CommandEmpty>没有匹配的选项</CommandEmpty>
          {options.map(item => <CommandItem key={item.id} value={item.id} onSelect={() => { onChange(item.id); setOpen(false); }}>
            <span>{item.label}</span>{item.id === value && <Check size={14} aria-label="当前选项" />}
          </CommandItem>)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}
