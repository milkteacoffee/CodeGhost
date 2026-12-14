import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createHeadlessCancellation, runHeadlessRequest } from './headless-run.mjs';

const root = mkdtempSync(join(tmpdir(), 'codeghost-headless-cancel-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Test']);
git(['config', 'user.email', 'tests@codeghost.local']);
writeFileSync(join(root, 'source.txt'), 'untouched\n');
git(['add', '--', 'source.txt']);
git(['commit', '-q', '-m', 'headless cancellation fixture']);
const fixture = fileURLToPath(new URL('./fixtures/headless-cancel-process.mjs', import.meta.url));
const snapshot = () => ['.git/HEAD', '.git/index', 'source.txt'].map(path => ({ path,
  bytes: readFileSync(join(root, path)), mtime: statSync(join(root, path), { bigint: true }).mtimeNs }));
const unchanged = before => before.every(item => readFileSync(join(root, item.path)).equals(item.bytes)
  && statSync(join(root, item.path), { bigint: true }).mtimeNs === item.mtime);

async function runProcess(mode, signal = 'SIGINT') {
  const before = snapshot();
  const child = spawn(process.execPath, [fixture, root, mode], { env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  let summary;
  let ready = false;
  let readyAt;
  let directPid;
  child.stdout.on('data', chunk => { stdout += chunk.toString(); });
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  child.on('message', message => {
    if (message.type === 'ready') {
      ready = true;
      readyAt = performance.now();
      directPid = message.directPid;
      if (process.platform === 'win32') child.send({ type: 'interrupt', signal });
      else child.kill(signal);
    }
    if (message.type === 'done') summary = message;
  });
  const status = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Fixture exceeded 30s: ${mode}\n${stderr}`)); }, 30000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  assert.ok(summary, `Missing summary: ${JSON.stringify(status)}\n${stderr}\n${stdout}`);
  const events = stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const results = events.filter(event => event.type === 'result');
  assert.equal(results.length, 1, stdout);
  assert.equal(events.at(-1).type, 'result');
  assert.equal(results[0].exitCode, summary.exitCode);
  assert.equal(results[0].success, summary.success);
  assert.deepEqual(summary.listeners, summary.initialListeners, 'Signal listeners leaked');
  assert.ok(unchanged(before), 'HEAD/index/source content or mtime changed');
  if (directPid) {
    assert.ok(summary.directClose && (summary.directClose.signal || summary.directClose.code !== 0));
    assert.throws(() => process.kill(directPid, 0), 'Direct probe must no longer exist');
  }
  const elapsed = readyAt === undefined ? null : performance.now() - readyAt;
  console.log(`EVIDENCE mode=${mode} signal=${signal} platform=${process.platform} status=${JSON.stringify(status)} cancel-to-finish=${elapsed?.toFixed(1)}ms direct=${JSON.stringify(summary.directClose)}`);
  return { summary, events, status, ready };
}

test('SIGINT and SIGTERM scope is idempotent, isolated and restores existing listeners', () => {
  const source = new EventEmitter();
  const existing = () => {};
  source.on('SIGINT', existing);
  const first = createHeadlessCancellation(source);
  assert.equal(source.listenerCount('SIGINT'), 2);
  source.emit('SIGINT');
  source.emit('SIGTERM');
  assert.equal(first.signal.aborted, true);
  assert.match(first.signal.reason.message, /SIGINT/);
  first.dispose();
  first.dispose();
  assert.equal(source.listenerCount('SIGINT'), 1);
  assert.equal(source.listenerCount('SIGTERM'), 0);
  const second = createHeadlessCancellation(source);
  assert.equal(second.signal.aborted, false);
  source.emit('SIGTERM');
  assert.match(second.signal.reason.message, /SIGTERM/);
  second.dispose();
  assert.deepEqual(source.listeners('SIGINT'), [existing]);
});

test('launcher active Git SIGINT reaches both task and bridge, exits 5, emits one terminal', async () => {
  const { summary, events, status, ready } = await runProcess('query', 'SIGINT');
  assert.equal(ready, true);
  assert.equal(status.code, 5);
  assert.equal(summary.exitCode, 5);
  assert.equal(summary.runCalls, 1);
  assert.equal(summary.invokes, 1);
  assert.equal(summary.agentSignalAborted, true);
  assert.ok(events.some(event => event.type === 'error'));
  assert.match(summary.payload.error, /宿主取消/);
});

test('checkpoint target SIGTERM prevents checkpoint creation and Agent invocation', async () => {
  const { summary, events, status } = await runProcess('checkpoint', 'SIGTERM');
  assert.equal(status.code, 5);
  assert.equal(summary.runCalls, 0);
  assert.equal(summary.checkpointCalls, 0);
  assert.equal(summary.invokes, 1);
  assert.equal(summary.success, false);
  assert.equal(summary.payload.checkpointId, null);
  assert.ok(!events.some(event => String(event.message).includes('不可自动撤销')));
});

test('launcher SIGTERM also cancels the Agent signal without a Git operation', async () => {
  const { summary, status } = await runProcess('model', 'SIGTERM');
  assert.equal(status.code, 5);
  assert.equal(summary.agentSignalAborted, true);
  assert.equal(summary.invokes, 0);
  assert.match(summary.payload.error, /SIGTERM/);
});

test('success keeps the existing terminal and failure gains exactly one terminal', async () => {
  const success = await runProcess('success');
  assert.equal(success.status.code, 0);
  assert.equal(success.summary.success, true);
  const failure = await runProcess('failure');
  assert.equal(failure.status.code, 6);
  assert.equal(failure.summary.success, false);
  assert.match(failure.summary.payload.error, /显式模型失败/);
});

test('launcher finally removes signal handlers when initialization fails', async () => {
  const source = new EventEmitter();
  await assert.rejects(() => runHeadlessRequest({ workspace: null, allowWrite: false }, { signalSource: source }));
  assert.equal(source.listenerCount('SIGINT'), 0);
  assert.equal(source.listenerCount('SIGTERM'), 0);
});

process.on('exit', () => console.log(`EVIDENCE fixture retained ${root}; Agent responses and slow Git are explicit fixtures; Windows signal events injected via IPC, not OS Ctrl+C or Rust forwarding evidence`));
