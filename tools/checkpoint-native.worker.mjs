import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ContinuationCheckpoints } from '../app/src/api/continuationCheckpoint.ts';
import { verificationDigest } from '../app/src/api/verificationIdentity.ts';

function call(request) {
  const output = execFileSync(process.env.CG_TEST_CHECKPOINT_EXE,
    ['persistent_kv::tests::native_checkpoint_bridge', '--ignored', '--exact', '--nocapture'], {
      input: JSON.stringify(request), timeout: 10000, windowsHide: true, encoding: 'utf8',
    });
  const lines = output.split(/\r?\n/).filter(line => line.startsWith('CG_REPLY='));
  assert.equal(lines.length, 1);
  return JSON.parse(lines[0].slice('CG_REPLY='.length));
}
const phase = process.argv[2];
const marker = path.join(process.env.CG_TEST_CHECKPOINT_ROOT, 'archive-ready');
const store = {
  async read(key) { return call({ op: 'read', key }); },
  async exchange(key, before, after) {
    const result = call({ op: 'exchange', key, before, after });
    if (phase === 'interrupt' && key.includes('.history.')) {
      assert.equal(result.swapped, true);
      assert.equal(await store.read(key), after);
      writeFileSync(marker, key, { flag: 'wx', flush: true });
      await delay(30000);
      assert.fail('parent failed to interrupt before head update');
    }
    return result;
  },
};
const sessionId = 'native-roundtrip';
const workspace = 'D:/fixture';
const receipt = '00000000-0000-4000-8000-000000000001';
const projectFactDigest = verificationDigest('synthetic fact');
const open = async () => {
  const current = new ContinuationCheckpoints(sessionId, workspace, store);
  await current.open();
  return current;
};
const current = await open();
if (phase === 'save') {
  const state = { version: 1, sessionId, workspace, taskId: 'first', edits: [], commands: [],
    unresolved: [], projectFactDigest, operationOutcomeUnknown: true, operationReceipts: [receipt] };
  current.enqueue(state);
  await current.flush();
  const stale = await open();
  current.enqueue({ ...state, taskId: 'second' });
  await current.flush();
  let published = false;
  stale.enqueue({ ...state, taskId: 'stale', operationOutcomeUnknown: false }, false, () => { published = true; });
  await assert.rejects(stale.flush(), /CHECKPOINT_CONFLICT/);
  assert.equal(published, false);
} else if (phase === 'interrupt') {
  const base = current.restored().state;
  assert.equal(base.taskId, 'second');
  current.enqueue({ ...base, taskId: 'interrupted', operationOutcomeUnknown: false, operationReceipts: [] });
  await current.flush();
  assert.fail('interrupted write returned');
} else if (phase === 'restore') {
  const orphanKey = readFileSync(marker, 'utf8');
  assert.ok(orphanKey.startsWith(current.key + '.history.'));
  const orphan = await store.read(orphanKey);
  assert.equal(JSON.parse(orphan).state.taskId, 'interrupted');
  assert.equal(orphanKey, current.key + '.history.' + verificationDigest(orphan));
  assert.deepEqual(current.history().map(row => [row.sequence, row.taskId]), [[2, 'second'], [1, 'first']]);
  const state = current.restored().state;
  assert.equal(state.taskId, 'second');
  assert.equal(state.projectFactDigest, projectFactDigest);
  assert.equal(state.operationOutcomeUnknown, true);
  assert.deepEqual(state.operationReceipts, [receipt]);
  for (const row of current.history()) {
    const raw = await store.read(current.key + '.history.' + row.id);
    assert.equal(verificationDigest(raw), row.id);
    assert.equal(JSON.parse(raw).state.taskId, row.taskId);
  }
  current.enqueue({ ...state, taskId: 'retry' });
  await current.flush();
} else {
  assert.equal(phase, 'verify-retry');
  assert.deepEqual(current.history().map(row => [row.sequence, row.taskId]),
    [[3, 'retry'], [2, 'second'], [1, 'first']]);
  const recovered = current.restored().state;
  assert.equal(recovered.taskId, 'retry');
  assert.equal(recovered.operationOutcomeUnknown, true);
  assert.deepEqual(recovered.operationReceipts, [receipt]);
  assert.equal(recovered.projectFactDigest, projectFactDigest);
}
