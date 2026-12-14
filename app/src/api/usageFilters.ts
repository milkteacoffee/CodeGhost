import type { UsageEntry, UsageLedger } from './usageLedger';
import { knownModelOutputType } from './modelOutputTypes';

export interface UsageFilter { modelType?: NonNullable<UsageEntry['modelType']> | 'unknown'; modelKey?: string; providerId?: string }
export const usageModelKey = (row: Pick<UsageEntry, 'providerId' | 'model'>) => JSON.stringify([row.providerId, row.model]);
export const usageModelType = (row: UsageEntry): NonNullable<UsageFilter['modelType']> => row.modelType ?? knownModelOutputType(row.model) ?? (row.purpose === 'generation' ? 'unknown' : 'text');

export function filterUsageLedger(ledger: UsageLedger, filter: UsageFilter): UsageLedger {
  return { ...ledger, entries: ledger.entries.filter(row => (!filter.providerId || row.providerId === filter.providerId)
    && (!filter.modelKey || usageModelKey(row) === filter.modelKey) && (!filter.modelType || usageModelType(row) === filter.modelType)) };
}
