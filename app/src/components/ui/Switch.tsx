import type { ComponentPropsWithRef } from 'react';
import * as Primitive from '@radix-ui/react-switch';
import '../settings-foundation.css';

/** 受控状态由原设置持有，Radix 负责键盘、焦点与表单语义。 */
export function Switch({ className = '', ...props }: ComponentPropsWithRef<typeof Primitive.Root>) {
  return <Primitive.Root {...props} className={'switch cg-switch ' + className}>
    <Primitive.Thumb className="cg-switch-thumb" />
  </Primitive.Root>;
}
