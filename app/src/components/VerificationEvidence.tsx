import type { VerificationRecord } from '../data/types';
import { Tooltip } from './Tooltip';
import { WorkspaceVerificationBadge } from './WorkspaceVerificationBadge';
import { useWorkspaceCodeVersion } from './useWorkspaceCodeVersion';
import { verificationVersionStatus } from '../api/workspaceVersion';
import { verificationProblem } from '../api/verificationPresentation';
import { CollapsibleDetails } from './CollapsibleDetails';

function verificationStatusText(status: VerificationRecord['status']): string {
  if (status === 'passed') return '验证通过';
  if (status === 'failed') return '验证失败';
  return '尚未验证';
}

export function VerificationEvidence({ verification, continuationReason, onPrepare, previousResult = false, workspacePath, hideVersionBadge = false, detailsOnly = false }: {
  verification: VerificationRecord; continuationReason?: string; onPrepare: () => void; previousResult?: boolean; workspacePath?: string; hideVersionBadge?: boolean; detailsOnly?: boolean;
}) {
  const current = useWorkspaceCodeVersion(verification.status === 'passed' ? workspacePath : undefined);
  const versionStatus = verificationVersionStatus(verification.codeVersion, current.version);
  const historical = verification.status === 'passed' && versionStatus !== 'valid';
  const status = historical ? 'not-run' : verification.status;
  const details = [
    verification.command ? `命令：${verification.command}` : '',
    verification.exitCode !== undefined ? `退出码：${verification.exitCode ?? '未知'}` : '',
    verification.attempts ? `尝试次数：${verification.attempts}` : '',
    verification.testFailureCount ? `失败测试：${verification.testFailureCount}` : '',
    verification.diagnosticCount ? `诊断：${verification.diagnosticCount}` : '',
  ].filter(Boolean);
  const previews = [...(verification.failedTests || []), ...(verification.diagnosticPreview || [])].slice(0, 8);
  const actionLabel = verification.status === 'failed' ? '准备继续处理' : '准备检查';
  const problem = verificationProblem(verification);
  return (
    <div className={`verification-evidence ${status}`}>
      {!hideVersionBadge && verification.status === 'passed' && <WorkspaceVerificationBadge verification={verification} workspacePath={workspacePath} />}
      {!detailsOnly && status !== 'passed' && <div className="verification-next-step" role="status">
        <span>{problem.title}</span>
        <Tooltip label={actionLabel} description={continuationReason || '只填写下一轮要求，不会自动发送；发送后可能产生模型用量。'}>
          <button type="button" className="btn" disabled={Boolean(continuationReason)} onClick={onPrepare}>{actionLabel}</button>
        </Tooltip>
        {continuationReason && <p className="hint">{continuationReason}</p>}
      </div>}
      <CollapsibleDetails collapseLabel="收起检查详情" summary={<><span className="verification-dot" />{verification.status === 'failed' ? '查看检查详情' : '验证结果'}<span className="verification-source">{historical ? versionStatus === 'stale' ? '历史检查已过期，当前文件待验证' : '历史检查记录，当前代码版本待核对' : previousResult && verification.status === 'passed' ? '原文件验证通过，本次修改尚未交付' : verificationStatusText(verification.status)}</span></>}>
        <div className="verification-details">
          {verification.status !== 'passed' && <p>{problem.description}</p>}
          {details.map(item => <span key={item}>{item}</span>)}
          {(verification.checks?.length || 0) > 1 && <ul>{verification.checks!.map((check, index) =>
            <li key={index}>{check.status === 'not-run' ? '待复查' : verificationStatusText(check.status)}：<code>{check.command}</code>{check.cwd ? ` · ${check.cwd}` : ''}</li>,
          )}</ul>}
          {previews.length > 0 && <ul>{previews.map(item => <li key={item}>{item}</li>)}</ul>}
        </div>
      </CollapsibleDetails>
    </div>
  );
}
