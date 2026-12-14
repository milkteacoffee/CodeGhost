import type { LocalToolArtifact, LocalToolContract, LocalToolSource, LocalToolVerification } from './localToolTypes';

export type DailyCounts = LocalToolVerification['counts'];
export interface ToolRegistration {
  id: string; manifest: LocalToolSource; root: { path: string; identity: string }; toolId: string; version: number;
  candidateId: string; verificationId: string; contract: LocalToolContract; registeredAt: number;
}
export interface TreeSample {
  sampledAt: number; rootPid: number; processCount: number; measuredCount: number;
  workingSetBytes: number; privateBytes: number; complete: boolean;
}
export type DailyRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export interface DailyRunRecord {
  schemaVersion: 1; id: string; registrationId: string; toolId: string; toolName: string; version: number;
  engine: string; candidateId: string; verificationId: string; manifest: LocalToolSource;
  inputs: LocalToolSource[]; destination: { path: string; identity: string }; owner: string;
  status: DailyRunStatus; startedAt: number; endedAt: number | null; durationMs: number;
  counts: DailyCounts | null; error: string | null; artifacts: LocalToolArtifact[]; outputSha256: string | null;
  cost: { modelRequests: 0; inputTokens: 0; outputTokens: 0; billingBasis: 'pure-rules-no-provider-request' };
  resourcesBefore: TreeSample; resourcesAfter: TreeSample | null;
}
export interface DailyRunView {
  record: DailyRunRecord; integrity: 'verified' | 'notChecked' | 'invalid' | 'notApplicable'; error: string | null;
}
export interface DailyPreflight {
  id: string; registrationId: string; passed: boolean;
  checks: Array<{ name: string; headers: string[]; missing: string[]; unexpected: string[];
    orderMatches: boolean; error: string | null }>;
  counts: DailyCounts | null; error: string | null; outputSha256: string | null; outputBytes: number; durationMs: number;
}
export interface DailySelection {
  registrationId: string | null; inputs: LocalToolSource[]; destination: { path: string; identity: string } | null;
  preflight: DailyPreflight | null;
}
export interface ToolLibraryView {
  revision: string; tools: Array<{ registration: ToolRegistration; error: string | null; active?: boolean }>; runs: DailyRunView[];
  quarantined: Array<{ scope: 'quarantineTool' | 'quarantineRun'; key: string; error: string; count: number }>;
  error: string | null; maxTools: number; maxRuns: number;
}
export interface LibraryCleanup {
  scope: 'tool' | 'run' | 'quarantineTool' | 'quarantineRun' | 'reset'; key: string; revision: string; label: string;
}
export function emptyDailySelection(): DailySelection {
  return { registrationId: null, inputs: [], destination: null, preflight: null };
}
export function dailyRunLabel(view: DailyRunView): string {
  if (view.integrity === 'invalid') return '成果不可用';
  if (view.record.status === 'succeeded') return view.integrity === 'verified' ? '执行完成 · 成果已复核' : '历史完成 · 成果待复核';
  return { running: '运行中 · 未完成', failed: '运行失败', cancelled: '已取消', interrupted: '异常中断 · 待核对' }[view.record.status];
}
export function dailyRunIsSuccess(view: DailyRunView): boolean {
  return view.record.status === 'succeeded' && view.integrity === 'verified' && !view.error;
}
