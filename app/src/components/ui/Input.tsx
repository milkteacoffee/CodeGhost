import type { ComponentPropsWithRef } from 'react';

export function Input({ className = '', ...props }: ComponentPropsWithRef<'input'>) {
  return <input {...props} className={'cg-field-control ' + className} />;
}

export function Textarea({ className = '', ...props }: ComponentPropsWithRef<'textarea'>) {
  return <textarea {...props} className={'cg-field-control ' + className} />;
}
