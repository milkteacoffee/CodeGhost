import { X } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import type { SettingsTab } from '../api/settingsViewPrefs';
import { SettingsNavigation, SETTINGS_SECTIONS, settingsNavigationTab } from './SettingsNavigation';
import { useDialogFocus } from './useDialogFocus';
import { SettingsPageHeading, SettingsContent } from './ui/SettingsLayout';

/** 设置窗口保留工作台挂载；返回与Esc仍交给原有未保存检查处理。 */
export function SettingsWorkspaceFrame({ selected, onSelect, onBack, onDismiss, children, scrollRef }: {
  selected: SettingsTab; onSelect: (tab: SettingsTab) => void; onBack: () => void;
  onDismiss?: () => void; children: ReactNode; scrollRef?: RefObject<HTMLDivElement | null>;
}) {
  const ref = useDialogFocus<HTMLDivElement>(true, onDismiss ?? onBack);
  const section = SETTINGS_SECTIONS.find(item => item.id === selected)
    ?? SETTINGS_SECTIONS.find(item => item.id === settingsNavigationTab(selected));
  return <>
    <div className="settings-scrim" aria-hidden="true" />
    <div ref={ref} className="settings-workspace modal-settings cg-settings-system" role="dialog" aria-modal="true"
      aria-labelledby="settings-title" tabIndex={-1}>
      <SettingsNavigation selected={selected} onSelect={onSelect} />
      <div className="settings-main">
        <SettingsPageHeading id="settings-title" title={section?.title ?? '设置'} actions={
          <button type="button" className="settings-back" aria-label="返回工作区" title="关闭设置" onClick={onBack}><X size={18} /></button>
        } />
        <SettingsContent ref={scrollRef} className="settings-content" id="settings-panel" role="tabpanel"
          aria-labelledby={'settings-tab-' + settingsNavigationTab(selected)} tabIndex={0}>{children}</SettingsContent>
      </div>
    </div>
  </>;
}
