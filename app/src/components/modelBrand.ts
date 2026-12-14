export type ModelBrand = 'openai' | 'claude' | 'deepseek' | 'zai' | 'gemini'
  | 'qwen' | 'kimi' | 'minimax' | 'grok' | 'meta' | 'mistral';

const MODEL_BRANDS: ReadonlyArray<readonly [ModelBrand, RegExp]> = [
  ['openai', /^(?:(?:gpt|chatgpt|codex)(?:[-_.]|$)|o[1-9]\d*(?:[-_.]|$))/],
  ['claude', /^claude(?:[-_.]|$)/],
  ['deepseek', /^deepseek(?:[-_.]|$)/],
  ['zai', /^(?:glm|chatglm)(?:\d|[-_.]|$)/],
  ['gemini', /^gemini(?:[-_.]|$)/],
  ['qwen', /^(?:qwen|qwq)(?:\d|[-_.]|$)/],
  ['kimi', /^(?:kimi|moonshot)(?:[-_.]|$)/],
  ['minimax', /^(?:minimax(?:[-_.]|$)|abab\d)/],
  ['grok', /^grok(?:[-_.]|$)/],
  ['meta', /^(?:meta[-_.])?llama(?:\d|[-_.]|$)/],
  ['mistral', /^(?:mistral|mixtral|codestral|devstral|ministral)(?:\d|[-_.]|$)/],
];
const DEFAULT_ICON_SIZE = 20;
const MIN_ICON_SIZE = 12;
const MAX_ICON_SIZE = 48;

/** 只按明确的模型系列匹配品牌，不以兼容协议或中转站域名推断厂商。 */
export function modelBrand(modelId: string): ModelBrand | undefined {
  const model = modelId.trim().toLowerCase().split('/').at(-1) ?? '';
  const normalized = model.replace(/^(?:openai|anthropic|google|alibaba|z-ai|zhipu)[.:]/, '');
  return MODEL_BRANDS.find(([, pattern]) => pattern.test(normalized))?.[0];
}

/** 未识别或自定义模型显示一个可读字符；空值使用问号，避免产生空白入口。 */
export function modelBrandFallback(modelId: string): string {
  const model = modelId.trim().split('/').at(-1)?.trim() ?? '';
  return Array.from(model)[0]?.toLocaleUpperCase('en-US') ?? '?';
}

/** 将异常尺寸限制在图标范围，正常的16/20px调用不受影响。 */
export function modelBrandIconSize(size: number): number {
  return Number.isFinite(size) ? Math.min(MAX_ICON_SIZE, Math.max(MIN_ICON_SIZE, size)) : DEFAULT_ICON_SIZE;
}
