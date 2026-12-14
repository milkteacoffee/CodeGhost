import { useId, useState, type ReactNode } from 'react';
import { I } from './Icons';
import { ChevronRight } from 'lucide-react';
import * as Accordion from '@radix-ui/react-accordion';
import './settings-standard.css';

export function SettingsDisclosure({ label, summary, icon, actions, defaultOpen = false, open: controlledOpen, onOpenChange, className = '', children }: {
  label: ReactNode; summary?: ReactNode; icon?: string | ReactNode; actions?: ReactNode;
  defaultOpen?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; className?: string; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const id = useId();
  const triggerId = `settings-trigger-${id}`;
  const contentId = `settings-content-${id}`;
  const open = controlledOpen ?? expanded;
  return <Accordion.Root type="single" collapsible value={open ? 'content' : ''} onValueChange={value => {
    setExpanded(Boolean(value)); onOpenChange?.(Boolean(value));
  }} className={'settings-disclosure ' + className}>
    <Accordion.Item value="content">
      <header className="settings-disclosure-header">
      <Accordion.Header className="settings-disclosure-heading">
        <Accordion.Trigger id={triggerId} aria-controls={contentId} className="settings-disclosure-trigger">
          {typeof icon === 'string' ? <I name={icon} size={16} /> : icon}<span>{label}</span>{summary != null && <small>{summary}</small>}
          <ChevronRight className="settings-disclosure-arrow" size={14} aria-hidden="true" />
        </Accordion.Trigger>
      </Accordion.Header>
      {actions && <div className="settings-disclosure-actions">{actions}</div>}
      </header>
      {/* 保留折叠中的表单草稿、异步状态和保存引用；隐藏内容退出键盘导航。 */}
      <Accordion.Content id={contentId} aria-labelledby={triggerId} forceMount hidden={!open} className="settings-disclosure-body">{children}</Accordion.Content>
    </Accordion.Item>
  </Accordion.Root>;
}
