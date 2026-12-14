import { getBailianPlanBaseUrl } from '../keyring';

export { isBearerCredentialCandidate, isCredentialCandidate, isStandaloneCredentialCandidate } from '../credentialPatterns';

/** 只用来识别可能的凭据，不代表已验证有效，也不据此猜测厂商。 */
export const CREDENTIAL_TOKEN_PATTERN = /(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9_-]{12,})/g;

export const KEY_PREFIX_RULES = [
  {
    prefix: 'sk-sp-', providerId: 'qwen', status: 'existing-supported-rule',
    source: 'api/keyring.ts:getBailianPlanKind/getBailianPlanBaseUrl',
    example: 'sk-sp-fixture0123456789',
  },
  {
    prefix: 'sk-ws-', providerId: 'qwen', status: 'address-required',
    source: 'api/keyring.ts:getBailianPlanKind workspace-key constraint',
    example: 'sk-ws-fixture0123456789',
  },
] as const;

/** 不添加未经官方资料及真实凭据核对的前缀规则。 */
export function resolveKnownKeyPrefix(key: string): { providerId: string; baseUrl?: string; requiresAddress: boolean } | undefined {
  if (key.startsWith('sk-sp-')) return { providerId: 'qwen', baseUrl: getBailianPlanBaseUrl(key), requiresAddress: false };
  if (key.startsWith('sk-ws-')) return { providerId: 'qwen', requiresAddress: true };
  return undefined;
}

export function maskCredential(value: string): string {
  return value.length > 10 ? `${value.slice(0, 6)}…${value.slice(-4)}` : '…';
}
