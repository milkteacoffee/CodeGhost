import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono';
import Claude from '@lobehub/icons/es/Claude/components/Mono';
import DeepSeek from '@lobehub/icons/es/DeepSeek/components/Mono';
import ZAI from '@lobehub/icons/es/ZAI/components/Mono';
import Gemini from '@lobehub/icons/es/Gemini/components/Mono';
import Qwen from '@lobehub/icons/es/Qwen/components/Mono';
import Kimi from '@lobehub/icons/es/Kimi/components/Mono';
import Minimax from '@lobehub/icons/es/Minimax/components/Mono';
import Grok from '@lobehub/icons/es/Grok/components/Mono';
import Meta from '@lobehub/icons/es/Meta/components/Mono';
import Mistral from '@lobehub/icons/es/Mistral/components/Mono';
import { modelBrand, modelBrandFallback, modelBrandIconSize } from './modelBrand';
import { providerIconColorStyle, type ProviderIconVariant } from './providerIconPalette';
import './model-brand-icon.css';
import './provider-icon.css';

// 直接引用单个SVG组件，避免ModelIcon总入口连带全部品牌或额外UI运行时。
const BRAND_ICONS = {
  openai: OpenAI, claude: Claude, deepseek: DeepSeek, zai: ZAI, gemini: Gemini,
  qwen: Qwen, kimi: Kimi, minimax: Minimax, grok: Grok, meta: Meta, mistral: Mistral,
};

/** 统一模型系列标识；图标随客户端离线提供，邻接模型名称负责可访问名称。 */
export function ModelBrandIcon({ modelId, size = 20, variant = 'color', className = '' }: {
  modelId: string; size?: number; className?: string; variant?: ProviderIconVariant;
}) {
  const brand = modelBrand(modelId);
  const Icon = brand ? BRAND_ICONS[brand] : undefined;
  const iconSize = modelBrandIconSize(size);
  return <span className={`model-brand-icon ${Icon ? 'brand-icon' : 'is-fallback'} ${className}`.trim()}
    data-model-brand={brand ?? 'unknown'} data-brand-variant={variant} aria-hidden="true"
    style={{ ...providerIconColorStyle(brand ?? ''), width: iconSize, height: iconSize, fontSize: iconSize * .5 }}>
    {Icon ? <Icon size={iconSize} /> : modelBrandFallback(modelId)}
  </span>;
}
