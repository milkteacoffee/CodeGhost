import type { ContinuationState } from './continuationState';
import { affectedChecks, preserveFactCheck, type FactIndex } from './projectFactChecks';
import { verificationVersionStatus, type WorkspaceCodeVersion } from './workspaceVersion';

/** Version changes invalidate evidence, never replay a prior operation or grant permission. */
export function reconcileContinuationVersion(seed: ContinuationState, current?: WorkspaceCodeVersion, projectFactDigest?: string, index?: FactIndex): ContinuationState {
  const baseline = seed.verification?.codeVersion;
  const factsChanged = seed.projectFactDigest !== projectFactDigest;
  if (!seed.verification || !factsChanged && baseline && verificationVersionStatus(baseline,current)==='valid') return seed;
  const next = structuredClone(seed);
  if (next.verification) {
    const affected = factsChanged ? affectedChecks(seed.projectFactIndex, index, next.verification, seed.workspace, current) : undefined;
    const reason = affected ? '项目约定已变化，请复验关联检查。'
      : factsChanged ? '已确认的项目约定发生变化或缺少对应记录，历史通过结果需要重新验证。'
      : !baseline ? '历史验证没有内容版本基准，不能直接复用通过结果。'
      : current ? '本地代码版本已变化，历史通过结果已失效，需要重新验证。' : '无法核对本地代码版本，历史通过结果不能复用。';
    const resetPlatform = !factsChanged && next.verification.platformChecks;
    if (next.verification.status === 'passed' || resetPlatform) next.verification.status = 'not-run';
    next.verification.checks = next.verification.checks?.map(check => (check.status === 'passed' || resetPlatform)
      && !preserveFactCheck(check, affected, seed.workspace, current)
      ? { ...check, exitCode: undefined, status: 'not-run', diagnosticPreview: [reason] } : check);
    next.verification.diagnosticPreview = [reason, ...(next.verification.diagnosticPreview ?? [])].slice(0, 8);
  }
  return next;
}
