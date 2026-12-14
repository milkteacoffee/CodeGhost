// Adapted from shadcn/ui Field (MIT); see public/third-party/shadcn-ui.txt.
import type { ComponentProps } from 'react';
import './field.css';

export function FieldSet({ className = '', ...props }: ComponentProps<'fieldset'>) {
  return <fieldset data-slot="field-set" className={'cg-field-set ' + className} {...props} />;
}
export function FieldGroup({ className = '', ...props }: ComponentProps<'div'>) {
  return <div data-slot="field-group" className={'cg-field-group ' + className} {...props} />;
}
export function Field({ orientation = 'vertical', className = '', ...props }: ComponentProps<'div'> & {
  orientation?: 'vertical' | 'horizontal';
}) {
  return <div role="group" data-slot="field" data-orientation={orientation} className={'cg-field ' + className} {...props} />;
}
export function FieldLabel({ className = '', ...props }: ComponentProps<'label'>) {
  return <label data-slot="field-label" className={'cg-field-label ' + className} {...props} />;
}
export function FieldLegend({ className = '', ...props }: ComponentProps<'legend'>) {
  return <legend data-slot="field-legend" className={'cg-field-legend ' + className} {...props} />;
}
export function FieldDescription({ className = '', ...props }: ComponentProps<'p'>) {
  return <p data-slot="field-description" className={'cg-field-description ' + className} {...props} />;
}
