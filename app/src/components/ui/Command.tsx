import type { ComponentProps } from 'react';
import { Command as Primitive } from 'cmdk';
import { Search } from 'lucide-react';

export function Command(props: ComponentProps<typeof Primitive>) {
  return <Primitive data-slot="command" {...props} />;
}
export function CommandInput(props: ComponentProps<typeof Primitive.Input>) {
  return <div data-slot="command-input-wrapper"><Search size={15} aria-hidden="true" />
    <Primitive.Input data-slot="command-input" {...props} /></div>;
}
export function CommandList(props: ComponentProps<typeof Primitive.List>) {
  return <Primitive.List data-slot="command-list" {...props} />;
}
export function CommandEmpty(props: ComponentProps<typeof Primitive.Empty>) {
  return <Primitive.Empty data-slot="command-empty" {...props} />;
}
export function CommandItem(props: ComponentProps<typeof Primitive.Item>) {
  return <Primitive.Item data-slot="command-item" {...props} />;
}
