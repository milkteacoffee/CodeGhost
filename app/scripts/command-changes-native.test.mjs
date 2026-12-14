import { runPreparedCommand } from './fixtures/prepared-command.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
const exe = process.env.CODEGHOST_ACCEPTANCE_EXE || `${root}/app/src-tauri/target/release/codeghost.exe`;
const workspace = `${root}/.dgb-local/command-changes-${Date.now()}`;
const port = 9363;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const running = spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process CodeGhost -ErrorAction SilentlyContinue).Count'], { encoding: 'utf8', windowsHide: true });
assert.equal(running.status, 0);
assert.equal(running.stdout.trim(), '0', 'Do not attach to or stop a user instance');
mkdirSync(`${workspace}/src`, { recursive: true });
writeFileSync(`${workspace}/src/index.js`, 'old');
writeFileSync(`${workspace}/.gitignore`, 'generated/\n');
let app, socket, sequence = 0;
const pending = new Map();
const results = [];
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method} timed out`)); }, 20000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function invoke(command, args) {
  const value = await send('Runtime.evaluate', { expression: `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
  if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || JSON.stringify(value.exceptionDetails));
  return value.result.value;
}
try {
  let occupied = false;
  try { await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(500) }); occupied = true; } catch {}
  assert.equal(occupied, false, 'Native acceptance port must be unused');
  app = spawn(exe, [], { cwd: root, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
  let target;
  for (let index = 0; index < 80; index++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = targets.find(item => item.type === 'page' && !item.url.includes('companion=desktop'));
      if (target) break;
    } catch {}
    await pause(500);
  }
  assert.ok(target, 'Native WebView started');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const result = JSON.parse(event.data), request = pending.get(result.id);
    if (request) { pending.delete(result.id); result.error ? request.reject(Error(JSON.stringify(result.error))) : request.resolve(result.result); }
  });
  let ready = false;
  for (let index = 0; index < 80; index++) {
    const response = await send('Runtime.evaluate', { expression: 'Boolean(window.__TAURI_INTERNALS__ && document.querySelector("#chatInput"))', returnByValue: true });
    if (response.result?.value) { ready = true; break; }
    await pause(250);
  }
  assert.ok(ready, 'Wait for native bridge and workbench before invoking tools');
  const authorized = await invoke('authorize_workspace', { path: workspace });
  const run = async (source, extra = {}) => {
    const started = Date.now();
    const result = await runPreparedCommand(invoke, { workspacePath: authorized.path, cmd: process.execPath,
      args: ['-e', source], trackWorkspaceChanges: true, ...extra });
    assert.ok(result.workspace_changes?.complete, JSON.stringify(result.workspace_changes));
    results.push({ success: result.success, exitCode: result.exit_code, changes: result.workspace_changes, durationMs: Date.now() - started });
    return result;
  };
  assert.equal((await run("require('fs').readFileSync('src/index.js')")).workspace_changes.total, 0);
  const failed = await run("require('fs').writeFileSync('../src/index.js','new');process.exitCode=7", { cwd: 'src' });
  assert.equal(failed.exit_code, 7);
  assert.deepEqual(failed.workspace_changes.paths, ['src/index.js']);
  assert.equal((await run("require('fs').writeFileSync('src/index.js','new')")).workspace_changes.total, 0);
  assert.equal((await run("for(const d of ['dist','node_modules','generated']) {require('fs').mkdirSync(d);require('fs').writeFileSync(d+'/out','generated')}")).workspace_changes.total, 0);
  const timeout = await run("require('fs').writeFileSync('src/index.js','timeout');setInterval(()=>{},1000)", { timeoutSecs: 1 });
  assert.equal(timeout.success, false);
  assert.deepEqual(timeout.workspace_changes.paths, ['src/index.js']);
  const renamed = await run("require('fs').renameSync('src/index.js','src/renamed.js');require('fs').writeFileSync('.config.json','{}')");
  assert.deepEqual(renamed.workspace_changes.paths, ['.config.json', 'src/index.js', 'src/renamed.js']);
  assert.equal((await run("require('fs').unlinkSync('src/renamed.js')")).workspace_changes.total, 1);
  assert.deepEqual((await run("require('fs').writeFileSync('build','source script')")).workspace_changes.paths, ['build']);
  assert.equal(readFileSync(`${workspace}/.config.json`, 'utf8'), '{}');
  console.log('Native command change detection passed: failure, timeout, subdirectory, unchanged bytes, ignores, creation, deletion and rename');
} finally {
  if (socket?.readyState === WebSocket.OPEN) { await invoke('plugin:window|close', { label: 'main' }).catch(() => {}); socket.close(); }
  for (const request of pending.values()) request.reject(Error('Acceptance finished'));
  for (let index = 0; app && app.exitCode === null && index < 20; index++) await pause(200);
  if (app && app.exitCode === null) app.kill();
  writeFileSync(`${workspace}/acceptance.json`, JSON.stringify({ exe, sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), results }, null, 2));
  console.log('Evidence:', workspace);
}
