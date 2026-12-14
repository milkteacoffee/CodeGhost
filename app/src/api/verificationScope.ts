import type { VerificationRecord } from '../data/types';
import { verificationVersionStatus, type WorkspaceCodeVersion } from './workspaceVersion';

export function fileVerificationStatus(path: string, verification?: VerificationRecord, current?: WorkspaceCodeVersion) {
  const checks = verification?.checks?.length ? verification.checks : verification ? [verification] : [];
  const normalized = path.replaceAll('\\', '/');
  const relative = !!normalized && !/^(?:\/|[A-Za-z]:)/.test(normalized) && !normalized.split('/').includes('..');
  const related = checks.filter(check => check.evidenceScope && ['approved-plan', 'declared-subtask', 'platform-discovery'].includes(check.evidenceScope.basis)
    && (check.evidenceScope.paths.includes(normalized) || relative && check.evidenceScope.basis === 'platform-discovery' && check.evidenceScope.paths.includes('.')));
  if (!related.length) return 'unknown' as const;
  if (related.some(check => check.evidenceScope?.basis === 'platform-discovery') && verification?.status !== 'passed') {
    return verification?.status === 'failed' ? 'failed' as const : 'stale' as const;
  }
  if (related.some(check => check.status === 'failed')) return 'failed' as const;
  return related.every(check => check.status === 'passed' && verificationVersionStatus(check.codeVersion, current) === 'valid')
    ? 'valid' as const : 'stale' as const;
}
