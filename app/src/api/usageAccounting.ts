import { getPricing } from './providerConfig';
import { recordUsage, USAGE_LEDGER_KEY, type UsagePurpose } from './usageLedger';
import { reportPersistenceIssue } from './persistentKv';
import type { RequestObservation } from './requestObservation';

/** 只记成本台账，不重复扣减现有余额。失败不能改变已完成的模型结果。 */
export function accountRequestUsage(event: RequestObservation, purpose: UsagePurpose, sessionId?: string): void {
  try { recordUsage({ ...event, modelType: event.modelType ?? 'text' }, purpose, sessionId, event.budgetPricing ?? getPricing(event.providerId, event.model)); }
  catch { reportPersistenceIssue(USAGE_LEDGER_KEY, '本次请求未记入用量台账，统计可能不完整；原账本已保留'); }
}
