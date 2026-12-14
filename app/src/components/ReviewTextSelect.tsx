import type { ComponentProps } from 'react';
import { Select } from './ui/Select';

export function ReviewTextSelect({ className = '', ...props }: ComponentProps<typeof Select>) {
  return <Select {...props} className={`w-auto! min-h-8! min-w-0 flex-1 rounded-md border-0!
    bg-transparent! px-2! py-1! text-xs hover:bg-foreground/5! focus-visible:ring-1
    focus-visible:ring-primary/40 forced-colors:focus-visible:[outline:2px_solid_Highlight] ${className}`} />;
}
