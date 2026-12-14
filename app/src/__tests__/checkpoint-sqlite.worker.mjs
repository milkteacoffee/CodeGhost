import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { ContinuationCheckpoints } from '../api/continuationCheckpoint.ts';

const [filename, phase, expected] = process.argv.slice(2);
const db = new DatabaseSync(filename);
try {
  db.exec('PRAGMA busy_timeout=5000');
  if (phase === 'seed') {
    db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE TABLE ready (id TEXT PRIMARY KEY)');
  }
  const read = db.prepare('SELECT v FROM kv WHERE k=?');
  const insert = db.prepare('INSERT OR IGNORE INTO kv VALUES (?, ?)');
  const update = db.prepare('UPDATE kv SET v=? WHERE k=? AND v=?');
  const checkpoints = new ContinuationCheckpoints('race', 'D:/fixture', {
    async read(key) { return read.get(key)?.v ?? null; },
    async exchange(key, before, after) {
      const result = before === null ? insert.run(key, after) : update.run(after, key, before);
      return { swapped: result.changes === 1 };
    },
  });
  await checkpoints.open();
  if (phase === 'seed') {
    checkpoints.enqueue({ version: 1, sessionId: 'race', workspace: 'D:/fixture', taskId: 'seed',
      edits: [], commands: [], unresolved: [], operationOutcomeUnknown: true,
      operationReceipts: ['00000000-0000-4000-8000-000000000001'] });
    await checkpoints.flush();
  } else if (phase === 'verify') {
    assert.deepEqual(checkpoints.history().map(row => [row.sequence, row.taskId]), [[2, expected], [1, 'seed']]);
    const state = checkpoints.restored().state;
    assert.equal(state.taskId, expected);
    assert.equal(state.operationOutcomeUnknown, true);
    assert.deepEqual(state.operationReceipts, ['00000000-0000-4000-8000-000000000001']);
  } else {
    assert.ok(['left', 'right'].includes(phase));
    const base = checkpoints.restored().state;
    assert.equal(base.taskId, 'seed');
    db.prepare('INSERT INTO ready VALUES (?)').run(phase);
    const ready = db.prepare('SELECT COUNT(*) AS n FROM ready');
    const deadline = Date.now() + 8000;
    while (ready.get().n < 2) {
      assert.ok(Date.now() < deadline, 'checkpoint writer did not arrive');
      await delay(20);
    }
    let published = 0;
    checkpoints.enqueue({ ...base, taskId: phase }, false, () => published++);
    try {
      await checkpoints.flush();
      assert.equal(published, 1);
      console.log('saved');
    } catch (error) {
      assert.match(String(error), /CHECKPOINT_CONFLICT/);
      assert.equal(published, 0);
      console.log('conflict');
    }
  }
} finally {
  db.close();
}
