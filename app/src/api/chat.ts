import { nativeToolDefinitions } from './modelToolWire';
import {applyCacheTaskGuard} from './cacheTaskRequest';
import type {CacheTaskTracker} from './cacheTaskQualityStore';
import {prepareGeminiTextPlan,assertGeminiTextPlan,withGeminiCachedContext,type GeminiTextPlan} from './geminiTextRequest';
import {createGeminiResponse} from './geminiResponse';
import { cachePolicyCircuitId, cachePolicyParameter, isCachePolicyParameterFailure, readCachePolicyCircuit, suspendCachePolicyCircuit } from './cachePolicyCircuit';
import { projectModelCacheRequest, parseModelCachePolicy, type CachePolicyAudit } from './modelCachePolicy';
import { cachePolicyGuardScope, evaluateCachePolicyGuard, type CacheRequestPerformance } from './cachePolicyGuard';
import { readUsageLedger } from './usageLedger';
import { recentRequestAuditView } from './recentRequestAudits';
import { toApiModelName } from './modelApiName';
import { ToolCallFormatError } from './toolFormatRecovery';
// ══════════════════════════════════════════════════
// CodeGhost · 模型调用层（真实流式对话）
// 支持 OpenAI 兼容、Responses、Anthropic Messages 与 Gemini 原生协议
// API Key 管理见 ./keyring.ts（仅桌面端系统 Keychain）
// ══════════════════════════════════════════════════
import { canReconnectInterrupted, reconnectAttemptLimit } from './providerReconnect';
import { modelContentAnomaly, modelQualityCooldown, modelTransportAnomaly, ModelResponseDegraded, observeModelQuality } from './modelResponseQuality';
import { providerRequestAdvice, providerRequestIssue } from './providerRequestError';
import { redactCredentialText } from './credentialRedaction';
import { getProviderConnectionName } from './providerKeyGroups';
import { markStreamInterruption } from './readStageRecovery';
import { beginExecutionLog } from './executionLog';
import { recordModelTraceResult, type ModelTraceContext } from './modelTrace';
import { modelTraceFetch } from './modelTraceTransport';
import { configTestFailure } from './configFailurePresentation';
import { providerById } from '../data/providers';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { approvedHttpTransportOrigin, curlProviderFetch, isCurlFallbackEligible, nativeProviderFetch, shouldPreferCurlTransport, shouldUseNativeProviderTransport } from './curlTransport';
import { getModelCredential, withModelCredential, isTauri } from './keyring';
import { isLocalModelProvider } from './localModelServices';
import { hasModelAccess, isTextOnlyLocalModel } from './providerConfig';
import { endpointConfigurationError, buildModelEndpoint, type ModelProtocol, buildFailoverCandidates, getConfiguredModels, getProviderOverride, getPricing, getConfiguredHeaders, getEffectiveEndpoint, getEffectiveProtocol, getProviderHealth, isModelRouteUnavailable, isProviderRouteUnavailable, markProviderBalanceExhausted, recordModelSuccess, recordProviderFailure, recordProviderSuccess } from './providerConfig';
import { classifyProviderFailure, nextDelay, parseRetryAfter, recoveryDecision, waitForRetry } from './providerHealth';
import { canUpgradeEconomyFailure, matchesEconomyUpgrade, failureScope, formatFailoverTrace, orderByModelHealth, recordFailoverTrace, type EconomyUpgradeRoute, type FailoverAttempt, type ProviderFailoverEvent } from './providerFailover';
import { flushEndpointStats } from './providerStats';
import type { ToolDefinition } from './toolSchemas';
import type { PowerLevel } from '../data/types';
import { readStreamChunk } from './streamRead';
import { createProbeEvidence, type ModelProbeEvidence } from './modelProbeEvidence';
import { capabilityMismatch, declaredCapabilityMismatch, describeRequestNeeds } from './providerCapability';
import { generationOnlyModelNotice } from './modelOutput';
import { failoverTuning, type FailoverTuning } from './failoverTuning';
import { abortable, createRequestDeadline } from './requestDeadline';
import { probeOnce, ProbeBusyError } from './providerProbe';
import { AUDIO_MIME, validateAudioAttachment } from './audioAttachments';
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES } from './attachments';
import { assertNativeToolCalls } from './toolCallContract';
import { markExecutionFailure } from './executionFailure';
import { waitForRateLimitRetry } from './retryWait';
import { KeyringError } from './keyring';
import { createRequestReporter, type RequestObservation } from './requestObservation';
import { assertModelEgress } from './dataFlow';
import { rawProviderTokens } from './requestAudit';
import { stableToolDefinitions, readCachePrefix } from './cachePrefix';
import { restoreContextEpoch, type ContextEpoch } from './contextEpoch';
import { accountRequestUsage } from './usageAccounting';
import { assertFreshGlobalUsageBudget, UsageBudgetExceeded, UsageBudgetUnavailable } from './usageBudget';
import { assertUnboundedUsageRequest, reserveUsageRequest, markUsageRequestSent, finishUsageRequest, releaseUnsentUsageRequest, usageReservationMetadata, SharedTaskBudgetExceeded, type UsageReservationTicket } from './usageReservations';
import { beginTaskBudgetRequest, createTaskUsageBudget, TaskBudgetPaused, type TaskRequestBudget } from './taskUsageBudget';
import { createTokenUsageTracker, fillEstimatedTokenUsage } from './tokenUsage';
import { anthropicReasoningHeaders, getReasoningCapability, reasoningOptions } from './modelReasoning';
import { AnthropicThinkingReplay, matchingReplay, reasoningReplayCount, type ReasoningReplay } from './reasoningReplay';
import { ResponsesThinkingReplay } from './responsesReplay';
import { openAIToolReplayIds, type ToolHistoryReplay } from './toolHistoryReplay';
import { modelRequestLogFields, outboundOutputLimit, resolveModelRequestBudget } from './modelRequestBudget';
import { projectLocaleMessages, type LocaleEnhancementConfig } from './localeEnhancement';
import { getLocaleEnhancementConfig } from './localeEnhancementStore';
import { contextUsageTotal, notifyContextUsage, withReportedContextUsage, type ContextUsage, type ContextCategory } from './contextUsage';
import { contextTarget, rememberContextCalibration } from './contextCalibration';
import { assertRequestContextFits, measureRequestContext } from './contextRequestBudget';
import { isContextWindowRejection, withRejectedContextUsage, rememberRejectedContextError } from './contextRejection';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'input_audio'; input_audio: { data: string; format: 'mp3' | 'wav' } };

export type ChatContent = string | ChatContentPart[];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatContent;
  /** 宿主生成的有界交接摘要；保存后可从此处恢复新窗口，不回放更早原文。 */
  contextCheckpoint?: true;
  contextCategory?: ContextCategory;
  reasoningReplay?: ReasoningReplay;
  /** Keep each call/result exchange atomic when compacting context. */
  toolExchange?: Array<{ call: NativeToolCall; content: string; isError: boolean }>;
}

export function openAIMessageHistory(messages: ChatMessage[], target?: { providerId: string; model: string }): Array<Record<string, unknown>> {
  validateChatAudio(messages);
  const requiresReasoningContent = target && getReasoningCapability(target).profile?.startsWith('deepseek-');
  const toolIds = openAIToolReplayIds(messages);
  return messages.flatMap<Record<string, unknown>>((message, messageIndex) => {
    const replay = matchingReplay(message.reasoningReplay, target, 'openai');
    const reasoning = message.role === 'assistant' && (typeof replay?.content === 'string' || requiresReasoningContent)
      ? { reasoning_content: replay?.content ?? '' } : {};
    if (!message.toolExchange?.length) return [{ role: message.role, content: message.content, ...reasoning }];
    return [
      { role: 'assistant', content: message.content || null, ...reasoning, tool_calls: message.toolExchange.map(({ call }, index) => ({ id: toolIds[messageIndex][index], type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) },
      ...message.toolExchange.map(({ content }, index) => ({ role: 'tool', tool_call_id: toolIds[messageIndex][index], content })),
    ];
  });
}

export function anthropicMessageHistory(messages: ChatMessage[], target?: { providerId: string; model: string }): Array<Record<string, unknown>> {
  if (messagesHaveAudio(messages)) throw new Error('AUDIO_REQUIRES_TRANSCRIPTION: Anthropic 接线须先通过 ASR 转写音频');
  const result: Array<Record<string, unknown>> = [];
  for (const message of messages.filter(message => message.role !== 'system')) {
    const blocks = matchingReplay(message.reasoningReplay, target, 'anthropic')?.blocks ?? [];
    if (!message.toolExchange?.length) {
      result.push({ role: message.role, content: blocks.length ? [...blocks, { type: 'text', text: chatContentToText(message.content) }] : toAnthropicContent(message.content) });
      continue;
    }
    const text = chatContentToText(message.content);
    result.push({ role: 'assistant', content: [
      ...blocks,
      ...(text ? [{ type: 'text', text }] : []),
      ...message.toolExchange.map(({ call }) => ({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments })),
    ] });
    result.push({ role: 'user', content: message.toolExchange.map(({ call, content, isError }) => ({ type: 'tool_result', tool_use_id: call.id, content, is_error: isError })) });
  }
  return result;
}

export function chatContentToText(content: ChatContent): string {
  if (typeof content === 'string') return content;
  return content.map(part => part.type === 'text' ? part.text : part.type === 'input_audio' ? '[音频附件：原始音频不在文本摘要中]' : '[图片附件]').join('\n');
}

export function toAnthropicContent(content: ChatContent): string | Array<Record<string, unknown>> {
  if (typeof content === 'string') return content;
  return content.map((part): Record<string, unknown> => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'input_audio') throw new Error('AUDIO_REQUIRES_TRANSCRIPTION: Anthropic 接线不支持原始音频，请先审批 ASR 转写');
    const match = part.image_url.url.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('INVALID_IMAGE_ATTACHMENT');
    return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
  });
}

export type ChatUsage = import('./tokenUsage').TokenUsage;
const partialRequestUsage = new WeakMap<ModelTraceContext, () => ChatUsage | undefined>();
const partialRequestCache = new WeakMap<ModelTraceContext, () => import('./cacheTelemetry').CacheObservation>();
const cachePolicyReceipts = new WeakMap<ModelTraceContext, CachePolicyAudit>();
const cachePolicyRequests = new WeakMap<ModelTraceContext, { id: string; audit: CachePolicyAudit }>();
const cacheTaskTrackers=new WeakMap<ModelTraceContext,CacheTaskTracker>();
async function projectedCacheRequest(input: { providerId: string; model: string; endpoint: string; protocol: ModelProtocol; request: Record<string, unknown>; context?: ModelTraceContext; probe: boolean }) {
  if (!input.context || input.context.probe || input.probe) return input.request;
  const policy = getProviderOverride(input.providerId).modelCapabilities?.[input.model]?.cachePolicy;
  const parsedPolicy = parseModelCachePolicy(policy);
  const guardScope = cachePolicyGuardScope({ ...input, sessionId: input.context.sessionId });
  const gate = await readCachePolicyCircuit(policy);
  if (gate !== 'closed') {
    const fallback=await applyCacheTaskGuard({tracker:cacheTaskTrackers.get(input.context),request:input.request,pricing:getPricing(input.providerId,input.model)??{},
      result:{request:input.request,audit:{revision:1,state:'not-applied',reason:gate==='open'?'circuit-open':'circuit-state-unavailable',
        ...(guardScope?{guardScope}:{}),...(parsedPolicy?.namespace?{cycleId:parsedPolicy.namespace}:{})}}});
    cachePolicyReceipts.set(input.context,fallback.audit);return fallback.request;
  }
  let result = await projectModelCacheRequest({ route: { providerId: input.providerId, apiModel: String(input.request.model??toApiModelName(input.providerId,input.model)), protocol: input.protocol, endpoint: input.endpoint },
    policy, request: input.request, pricing: getPricing(input.providerId, input.model) ?? {} });
  if (guardScope) result.audit.guardScope = guardScope;
  if (parsedPolicy?.namespace) result.audit.cycleId = parsedPolicy.namespace;
  const id = cachePolicyCircuitId(policy);
  if (id && result.audit.state === 'applied' && parsedPolicy?.guardBaseline) {
    try {
      const ledger = readUsageLedger();
      const view = recentRequestAuditView(ledger.requestAuditHistory, ledger.budgetReceipts);
      const guard = view.unavailable ? 'state-unavailable' : evaluateCachePolicyGuard(parsedPolicy.guardBaseline, view.receipts, parsedPolicy.namespace!);
      if (guard !== 'collecting' && guard !== 'unchanged') {
        result.audit.state = 'not-applied'; result.audit.reason = 'guard-' + guard;
        result.audit.parameters = undefined;
        result.audit.circuitStatus = await suspendCachePolicyCircuit(id);
        result.request=input.request;
      }
    } catch {
      result.audit.state = 'not-applied'; result.audit.reason = 'guard-state-unavailable'; result.audit.parameters = undefined;
      result.request=input.request;
    }
  }
  result=await applyCacheTaskGuard({tracker:cacheTaskTrackers.get(input.context),request:input.request,pricing:getPricing(input.providerId,input.model)??{},result});
  if(id&&['guard-task-validation','guard-task-evidence'].includes(result.audit.reason??''))
    result.audit.circuitStatus=await suspendCachePolicyCircuit(id);
  cachePolicyReceipts.set(input.context, result.audit);
  if (id && result.audit.state === 'applied') cachePolicyRequests.set(input.context, { id, audit: result.audit });
  return result.request;
}
async function checkedCachePolicyError(response: Response, signal?: AbortSignal, context?: ModelTraceContext): Promise<Error> {
  const error = await providerApiError(response, signal);
  const request = context && cachePolicyRequests.get(context);
  if (request && isCachePolicyParameterFailure(request.audit, response.status, (error as { errorCacheParameter?: string }).errorCacheParameter)) {
    request.audit.circuitStatus = await suspendCachePolicyCircuit(request.id);
    Object.assign(error, { cachePolicyRejected: true });
  }
  return error;
}
const providerReceipts = new WeakMap<ModelTraceContext, { reportedModel?: string; providerReceiptId?: string; rawTokens?: Record<string, number> }>();
function observeProviderReceipt(context: ModelTraceContext | undefined, value: any) {
  if (!context || !value || typeof value !== 'object') return;
  const previous=providerReceipts.get(context) ?? {};
  providerReceipts.set(context,{...previous,
    ...(typeof (value.model??value.modelVersion)==='string'?{reportedModel:(value.model??value.modelVersion).slice(0,256)}:{}),
    ...(typeof (value.id??value.responseId)==='string'?{providerReceiptId:(value.id??value.responseId).slice(0,256)}:{}),
    ...(value.usage||value.usageMetadata?{rawTokens:{...previous.rawTokens,...rawProviderTokens(value.usage??value.usageMetadata)}}:{})});
}
function trackedTokenUsage(protocol: 'openai' | 'responses' | 'anthropic' | 'gemini', context?: ModelTraceContext) {
  const tracker = createTokenUsageTracker(protocol);
  if (context) {
    partialRequestUsage.set(context, tracker.snapshot);
    partialRequestCache.set(context, tracker.cacheSnapshot);
  }
  return tracker;
}

export interface ChatResult extends Pick<RequestObservation, 'requestId' | 'requestDay' | 'budgetPricing' | 'retryAttempt' | 'audit'> {
  text: string;
  /** 供应商主动返回的 reasoning/thinking 摘要；未返回时为空。 */
  thinking: string;
  reasoningReplay?: ReasoningReplay;
  providerId: string;
  model: string;
  usage: ChatUsage;
  switched: boolean;
  toolCalls: NativeToolCall[];
  /** 本次调用的降级过程：每个目标为什么被跳过、失败在什么原因、实际发了几个请求。 */
  attempts?: FailoverAttempt[];
  evidence?: ModelProbeEvidence;
}

export interface NativeToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}


type ProviderTransportKind = 'NETWORK' | 'TIMEOUT' | 'TLS' | 'PROXY';

/**
 * HTTP 状态码由供应商返回；传输错误则发生在请求抵达供应商之前。
 * 两者必须分开，避免把桌面端 TLS、代理或网络问题误报为 API 配置错误。
 */
export function normalizeProviderTransportError(error: unknown): Error {
  if (error instanceof Error && error.name === 'AbortError') return error;
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/^(?:API_\d+|TRANSPORT_(?:NETWORK|TIMEOUT|TLS|PROXY)|STREAM_)/.test(raw) || raw === 'ENDPOINT_NOT_FOUND' || raw === 'BAILIAN_WORKSPACE_ENDPOINT_REQUIRED' || raw === 'EMPTY_RESPONSE_BODY') {
    return error instanceof Error ? error : new Error(raw);
  }
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const lower = normalized.toLowerCase();
  const kind: ProviderTransportKind = /timeout|timed out|超时/.test(lower)
    ? 'TIMEOUT'
    : /tls|ssl|certificate|cert |handshake|证书/.test(lower)
      ? 'TLS'
      : /proxy|代理/.test(lower) ? 'PROXY' : 'NETWORK';
  return new Error(`TRANSPORT_${kind}${normalized ? `: ${normalized.slice(0, 240)}` : ''}`);
}

/**
 * 传输层自己抛出的 AbortError 不是用户取消：桌面端原生 HTTP 客户端、代理或对端在连接被切断时
 * 也会用这个名字。把它转成可诊断的 TRANSPORT_NETWORK，保留原始 error 作为 cause 与供应商
 * 给出的 retryAfter，让上层按网络故障做有限重试/降级；`emitted` 只用于标注是否已有输出。
 */
export function normalizeAbortFailure(error: Error, emitted = false): Error {
  if (error.name !== 'AbortError') return error;
  const detail = error.message?.trim();
  const ignored = !detail || ['aborted', 'request cancelled', 'the operation was aborted', 'the operation was aborted.'].includes(detail.toLowerCase());
  const normalized = new Error(
    `TRANSPORT_NETWORK: 连接在收到完整响应前被中断${emitted ? '（已收到部分输出）' : ''}${ignored ? '' : `：${detail.slice(0, 200)}`}`,
    { cause: error },
  );
  const retryAfter = (error as { retryAfter?: number }).retryAfter;
  if (retryAfter !== undefined) Object.assign(normalized, { retryAfter });
  return normalized;
}

/** 将失败原因转换为可持久展示的对话消息，明确区分供应商响应与本机传输失败。 */
export function formatProviderFailureMessage(error: unknown, providerName: string): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (error instanceof Error && streamObserverErrors.has(error)) {
    return `本地流回调执行失败：${message || '未知回调错误'}。本次已停止读取，未据此判断供应商故障。`;
  }
  const responseStatus = (error as { errorResponseStatus?: number } | null)?.errorResponseStatus;
  const detail = responseStatus
    ? `${providerName} 已返回 HTTP ${responseStatus}，但错误正文读取未完成：${message}。未据不完整正文判断额度或模型状态。`
    : describeProviderFailure(message, providerName);
  return `${detail}${failoverSuffix(error)}`;
}

/**
 * 降级记录单独追加，不拼进原始 message：
 * 原始 message 要参与 `API_401` / `TRANSPORT_*` 的模式匹配，拼接会破坏这些分支的解释文案。
 */
function failoverSuffix(error: unknown): string {
  const meta = error as { failoverTrace?: string; failoverBudgetExhausted?: boolean } | null;
  const lines = [
    meta?.failoverBudgetExhausted ? '本次调用已用满上游请求预算，已停止继续降级。' : '',
    meta?.failoverTrace ? `降级记录：${meta.failoverTrace}` : '',
  ].filter(Boolean);
  return lines.length ? `\n\n${lines.join('\n\n')}` : '';
}

function describeProviderFailure(message: string, providerName: string): string {
  if (message.startsWith('STREAM_')) {
    const reason = message.startsWith('STREAM_INVALID_TOOL_CALL') ? '工具调用参数不完整或无效'
      : message.startsWith('STREAM_OUTPUT_INCOMPLETE') ? '模型输出达到长度限制或被提前终止'
      : message.startsWith('STREAM_EMPTY_RESPONSE') ? '没有收到有效正文或工具调用'
      : message.startsWith('STREAM_PROVIDER_ERROR') ? '供应商在流中返回错误事件'
      : message.startsWith('STREAM_IDLE_TIMEOUT') ? '模型连接连续 90 秒没有返回数据'
      : '响应中断或流式数据不完整';
    const code = message.match(/^STREAM_[A-Z_]+/)?.[0] || 'STREAM_UNKNOWN';
    return `${providerName} 的流式响应未完成：${reason}（${code}）。本响应中的工具未执行，也未自动重放请求；此前轮次已执行的操作不会回滚。请检查任务记录后再继续。`;
  }
  const apiError = message.match(/^API_(\d+)(?::\s*(.*))?$/);
  if (apiError) {
    const status = apiError[1];
    const detail = (apiError[2] ?? '').trim();
    if (status === '401') {
      return `请求已到达 ${providerName} 配置的接口，但供应商返回 HTTP 401：当前 API Key 无效、已失效或不属于该接入地址。这不是 CodeGhost 本地生成的错误，请在模型中心更新密钥后重试。${detail ? `\n\n供应商原始信息：${detail}` : ''}`;
    }
    if (['400', '413', '422'].includes(status)) {
      return `${providerName} 配置的接口返回 HTTP ${status}。${providerRequestAdvice(providerRequestIssue(message))}${detail ? `\n\n接口原始信息：${detail}` : '\n\n接口没有提供可读的错误详情；未自动重放这项无效请求。'}`;
    }
    return `${providerName} 配置的接口返回 HTTP ${status}。这表示请求已经到达供应商或中转服务。${detail ? `\n\n接口原始信息：${detail}` : ''}`;
  }
  const transportError = message.match(/^TRANSPORT_(NETWORK|TIMEOUT|TLS|PROXY)(?::\s*(.*))?$/);
  if (transportError) {
    const reason = transportError[1] === 'TIMEOUT'
      ? '连接超时'
      : transportError[1] === 'TLS'
        ? 'TLS/证书握手失败'
        : transportError[1] === 'PROXY' ? '系统代理连接失败' : '网络连接失败';
    return `尚未收到 ${providerName} 的 HTTP 响应：${reason}。请检查本机网络、代理或证书后重试。${transportError[2] ? `\n\n本机传输信息：${transportError[2]}` : ''}`;
  }
  if (message.startsWith('PROVIDER_COOLDOWN')) return message.slice('PROVIDER_COOLDOWN: '.length);
  return `本轮请求未完成：${message || '未知错误'}`;
}

export function isBalanceExhaustedError(error: unknown): boolean {
  if (error instanceof Error && streamObserverErrors.has(error)) return false;
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/^API_402(?:\D|$)/.test(message)) return true;
  return /^API_(400|403|429)(?:\D|$)/.test(message)
    && /(insufficient|balance|credit|quota exhausted|余额|额度不足|欠费)/i.test(message);
}

// 流式对话：onDelta 逐段回调。未配置 API Key 时明确失败，绝不伪造模型回复。
interface ChatRequestOptions {
  cacheTaskTracker?:CacheTaskTracker;
  contextEpoch?: ContextEpoch;
  toolHistoryReplay?: ToolHistoryReplay;
  reconnectInterruptedStreams?: boolean;
  /** Caller renders the current response as a replaceable draft and defers tool execution until completion. */
  replaceInterruptedDraft?: boolean;
  protectModelResponse?: boolean;
  onContextUsage?: (usage: ContextUsage) => void;
  logSessionId?: string;
  logTraceId?: number;
  onRetryWait?: (event: import('./retryWait').RetryWaitEvent) => void;
  /** Additional caller deadline, e.g. the shorter context-summary budget. */
  remainingRetryMs?: () => number;
  /** Automatic economy selection rechecks declared capabilities for every actual request. */
  requireDeclaredCapabilities?: boolean;
  /** Internal opt-in; only an unopened same-provider model-level failure may advance once. */
  economyUpgrade?: EconomyUpgradeRoute;
  singleProvider?: boolean;
  /** 显式的一次性辅助请求不额外消耗一次健康探活。 */
  skipHealthProbe?: boolean;
  maxOutputTokens?: number;
  maxContextTokens?: number;
  probe?: boolean;
  localeEnhancement?: LocaleEnhancementConfig;
  maxAttempts?: number;
  onFailover?: (event: ProviderFailoverEvent) => void;
  onRequest?: () => void;
  onRequestCompleted?: (event: RequestObservation) => void;
  taskUsageBudget?: TaskRequestBudget;
}

function messagesHaveAudio(messages: ChatMessage[]): boolean {
  return messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'input_audio'));
}

function validateChatAudio(messages: ChatMessage[]): void {
  let count = 0;
  let totalBytes = 0;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type !== 'input_audio') continue;
      const audio = part.input_audio;
      if (message.role !== 'user' || !audio || !['mp3', 'wav'].includes(audio.format) || typeof audio.data !== 'string') {
        throw new Error('INVALID_AUDIO_ATTACHMENT: 原始音频只能作为用户 mp3/wav 输入');
      }
      const size = audio.data.length / 4 * 3 - (audio.data.endsWith('==') ? 2 : audio.data.endsWith('=') ? 1 : 0);
      validateAudioAttachment({ kind: 'audio', mime: AUDIO_MIME[audio.format], content: audio.data, size });
      totalBytes += size;
      count++;
    }
  }
  if (count > MAX_ATTACHMENTS || totalBytes > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error('INVALID_AUDIO_ATTACHMENT: 音频数量或总字节超过附件预算');
}

export async function streamChatDetailed(
  providerId: string, model: string, messages: ChatMessage[], onDelta: (text: string) => void,
  signal?: AbortSignal, tools: ToolDefinition[] = [], apiKey?: string, onThinking?: (text: string) => void,
  reasoningLevel?: PowerLevel, requestOptions: ChatRequestOptions = {},
): Promise<ChatResult> {
  const log = beginExecutionLog('model', 'model_call', { providerId, model, sessionId: requestOptions.logSessionId });
  try {
    const result = await streamChatDetailedInternal(providerId, model, messages, onDelta, signal, tools, apiKey, onThinking,
      reasoningLevel, { ...requestOptions, contextEpoch: restoreContextEpoch(requestOptions.contextEpoch), logTraceId: log.traceId });
    log.finish('success', { signal });
    return result;
  } catch (error) {
    log.finish('failure', { error, signal });
    throw error;
  }
}

async function streamChatDetailedInternal(
  providerId: string, model: string, messages: ChatMessage[], onDelta: (text: string) => void,
  signal?: AbortSignal, tools: ToolDefinition[] = [], apiKey?: string, onThinking?: (text: string) => void,
  reasoningLevel?: PowerLevel, requestOptions: ChatRequestOptions = {},
): Promise<ChatResult> {
  signal?.throwIfAborted();
  const imageNotice = generationOnlyModelNotice(providerId, model);
  if (imageNotice) { throw markExecutionFailure(new Error('PROVIDER_CAPABILITY: ' + imageNotice), 'configuration'); }
  validateChatAudio(messages);
  const tuning = failoverTuning();
  const deadline = createRequestDeadline(tuning.totalDeadlineMs, signal);
  const attempts: FailoverAttempt[] = [];
  try {
    const catalog = stableToolDefinitions(tools);
    await assertFreshGlobalUsageBudget(deadline.signal);
    requestOptions = { ...requestOptions, taskUsageBudget: requestOptions.taskUsageBudget ?? createTaskUsageBudget() };
    const result = await abortable(executeChatDetailed(providerId, model, messages, onDelta, deadline.signal, catalog, apiKey,
      onThinking, reasoningLevel, requestOptions, attempts, tuning, deadline.check, deadline.pauseFor, deadline.remainingMs), deadline.signal);
    requestOptions.taskUsageBudget?.wish?.check();
    // 本层只拒绝非原生调用；共享 Agent 在原预算内最多三次要求模型修正，绝不执行正文标记。
    assertNativeToolCalls(result.text, result.toolCalls.length, tools.length);
    return result;
  } catch (error) {
    if (!deadline.expired()) throw error;
    const attempt = attempts.at(-1) ?? { providerId, model, outcome: 'skipped', requests: 0 };
    if (!attempts.length) attempts.push(attempt);
    attempt.outcome = 'skipped';
    attempt.skipReason = 'deadline';
    rememberFailoverTrace(providerId, model, attempt.providerId, attempt.model, false, attempts, false);
    throw attachFailoverTrace(deadline.signal.reason as Error, attempts, false);
  } finally { deadline.dispose(); }
}

// Private provenance: only failures thrown by the caller's streaming observers use this wrapper.
const streamObserverErrors = new WeakSet<Error>();
class StreamObserverFailure extends Error {
  readonly original: unknown;
  constructor(original: unknown) { super('Local stream observer failed'); this.original = original; }
}
function notifyStreamObserver(observer: (text: string) => void, text: string): void {
  try { observer(text); } catch (error) { throw new StreamObserverFailure(error); }
}

async function executeChatDetailed(
  providerId: string,
  model: string,
  messages: ChatMessage[],
  onDelta: (text: string) => void,
  signal: AbortSignal,
  tools: ToolDefinition[],
  apiKey: string | undefined,
  onThinking: ((text: string) => void) | undefined,
  reasoningLevel: PowerLevel | undefined,
  requestOptions: ChatRequestOptions,
  attempts: FailoverAttempt[],
  tuning: FailoverTuning,
  checkDeadline: () => void,
  pauseDeadline: ReturnType<typeof createRequestDeadline>['pauseFor'],
  remainingMs: () => number,
): Promise<ChatResult> {
  let lastError: unknown;
  // 显式压低尝试次数时按其执行，并保证至少 1 次；子 Agent 靠这个选项避免
  // 用自身失败把整条接入点打进冷却，从而殃及父任务。
  const upgrade = !isLocalModelProvider(providerId) && !requestOptions.probe && !requestOptions.singleProvider && requestOptions.requireDeclaredCapabilities
    && requestOptions.economyUpgrade && matchesEconomyUpgrade(requestOptions.economyUpgrade, { providerId, model })
    ? requestOptions.economyUpgrade : undefined;
  // Economy upgrade has one request per target and at most two targets, inside the existing caps.
  const attemptsPerProvider = upgrade ? 1 : reconnectAttemptLimit(Boolean(requestOptions.reconnectInterruptedStreams), tuning.attemptsPerProvider, requestOptions.maxAttempts);
  const retryTuning = { ...tuning, attemptsPerProvider };
  // 跨供应商发送只会在用户明确开启故障切换并保存队列后发生。
  const planned = upgrade ? [upgrade.from, upgrade.to].slice(0, tuning.targetLimit)
    : requestOptions.singleProvider ? [{ providerId, model }] : buildFailoverCandidates(providerId, model);
  // 冷却中的模型只降序不剔除：主选模型冷却时用户仍能手动重试，不会被静默换掉。
  const candidates = requestOptions.probe
    ? planned
    : orderByModelHealth(planned, target => isModelRouteUnavailable(target.providerId, target.model));
  /** 已判定「整体不可用」的供应商：其剩余模型不再逐个试探，避免为同一个网关故障重复付费。 */
  const lockedProviders = new Set<string>();
  let upstreamRequests = 0;
  let textAttempts = 0;
  let budgetExhausted = false;
  let modelOnlyFailover: string | undefined;
  let upgradePermitted = false;
  let discardDraftOnDispatch = false;
  let degradation: ModelResponseDegraded | undefined;

  candidateLoop: for (const [candidateIndex, candidate] of candidates.entries()) {
    if (upgrade && candidateIndex > 0 && !upgradePermitted) break;
    checkDeadline();
    const attempt: FailoverAttempt = { providerId: candidate.providerId, model: candidate.model, outcome: 'skipped', requests: 0,
      ...(upgrade && candidateIndex > 0 ? { intent: 'economy-upgrade' as const } : {}) };
    attempts.push(attempt);
    const imageNotice = generationOnlyModelNotice(candidate.providerId, candidate.model);
    if (imageNotice) {
      attempt.skipReason = 'capability'; attempt.detail = imageNotice;
      lastError = new Error('PROVIDER_CAPABILITY: ' + imageNotice);
      continue;
    }
    if (upgrade && (providerById(candidate.providerId).id !== candidate.providerId
      || getProviderOverride(candidate.providerId).enabled === false
      || !getConfiguredModels(providerById(candidate.providerId)).includes(candidate.model))) {
      attempt.skipReason = 'capability';
      attempt.detail = '同站升级目标已停用或不在配置模型列表';
      lastError = new Error(`PROVIDER_CAPABILITY: ${attempt.detail}`);
      continue;
    }
    if (modelOnlyFailover && candidate.providerId !== modelOnlyFailover) {
      attempt.skipReason = 'model-missing-scope';
      break candidateLoop;
    }
    if (!requestOptions.probe) {
      if (lockedProviders.has(candidate.providerId)) { attempt.skipReason = 'provider-locked'; continue; }
      const unavailable = isProviderRouteUnavailable(candidate.providerId);
      if (upgrade && getProviderHealth(candidate.providerId).status === 'half-open') {
        attempt.skipReason = 'cooldown';
        lastError = new Error('PROVIDER_COOLDOWN: 同站经济升级不额外发送探活请求，请先测试连接');
        continue;
      }
      if (unavailable) {
        attempt.skipReason = 'cooldown';
        lastError = new Error(`PROVIDER_COOLDOWN: ${providerDisplayName(candidate.providerId)} 正在冷却${unavailable === 'balance' ? '（余额已判定耗尽）' : ''}，请稍后重试或测试连接`);
        continue;
      }
    }
    // Measure exactly the candidate-local locale projection that will be sent, including added system overhead.
    let candidateMessages = requestOptions.probe ? messages : projectLocaleMessages(candidate.providerId,
      candidate.model, messages, requestOptions.localeEnhancement ?? getLocaleEnhancementConfig());
    const needs = describeRequestNeeds(candidateMessages, tools);
    const modelBudget = resolveModelRequestBudget({ target: candidate, reasoningLevel,
      maxOutputTokens: requestOptions.maxOutputTokens, maxContextTokens: requestOptions.maxContextTokens,
      probe: requestOptions.probe });
    const mismatch = requestOptions.requireDeclaredCapabilities ? declaredCapabilityMismatch(candidate, needs)
      : needs.audio || (!requestOptions.probe && attempts.length > 1) ? capabilityMismatch(candidate, needs) : undefined;
    if (mismatch) {
      attempt.skipReason = 'capability';
      attempt.detail = mismatch;
      if (needs.audio || requestOptions.requireDeclaredCapabilities) lastError = new Error(`PROVIDER_CAPABILITY: ${mismatch}`);
      continue;
    }
    const protocol = getEffectiveProtocol(candidate.providerId);
    const qualityScope = requestOptions.protectModelResponse && requestOptions.logSessionId && !requestOptions.probe && !upgrade
      ? JSON.stringify([requestOptions.logSessionId, candidate.providerId, candidate.model, protocol, reasoningLevel, Boolean(tools.length)])
      : undefined;
    const cooling = qualityScope && modelQualityCooldown(qualityScope);
    if (cooling) {
      degradation = new ModelResponseDegraded(cooling);
      attempt.skipReason = 'cooldown';
      attempt.detail = degradation.message;
      continue;
    }
    // 发送入口已经读取过 Key 时沿用同一份值，避免系统凭据存储的瞬时读取失败。
    let candidateKey: string;
    try {
      candidateKey = candidate.providerId === providerId && apiKey !== undefined
        ? apiKey : await getModelCredential(candidate.providerId);
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error; // 本机凭据故障不是供应商故障，不污染健康状态。
      continue;
    }
    signal?.throwIfAborted();
    if (!hasModelAccess(candidate.providerId, candidateKey)) { attempt.skipReason = 'no-key'; continue; }
    // A local policy refusal is not a sent/billable request and must precede reservations/probes.
    assertModelEgress(getEffectiveEndpoint(candidate.providerId,candidateKey));

    if (!requestOptions.probe && upstreamRequests >= tuning.requestLimit) {
      budgetExhausted = true;
      attempt.skipReason = 'budget';
      break;
    }
    const previous = attempts.slice(0, -1).findLast(item => item.requests > 0) ?? attempts.at(-2);
    if (previous && !upgrade) {
      try {
        requestOptions.onFailover?.({
          from: { providerId: previous.providerId, model: previous.model },
          to: { providerId: candidate.providerId, model: candidate.model },
          reason: previous.kind ?? previous.skipReason ?? 'network', attempt: attempts.length,
          ...(upgrade ? { intent: 'economy-upgrade' as const } : {}),
        });
      } catch {
        console.warn('供应商切换通知失败，请求继续执行');
      }
    }

    const candidateModel = candidate.model;
    if (!requestOptions.probe && !requestOptions.skipHealthProbe && getProviderHealth(candidate.providerId).status === 'half-open') {
      try {
        const probeBudget = requestOptions.taskUsageBudget ? {
          wish: requestOptions.taskUsageBudget.wish,
          beforeRequest: (probeSignal?: AbortSignal) => pauseDeadline(() => requestOptions.taskUsageBudget!.beforeRequest(probeSignal)),
          beginRequest: (probeSignal?: AbortSignal) =>
            beginTaskBudgetRequest(requestOptions.taskUsageBudget, probeSignal, pauseDeadline),
          observe: requestOptions.taskUsageBudget.observe.bind(requestOptions.taskUsageBudget),
          reservationContext: requestOptions.taskUsageBudget.reservationContext?.bind(requestOptions.taskUsageBudget),
          extendReservation: requestOptions.taskUsageBudget.extendReservation?.bind(requestOptions.taskUsageBudget),
        } : undefined;
        await testProviderConnection(candidate.providerId, candidateModel, signal, () => { upstreamRequests += 1; attempt.requests += 1; }, requestOptions.onRequestCompleted, probeBudget);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof UsageBudgetExceeded || error instanceof UsageBudgetUnavailable || error instanceof TaskBudgetPaused) throw error;
        if (error instanceof ProbeBusyError) attempt.skipReason = 'probe-busy';
        lastError = error;
        continue;
      }
    }

    let targetStarted: number | undefined;
    for (let index = 0; index < (requestOptions.probe ? 1 : attemptsPerProvider); index += 1) {
      checkDeadline();
      if (!requestOptions.probe) candidateMessages = requestOptions.toolHistoryReplay?.project(candidateMessages,
        { ...candidate, protocol }) ?? candidateMessages;
      let geminiPlan:GeminiTextPlan|undefined;
      if(protocol==='gemini')try{
        geminiPlan=await prepareGeminiTextPlan({providerId:candidate.providerId,model:candidateModel,apiModel:toApiModelName(candidate.providerId,candidateModel),
          baseEndpoint:getEffectiveEndpoint(candidate.providerId,candidateKey),messages:candidateMessages,tools,maxOutputTokens:outboundOutputLimit(candidate.providerId,modelBudget),
          thinkingBudget:getReasoningCapability({providerId:candidate.providerId,model:candidateModel}).thinkingBudgetTokens,cacheEnabled:!requestOptions.probe,signal});
      }catch(error){throw markExecutionFailure(error instanceof Error?error:new Error('GEMINI_CONFIGURATION_INVALID'),'configuration');}
      const contextUsage = withGeminiCachedContext(measureRequestContext(candidateMessages, tools,
        contextTarget(candidate.providerId, candidateModel), requestOptions.logSessionId),geminiPlan);
      notifyContextUsage(requestOptions.onContextUsage, contextUsage);
      assertRequestContextFits(contextUsage, requestOptions.maxContextTokens, modelBudget.maxOutputTokens);
      // 本地预算拒绝不属于一次上游请求，不能计失败或通过重试/切换绕过。
      const releaseBudget = await beginTaskBudgetRequest(requestOptions.taskUsageBudget, signal, pauseDeadline);
      let reservation: UsageReservationTicket | undefined;
      try {
        const wish = requestOptions.taskUsageBudget?.wish;
        const inputEstimate = wish ? Math.max(contextUsage.estimatedTotal, contextUsageTotal(contextUsage)) : 0;
        const wishOutput = wish?.limitOutput(inputEstimate, modelBudget.maxOutputTokens,
          protocol === 'gemini' ? getReasoningCapability(candidate).thinkingBudgetTokens ?? 1
            : protocol === 'anthropic' && modelBudget.maxOutputTokens >= 1025
              && getReasoningCapability(candidate).profile === 'anthropic-budget'
              && (reasoningLevel || !getReasoningCapability(candidate).canDisable) ? 1025 : 1);
        await assertFreshGlobalUsageBudget(signal);
        if (!requestOptions.probe && upstreamRequests >= tuning.requestLimit) { budgetExhausted = true; attempt.skipReason = 'budget'; break candidateLoop; }
        checkDeadline();
        if (upgrade && candidateIndex > 0 && previous?.requests) {
          try { requestOptions.onFailover?.({
            from: { providerId: previous.providerId, model: previous.model }, to: { ...candidate },
            reason: previous.kind ?? 'model-missing', attempt: attempts.length, intent: 'economy-upgrade',
          }); } catch { console.warn('经济模型升级通知失败，请求继续执行'); }
          checkDeadline();
        }
        for (let approval = 0; ; approval++) {
          try {
            reservation = await reserveUsageRequest({ providerId: candidate.providerId, model: candidateModel, messages: candidateMessages, tools,
              maxOutputTokens: wishOutput ?? modelBudget.maxOutputTokens, additionalInputTokens:geminiPlan?.additionalInputTokens, task: requestOptions.taskUsageBudget?.reservationContext?.(), signal });
            break;
          } catch (error) {
            if (!(error instanceof SharedTaskBudgetExceeded) || !requestOptions.taskUsageBudget?.extendReservation || approval >= 3) throw error;
            await pauseDeadline(() => requestOptions.taskUsageBudget!.extendReservation!(error.occupied, error.requested, signal));
          }
        }
        checkDeadline();
        if (discardDraftOnDispatch) {
          onDelta('');
          onThinking?.('');
          discardDraftOnDispatch = false;
        }
        requestOptions.onRequest?.();
        if(geminiPlan)try{await assertGeminiTextPlan(geminiPlan,signal);}
        catch(error){throw markExecutionFailure(error instanceof Error?error:new Error('GEMINI_CACHE_BINDING_CHANGED'),'configuration');}
        wish?.check();
        await markUsageRequestSent(reservation, signal);
        let billed = false;
        let emitted = false;
        const started = performance.now();
        const requestStartedAt = Date.now();
        let firstOutputMs: number | undefined;
        let responseQuality: CacheRequestPerformance['responseQuality'];
        const responsePerformance = (event: Pick<RequestObservation, 'durationMs' | 'usage'>): CacheRequestPerformance => ({
          startedAt: requestStartedAt, durationMs: event.durationMs,
          ...(firstOutputMs !== undefined ? { firstOutputMs: Math.min(firstOutputMs, event.durationMs) } : {}),
          ...(!event.usage?.estimated && event.usage ? { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens } : {}),
          ...(responseQuality ? { responseQuality } : {}),
        });
        targetStarted ??= started;
        const previousRequest = index === 0 ? attempts.slice(0, -1).findLast(item => item.requests > 0) : undefined;
        const observation = { model: candidateModel, previous: previousRequest
          ? { providerId: previousRequest.providerId, model: previousRequest.model } : undefined };
        const forwardDelta = (text: string) => { signal.throwIfAborted(); if (text) firstOutputMs ??= performance.now() - started; emitted = true; notifyStreamObserver(onDelta, text); };
        const forwardThinking = onThinking ? (text: string) => { signal.throwIfAborted(); if (text) firstOutputMs ??= performance.now() - started; emitted = true; notifyStreamObserver(onThinking, text); } : undefined;
        upstreamRequests += 1;
        const retryAttempt = textAttempts++;
        attempt.requests += 1;
        const auditTaskId = requestOptions.taskUsageBudget?.reservationContext?.().id;
        const explicitCache=geminiPlan?.objectDigest?{explicitCache:{revision:1 as const,provider:'gemini' as const,
          objectDigest:geminiPlan.objectDigest,reservedInputTokens:geminiPlan.additionalInputTokens}}:{};
        const traceContext: ModelTraceContext = { traceId: crypto.randomUUID(), providerId: candidate.providerId, model: candidateModel,
          protocol, sessionId: requestOptions.logSessionId, requestId: reservation?.requestId, probe: !!requestOptions.probe, contextEpoch: restoreContextEpoch(requestOptions.contextEpoch) };
        if(requestOptions.cacheTaskTracker)cacheTaskTrackers.set(traceContext,requestOptions.cacheTaskTracker);
        const actualBudget = outboundOutputLimit(candidate.providerId, modelBudget, reservation?.maxOutputTokens ?? wishOutput);
        const report = createRequestReporter(event => {
          wish?.record(event, inputEstimate, actualBudget ?? modelBudget.maxOutputTokens);
          const audit = { ...explicitCache,selectedProviderId:providerId,selectedModel:model,providerId:candidate.providerId,model:candidateModel,
            routeReason:candidate.providerId!==providerId?'provider-fallback' as const:candidateModel!==model?'model-fallback' as const:retryAttempt>0?'retry' as const:'selected' as const,
            taskId:auditTaskId,attemptId:traceContext.traceId,...(traceContext.contextEpoch?{contextEpoch:restoreContextEpoch(traceContext.contextEpoch)}:{}),performance:responsePerformance(event),reasoning:reasoningLevel,...providerReceipts.get(traceContext),cache:partialRequestCache.get(traceContext)?.(),cachePrefix:readCachePrefix(traceContext),cachePolicy:cachePolicyReceipts.get(traceContext),outcome:event.outcome,retryAttempt };
          requestOptions.onRequestCompleted?.({ ...event, retryAttempt, audit });
        });
        // 外层中止会立即返回；先同步记录已发送请求，避免异步结算晚到使取消用量漏记。
        const reportCancelled = () => report({ ...usageReservationMetadata(reservation),
          providerId: candidate.providerId, model: candidateModel, probe: !!requestOptions.probe,
          outcome: 'cancelled', durationMs: performance.now() - started, usage: partialRequestUsage.get(traceContext)?.() });
        signal.addEventListener('abort', reportCancelled, { once: true });
        const replayTarget = { providerId: candidate.providerId, model: candidateModel, protocol };
        const replayItems = candidateMessages.reduce((count, message) =>
          count + reasoningReplayCount(message.reasoningReplay, replayTarget), 0);
        const requestLog = beginExecutionLog('model', 'request', {
          ...modelRequestLogFields({ target: candidate, reasoningLevel, maxOutputTokens: actualBudget }), replayItems,
          estimatedInputTokens: contextUsage.estimatedTotal, calibratedInputTokens: contextUsageTotal(contextUsage),
          contextWindowTokens: requestOptions.maxContextTokens, recoveryInputTokens: contextUsage.recoveryInputBudget,
          providerId: candidate.providerId, model: candidateModel,
          protocol, sessionId: requestOptions.logSessionId, parentTraceId: requestOptions.logTraceId });
        try {
          const result = protocol === 'anthropic'
            ? await streamAnthropic(candidate.providerId, candidateModel, candidateMessages, candidateKey, forwardDelta, signal, tools, forwardThinking, actualBudget, undefined, reasoningLevel, traceContext)
            : protocol === 'responses'
              ? await streamResponses(candidate.providerId, candidateModel, candidateMessages, candidateKey, forwardDelta, signal, tools, forwardThinking, actualBudget, undefined, reasoningLevel, traceContext)
              : protocol==='gemini'
                ? await streamGemini(candidate.providerId,candidateModel,candidateMessages,candidateKey,forwardDelta,signal,tools,forwardThinking,actualBudget,undefined,traceContext,geminiPlan)
                : await streamOpenAICompat(candidate.providerId, candidateModel, candidateMessages, candidateKey, forwardDelta, signal, tools, forwardThinking, reasoningLevel, actualBudget, undefined, traceContext);
          signal.throwIfAborted();
          responseQuality = modelContentAnomaly(result.text, result.toolCalls.length);
          if (qualityScope) {
            const anomaly = observeModelQuality(qualityScope, responseQuality);
            if (anomaly) throw new ModelResponseDegraded(anomaly);
          }
          await recordModelTraceResult(traceContext, { outcome: 'success', usage: result.usage });
          requestLog.finish('success', { signal, inputTokens: result.usage?.estimated ? undefined : result.usage?.inputTokens });
          const { rejection: _rejection, ...acceptedContext } = contextUsage;
          const reportedContext = withReportedContextUsage(acceptedContext, result.usage?.inputTokens, result.usage?.estimated);
          rememberContextCalibration(requestOptions.logSessionId, reportedContext, true);
          notifyContextUsage(requestOptions.onContextUsage, reportedContext);
          billed = true;
          await finishUsageRequest(reservation, { providerId: candidate.providerId, model: candidateModel, probe: !!requestOptions.probe, outcome: 'success', durationMs: performance.now() - started, usage: result.usage });
          checkDeadline();
          const completedAt = performance.now();
          const duration = completedAt - started;
          requestOptions.taskUsageBudget?.observe({ ...usageReservationMetadata(reservation), providerId: candidate.providerId, model: candidateModel, probe: !!requestOptions.probe,
            outcome: 'success', durationMs: duration, usage: fillEstimatedTokenUsage(result.usage,
              Math.ceil(JSON.stringify(candidateMessages).length / 4)+(geminiPlan?.additionalInputTokens??0),
              Math.ceil((result.text.length + result.thinking.length + JSON.stringify(result.toolCalls).length) / 4)) });
          report({ ...usageReservationMetadata(reservation), providerId: candidate.providerId, model: candidateModel, probe: !!requestOptions.probe,
            outcome: 'success', durationMs: duration, usage: result.usage });
          releaseBudget();
          attempt.durationMs = completedAt - targetStarted;
          recordProviderSuccess(candidate.providerId, duration, observation);
          recordModelSuccess(candidate.providerId, candidateModel, duration);
          await flushEndpointStats();
          attempt.outcome = 'success';
          const switched = candidate.providerId !== providerId || candidateModel !== model.trim();
          rememberFailoverTrace(providerId, model, candidate.providerId, candidateModel, switched, attempts, true);
          return {
            ...usageReservationMetadata(reservation),
            retryAttempt,
            audit: { ...explicitCache,selectedProviderId:providerId,selectedModel:model,providerId:candidate.providerId,model:candidateModel,
              routeReason:candidate.providerId!==providerId?'provider-fallback':candidateModel!==model?'model-fallback':retryAttempt>0?'retry':'selected',
              taskId:auditTaskId,attemptId:traceContext.traceId,...(traceContext.contextEpoch?{contextEpoch:restoreContextEpoch(traceContext.contextEpoch)}:{}),performance:responsePerformance({durationMs:duration,usage:result.usage}),reasoning:reasoningLevel,...providerReceipts.get(traceContext),cache:partialRequestCache.get(traceContext)?.(),cachePrefix:readCachePrefix(traceContext),cachePolicy:cachePolicyReceipts.get(traceContext),outcome:'success',retryAttempt },
            text: result.text,
            thinking: result.thinking,
            reasoningReplay: result.reasoningReplay,
            providerId: candidate.providerId,
            model: candidateModel,
            usage: result.usage,
            switched,
            toolCalls: result.toolCalls,
            attempts,
          };
        } catch (error) {
          if (error instanceof Error && !signal.aborted) responseQuality ??= modelTransportAnomaly(error);
          if (!signal.aborted && !requestOptions.probe && isContextWindowRejection(error)) {
            const rejected = withRejectedContextUsage(contextUsage, actualBudget ?? modelBudget.maxOutputTokens, requestOptions.maxContextTokens);
            if (!emitted) rememberRejectedContextError(error, rejected);
            rememberContextCalibration(requestOptions.logSessionId, rejected);
            notifyContextUsage(requestOptions.onContextUsage, rejected);
          }
          requestLog.finish('failure', { error, signal });
          await recordModelTraceResult(traceContext, { outcome: signal.aborted ? 'cancelled' : 'failure', usage: partialRequestUsage.get(traceContext)?.() });
          const completedAt = performance.now();
          const failed: RequestObservation = { ...usageReservationMetadata(reservation), providerId: candidate.providerId, model: candidateModel, probe: !!requestOptions.probe,
            outcome: signal.aborted ? 'cancelled' : 'failure', durationMs: completedAt - started, usage: partialRequestUsage.get(traceContext)?.() };
          if (!billed) await finishUsageRequest(reservation, failed);
          report(failed);
          releaseBudget();
          attempt.durationMs = completedAt - targetStarted;
          // Caller cancellation wins; local observer failures must never affect provider health or recovery.
          signal.throwIfAborted();
          if (error instanceof StreamObserverFailure) {
            attempt.outcome = 'failed';
            if (error.original instanceof Error) {
              streamObserverErrors.add(error.original);
              markExecutionFailure(error.original, 'internal');
            }
            throw error.original;
          }
          const normalizedError = error instanceof Error
            ? error
            : new Error(typeof error === 'string' ? error : JSON.stringify(error));
          lastError = normalizedError;
          // 调用方中止或整体时限到期交由外层解释，不计为供应商故障。
          signal.throwIfAborted();
          // 没有中止信号的 AbortError 是传输故障；已有输出仍由 stream 分类禁止重放。
          const failureError = normalizeAbortFailure(normalizedError, emitted);
          lastError = failureError;
          const cacheRejected = (failureError as { cachePolicyRejected?: boolean }).cachePolicyRejected === true;
          if (cacheRejected && !emitted && !requestOptions.probe && index + 1 < attemptsPerProvider && upstreamRequests < tuning.requestLimit) {
            attempt.outcome = 'failed'; attempt.kind = 'request'; attempt.detail = 'CACHE_POLICY_PARAMETER';
            beginExecutionLog('model', 'cache_policy_fallback', { providerId: candidate.providerId, model: candidateModel,
              protocol, sessionId: requestOptions.logSessionId, parentTraceId: requestOptions.logTraceId }).finish('info');
            continue;
          }
          if (!emitted && !requestOptions.probe && index + 1 < attemptsPerProvider
            && upstreamRequests < tuning.requestLimit
            && requestOptions.toolHistoryReplay?.recover(failureError, candidateMessages, { ...candidate, protocol })) {
            beginExecutionLog('model', 'history_replay', { providerId: candidate.providerId, model: candidateModel,
              protocol, sessionId: requestOptions.logSessionId, parentTraceId: requestOptions.logTraceId }).finish('info');
            await waitForRateLimitRetry(candidate.providerId, candidateModel, 250, undefined, signal,
              requestOptions.onRetryWait, 'history-replay');
            continue;
          }
          if (failureError instanceof ToolCallFormatError) throw attachFailoverTrace(failureError, attempts, budgetExhausted);
          const failure = classifyProviderFailure(failureError, emitted);
          const reconnect = Boolean(requestOptions.reconnectInterruptedStreams) && canReconnectInterrupted(failureError);
          if (reconnect) Object.assign(failureError, { providerReconnectHandled: true });
          const transportAnomaly = modelTransportAnomaly(failureError);
          const tripped = qualityScope && transportAnomaly && observeModelQuality(qualityScope, transportAnomaly);
          const qualityFailure = failureError instanceof ModelResponseDegraded ? failureError
            : tripped ? new ModelResponseDegraded(tripped) : undefined;
          if (qualityFailure) degradation = qualityFailure;
          const replaceable = !emitted || requestOptions.replaceInterruptedDraft === true;
          const policyDecision = recoveryDecision(failure, index, retryTuning);
          let decision = policyDecision;
          if (qualityFailure || (reconnect && transportAnomaly === 'timeout' && replaceable)) {
            decision = replaceable ? 'failover' : 'throw';
          } else if (reconnect && policyDecision !== 'failover' && policyDecision !== 'model-failover') {
            decision = index + 1 < attemptsPerProvider ? 'retry' : replaceable ? 'failover' : 'throw';
          }
          const healthScope = cacheRejected || failure.kind === 'request' || failureError instanceof ModelResponseDegraded ? 'none' : failureScope(failure);
          recordProviderFailure(candidate.providerId, failure, { ...observation, healthScope, durationMs: completedAt - started });
          if (healthScope === 'provider') lockedProviders.add(candidate.providerId);
          await flushEndpointStats();
          attempt.outcome = 'failed';
          attempt.kind = failure.kind;
          attempt.code = failure.code || undefined;
          if (qualityFailure) attempt.detail = qualityFailure.message;
          if (upgrade) {
            if (candidateIndex === 0 && canUpgradeEconomyFailure(failure, emitted, tuning.accountThrottleSeconds)) {
              upgradePermitted = true;
              continue candidateLoop;
            }
            // No network/account/partial-output escalation and no third target or whole-loop replay.
            rememberFailoverTrace(providerId, model, candidate.providerId, candidateModel, false, attempts, false);
            throw attachFailoverTrace(failureError, attempts, budgetExhausted);
          }
          if (!requestOptions.reconnectInterruptedStreams && emitted && failure.kind === 'stream') {
            failureError.message += '；未启用自动恢复，本次不会自动重放';
          }
          if (decision === 'throw' || requestOptions.probe) {
            rememberFailoverTrace(providerId, model, candidate.providerId, candidateModel, false, attempts, false);
            throw attachFailoverTrace(qualityFailure ?? failureError, attempts, budgetExhausted);
          }
          if (decision === 'model-failover') {
            modelOnlyFailover = candidate.providerId;
            continue candidateLoop;
          }
          if (failure.kind === 'quota') {
            markProviderBalanceExhausted(candidate.providerId);
            continue candidateLoop;
          }
          if (decision === 'failover' || index + 1 >= attemptsPerProvider) {
            discardDraftOnDispatch = emitted && replaceable;
            continue candidateLoop;
          }
          if (upstreamRequests >= tuning.requestLimit) { budgetExhausted = true; attempt.skipReason = 'budget'; break candidateLoop; }
          const delayMs = nextDelay(index, failure.retryAfter);
          if (delayMs >= Math.min(remainingMs(), requestOptions.remainingRetryMs?.() ?? Infinity)) {
            throw attachFailoverTrace(new Error('FAILOVER_DEADLINE: 剩余调用时限不足以完成本次等待，已停止自动重试'), attempts, budgetExhausted);
          }
          if (reconnect && emitted) {
            notifyStreamObserver(onDelta, '');
            if (onThinking) notifyStreamObserver(onThinking, '');
          }
          if (failure.kind === 'rate-limit' || reconnect) {
            await waitForRateLimitRetry(candidate.providerId, candidateModel, delayMs, failure.retryAfter, signal, requestOptions.onRetryWait, reconnect ? 'reconnect' : undefined);
          } else await waitForRetry(delayMs, signal);
          attempt.durationMs = performance.now() - targetStarted;
        } finally { signal.removeEventListener('abort', reportCancelled); }
      } finally {
        try { await releaseUnsentUsageRequest(reservation); } finally { releaseBudget(); }
      }
    }
  }

  const finalError = degradation ?? (lastError instanceof Error ? lastError : new Error('NO_AVAILABLE_PROVIDER'));
  const settled = [...attempts].reverse().find(item => item.requests > 0);
  rememberFailoverTrace(providerId, model, settled?.providerId ?? providerId, settled?.model ?? model, true, attempts, false);
  throw attachFailoverTrace(finalError, attempts, budgetExhausted);
}

/** 供应商展示名；中转站分组等自定义 id 取不到时回落到 id，不抛错。 */
function providerDisplayName(providerId: string): string {
  try { return getProviderConnectionName(providerId) || providerId; } catch { return providerId; }
}

/**
 * 降级记录挂到 error 上而不是拼进 message：
 * `formatProviderFailureMessage` 依赖 `API_401` / `TRANSPORT_*` 的原始模式匹配，
 * 拼字符串会让这些分支全部失效。
 */
function attachFailoverTrace<T extends Error>(error: T, attempts: readonly FailoverAttempt[], budgetExhausted: boolean): T {
  markExecutionFailure(error, error instanceof KeyringError ? 'internal'
    : attempts.length > 0 && attempts.every(attempt => attempt.skipReason === 'no-key') ? 'configuration'
    : 'provider');
  if (attempts.length < 2 && !budgetExhausted && !attempts.some(attempt => attempt.skipReason === 'deadline')) return error;
  return Object.assign(error, {
    failoverTrace: formatFailoverTrace(attempts, providerDisplayName),
    ...(budgetExhausted ? { failoverBudgetExhausted: true } : {}),
  });
}

/** 只记录真正发生过降级选择的调用，正常一次成功不写历史，避免刷满记录。 */
function rememberFailoverTrace(
  requestedProviderId: string,
  requestedModel: string,
  settledProviderId: string,
  settledModel: string,
  switched: boolean,
  attempts: readonly FailoverAttempt[],
  completed: boolean,
): void {
  if (attempts.length < 2 && !attempts.some(attempt => attempt.skipReason === 'deadline')) return;
  recordFailoverTrace({
    at: new Date().toISOString(),
    requestedProviderId,
    requestedModel,
    settledProviderId,
    settledModel,
    switched: switched && completed,
    summary: formatFailoverTrace(attempts, providerDisplayName),
    attempts: attempts.map(item => ({ ...item })),
  });
}

export async function testProviderConnection(providerId: string, model: string, signal?: AbortSignal, onProbe?: () => void,
  onRequestCompleted: (event: RequestObservation) => void = event => accountRequestUsage(event, 'probe'), taskUsageBudget?: TaskRequestBudget): Promise<ChatResult> {
  return probeOnce(providerId, async activeSignal => {
    let success: RequestObservation | undefined;
    const report = createRequestReporter(onRequestCompleted);
    const result = await streamChatDetailed(providerId, model, [{ role: 'user', content: 'OK' }], () => undefined,
      activeSignal, [], undefined, undefined, undefined, { singleProvider: true, maxOutputTokens: 1, probe: true, onRequest: onProbe, taskUsageBudget,
        onRequestCompleted: event => {
          if (event.outcome === 'success') success = event;
          else report(event);
        } });
    // 连接测试也可能不返回 usage；不得将未知用量伪装成零消耗。
    const usage = fillEstimatedTokenUsage(result.usage, 1, Math.ceil((result.text.length + result.thinking.length) / 4));
    report({ ...usageReservationMetadata(result), providerId: result.providerId, model: result.model, probe: true, outcome: 'success',
      durationMs: success?.durationMs ?? 0, usage, audit: success?.audit ?? result.audit, retryAttempt: success?.retryAttempt ?? result.retryAttempt });
    return { ...result, usage };
  }, signal);
}

export async function streamChat(
  providerId: string,
  model: string,
  messages: ChatMessage[],
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const result = await streamChatDetailed(providerId, model, messages, onDelta, signal);
  return result.text;
}

// OpenAI 兼容 API（DeepSeek / OpenAI / Kimi / 智谱 / 通义 / 豆包 / MiniMax）
/** In-memory endpoint override used only by an explicit unsaved-configuration probe. */
interface ProbeEndpoint {
  insecureHttpOrigin?: string;
  endpoint: string;
  headers: Record<string, string>;
  observe: ReturnType<typeof createProbeEvidence>['observe'];
}

export interface UnsavedProbeConfig {
  insecureHttpOrigin?: string;
  providerId: string;
  baseUrl: string;
  protocol: ModelProtocol;
  apiKey: string;
  headers?: Record<string, string>;
}

/** Reuses the production protocol parsers without saving credentials, changing health or failing over. */
export async function streamUnsavedConfigurationProbe(config: UnsavedProbeConfig, model: string,
  messages: ChatMessage[], tools: ToolDefinition[], signal?: AbortSignal,
  options: { maxOutputTokens?: number } = {}): Promise<ChatResult> {
  const log = beginExecutionLog('model', 'model_call', { providerId: config.providerId, model, protocol: config.protocol });
  try {
    const result = await streamUnsavedConfigurationProbeInternal(config, model, messages, tools, signal, options.maxOutputTokens);
    log.finish('success', { signal });
    return result;
  } catch (error) {
    const safeError = configTestFailure(error, 'test', [config.apiKey, ...Object.values(config.headers ?? {})]);
    log.finish('failure', { error: new Error(safeError.detail), signal });
    throw error;
  }
}

async function streamUnsavedConfigurationProbeInternal(config: UnsavedProbeConfig, model: string,
  messages: ChatMessage[], tools: ToolDefinition[], signal?: AbortSignal, maxOutputTokens = 512): Promise<ChatResult> {
  signal?.throwIfAborted();
  const imageNotice = generationOnlyModelNotice(config.providerId, model);
  if (imageNotice) { throw markExecutionFailure(new Error('PROVIDER_CAPABILITY: ' + imageNotice), 'configuration'); }
  await assertFreshGlobalUsageBudget(signal);
  const endpoint = buildModelEndpoint(config.baseUrl, config.protocol, config.insecureHttpOrigin);
  assertModelEgress(endpoint ?? '');
  await assertUnboundedUsageRequest(signal, '未保存模型配置探测');
  if (!endpoint || !config.apiKey.trim()) throw new Error('INVALID_PROBE_CONFIGURATION');
  const probe = createProbeEvidence(config, endpoint, model, maxOutputTokens);
  const target: ProbeEndpoint = { endpoint, insecureHttpOrigin: config.insecureHttpOrigin, headers: config.headers ?? {}, observe: probe.observe };
  const deadline = createRequestDeadline(30_000, signal);
  const started = performance.now();
  let result: Awaited<ReturnType<typeof streamOpenAICompat>> | undefined;
  const traceContext: ModelTraceContext = { traceId: crypto.randomUUID(), providerId: config.providerId, model, protocol: config.protocol, probe: true };
  try {
    const invoke = config.protocol === 'anthropic'
      ? streamAnthropic(config.providerId, model, messages, config.apiKey, () => undefined, deadline.signal, tools, undefined, maxOutputTokens, target, undefined, traceContext)
      : config.protocol === 'responses'
        ? streamResponses(config.providerId, model, messages, config.apiKey, () => undefined, deadline.signal, tools, undefined, maxOutputTokens, target, undefined, traceContext)
        : config.protocol==='gemini'
          ? streamGemini(config.providerId,model,messages,config.apiKey,()=>undefined,deadline.signal,tools,undefined,maxOutputTokens,target,traceContext)
          : streamOpenAICompat(config.providerId, model, messages, config.apiKey, () => undefined, deadline.signal, tools, undefined, undefined, maxOutputTokens, target, traceContext);
    const response = await abortable(invoke, deadline.signal);
    deadline.check();
    const evidence = probe.complete(response);
    result = response;
    return { ...result, providerId: config.providerId, model, switched: false, evidence };
  } finally {
    const outcome = result ? 'success' : deadline.signal.aborted ? 'cancelled' : 'failure';
    const usage = result?.usage ?? partialRequestUsage.get(traceContext)?.();
    await recordModelTraceResult(traceContext, { outcome, usage });
    accountRequestUsage({ providerId: config.providerId, model, probe: true,
      outcome, durationMs: performance.now() - started, usage,
      audit: { selectedProviderId: config.providerId, selectedModel: model, providerId: config.providerId, model,
        routeReason: 'selected', attemptId: traceContext.traceId, outcome, retryAttempt: 0,
        ...probe.audit(providerReceipts.get(traceContext)), cache: partialRequestCache.get(traceContext)?.(), cachePrefix: readCachePrefix(traceContext) } }, 'probe');
    deadline.dispose();
  }
}

async function streamGemini(providerId:string,model:string,messages:ChatMessage[],apiKey:string,onDelta:(text:string)=>void,
  signal?:AbortSignal,tools:ToolDefinition[]=[],onThinking?:(text:string)=>void,maxOutputTokens?:number,probeTarget?:ProbeEndpoint,traceContext?:ModelTraceContext,prepared?:GeminiTextPlan) {
  validateChatAudio(messages);
  const base=probeTarget?.endpoint??getEffectiveEndpoint(providerId,apiKey);
  if(!base)throw new Error(endpointConfigurationError(providerId,apiKey));
  const actualModel=probeTarget?model:toApiModelName(providerId,model);
  const budget=!probeTarget?getReasoningCapability({providerId,model}).thinkingBudgetTokens:undefined;
  if(budget!==undefined&&(!Number.isSafeInteger(budget)||budget<1||budget>1000000||maxOutputTokens!==undefined&&budget>maxOutputTokens))throw new Error('MODEL_OUTPUT_BUDGET: Gemini思考预算无效或超过总输出上限');
  const plan=prepared??await prepareGeminiTextPlan({providerId,model,apiModel:actualModel,baseEndpoint:base,messages,tools,maxOutputTokens,
    thinkingBudget:budget,cacheEnabled:!probeTarget&&!traceContext?.probe,signal});
  const endpoint=plan.url,request={...plan.request,generationConfig:{...(plan.request.generationConfig as Record<string,unknown>),...(maxOutputTokens?{maxOutputTokens}:{})}};
  if(!prepared)await assertGeminiTextPlan(plan,signal);
  let response:Response;
  try{response=await providerFetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',
    ...(probeTarget?.headers??getConfiguredHeaders(providerId)),'x-goog-api-key':apiKey},
    body:JSON.stringify(await projectedCacheRequest({providerId,model,endpoint:base,protocol:'gemini',context:traceContext,probe:!!probeTarget,request})),
    signal,redirect:'error'}, {replay:false,...(probeTarget?{insecureHttpOrigin:probeTarget.insecureHttpOrigin}:{}),
    trace:traceContext??{providerId,model,protocol:'gemini',probe:!!probeTarget}});}
  catch(error){throw normalizeProviderTransportError(error);}
  if(!response.ok)throw await checkedCachePolicyError(response,signal,traceContext);
  const parser=createGeminiResponse({providerId,model,tools:tools.length,probeOneToken:maxOutputTokens===1,onDelta,onThinking,
    usage:trackedTokenUsage('gemini',traceContext)});
  await consumeSse(response,json=>{probeTarget?.observe(json);observeProviderReceipt(traceContext,json);parser.observe(json);},signal);
  const result=parser.finish();
  if(plan.additionalInputTokens&&(!result.usage.estimated&&result.usage.inputTokens<plan.additionalInputTokens
    ||result.usage.cacheReadTokens!==undefined&&result.usage.cacheReadTokens<plan.additionalInputTokens))
    throw markExecutionFailure(new Error('STREAM_INVALID_USAGE: Gemini缓存回执小于已核对象Token数，请核对供应商；不自动重试'),'configuration');
  if(result.usage.estimated&&plan.additionalInputTokens)result.usage.inputTokens=Math.max(result.usage.inputTokens,plan.additionalInputTokens);
  return result;
}

async function streamOpenAICompat(
  providerId: string,
  model: string,
  messages: ChatMessage[],
  apiKey: string,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
  tools: ToolDefinition[] = [],
  onThinking?: (text: string) => void,
  reasoningLevel?: PowerLevel,
  maxOutputTokens?: number,
  probeTarget?: ProbeEndpoint,
  traceContext?: ModelTraceContext,
): Promise<{ text: string; thinking: string; usage: ChatUsage; toolCalls: NativeToolCall[]; reasoningReplay?: ReasoningReplay }> {
  const local = isLocalModelProvider(providerId) && !probeTarget;
  if (local && !getConfiguredModels(providerById(providerId)).includes(model)) {
    throw new Error('PROVIDER_CAPABILITY: 请在本地直连设置中刷新并选择服务已提供的模型。');
  }
  const textOnlyLocal = isTextOnlyLocalModel(providerId, model) && local;
  if (textOnlyLocal) {
    tools = [];
    messages = messages.map(message => ({ role: message.role, content: message.content }));
  }
  const endpoint = probeTarget?.endpoint ?? getEffectiveEndpoint(providerId, apiKey);
  if (!endpoint) throw new Error(endpointConfigurationError(providerId, apiKey));

  let res: Response;
  try {
    res = await providerFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        ...(probeTarget?.headers ?? getConfiguredHeaders(providerId)),
      },
      body: JSON.stringify(await projectedCacheRequest({ providerId, model, endpoint, protocol: 'openai', context: traceContext, probe: !!probeTarget, request: {
        model: probeTarget ? model : toApiModelName(providerId, model),
        messages: openAIMessageHistory(messages, { providerId, model }),
        stream: true,
        stream_options: { include_usage: true },
        ...(maxOutputTokens ? getReasoningCapability({ providerId, model }).profile?.startsWith('openai-')
          ? { max_completion_tokens: maxOutputTokens } : { max_tokens: maxOutputTokens } : {}),
        ...reasoningRequestOptions(providerId, model, reasoningLevel),
        ...(tools.length && providerId === 'qwen' && /^qwen/i.test(toApiModelName(providerId, model))
          ? { parallel_tool_calls: true } : {}),
        ...(tools.length ? { tools: nativeToolDefinitions(tools, 'openai'), tool_choice: 'auto' } : {}),
      }})),
      signal,
      ...(probeTarget || local ? { redirect: 'error' as const } : {}),
    }, { ...(probeTarget ? { replay: false, insecureHttpOrigin: probeTarget.insecureHttpOrigin } : {}),
      trace: traceContext ?? { providerId, model, protocol: 'openai', probe: !!probeTarget } });
  } catch (error) {
    throw normalizeProviderTransportError(error);
  }

  if (!res.ok) {
    throw await checkedCachePolicyError(res, signal, traceContext);
  }

  let full = '';
  let thinking = '';
  let nativeReasoning: string | undefined;
  let finishReason = '';
  const usageTracker = trackedTokenUsage('openai', traceContext);
  const usage = usageTracker.usage;
  const pendingCalls = new PendingToolCalls<number>();
  await consumeSse(res, (json) => {
    probeTarget?.observe(json);
    if (json.type === 'error' || json.error) throw new Error(`STREAM_PROVIDER_ERROR: ${readTextValue(json.error?.message) || readTextValue(json.error?.type) || readTextValue(json.message) || readTextValue(json.code) || '供应商流式错误'}`);
    // Validate all choices before notifying observers or retaining tool arguments.
    // Missing/null containers and empty usage tails remain compatible placeholders.
    if (json.choices != null) {
      if (!Array.isArray(json.choices)) throw new Error('STREAM_INVALID_EVENT: OpenAI choices 必须为数组');
      for (const choice of json.choices) {
        if (!choice || typeof choice !== 'object' || Array.isArray(choice)) {
          throw new Error('STREAM_INVALID_EVENT: OpenAI choice 必须为对象');
        }
        if (choice.delta != null && (typeof choice.delta !== 'object' || Array.isArray(choice.delta))) {
          throw new Error('STREAM_INVALID_EVENT: OpenAI delta 必须为对象');
        }
      }
    }
    const thinkingDelta = readThinkingDelta(json);
    if (finishReason && (thinkingDelta || readTextValue(json.choices?.[0]?.delta?.content)
      || json.choices?.[0]?.delta?.tool_calls?.length)) {
      throw new Error('STREAM_OUTPUT_AFTER_FINISH: 结束原因之后收到额外正文、思考或工具增量');
    }
    const nativeReasoningDelta = json.choices?.[0]?.delta?.reasoning_content;
    if (typeof nativeReasoningDelta === 'string') {
      nativeReasoning = appendResponseText(nativeReasoning ?? '', nativeReasoningDelta, MAX_THINKING_CHARS);
    }
    if (thinkingDelta) {
      thinking = appendResponseText(thinking, thinkingDelta, MAX_THINKING_CHARS);
      onThinking?.(thinking);
    }
    observeProviderReceipt(traceContext,json);
    finishReason = String(json.choices?.[0]?.finish_reason ?? json.choices?.[0]?.delta?.finish_reason ?? json.finish_reason ?? finishReason);
    if (maxOutputTokens !== 1 && (finishReason === 'length' || finishReason === 'max_tokens')) throw new Error('STREAM_OUTPUT_INCOMPLETE');
    const delta = readTextValue(json.choices?.[0]?.delta?.content);
    if (delta) {
      full = appendResponseText(full, delta, MAX_TEXT_CHARS);
      onDelta(full);
    }
    if (json.usage) {
      observeProviderReceipt(traceContext,json);
      usageTracker.read(json.usage);
    }
    const toolParts = json.choices?.[0]?.delta?.tool_calls ?? [];
    if (!Array.isArray(toolParts)) throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', '工具增量列表必须为数组');
    for (const part of toolParts) {
      if (!part || typeof part !== 'object' || Array.isArray(part)) {
        throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', '工具增量条目必须为对象');
      }
      const index = Number(part.index ?? 0);
      pendingCalls.append(index, { id: readTextValue(part.id), name: readTextValue(part.function?.name), json: readTextValue(part.function?.arguments) });
    }
  }, signal);
  const toolCalls = finalizeNativeCalls([...pendingCalls.values()]);
  if (maxOutputTokens !== 1 && (finishReason === 'length' || finishReason === 'max_tokens')) throw new Error('STREAM_OUTPUT_INCOMPLETE');
  if (maxOutputTokens !== 1 && !full && !thinking && !toolCalls.length) throw new Error('STREAM_EMPTY_RESPONSE');
  usageTracker.finish();
  return { text: full, thinking, usage, toolCalls: textOnlyLocal ? [] : toolCalls, reasoningReplay: nativeReasoning !== undefined
    ? { providerId, model, protocol: 'openai', content: nativeReasoning } : undefined };
}

export function reasoningRequestOptions(providerId: string, model: string, reasoningLevel?: PowerLevel): Record<string, unknown> {
  return reasoningOptions(getReasoningCapability({ providerId, model }), getEffectiveProtocol(providerId), reasoningLevel);
}

// Anthropic Messages API
async function streamAnthropic(
  providerId: string,
  model: string,
  messages: ChatMessage[],
  apiKey: string,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
  tools: ToolDefinition[] = [],
  onThinking?: (text: string) => void,
  maxOutputTokens?: number,
  probeTarget?: ProbeEndpoint,
  reasoningLevel?: PowerLevel,
  traceContext?: ModelTraceContext,
): Promise<{ text: string; thinking: string; usage: ChatUsage; toolCalls: NativeToolCall[]; reasoningReplay?: ReasoningReplay }> {
  const endpoint = probeTarget?.endpoint ?? getEffectiveEndpoint(providerId, apiKey);
  if (!endpoint) throw new Error(endpointConfigurationError(providerId, apiKey));
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => chatContentToText(message.content))
    .join('\n\n') || 'You are CodeGhost, a helpful coding assistant.';
  const msgs = anthropicMessageHistory(messages, { providerId, model });

  let res: Response;
  try {
    res = await providerFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        ...(!probeTarget ? anthropicReasoningHeaders(model, Boolean(reasoningLevel), tools.length > 0) : {}),
        ...(probeTarget?.headers ?? getConfiguredHeaders(providerId)),
      },
      body: JSON.stringify(await projectedCacheRequest({ providerId, model, endpoint, protocol: 'anthropic', context: traceContext, probe: !!probeTarget, request: {
        model: probeTarget ? model : toApiModelName(providerId, model),
        system,
        messages: msgs,
        max_tokens: maxOutputTokens || 4096,
        ...(!probeTarget ? reasoningOptions(getReasoningCapability({ providerId, model }), 'anthropic', reasoningLevel, maxOutputTokens) : {}),
        stream: true,
        ...(tools.length ? { tools: nativeToolDefinitions(tools, 'anthropic') } : {}),
      }})),
      signal,
      ...(probeTarget ? { redirect: 'error' as const } : {}),
    }, { ...(probeTarget ? { replay: false, insecureHttpOrigin: probeTarget.insecureHttpOrigin } : {}),
      trace: traceContext ?? { providerId, model, protocol: 'anthropic', probe: !!probeTarget } });
  } catch (error) {
    throw normalizeProviderTransportError(error);
  }

  if (!res.ok) throw await checkedCachePolicyError(res, signal, traceContext);

  let full = '';
  let thinking = '';
  let finishReason = '';
  let streamError = '';
  const usageTracker = trackedTokenUsage('anthropic', traceContext);
  const usage = usageTracker.usage;
  const replay = new AnthropicThinkingReplay();
  const pendingCalls = new PendingToolCalls<number>();
  await consumeSse(res, (json) => {
    probeTarget?.observe(json);
    replay.observe(json);
    if (json.type === 'error' || json.error) {
      streamError = readTextValue(json.error?.message) || readTextValue(json.error?.type) || '供应商流式错误';
      throw new Error(`STREAM_PROVIDER_ERROR: ${streamError}`);
    }
    if (finishReason && (json.type === 'content_block_start' || json.type === 'content_block_delta')) {
      throw new Error('STREAM_OUTPUT_AFTER_FINISH: 结束原因之后收到额外正文、思考或工具增量');
    }
    if (json.type === 'message_delta' && json.delta?.stop_reason) {
      finishReason = String(json.delta.stop_reason);
      if (maxOutputTokens !== 1 && (finishReason === 'max_tokens' || finishReason === 'length')) throw new Error('STREAM_OUTPUT_INCOMPLETE');
    }
    if (json.type === 'message_stop') finishReason = finishReason || 'stop';
    if (json.type === 'content_block_start' && json.content_block?.type === 'text') {
      const initial = readTextValue(json.content_block.text);
      if (initial) {
        full = appendResponseText(full, initial, MAX_TEXT_CHARS);
        onDelta(full);
      }
    }
    if (json.type === 'content_block_start' && json.content_block?.type === 'thinking') {
      const initial = readTextValue(json.content_block.thinking);
      if (initial) {
        thinking = appendResponseText(thinking, initial, MAX_THINKING_CHARS);
        onThinking?.(thinking);
      }
    }
    if (json.type === 'content_block_start' && json.content_block?.type === 'tool_use') {
      const input = json.content_block.input;
      if (input != null && (typeof input !== 'object' || Array.isArray(input))) {
        throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', 'Anthropic 工具初始参数必须是对象');
      }
      pendingCalls.set(Number(json.index ?? 0), {
        id: readTextValue(json.content_block.id),
        name: readTextValue(json.content_block.name),
        json: input && Object.keys(input).length ? JSON.stringify(input) : '',
      });
    }
    if (json.type === 'content_block_delta' && json.delta?.type === 'input_json_delta') {
      const partialJson = json.delta.partial_json;
      if (partialJson != null && typeof partialJson !== 'string') {
        throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', 'Anthropic 工具参数增量必须是字符串');
      }
      const index = Number(json.index ?? 0);
      pendingCalls.append(index, { json: partialJson ?? '' });
    }
    if (json.type === 'content_block_delta') {
      if (json.delta?.type === 'thinking_delta' || json.delta?.type === 'thinking') {
        const deltaThinking = readTextValue(json.delta?.thinking);
        if (deltaThinking) {
          thinking = appendResponseText(thinking, deltaThinking, MAX_THINKING_CHARS);
          onThinking?.(thinking);
        }
      }
      const delta = readTextValue(json.delta?.text);
      if (delta) {
        full = appendResponseText(full, delta, MAX_TEXT_CHARS);
        onDelta(full);
      }
    }
    if (json.type === 'message_start' && json.message?.usage) {
      observeProviderReceipt(traceContext,json.message);
      usageTracker.read(json.message.usage);
    }
    if (json.type === 'message_delta' && json.usage) {
      observeProviderReceipt(traceContext,json);
      usageTracker.read(json.usage);
    }
  }, signal);
  const toolCalls = finalizeNativeCalls([...pendingCalls.values()]);
  if (streamError) throw new Error(`STREAM_PROVIDER_ERROR: ${streamError}`);
  if (maxOutputTokens !== 1 && (finishReason === 'max_tokens' || finishReason === 'length')) throw new Error('STREAM_OUTPUT_INCOMPLETE');
  if (maxOutputTokens !== 1 && !full && !thinking && !toolCalls.length) throw new Error('STREAM_EMPTY_RESPONSE');
  usageTracker.finish();
  return { text: full, thinking, usage, toolCalls, reasoningReplay: { providerId, model, protocol: 'anthropic', blocks: replay.snapshot() } };
}

/**
 * 把对话历史转成 Responses API 的 `input` 数组。
 *
 * 与 Chat Completions 的关键差异（不是改个字段名那么简单）：
 *   - 没有 `messages`，而是扁平的 `input` 项列表；
 *   - 指令（system）单独走 `instructions` 参数，不混在 input 里；
 *   - 工具调用与结果各占一项，用 `call_id` 关联，而不是 chat 的 `tool_call_id`。
 * 因此这里必须独立构造，不能复用 `openAIMessageHistory`。
 */
export function responsesInputHistory(messages: ChatMessage[], target?: { providerId: string; model: string }): Array<Record<string, unknown>> {
    if (messagesHaveAudio(messages)) throw new Error('AUDIO_REQUIRES_TRANSCRIPTION: Responses 接线须先通过 ASR 转写音频');
  const items: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const replay = matchingReplay(message.reasoningReplay, target, 'responses');
    if (message.role === 'assistant' && replay?.output?.length) {
      const calls = replay.output.filter(item => item.type === 'function_call');
      const exchanges = message.toolExchange ?? [];
      if (calls.length !== exchanges.length || calls.some(call =>
        !exchanges.some(exchange => exchange.call.id === call.call_id && exchange.call.name === call.name))) {
        throw new Error('REASONING_REPLAY_MISMATCH: 原生工具调用与结果不匹配，请重新开始本轮任务。');
      }
      items.push(...JSON.parse(JSON.stringify(replay.output)));
      for (const { call, content } of exchanges) {
        items.push({ type: 'function_call_output', call_id: call.id, output: content });
      }
      continue;
    }
    if (message.role === 'assistant' && replay?.items?.length) {
      items.push(...replay.items.map(item => ({ ...item, summary: item.summary.map(part => ({ ...part })) })));
    }
    if (message.toolExchange?.length) {
      if (chatContentToText(message.content)) {
        items.push({ role: 'assistant', content: chatContentToText(message.content) });
      }
      for (const { call } of message.toolExchange) {
        items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) });
      }
      for (const { call, content } of message.toolExchange) {
        items.push({ type: 'function_call_output', call_id: call.id, output: content });
      }
      continue;
    }
    if (chatContentToText(message.content) || Array.isArray(message.content)) {
      items.push({ role: message.role, content: typeof message.content === 'string' ? message.content : responsesContentParts(message.content) });
    }
  }
  return items;
}

function responsesContentParts(parts: ChatContentPart[]): Array<Record<string, unknown>> {
  return parts.map(part => {
    if (part.type === 'input_audio') throw new Error('AUDIO_REQUIRES_TRANSCRIPTION: Responses 接线不支持原始音频，请先审批 ASR 转写');
    return part.type === 'text' ? { type: 'input_text', text: part.text }
      : { type: 'input_image', image_url: part.image_url.url };
  });
}

/**
 * OpenAI Responses API（`/v1/responses`）。
 *
 * 事件模型与 Chat Completions 完全不同，不能靠改字段复用：
 * 文本走 `response.output_text.delta`，思维链走 `response.reasoning_summary_text.delta`，
 * 工具参数以 `response.function_call_arguments.delta` 增量下发，
 * 用量在 `response.completed` 的 `response.usage` 里一次性给出。
 */
async function streamResponses(
  providerId: string,
  model: string,
  messages: ChatMessage[],
  apiKey: string,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
  tools: ToolDefinition[] = [],
  onThinking?: (text: string) => void,
  maxOutputTokens?: number,
  probeTarget?: ProbeEndpoint,
  reasoningLevel?: PowerLevel,
  traceContext?: ModelTraceContext,
): Promise<{ text: string; thinking: string; usage: ChatUsage; toolCalls: NativeToolCall[]; reasoningReplay?: ReasoningReplay }> {
  const endpoint = probeTarget?.endpoint ?? getEffectiveEndpoint(providerId, apiKey);
  if (!endpoint) throw new Error(endpointConfigurationError(providerId, apiKey));
  const instructions = messages
    .filter((message) => message.role === 'system')
    .map((message) => chatContentToText(message.content))
    .join('\n\n');

  let res: Response;
  try {
    res = await providerFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(probeTarget?.headers ?? getConfiguredHeaders(providerId)),
      },
      body: JSON.stringify(await projectedCacheRequest({ providerId, model, endpoint, protocol: 'responses', context: traceContext, probe: !!probeTarget, request: {
        model: probeTarget ? model : toApiModelName(providerId, model),
        ...(instructions ? { instructions } : {}),
        input: responsesInputHistory(messages, { providerId, model }),
        store: false,
        include: ['reasoning.encrypted_content'],
        stream: true,
        ...(maxOutputTokens ? { max_output_tokens: maxOutputTokens } : {}),
        ...(!probeTarget ? reasoningOptions(getReasoningCapability({ providerId, model }), 'responses', reasoningLevel) : {}),
        ...(tools.length ? {
          tools: nativeToolDefinitions(tools, 'responses'),
          tool_choice: 'auto',
        } : {}),
      }})),
      signal,
      ...(probeTarget ? { redirect: 'error' as const } : {}),
    }, { ...(probeTarget ? { replay: false, insecureHttpOrigin: probeTarget.insecureHttpOrigin } : {}),
      trace: traceContext ?? { providerId, model, protocol: 'responses', probe: !!probeTarget } });
  } catch (error) {
    throw normalizeProviderTransportError(error);
  }

  if (!res.ok) throw await checkedCachePolicyError(res, signal, traceContext);

  let full = '';
  let thinking = '';
  let finishReason = '';
  let streamError = '';
  const usageTracker = trackedTokenUsage('responses', traceContext);
  const usage = usageTracker.usage;
  const pendingCalls = new PendingToolCalls<string>();
  const toolIdentities = new ResponsesToolIdentities();
  const replay = new ResponsesThinkingReplay();
  await consumeSse(res, (json) => {
    probeTarget?.observe(json);
    const type = String(json.type ?? '');
    // Failed terminal events carry errors inside response, even after valid text or tool deltas.
    if (type === 'response.failed' || json.response?.status === 'failed') {
      streamError = readTextValue(json.response?.error?.message) || readTextValue(json.response?.error?.code)
        || readTextValue(json.error?.message) || readTextValue(json.message) || '供应商流式错误';
      throw new Error(`STREAM_PROVIDER_ERROR: ${streamError}`);
    }
    // 供应商把错误塞在流里时，必须原样报出来，不能当成"回复为空"。
    if (type === 'error' || json.error) {
      streamError = readTextValue(json.error?.message) || readTextValue(json.error?.type) || readTextValue(json.message) || '供应商流式错误';
      throw new Error(`STREAM_PROVIDER_ERROR: ${streamError}`);
    }
    replay.observe(json);
    if (type === 'response.output_text.delta') {
      const delta = readTextValue(json.delta);
      if (delta) { full = appendResponseText(full, delta, MAX_TEXT_CHARS); onDelta(full); }
      return;
    }
    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      const delta = readTextValue(json.delta);
      if (delta) { thinking = appendResponseText(thinking, delta, MAX_THINKING_CHARS); onThinking?.(thinking); }
      return;
    }
    // Bind item IDs, call IDs and output positions to one call across deltas and snapshots.
    if ((type === 'response.output_item.added' || type === 'response.output_item.done') && json.item?.type === 'function_call') {
      const argumentsText = readResponsesToolArguments(json.item.arguments);
      const key = toolIdentities.resolve(json.item.id, json.item.call_id, json.output_index);
      const current = pendingCalls.get(key);
      pendingCalls.set(key, {
        id: String(json.item.call_id ?? current?.id ?? json.item.id ?? ''),
        name: readTextValue(json.item.name) || current?.name || '',
        json: argumentsText && (type === 'response.output_item.done' || !current?.json)
          ? argumentsText : current?.json || '',
      });
      return;
    }
    if (type === 'response.function_call_arguments.delta') {
      const argumentsText = readResponsesToolArguments(json.delta);
      const key = toolIdentities.resolve(json.item_id, undefined, json.output_index, true);
      pendingCalls.append(key, { json: argumentsText }, readTextValue(json.item_id) || key);
      return;
    }
    if (type === 'response.function_call_arguments.done') {
      const argumentsText = readResponsesToolArguments(json.arguments);
      const key = toolIdentities.resolve(json.item_id, undefined, json.output_index, true);
      const current = pendingCalls.get(key);
      pendingCalls.set(key, {
        id: current?.id || readTextValue(json.item_id) || key,
        name: current?.name || '',
        // The done payload is the complete argument string, not another delta.
        json: argumentsText || current?.json || '',
      });
      return;
    }
    if (type === 'response.completed' || type === 'response.incomplete') {
      const response = json.response as Record<string, any> | undefined;
      const output = Array.isArray(response?.output) ? response.output : [];
      if (response?.usage) {
        observeProviderReceipt(traceContext,response);
        usageTracker.read(response.usage);
      }
      if (type === 'response.incomplete' || response?.status === 'incomplete') {
        finishReason = 'incomplete';
        // A truncated response is not a completed tool snapshot. Reject before
        // merging or validating partial arguments so its terminal cause survives.
        if (maxOutputTokens !== 1) throw new Error('STREAM_OUTPUT_INCOMPLETE');
      }
      // Only use the final assistant snapshot when no text was streamed. Some gateways
      // omit output_text deltas; others repeat the whole answer at completion.
      // Preserve streamed text as authoritative and never expose an incomplete fallback.
      if (type === 'response.completed' && finishReason !== 'incomplete' && !full) {
        let completedText = '';
        for (const item of output) {
          if (item?.type !== 'message' || (item.role && item.role !== 'assistant')) continue;
          for (const part of Array.isArray(item.content) ? item.content : []) {
            if (part?.type === 'output_text' && typeof part.text === 'string') {
              completedText = appendResponseText(completedText, part.text, MAX_TEXT_CHARS);
            }
          }
        }
        if (completedText) { full = completedText; onDelta(full); }
      }
      // Reasoning can also arrive only in the completed snapshot, independently of
      // body deltas. Keep streamed reasoning authoritative and encrypted data private.
      if (type === 'response.completed' && finishReason !== 'incomplete' && !thinking) {
        let completedThinking = '';
        for (const item of output) {
          if (item?.type !== 'reasoning') continue;
          for (const part of Array.isArray(item.summary) ? item.summary : []) {
            if (part?.type === 'summary_text' && typeof part.text === 'string') {
              completedThinking = appendResponseText(completedThinking, part.text, MAX_THINKING_CHARS);
            }
          }
          for (const part of Array.isArray(item.content) ? item.content : []) {
            if (part?.type === 'reasoning_text' && typeof part.text === 'string') {
              completedThinking = appendResponseText(completedThinking, part.text, MAX_THINKING_CHARS);
            }
          }
        }
        if (completedThinking) { thinking = completedThinking; onThinking?.(thinking); }
      }
      // 兜底：有些网关不在 output_item.added 里给 name，只在最终 output 里完整列出。
      for (const [outputIndex, item] of output.entries()) {
        if (item?.type !== 'function_call') continue;
        const argumentsText = readResponsesToolArguments(item.arguments);
        const key = toolIdentities.resolve(item.id, item.call_id, outputIndex);
        const current = pendingCalls.get(key);
        pendingCalls.set(key, {
          id: String(item.call_id ?? (current?.id && current.id !== key ? current.id : item.id ?? '')),
          name: readTextValue(item.name) || current?.name || '',
          json: argumentsText || current?.json || '',
        });
      }
    }
  }, signal);
  const toolCalls = finalizeNativeCalls([...pendingCalls.values()]);
  if (streamError) throw new Error(`STREAM_PROVIDER_ERROR: ${streamError}`);
  if (maxOutputTokens !== 1 && (finishReason === 'max_output_tokens' || finishReason === 'incomplete')) throw new Error('STREAM_OUTPUT_INCOMPLETE');
  if (maxOutputTokens !== 1 && !full && !thinking && !toolCalls.length) throw new Error('STREAM_EMPTY_RESPONSE');
  usageTracker.finish();
  const items = replay.snapshot();
  const output = replay.outputSnapshot();
  const replayCalls = output.filter(item => item.type === 'function_call');
  const completeReplay = (!full || output.some(item => item.type === 'message'))
    && replayCalls.length === toolCalls.length && replayCalls.every(call =>
      toolCalls.some(tool => tool.id === call.call_id && tool.name === call.name));
  return { text: full, thinking, usage, toolCalls,
    reasoningReplay: items.length ? { providerId, model, protocol: 'responses',
      ...(completeReplay ? { output } : { items }) }
      : undefined };
}

// Per-response retained strings, measured in JavaScript UTF-16 code units.
const MAX_TEXT_CHARS = 4_194_304;
const MAX_THINKING_CHARS = 4_194_304;

function appendResponseText(current: string, delta: string, limit: number): string {
  if (delta.length > limit - current.length) throw new Error('STREAM_TEXT_TOO_LARGE');
  return current + delta;
}

/** Missing/null arguments are compatible empty placeholders; other values must be JSON text. */
function readResponsesToolArguments(value: unknown): string {
  if (value == null) return '';
  if (typeof value !== 'string') throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', 'Responses 工具参数必须是 JSON 字符串');
  return value;
}

type PendingToolCall = { id: string; name: string; json: string };
const MAX_PENDING_TOOL_CALLS = 64;
const MAX_TOOL_ARGUMENT_CHARS = 262_144;
const MAX_TOTAL_TOOL_ARGUMENT_CHARS = 1_048_576;
const MAX_TOOL_IDENTIFIER_CHARS = 4096;
type ResponsesToolIdentity = { key: string; itemId?: string; callId?: string; index?: number };
/** Bounded, response-local aliases; conflicting identities must never merge tool arguments. */
class ResponsesToolIdentities {
  private itemIds = new Map<string, ResponsesToolIdentity>();
  private callIds = new Map<string, ResponsesToolIdentity>();
  private indexes = new Map<number, ResponsesToolIdentity>();
  private count = 0;
  resolve(rawItemId: unknown, rawCallId: unknown, rawIndex: unknown, reference = false): string {
    const invalid = () => new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', 'Responses 工具身份缺失或冲突');
    const readId = (value: unknown): string | undefined => {
      if (value == null || value === '') return undefined;
      if (typeof value !== 'string') throw invalid();
      if (value.length > MAX_TOOL_IDENTIFIER_CHARS) throw new Error('STREAM_TOOL_CALL_TOO_LARGE: Responses 工具标识超过4096字符');
      return value;
    };
    let itemId = readId(rawItemId);
    const callId = readId(rawCallId);
    const index = rawIndex == null ? undefined : rawIndex;
    if (index !== undefined && (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)) throw invalid();
    if (!itemId && !callId && index === undefined) throw invalid();
    const byItem = itemId ? this.itemIds.get(itemId) ?? (reference ? this.callIds.get(itemId) : undefined) : undefined;
    const byCall = callId ? this.callIds.get(callId) : undefined;
    const byIndex = typeof index === 'number' ? this.indexes.get(index) : undefined;
    const known = [byItem, byCall, byIndex].filter((entry): entry is ResponsesToolIdentity => !!entry);
    if (known.some(entry => entry !== known[0])) throw invalid();
    const current = known[0];
    // Some gateways use the known call_id as an arguments event's item_id.
    // It is a reference to the call, not a declaration of a second item ID.
    if (reference && itemId && current?.callId === itemId) itemId = undefined;
    if (current && ((itemId && current.itemId && itemId !== current.itemId)
      || (callId && current.callId && callId !== current.callId)
      || (index !== undefined && current.index !== undefined && index !== current.index))) throw invalid();
    if (!current && this.count >= MAX_PENDING_TOOL_CALLS) throw new Error('STREAM_TOOL_CALL_TOO_LARGE: Responses 工具调用超过64个');
    const identity = current ?? { key: `responses_tool_${this.count++}` };
    if (itemId) { identity.itemId = itemId; this.itemIds.set(itemId, identity); }
    if (callId) { identity.callId = callId; this.callIds.set(callId, identity); }
    if (typeof index === 'number') { identity.index = index; this.indexes.set(index, identity); }
    return identity.key;
  }
}
/** A per-response budget shared by all protocol delta/initial/final fallback paths. */
class PendingToolCalls<K extends string | number> {
  private calls = new Map<K, PendingToolCall>();
  private totalArgumentChars = 0;
  get(key: K): PendingToolCall | undefined { return this.calls.get(key); }
  has(key: K): boolean { return this.calls.has(key); }
  values(): IterableIterator<PendingToolCall> { return this.calls.values(); }
  private check(key: K, id: string, nameChars: number, argumentChars: number) {
    const previous = this.calls.get(key);
    if ((typeof key === 'number' && (!Number.isSafeInteger(key) || key < 0))
      || (typeof key === 'string' && key.length > MAX_TOOL_IDENTIFIER_CHARS)
      || (!previous && this.calls.size >= MAX_PENDING_TOOL_CALLS)
      || id.length > MAX_TOOL_IDENTIFIER_CHARS || nameChars > MAX_TOOL_IDENTIFIER_CHARS
      || argumentChars > MAX_TOOL_ARGUMENT_CHARS
      || this.totalArgumentChars - (previous?.json.length ?? 0) + argumentChars > MAX_TOTAL_TOOL_ARGUMENT_CHARS) {
      throw new Error('STREAM_TOOL_CALL_TOO_LARGE: 工具聚合超过64调用、单参数262144/总参数1048576或标识4096字符预算');
    }
  }
  set(key: K, call: PendingToolCall) {
    this.check(key, call.id, call.name.length, call.json.length);
    this.totalArgumentChars += call.json.length - (this.calls.get(key)?.json.length ?? 0);
    this.calls.set(key, call);
  }
  append(key: K, patch: { id?: string; name?: string; json?: string }, fallbackId = '') {
    const current = this.calls.get(key) ?? { id: fallbackId, name: '', json: '' };
    const id = patch.id || current.id;
    const name = patch.name ?? '';
    const json = patch.json ?? '';
    this.check(key, id, current.name.length + name.length, current.json.length + json.length);
    this.set(key, { id, name: current.name + name, json: current.json + json });
  }
}
function finalizeNativeCalls(calls: Array<{ id: string; name: string; json: string }>): NativeToolCall[] {
  const identities = new Set<string>();
  return calls.map((call, index) => {
    if (call.id && identities.has(call.id)) throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', '同一响应的工具调用标识重复');
    if (call.id) identities.add(call.id);
    if (!call.name) throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', '缺少工具名称');
    let parsed: unknown;
    try { parsed = call.json.trim() ? JSON.parse(call.json) : {}; }
    catch { throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', '工具参数 JSON 不完整或无效'); }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new ToolCallFormatError('STREAM_INVALID_TOOL_CALL', '工具参数必须是对象');
    return { id: call.id || `native_tool_${Date.now()}_${index}`, name: call.name, arguments: parsed as Record<string, unknown> };
  });
}

type SsePayload = Record<string, any>;

/** 兼容不同 OpenAI 网关对 reasoning 字段的命名和分段结构。 */
function readTextValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(item => readTextValue(item)).join('');
  }
  if (!value || typeof value !== 'object') return '';
  const record = value as Record<string, unknown>;
  for (const key of ['text', 'thinking', 'reasoning_content', 'reasoning']) {
    const text = readTextValue(record[key]);
    if (text) return text;
  }
  return '';
}

function readThinkingDelta(payload: SsePayload): string {
  const choice = payload.choices?.[0] as Record<string, unknown> | undefined;
  const delta = choice?.delta as Record<string, unknown> | undefined;
  return readTextValue(delta?.reasoning_content)
    || readTextValue(delta?.reasoning)
    || readTextValue(delta?.thinking)
    || readTextValue(choice?.reasoning_content)
    || readTextValue(payload.reasoning_content)
    || readTextValue(payload.thinking);
}

/** 桌面版通过 Rust HTTP 客户端发请求，规避 WebView CORS；测试和网页预览仍使用原生 fetch。 */

function abortRequest(): Error {
  const error = new Error('Request cancelled');
  error.name = 'AbortError';
  return error;
}

async function nativeProviderFetchWithTimeout(input: string, init: RequestInit, timeoutMs = failoverTuning().responseHeaderTimeoutMs, connectTimeoutMs = failoverTuning().connectTimeoutMs): Promise<Response> {
  if (init.signal?.aborted) throw abortRequest();
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timedOut = false;
  const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  init.signal?.addEventListener('abort', abort, { once: true });
  try {
    return await nativeFetch(input, { ...init, signal: controller.signal, ...(connectTimeoutMs !== undefined ? { connectTimeout: connectTimeoutMs } : {}), ...(init.redirect === 'error' ? { maxRedirections: 0 } : {}) });
  } catch (error) {
    if (init.signal?.aborted) throw abortRequest();
    if (timedOut) throw Object.assign(new Error(`TRANSPORT_TIMEOUT: 等待供应商响应头超过 ${Math.ceil(timeoutMs / 1000)} 秒；请求可能已被上游接收，并非本地沙箱拒绝。`), { responseHeadersTimedOut: true });
    throw error;
  } finally {
    window.clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
  }
}

export interface ProviderFetchOptions { replay?: boolean; binary?: boolean; timeoutMs?: number; connectTimeoutMs?: number; insecureHttpOrigin?: string; trace?: ModelTraceContext }
export function providerFetch(input: string, init: RequestInit, options: ProviderFetchOptions = {}): Promise<Response> {
  assertModelEgress(input);
  return modelTraceFetch(input, init, () => withModelCredential(input, init, (request, brokered) =>
    providerFetchInternal(input, request, options, brokered)), options.trace);
}
function providerFetchInternal(input: string, init: RequestInit, options: ProviderFetchOptions, brokered = false): Promise<Response> {
  const runtime = typeof window === 'undefined' ? undefined
    : window as Window & { __CODEGHOST_TEST__?: boolean; __CODEGHOST_HEADLESS__?: boolean; __CODEGHOST_NATIVE_RUNTIME__?: boolean };
  if (runtime?.__CODEGHOST_NATIVE_RUNTIME__) {
    const insecureHttpOrigin = options.insecureHttpOrigin ?? approvedHttpTransportOrigin(input);
    return globalThis.fetch(input, { ...init, insecureHttpOrigin } as RequestInit);
  }
  if (brokered) return nativeProviderFetch(input, init, options);
  const fetchRuntime = runtime?.__CODEGHOST_TEST__ || runtime?.__CODEGHOST_HEADLESS__;
  if (!isTauri() || fetchRuntime) return globalThis.fetch(input, init);
  if (shouldUseNativeProviderTransport(input)) return nativeProviderFetch(input, init, options);
  if (options.binary || options.replay === false) return nativeProviderFetchWithTimeout(input, init, options.timeoutMs, options.connectTimeoutMs);
  if (shouldPreferCurlTransport(input)) return curlProviderFetch(input, init);
  return nativeProviderFetchWithTimeout(input, init, options.timeoutMs, options.connectTimeoutMs).catch(async (error) => {
    if (init.signal?.aborted) throw abortRequest();
    if ((error as { responseHeadersTimedOut?: boolean })?.responseHeadersTimedOut) throw error;
    if (!isCurlFallbackEligible(input)) throw error;
    return curlProviderFetch(input, init);
  });
}

const MAX_ERROR_RESPONSE_BYTES = 8192;
async function providerApiError(response: Response, signal?: AbortSignal): Promise<Error> {
  signal?.throwIfAborted();
  let raw = '';
  if (response.body) {
    const reader = response.body.getReader();
    const buffer = new Uint8Array(MAX_ERROR_RESPONSE_BYTES);
    let bytes = 0;
    let emptyChunks = 0;
    try {
      while (true) {
        const { done, value } = await readStreamChunk(reader, signal);
        signal?.throwIfAborted();
        if (done) break;
        if (!value.byteLength) {
          if (++emptyChunks >= 32) throw new Error('错误正文连续返回空分片，已停止无进展读取');
          continue;
        }
        emptyChunks = 0;
        if (value.byteLength > MAX_ERROR_RESPONSE_BYTES - bytes) {
          // Truncated detail cannot prove model-missing or account quota; never infer recovery from it.
          return Object.assign(new Error(`API_${response.status}: 错误正文超过 ${MAX_ERROR_RESPONSE_BYTES} 字节，已停止读取；不据截断正文自动重试或升级`),
            { errorResponseIncomplete: true });
        }
        buffer.set(value, bytes); bytes += value.byteLength;
      }
      raw = new TextDecoder().decode(buffer.subarray(0, bytes));
    } catch (error) {
      signal?.throwIfAborted();
      // Preserve transport failure rather than inventing an API failure from headers alone.
      const failure = error instanceof Error && error.name === 'AbortError'
        ? normalizeAbortFailure(error) : normalizeProviderTransportError(error);
      throw Object.assign(failure, { errorResponseStatus: response.status });
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  let detail = '';
  let errorCacheParameter: string | undefined;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const nested = parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object'
        ? parsed.error as Record<string, unknown> : undefined;
      detail = String(nested?.message ?? parsed?.message ?? (typeof parsed?.error === 'string' ? parsed.error : undefined)
        ?? nested?.code ?? parsed?.code ?? nested?.type ?? '').trim();
      const parameter = nested?.param ?? parsed?.param;
      errorCacheParameter = cachePolicyParameter(parameter);
      if (typeof parameter === 'string' && ['max_tokens', 'max_completion_tokens', 'reasoning_effort', 'thinking', 'messages', 'tools', 'stream_options'].includes(parameter)) {
        detail += ` (parameter: ${parameter})`;
      }
    } catch { detail = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
  }
  signal?.throwIfAborted();
  const safeDetail = redactCredentialText(detail).replace(/[\r\n]+/g, ' ').slice(0, 1200);
  return Object.assign(new Error(`API_${response.status}${safeDetail ? `: ${safeDetail}` : ''}`), { retryAfter: parseRetryAfter(response.headers.get('retry-after')), ...(errorCacheParameter ? { errorCacheParameter } : {}) });
}

// Bound pending SSE syntax, not total response text or transport-owned chunk allocation.
const MAX_SSE_LINE_CHARS = 1_048_576;
const MAX_SSE_EVENT_CHARS = 1_048_576;
const MAX_SSE_DATA_LINES = 4096;
const SSE_DECODE_SLICE_BYTES = 16_384;
/** 处理跨网络分片的 SSE 行，避免 JSON 被切在两个 ReadableStream chunk 中时丢失。 */
export async function consumeSse(response: Response, onEvent: (payload: SsePayload) => void, signal?: AbortSignal): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('EMPTY_RESPONSE_BODY');
  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  // Chat Completions sends usage after finish_reason; only DONE ends the stream early.
  let choiceFinished = false;
  let sawData = false;
  let receivedBytes = false;
  let dataLines: string[] = [];
  let eventChars = 0;
  let emptyChunks = 0;
  let eventCallbackFailed = false;
  let lastYield = performance.now();
  const consumeEvent = (data: string) => {
    let parsed: SsePayload;
    try { parsed = JSON.parse(data) as SsePayload; }
    catch { throw new Error('STREAM_INVALID_EVENT: SSE JSON 无效'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('STREAM_INVALID_EVENT: SSE 载荷必须为对象');
    }
    sawData = true;
    try { onEvent(parsed); } catch (error) { eventCallbackFailed = true; throw error; }
    if (parsed.choices?.[0]?.finish_reason || parsed.choices?.[0]?.delta?.finish_reason || parsed.finish_reason) choiceFinished = true;
    if (parsed.candidates?.[0]?.finishReason) choiceFinished = true;
    if (['message_stop', 'error', 'response.completed', 'response.failed', 'response.incomplete'].includes(parsed.type)) completed = true;
  };
  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) {
      if (!trimmed && dataLines.length) { const data = dataLines.join('').trim(); dataLines = []; eventChars = 0; if (data === '[DONE]') { completed = true; return; } consumeEvent(data); }
      return;
    }
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (data.length > MAX_SSE_EVENT_CHARS - eventChars || dataLines.length >= MAX_SSE_DATA_LINES) {
      throw new Error('STREAM_EVENT_TOO_LARGE: SSE 事件超过 1048576 字符或 4096 数据行');
    }
    eventChars += data.length;
    dataLines.push(data);
    return;
  };
  const consumeText = (text: string) => {
    let start = 0;
    while (start < text.length && !completed) {
      const newline = text.indexOf('\n', start);
      const end = newline < 0 ? text.length : newline;
      const segment = text.slice(start, end);
      const pendingChars = buffer.length + segment.length;
      const trailingCr = segment.length ? segment.endsWith('\r') : buffer.endsWith('\r');
      if (pendingChars > MAX_SSE_LINE_CHARS + (trailingCr ? 1 : 0)) {
        throw new Error('STREAM_LINE_TOO_LONG: SSE 行超过 1048576 字符');
      }
      buffer += segment;
      if (newline < 0) break;
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      buffer = '';
      consumeLine(line);
      start = newline + 1;
    }
  };
  try {
    while (!completed) {
      if (signal?.aborted) { const error = new Error('Aborted'); error.name = 'AbortError'; throw error; }
      const { done, value } = await readStreamChunk(reader, signal);
      if (signal?.aborted) { const error = new Error('Aborted'); error.name = 'AbortError'; throw error; }
      if (done) break;
      if (!value.byteLength) {
        if (++emptyChunks >= 32) throw new Error('STREAM_NO_PROGRESS: SSE 连续 32 个空分片，已停止读取');
        continue;
      }
      emptyChunks = 0;
      receivedBytes = true;
      for (let offset = 0; offset < value.byteLength && !completed; offset += SSE_DECODE_SLICE_BYTES) {
        consumeText(decoder.decode(value.subarray(offset, offset + SSE_DECODE_SLICE_BYTES), { stream: true }));
        if (!completed && performance.now() - lastYield >= 8) {
          await abortable(new Promise<void>(resolve => setTimeout(resolve, 0)), signal);
          lastYield = performance.now();
        }
      }
    }
    if (!completed) consumeText(decoder.decode());
    if (!completed && buffer.trim()) consumeLine(buffer);
    if (!completed && dataLines.length) { const data = dataLines.join('').trim(); dataLines = []; eventChars = 0; if (data === '[DONE]') completed = true; else { consumeEvent(data); } }
    // Some compatible gateways close cleanly after finish_reason without a DONE marker.
    if (!completed && choiceFinished) completed = true;
    if (!completed && !sawData) throw new Error('STREAM_EMPTY_RESPONSE');
    if (!completed) throw markStreamInterruption(new Error('STREAM_INCOMPLETE'));
  } catch (error) {
    // Preserve caller cancellation and explicit stream failures independently of transport error name.
    if (signal?.aborted || eventCallbackFailed) throw error;
    if (error instanceof Error && /^STREAM_/.test(error.message)) {
      if (error.message.startsWith('STREAM_IDLE_TIMEOUT')) markStreamInterruption(error);
      throw error;
    }
    if (!receivedBytes) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      // A failed body reader is transport evidence, not a provider API response, even if its message says API_404.
      throw normalizeProviderTransportError(new Error(`响应正文读取失败：${error instanceof Error ? error.message : String(error)}`));
    }
    throw markStreamInterruption(new Error(`STREAM_INTERRUPTED: ${error instanceof Error ? error.message : String(error)}${receivedBytes ? '；已收到部分响应字节' : ''}`));
  } finally {
    // Some native transports never resolve cancel(); local completion must remain bounded.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

// 展示模型名 → API 模型名映射


/**
 * 仅供自动化测试的流式 fixture：基于关键词返回预设文本。
 * 桌面版 Agent 不会在未配置密钥时调用它或伪造模型回复。
 */
async function streamMock(
  messages: ChatMessage[],
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const userMsg = messages[messages.length - 1]?.content ?? '';
  const lower = chatContentToText(userMsg).toLowerCase();
  let reply: string;
  if (/login|登录|鉴权|auth/.test(lower)) {
    reply = MOCK_REPLIES.login;
  } else if (/git|commit|提交|推送|push/.test(lower)) {
    reply = MOCK_REPLIES.git;
  } else if (/重构|refactor|store|状态/.test(lower)) {
    reply = MOCK_REPLIES.refactor;
  } else if (/测试|test|单测|jest|vitest/.test(lower)) {
    reply = MOCK_REPLIES.test;
  } else if (/bug|fix|报错|错误|error/.test(lower)) {
    reply = MOCK_REPLIES.bug;
  } else if (/你好|hi|hello|嗨/.test(lower)) {
    reply = MOCK_REPLIES.greeting;
  } else {
    reply = MOCK_REPLIES.default;
  }

  // 模拟流式：按 4-8 字一段分块输出，间隔 20-40ms
  let full = '';
  const chunks = splitForStream(reply);
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) {
      const e = new Error('Aborted');
      e.name = 'AbortError';
      throw e;
    }
    full += chunks[i];
    onDelta(full);
    // 中间穿插「思考」间隙，让打字机光标可见
    const delay = chunks[i].includes('\n') ? 60 : 20 + Math.random() * 20;
    await sleep(delay);
  }
  return full;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 把长文本按 token 边界切成小段（避免切到单词中间） */
function splitForStream(text: string): string[] {
  const result: string[] = [];
  const lines = text.split('\n');
  for (const line of lines) {
    // 每行再按中文标点/空格切
    const re = /([\s，。！？、；：])/;
    let buf = '';
    for (const ch of line) {
      buf += ch;
      if (re.test(ch) || buf.length >= 6) {
        result.push(buf);
        buf = '';
      }
    }
    if (buf) result.push(buf);
    result.push('\n');
  }
  return result.filter((c) => c.length > 0);
}

const MOCK_REPLIES = {
  greeting: `你好！我是 **CodeGhost**，可以帮你写代码、读文件、跑命令、提交 git。

试试看：
- 「帮我写一个用户登录页」
- 「重构这个 store」
- 「修复白屏 bug」

> 提示：当前是 **无 Key 体验模式**。在右上角点击 ☁ 模型中心，配置任意供应商 API Key 即可切到真实流式对话。`,

  login: `好的，登录页改造我帮你分四步走：

1. **梳理现状**：先读 \`src/views/LoginView.vue\` 和 \`src/api/auth.ts\`，定位现有表单逻辑
2. **扩展表单**：增加手机号 + 验证码字段，保留原密码登录作为「更多登录方式」折叠区
3. **接入接口**：调用 \`/api/auth/sms\` 发送验证码，60s 倒计时
4. **补 e2e**：用 Playwright 跑通验证码登录主路径

需要先看一下 \`LoginView.vue\` 的当前实现吗？我可以读一下，给你具体的改造建议。`,

  git: `可以。

\`\`\`bash
# 查看当前未提交变更
git status
# 暂存所有变更
git add -A
# 生成中文提交说明并提交
git commit -m "功能：用户登录支持手机号验证码"
# 推送到当前分支
git push origin \$(git branch --show-current)
\`\`\`

如果需要我直接执行，告诉我就行。建议先 \`git diff\` 看一眼变更内容再 commit。`,

  refactor: `建议分三步：

**Step 1：梳理依赖**
- 用 IDE 的 Find Usages 把现有 store 的 23 处引用点全列出来
- 区分「读」和「写」，前者可以零成本迁移，后者需要保留兼容层

**Step 2：搭建 slice**
\`\`\`ts
// src/stores/user.ts
export const useUserStore = defineStore('user', () => {
  const user = ref<User | null>(null)
  const token = ref('')
  function logout() { user.value = null; token.value = '' }
  return { user, token, logout }
})
\`\`\`

**Step 3：迁移 + 验证**
- 逐个替换引用点，保留旧 store 的兼容导出
- 跑 \`tsc -b && vitest run\`，确认零错误
- 起 dev server 手测核心路径`,

  test: `补单测的关键是「覆盖边界 + 不耦合实现」。

推荐结构：
\`\`\`ts
// happy path
it('满减 + 折扣券叠加，金额正确', () => {
  expect(calc([{ type: 'minus', value: 20 }, { type: 'discount', rate: 0.9 }], 100)).toBe(72)
})

// 边界
it('订单金额为 0', () => { ... })
it('叠加空券列表', () => { ... })
it('折扣后金额 < 0.01 取 0.01', () => { ... })

// 异常
it('传入 null/undefined 抛错', () => { ... })
\`\`\`

覆盖率建议：**分支覆盖 ≥ 90%，关键路径 100%**。先列用例再写实现，不要边写边补。`,

  bug: `排查思路：

1. **看现象**：白屏发生在哪个页面？是否必现？清除缓存后是否恢复？
2. **看控制台**：hydration error 通常会带具体组件名和文件名
3. **看时序**：异步组件在 SSR 时如果先渲染 placeholder 再异步注入内容，hydration 会失败
4. **最小复现**：把路由 / 组件 / props 简化到能稳定复现

常见根因：
- SSR 下 \`useState\` / \`useEffect\` 时序错位
- 异步组件没包 \`<Suspense>\`
- 客户端/服务端渲染的随机 ID / 时间戳不一致

需要我读一下你的 entry 文件（main.tsx）帮你定位吗？`,

  default: `我理解你的需求了，让我先拆解一下：

1. 明确要解决的问题
2. 找到最小可行实现
3. 跑通测试
4. 必要时重构

> 当前是 **无 Key 体验模式**。配置 API Key 后可走真实流式对话。

要不要我先读一下相关文件？告诉我文件路径即可。`,
};

export { streamMock };

export { providerById };
