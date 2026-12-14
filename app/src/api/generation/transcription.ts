import type { AttachmentData } from '../attachments';
import { AUDIO_FORMATS, audioAttachmentBytes, validateAudioAttachment, type AudioFormat } from '../audioAttachments';
import { getApiKey } from '../keyring';
import { assertFreshGlobalUsageBudget, UsageBudgetExceeded, UsageBudgetUnavailable } from '../usageBudget';
import { classifyProviderFailure, failEndpoint, getEndpointHealth, succeedEndpoint } from '../providerHealth';
import { abortable } from '../requestDeadline';
import { renderGenerationTemplate } from './custom';
import { generationCredentialId, generationHealthKey, getGenerationEndpoints } from './registry';
import { boundedResponseBytes, generationRequest, responseField } from './transport';
import type { GenerationEndpoint } from './types';
import { recordGenerationUsage } from './usage';
import { accountGenerationLedger, generationAccountedCost } from './usageAccounting';
import { captureGenerationUsage, observeGenerationUsage } from './usageCapture';
import { estimateMediaCost, resolveGenerationPricing } from '../modelGenerationConfig';

export const MAX_TRANSCRIPTION_RESPONSE_BYTES = 1024 * 1024;
export const MAX_TRANSCRIPT_CHARACTERS = 120_000;
const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const preparedPlans = new WeakSet<TranscriptionPlan>();
const approvedPlans = new WeakSet<TranscriptionPlan>();

export interface TranscriptionPlan {
  readonly source: AttachmentData;
  readonly format: AudioFormat;
  readonly sourceSha256: string;
  readonly endpoint: GenerationEndpoint;
  readonly model: string;
  readonly estimatedCost?: number;
  readonly summary: string;
}

export interface TranscriptionEvidence {
  endpointId: string;
  model: string;
  sourceSha256: string;
  sourceBytes: number;
  format: AudioFormat;
  transcriptCharacters: number;
  omittedCharacters: number;
  estimate?: number;
  currency?: string;
  costBasis: 'configured-estimate' | 'unknown';
  charged: 'possible';
}

export type TranscriptionResult = { success: true; text: string; evidence: TranscriptionEvidence }
  | { success: false; error: string; charged: 'possible' | 'not-requested' };

function freezePlan(value: unknown): void {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezePlan);
  }
}

function customTranscriptionBody(plan: Pick<TranscriptionPlan, 'source' | 'model' | 'format' | 'endpoint'>): unknown {
  return renderGenerationTemplate(plan.endpoint.custom!.body, {
    $model: plan.model, $audio_base64: plan.source.content,
    $audio_data_url: `data:${plan.source.mime};base64,${plan.source.content}`,
    $mime: plan.source.mime, $format: plan.format,
  });
}

export async function prepareTranscriptionPlan(attachment: AttachmentData): Promise<TranscriptionPlan> {
  const format = validateAudioAttachment(attachment);
  const candidates = getGenerationEndpoints().filter(endpoint => endpoint.enabled && endpoint.kind === 'audio-transcription');
  if (!candidates.length) { throw new Error('未配置独立 ASR 转写端点，请在设置 → 模型中添加；未发送音频'); }
  if (candidates.length !== 1) { throw new Error('存在多个 ASR 端点，请只启用本次明确选择的一个；不自动选择付费路由'); }
  const endpoint = resolveGenerationPricing(structuredClone(candidates[0]), candidates[0].models[0]);
  if (endpoint.models.length !== 1) { throw new Error('ASR 端点须明确配置一个本次使用的模型'); }
  if (!(endpoint.limits?.audioFormats || AUDIO_FORMATS).includes(format)) { throw new Error('ASR 端点未声明支持该音频格式'); }
  const source = { name: attachment.name.slice(0, 180), path: '', kind: 'audio' as const,
    mime: attachment.mime, size: attachment.size, content: attachment.content };
  const digest = await crypto.subtle.digest('SHA-256', audioAttachmentBytes(source));
  const sourceSha256 = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  const model = endpoint.models[0];
  const estimatedCost = estimateMediaCost(endpoint.pricing, endpoint.pricing?.unit === 'artifact' ? 1 : undefined);
  const cost = estimatedCost === undefined ? '未知（不推测音频时长或账单）'
    : `${endpoint.pricing!.currency} ${estimatedCost.toFixed(4)}（配置估算，不是实际账单）`;
  const summary = `ASR 转写1个音频：${source.name}，${source.size}字节，SHA-256 ${sourceSha256}。`
    + `将原始音频发送至 ${endpoint.baseUrl}，模型 ${model}；费用 ${cost}。`
    + '仅本次授权；失败或取消仍可能计费，不自动重试。转写只保留识别出的语言，不代表音色、音乐或环境声分析。';
  const plan = { source, format, sourceSha256, endpoint, model, estimatedCost, summary };
  if (endpoint.shape === 'custom') { customTranscriptionBody(plan); }
  freezePlan(plan);
  preparedPlans.add(plan);
  return plan;
}

export function approveTranscriptionPlan(plan: TranscriptionPlan): TranscriptionPlan {
  if (!preparedPlans.has(plan)) { throw new Error('ASR 审批内容无效或已使用，必须重新准备并确认'); }
  approvedPlans.add(plan);
  return plan;
}

async function requestTranscript(plan: TranscriptionPlan, key: string, signal: AbortSignal): Promise<string> {
  let response: Response;
  let field = 'text';
  if (plan.endpoint.shape === 'custom') {
    const mapping = plan.endpoint.custom!;
    field = mapping.output.field!;
    response = await generationRequest(plan.endpoint, mapping.route, customTranscriptionBody(plan), key, signal, mapping.auth);
  } else {
    const form = new FormData();
    form.set('model', plan.model);
    form.set('response_format', 'json');
    form.set('file', new Blob([audioAttachmentBytes(plan.source)], { type: plan.source.mime }), `audio.${plan.format}`);
    response = await generationRequest(plan.endpoint, '/audio/transcriptions', form, key, signal);
  }
  const bytes = await boundedResponseBytes(response, MAX_TRANSCRIPTION_RESPONSE_BYTES, signal);
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('ASR 未返回有效 UTF-8 JSON；响应正文未写入日志'); }
  observeGenerationUsage(signal, parsed);
  const text = responseField(parsed, field);
  if (typeof text !== 'string' || !text.trim()) { throw new Error('ASR 未返回非空转写文本；不能据此声称已理解音频'); }
  return text;
}

function transcriptionSuccess(plan: TranscriptionPlan, transcript: string, cost: ReturnType<typeof generationAccountedCost>): TranscriptionResult {
  const characters = Array.from(transcript);
  return { success: true, text: characters.slice(0, MAX_TRANSCRIPT_CHARACTERS).join(''), evidence: {
    endpointId: plan.endpoint.id, model: plan.model, sourceSha256: plan.sourceSha256,
    sourceBytes: plan.source.size, format: plan.format, transcriptCharacters: characters.length,
    omittedCharacters: Math.max(0, characters.length - MAX_TRANSCRIPT_CHARACTERS), ...cost,
    costBasis: cost.estimate === undefined ? 'unknown' : 'configured-estimate', charged: 'possible',
  } };
}

export async function executeTranscriptionPlan(plan: TranscriptionPlan, parent?: AbortSignal, sessionId?: string): Promise<TranscriptionResult> {
  if (!approvedPlans.delete(plan) || !preparedPlans.delete(plan)) {
    return { success: false, error: 'ASR 必须逐次通过费用审批；未请求端点', charged: 'not-requested' };
  }
  const deadline = AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  const capturedUsage = captureGenerationUsage(signal);
  const accountedCost = () => generationAccountedCost(plan.endpoint.modelPricing, capturedUsage(), plan.estimatedCost, plan.endpoint.pricing?.currency);
  const started = performance.now();
  let key = '';
  let charged: 'possible' | 'not-requested' = 'not-requested';
  let status: 'succeeded' | 'failed' = 'failed';
  try {
    signal.throwIfAborted();
    if (getEndpointHealth(generationHealthKey(plan.endpoint.id)).status === 'open') { throw new Error('ASR 端点正在冷却'); }
    key = await abortable(getApiKey(generationCredentialId(plan.endpoint)), signal);
    if (!key) { throw new Error('ASR 独立凭据未配置；不会自动复用文本 Key'); }
    signal.throwIfAborted();
    await assertFreshGlobalUsageBudget(signal);
    charged = 'possible';
    const transcript = await requestTranscript(plan, key, signal);
    signal.throwIfAborted();
    succeedEndpoint(generationHealthKey(plan.endpoint.id), performance.now() - started);
    status = 'succeeded';
    return transcriptionSuccess(plan, transcript, accountedCost());
  } catch (error) {
    if (error instanceof UsageBudgetExceeded || error instanceof UsageBudgetUnavailable) charged = 'not-requested';
    if (charged === 'possible' && !signal.aborted) { failEndpoint(generationHealthKey(plan.endpoint.id), classifyProviderFailure(error)); }
    let message = signal.aborted ? 'ASR 已取消或达到120秒总时限' : error instanceof Error ? error.message : 'ASR 转写失败';
    if (key) { message = message.split(key).join('[凭据已隐藏]'); }
    message = message.replace(/https?:\/\/\S+|data:\S+/g, '[数据已隐藏]').slice(0, 240);
    return { success: false, charged, error: `${message}；${charged === 'possible' ? '可能计费' : '未请求端点'}，未自动重试` };
  } finally {
    const cost = accountedCost();
    recordGenerationUsage({ endpointId: plan.endpoint.id, model: plan.model, status, charged,
      bytes: plan.source.size, ...cost,
      costBasis: cost.estimate === undefined ? 'unknown' : 'configured-estimate', operation: 'audio-transcription' });
    if (charged === 'possible') {
      const outcome: 'success' | 'failure' | 'cancelled' = status === 'succeeded' ? 'success' : signal.aborted ? 'cancelled' : 'failure';
      accountGenerationLedger({ providerId: plan.endpoint.providerId ?? plan.endpoint.id, model: plan.model, outcome, sessionId,
        ...cost, usage: capturedUsage(), cache: capturedUsage.cache(), modelType: 'audio-transcription' });
    }
  }
}
