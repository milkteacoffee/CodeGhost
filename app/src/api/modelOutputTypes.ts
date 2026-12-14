import type { ModelCapabilities } from './providerConfigStore';
import { imageOnlyModelNotice } from './generation/protocols';

export const MODEL_OUTPUT_TYPES = ['text', 'image', 'video', 'audio-speech', 'audio-sfx'] as const;
export type ModelOutputType = typeof MODEL_OUTPUT_TYPES[number];
export const MODEL_OUTPUT_LABELS: Record<ModelOutputType, string> = {
  text: '文本', image: '画图', video: '视频', 'audio-speech': '音频 · 语音', 'audio-sfx': '音频 · 音效',
};
const KNOWN_OUTPUTS: Record<string, ModelOutputType> = {
  'gpt-4o-mini-tts': 'audio-speech', 'tts-1': 'audio-speech', 'tts-1-hd': 'audio-speech',
  'gemini-2.5-flash-image': 'image', 'wan2.6-image': 'image', 'wan2.6-t2v': 'video',
  'qwen3-tts-flash': 'audio-speech',
};

export function isModelOutputType(value: unknown): value is ModelOutputType {
  return MODEL_OUTPUT_TYPES.includes(value as ModelOutputType);
}

export function declaredModelOutputType(model: string, declaration?: ModelCapabilities, catalog?: ModelCapabilities): ModelOutputType | undefined {
  return declaredModelOutputTypes(model, declaration, catalog)?.[0];
}

export function normalizedModelOutputTypes(value: unknown): ModelOutputType[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > MODEL_OUTPUT_TYPES.length || !value.every(isModelOutputType)) return undefined;
  return MODEL_OUTPUT_TYPES.filter(type => value.includes(type));
}

export function declaredModelOutputTypes(model: string, declaration?: ModelCapabilities, catalog?: ModelCapabilities): ModelOutputType[] | undefined {
  if (imageOnlyModelNotice(model)) { return ['image']; }
  for (const [index, source] of [declaration, catalog].entries()) {
    const types = normalizedModelOutputTypes(source?.outputTypes);
    if (types) return types;
    if (isModelOutputType(source?.outputType)) {
      const native = index === 1 ? knownNativeModelOutputTypes(model) : undefined;
      return native?.includes(source.outputType) && source.outputType !== 'text' ? native : [source.outputType];
    }
  }
  return undefined;
}

export function knownNativeModelOutputTypes(model: string): ModelOutputType[] | undefined {
  const name = model.trim().toLowerCase().replace(/^[^/]+\//, '');
  if (/^gemini-[\w.-]+-image(?:-preview)?$/.test(name)) return ['text', 'image'];
  return undefined;
}

export function knownModelOutputType(model: string): ModelOutputType | undefined {
  const name = model.trim().toLowerCase().replace(/^[^/]+\//, '');
  if (imageOnlyModelNotice(model) || /^(?:gemini-[\w.-]+-image(?:-preview)?|wan[\w.-]*-(?:image|t2i)|qwen-image[\w.-]*|seedream[\w.-]*|cogview[\w.-]*|flux(?:[.-][\w.-]+)?)$/.test(name)) return 'image';
  if (/^(?:wan[\w.-]*-(?:t2v|i2v|r2v)|sora(?:[.-][\w.-]+)?|veo(?:[.-][\w.-]+)?|seedance[\w.-]*)$/.test(name)) return 'video';
  if (/^(?:qwen[\w.-]*-tts[\w.-]*|cosyvoice[\w.-]*)$/.test(name)) return 'audio-speech';
  return Object.hasOwn(KNOWN_OUTPUTS, name) ? KNOWN_OUTPUTS[name] : undefined;
}

export function configuredModelOutputType(model: string, declaration?: ModelCapabilities, catalog?: ModelCapabilities): ModelOutputType {
  return declaredModelOutputTypes(model, declaration, catalog)?.[0] ?? knownNativeModelOutputTypes(model)?.[0] ?? knownModelOutputType(model) ?? 'text';
}
