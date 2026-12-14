import type { ChatUsage } from './chat';
import type { TokenPricing } from './modelPricing';

/** 传输事实，不包含用途、提示词、密钥或响应正文。用途由调用方决定。 */
export interface RequestObservation {
  audit?: import('./requestAudit').RequestAudit;
  /** Actual additional upstream attempts in this invocation, not inferred from failures. */
  retryAttempt?: number;
  requestId?: string;
  requestDay?: string;
  budgetPricing?: TokenPricing;
  mediaCost?: { amount: number; currency: 'CNY' | 'USD' };
  providerId: string;
  model: string;
  modelType?: import('./modelOutputTypes').ModelOutputType | 'audio-transcription';
  probe: boolean;
  outcome: 'success' | 'failure' | 'cancelled';
  durationMs: number;
  usage?: ChatUsage;
}

export function createRequestReporter(observer?: (event: RequestObservation) => void) {
  let reported = false;
  return (event: RequestObservation): void => {
    if (reported) return;
    reported = true;
    try { observer?.({ ...event, usage: event.usage ? { ...event.usage } : undefined, budgetPricing: event.budgetPricing ? { ...event.budgetPricing } : undefined }); }
    catch { console.warn('请求用量观察回调失败，模型结果保持不变'); }
  };
}
