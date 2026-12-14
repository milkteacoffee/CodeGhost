import { forwardRef, type ButtonHTMLAttributes, type ReactElement } from 'react';
import { Tooltip } from './Tooltip';

/** 图标动作共用延时、键盘提示与碰撞处理；禁用动作仍可解释原因。 */
export function ActionTooltip({ label, suppressed = false, children }: {
  label: string; disabled?: boolean; suppressed?: boolean; children: ReactElement<Record<string, unknown>>;
}) {
  return <Tooltip label={label} suppressed={suppressed}>{children}</Tooltip>;
}

/** 原生按钮行为完整透传，便于 Popover asChild 与现有动作复用。 */
export const ActionButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  hint?: string;
}>(function ActionButton({ hint, children, ...props }, ref) {
  const label = hint ?? props['aria-label'] ?? props.title ?? '';
  return <ActionTooltip label={label} disabled={props.disabled} suppressed={props['aria-expanded'] === true || props['aria-expanded'] === 'true'}>
    <button {...props} ref={ref} type={props.type ?? 'button'} title={undefined}>{children}</button>
  </ActionTooltip>;
});
