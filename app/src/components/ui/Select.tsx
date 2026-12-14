import { Children, Fragment, isValidElement, useId, useMemo, useCallback, useState, type ReactNode, type ButtonHTMLAttributes } from 'react';
import * as Primitive from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';

interface OptionProps { value?: string | number; disabled?: boolean; children?: ReactNode; }
interface SelectProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'value' | 'defaultValue'> {
  value?: string | number;
  defaultValue?: string | number;
  required?: boolean;
  onChange?: (event: { target: { value: string } }) => void;
}

function optionsFrom(children: ReactNode): OptionProps[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement<OptionProps>(child)) return [];
    if (child.type === Fragment) return optionsFrom(child.props.children);
    return child.type === 'option' ? [child.props] : [];
  });
}

/** 原生 option 仅作为声明数据使用，不渲染浏览器选择器；保留现有受控表单合同。 */
export function Select({ value, defaultValue = '', onChange, children, className = '', id, disabled, name, required, ...props }: SelectProps) {
  const generatedId = useId();
  const [portal, setPortal] = useState<HTMLElement>();
  const attachTrigger = useCallback((element: HTMLButtonElement | null) => {
    if (element) setPortal(element.closest<HTMLElement>('[role="dialog"]') ?? document.getElementById('app') ?? undefined);
  }, []);
  const options = useMemo(() => optionsFrom(children), [children]);
  const [internal, setInternal] = useState(String(defaultValue));
  const [open, setOpen] = useState(false);
  const current = String(value ?? internal);
  let empty = '__codeghost_empty__';
  while (options.some(option => String(option.value) === empty)) empty += '_';
  const resolveValue = (option: OptionProps) => String(option.value ?? option.children ?? '');
  return <Primitive.Root open={open} onOpenChange={setOpen} value={current} disabled={disabled} required={required} onValueChange={next => {
    const selected = next === empty ? '' : next;
    if (value === undefined) setInternal(selected);
    onChange?.({ target: { value: selected } });
  }}>
    {name && <input type="hidden" name={name} value={current} disabled={disabled} />}
    <Primitive.Trigger {...props} ref={attachTrigger} id={id ?? generatedId} className={'cg-select-trigger ' + className} aria-required={required || undefined}>
      <Primitive.Value placeholder={options.find(option => resolveValue(option) === '')?.children ?? '选择选项'} /><Primitive.Icon><ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" /></Primitive.Icon>
    </Primitive.Trigger>
    <Primitive.Portal container={portal}>
      <Primitive.Content data-codeghost-select-popup="" position="popper" sideOffset={5} collisionPadding={12} className="cg-select-content">
        <Primitive.ScrollUpButton className="flex justify-center py-1"><ChevronUp size={14} strokeWidth={1.5} /></Primitive.ScrollUpButton>
        <Primitive.Viewport>
          {options.map(option => <Primitive.Item key={resolveValue(option)} value={resolveValue(option) || empty} disabled={option.disabled} className="cg-select-item">
            <Primitive.ItemIndicator className="absolute left-2"><Check size={14} strokeWidth={1.5} /></Primitive.ItemIndicator>
            <Primitive.ItemText>{option.children}</Primitive.ItemText>
          </Primitive.Item>)}
        </Primitive.Viewport>
        <Primitive.ScrollDownButton className="flex justify-center py-1"><ChevronDown size={14} strokeWidth={1.5} /></Primitive.ScrollDownButton>
      </Primitive.Content>
    </Primitive.Portal>
  </Primitive.Root>;
}
