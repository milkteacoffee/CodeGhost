import type { TaskArtifact } from '../artifacts';
import { classifyPreview, isGeneratedVideoPreviewEligible } from '../artifactPreview';
import type { ToolCall } from '../tools';
import { approveGenerationPlan, executeGenerationCall, prepareGenerationCall } from './pipeline';
import { getGenerationEndpoints } from './registry';
import type { GenerationEndpoint, GenerationPlan, GenerationResult } from './types';
import { resolveGenerationPricing } from '../modelGenerationConfig';

export interface StudioInput {
  workspacePath: string; endpointId: string; model: string; prompt: string; path: string;
  referencePath?: string; size?: string; voice?: string; seconds?: number;
  sessionId?: string;
}
export interface StudioReview { workspacePath: string; sessionId?: string; call: ToolCall; plan: GenerationPlan }
const pendingReviews = new WeakSet<StudioReview>();

export function defaultGenerationOutput(endpoint: GenerationEndpoint): string {
  const extension = endpoint.kind === 'video' ? 'mp4'
    : endpoint.kind.startsWith('audio-') ? endpoint.shape === 'qwen-speech' ? 'wav' : 'mp3' : 'png';
  return `assets/generated-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${extension}`;
}

export function prepareStudioGeneration(input: StudioInput): StudioReview {
  if (!input.workspacePath.trim()) throw new Error('请先选择素材保存目录；未发送生成请求');
  const endpoint = getGenerationEndpoints().find(entry => entry.id === input.endpointId && entry.enabled);
  if (!endpoint) throw new Error('所选模型尚无已启用的生成端点（含原生模型路由），请在设置 → 模型核对输出能力与供应商协议；无需重复配置密钥');
  if (endpoint.kind === 'audio-transcription') throw new Error('转写端点不能生成素材');
  if (!input.model.trim()) throw new Error('请选择生成模型');
  const audio = endpoint.kind === 'audio-speech' || endpoint.kind === 'audio-sfx';
  const call: ToolCall = { name: endpoint.kind === 'video' ? 'generate_video' : audio ? 'generate_audio' : 'generate_image',
    arguments: { path: input.path, prompt: input.prompt, endpoint_id: endpoint.id, model: input.model,
      ...(input.referencePath ? { reference_path: input.referencePath } : {}),
      ...(input.size ? { size: input.size } : {}), ...(input.voice ? { voice: input.voice } : {}),
      ...(input.seconds !== undefined ? { seconds: input.seconds } : {}),
      ...(audio ? { mode: endpoint.kind === 'audio-sfx' ? 'sfx' : 'speech' } : {}) },
  };
  const plan = prepareGenerationCall(call);
  Object.freeze(call.arguments); Object.freeze(call);
  const review = Object.freeze({ workspacePath: input.workspacePath, sessionId: input.sessionId, call, plan });
  pendingReviews.add(review);
  return review;
}

export async function executeStudioGeneration(review: StudioReview, signal: AbortSignal): Promise<GenerationResult> {
  if (!pendingReviews.delete(review)) return { success: false, error: '本次确认已使用或无效，请重新确认费用与文件；未请求生成端点' };
  signal.throwIfAborted();
  const current = getGenerationEndpoints().find(endpoint => endpoint.id === review.plan.items[0].endpoint.id);
  if (!current || JSON.stringify(resolveGenerationPricing(current, review.plan.items[0].request.model!)) !== JSON.stringify(review.plan.items[0].endpoint)) {
    return { success: false, error: '生成配置已变化，请重新确认费用、地址与文件；未请求生成端点' };
  }
  return executeGenerationCall(review.call, { workspacePath: review.workspacePath, sessionId: review.sessionId, signal, approval: approveGenerationPlan(review.plan) });
}

export function studioArtifacts(result: GenerationResult): TaskArtifact[] {
  return (result.result?.succeeded ?? []).map(artifact => ({
    id: `generation:${artifact.sha256}:${artifact.path}`, kind: 'change', title: artifact.path,
    path: artifact.path, status: 'ok', generated: artifact,
    preview: isGeneratedVideoPreviewEligible(artifact.path, artifact) ? 'video' : classifyPreview(artifact.path).kind,
  }));
}
