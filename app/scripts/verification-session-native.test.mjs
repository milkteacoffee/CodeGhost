import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Only our test host is stopped. Signal 0 checks existence without killing a PID.
function alive(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

for (const mode of ['eof', 'host-exit', 'readonly']) {
  test('Windows 原生验证会话与派生命令 / ' + mode, {
    skip: process.platform !== 'win32', timeout: 30000,
  }, async t => {
    const exe = process.env.CODEGHOST_NATIVE_EXE;
    assert.ok(exe && path.isAbsolute(exe));
    const workspace = await mkdtemp(path.join(tmpdir(), 'cg-verify-'));
    const marker = path.join(workspace, 'started.json');
    t.after(async () => {
      assert.equal(path.dirname(workspace), path.resolve(tmpdir()));
      await rm(workspace, { recursive: true, maxRetries: 3 });
    });
    await writeFile(path.join(workspace, 'parent.cjs'),
      "require('node:child_process').spawn(process.execPath, ['worker.cjs'], {windowsHide:true,stdio:'ignore'});");
    await writeFile(path.join(workspace, 'worker.cjs'), [
      "const fs = require('node:fs');",
      "fs.writeFileSync('pids.tmp', JSON.stringify([process.ppid,process.pid]));",
      "fs.renameSync('pids.tmp','started.json');",
      "setTimeout(() => fs.writeFileSync('late.txt','unexpected'), 16000);",
    ].join('\n'));
    const host = spawn(exe, ['refactor', '--verification-session', '--workspace', workspace,
      ...(mode === 'readonly' ? [] : ['--allow-write'])], { windowsHide: true, cwd: workspace, stdio: 'pipe' });
    const closed = once(host, 'close');
    t.after(() => { if (host.exitCode === null && !host.signalCode) host.kill(); });
    let out = '', err = '';
    host.stdout.setEncoding('utf8').on('data', data => { out += data; });
    host.stderr.setEncoding('utf8').on('data', data => { err += data; });
    host.stdin.write(JSON.stringify({ id: 1, request: { operation: 'run_command',
      cmd: process.execPath, args: ['parent.cjs'], cwd: workspace, track_workspace_changes: true,
      timeout_secs: 20 } }) + '\n');
    if (mode === 'readonly') {
      host.stdin.end();
      assert.equal((await closed)[0], 0, err);
      const response = JSON.parse(out);
      assert.equal(response.success, false);
      assert.match(response.error, /只读/);
      await assert.rejects(readFile(marker), { code: 'ENOENT' });
      return;
    }
    let pids;
    for (let i = 0; i < 200 && host.exitCode === null; i++) {
      try { pids = JSON.parse(await readFile(marker, 'utf8')); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await delay(50);
    }
    assert.equal(pids?.length, 2, out + err);
    assert.notEqual(pids[0], pids[1]);
    assert.ok(pids.every(alive));
    if (mode === 'eof') host.stdin.end();
    else assert.ok(host.kill());
    const [code, signal] = await closed;
    if (mode === 'eof') {
      assert.equal(code, 0, err);
      const response = JSON.parse(out);
      assert.equal(response.id, 1);
      assert.equal(response.data.cancelled, true);
      assert.equal(response.data.success, false);
    } else {
      assert.ok(signal || code !== 0);
      assert.equal(out, '');
    }
    for (let i = 0; i < 60 && pids.some(alive); i++) await delay(50);
    assert.ok(pids.every(pid => !alive(pid)), '验证宿主退出后仍有命令存活');
    await assert.rejects(readFile(path.join(workspace, 'late.txt')), { code: 'ENOENT' });
  });
}
