import { ProviderIcon, type ProviderIconProps } from './ProviderIcon';

/** 保留既有调用签名；两端的旧入口也进入统一品牌色与单色规则。 */
export function ProviderBrandIcon({ providerId, ...props }: Omit<ProviderIconProps, 'provider'> & { providerId: string }) {
  return <ProviderIcon provider={providerId} {...props} />;
}
