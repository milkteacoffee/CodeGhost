import type { Provider } from '../data/types';
import { ProviderBrandIcon } from './ProviderBrandIcon';

/** 快捷选模与路由列表沿用同一图标规则，名称由调用方传入已保存的显示名称。 */
export function ProviderMark({ provider, name, size = 16, logoSrc }: {
  provider: Provider; name?: string; size?: number; logoSrc?: string;
}) {
  return <ProviderBrandIcon providerId={provider.id} name={name ?? provider.name} size={size} logoSrc={logoSrc} />;
}
