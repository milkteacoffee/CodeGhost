import type { ComponentPropsWithRef } from 'react';

/** 保留现有拖动分栏合同，不重建执行器或面板状态。 */
export function WorkbenchLayout({ className = '', ...props }: ComponentPropsWithRef<'div'>) {
  return <div {...props} className={'body cg-layout ' + className} />;
}
