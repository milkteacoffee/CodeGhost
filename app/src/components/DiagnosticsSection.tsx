import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { SettingsDisclosure } from './SettingsDisclosure';
import './settings-architecture.css';

export function DiagnosticsSection({ title, icon: Icon, actions, children }: {
  title: string;
  icon: LucideIcon;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return <section aria-label={title} className="diagnostics-section">
    <SettingsDisclosure label={title} icon={<Icon size={16} strokeWidth={1.5} aria-hidden="true" />}
      actions={actions} className="settings-card diagnostics-card">{children}</SettingsDisclosure>
  </section>;
}
