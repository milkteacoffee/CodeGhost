// 跨重启存储验收：同一 EXE 启动两次，验证 localStorage 与真实会话数据在进程退出后仍然存在。
// 只使用真实 EXE 与真实 WebView2 落盘，不模拟存储层。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = fileURLToPath(new URL('../../../outputs/', import.meta.url));
const exe = process.env.CODEGHOST_ACCEPTANCE_EXE || `${root}/app/src-tauri/target/release/codeghost.exe`;
const port = Number(process.env.CODEGHOST_STORAGE_PORT || 9351);
const profileLock = `${process.env.LOCALAPPDATA}/com.codeghost.dev/EBWebView/lockfile`;
const results = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail ?? ''); if (!ok) throw Error(name); }
async function waitForIdleProfile() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (!existsSync(profileLock)) return;
    await pause(250);
  }
  throw Error('WebView2 用户目录仍被占用，拒绝在锁未释放时验收存储');
}

/** 启动真实 EXE 并连接主窗口；返回可求值句柄与关闭函数。 */
async function launch(label) {
  await waitForIdleProfile().catch(() => {});
  let occupied = false;
  try { await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(800) }); occupied = true; } catch { /* 端口空闲 */ }
  if (occupied) throw Error('验收端口已占用，拒绝连接其他实例');
  const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` };
  // 自定义用户目录会让 WebView2 不创建 Local Storage，键只活在内存里；验收必须走默认配置。
  delete env.WEBVIEW2_USER_DATA_FOLDER;
  const app = spawn(exe, [], { cwd: root, env, stdio: 'ignore' });
  let exited = false;
  app.on('exit', () => { exited = true; });
  app.on('error', () => { exited = true; });
  const deadline = Date.now() + 40000;
  let target;
  while (Date.now() < deadline && !target) {
    if (exited) throw Error(`${label}: EXE 提前退出`);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
      target = list.find(item => item.type === 'page' && !item.url.includes('companion=desktop'));
    } catch { /* 等待调试端口 */ }
    if (!target) await pause(250);
  }
  if (!target) throw Error(`${label}: 未取得主窗口调试目标`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const pending = new Map();
  let seq = 0;
  socket.addEventListener('message', event => {
    const value = JSON.parse(event.data);
    const entry = pending.get(value.id);
    if (!entry) return;
    pending.delete(value.id);
    value.error ? entry.reject(Error(JSON.stringify(value.error))) : entry.resolve(value.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method} 超时`)); }, 15000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const ready = Date.now() + 30000;
  let mounted = false;
  while (Date.now() < ready && !mounted) {
    try { mounted = await evaluate('Boolean(window.__TAURI_INTERNALS__ && document.querySelector("#chatInput"))'); } catch { /* 等待界面挂载 */ }
    if (!mounted) await pause(250);
  }
  if (!mounted) throw Error(`${label}: 主界面未挂载`);
  const close = async () => {
    await evaluate('window.__codeghostFlushPersistentKv && window.__codeghostFlushPersistentKv()').catch(() => {});
    await evaluate('window.__TAURI_INTERNALS__.invoke("plugin:window|close",{label:"main"})').catch(() => {});
    for (const entry of pending.values()) entry.reject(Error('会话结束'));
    pending.clear();
    socket.close();
    if (!exited) { await Promise.race([new Promise(resolve => app.once('exit', resolve)), pause(3000)]); }
    if (!exited) app.kill();
    await pause(1500); // 等待 WebView2 刷写 leveldb 并释放用户目录
    await waitForIdleProfile().catch(() => {});
  };
  await send('Page.enable').catch(() => {});
  await send('DOMStorage.enable').catch(() => {});
  const storageEvents = [];
  socket.addEventListener('message', event => {
    const value = JSON.parse(event.data);
    if (value.method && /DOMStorage|Page\.frame|Runtime\.executionContextsCleared/.test(value.method)) {
      storageEvents.push({ t: Date.now(), type: value.method, params: value.params });
    }
  });
  return { evaluate, close, storageEvents };
}

const probe = `codeghost.acceptance.restart.${randomUUID()}`;
try {
  mkdirSync(output, { recursive: true });
  const first = await launch('首次启动');
  try {
    await first.evaluate(`
      window.__probeMarker='alive';
      window.__storageTrace=[];
      const proto=Storage.prototype;
      for (const name of ['setItem','removeItem','clear']) {
        const orig=proto[name];
        proto[name]=function(){
          window.__storageTrace.push({name,args:[...arguments].map(String),stack:String(new Error().stack||'')});
          return orig.apply(this, arguments);
        };
      }
    `);
    const immediate = await first.evaluate(`(localStorage.setItem(${JSON.stringify(probe)},'persisted'), localStorage.getItem(${JSON.stringify(probe)}))`);
    check('同一次运行内立即读取', immediate === 'persisted', immediate);
    await pause(2500);
    const delayed = await first.evaluate(`({
      value: localStorage.getItem(${JSON.stringify(probe)}),
      length: localStorage.length,
      keys: Object.keys(localStorage),
      marker: window.__probeMarker || 'LOST',
      href: location.href,
      nav: performance.getEntriesByType('navigation').length,
      trace: window.__storageTrace || [],
    })`);
    delayed.events = first.storageEvents.slice(-20);
    check('同一次运行内延时读取', delayed.value === 'persisted' && delayed.marker === 'alive', delayed);
    // 真实业务数据走应用同一 localStorage 键；新建对话只清草稿，不会落盘。
    const sessionPayload = JSON.stringify({ work: [{ id: 'acceptance-session', title: '存储验收', model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '', messages: [], files: [], chips: [] }] });
    const sessionsWritten = await first.evaluate(`(localStorage.setItem('codeghost.sessions', ${JSON.stringify(sessionPayload)}), localStorage.getItem('codeghost.sessions'))`);
    check('真实会话数据已写入', sessionsWritten === sessionPayload, sessionsWritten ? String(sessionsWritten).slice(0, 80) : sessionsWritten);
    await first.evaluate('window.__codeghostFlushPersistentKv && window.__codeghostFlushPersistentKv()');
    const nativeProbe = await first.evaluate(`window.__TAURI_INTERNALS__.invoke('persistent_kv_get',{key:${JSON.stringify(probe)}})`);
    check('原生文件已写入探针', nativeProbe === 'persisted', nativeProbe);
    const nativeSessions = await first.evaluate("window.__TAURI_INTERNALS__.invoke('persistent_kv_get',{key:'codeghost.sessions'})");
    check('原生文件已写入会话', Boolean(nativeSessions), nativeSessions ? String(nativeSessions).slice(0, 80) : nativeSessions);
  } finally { await first.close(); }

  const second = await launch('重启后');
  try {
    check('跨重启保留探针', await second.evaluate(`localStorage.getItem(${JSON.stringify(probe)})==='persisted'`));
    check('跨重启保留真实会话数据', await second.evaluate('Boolean(localStorage.getItem("codeghost.sessions"))'));
    check('跨重启原生文件保留探针', await second.evaluate(`window.__TAURI_INTERNALS__.invoke('persistent_kv_get',{key:${JSON.stringify(probe)}}).then(value=>value==='persisted')`));
    await second.evaluate(`localStorage.removeItem(${JSON.stringify(probe)})`);
    await second.evaluate('window.__codeghostFlushPersistentKv && window.__codeghostFlushPersistentKv()');
  } finally { await second.close(); }
  console.log('PASS 跨重启存储验收：探针与真实会话数据经原生文件在 EXE 退出后仍然保留。');
} catch (error) {
  results.push({ name: '跨重启存储验收异常', ok: false, detail: String(error) });
  console.error(error);
  process.exitCode = 1;
} finally {
  writeFileSync(`${output}/CodeGhost-storage-restart-acceptance.json`, JSON.stringify({
    testedAt: new Date().toISOString(), exe,
    sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), results,
    boundary: '仅验证本机 WebView2 落盘与跨进程重启；不含 Provider、模型任务链或多机环境验收。',
  }, null, 2));
}
