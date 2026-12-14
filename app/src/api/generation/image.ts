import type { AttachmentData } from '../attachments';
import { decodeGeneratedBase64 } from './media';
import { downloadGeneratedOutput, generationRequest, mappedOutput, responseField, responseJson } from './transport';
import type { PreparedGenerationItem } from './types';
import { customGeneration } from './custom';
import { generateMultimodalImage } from './multimodalImage';
import { generateNativeImage } from './nativeGeneration';

export async function generateImageBytes(item: PreparedGenerationItem, key: string, signal: AbortSignal, reference?: AttachmentData): Promise<Uint8Array> {
  const { endpoint, request } = item;
  const model = request.model!;
  if (endpoint.shape === 'custom') return customGeneration(item, key, signal, reference);
  if (['openai-chat-image', 'openai-responses-image'].includes(endpoint.shape)) return generateNativeImage(item, key, signal, reference);
  if (['gemini-content-image', 'openrouter-image'].includes(endpoint.shape)) return generateMultimodalImage(item, key, signal, reference);
  if (endpoint.shape === 'openai-images') {
    let body: FormData | Record<string, unknown>;
    const gptImage = model.startsWith('gpt-image-');
    if (reference) {
      const form = new FormData();
      form.set('model', model); form.set('prompt', request.prompt); form.set('n', '1');
      const bytes = decodeGeneratedBase64(reference.content);
      form.set('image', new Blob([bytes as BlobPart], { type: reference.mime }), reference.name);
      if (request.size) form.set('size', request.size);
      if (request.transparent) form.set('background', 'transparent');
      body = form;
    } else {
      body = { model, prompt: request.prompt, n: 1, ...(request.size ? { size: request.size } : {}),
        ...(request.transparent ? { background: 'transparent' } : {}), ...(gptImage ? { output_format: 'png' } : { response_format: 'b64_json' }) };
    }
    return mappedOutput(await generationRequest(endpoint, reference ? '/images/edits' : '/images/generations', body, key, signal), { encoding: 'base64', field: 'data.0.b64_json' }, signal);
  }
  if (endpoint.shape === 'gemini-image') {
    const response = await generationRequest(endpoint, `/models/${encodeURIComponent(model)}:predict`, {
      instances: [{ prompt: request.prompt }], parameters: { sampleCount: 1 },
    }, key, signal, 'x-goog-api-key');
    return mappedOutput(response, { encoding: 'base64', field: 'predictions.0.bytesBase64Encoded' }, signal);
  }
  if (endpoint.shape === 'qwen-wanx') {
    const content = [...(reference ? [{ image: `data:${reference.mime};base64,${reference.content}` }] : []), { text: request.prompt }];
    const response = await generationRequest(endpoint, '/api/v1/services/aigc/multimodal-generation/generation', {
      model, input: { messages: [{ role: 'user', content }] }, parameters: { n: 1, enable_interleave: false, ...(request.size ? { size: request.size.replace('x', '*') } : {}) },
    }, key, signal);
    const payload = await responseJson(response, signal);
    return downloadGeneratedOutput(responseField(payload, 'output.choices.0.message.content.0.image'), signal, endpoint);
  }
  if (endpoint.shape === 'volc-visual') {
    const response = await generationRequest(endpoint, '/images/generations', {
      model, prompt: request.prompt, response_format: 'b64_json', stream: false,
      ...(request.size ? { size: request.size } : {}), ...(reference ? { image: `data:${reference.mime};base64,${reference.content}` } : {}),
    }, key, signal);
    return mappedOutput(response, { encoding: 'base64', field: 'data.0.b64_json' }, signal);
  }
  throw new Error('图像请求形态未实现；不会落占位文件');
}
