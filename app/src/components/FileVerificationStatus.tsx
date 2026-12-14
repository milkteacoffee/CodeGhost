import type { VerificationRecord } from '../data/types';
import { fileVerificationStatus } from '../api/verificationScope';
import type { WorkspaceCodeVersion } from '../api/workspaceVersion';

export function FileVerificationStatus({ path, verification, current }: {
  path: string; verification?: VerificationRecord; current?: WorkspaceCodeVersion;
}) {
  const status = fileVerificationStatus(path, verification, current);
  const label = { valid: '检查已关联', stale: '需复验', unknown: '未归属', failed: '检查失败' }[status];
  return <small className={`file-verification file-verification-${status}`} title="只表示已批准的检查范围与执行证据关联；不等于覆盖全部分支或业务正确。">{label}</small>;
}
