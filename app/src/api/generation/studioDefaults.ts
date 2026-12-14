import type { Mode } from '../../data/types';
import { generationEndpointsForTarget, providerGenerationDraft, type ProviderGenerationTarget } from './connections';
import { getGenerationEndpoints } from './registry';
import { defaultGenerationOutput, type StudioInput } from './studio';
import type { GenerationEndpoint } from './types';

export const STUDIO_KINDS = ['image', 'audio-speech', 'audio-sfx', 'video'] as const;
export type StudioKind = typeof STUDIO_KINDS[number];
export const STUDIO_KIND_LABELS: Record<StudioKind, string> = {
  image: '图片', 'audio-speech': '语音', 'audio-sfx': '音效', video: '视频',
};
export interface StudioLaunch {
  workspacePath?: string; prompt?: string; sessionId?: string; mode?: Mode;
  initialKind?: StudioKind; initialTarget?: ProviderGenerationTarget; requestReview?: boolean;
}
export interface StudioCatalog { saved: GenerationEndpoint[]; endpoints: GenerationEndpoint[]; error: string }
const DEFAULT_VIDEO_SECONDS = 5;
const MIN_QWEN_VIDEO_SECONDS = 2;

export function readStudioCatalog(): StudioCatalog {
  try {
    const saved = getGenerationEndpoints();
    return { saved, endpoints: saved.filter(endpoint => endpoint.enabled && endpoint.kind !== 'audio-transcription'), error: '' };
  } catch (error) {
    return { saved: [], endpoints: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export function studioKind(endpoint: GenerationEndpoint): StudioKind {
  return endpoint.kind === 'image-edit' || endpoint.kind === 'audio-transcription' ? 'image' : endpoint.kind;
}

export function studioEndpointDefaults(endpoint?: GenerationEndpoint): Partial<StudioInput> {
  if (!endpoint) {
    return { endpointId: '', model: '', path: '', size: '', voice: '', seconds: undefined, referencePath: '' };
  }
  const exactSize = !['gemini-image', 'gemini-content-image', 'openrouter-image', 'openai-chat-image'].includes(endpoint.shape);
  const maximum = endpoint.limits?.maxSeconds;
  const duration = maximum ? Math.min(DEFAULT_VIDEO_SECONDS, Math.floor(maximum)) : undefined;
  const seconds = endpoint.shape === 'qwen-video'
    ? duration && duration >= MIN_QWEN_VIDEO_SECONDS ? duration : undefined
    : endpoint.shape === 'custom' && maximum ? Math.min(DEFAULT_VIDEO_SECONDS, maximum) : undefined;
  return { endpointId: endpoint.id, model: endpoint.models[0] || '', path: defaultGenerationOutput(endpoint),
    referencePath: '', size: exactSize ? endpoint.limits?.sizes?.[0] || '' : '',
    voice: endpoint.limits?.voices?.[0] || '', seconds };
}

export function initialStudioDraft(launch: StudioLaunch, catalog: StudioCatalog) {
  const target = launch.initialTarget;
  const matches = target ? generationEndpointsForTarget(catalog.endpoints, target) : [];
  const preferred = matches.length === 1 ? matches[0] : undefined;
  const kind = target?.kind || launch.initialKind || (target || catalog.endpoints.some(endpoint => studioKind(endpoint) === 'image')
    ? 'image' : catalog.endpoints[0] ? studioKind(catalog.endpoints[0]) : 'image');
  const candidates = catalog.endpoints.filter(endpoint => studioKind(endpoint) === kind);
  const endpoint = target ? preferred : candidates.length === 1 ? candidates[0] : undefined;
  const defaults = studioEndpointDefaults(endpoint);
  const input: StudioInput = { workspacePath: launch.workspacePath || '', sessionId: launch.sessionId,
    endpointId: '', model: '', path: '', ...defaults, prompt: launch.prompt?.slice(0, 4000) || '',
    ...(preferred && target?.model ? { model: target.model } : {}) };
  return { input, kind: kind as StudioKind, configuration: target ? providerGenerationDraft(target, catalog.saved) : undefined,
    configuring: Boolean(target && (target.configure || !matches.length)) };
}
