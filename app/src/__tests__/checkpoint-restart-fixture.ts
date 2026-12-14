import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ContinuationState } from '../api/continuationState';

export async function restartCheckpoint(state: ContinuationState): Promise<ContinuationState> {
  const parent = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(parent, 'codeghost-checkpoint-'));
  const worker = fileURLToPath(new URL('./checkpoint-restart.worker.ts', import.meta.url));
  const run = (phase: string) => promisify(execFile)(process.execPath, ['--import', 'tsx', worker, phase, directory],
    { cwd: fileURLToPath(new URL('../../', import.meta.url)), timeout: 15000, windowsHide: true });
  try {
    const input = path.join(directory, 'input.json');
    await writeFile(input, JSON.stringify(state), { flag: 'wx' });
    await run('save');
    await unlink(input);
    await run('resume');
    const restored = JSON.parse(await readFile(path.join(directory, 'restored.json'), 'utf8'));
    assert.equal(restored.taskId, state.taskId);
    assert.deepEqual(restored.projectFactIndex, state.projectFactIndex);
    await run('unresolved');
    return restored;
  } finally {
    assert.equal(await realpath(directory), directory);
    assert.equal(path.dirname(directory), parent);
    assert.ok(path.basename(directory).startsWith('codeghost-checkpoint-'));
    await rm(directory, { recursive: true });
  }
}
