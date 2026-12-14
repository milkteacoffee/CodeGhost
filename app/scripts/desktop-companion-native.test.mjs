import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../../', import.meta.url));
const output = fileURLToPath(new URL('../../../outputs/', import.meta.url));
const profile = fileURLToPath(new URL('../../.dgb-local/pet-native-profile', import.meta.url));
mkdirSync(output, { recursive: true });
mkdirSync(profile, { recursive: true });
const results = [];
const sockets = [];
const child = spawn(process.env.CODEGHOST_ACCEPTANCE_EXE || `${root}/app/src-tauri/target/release/codeghost.exe`, [], {
  cwd: root, env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9337' }, stdio: 'ignore',
});
let exited = false;
child.on('exit', (code, signal) => { exited = true; console.log('EXE exit', code, signal); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function targets() {
  const r = await fetch('http://127.0.0.1:9337/json/list', { signal: AbortSignal.timeout(2000) });
  return r.json();
}
async function until(fn, label, ms = 30000) {
  const deadline = Date.now() + ms;
  let error;
  while (Date.now() < deadline) {
    try { const result = await fn(); if (result) return result; } catch (e) { error = e; }
    if (exited) throw new Error('EXE exited before ' + label);
    await pause(400);
  }
  throw new Error(label + ': ' + (error?.message || 'timeout'));
}
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(socket);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let seq = 0;
  const pending = new Map();
  socket.addEventListener('message', event => { const value = JSON.parse(event.data); if (value.id) { const p = pending.get(value.id); pending.delete(value.id); if (value.error) p?.reject(new Error(JSON.stringify(value.error))); else p?.resolve(value.result); } });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, 15000); pending.set(id, { resolve: x => { clearTimeout(timer); resolve(x); }, reject: x => { clearTimeout(timer); reject(x); } }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
  return { send, evaluate };
}
function check(name, ok, detail) { results.push({ name, ok: Boolean(ok), detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail ?? ''); assert.ok(ok, name); }
let main;
try {
  console.log('Native acceptance PID', child.pid);
  const target = await until(async () => (await targets()).find(x => x.type === 'page' && !x.url.includes('companion=desktop')), 'main CDP target');
  main = await connect(target);
  await until(() => main.evaluate('Boolean(document.querySelector("#chatInput"))'), 'main UI');
  check('真实EXE主工作台启动', await main.evaluate('Boolean(window.__TAURI_INTERNALS__ && document.querySelector("#chatInput"))'));
  check('真实窗口精灵无背景', await main.evaluate('getComputedStyle(document.querySelector(".coding-companion")).backgroundColor === "rgba(0, 0, 0, 0)"'));
  const menuSelector = JSON.stringify('[aria-label="精灵操作菜单"]');
  const desktopSelector = JSON.stringify('[aria-label="放到桌面"]');
  await main.evaluate(`document.querySelector(${menuSelector}).click()`);
  await until(() => main.evaluate(`Boolean(document.querySelector(${desktopSelector}))`), 'desktop button');
  await main.evaluate(`document.querySelector(${desktopSelector}).click()`);
  const petTarget = await until(async () => (await targets()).find(x => x.url.includes('companion=desktop')), 'pet CDP target');
  const pet = await connect(petTarget);
  await until(() => pet.evaluate('Boolean(document.querySelector(".desktop-pet"))'), 'pet UI');
  check('独立精灵页面未加载工作台', await pet.evaluate('Boolean(document.querySelector(".desktop-pet")) && !document.querySelector("#chatInput")'));
  check('精灵窗口页面背景完全透明', await pet.evaluate('[document.documentElement,document.body,document.querySelector("#root"),document.querySelector(".desktop-pet")].every(e=>getComputedStyle(e).backgroundColor === "rgba(0, 0, 0, 0)")'));
  check('禁止精灵访问系统凭据', await pet.evaluate('(async()=>{try{await window.__TAURI_INTERNALS__.invoke("get_api_key",{providerId:"native-test-nonexistent"});return false}catch(e){return String(e).includes("桌面精灵只能")}})()'));
  check('禁止精灵创建其他窗口', await pet.evaluate('(async()=>{try{await window.__TAURI_INTERNALS__.invoke("desktop_companion_action",{action:"open"});return false}catch(e){return true}})()'));
  await pet.evaluate('document.querySelector(".desktop-pet-menu-toggle").click()');
  await until(() => pet.evaluate('document.querySelector(".desktop-pet-bubble")?.textContent.includes("等待主窗口同步") === false'), 'state synchronization');
  check('主工作台状态同步到桌面精灵', true);
  await pet.evaluate('document.querySelector(".desktop-pet-menu-toggle").click();document.activeElement?.blur()');
  if (process.env.CODEGHOST_NATIVE_PYTHON) {
    const native = spawnSync(process.env.CODEGHOST_NATIVE_PYTHON, [fileURLToPath(new URL('./desktop-companion-window.py', import.meta.url)), String(child.pid)], { encoding: 'utf8', timeout: 15000 });
    check('系统窗口无标题栏、置顶和真实鼠标拖动', native.status === 0, native.stdout || native.stderr);
  }
  const capture = await pet.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(`${output}/CodeGhost-desktop-pet.png`, Buffer.from(capture.data, 'base64'));
  const mainCapture = await main.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(`${output}/CodeGhost-native-workbench.png`, Buffer.from(mainCapture.data, 'base64'));
  await main.evaluate('localStorage.setItem("codeghost.native.pet-probe","pet-acceptance")');
  await pause(2200);
  const persisted = await main.evaluate('localStorage.getItem("codeghost.native.pet-probe")==="pet-acceptance"');
  results.push({ name: 'WebView延时存储探针', ok: persisted, detail: persisted ? '仅验证当前运行，尚未跨重启' : '延时数据丢失，正式发布仍阻塞' });
  if (!persisted) { process.exitCode = 1; console.error('BLOCKED: WebView延时存储丢失，不允许发布'); }
  await main.evaluate('localStorage.removeItem("codeghost.native.pet-probe")');
  await pet.evaluate('window.__TAURI_INTERNALS__.invoke("desktop_companion_action",{action:"return"})').catch(() => {});
  await until(async () => !(await targets()).some(x => x.url.includes('companion=desktop')), 'return closed pet');
  check('返回工作台关闭桌面精灵', true);
} catch (error) {
  results.push({ name: '原生验收异常', ok: false, detail: String(error) });
  console.error(error);
  process.exitCode = 1;
} finally {
  if (main) await main.evaluate('window.__TAURI_INTERNALS__.invoke("plugin:window|close",{label:"main"})').catch(() => {});
  for (const socket of sockets) socket.close();
  if (!exited) { await Promise.race([new Promise(resolve => child.once('exit', resolve)), pause(2500)]); }
  if (!exited) child.kill();
  writeFileSync(`${output}/CodeGhost-native-acceptance.json`, JSON.stringify({ testedAt: new Date().toISOString(), results }, null, 2));
}
