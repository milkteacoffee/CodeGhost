import type { VerificationCheck, VerificationRecord } from '../data/types';
import { restoreWorkspaceCodeVersion, type WorkspaceCodeVersion } from './workspaceVersion';

type Status = 'valid' | 'stale' | 'unknown' | 'failed';
const basisLabel = { 'approved-plan': '已批准的计划', 'declared-subtask': '子任务范围', 'platform-discovery': '项目必需检查' };

function versionReason(baseline?: WorkspaceCodeVersion, current?: WorkspaceCodeVersion) {
  if (!baseline || !current) return '尚未取得检查时或当前的工作区版本';
  if (baseline.branchUnverified || current.branchUnverified) return '工作树分支无法在当前工作区内核对';
  if (!baseline.runtimeId || !baseline.environmentFingerprint || !baseline.mutationRevision) return '缺少宿主、环境或依赖变更记录';
  if (baseline.fingerprint !== current.fingerprint || baseline.files !== current.files) return '工作区内容已变化';
  if (baseline.runtimeId !== current.runtimeId) return '执行宿主已变化';
  if (baseline.environmentFingerprint !== current.environmentFingerprint) return '检查环境已变化';
  if (baseline.mutationRevision !== current.mutationRevision) return '文件或依赖变更记录已变化';
}

export function validCheckPath(path: unknown): path is string {
  if (typeof path !== 'string' || /[:\u0000-\u001f]/.test(path)) return false;
  return path === '.' || path.replaceAll('\\', '/').split('/').every(part => part && part !== '.' && part !== '..');
}

/** Fresh command receipts acquire their scope at the gate. Saved evidence must already have one. */
export function checkReason(check: VerificationCheck, current?: WorkspaceCodeVersion, requireScope = true) {
  const scope = check.evidenceScope;
  if (requireScope || scope) {
    if (!scope || typeof scope.runId !== 'string' || !scope.runId.trim() || typeof scope.recordedAt !== 'string'
      || !Number.isFinite(Date.parse(scope.recordedAt))) return '缺少运行标识或检查时间';
    if (!Object.hasOwn(basisLabel, scope.basis) || !Array.isArray(scope.paths) || !scope.paths.length
      || !scope.paths.every(validCheckPath)) return '检查范围无效';
  }
  if (check.status !== 'passed' || check.exitCode !== 0) return '缺少成功退出的检查回执';
  if (check.testFailureCount !== undefined && check.testFailureCount !== 0 || check.failureKind !== undefined
    || check.failedTests !== undefined && (!Array.isArray(check.failedTests) || check.failedTests.length)) return '检查回执仍含测试或环境错误';
  return versionReason(restoreWorkspaceCodeVersion(check.codeVersion), restoreWorkspaceCodeVersion(current));
}

export function fileVerificationEvidence(path: string, verification?: VerificationRecord, current?: WorkspaceCodeVersion) {
  const normalized = path.replaceAll('\\', '/');
  const unknown = { status: 'unknown' as const, detail: '没有可关联到此文件的检查范围' };
  if (/[:\u0000-\u001f]/.test(normalized) || normalized.split('/').some(part => !part || part === '.' || part === '..')) return unknown;
  if (verification?.checks !== undefined && !Array.isArray(verification.checks)) return unknown;
  const checks = verification?.checks?.length ? verification.checks : verification ? [verification] : [];
  const related = checks.filter(check => {
    const scope = check?.evidenceScope;
    return scope && typeof scope.basis === 'string' && Object.hasOwn(basisLabel, scope.basis) && Array.isArray(scope.paths)
      && (scope.paths.includes(normalized) || scope.basis === 'platform-discovery' && scope.paths.includes('.'));
  });
  if (!related.length) return unknown;
  const platform = related.find(check => check.evidenceScope?.basis === 'platform-discovery');
  const result = (status: Status, reason: string, check: VerificationCheck) => {
    const version = restoreWorkspaceCodeVersion(check.codeVersion);
    const parts = [reason, basisLabel[check.evidenceScope!.basis], '关联 ' + related.length + ' 项检查'];
    if (version) parts.push('代码 ' + version.fingerprint.slice(0, 12));
    if (version?.environmentFingerprint) parts.push('环境 ' + version.environmentFingerprint.slice(0, 12));
    return { status, detail: parts.join(' · ') };
  };
  const failed = related.find(check => check.status === 'failed');
  if (failed) return result('failed', '该文件关联的检查曾失败', failed);
  if (platform && (!verification?.platformChecks || verification.status !== 'passed')) {
    return result(verification?.status === 'failed' ? 'failed' : 'stale', '项目必需检查尚未全部通过', platform);
  }
  for (const check of related) {
    const reason = checkReason(check, current);
    if (reason) return result('stale', reason, check);
  }
  return result('valid', '检查通过且版本一致', related[0]);
}

export function fileVerificationStatus(path: string, verification?: VerificationRecord, current?: WorkspaceCodeVersion) {
  return fileVerificationEvidence(path, verification, current).status;
}
