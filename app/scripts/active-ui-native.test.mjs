import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../..');
const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR || join(root, '.dgb-local/active-ui-native'));
const exe = resolve(process.env.CODEGHOST_EXE || join(root, 'release/CodeGhost.exe'));
const baseline = process.argv.includes('--baseline');
const prefix = baseline ? 'B-before' : 'B-after';
const port = 9473;
const workspace = join(evidence, 'ui-workspace');
const storageRoot = join(process.env.LOCALAPPDATA, 'com.codeghost.dev/persistent-kv');
const snapshot = new Map();
mkdirSync(workspace, { recursive: true });
const git = args => {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr);
};
git(['init', '-q']);
writeFileSync(join(workspace, 'README.md'), '# CodeGhost UI acceptance\n');
writeFileSync(join(workspace, 'auth.ts'), 'export const fixture = true;\n');
const running = spawnSync('powershell.exe', ['-NoProfile', '-Command',
  '@(Get-Process CodeGhost -ErrorAction SilentlyContinue).Count'], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
assert.equal(running.status, 0);
assert.equal(running.stdout.trim(), '0', '拒绝接管已有用户进程');
if (existsSync(storageRoot)) {
  for (const entry of readdirSync(storageRoot, { withFileTypes: true })) {
    if (entry.isFile()) {
      snapshot.set(entry.name, readFileSync(join(storageRoot, entry.name)));
    }
  }
}
let app;
let socket;
let sequence = 0;
const pending = new Map();
const results = [];
function send(method, params = {}) {
  return new Promise((resolveRequest, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method} timeout`)); }, 20_000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolveRequest(value); },
      reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
  return result.result.value;
}
async function click(selector) {
  await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw Error('Missing control'); element.click(); })()`);
  await pause(300);
}
async function screenshot(name) {
  const image = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(evidence, `${prefix}-${name}.png`), Buffer.from(image.data, 'base64'));
}
async function launchNative() {
  let occupied = false;
  try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(500) });
    occupied = true;
  } catch {
    occupied = false;
  }
  assert.equal(occupied, false, '验收端口不可接管既有实例');
  app = spawn(exe, [], { cwd: root, stdio: 'ignore', windowsHide: true, env: {
    ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    WEBVIEW2_USER_DATA_FOLDER: join(evidence, `${prefix}-profile`),
  } });
  let target;
  for (let attempt = 0; attempt < 80 && !target; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1_000) });
      const targets = await response.json();
      target = targets.find(item => item.type === 'page' && !item.url.includes('companion=desktop'));
    } catch {
      target = undefined;
    }
    if (!target) { await pause(250); }
  }
  assert.ok(target, '原生 WebView 必须启动');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveSocket, reject) => {
    socket.addEventListener('open', resolveSocket, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    const request = pending.get(reply.id);
    if (request) {
      pending.delete(reply.id);
      if (reply.error) { request.reject(Error(JSON.stringify(reply.error))); }
      else { request.resolve(reply.result); }
    }
  });
  let ready = false;
  for (let attempt = 0; attempt < 80 && !ready; attempt += 1) {
    ready = await evaluate('Boolean(document.querySelector("#chatInput"))');
    if (!ready) { await pause(250); }
  }
  assert.ok(ready);
}

async function stopNative() {
  socket?.close();
  if (app?.pid) {
    spawnSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { windowsHide: true, timeout: 20_000 });
    await pause(1_500);
    app = undefined;
  }
}

try {
  await launchNative();
  console.log(await evaluate('JSON.stringify([...document.querySelectorAll("button[aria-label]")].map(button => button.getAttribute("aria-label")).filter(label => /^(新建项目对话|选择本次会话的项目文件夹|引用项目文件)$/.test(label)))'));
  await click('[aria-label="新建项目对话"]');
  await click('[aria-label="选择本次会话的项目文件夹"]');
  assert.ok(await evaluate('Boolean(document.querySelector("#workspace-path-input"))'));
  await evaluate(`(() => { const input = document.querySelector('#workspace-path-input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(workspace)});
    input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await pause(150);
  await evaluate('document.querySelector(".workspace-path-form").requestSubmit()');
  await pause(2_500);
  const reviewText = await evaluate('document.body.innerText');
  const selected = await evaluate('document.querySelector(".workspace-session").textContent');
  await screenshot('workspace');
  if (!selected.includes('ui-workspace')) {
    console.log(await evaluate('JSON.stringify({input: document.querySelector("#workspace-path-input")?.value, errors: [...document.querySelectorAll(".workspace-path-error, .toast")].map(item => item.textContent), selected: document.querySelector(".workspace-session")?.outerHTML})'));
  }
  assert.match(selected, /ui-workspace/);
  const emptyReview = reviewText.includes('当前会话尚未选择工作区');
  results.push({ name: '草稿已选工作区审查区同步', ok: !emptyReview, selected });
  assert.equal(emptyReview, baseline, '工作区空态必须与预期版本一致');
  await screenshot('workspace');
  if (await evaluate('Boolean(document.querySelector(".composer-add > .cg-tooltip button, .composer-add > button"))')) {
    await click('[aria-label="添加内容"]');
  }
  await click('[aria-label="添加内容"]');
  await click('[aria-label="引用项目文件"]');
  await pause(600);
  const candidates = await evaluate('document.querySelectorAll(".autocomplete-item").length');
  const draft = await evaluate('document.querySelector("#chatInput").value');
  assert.equal(draft, '@');
  results.push({ name: '纯@显示初始候选', ok: candidates > 0, candidates });
  assert.equal(candidates > 0, !baseline);
  await screenshot('reference');
  writeFileSync(join(evidence, `${prefix}.json`), JSON.stringify({ exe, baseline, results }, null, 2));
  console.log(JSON.stringify(results));
  if (process.argv.includes('--code-intelligence')) {
    const { runCodeIntelligenceJourney } = await import('./code-intelligence-desktop.test.mjs');
    await runCodeIntelligenceJourney({ evaluate, click, screenshot, send, workspace, evidence });
  }
  if (process.argv.includes('--provider-complete')) {
    const { runProviderCompleteJourney } = await import('./provider-complete-native.test.mjs');
    await runProviderCompleteJourney({ evaluate, click, screenshot, evidence, stopNative, launchNative });
  }
  if (process.argv.includes('--observability')) {
    const { runProviderObservabilityJourney } = await import('./provider-observability-native.test.mjs');
    await runProviderObservabilityJourney({ evaluate, click, screenshot, evidence, stopNative, launchNative });
  }
  if (process.argv.includes('--commands')) {
    writeFileSync(join(workspace, 'native-check.mjs'), "import { test } from 'node:test'; test('native execution', () => {});\n");
    const commandResult = await evaluate(`(async request => {
      const invoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
      const {ticket} = await invoke('prepare_command', {request});
      try { return await invoke('exec_command', {...request, commandTicket: ticket}); }
      finally { await invoke('discard_command', {ticket}); }
    })({
      cmd: 'node', args: ['--test', 'native-check.mjs'],
      cwd: ${JSON.stringify(workspace)}, workspacePath: ${JSON.stringify(workspace)}, timeoutSecs: 10,
    })`);
    writeFileSync(join(evidence, 'native-command-diagnostic.json'), JSON.stringify(commandResult, null, 2));
    console.log(JSON.stringify(commandResult));
    const normalizedResult = await evaluate(`(async request => {
      const invoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
      const {ticket} = await invoke('prepare_command', {request});
      try { return await invoke('exec_command', {...request, commandTicket: ticket}); }
      finally { await invoke('discard_command', {ticket}); }
    })({
      cmd: 'node', args: ['-e', ${JSON.stringify(`process.chdir(${JSON.stringify(workspace)}); const result = require('node:child_process').spawnSync(process.execPath, ['--test', 'native-check.mjs'], {stdio:'inherit'}); process.exit(result.status ?? 1);`)}],
      cwd: ${JSON.stringify(workspace)}, workspacePath: ${JSON.stringify(workspace)}, timeoutSecs: 10,
    })`);
    writeFileSync(join(evidence, 'native-command-normalized-cwd.json'), JSON.stringify(normalizedResult, null, 2));
    console.log(JSON.stringify(normalizedResult));
  }
  if (process.argv.includes('--live')) {
    const { runLiveJourney } = await import('./native-live-journey.mjs');
    const journey = await runLiveJourney({ evaluate, click, screenshot, send, workspace, evidence });
    if (journey.status === 'implemented') {
      const keys = ['codeghost.sessions', 'codeghost.prefs.v1', 'codeghost.model-routing.v1',
        'codeghost.provider-config.v1', 'codeghost.agent-settings.v1'];
      const before = {};
      for (const key of keys) {
        before[key] = await evaluate(`window.__TAURI_INTERNALS__.invoke('persistent_kv_get', {key:${JSON.stringify(key)}})`);
      }
      assert.ok(JSON.parse(before['codeghost.agent-settings.v1']).mcpServers.some(server =>
        server.id === 'acceptance-disabled' && !server.enabled && !server.autoConnect));
      await stopNative();
      await launchNative();
      for (const key of keys) {
        const restored = await evaluate(`window.__TAURI_INTERNALS__.invoke('persistent_kv_get', {key:${JSON.stringify(key)}})`);
        assert.deepEqual(JSON.parse(restored), JSON.parse(before[key]), `${key} 跨进程重启保持`);
      }
      const rendered = await evaluate('document.body.textContent');
      assert.ok(rendered.includes('第一批真实百炼开发链'));
      await screenshot('restart');
      writeFileSync(join(evidence, 'native-restart.json'), JSON.stringify({ ok: true, keys,
        boundary: '同一真实EXE的两次进程；MCP只检查配置保持，不包含连接或执行。' }, null, 2));
      console.log('PASS 真实EXE跨进程重启：会话、记忆、路由、偏好和非空MCP配置完全相同');
    }
  }
} finally {
  await stopNative();
  if (existsSync(storageRoot)) {
    for (const entry of readdirSync(storageRoot, { withFileTypes: true })) {
      if (entry.isFile() && !snapshot.has(entry.name)) {
        unlinkSync(join(storageRoot, entry.name));
      }
    }
    for (const [name, content] of snapshot) {
      writeFileSync(join(storageRoot, name), content);
    }
    const restored = readdirSync(storageRoot, { withFileTypes: true }).filter(entry => entry.isFile());
    assert.equal(restored.length, snapshot.size, '原有原生存储文件数量必须恢复');
    for (const entry of restored) {
      assert.ok(readFileSync(join(storageRoot, entry.name)).equals(snapshot.get(entry.name)), '原有原生存储必须逐字节恢复');
    }
    writeFileSync(join(evidence, 'original-storage-restored.json'), JSON.stringify({ ok: true, files: restored.length }, null, 2));
  }
}
