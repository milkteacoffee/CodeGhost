import type { AttachmentData } from '../attachments';
import { decodeGeneratedBase64 } from './media';
import { downloadGeneratedOutput, generationRequest, responseField, responseJson } from './transport';
import type { PreparedGenerationItem } from './types';

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function geminiImage(payload: unknown): Uint8Array {
  const parts = responseField(payload, 'candidates.0.content.parts');
  if (!Array.isArray(parts)) throw new Error('Gemini 未返回图片内容，请核对生图模型、权限或内容限制；不生成占位文件');
  for (const part of parts) {
    const image = part?.inlineData ?? part?.inline_data;
    if (!image) continue;
    if (!IMAGE_MIME_TYPES.has(image.mimeType ?? image.mime_type)) throw new Error('Gemini 返回了不支持的图片类型');
    return decodeGeneratedBase64(image.data);
  }
  throw new Error('Gemini 仅返回文本，没有生成图片；请核对模型、权限或内容限制');
}

export async function generateMultimodalImage(
  item: PreparedGenerationItem, key: string, signal: AbortSignal, reference?: AttachmentData,
): Promise<Uint8Array> {
  const { endpoint, request } = item;
  if (endpoint.shape === 'gemini-content-image') {
    const parts: unknown[] = [{ text: request.prompt }];
    if (reference) parts.push({ inlineData: { mimeType: reference.mime, data: reference.content } });
    const response = await generationRequest(endpoint, `/models/${encodeURIComponent(request.model!)}:generateContent`, {
      contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      ...(item.cachedContent?{cachedContent:item.cachedContent}:{}),
    }, key, signal, 'x-goog-api-key');
    return geminiImage(await responseJson(response, signal));
  }
  if (endpoint.shape !== 'openrouter-image') throw new Error('不支持的原生图片协议');
  const response = await generationRequest(endpoint, '/images', {
    model: request.model, prompt: request.prompt, output_format: 'png',
    ...(reference ? { input_references: [{ type: 'image', image_url: `data:${reference.mime};base64,${reference.content}` }] } : {}),
  }, key, signal);
  const payload = await responseJson(response, signal);
  const base64 = responseField(payload, 'data.0.b64_json');
  if (typeof base64 === 'string' && base64) return decodeGeneratedBase64(base64);
  const url = responseField(payload, 'data.0.url');
  if (typeof url !== 'string' || !url) throw new Error('OpenRouter 未返回图片，请核对所选模型是否支持图片输出');
  return downloadGeneratedOutput(url, signal, endpoint);
}
