import type { ReactNode } from 'react';
import './settings-architecture.css';
import './settings-foundation.css';

/** 设置页共用横向卡片，描述与操作在桌面宽度内自然分配空间。 */
export function SettingRow({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }) {
  return <div className="setting-card-row cg-setting-row">
    <div className="setting-card-copy"><strong>{title}</strong>{description && <p>{description}</p>}</div>
    <div className="setting-card-actions">{children}</div>
  </div>;
}
