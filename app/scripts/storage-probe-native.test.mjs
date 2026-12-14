import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../..');
const output = resolve(process.env.CODEGHOST_EVIDENCE_DIR ?? join(root, '.dgb-local/native-storage-probe'));
const exe = resolve(process.env.CODEGHOST_EXE ?? join(root, 'app/src-tauri/target/release/codeghost.exe'));
const port = 9579;
const probe = `codeghost.acceptance.turn.${randomUUID()}`;
const payload = JSON.stringify({ turnCount: 201, memory: { text: 'NATIVE_KV_PROBE', turnAt: 201 } });
const checks = [];
mkdirSync(output, { recursive: true });
const running = spawnSync('powershell.exe', ['-NoProfile', '-Command',
  '@(Get-Process | Where-Object { $_.ProcessName -like "*CodeGhost*" }).Count'],
  { windowsHide: true, encoding: 'utf8', timeout: 20_000 });
assert.equal(running.status, 0);
assert.equal(running.stdout.trim(), '0', '拒绝接管已有用户进程');

async function connect(app) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && app.exitCode === null) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`,
        { signal: AbortSignal.timeout(1_000) })).json();
      const target = targets.find(item => item.type === 'page' && item.webSocketDebuggerUrl
        && typeof item.url === 'string' && !item.url.includes('companion=desktop'));
      if (target) { return new WebSocket(target.webSocketDebuggerUrl); }
      await pause(150);
    } catch { await pause(250); }
  }
  throw new Error('原生存储探针连接超时');
}

async function launch() {
  const app = spawn(exe, [], { cwd: root, windowsHide: true, stdio: 'ignore', env: {
    ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    WEBVIEW2_USER_DATA_FOLDER: join(output, 'isolated-webview-profile'),
  } });
  let socket;
  try {
    socket = await connect(app);
    await new Promise((accept, reject) => {
      socket.addEventListener('open', accept, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
  } catch (error) {
    app.kill();
    throw error;
  }
  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
  });
  const evaluate = expression => new Promise((accept, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('原生调用超时')); }, 15_000);
    pending.set(id, message => {
      clearTimeout(timer);
      pending.delete(id);
      if (message.error || message.result?.exceptionDetails) {
        const reason = message.error?.message ?? message.result?.exceptionDetails?.exception?.description;
        reject(new Error(`原生调用失败：${String(reason ?? '未知').slice(0, 180)}`));
      }
      else { accept(message.result?.result?.value); }
    });
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
      expression, awaitPromise: true, returnByValue: true,
    } }));
  });
  const close = async () => {
    socket.close();
    if (app.exitCode === null) {
      const exited = new Promise(accept => app.once('exit', accept));
      app.kill();
      await Promise.race([exited, pause(5_000)]);
    }
    await pause(1_500);
  };
  try { await waitForBridge(evaluate); }
  catch (error) { await close(); throw error; }
  return { evaluate, close };
}

async function waitForBridge(evaluate) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await evaluate('document.readyState === "complete" && Boolean(window.__TAURI_INTERNALS__?.invoke)')) { return; }
    await pause(150);
  }
  throw new Error('Tauri运行时未就绪');
}

const invoke = (command, args) => `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`;
let sessionBefore;
let probeRemoved = false;
let probeWritten = false;
try {
  let occupied = false;
  try { await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(800) }); occupied = true; }
  catch { occupied = false; }
  assert.equal(occupied, false, '调试端口已占用，拒绝连接其他进程');
  const first = await launch();
  try {
    sessionBefore = await first.evaluate(invoke('persistent_kv_get', { key: 'codeghost.sessions' }));
    assert.equal(await first.evaluate(invoke('persistent_kv_get', { key: probe })), null);
    await first.evaluate(invoke('persistent_kv_set', { key: probe, value: payload }));
    probeWritten = true;
    assert.equal(await first.evaluate(invoke('persistent_kv_get', { key: probe })), payload);
    checks.push({ name: '独立探针写入与立即读取', ok: true });
  } finally { await first.close(); }
  const second = await launch();
  try {
    assert.equal(await second.evaluate(invoke('persistent_kv_get', { key: probe })), payload);
    checks.push({ name: '真实EXE重启后探针完整保留', ok: true });
    const sessionAfter = await second.evaluate(invoke('persistent_kv_get', { key: 'codeghost.sessions' }));
    assert.ok(sessionAfter === sessionBefore, '现有会话记录不得被验收覆盖');
    checks.push({ name: '现有会话记录未改变', ok: true });
  } finally {
    try {
      await second.evaluate(invoke('persistent_kv_remove', { key: probe }));
      assert.equal(await second.evaluate(invoke('persistent_kv_get', { key: probe })), null);
      probeRemoved = true;
    } finally { await second.close(); }
  }
} catch (error) {
  checks.push({ name: '隔离探针验证失败', ok: false, detail: String(error) });
  process.exitCode = 1;
} finally {
  const report = { at: new Date().toISOString(), exe,
    sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), checks, probeRemoved, probeWritten,
    probeKey: probe,
    boundary: '真实原生KV隔离探针跨重启；不覆盖现有会话，不等同于完整会话开发链或跨机验收。' };
  writeFileSync(join(output, 'storage-probe.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
