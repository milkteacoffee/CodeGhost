import * as Popover from '@radix-ui/react-popover';
import { useState, type ReactNode } from 'react';
import { AtSign, Plus, Bot, Slash, Sparkles, Paperclip } from 'lucide-react';
import { ActionButton } from '../components/ActionTooltip';

/** 低频插入操作只保留一个入口；仍调用原有指令、Agent 与提示词流程。 */
export function ComposerActions({ english, onReference, onInsert, onAttach, extras }: {
  english: boolean; onReference: () => void; onInsert: (kind: 'commands' | 'agents' | 'presets') => void;
  onAttach?: () => void;
  extras?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const items = [
    [Slash, '插入指令', 'Commands (/)', () => onInsert('commands')],
    [AtSign, '引用项目文件', 'Reference files (@)', onReference],
    [Bot, '选择 Agent', 'Choose Agent (#)', () => onInsert('agents')],
    [Sparkles, '插入提示词', 'Prompt presets (!)', () => onInsert('presets')],
  ] as const;
  return <><Popover.Root open={open} onOpenChange={setOpen}><Popover.Trigger asChild>
    <ActionButton className="cg-composer-add-trigger" aria-label="更多输入操作" hint={english ? 'Add files, references and commands' : '添加附件、引用、指令与 Agent'}><Plus size={16} /></ActionButton>
  </Popover.Trigger><Popover.Portal container={document.getElementById('app')}>
    <Popover.Content className="ide-control-popover ide-insert-actions" side="top" align="start" sideOffset={6} collisionPadding={8}>
      {onAttach && <button type="button" onClick={() => { setOpen(false); onAttach(); }}><Paperclip size={16} />添加附件</button>}
      {items.map(([Icon, label, translated, action]) => <button key={label} type="button" aria-label={label}
        onClick={() => { setOpen(false); action(); }}><Icon size={16} />{english ? translated : label}</button>)}
      {extras}
    </Popover.Content>
  </Popover.Portal></Popover.Root><ActionButton className="sel composer-shortcut" aria-label="打开斜杠命令" onClick={() => onInsert('commands')}>/</ActionButton>
    <ActionButton className="sel composer-shortcut" aria-label="引用项目文件" onClick={onReference}>@</ActionButton></>;
}
