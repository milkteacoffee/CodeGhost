import { runPreparedCommand } from './fixtures/prepared-command.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
const exe = process.env.CODEGHOST_ACCEPTANCE_EXE || `${root}/app/src-tauri/target/release/codeghost.exe`;
const workspace = `${root}/.dgb-local/command-cancellation-${Date.now()}`;
const port = 9364;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const running = spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process CodeGhost -ErrorAction SilentlyContinue).Count'], { encoding: 'utf8', windowsHide: true });
assert.equal(running.status, 0);
assert.equal(running.stdout.trim(), '0', 'Do not attach to or stop a user instance');
mkdirSync(`${workspace}/first`, { recursive: true });
mkdirSync(`${workspace}/other`, { recursive: true });
writeFileSync(`${workspace}/first/source.js`, 'old');
let app, socket, sequence = 0;
const pending = new Map();
const outstanding = new Set();
const evidence = {};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method} timed out`)); }, 20000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || JSON.stringify(value.exceptionDetails));
  return value.result.value;
}
const invoke = (command, args) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
function run(workspacePath, source, extra = {}) {
  const commandId = extra.commandId || randomUUID();
  outstanding.add(commandId);
  const result = runPreparedCommand(invoke, { workspacePath, cmd: process.execPath, args: ['-e', source],
    timeoutSecs: 600, trackWorkspaceChanges: true, ...extra, commandId }).finally(() => outstanding.delete(commandId));
  result.catch(() => {});
  return { commandId, result };
}
async function waitForFile(path) {
  for (let index = 0; index < 160; index++) {
    if (existsSync(path)) return;
    await pause(50);
  }
  throw Error(`Fixture command did not start: ${path}`);
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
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
    if (await evaluate('Boolean(window.__TAURI_INTERNALS__ && document.querySelector("#chatInput"))')) { ready = true; break; }
    await pause(250);
  }
  assert.ok(ready, 'Workbench and native bridge ready');
  const first = (await invoke('authorize_workspace', { path: `${workspace}/first` })).path;
  const other = (await invoke('authorize_workspace', { path: `${workspace}/other` })).path;
  const earlyId = randomUUID();
  await invoke('cancel_command', { commandId: earlyId });
  const early = await run(first, "require('fs').writeFileSync('must-not-run','unexpected')", { commandId: earlyId }).result;
  assert.equal(early.cancelled, true);
  assert.equal(early.exit_code, null);
  assert.equal(existsSync(`${workspace}/first/must-not-run`), false);
  evidence.earlyCancellation = true;

  const long = run(first, `const fs=require('fs');fs.writeFileSync('source.js','changed before stop');
    const child=require('child_process').spawn(process.execPath,['-e',"require('fs').writeFileSync('child.ready','ready');setInterval(()=>{},1000)"],{stdio:'inherit'});
    fs.writeFileSync('pids.json',JSON.stringify({parent:process.pid,child:child.pid}));
    console.log('partial stdout');console.error('partial stderr');setInterval(()=>{},1000);`);
  const unrelated = run(other, "require('fs').writeFileSync('pid.txt',String(process.pid));console.log('other task');setInterval(()=>{},1000)");
  await waitForFile(`${workspace}/first/child.ready`);
  await waitForFile(`${workspace}/other/pid.txt`);
  const pids = JSON.parse(readFileSync(`${workspace}/first/pids.json`, 'utf8'));
  const unrelatedPid = Number(readFileSync(`${workspace}/other/pid.txt`, 'utf8'));
  assert(alive(pids.parent) && alive(pids.child) && alive(unrelatedPid));
  const probeStarted = Date.now();
  await invoke('get_cwd', { workspacePath: first });
  evidence.nativeResponseMs = Date.now() - probeStarted;
  assert.ok(evidence.nativeResponseMs < 2000, 'Native commands stay responsive while long commands run');
  await assert.rejects(runPreparedCommand(invoke, { workspacePath: first, cmd: process.execPath,
    args: ['-e', "require('fs').writeFileSync('duplicate-ran','unexpected')"], commandId: long.commandId }), /already running/);
  const stopStarted = Date.now();
  await invoke('cancel_command', { commandId: long.commandId });
  const stopped = await long.result;
  evidence.stopMs = Date.now() - stopStarted;
  assert.ok(evidence.stopMs < 3000, `Cancellation took ${evidence.stopMs} ms`);
  assert.equal(stopped.success, false);
  assert.equal(stopped.cancelled, true);
  assert.match(stopped.stdout, /partial stdout/);
  assert.match(stopped.stderr, /partial stderr/);
  assert.equal(stopped.workspace_changes.complete, true);
  assert.ok(stopped.workspace_changes.paths.includes('source.js'));
  for (let index = 0; index < 40 && (alive(pids.parent) || alive(pids.child)); index++) await pause(50);
  assert(!alive(pids.parent) && !alive(pids.child), 'Stopping cleans up the entire command tree');
  assert(alive(unrelatedPid), 'Stopping one command must not kill another task');
  assert.equal(existsSync(`${workspace}/first/duplicate-ran`), false);
  evidence.stopped = stopped;
  evidence.processTreeCleaned = true;
  evidence.otherTaskPreserved = true;
  await invoke('cancel_command', { commandId: long.commandId });
  const followup = await run(first, "console.log(require('fs').readFileSync('source.js','utf8'))").result;
  assert.equal(followup.success, true);
  assert.equal(followup.cancelled, false);
  assert.match(followup.stdout, /changed before stop/);
  assert.equal(followup.workspace_changes.total, 0);
  evidence.followupPassed = true;
  await invoke('cancel_command', { commandId: unrelated.commandId });
  assert.equal((await unrelated.result).cancelled, true);
  const timeout = await run(first, 'setInterval(()=>{},1000)', { timeoutSecs: 1 }).result;
  assert.equal(timeout.success, false);
  assert.equal(timeout.cancelled, false, 'Timeout and user cancellation are different outcomes');
  evidence.timeoutStillWorks = true;
  console.log(JSON.stringify({ stopMs: evidence.stopMs, nativeResponseMs: evidence.nativeResponseMs,
    earlyCancellation: true, processTreeCleaned: true, otherTaskPreserved: true, followupPassed: true }));
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    for (const commandId of outstanding) await invoke('cancel_command', { commandId }).catch(() => {});
    await invoke('plugin:window|close', { label: 'main' }).catch(() => {});
    socket.close();
  }
  for (const request of pending.values()) request.reject(Error('Acceptance finished'));
  for (let index = 0; app && app.exitCode === null && index < 20; index++) await pause(200);
  if (app && app.exitCode === null) app.kill();
  writeFileSync(`${workspace}/acceptance.json`, JSON.stringify({ exe,
    sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), ...evidence }, null, 2));
  console.log('Evidence:', workspace);
}
