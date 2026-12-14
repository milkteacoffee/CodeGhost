// shadcn/ui InputGroup pattern, adapted to the existing CodeGhost Input tokens.
import type { ComponentPropsWithRef } from 'react';
import { Input } from './Input';

export function InputGroup({ className = '', ...props }: ComponentPropsWithRef<'div'>) {
  return <div data-slot="input-group" role="group" className={'cg-input-group ' + className} {...props} />;
}
export function InputGroupInput(props: ComponentPropsWithRef<'input'>) {
  return <Input data-slot="input-group-control" {...props} />;
}
export function InputGroupAddon({ className = '', ...props }: ComponentPropsWithRef<'div'>) {
  return <div data-slot="input-group-addon" data-align="inline-end" className={'cg-input-group-addon ' + className} {...props} />;
}
