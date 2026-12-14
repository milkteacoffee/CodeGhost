import type { VerificationRecord } from '../data/types';
import { verificationVersionStatus } from '../api/workspaceVersion';
import { VerificationBadge } from './VerificationBadge';
import { useWorkspaceCodeVersion } from './useWorkspaceCodeVersion';

export function WorkspaceVerificationBadge({ verification, workspacePath }: {
  verification: VerificationRecord; workspacePath?: string;
}) {
  const current = useWorkspaceCodeVersion(workspacePath);
  const status = current.checking ? 'checking' : verificationVersionStatus(verification.codeVersion, current.version);
  return <VerificationBadge status={status} version={verification.codeVersion?.fingerprint.slice(0, 10)}
    reason={current.error || '核对内容指纹、本次进程与必要工具链环境元数据；重启或变化后需复验。不含完整外部依赖图和运行服务状态，只证明记录的检查。'} />;
}
