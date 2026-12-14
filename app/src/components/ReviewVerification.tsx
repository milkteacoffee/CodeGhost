import type { VerificationRecord } from '../data/types';
import { verificationVersionStatus } from '../api/workspaceVersion';
import './review-verification.css';
import { useWorkspaceCodeVersion } from './useWorkspaceCodeVersion';
import { WorkspaceVerificationBadge } from './WorkspaceVerificationBadge';
import { CollapsibleDetails } from './CollapsibleDetails';

/** 最近任务记录仅作背景，不能为当前整个Diff或模型正文提供通过担保。 */
export function ReviewVerification({ verification, workspacePath }: { verification?: VerificationRecord; workspacePath?: string }) {
  const baseline = verification?.codeVersion;
  const current = useWorkspaceCodeVersion(baseline ? workspacePath : undefined);
  const codeChanged = baseline && current.version && baseline.fingerprint !== current.version.fingerprint;
  const stale = verificationVersionStatus(baseline, current.version) === 'stale';
  const summary = verification?.status === 'failed' ? '检查未通过'
    : verification?.status === 'passed' ? stale ? '验证已失效' : '查看检查结果' : '尚未检查';
  const recent = verification?.status === 'passed' ? '最近任务检查通过'
    : verification?.status === 'failed' ? '最近任务检查失败'
      : verification ? '最近任务尚未验证' : '暂无任务检查记录';
  return <div className="review-verification" role="note" aria-label="变更验证边界">
    <CollapsibleDetails className="review-verification-details" collapseLabel="收起检查信息" summary={codeChanged ? `${summary} · 代码已变更` : summary}>
      {baseline && <div className="workspace-version-status">
        <span>当前代码版本：</span><code>{current.version?.fingerprint.slice(0, 10) ?? '待核对'}</code>
        <span>验证基准：</span><code>{baseline.fingerprint.slice(0, 10)}</code>
      </div>}
      {verification?.status === 'passed' && <WorkspaceVerificationBadge verification={verification} workspacePath={baseline ? workspacePath : undefined} />}
      {verification?.command && <span>检查命令 <code>{verification.command}</code></span>}
      <small>{recent}；不代表当前全部改动。</small>
    </CollapsibleDetails>
  </div>;
}
