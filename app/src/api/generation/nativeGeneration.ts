import type { AttachmentData } from '../attachments';
import { decodeGeneratedBase64 } from './media';
import { downloadGeneratedOutput, generationRequest, responseField, responseJson } from './transport';
import type { PreparedGenerationItem } from './types';

async function nativeImageBytes(value: unknown, item: PreparedGenerationItem, signal: AbortSignal): Promise<Uint8Array> {
  if (typeof value !== 'string' || !value) throw new Error('模型没有返回图片，未创建占位文件');
  if (value.startsWith('data:')) {
    const match = value.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) throw new Error('模型返回了不支持的图片类型或图片数据');
    return decodeGeneratedBase64(match[1]);
  }
  return downloadGeneratedOutput(value, signal, item.endpoint);
}

export async function generateNativeImage(item: PreparedGenerationItem, key: string, signal: AbortSignal, reference?: AttachmentData): Promise<Uint8Array> {
  const { endpoint, request } = item;
  if (endpoint.shape === 'openai-responses-image') {
    const content: unknown[] = [{ type: 'input_text', text: request.prompt }];
    if (reference) content.push({ type: 'input_image', image_url: `data:${reference.mime};base64,${reference.content}` });
    const response = await generationRequest(endpoint, '/responses', { model: request.model, stream: false,
      input: [{ role: 'user', content }], tools: [{ type: 'image_generation',
        ...(request.size ? { size: request.size } : {}), ...(request.transparent ? { background: 'transparent' } : {}) }],
      tool_choice: { type: 'image_generation' },
    }, key, signal);
    const payload = await responseJson(response, signal);
    if (['failed', 'incomplete', 'cancelled'].includes(String(responseField(payload, 'status')))) throw new Error('模型图片生成未完成，不将部分输出当作成功');
    const output = responseField(payload, 'output');
    const images = Array.isArray(output) ? output.filter(entry => entry?.type === 'image_generation_call') : [];
    if (images.length !== 1 || (images[0].status && images[0].status !== 'completed')) throw new Error('模型没有返回单张已完成图片，请核对原生生成权限');
    return decodeGeneratedBase64(images[0].result);
  }
  if (endpoint.shape !== 'openai-chat-image') throw new Error('不是原生对话图片协议');
  if (request.size || request.transparent) throw new Error('当前原生Chat图片协议不支持指定尺寸或透明背景，未发送请求');
  const content: unknown[] = [{ type: 'text', text: request.prompt }];
  if (reference) content.push({ type: 'image_url', image_url: { url: `data:${reference.mime};base64,${reference.content}` } });
  const response = await generationRequest(endpoint, '/chat/completions', {
    model: request.model, messages: [{ role: 'user', content }], modalities: ['text', 'image'], stream: false,
  }, key, signal);
  const payload = await responseJson(response, signal);
  const explicit = responseField(payload, 'choices.0.message.images');
  const parts = responseField(payload, 'choices.0.message.content');
  const images = Array.isArray(explicit) && explicit.length ? explicit : Array.isArray(parts)
    ? parts.filter(part => part?.type === 'image_url') : [];
  if (images.length !== 1) throw new Error('模型没有返回单张图片；请核对图片输出能力与权限，不自动改用其它模型');
  return nativeImageBytes(images[0]?.image_url?.url, item, signal);
}

export async function generateNativeAudio(item: PreparedGenerationItem, key: string, signal: AbortSignal): Promise<Uint8Array> {
  const { endpoint, request } = item;
  const response = await generationRequest(endpoint, '/chat/completions', {
    model: request.model, messages: [{ role: 'user', content: request.prompt }], modalities: ['text', 'audio'],
    audio: { voice: request.voice || endpoint.limits?.voices?.[0] || 'alloy',
      format: request.path.toLowerCase().endsWith('.wav') ? 'wav' : 'mp3' }, stream: false,
  }, key, signal);
  const payload = await responseJson(response, signal);
  return decodeGeneratedBase64(responseField(payload, 'choices.0.message.audio.data'));
}
