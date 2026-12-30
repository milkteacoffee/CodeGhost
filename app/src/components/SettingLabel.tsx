import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export function SettingGlyph({ icon: Icon }: { icon: LucideIcon }) {
  return <span className="cg-setting-glyph" aria-hidden="true"><Icon size={16} strokeWidth={1.65} /></span>;
}

/** 独立设置行保留自己的表单与提示，窄窗口换行时图标和标签始终在同一组。 */
export function SettingLabel({ icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <span className="lbl inline-flex min-w-0 items-center gap-2.5 align-middle">
    <SettingGlyph icon={icon} /><span>{children}</span>
  </span>;
}
