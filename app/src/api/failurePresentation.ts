import { classifyProviderFailure } from './providerHealth';
import { providerRequestAdvice, providerRequestIssue } from './providerRequestError';
import { redactCredentialText } from './credentialRedaction';
import type { Message } from '../data/types';

export type FailureAction = 'credentials' | 'models' | 'budget' | 'review' | 'input';
export interface FailurePresentation { summary: string; label: string; action: FailureAction; detail: string }

export const PREPARATION_FAILURE_PREFIX = '任务准备失败，尚未开始执行。';

/** 仅识别宿主固定前缀和已有格式化器的固定标题，不采信任意上游正文中的分类。 */
export function providerTransportFailureCode(text: string): string | undefined {
  const direct = text.match(/^(?:本轮请求未完成：)?(TRANSPORT_(?:NETWORK|TIMEOUT|TLS|PROXY))(?::|：|$)/)?.[1];
  if (direct) return direct;
  const reason = text.match(/^尚未收到 [^\r\n]+ 的 HTTP 响应：(连接超时|TLS\/证书握手失败|系统代理连接失败|网络连接失败)。/)?.[1];
  return reason ? ({ '连接超时': 'TRANSPORT_TIMEOUT', 'TLS/证书握手失败': 'TRANSPORT_TLS',
    '系统代理连接失败': 'TRANSPORT_PROXY', '网络连接失败': 'TRANSPORT_NETWORK' } as Record<string, string>)[reason] : undefined;
}

export function formatPreparationFailure(error: unknown): string {
  const detail = redactCredentialText(error instanceof Error ? error.message : String(error));
  return `${PREPARATION_FAILURE_PREFIX}\n请检查输入、附件和引用后重新发送。\n\n${detail}`;
}

/** Presentation only: never authorizes a retry, clears health state, or changes a model. */
export function presentFailure(text: string): FailurePresentation {
  const detail = redactCredentialText(text);
  const result = (summary: string, label: string, action: FailureAction): FailurePresentation => ({ summary, label, action, detail });
  if (text.startsWith(`${PREPARATION_FAILURE_PREFIX}\n`))
    return result(PREPARATION_FAILURE_PREFIX, '返回输入框', 'input');
  // These headings are emitted by formatProviderFailureMessage. Ignore status codes in callback
  // exceptions and incomplete bodies; neither can establish an account or model failure.
  if (/^本地流回调执行失败：/.test(text) || /已返回 HTTP \d+，但错误正文读取未完成：/.test(text)) {
    return result('这次请求没有完成，请先查看详情。', '检查后重试', 'review');
  }
  const primary = text.split(/\n\n降级记录：|\n\n本次调用已用满上游请求预算/)[0];
  if (/^(?:本轮请求未完成：)?(?:PERSISTENT_KV_UNSAVED\b|STORAGE_[A-Z_]+\b|存储键无效|任务和检查点保存均未完成|中断状态尚未完成持久化)/.test(primary)) {
    return result('本地任务记录尚未保存，本轮已暂停。', '查看详情', 'review');
  }
  if (/^(?:本轮请求未完成：)?TOOL_FORMAT_RECOVERY_EXHAUSTED\b/.test(primary)) {
    return result('工具调用格式仍未恢复，已保留当前进度。', '重试', 'review');
  }
  if (/^(?:本轮请求未完成：)?(?:NO_KEY|NO_AVAILABLE_PROVIDER)\b/.test(primary)) {
    return result('还没有可用的模型连接。', '粘贴密钥连接模型', 'credentials');
  }
  if (/^(?:本轮请求未完成：)?(?:NON_NATIVE_TOOL_CALL|DEVELOPMENT_PROBE_FAILED)\b/.test(primary)) {
    return result('这个模型未通过编程工具测试。', '换一个能写代码的模型', 'models');
  }
  if (/^(?:本轮请求未完成：)?USAGE_BUDGET_UNAVAILABLE\b/.test(primary)) {
    if (primary.includes('PERSISTENT_KV_UNSAVED:')) return result('预算相关数据尚未保存，本轮已暂停。', '检查用量与存储', 'budget');
    return result('无法核对最新预算或用量，本轮已暂停。', '查看用量设置', 'budget');
  }
  if (/^(?:本轮请求未完成：)?(?:(?:USAGE_BUDGET|TASK_USAGE_BUDGET)\b|(?:日|月)预算已达上限|单任务成本已达上限)/.test(primary)) {
    return result('本次用量已达到你设置的上限。', '查看用量设置', 'budget');
  }
  if (/^(?:本轮请求未完成：)?BAILIAN_WORKSPACE_ENDPOINT_REQUIRED\b/.test(primary)) {
    return result('这个百炼密钥需要专属连接地址。', '补充专属连接地址', 'models');
  }
  if (/^(?:本轮请求未完成：)?ENDPOINT_NOT_FOUND\b/.test(primary)) {
    return result('连接地址或接口协议不匹配。', '检查模型连接', 'models');
  }
  const status = primary.match(/^API_(\d+)(?::|$)/)?.[1]
    ?? primary.match(/配置的接口(?:，但供应商)?返回 HTTP (\d+)[：。]/)?.[1];
  if (status) {
    const failure = classifyProviderFailure(new Error(`API_${status}: ${primary}`));
    if (failure.kind === 'quota') return result('这个账号余额不够了。', '换一个模型', 'models');
    if (failure.kind === 'credentials') return result('密钥被拒绝，可能已过期或没复制完整。', '重新粘贴密钥', 'credentials');
    if (failure.kind === 'model-missing') return result('这个模型现在用不了。', '换一个模型', 'models');
    if (failure.kind === 'rate-limit') return result('请求太频繁，厂商让我们等一会儿。', '检查后重试', 'review');
    if (Number(status) === 404) return result('这个连接地址现在用不了。', '检查模型连接', 'models');
    if (['400', '413', '422'].includes(status)) return result(`HTTP ${status}：${providerRequestAdvice(providerRequestIssue(primary))}`, '检查模型配置', 'models');
    return result('厂商没有完成这次请求。', '检查后重试', 'review');
  }
  if (/^(?:本轮请求未完成：)?FAILOVER_DEADLINE\b/.test(primary)) {
    return result('单次模型调用已达到本地等待时限。', '检查后重试', 'review');
  }
  if (/^STREAM_IDLE_TIMEOUT\b/.test(primary) || /的流式响应未完成：模型连接连续 90 秒没有返回数据/.test(primary)) {
    return result('模型连续 90 秒没有返回数据，本轮已停止。', '检查后重试', 'review');
  }
  const transport = providerTransportFailureCode(primary);
  if (transport === 'TRANSPORT_TLS')
    return result('与模型服务器的 TLS 安全连接未建立。', '检查证书与代理', 'review');
  if (transport === 'TRANSPORT_PROXY')
    return result('系统代理未能连接模型服务器。', '检查系统代理', 'review');
  if (transport === 'TRANSPORT_TIMEOUT')
    return result('连接模型服务器超时，本轮未完成。', '检查后重试', 'review');
  if (transport === 'TRANSPORT_NETWORK'
    || /^尚未收到 .+ 的 HTTP 响应：/.test(primary)) {
    return result('连不上厂商服务器，可能是网络问题。', '检查后重试', 'review');
  }
  return result('这次请求没有完成，请先查看详情。', '检查后重试', 'review');
}

/** Only the latest error can prepare a retry, and never from an attachment-only request. */
export function retryFailureSource(messages: readonly Message[], index: number): Message | undefined {
  if (messages[index]?.t !== 'error' || messages[index].stopRecord
    || messages[index].text?.startsWith(`${PREPARATION_FAILURE_PREFIX}\n`)) return undefined;
  if (messages.slice(index + 1).some(message => ['user', 'error', 'agent', 'text', 'done', 'plan'].includes(message.t))) return undefined;
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const message = messages[cursor];
    if (message.t !== 'user') continue;
    return message.id && message.text?.trim() && !message.attachments?.length ? message : undefined;
  }
  return undefined;
}
