import { redactCredentialText } from './credentialRedaction';
import type { ModelProtocol } from './providerConfigStore';
import type { TokenUsage } from './tokenUsage';
import { verificationDigest } from './verificationIdentity';

/** 一次已完成的诊断观测。它不会授权后续请求或替代模型定价、上下文上限与账单。 */
export interface ModelProbeEvidence {
  route: string;
  protocol: ModelProtocol;
  reportedModel?: string;
  events: number;
  textObserved: boolean;
  requestedLimit: number;
  limitReached: boolean;
  usage?: TokenUsage;
  observedAt: number;
}

export function createProbeEvidence(config: {
  providerId: string; protocol: ModelProtocol; apiKey: string; headers?: Record<string, string>;
}, endpoint: string, model: string, requestedLimit: number) {
  const { providerId, protocol } = config;
  const route = verificationDigest(JSON.stringify(['probe-v1', providerId, protocol, endpoint, model]));
  const privateValues = [config.apiKey, ...Object.values(config.headers ?? {})]
    .map(value => value.trim().replace(/^(?:bearer|basic)\s+/i, '')).filter(Boolean);
  let events = 0;
  let limitReached = false;
  let reportedModel: string | undefined;
  let hidden = false;
  let conflict = false;
  function safeIdentifier(value: string) {
    return /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{0,127}$/.test(value)
      && !privateValues.some(secret => value.includes(secret)) && redactCredentialText(value) === value;
  }
  function observe(event: Record<string, any>) {
    events++;
    const payload = protocol === 'responses' ? event.response : protocol === 'anthropic' ? event.message : event;
    const name = protocol === 'gemini' ? payload?.modelVersion : payload?.model;
    if (name != null) {
      if (typeof name !== 'string' || !safeIdentifier(name)) {
        hidden = true;
      } else if (reportedModel && reportedModel !== name) conflict = true;
      else reportedModel = name;
    }
    const finish = protocol === 'gemini' ? event.candidates?.[0]?.finishReason
      : protocol === 'anthropic' ? event.delta?.stop_reason
      : protocol === 'responses' ? payload?.incomplete_details?.reason
      : event.choices?.[0]?.finish_reason ?? event.choices?.[0]?.delta?.finish_reason ?? event.finish_reason;
    if (['length', 'max_tokens', 'max_output_tokens', 'MAX_TOKENS'].includes(finish)) limitReached = true;
  }
  function complete(result: { text: string; thinking: string; usage: TokenUsage; toolCalls: unknown[] }): ModelProbeEvidence {
    if (conflict) throw new Error('STREAM_INVALID_EVENT: 同一次试跑返回了不同的模型标识，请核对网关映射');
    if (!events || (!result.text && !result.thinking && !result.toolCalls.length && result.usage.estimated && !limitReached)) {
      throw new Error('STREAM_EMPTY_RESPONSE');
    }
    return { route, protocol, events, requestedLimit, limitReached, observedAt: Date.now(), textObserved: !!result.text.trim(),
      ...(!hidden && reportedModel ? { reportedModel } : {}),
      ...(!result.usage.estimated ? { usage: { ...result.usage } } : {}) };
  }
  function audit(receipt?: { rawTokens?: Record<string, number>; providerReceiptId?: string }) {
    const id = receipt?.providerReceiptId;
    return { rawTokens: receipt?.rawTokens, providerReceiptId: id && safeIdentifier(id) ? id : undefined,
      reportedModel: conflict || hidden ? undefined : reportedModel };
  }
  return { observe, complete, audit };
}

export function probeEvidenceText(evidence: ModelProbeEvidence): string {
  const { usage, reportedModel, events, requestedLimit, limitReached } = evidence;
  return [
    reportedModel ? '服务端自报 ' + reportedModel : '服务端型号未知',
    'SSE ' + events + ' 个事件',
    evidence.textObserved ? '已返回正文' : '未观察到正文',
    '请求上限 ' + requestedLimit + ' Token' + (limitReached ? '（触及上限）' : ''),
    usage ? '输入 ' + usage.inputTokens + ' / 输出 ' + usage.outputTokens : '用量未完整回报',
    usage && usage.outputTokens > requestedLimit && '回报输出超出请求上限',
    usage?.cacheReadTokens !== undefined && '缓存读 ' + usage.cacheReadTokens,
    usage?.cacheWriteTokens !== undefined && '缓存写 ' + usage.cacheWriteTokens,
  ].filter(Boolean).join(' · ');
}
