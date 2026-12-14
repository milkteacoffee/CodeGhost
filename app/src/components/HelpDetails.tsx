import type { ReactNode } from 'react';
import { SettingsDisclosure } from './SettingsDisclosure';
import './help-details.css';

export function HelpDetails({ label = '使用说明', children, className = '' }: { label?: string; children: ReactNode; className?: string }) {
  return <SettingsDisclosure label={label} icon="i-info" className={'help-details ' + className}>
    <div className="help-details-content">{children}</div>
  </SettingsDisclosure>;
}
