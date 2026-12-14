import type { CSSProperties } from 'react';

export type ProviderIconVariant = 'color' | 'mono';

// 品牌原色与主题混色分开；深浅及IDE自定义主题都以真实前景色调整对比度。
export const PROVIDER_ICON_COLORS: Readonly<Record<string, string>> = {
  ollama: '#0268CA', anthropic: '#D97757', claude: '#D97757', gemini: '#8E75B2',
  deepseek: '#5786FE', qwen: '#6950EF', minimax: '#E73562', openai: '#10A37F',
  kimi: '#6B73FF', zhipu: '#385BF5', zai: '#385BF5', doubao: '#3B82F6', baidu: '#306CFF',
  hunyuan: '#0057FF', spark: '#0785FF', yi: '#8B5CF6', baichuan: '#E79A3D',
};

/** 已知品牌只按明确ID映射颜色，未知渠道继续使用其名称头像。 */
export function providerIconColorStyle(provider: string): CSSProperties & { '--brand-color'?: string } {
  return Object.hasOwn(PROVIDER_ICON_COLORS, provider) ? { '--brand-color': PROVIDER_ICON_COLORS[provider] } : {};
}
