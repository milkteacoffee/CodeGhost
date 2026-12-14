import { PROVIDERS } from '../../data/providers';
import type { Provider } from '../../data/types';

export type ModelPreferenceRules = Pick<Provider, 'codingPrefer' | 'economyPrefer'>;
export interface ModelCatalogEntry { id: string }

function genericRelayRules(): ModelPreferenceRules {
  const relay = PROVIDERS.find(provider => provider.id === 'oneapi');
  return { codingPrefer: relay?.codingPrefer ?? [], economyPrefer: relay?.economyPrefer ?? [] };
}

export function getModelPreferenceRules(providerId: string): ModelPreferenceRules {
  const provider = PROVIDERS.find(item => item.id === providerId);
  if (provider) return provider;
  if (providerId.startsWith('oneapi-')) return genericRelayRules();
  return { codingPrefer: [], economyPrefer: [] };
}

export function rankModelsByPreference<T extends ModelCatalogEntry>(catalog: readonly T[], rules: readonly RegExp[] = []): T[] {
  const ranked: T[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    for (const entry of catalog) {
      rule.lastIndex = 0;
      if (rule.test(entry.id) && !seen.has(entry.id)) {
        seen.add(entry.id);
        ranked.push(entry);
      }
    }
  }
  return ranked;
}

export function preferredModelIds(catalog: readonly ModelCatalogEntry[], rules: readonly RegExp[] = []): string[] {
  return rankModelsByPreference(catalog, rules).map(entry => entry.id);
}
