import { approvedHttpModelUrl } from '../modelTransport';
import { persistentStorage } from '../persistentKv';
import { getEndpointHealth } from '../providerHealth';
import { validateWebContextUrl } from '../webContext';
import { AUDIO_FORMATS } from '../audioAttachments';
import type { GenerationEndpoint, GenerationEndpointKind } from './types';
import { generationVideoMapping, validateGenerationPolling } from './polling';
import { normalizeGenerationBaseUrl } from './protocols';
import { withNativeModelEndpoints } from './nativeEndpoints';

const STORAGE_KEY = 'codeghost.generation-endpoints.v1';
export const GENERATION_CHANGED = 'codeghost-generation-changed';
export const GENERATION_PRESETS: GenerationEndpoint[] = [
  { id: 'openai-image', label: 'OpenAI 图像', kind: 'image', shape: 'openai-images', baseUrl: 'https://api.openai.com/v1', models: ['gpt-image-1.5'], enabled: false, verified: false, limits: { sizes: ['1024x1024', '1536x1024', '1024x1536'], maxBatch: 24 } },
  { id: 'openai-speech', label: 'OpenAI 语音', kind: 'audio-speech', shape: 'openai-speech', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini-tts'], enabled: false, verified: false, limits: { voices: ['alloy', 'coral', 'nova'], maxBatch: 24 } },
  { id: 'gemini-image', label: 'Google Imagen', kind: 'image', shape: 'gemini-image', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: ['imagen-4.0-generate-001'], enabled: false, verified: false },
  { id: 'gemini-native-image', label: 'Gemini 原生图片（文生图/参考图）', kind: 'image', shape: 'gemini-content-image', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: ['gemini-2.5-flash-image'], enabled: false, verified: false },
  { id: 'qwen-image', label: '百炼万相（同步图像）', kind: 'image', shape: 'qwen-wanx', baseUrl: 'https://dashscope.aliyuncs.com', models: ['wan2.6-image'], enabled: false, verified: false, limits: { sizes: ['1024x1024'], maxBatch: 24 } },
  { id: 'qwen-speech', label: '百炼 Qwen3-TTS（非 CosyVoice/音效）', kind: 'audio-speech', shape: 'qwen-speech', baseUrl: 'https://dashscope.aliyuncs.com', models: ['qwen3-tts-flash'], enabled: false, verified: false, limits: { voices: ['Cherry'], maxBatch: 24 }, downloadHosts: ['dashscope-result-bj.oss-cn-beijing.aliyuncs.com'] },
  { id: 'qwen-video', label: '百炼万相视频（须核对地域/工作空间）', kind: 'video', shape: 'qwen-video', baseUrl: 'https://dashscope.aliyuncs.com', models: ['wan2.6-t2v'], enabled: false, verified: false, limits: { sizes: ['1280x720'], maxSeconds: 15, maxBatch: 1 }, downloadHosts: ['dashscope-result-bj.oss-cn-beijing.aliyuncs.com', 'dashscope-result-bj.oss-accelerate.aliyuncs.com'] },
  { id: 'volc-image', label: '火山方舟图像', kind: 'image', shape: 'volc-visual', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], enabled: false, verified: false },
  { id: 'zhipu-image', label: '智谱 CogView（需填写映射）', kind: 'image', shape: 'custom', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: [], enabled: false, verified: false },
  { id: 'minimax-sfx', label: 'MiniMax 音效（需填写映射）', kind: 'audio-sfx', shape: 'custom', baseUrl: 'https://api.minimax.io/v1', models: [], enabled: false, verified: false },
  { id: 'siliconflow-image', label: '硅基流动图像（需填写映射）', kind: 'image', shape: 'custom', baseUrl: 'https://api.siliconflow.cn/v1', models: [], enabled: false, verified: false },
  { id: 'openrouter-image', label: 'OpenRouter 图片（需选择生图模型）', kind: 'image', shape: 'openrouter-image', baseUrl: 'https://openrouter.ai/api/v1', models: [], enabled: false, verified: false },
  { id: 'openai-transcription', label: 'OpenAI ASR 转写（须配置模型）', kind: 'audio-transcription', shape: 'openai-transcription', baseUrl: 'https://api.openai.com/v1', models: [], enabled: false, verified: false, limits: { audioFormats: ['mp3', 'wav', 'm4a', 'ogg'] } },
];
const KINDS: GenerationEndpointKind[] = ['image', 'image-edit', 'audio-speech', 'audio-sfx', 'video', 'audio-transcription'];
const SHAPES = ['openai-images', 'openai-speech', 'openai-transcription', 'openai-chat-image', 'openai-responses-image', 'openai-chat-audio', 'gemini-image', 'gemini-content-image', 'openrouter-image', 'qwen-wanx', 'qwen-speech', 'qwen-video', 'volc-visual', 'custom'];
export function generationHealthKey(id: string): string { return `gen::${id}`; }
export function generationCredentialId(endpoint: GenerationEndpoint): string { return endpoint.providerId || generationHealthKey(endpoint.id); }
export function publicGenerationUrl(value: string, insecureHttpOrigin = ''): string {
  const candidate = new URL(value);
  if (approvedHttpModelUrl(candidate, insecureHttpOrigin)) {
    return candidate.href.replace(/\/$/, '');
  }
  const parsed = new URL(validateWebContextUrl(value));
  if (parsed.protocol !== 'https:' || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error('生成端点需公开 HTTPS 或已确认的 HTTP，不能带凭据、查询参数或片段');
  return parsed.href.replace(/\/$/, '');
}
export function validateGenerationEndpoint(input: GenerationEndpoint, options?: { allowProtocolMismatch: boolean }): GenerationEndpoint {
  if (!input || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(input.id)) throw new Error('生成端点 ID 无效');
  if (!KINDS.includes(input.kind) || !SHAPES.includes(input.shape)) throw new Error('生成种类或请求形态无效');
  if (['gemini-content-image', 'openrouter-image', 'openai-chat-image', 'openai-responses-image'].includes(input.shape) && !['image', 'image-edit'].includes(input.kind)) throw new Error('原生图像接口仅用于图片生成或参考图编辑');
  if (!input.label?.trim() || input.label.length > 100 || typeof input.enabled !== 'boolean') throw new Error('生成端点名称或启用状态无效');
  if (input.providerId && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(input.providerId)) throw new Error('凭据引用无效');
  if (!Array.isArray(input.models) || input.models.length > 64 || input.models.some(model => typeof model !== 'string' || !model.trim() || model.length > 160)) throw new Error('模型列表无效');
  if (input.enabled && !input.models.length) throw new Error('启用前须明确配置模型，不猜测模型');
  if (input.kind === 'audio-speech' && !['openai-speech', 'openai-chat-audio', 'qwen-speech', 'custom'].includes(input.shape)) throw new Error('该请求形态不支持语音');
  if ((input.kind === 'audio-sfx' && input.shape !== 'custom') || (input.kind === 'video' && !['qwen-video', 'custom'].includes(input.shape))) throw new Error('该种类需要显式自定义映射；不猜测供应商协议');
  if (['openai-speech', 'openai-chat-audio', 'qwen-speech'].includes(input.shape) && input.kind !== 'audio-speech') throw new Error('语音接口不能用于其它种类');
  if (input.shape === 'qwen-video' && input.kind !== 'video') throw new Error('百炼视频接口不能用于其它种类');
  if (['qwen-speech', 'qwen-video'].includes(input.shape) && input.custom) throw new Error('百炼内置协议不能覆盖自定义映射');
  const transcription = input.kind === 'audio-transcription';
  if (transcription && !['openai-transcription', 'custom'].includes(input.shape)) throw new Error('ASR 必须使用转写接口或显式自定义映射');
  if (input.shape === 'openai-transcription' && !transcription) throw new Error('ASR 转写接口不能用于生成素材');
  if (input.kind === 'image-edit' && !['openai-images', 'openai-chat-image', 'openai-responses-image', 'gemini-content-image', 'openrouter-image', 'qwen-wanx', 'volc-visual', 'custom'].includes(input.shape)) throw new Error('该形态不支持参考图');
  const limits = input.limits && { ...input.limits };
  if (limits?.audioFormats !== undefined && (!Array.isArray(limits.audioFormats) || !limits.audioFormats.length
    || limits.audioFormats.length > AUDIO_FORMATS.length || limits.audioFormats.some(format => !AUDIO_FORMATS.includes(format)))) {
    throw new Error('ASR 音频格式白名单必须为 mp3/wav/m4a/ogg 的非空子集');
  }
  if (transcription && input.shape === 'custom' && input.enabled && !limits?.audioFormats?.length) {
    throw new Error('自定义 ASR 启用前须明确配置音频格式白名单');
  }
  for (const values of [limits?.sizes, limits?.voices]) if (values && (!Array.isArray(values) || values.length > 64 || values.some(value => typeof value !== 'string' || !value.trim() || value.length > 100))) throw new Error('尺寸或音色限制无效');
  if (limits?.maxBatch !== undefined && (!Number.isInteger(limits.maxBatch) || limits.maxBatch < 1 || limits.maxBatch > 24)) throw new Error('单次批量上限为1至24');
  if (limits?.maxSeconds !== undefined && (!Number.isFinite(limits.maxSeconds) || limits.maxSeconds <= 0 || limits.maxSeconds > 600)) throw new Error('时长上限必须在600秒内');
  let pricing: GenerationEndpoint['pricing'];
  const downloadHosts = input.downloadHosts?.map(host => host.toLowerCase());
  if (downloadHosts && (downloadHosts.length > 16 || downloadHosts.some(host => !/^(?:\*\.)?[a-z0-9](?:[a-z0-9.-]{0,248}[a-z0-9])?$/.test(host) || !host.includes('.') || host.includes('..') || /^\d[\d.]+$/.test(host)))) throw new Error('产物下载域名白名单无效；最多16项，仅允许域名或*.子域后缀');
  if (input.pricing) {
    const { amount, currency, unit, multiplier } = input.pricing;
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000 || !['CNY', 'USD'].includes(currency) || !['artifact', '1000-characters', 'second'].includes(unit)) throw new Error('生成计价配置无效');
    if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier <= 0)) throw new Error('生成模型倍率必须为大于 0 的有限数值');
    pricing = { amount, currency, unit, ...(multiplier !== undefined ? { multiplier } : {}) };
    if (transcription && unit === '1000-characters') throw new Error('ASR 不允许按尚未转写出的字符数预估费用');
  }
  let custom: GenerationEndpoint['custom'];
  if (input.custom) {
    const { route, auth, body, output, reference, transparent, polling } = input.custom;
    if (!/^\/[a-zA-Z0-9_./:-]+$/.test(route) || route.includes('..') || route.startsWith('//')) throw new Error('自定义接口必须是同源相对路径');
    if (!['bearer', 'x-api-key', 'x-goog-api-key'].includes(auth) || !body || typeof body !== 'object' || Array.isArray(body)) throw new Error('自定义认证或请求体无效');
    const serialized = JSON.stringify(body);
    if (serialized.length > 16384 || /"(?:__proto__|prototype|constructor|api_key|apiKey|authorization|access_token)"|sk-[a-zA-Z0-9]{12}/i.test(serialized)) throw new Error('自定义模板禁止凭据、原型字段或超大内容；密钥仅存系统凭据库');
    if (!output || !['base64', 'url', 'binary', 'text'].includes(output.encoding) || (output.encoding !== 'binary' && !/^[a-zA-Z0-9_.]{1,180}$/.test(output.field || ''))) throw new Error('自定义响应映射无效');
    if (transcription !== (output.encoding === 'text')) throw new Error('ASR 必须映射文本字段，素材生成不能映射文本');
    if (transcription && (!/"\$audio_(?:base64|data_url)"/.test(serialized) || !serialized.includes('"$model"'))) {
      throw new Error('自定义 ASR 模板必须包含 $audio_base64 或 $audio_data_url，以及 $model');
    }
    if (polling !== undefined && (input.kind !== 'video' || input.shape !== 'custom' || !['base64', 'url'].includes(output.encoding))) {
      throw new Error('异步轮询仅用于自定义视频，最终产物须明确映射base64或URL');
    }
    custom = { route, auth, body: JSON.parse(serialized), output: { encoding: output.encoding, field: output.field },
      reference: reference === true, transparent: transparent === true,
      polling: polling !== undefined ? validateGenerationPolling(polling) : undefined };
  }
  if (input.enabled && input.shape === 'custom' && !custom) throw new Error('自定义端点启用前必须填写请求与响应映射');
  return { id: input.id, providerId: input.providerId || undefined, ...(input.managedByModel === true ? { managedByModel: true } : {}), kind: input.kind, label: input.label.trim(), shape: input.shape,
    insecureHttpOrigin: input.insecureHttpOrigin || undefined,
    baseUrl: normalizeGenerationBaseUrl(publicGenerationUrl(input.baseUrl, input.insecureHttpOrigin), input.shape, !options?.allowProtocolMismatch, input.insecureHttpOrigin), models: [...new Set(input.models.map(model => model.trim()))], enabled: input.enabled, verified: false, downloadHosts, limits, pricing, custom };
}
export function getGenerationEndpoints(): GenerationEndpoint[] {
  const raw = persistentStorage.getItem(STORAGE_KEY);
  if (!raw) return withNativeModelEndpoints([]).map(endpoint => validateGenerationEndpoint(endpoint));
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > 32) throw new Error();
    const endpoints = parsed.map(endpoint => validateGenerationEndpoint(endpoint, { allowProtocolMismatch: true }));
    if (new Set(endpoints.map(endpoint => endpoint.id)).size !== endpoints.length) throw new Error();
    return withNativeModelEndpoints(endpoints).map(endpoint => validateGenerationEndpoint(endpoint, { allowProtocolMismatch: true }));
  } catch { throw new Error('生成配置损坏或不兼容；请在设置中修复，当前不生成文件'); }
}
export function saveGenerationEndpoints(endpoints: GenerationEndpoint[]): void {
  if (endpoints.length > 32 || new Set(endpoints.map(endpoint => endpoint.id)).size !== endpoints.length) throw new Error('端点最多32个且ID不可重复');
  persistentStorage.setItem(STORAGE_KEY, JSON.stringify(endpoints.filter(endpoint => !endpoint.managedByModel).map(endpoint => validateGenerationEndpoint(endpoint))));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event(GENERATION_CHANGED));
}
export function listGenerationEndpoints() {
  return getGenerationEndpoints().filter(endpoint => endpoint.enabled).map(endpoint => ({ id: endpoint.id, label: endpoint.label, kind: endpoint.kind,
    shape: endpoint.shape, models: endpoint.models, limits: endpoint.limits, pricing: endpoint.pricing, verified: false,
    health: getEndpointHealth(generationHealthKey(endpoint.id)).status, reference: supportsReference(endpoint),
    asynchronous: Boolean(generationVideoMapping(endpoint)?.polling) }));
}
export function supportsReference(endpoint: GenerationEndpoint): boolean {
  return ['image', 'image-edit'].includes(endpoint.kind)
    && (['openai-images', 'openai-chat-image', 'openai-responses-image', 'gemini-content-image', 'openrouter-image', 'qwen-wanx', 'volc-visual'].includes(endpoint.shape) || endpoint.custom?.reference === true);
}
