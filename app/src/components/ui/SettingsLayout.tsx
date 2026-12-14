import type { ComponentProps, ReactNode } from 'react';
import '../settings-foundation.css';
import '../settings-console.css';

/** 两端共用页面层级；宿主只决定可用宽度，不再为业务页单独缩窄。 */
export function SettingsPageHeading({ title, description, id, actions }: {
  title: ReactNode; description?: ReactNode; id?: string; actions?: ReactNode;
}) {
  return <header className="settings-page-heading cg-settings-heading">
    <div><h1 id={id}>{title}</h1>{description && <p>{description}</p>}</div>
    {actions && <div className="cg-settings-heading-actions">{actions}</div>}
  </header>;
}

/** 共享内容列约束与纵向节奏，保留宿主滚动和键盘语义。 */
export function SettingsContent({ className = '', ...props }: ComponentProps<'div'>) {
  return <div {...props} className={'cg-settings-content ' + className} />;
}
