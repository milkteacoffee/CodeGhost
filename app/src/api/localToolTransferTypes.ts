import type { LocalToolArtifact, LocalToolContract, LocalToolSource } from './localToolTypes';
export interface PortableReference { sha256: string; bytes: number }
export type PortableExpected = { kind: 'reject' } | { kind: 'output'; blob: PortableReference };
export interface PortableCase { id: string; label: string; role: 'protected' | 'newRule' | 'historyError' | 'holdout'; originVersion: string;
  inputs: PortableReference[]; expected: PortableExpected; revisions: Array<{ previous: PortableExpected; reason: string; at: number }> }
export interface PortablePackage { schemaVersion: 1; format: 'codeghost-open-tool-v1'; engine: 'csv-rules-v1'; runtime: string; license: string;
  sourceId: string; version: number; highWatermark: number; contract: LocalToolContract;
  lineage: Array<{ sourceId: string; parentId: string | null; version: number; payloadIncluded: boolean }>;
  cases: PortableCase[]; blobs: Array<PortableReference & { name: string; content: string | null }> }
export interface TransferView { mode: 'export' | 'import'; review: { id: string; package: PortablePackage; canonicalJson: string; missing: PortableReference[]; conflicts: string[]; warning: string } | null;
  destination: { path: string; identity: string } | null; localContract: LocalToolContract | null; proofs: Array<{ caseId: string; passed: boolean; rejected: boolean; outputSha256: string | null; differenceCount: number }>;
  verificationId: string | null; artifacts: LocalToolArtifact[]; notice: string | null; completed: boolean }
export type TransferAction = { kind: 'snapshot' | 'destination' | 'discard' | 'verify' } | { kind: 'pick'; confirmed: boolean }
  | { kind: 'previewExport'; license: string; caseIds: string[]; confirmed: boolean }
  | { kind: 'export'; reviewId: string; confirmed: boolean }
  | { kind: 'bind'; sha256: string; confirmed: boolean }
  | { kind: 'copyIdentity'; toolId: string; name: string }
  | { kind: 'activate'; verificationId: string; confirmed: boolean };
export interface TransferState { busy: string | null; error: string; view?: TransferView; sessionId?: string }
export type TransferSource = LocalToolSource;
export const TRANSFER_LABELS: Record<string, string> = { opening: '打开资产审阅', snapshot: '核对隔离状态', destination: '选择新空目录', discard: '丢弃隔离副本',
  pick: '只读选择并隔离校验', bind: '本机只读重绑', copyIdentity: '保存新副本标识', verify: '按独立期望重验全部案例',
  previewExport: '更新逐项导出预览', export: '创建开放包与静态源码', activate: '独立重验后登记新副本' };
