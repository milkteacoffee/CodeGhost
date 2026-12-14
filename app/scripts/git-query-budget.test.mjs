import assert from 'node:assert/strict';
import test from 'node:test';
import fs, { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createCommandBridge, installNodeRuntime } from './node-command-bridge.mjs';

const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-git-query-budget-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => childProcess.execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Test']);
git(['config', 'user.email', 'tests@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
fs.writeFileSync(path.join(root, 'tracked.txt'), 'initial\n');
git(['add', '--', 'tracked.txt']);
git(['commit', '-q', '-m', 'query budget fixture']);
const commands = ['git_status', 'git_diff', 'git_list_files', 'git_list_branches', 'git_list_commits'];
const originalSpawn = childProcess.spawn;
const originalRealpath = fsp.realpath;
const originalReaddir = fsp.readdir;
const snapshot = () => ['.git/index', '.git/HEAD'].map(file => ({
  file, bytes: fs.readFileSync(path.join(root, file)), mtime: fs.statSync(path.join(root, file), { bigint: true }).mtimeNs,
}));
const unchanged = before => before.every(item => fs.readFileSync(path.join(root, item.file)).equals(item.bytes)
  && fs.statSync(path.join(root, item.file), { bigint: true }).mtimeNs === item.mtime);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const restore = () => {
  childProcess.spawn = originalSpawn;
  fsp.realpath = originalRealpath;
  fsp.readdir = originalReaddir;
  syncBuiltinESMExports();
};
// All fault probes are explicit injections. Real Git initializes and validates the
// fixture; slow Node processes/blocked fs promises are not presented as real Git.

test('five real queries default to a complete structured result without metadata writes', async () => {
  const bridge = createCommandBridge({ workspace: root, allowWrite: false });
  const before = snapshot();
  for (const command of commands) {
    const result = await bridge.invoke(command, { repoPath: '.' });
    assert.equal(result.success, true, JSON.stringify(result));
  }
  assert.ok(unchanged(before));
});

test('host timeout validation cannot be extended by model arguments', async () => {
  for (const invalid of [0, 30001, 1.5, '30000', NaN]) {
    const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQueryTimeoutMs: invalid });
    const result = await bridge.invoke('git_status', { timeoutMs: 999999, gitQueryTimeoutMs: 999999 });
    assert.equal(result.success, false);
    assert.match(result.error, /30000/);
  }
});

test('invalid host signal fails with an explicit bridge result', async () => {
  for (const signal of [null, {}, true]) {
    const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: signal });
    const result = await bridge.invoke('git_status', {});
    assert.equal(result.success, false);
    assert.match(result.error, /AbortSignal/);
  }
});

test('pre-aborted host signal stops all five before filesystem or subprocess work', async () => {
  const controller = new AbortController();
  controller.abort();
  const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: controller.signal });
  let io = 0;
  try {
    fsp.realpath = (...args) => { io += 1; return originalRealpath(...args); };
    childProcess.spawn = (...args) => { io += 1; return originalSpawn(...args); };
    syncBuiltinESMExports();
    for (const command of commands) {
      const result = await bridge.invoke(command, { repoPath: '.' });
      assert.equal(result.success, false);
      assert.match(result.error, /宿主取消/);
      assert.equal(result.data, undefined);
    }
    assert.equal(io, 0);
  } finally { restore(); }
});

test('pending filesystem wait is bounded and late completion launches no Git', async () => {
  const held = deferred();
  const before = snapshot();
  let spawned = 0;
  let entered = 0;
  try {
    fsp.realpath = (...args) => { entered += 1; return held.promise; };
    childProcess.spawn = (...args) => { spawned += 1; return originalSpawn(...args); };
    syncBuiltinESMExports();
    const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQueryTimeoutMs: 100 });
    const started = performance.now();
    const result = await bridge.invoke('git_list_files', { repoPath: '.', timeoutMs: 999999 });
    const elapsed = performance.now() - started;
    assert.equal(result.success, false);
    assert.match(result.error, /整次 100 毫秒/);
    assert.equal(result.data, undefined);
    assert.equal(result.file_list_summary, undefined);
    assert.equal(entered, 1);
    assert.equal(spawned, 0);
    assert.ok(elapsed >= 85 && elapsed < 2000, `elapsed=${elapsed}`);
    held.resolve(root);
    await nextTurn();
    assert.equal(spawned, 0);
    assert.ok(unchanged(before));
    console.log(`EVIDENCE blocked fs whole-query elapsed=${elapsed.toFixed(1)}ms; late work stopped`);
  } finally { held.resolve(root); restore(); }
});

test('host cancel interrupts a pending metadata scan and prevents resumed traversal', async () => {
  const controller = new AbortController();
  const reached = deferred();
  const held = deferred();
  const before = snapshot();
  let spawned = 0;
  let operations = 0;
  try {
    fsp.readdir = (...args) => {
      operations += 1;
      if (path.resolve(String(args[0])) === path.join(root, '.git', 'objects')) {
        reached.resolve();
        return held.promise;
      }
      return originalReaddir(...args);
    };
    childProcess.spawn = (...args) => { spawned += 1; return originalSpawn(...args); };
    syncBuiltinESMExports();
    const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: controller.signal });
    const query = bridge.invoke('git_list_commits', { repoPath: '.' });
    await reached.promise;
    const stoppedSpawns = spawned;
    const stoppedIo = operations;
    controller.abort();
    const result = await query;
    assert.equal(result.success, false);
    assert.match(result.error, /宿主取消/);
    assert.equal(result.data, undefined);
    assert.equal(result.commit_list_summary, undefined);
    held.resolve(await originalReaddir(path.join(root, '.git', 'objects')));
    await nextTurn();
    assert.equal(spawned, stoppedSpawns);
    assert.equal(operations, stoppedIo);
    assert.ok(unchanged(before));
  } finally { held.resolve([]); restore(); }
});

test('multiple probes share one deadline; active direct child is killed and closes', async () => {
  const closes = [];
  const children = [];
  const before = snapshot();
  // Prepare real outputs before the timed operation: synchronous fixture Git
  // startup must not consume the query budget we are testing.
  const outputs = new Map(['--absolute-git-dir', '--git-common-dir', '--show-toplevel'].map(flag =>
    [flag, Buffer.from(git(['-c', 'core.fsmonitor=false', 'rev-parse', flag])).toString('base64')]));
  const warmed = [];
  try {
    // Prewarm independent real Node processes before the query's 3000ms clock.
    // Host launch latency must not decide whether this cumulative-time probe
    // reaches its second call. Only delayed output remains inside the budget.
    for (let index = 0; index < 3; index += 1) {
      const child = originalSpawn(process.execPath, ['-e',
        "const keep=setInterval(()=>{},1000);process.on('message',data=>{setTimeout(()=>{process.stdout.write(Buffer.from(data,'base64'),()=>{clearInterval(keep);process.disconnect();});},1200);});process.send('ready');"],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
      warmed.push(child);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Warm probe startup exceeded 10s')), 10000);
        child.once('message', () => { clearTimeout(timer); resolve(); });
        child.once('error', error => { clearTimeout(timer); reject(error); });
      });
    }
    childProcess.spawn = (program, args, options) => {
      if (program !== 'git') return originalSpawn(program, args, options);
      const stdout = outputs.get(args.at(-1));
      assert.ok(stdout, `unexpected probe: ${args}`);
      const child = warmed[children.length];
      assert.ok(child, 'Unexpected fourth cumulative probe');
      children.push(child);
      closes.push(new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal }))));
      child.send(stdout);
      return child;
    };
    syncBuiltinESMExports();
    const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQueryTimeoutMs: 3000 });
    const started = performance.now();
    const result = await bridge.invoke('git_list_files', { repoPath: '.' });
    const elapsed = performance.now() - started;
    const closed = await Promise.all(closes);
    assert.equal(result.success, false);
    assert.match(result.error, /整次 3000 毫秒/);
    assert.equal(result.data, undefined);
    assert.equal(result.file_list_summary, undefined);
    assert.ok(children.length >= 2 && children.length <= 3, `children=${children.length}`);
    assert.ok(elapsed >= 2850 && elapsed < 5000, `elapsed=${elapsed}`);
    assert.ok(closed.some(item => item.signal !== null || item.code !== 0), JSON.stringify(closed));
    assert.ok(unchanged(before));
    console.log(`EVIDENCE injected probes=${children.length}; whole-query=${elapsed.toFixed(1)}ms; direct closes=${JSON.stringify(closed)}`);
  } finally {
    restore();
    for (const child of warmed) {
      if (child.exitCode === null && child.signalCode === null) {
        child.ref();
        const done = new Promise(resolve => child.once('close', resolve));
        child.kill('SIGKILL');
        await done;
      }
    }
  }
});

test('host cancellation kills an active direct probe and receives close without partial data', async () => {
  const controller = new AbortController();
  const reached = deferred();
  const before = snapshot();
  let child;
  let closed;
  try {
    childProcess.spawn = (program, args, options) => {
      if (program !== 'git') return originalSpawn(program, args, options);
      child = originalSpawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
      closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
      reached.resolve();
      return child;
    };
    syncBuiltinESMExports();
    const bridge = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: controller.signal });
    const query = bridge.invoke('git_list_branches', { repoPath: '.' });
    await reached.promise;
    const canceledAt = performance.now();
    controller.abort();
    const result = await query;
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'Product returned before direct exit');
    assert.ok(child.stdout.readableEnded && child.stderr.readableEnded, 'Product returned before natural pipe EOF');
    const stopped = await closed;
    const elapsed = performance.now() - canceledAt;
    assert.equal(result.success, false);
    assert.match(result.error, /宿主取消/);
    assert.equal(result.data, undefined);
    assert.ok(stopped.signal !== null || stopped.code !== 0, JSON.stringify(stopped));
    assert.ok(elapsed < 2000, `cancel-to-close=${elapsed}`);
    assert.ok(unchanged(before));
    console.log(`EVIDENCE active host cancel-to-close=${elapsed.toFixed(1)}ms; ${JSON.stringify(stopped)}; direct child only`);
  } finally { if (child?.exitCode === null) child.kill('SIGKILL'); restore(); }
});

test('concurrent normal query is unaffected by cancellation of another scope', async () => {
  const held = deferred();
  const reached = deferred();
  const controller = new AbortController();
  const canceled = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: controller.signal });
  const normal = createCommandBridge({ workspace: root, allowWrite: false });
  let first = true;
  try {
    fsp.realpath = (...args) => {
      if (first) { first = false; reached.resolve(); return held.promise; }
      return originalRealpath(...args);
    };
    syncBuiltinESMExports();
    const pending = canceled.invoke('git_status', { repoPath: '.' });
    await reached.promise;
    const ordinary = normal.invoke('git_status', { repoPath: '.' });
    controller.abort();
    const [stopped, success] = await Promise.all([pending, ordinary]);
    assert.equal(stopped.success, false);
    assert.match(stopped.error, /宿主取消/);
    assert.equal(success.success, true);
    assert.equal(success.data.branch, 'main');
    held.resolve(root);
    await nextTurn();
  } finally { held.resolve(root); restore(); }
});

test('runtime passes host query options while write authorization and non-Git reads stay unchanged', async () => {
  const controller = new AbortController();
  controller.abort();
  const runtime = installNodeRuntime(root, false, { gitQuerySignal: controller.signal });
  const read = await runtime.invoke('git_status', { repoPath: root });
  assert.equal(read.success, false);
  assert.match(read.error, /宿主取消/);
  const stage = await runtime.invoke('git_stage_file', { repoPath: root, filePath: path.join(root, 'tracked.txt') });
  assert.equal(stage.success, false);
  assert.match(stage.error, /只读/);
  const file = await runtime.invoke('read_file', { path: 'tracked.txt' });
  assert.equal(file.success, true);
  assert.equal(file.data, 'initial\n');
});

process.on('exit', () => console.log(`EVIDENCE fixture retained: ${root}; delays are explicit filesystem/Node fault injections, not real Git latency or descendant-tree proof`));
