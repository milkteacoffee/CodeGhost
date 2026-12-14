import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { ContinuationCheckpoints } from '../api/continuationCheckpoint';
import type { ContinuationState } from '../api/continuationState';
import { reconcileContinuationVersion } from '../api/continuationVersion';
import { verificationDigest } from '../api/verificationIdentity';

const [phase, directory] = process.argv.slice(2);
process.chdir(directory);
const disk: Record<string, string> = phase === 'save' ? {} : JSON.parse(await readFile('store.json', 'utf8'));
const store = {
  async read(key: string) { return disk[key] ?? null; },
  async exchange(key: string, before: string | null, after: string) {
    if ((disk[key] ?? null) !== before) return { swapped: false };
    disk[key] = after;
    await writeFile('pending.json', JSON.stringify(disk), { flag: 'wx', flush: true });
    await rename('pending.json', 'store.json');
    return { swapped: true };
  },
};
const session = 'cross-provider-facts';
const receipt = '00000000-0000-4000-8000-000000000001';
const checkpoints = new ContinuationCheckpoints(session, 'D:/Demo', store);
await checkpoints.open();
if (phase === 'save') {
  const state: ContinuationState = JSON.parse(await readFile('input.json', 'utf8'));
  assert.equal(state.sessionId, session);
  checkpoints.enqueue(state);
  await checkpoints.flush();
} else if (phase === 'resume') {
  const saved = checkpoints.restored().state!;
  assert.equal(saved.sessionId, session);
  assert.equal(saved.verification?.status, 'passed');
  assert.ok(saved.projectFactIndex);
  await writeFile('restored.json', JSON.stringify(saved), { flag: 'wx' });
  checkpoints.enqueue({ ...saved, operationOutcomeUnknown: true, operationReceipts: [receipt] });
  await checkpoints.flush();
} else {
  assert.equal(phase, 'unresolved');
  const saved = checkpoints.restored().state!;
  const next = reconcileContinuationVersion(saved, saved.verification?.codeVersion, verificationDigest('changed'));
  assert.equal(next.operationOutcomeUnknown, true);
  assert.deepEqual(next.operationReceipts, [receipt]);
  assert.equal(next.verification?.status, 'not-run');
}
