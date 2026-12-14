import type { SideTab } from '../data/types';
import type { ReactNode } from 'react';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { NavigationItem } from './ui/NavigationItem';

const ITEMS: Array<{ id: SideTab; label: string; icon: string; description: string }> = [
  { id: 'tasks', label: '自动化', icon: 'i-clock', description: '创建和管理定时任务，查看独立执行结果。' },
];

export function WorkspaceNavigation({ value, onChange, children }: { value: SideTab; onChange: (value: SideTab) => void; children?: ReactNode }) {
  return <nav aria-label="工作内容" className="cg-workspace-navigation">
    {children}
    {ITEMS.map(item => <Tooltip key={item.id} label={item.label} description={item.description} placement="right">
      <NavigationItem aria-label={item.label} aria-pressed={value === item.id} onClick={() => onChange(item.id)}
        icon={<I name={item.icon} size={16} />}>{item.label}</NavigationItem>
    </Tooltip>)}
  </nav>;
}
