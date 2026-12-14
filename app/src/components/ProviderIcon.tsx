import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono';
import Anthropic from '@lobehub/icons/es/Anthropic/components/Mono';
import Gemini from '@lobehub/icons/es/Gemini/components/Mono';
import DeepSeek from '@lobehub/icons/es/DeepSeek/components/Mono';
import Kimi from '@lobehub/icons/es/Kimi/components/Mono';
import Qwen from '@lobehub/icons/es/Qwen/components/Mono';
import Zhipu from '@lobehub/icons/es/Zhipu/components/Mono';
import Doubao from '@lobehub/icons/es/Doubao/components/Mono';
import Minimax from '@lobehub/icons/es/Minimax/components/Mono';
import Baidu from '@lobehub/icons/es/Baidu/components/Mono';
import Hunyuan from '@lobehub/icons/es/Hunyuan/components/Mono';
import Spark from '@lobehub/icons/es/Spark/components/Mono';
import Yi from '@lobehub/icons/es/Yi/components/Mono';
import Baichuan from '@lobehub/icons/es/Baichuan/components/Mono';
import Ollama from '@lobehub/icons/es/Ollama/components/Mono';
import Claude from '@lobehub/icons/es/Claude/components/Mono';
import { PROVIDERS } from '../data/providers';
import { ProviderAvatar, type ProviderAvatarProps } from './ProviderAvatar';
import { providerAvatarLogoSource, providerAvatarSize } from './providerAvatarIdentity';
import { providerIconColorStyle, type ProviderIconVariant } from './providerIconPalette';
import './provider-icon.css';

const PROVIDER_ICONS = { openai: OpenAI, anthropic: Anthropic, gemini: Gemini, deepseek: DeepSeek,
  kimi: Kimi, qwen: Qwen, zhipu: Zhipu, doubao: Doubao, minimax: Minimax, baidu: Baidu,
  hunyuan: Hunyuan, spark: Spark, yi: Yi, baichuan: Baichuan, ollama: Ollama, claude: Claude };

export interface ProviderIconProps extends ProviderAvatarProps {
  provider: string;
  variant?: ProviderIconVariant;
}

/** 品牌SVG、名称头像和自定义图片共用入口；单色继承邻接文字，彩色按宿主色阶适配。 */
export function ProviderIcon({ provider, name, size = 16, variant = 'color', logoSrc, className = '' }: ProviderIconProps) {
  const Icon = Object.hasOwn(PROVIDER_ICONS, provider)
    ? PROVIDER_ICONS[provider as keyof typeof PROVIDER_ICONS] : undefined;
  const iconSize = providerAvatarSize(size);
  const displayName = name ?? PROVIDERS.find(item => item.id === provider)?.name;
  return <span className={`provider-icon provider-brand-icon brand-icon inline-flex shrink-0 items-center justify-center ${className}`.trim()}
    data-provider-brand={provider} data-brand-variant={variant} aria-hidden="true"
    style={{ ...providerIconColorStyle(provider), width: iconSize, height: iconSize }}>
    {Icon && !providerAvatarLogoSource(logoSrc) ? <Icon size={iconSize} />
      : <ProviderAvatar name={displayName} size={iconSize} logoSrc={logoSrc} />}
  </span>;
}
