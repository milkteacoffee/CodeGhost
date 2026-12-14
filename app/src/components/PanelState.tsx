import { Construction, LoaderCircle, AlertCircle, Inbox } from 'lucide-react';
import './settings-foundation.css';

/** 空、等待、失败与未适配状态共用呈现；错误保留明确的重试入口。 */
export function PanelState({ kind = 'empty', title, description, onRetry }: {
  kind?: 'empty' | 'loading' | 'error' | 'wip'; title: string; description?: string; onRetry?: () => void;
}) {
  const Icon = kind === 'loading' ? LoaderCircle : kind === 'error' ? AlertCircle : kind === 'wip' ? Construction : Inbox;
  return <div className={'cg-panel-state ide-panel-state is-' + kind} role={kind === 'error' ? 'alert' : 'status'}>
    <Icon size={28} strokeWidth={1.2} className={kind === 'loading' ? 'ide-spinner' : undefined} aria-hidden="true" />
    <strong>{title}</strong>{description && <p>{description}</p>}
    {onRetry && <button type="button" onClick={onRetry}>重试读取</button>}
  </div>;
}

/** 仅用于当前确实尚未提供的功能，不能覆盖正常功能或读取错误。 */
export function WIP() {
  return <PanelState kind="wip" title="功能开发中，敬请期待" description="此版本尚未提供这个功能。" />;
}
