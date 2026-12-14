import { customGeneration, renderGenerationTemplate } from './custom';
import { generationRequest } from './transport';
import { generationVideoMapping, pollGeneratedVideo } from './polling';
import { validateQwenGeneration } from './qwen';
import type { PreparedGenerationItem } from './types';

export async function generateVideoBytes(item: PreparedGenerationItem, key: string, signal: AbortSignal): Promise<Uint8Array> {
  if (item.endpoint.shape === 'qwen-video') {
    validateQwenGeneration(item.request, item.endpoint);
    const mapping = generationVideoMapping(item.endpoint)!;
    const response = await generationRequest(item.endpoint, mapping.route, {
      model: item.request.model, input: { prompt: item.request.prompt },
      parameters: { size: item.request.size!.replace('x', '*'), duration: item.request.seconds,
        prompt_extend: false, watermark: true },
    }, key, signal);
    return pollGeneratedVideo(response, item.endpoint, key, signal);
  }
  if (item.endpoint.shape !== 'custom') throw new Error('视频需要显式配置请求与产物映射；没有猜测供应商协议');
  const mapping = item.endpoint.custom;
  if (!mapping?.polling) { return customGeneration(item, key, signal); }
  const body = renderGenerationTemplate(mapping.body, { $model: item.request.model, $prompt: item.request.prompt,
    $seconds: item.request.seconds, $transparent: false });
  const response = await generationRequest(item.endpoint, mapping.route, body, key, signal, mapping.auth);
  return pollGeneratedVideo(response, item.endpoint, key, signal);
}
