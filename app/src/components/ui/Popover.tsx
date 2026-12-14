import type { ComponentProps, CSSProperties } from 'react';
import * as Primitive from '@radix-ui/react-popover';
import { getEffectiveCSSZoom } from '../../lib/floatingGeometry';

export const Popover = Primitive.Root;
export const PopoverTrigger = Primitive.Trigger;
export function PopoverContent({ container, className = '', align = 'start', sideOffset = 6, style, ...props }:
  ComponentProps<typeof Primitive.Content> & { container?: HTMLElement }) {
  // Radix receives viewport coordinates. Neutralize inherited CSS zoom for its
  // positioning layer; keep the settings theme and scale text separately.
  const scale = container ? getEffectiveCSSZoom(container) : 1;
  return <Primitive.Portal container={container}>
    <div style={{ position: 'fixed', inset: 0, zIndex: 1100, pointerEvents: 'none', zoom: 1 / scale }}>
      <Primitive.Content data-slot="popover-content" className={'cg-popover-content ' + className}
        style={{ '--cg-popover-scale': scale, pointerEvents: 'auto', ...style } as CSSProperties}
        align={align} sideOffset={sideOffset} collisionPadding={12} {...props} />
    </div>
  </Primitive.Portal>;
}
