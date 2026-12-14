import type { ComponentProps, ReactNode } from 'react';

/** 主操作与普通导航共用尺寸；强调只改变底色，不改变对齐和点击区域。 */
export function NavigationItem({ icon, children, emphasized = false, className = '', ...props }: ComponentProps<'button'> & {
  icon: ReactNode; emphasized?: boolean;
}) {
  return <button {...props} type={props.type ?? 'button'}
    className={'cg-navigation-item' + (emphasized ? ' is-emphasized' : '') + ' ' + className}>
    {icon}<span>{children}</span>
  </button>;
}
