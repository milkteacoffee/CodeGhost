import type { LocalToolContract, LocalToolProposalRequest, LocalToolSource, LocalToolTrial } from './localToolTypes';
import type { ToolRegistration } from './localToolLibraryTypes';
export type CaseRole = 'protected' | 'newRule' | 'historyError' | 'holdout';
export type ChangeScope = 'name' | 'delimiter' | 'fields' | 'output' | 'filters' | 'uniqueKey' | 'expectations';
export type Category = 'formatError' | 'inputStructure' | 'businessRule' | 'executionFault';
export type Expectation = { kind: 'output'; source: LocalToolSource } | { kind: 'reject' };
export interface MaintenanceCase {
  id: string; label: string; role: CaseRole; inherited: boolean; originVersion: string; inputs: LocalToolSource[];
  expected: Expectation; revisions: Array<{ previous: Expectation; reason: string; at: number }>;
  privacy: 'approvedLocal' | 'sanitizedByUser';
}
export interface MaintenanceIntent { category: Category; notes: string; allowed: ChangeScope[]; compatibility: 'preserve' | 'explicitBreaking' }
export interface MaintenanceDraft { contract: LocalToolContract; intent: MaintenanceIntent }
export interface RuleDiff { scope: ChangeScope; before: unknown; after: unknown }
export interface MaintenanceCandidate {
  id: string; baselineId: string; baselineVersion: number; catalogRevision: string; version: number;
  contract: LocalToolContract; baselineContract: LocalToolContract; intent: MaintenanceIntent; cases: MaintenanceCase[];
  destination: { path: string; identity: string }; differences: RuleDiff[];
}
export interface MaintenanceRegression {
  candidateId: string; verificationId: string; passed: boolean; uncovered: string[];
  cases: Array<{ id: string; label: string; role: CaseRole; passed: boolean; diagnostic: Category; error: string | null;
    verification: LocalToolTrial['training'] | null; baselinePassed: boolean; outputSha256: string | null }>;
}
export interface VersionReview { id: string; baselineId: string; target: ToolRegistration; catalogRevision: string; caseCount: number; warning: string }
export interface PurgeReview { id: string; targetId: string; catalogRevision: string; sources: LocalToolSource[]; warning: string }
export interface VersionChange { id: string; toolId: string; fromId: string; toId: string; kind: string; reason: string; at: number }
export interface MaintenanceView extends MaintenanceDraft {
  baseline: ToolRegistration; catalogRevision: string; versions: ToolRegistration[]; cases: MaintenanceCase[];
  destination: { path: string; identity: string } | null; candidate: MaintenanceCandidate | null; regression: MaintenanceRegression | null;
  review: VersionReview | null; activated: ToolRegistration | null; trials: number; changes: VersionChange[];
  preview: unknown | null; purgeReview: PurgeReview | null; notice: string | null;
  artifacts: Array<{ path: string; bytes: number; sha256: string }>;
  diagnoses: Array<{ caseId: string; category: Category; evidence: string; matchesExpected: boolean }>;
}
export type MaintenanceAction =
  | { kind: 'snapshot' | 'invalidate' | 'diagnose' | 'destination' }
  | { kind: 'update'; draft: MaintenanceDraft }
  | { kind: 'addCase'; request: { role: Exclude<CaseRole, 'protected'>; label: string; expectReject: boolean; privacy: MaintenanceCase['privacy']; confirmed: boolean } }
  | { kind: 'removeCase' | 'reviewVersion' | 'reviewPurge'; id: string }
  | { kind: 'revise'; id: string; reject: boolean; reason: string; confirmed: boolean }
  | { kind: 'freeze'; confirmed: boolean }
  | { kind: 'regress'; candidateId: string }
  | { kind: 'activate'; candidateId: string; verificationId: string; confirmed: boolean }
  | { kind: 'switch'; reviewId: string; reason: string; confirmed: boolean }
  | { kind: 'preview'; caseIds: string[] }
  | { kind: 'purge'; reviewId: string; confirmed: boolean }
  | { kind: 'clearAudit'; id: string; revision: string; confirmed: boolean };
export interface MaintenanceState {
  busy: string | null; sessionId?: string; view?: MaintenanceView; draft?: MaintenanceDraft; dirty: boolean;
  error: string; notice: string; request?: LocalToolProposalRequest; modelRequests: number; costPreview?: string;
}
export const CATEGORY_LABELS: Record<Category, string> = { formatError: '输入格式错误', inputStructure: '输入结构变化', businessRule: '业务规则修改', executionFault: '执行故障' };
export const SCOPE_LABELS: Record<ChangeScope, string> = { name: '工具名称', delimiter: '分隔符', fields: '输入字段与校验', output: '输出映射', filters: '过滤规则', uniqueKey: '重复键', expectations: '独立预期修订' };
export const ROLE_LABELS: Record<CaseRole, string> = { protected: '受保护原样本', newRule: '新规则样本', historyError: '历史错误/例外', holdout: '独立保留样本' };
