import { invoke } from '@tauri-apps/api/core';

export interface WorkspaceCodeVersion {
  runtimeId?: string; environmentFingerprint?: string; mutationRevision?: string;
  fingerprint: string; files: number; scope: 'non-ignored-workspace'; capturedAt: number;
}
export function restoreWorkspaceCodeVersion(value: unknown): WorkspaceCodeVersion | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as WorkspaceCodeVersion;
  if (typeof v.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(v.fingerprint) || v.scope !== 'non-ignored-workspace'
    || !Number.isSafeInteger(v.files) || v.files < 0 || v.files > 20000
    || !Number.isSafeInteger(v.capturedAt) || v.capturedAt < 0) return;
  if ([v.runtimeId, v.environmentFingerprint, v.mutationRevision].some(item =>
    item !== undefined && (typeof item !== 'string' || !/^[a-f0-9]{64}$/.test(item)))) return;
  return { fingerprint: v.fingerprint, files: v.files, scope: v.scope, capturedAt: v.capturedAt,
    ...(v.runtimeId ? { runtimeId: v.runtimeId } : {}), ...(v.environmentFingerprint ? { environmentFingerprint: v.environmentFingerprint } : {}),...(v.mutationRevision?{mutationRevision:v.mutationRevision}:{}) };
}
export async function readWorkspaceCodeVersion(workspacePath: string): Promise<WorkspaceCodeVersion> {
  if (!workspacePath.trim()) throw new Error('没有项目目录，无法核对代码版本');
  const value = restoreWorkspaceCodeVersion(await invoke('workspace_code_version', { workspacePath }));
  if (!value) throw new Error('代码版本回执不完整');
  return value;
}
export function verificationVersionStatus(baseline: WorkspaceCodeVersion | undefined, current: WorkspaceCodeVersion | undefined) {
  if (!baseline || !current) return 'unknown' as const;
  return baseline.fingerprint === current.fingerprint && baseline.runtimeId === current.runtimeId
    && baseline.environmentFingerprint === current.environmentFingerprint && baseline.mutationRevision===current.mutationRevision ? 'valid' as const : 'stale' as const;
}
