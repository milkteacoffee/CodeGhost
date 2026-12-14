import type { AttachmentData } from '../attachments';
import { generationRequest, mappedOutput } from './transport';
import type { PreparedGenerationItem } from './types';

export function renderGenerationTemplate(value: unknown, variables: Record<string, unknown>, depth = 0): unknown {
  if (depth > 8) throw new Error('自定义模板嵌套超过8层');
  if (typeof value === 'string' && value.startsWith('$')) {
    if (!Object.hasOwn(variables, value)) throw new Error(`未知模板变量 ${value.slice(0, 50)}`);
    if (variables[value] === undefined) throw new Error(`缺少模板变量 ${value}`);
    return variables[value];
  }
  if (Array.isArray(value)) return value.map(entry => renderGenerationTemplate(entry, variables, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renderGenerationTemplate(entry, variables, depth + 1)]));
  return value;
}
export async function customGeneration(item: PreparedGenerationItem, key: string, signal: AbortSignal, reference?: AttachmentData): Promise<Uint8Array> {
  const mapping = item.endpoint.custom;
  if (!mapping) throw new Error('自定义端点缺少显式映射');
  const request = item.request;
  const body = renderGenerationTemplate(mapping.body, { $model: request.model, $prompt: request.prompt, $size: request.size,
    $voice: request.voice, $seconds: request.seconds, $transparent: request.transparent ?? false,
    $reference_base64: reference?.content, $reference_data_url: reference ? `data:${reference.mime};base64,${reference.content}` : undefined });
  return mappedOutput(await generationRequest(item.endpoint, mapping.route, body, key, signal, mapping.auth), mapping.output, signal, item.endpoint);
}
