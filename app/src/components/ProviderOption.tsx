import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { ProviderIcon } from './ProviderIcon';

/** 供应商选项与触发器共用同一标识，选中勾仅在展开列表中显示。 */
export function ProviderOption({ providerId, name, children }: {
  providerId: string; name?: string; children: ReactNode;
}) {
  return <span className="provider-option"><ProviderIcon provider={providerId} name={name} />
    <span className="provider-option-label">{children}</span>
    <Check className="provider-option-check" size={14} strokeWidth={1.8} aria-hidden="true" />
  </span>;
}
