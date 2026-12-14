import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { installNodeRuntime } from './node-command-bridge.mjs';

assert.ok(process.env.CODEGHOST_NATIVE_EXE, 'Explicit existing native host EXE required');
const root = mkdtempSync(join(tmpdir(), 'codeghost-subagent-retained-native-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']); git(['config', 'user.name', 'CodeGhost Test']); git(['config', 'user.email', 'test@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
writeFileSync(join(root, 'source.txt'), 'parent baseline\n'); git(['add', 'source.txt']); git(['commit', '-q', '-m', 'retained worktree fixture']);
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
const runtime = installNodeRuntime(root, true);
const calls = [];
const invoke = async (command, args) => {
  if (command === 'refactor_operation') calls.push({ ...args.request });
  return runtime.invoke(command, args);
};
globalThis.window = { __TAURI_INTERNALS__: { invoke }, __CODEGHOST_HEADLESS__: true, __CODEGHOST_TEST__: true,
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} };
globalThis.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__;
const { dispatchSubAgents } = await import('../src/api/subAgentDispatch.ts');
const { markStopUnconfirmed } = await import('../src/api/executionFailure.ts');
const { listRefactorRecoveries } = await import('../src/api/refactor.ts');
const fact = { kind: 'git_stop_unconfirmed', operation: 'native-isolation-test', cleanup_timeout_ms: 2000,
  process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: 'injected' };
const parent = { workspacePath: root, providerId: 'fixture', model: 'fixture', maxIterations: 4, allowedTools: ['write_file'] };
const original = ['source.txt', '.git/HEAD', '.git/index'].map(file => ({ file, bytes: readFileSync(join(root, file)) }));
const unchanged = () => assert.ok(original.every(item => readFileSync(join(root, item.file)).equals(item.bytes)));
let recovery;

test('real native worktree and recovery record retained after injected stop fact; no finish operation', async () => {
  const report = await dispatchSubAgents([{ id: 'writer', title: 'retained', instruction: 'retained', paths: ['source.txt'] }], parent,
    async (_instruction, options) => {
      writeFileSync(join(options.workspacePath, 'source.txt'), 'retained candidate\n');
      throw markStopUnconfirmed(new Error('Injected unconfirmed stop'), fact);
    });
  assert.equal(report.toolResult.success, false);
  assert.equal(report.tasks[0].status, 'failed');
  recovery = report.tasks[0].isolationRecovery;
  assert.equal(recovery.cleanup, 'deferred');
  assert.ok(existsSync(recovery.path));
  assert.equal(readFileSync(join(recovery.path, 'source.txt'), 'utf8'), 'retained candidate\n');
  assert.equal(calls.filter(item => item.operation === 'finish_isolation').length, 0);
  const records = await listRefactorRecoveries(root);
  assert.ok(records.isolations.some(item => item.id === recovery.id && item.path === recovery.path));
  unchanged();
  console.log(`EVIDENCE native retained isolation=${JSON.stringify(recovery)}; recovery records=${records.isolations.length}; parent bytes unchanged`);
});

test('ordinary native isolated failure still discards its own worktree while preserving earlier retained one', async () => {
  const beginCount = calls.length;
  const report = await dispatchSubAgents([{ id: 'ordinary', title: 'ordinary', instruction: 'ordinary', paths: ['source.txt'] }], parent,
    async (_instruction, options) => { writeFileSync(join(options.workspacePath, 'source.txt'), 'discard ordinary\n'); throw new Error('ordinary failure'); });
  assert.equal(report.tasks[0].status, 'failed');
  assert.equal(report.tasks[0].stopFailure, undefined);
  assert.deepEqual(calls.slice(beginCount).map(item => item.operation), ['begin_isolation', 'finish_isolation']);
  assert.equal(calls.at(-1).commit, false);
  assert.ok(existsSync(recovery.path));
  assert.equal(readFileSync(join(recovery.path, 'source.txt'), 'utf8'), 'retained candidate\n');
  const records = await listRefactorRecoveries(root);
  assert.ok(records.isolations.some(item => item.id === recovery.id));
  unchanged();
});

process.on('exit', () => console.log(`EVIDENCE retained native fixture=${root}; host=${process.env.CODEGHOST_NATIVE_EXE}; hostSHA256=${createHash('sha256').update(readFileSync(process.env.CODEGHOST_NATIVE_EXE)).digest('hex')}; stop error explicitly injected, native isolation API real, no new release/OS/tree proof`));
