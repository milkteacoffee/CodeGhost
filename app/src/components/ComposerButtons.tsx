import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { ArrowUp, ChevronDown, Square } from 'lucide-react';
import { ModelBrandIcon } from './ModelBrandIcon';
import { ActionButton } from './ActionTooltip';

/** 模型按钮的图标、文字截断和箭头由双端共用，菜单内容仍由宿主提供。 */
export const ComposerModelButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & {
  model: string; label: string; hint?: string;
}>(function ComposerModelButton({ model, label, className = '', ...props }, ref) {
  return <ActionButton {...props} ref={ref} className={'sel sel-model cg-model-trigger ' + className}>
    <ModelBrandIcon modelId={model} size={16} /><span className="maxw">{label}</span><ChevronDown size={10} />
  </ActionButton>;
});

/** 发送与停止使用同一尺寸与状态外观；执行权限和队列仍由宿主控制。 */
export function ComposerSendButton({ stopping = false, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { stopping?: boolean }) {
  return <button {...props} type="button" className={'cg-submit-action ' + (stopping ? 'stop-action ' : 'send-action ') + className}>
    {stopping ? <Square size={15} fill="currentColor" /> : <ArrowUp size={18} />}
  </button>;
}
