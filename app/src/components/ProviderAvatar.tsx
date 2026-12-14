import { useState, type ReactNode } from 'react';
import { Server } from 'lucide-react';
import { providerAvatarIdentity, providerAvatarLogoSource, providerAvatarSize } from './providerAvatarIdentity';
import './provider-avatar.css';

export interface ProviderAvatarProps {
  name?: string | null;
  logoSrc?: string;
  size?: number;
  className?: string;
}

/** 图片失败后直接回退；更换图源时由key重新加载，不在列表中留下损坏图片。 */
function AvatarImage({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return failed ? fallback : <img src={src} alt="" decoding="async" draggable={false}
    referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

/** 统一第三方供应商头像；相邻名称提供可访问标签，不重复朗读装饰图像。 */
export function ProviderAvatar({ name, logoSrc, size = 20, className = '' }: ProviderAvatarProps) {
  const { initial, tone } = providerAvatarIdentity(name);
  const avatarSize = providerAvatarSize(size);
  const source = providerAvatarLogoSource(logoSrc);
  const fallback = initial || <Server size={Math.min(16, avatarSize - 4)} strokeWidth={1.5} />;
  return <span className={`provider-avatar inline-flex shrink-0 items-center justify-center rounded-md text-xs font-medium ${className}`.trim()}
    data-avatar-tone={initial ? tone : 'neutral'} aria-hidden="true"
    style={{ width: avatarSize, height: avatarSize, fontSize: Math.min(16, avatarSize * .55) }}>
    {source ? <AvatarImage key={source} src={source} fallback={fallback} /> : fallback}
  </span>;
}
