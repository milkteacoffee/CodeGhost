import type { PlanCheck, TaskSnapshot } from '../data/types';

type FileCheck = Exclude<PlanCheck, { kind: 'command' }>;
export type CheckBatch = { kind: 'file'; path: string; checks: FileCheck[] } | Extract<PlanCheck, { kind: 'command' }>;

/** Combine adjacent checks only: commands and other files remain ordering barriers. */
export function batchPlanChecks(checks: PlanCheck[]): CheckBatch[] {
  const batches: CheckBatch[] = [];
  for (const check of checks) {
    const previous = batches.at(-1);
    if (check.kind === 'command') batches.push(check);
    else if (previous?.kind === 'file' && previous.path === check.path) previous.checks.push(check);
    else batches.push({ kind: 'file', path: check.path, checks: [check] });
  }
  return batches;
}

export async function verifyFileBatch(batch: Extract<CheckBatch, { kind: 'file' }>, io: {
  read(path: string): Promise<string>; exists(path: string): Promise<boolean>;
}) {
  const needsContent = batch.checks.some(check => check.kind === 'file_contains');
  const needsExistence = batch.checks.some(check => check.kind !== 'file_contains');
  const exists = needsExistence ? await io.exists(batch.path) : undefined;
  const content = needsContent && exists !== false ? await io.read(batch.path) : undefined;
  const checks = batch.checks.map(check => ({
    check,
    passed: check.kind === 'file_contains' ? content?.includes(check.text) === true
      : check.kind === 'file_exists' ? exists === true : exists === false,
  }));
  return { success: checks.every(check => check.passed), checks };
}

/** Missing/incompatible snapshots mean unknown effects, never an unchanged workspace. */
export function changedPlanPaths(before?: TaskSnapshot, after?: TaskSnapshot): string[] | undefined {
  if (!before || !after || before.workspaceIdentity !== after.workspaceIdentity) return undefined;
  const oldFiles = new Map(before.files.map(file => [file.path, file.fingerprint]));
  const newFiles = new Map(after.files.map(file => [file.path, file.fingerprint]));
  return [...new Set([...oldFiles.keys(), ...newFiles.keys()])].filter(path => oldFiles.get(path) !== newFiles.get(path));
}
