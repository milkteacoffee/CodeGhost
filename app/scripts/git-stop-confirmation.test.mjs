import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { Transform } from 'node:stream';
import { createCommandBridge } from './node-command-bridge.mjs';

const root = fs.mkdtempSync(path.join(tmpdir(), 'codeghost-git-stop-'));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('GIT_')) delete env[key];
const git = args => childProcess.execFileSync('git', args, { cwd: root, env, encoding: 'utf8' });
git(['init', '-q', '-b', 'main']);
git(['config', 'user.name', 'CodeGhost Test']);
git(['config', 'user.email', 'tests@codeghost.local']);
git(['config', 'core.autocrlf', 'false']);
fs.writeFileSync(path.join(root, 'source.txt'), 'unchanged\n');
git(['add', 'source.txt']);
git(['commit', '-q', '-m', 'stop confirmation fixture']);
const spawn = childProcess.spawn;
const before = ['.git/HEAD', '.git/index', 'source.txt'].map(file => ({ file, bytes: fs.readFileSync(path.join(root, file)),
  mtime: fs.statSync(path.join(root, file), { bigint: true }).mtimeNs }));
const unchanged = () => assert.ok(before.every(item => fs.readFileSync(path.join(root, item.file)).equals(item.bytes)
  && fs.statSync(path.join(root, item.file), { bigint: true }).mtimeNs === item.mtime));
const restore = () => { childProcess.spawn = spawn; syncBuiltinESMExports(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };
const waitClose = child => new Promise(resolve => child.once('close', resolve));
const cleanup = async child => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.ref();
  const closed = waitClose(child);
  // Test-owned fixture cleanup; never counted as product termination evidence.
  process.kill(child.pid, 'SIGKILL');
  await closed;
};
const failureOnly = result => {
  assert.equal(result.success, false);
  assert.equal(result.data, undefined);
  assert.equal(result.file_list_summary, undefined);
  assert.equal(result.commit_list_summary, undefined);
};

test('cancel waits for exit, delayed natural dual EOF and close before returning', async () => {
  const controller = new AbortController();
  const ready = deferred();
  let child;
  let sawExit = false;
  let sawClose = false;
  const ends = [];
  try {
    childProcess.spawn = (program, args, options) => {
      if (program !== 'git') return spawn(program, args, options);
      child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
      child.once('exit', () => { sawExit = true; });
      child.once('close', () => { sawClose = true; });
      // Delay *natural* EOF of the real direct process streams. Explicit stream
      // fault wrapper, not evidence of real Git latency or descendant closure.
      for (const [name, delay] of [['stdout', 180], ['stderr', 300]]) {
        const pipe = new Transform({ transform(chunk, _encoding, callback) { callback(null, chunk); },
          final(callback) { setTimeout(callback, delay); } });
        child[name].pipe(pipe);
        child[name] = pipe;
        pipe.once('end', () => { ends.push(name); });
      }
      ready.resolve();
      return child;
    };
    syncBuiltinESMExports();
    const query = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: controller.signal })
      .invoke('git_list_files', { repoPath: '.' });
    await ready.promise;
    const start = performance.now();
    controller.abort();
    const result = await query;
    const elapsed = performance.now() - start;
    failureOnly(result);
    assert.match(result.error, /宿主取消/);
    assert.doesNotMatch(result.error, /停止未确认/);
    assert.ok(sawExit && sawClose && ends.length === 2);
    assert.ok(elapsed >= 270 && elapsed < 1900, `elapsed=${elapsed}`);
    assert.ok(gone(child.pid));
    unchanged();
    console.log(`EVIDENCE canceled result after exit=${sawExit}/close=${sawClose}/EOF=${ends}; elapsed=${elapsed.toFixed(1)}ms`);
  } finally { restore(); await cleanup(child); }
});

for (const behavior of ['false', 'throw']) {
  test(`kill ${behavior} does not masquerade as stop; bounded error reports direct process still alive`, async () => {
    const controller = new AbortController();
    const ready = deferred();
    let child;
    try {
      childProcess.spawn = (program, args, options) => {
        if (program !== 'git') return spawn(program, args, options);
        child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
        child.kill = () => { if (behavior === 'throw') throw new Error('injected kill failure'); return false; };
        ready.resolve();
        return child;
      };
      syncBuiltinESMExports();
      const query = createCommandBridge({ workspace: root, allowWrite: false, gitQuerySignal: controller.signal })
        .invoke('git_list_branches', { repoPath: '.' });
      await ready.promise;
      const start = performance.now();
      controller.abort();
      const result = await query;
      const elapsed = performance.now() - start;
      failureOnly(result);
      assert.match(result.error, /宿主取消.*停止未确认/);
      assert.match(result.error, /exit=false/);
      assert.match(result.error, behavior === 'throw' ? /injected kill failure/ : /返回false/);
      assert.ok(elapsed >= 1900 && elapsed < 4000, `elapsed=${elapsed}`);
      assert.equal(gone(child.pid), false, 'Process is intentionally live; must not claim stop');
      unchanged();
      console.log(`EVIDENCE injected kill=${behavior}; live=true; product stop-unconfirmed=${elapsed.toFixed(1)}ms`);
    } finally { restore(); await cleanup(child); }
  });
}

test('actual direct exit with explicitly missing EOF/close is not a stop confirmation', async () => {
  let child;
  let exited = false;
  try {
    // Prewarm before shortened query deadline. No descendant or kernel pipe
    // inheritance claim: this precisely tests a real exit plus missing events.
    child = spawn(process.execPath, ['-e',
      "const keep=setInterval(()=>{},1000);process.on('message',()=>{clearInterval(keep);process.exit(0);});process.send('ready');"],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Missing-EOF probe startup exceeded 10s')), 10000);
      child.once('message', () => { clearTimeout(timer); resolve(); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
    });
    child.once('exit', () => { exited = true; });
    for (const name of ['stdout', 'stderr']) {
      const pipe = new Transform({ transform(chunk, _encoding, callback) { callback(null, chunk); },
        final(_callback) { /* deliberate missing EOF fault */ } });
      child[name].pipe(pipe);
      child[name] = pipe;
    }
    const emit = child.emit;
    child.emit = function (event, ...values) {
      if (event === 'close') return true; // deliberate missing close fault
      return emit.call(this, event, ...values);
    };
    childProcess.spawn = (program, args, options) => {
      if (program !== 'git') return spawn(program, args, options);
      child.send('exit');
      return child;
    };
    syncBuiltinESMExports();
    const start = performance.now();
    const result = await createCommandBridge({ workspace: root, allowWrite: false, gitQueryTimeoutMs: 1000 })
      .invoke('git_list_files', { repoPath: '.' });
    const elapsed = performance.now() - start;
    failureOnly(result);
    assert.match(result.error, /整次 1000 毫秒.*停止未确认/);
    assert.match(result.error, /exit=true/);
    assert.match(result.error, /stdoutEOF=false/);
    assert.match(result.error, /stderrEOF=false/);
    assert.ok(exited && gone(child.pid), 'Real direct parent must have exited');
    assert.ok(elapsed >= 2850 && elapsed < 5000, `elapsed=${elapsed}`);
    unchanged();
    console.log(`EVIDENCE real direct exit=${exited}; missing dual EOF/close explicitly injected; result=${elapsed.toFixed(1)}ms; no kernel-pipe/tree-stop claim`);
  } finally {
    restore();
    await cleanup(child);
  }
});

test('overflow is rejected only after direct exit and both natural pipe ends', async () => {
  let child;
  let closed = false;
  try {
    childProcess.spawn = (program, args, options) => {
      if (program !== 'git') return spawn(program, args, options);
      child = spawn(process.execPath, ['-e', "process.stderr.write(Buffer.alloc(65537,120));setInterval(()=>{},1000)"], options);
      child.once('close', () => { closed = true; });
      return child;
    };
    syncBuiltinESMExports();
    const result = await createCommandBridge({ workspace: root, allowWrite: false }).invoke('git_status', { repoPath: '.' });
    failureOnly(result);
    assert.match(result.error, /输出超过字节上限/);
    assert.doesNotMatch(result.error, /停止未确认/);
    assert.ok(closed && child.stdout.readableEnded && child.stderr.readableEnded);
    assert.ok(gone(child.pid));
    unchanged();
  } finally { restore(); await cleanup(child); }
});

test('pipe read error is never promoted to natural EOF after stream destruction', async () => {
  const ready = deferred();
  let child;
  try {
    childProcess.spawn = (program, args, options) => {
      if (program !== 'git') return spawn(program, args, options);
      child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], options);
      ready.resolve();
      return child;
    };
    syncBuiltinESMExports();
    const query = createCommandBridge({ workspace: root, allowWrite: false }).invoke('git_list_files', { repoPath: '.' });
    await ready.promise;
    const start = performance.now();
    child.stdout.destroy(new Error('injected pipe error'));
    const result = await query;
    const elapsed = performance.now() - start;
    failureOnly(result);
    assert.match(result.error, /管道读取失败.*停止未确认/);
    assert.match(result.error, /streamError=true/);
    assert.ok(elapsed >= 1900 && elapsed < 4000);
    assert.ok(gone(child.pid));
    unchanged();
  } finally { restore(); await cleanup(child); }
});

test('spawn failure returns explicit error immediately with no spurious cleanup timeout', async () => {
  try {
    childProcess.spawn = (program, args, options) => program === 'git'
      ? spawn(path.join(root, 'does-not-exist.exe'), [], options) : spawn(program, args, options);
    syncBuiltinESMExports();
    const start = performance.now();
    const result = await createCommandBridge({ workspace: root, allowWrite: false }).invoke('git_list_files', { repoPath: '.' });
    failureOnly(result);
    assert.match(result.error, /无法启动 Git/);
    assert.doesNotMatch(result.error, /停止未确认/);
    assert.ok(performance.now() - start < 1900);
  } finally { restore(); }
});

test('restored real Git succeeds and HEAD/index/source metadata is unchanged', async () => {
  const result = await createCommandBridge({ workspace: root, allowWrite: false }).invoke('git_status', { repoPath: '.' });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.data.branch, 'main');
  unchanged();
});

process.on('exit', () => console.log(`EVIDENCE retained fixture: ${root}; delayed streams, kill failures and pipe errors are explicit fault injections; final tests make no descendant or kernel inheritance claim; test cleanup is not product evidence`));
