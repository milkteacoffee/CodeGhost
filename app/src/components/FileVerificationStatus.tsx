import type { VerificationRecord } from '../data/types';
import { fileVerificationEvidence } from '../api/verificationScope';
import type { WorkspaceCodeVersion } from '../api/workspaceVersion';

export function FileVerificationStatus({ path, verification, current }: {
  path: string; verification?: VerificationRecord; current?: WorkspaceCodeVersion;
}) {
  const { status, detail } = fileVerificationEvidence(path, verification, current);
  const label = { valid: '检查已关联', stale: '需复验', unknown: '未归属', failed: '检查失败' }[status];
  return <small className={`file-verification file-verification-${status}`} title={detail} aria-label={label + '，' + detail}>{label}</small>;
}
