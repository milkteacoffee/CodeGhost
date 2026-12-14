import { createHash } from 'node:crypto';

/** Test-only snapshot of the actual fixture bytes, independent of model replies. */
export function fixtureVersion(files: ReadonlyMap<string, string>) {
  const sorted = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return {
    fingerprint: createHash('sha256').update(JSON.stringify(sorted)).digest('hex'),
    files: sorted.length, scope: 'non-ignored-workspace', capturedAt: 1,
    runtimeId: 'a'.repeat(64), environmentFingerprint: 'b'.repeat(64), mutationRevision: 'c'.repeat(64),
  };
}
