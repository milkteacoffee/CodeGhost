import { approvedHttpModelUrl } from '../modelTransport';
import type { GenerationEndpoint, GenerationEndpointKind, GenerationShape } from './types';

const IMAGE_KINDS: GenerationEndpointKind[] = ['image', 'image-edit'];
const PROTOCOLS: Record<GenerationShape, { label: string; kinds: GenerationEndpointKind[]; route: string }> = {
  'openai-chat-image': { label: '模型原生图片输出 · Chat Completions', kinds: IMAGE_KINDS, route: '/chat/completions' },
  'openai-responses-image': { label: '模型原生图片输出 · Responses', kinds: IMAGE_KINDS, route: '/responses' },
  'openai-chat-audio': { label: '模型原生音频输出 · Chat Completions', kinds: ['audio-speech'], route: '/chat/completions' },
  'openai-images': { label: 'OpenAI Images · /images/generations、/images/edits', kinds: IMAGE_KINDS,
    route: '/images/generations' },
  'gemini-image': { label: 'Google Imagen · :predict', kinds: ['image'], route: '/models/$model:predict' },
  'gemini-content-image': { label: 'Gemini 原生生图 · :generateContent', kinds: IMAGE_KINDS,
    route: '/models/$model:generateContent' },
  'openrouter-image': { label: 'OpenRouter Images · /images', kinds: IMAGE_KINDS, route: '/images' },
  'qwen-wanx': { label: '百炼万相 · 同步图像', kinds: IMAGE_KINDS,
    route: '/api/v1/services/aigc/multimodal-generation/generation' },
  'volc-visual': { label: '火山方舟 · Images', kinds: IMAGE_KINDS, route: '/images/generations' },
  'openai-speech': { label: 'OpenAI Speech · /audio/speech', kinds: ['audio-speech'], route: '/audio/speech' },
  'openai-transcription': { label: 'OpenAI ASR · /audio/transcriptions', kinds: ['audio-transcription'],
    route: '/audio/transcriptions' },
  'qwen-speech': { label: '百炼 Qwen3-TTS · REST', kinds: ['audio-speech'],
    route: '/api/v1/services/aigc/multimodal-generation/generation' },
  'qwen-video': { label: '百炼万相 · 异步视频', kinds: ['video'],
    route: '/api/v1/services/aigc/video-generation/video-synthesis' },
  custom: { label: '自定义协议 · 显式请求/响应映射',
    kinds: [...IMAGE_KINDS, 'audio-speech', 'audio-sfx', 'video', 'audio-transcription'], route: '' },
};
const KNOWN_ROUTE = /\/(?:images\/(?:generations|edits)|images|chat\/completions|responses|messages|audio\/(?:speech|transcriptions)|models\/[^/]+:(?:predict|generateContent)|api\/v1\/services\/aigc\/(?:multimodal-generation\/generation|video-generation\/video-synthesis))$/;
const IMAGE_ONLY_MODEL = /(?:^|\/)(?:gpt-image-[a-z0-9][a-z0-9.-]*|dall-e-[23](?:-[a-z0-9.-]+)?|imagen-[a-z0-9][a-z0-9.-]*)$/i;

export function generationProtocols(kind: GenerationEndpointKind) {
  return Object.entries(PROTOCOLS).filter(([, definition]) => definition.kinds.includes(kind))
    .map(([shape, definition]) => ({ shape: shape as GenerationShape, label: definition.label }));
}

export function generationProtocolLabel(shape: GenerationShape): string {
  return PROTOCOLS[shape].label;
}

export function generationRoute(endpoint: GenerationEndpoint, reference = false): string {
  if (endpoint.shape === 'custom') { return endpoint.custom?.route || ''; }
  if (endpoint.shape === 'openai-images' && reference) { return '/images/edits'; }
  return PROTOCOLS[endpoint.shape].route.replace('$model', encodeURIComponent(endpoint.models[0] || '{model}'));
}

export function normalizeGenerationBaseUrl(value: string, shape: GenerationShape, strict = true, insecureHttpOrigin = ''): string {
  const url = new URL(value.trim());
  if ((url.protocol !== 'https:' && !approvedHttpModelUrl(url, insecureHttpOrigin)) || url.username || url.password || url.search || url.hash) {
    throw new Error('生成地址需 HTTPS 或已确认的 HTTP，不能含凭据、查询参数或片段');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  const known = url.pathname.match(KNOWN_ROUTE)?.[0];
  if (known && shape !== 'custom') {
    const route = PROTOCOLS[shape].route;
    const compatible = known === route || (shape === 'openai-images' && known === '/images/edits')
      || (route.includes('$model') && known.endsWith(route.split('$model')[1]));
    if (!compatible && strict) {
      throw new Error('地址中的接口路径与生成协议不匹配；请填写该协议的 Base URL 或完整接口地址');
    }
    if (compatible) { url.pathname = url.pathname.slice(0, -known.length); }
  }
  return url.href.replace(/\/$/, '');
}

export function generationRequestPreview(endpoint: GenerationEndpoint, reference = false): string {
  const route = generationRoute(endpoint, reference);
  if (!route) { return '请填写自定义协议的请求路径'; }
  return `POST ${normalizeGenerationBaseUrl(endpoint.baseUrl, endpoint.shape, true, endpoint.insecureHttpOrigin)}${route}`;
}

export function imageOnlyModelNotice(model: string): string | undefined {
  if (!IMAGE_ONLY_MODEL.test(model.trim())) { return undefined; }
  return `${model} 是图片生成专用模型，不能作为 Agent 工具编排模型。请在对话中选择该模型直接生成；如未配置，请在设置 → 模型选择图片生成协议。编程任务请使用支持工具调用的文本模型。未发送聊天请求。`;
}
