import { useMemo, type ReactNode } from 'react';
import type { Message } from '../data/types';
import type { TaskArtifact } from '../api/artifacts';
import type { TaskFollowupKind } from '../api/taskCompletion';
import { taskResultPresentation } from '../api/taskResultPresentation';
import { TaskArtifacts } from './TaskArtifacts';
import { ResultSummaryContext } from './resultSummaryContext';
import './task-result-details.css';
import { RequestCostLine } from './RequestCostLine';
import { WorkspaceVerificationBadge } from './WorkspaceVerificationBadge';
import { useWorkspaceCodeVersion } from './useWorkspaceCodeVersion';
import { verificationVersionStatus } from '../api/workspaceVersion';
import { VerificationSummary } from './VerificationSummary';

export function TaskResultDetails({ message, workspacePath, onPrepare, followupReason, children }: {
  message: Message; workspacePath?: string; onPrepare: (kind: TaskFollowupKind) => void;
  followupReason: (kind: TaskFollowupKind) => string | undefined;
  children: (artifacts: TaskArtifact[], hasExecution: boolean) => ReactNode;
}) {
  const current = useWorkspaceCodeVersion(message.verification?.status === 'passed' ? workspacePath : undefined);
  const historical = message.verification?.status === 'passed'
    && verificationVersionStatus(message.verification.codeVersion, current.version) !== 'valid';
  const presentation = useMemo(() => taskResultPresentation(message), [message]);
  if (!presentation.hasDetails) return null;
  const followup = presentation.followup;
  const reason = followup ? followupReason(followup) : undefined;
  const summary = presentation.summary || message.verification?.status === 'passed' ? <>
    {historical ? presentation.summary.replace(/验证通过|检查通过|已验证/g, '历史检查（当前待核对）') : presentation.summary}
    {message.verification?.status === 'passed' && <WorkspaceVerificationBadge verification={message.verification} workspacePath={workspacePath} />}
  </> : undefined;
  return <div className="task-result-extra">
    {presentation.generated.length > 0 && <TaskArtifacts artifacts={presentation.generated} workspacePath={workspacePath} inlineGenerated />}
    {presentation.generatedTotal > 8 && <p className="hint">共 {presentation.generatedTotal} 份生成素材，默认展示前 8 份，其余保留在执行详情中。</p>}
    {(presentation.warning || followup || presentation.hasEvidence) && <VerificationSummary
      conclusion={presentation.warning} severity={presentation.warning ? presentation.severity : 'neutral'}
      prepareLabel={followup === 'verification-check' ? '准备检查' : followup === 'delivery' ? '准备补交'
        : message.taskInterruption === 'summary-failed' ? '准备补充说明' : undefined}
      detailLabel={presentation.label} reason={reason} onPrepare={followup ? () => onPrepare(followup) : undefined}
      hasEvidence={presentation.hasEvidence} summary={summary}>
      {() => <ResultSummaryContext.Provider value={followup ?? 'summary'}>
        {children(presentation.detailArtifacts, presentation.hasExecution)}
        {!!message.requestCosts?.requests && <RequestCostLine value={message.requestCosts} />}
      </ResultSummaryContext.Provider>}
    </VerificationSummary>}
  </div>;
}
