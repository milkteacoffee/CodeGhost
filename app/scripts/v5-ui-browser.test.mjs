import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const app = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.env.CODEGHOST_V5_UI_OUTPUT || resolve(app, '../.dgb-local/v5-ui-20261126'));
const executable = process.env.CODEGHOST_BROWSER_EXE;
assert(executable, '显式指定已有浏览器，不下载浏览器或读取个人配置');
await mkdir(output, { recursive: true });
const profile = resolve(output, `profile-${Date.now()}`);
await mkdir(profile);
let server, browser, socket;
const failures = [];
const pause = ms => new Promise(done => setTimeout(done, ms));
const checks = [];
try {
  server = await createServer({ root: app, configFile: false, envDir: false, logLevel: 'error',
    resolve: { dedupe:['react','react-dom'], alias: { '@generated/version-history': resolve(app, 'src/data/versionHistory.generated.ts') } },
    cacheDir:resolve(output,'vite-cache'), optimizeDeps: { entries: [], include:['react','react-dom/client','@radix-ui/react-switch'],force:true }, plugins: [tailwindcss(), react(), {
    name: 'reliability-fixture', configureServer(vite) { vite.middlewares.use(async (req, res, next) => {
      if (req.url !== '/') return next();
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(await vite.transformIndexHtml('/', '<html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/v5.browser.tsx"></script></html>'));
    }); },
  }], server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1440,1000', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let port;
  for (let i = 0; i < 80 && !port; i++) {
    try { port = Number((await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch {}
    if (!port) await pause(100);
  }
  assert(port, '隔离浏览器应启动');
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, reject) => { socket.onopen = done; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const data = JSON.parse(event.data);
    if (data.id && pending.has(data.id)) {
      const { done, reject, timer } = pending.get(data.id); pending.delete(data.id); clearTimeout(timer);
      if (data.error) reject(new Error(JSON.stringify(data.error))); else done(data.result);
    }
    if (data.method === 'Runtime.exceptionThrown') failures.push(data.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((done, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(id, { done, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const value = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.text);
    return value.result.value;
  };
  const waitFor = async expression => {
    for (let i = 0; i < 100; i++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(100); }
    throw new Error(`UI condition failed: ${expression}`);
  };
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: origin });

  await waitFor("Boolean(document.querySelector('#export'))");
  await waitFor("document.body.textContent.includes('检查已关联')");
  assert.match(await evaluate("document.querySelector('.file-verification-valid').title"), /已批准的计划.*代码 a{12}.*环境 c{12}/);
  assert.equal(await evaluate("document.querySelectorAll('.file-verification-unknown').length"),1);
  // 连接限制的真实设置入口与主输入区去重，由model-settings场景独立验证。
  checks.push('逐文件验证保留已关联与未归属状态');
  await evaluate("document.querySelector('#export').click()");
  await waitFor("Boolean(document.querySelector('.handoff-panel'))");
  await evaluate("document.querySelector('.handoff-fields textarea').focus()");
  await call('Input.insertText',{text:'升级需求'});
  await evaluate("[...document.querySelectorAll('.handoff-fields label')].find(x=>x.textContent.startsWith('需要附指纹')).querySelector('textarea').focus()");
  await call('Input.insertText',{text:'src/main.ts'});
  await evaluate("[...document.querySelectorAll('.handoff-panel button')].find(b=>b.textContent==='导出续办包').click()");
  await waitFor("window.v5.exports.length===1");
  const exported=await evaluate('window.v5.exports[0].content');
  assert.ok(exported.includes('src/main.ts'));assert.ok(!exported.includes('PRIVATE_TRANSCRIPT_MUST_NOT_EXPORT'));
  checks.push('续办包只输出审阅字段与指纹，不输出完整私有会话');
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await waitFor("!document.querySelector('.handoff-panel')");
  await evaluate("document.querySelector('#import').click()");
  await waitFor("Boolean(document.querySelector('.handoff-panel'))");
  assert.equal(await evaluate("document.querySelector('textarea[aria-label=现有草稿]').value"),'原草稿');
  await evaluate("[...document.querySelectorAll('.handoff-panel button')].find(b=>b.textContent==='与当前项目核对指纹').click()");
  await waitFor("document.querySelector('.handoff-panel').textContent.includes('一致（仍需复验）')");
  await evaluate("[...document.querySelectorAll('.handoff-panel button')].find(b=>b.textContent==='写入新草稿').click()");
  await waitFor("!document.querySelector('.handoff-panel')");
  assert.ok((await evaluate("document.querySelector('textarea').value")).includes('不包含审批或有效验证'));
  checks.push('导入先审阅与核对，主动写入草稿，不自动发送或执行');
  await evaluate("window.v5.changeVersion()");
  await waitFor("document.body.textContent.includes('需复验')");
  await waitFor("document.querySelector('.file-verification-stale')?.title.includes('文件或依赖变更记录已变化')");
  await evaluate("document.querySelector('.usage-request-audit summary').click()");
  assert.ok((await evaluate("document.querySelector('.usage-request-audit').textContent")).includes('provider-claimed'));
  await evaluate("document.querySelector('button[aria-label=MCP无状态模式]').click()");
  await waitFor("Boolean(document.querySelector('button[aria-label=MCP任务扩展]'))");
  checks.push('外部变化使逐文件关联过期，对账保留实际/报告模型，MCP扩展按需出现');
  await evaluate("document.querySelector('#export').click()");
  await waitFor("Boolean(document.querySelector('.handoff-panel'))");
  for (const width of [1280, 1920]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    for (const theme of ['dark', 'light']) {
      await evaluate(`document.querySelector('#app').setAttribute('data-theme', '${theme}')`);
      const channels = await evaluate("getComputedStyle(document.querySelector('#app')).backgroundColor.match(/\\d+/g).slice(0, 3).map(Number)");
      assert(theme === 'light' ? channels.every(value => value > 200) : channels.every(value => value < 60), '主题检查必须使用实际画布令牌，不能只切换前景色');
      assert.equal(await evaluate('document.documentElement.scrollWidth > window.innerWidth'), false);
      const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(resolve(output, `${theme}-${width}.png`), Buffer.from(shot.data, 'base64'));
    }
  }
  checks.push('1280/1920桌面尺寸、深浅主题无水平溢出，保存四张截图');
  assert.deepEqual(failures, []);
  await writeFile(resolve(output, 'result.json'), JSON.stringify({ passed: true, checks, boundary: '真实React组件与Chrome；IPC、目录版本和用量为显式合成夹具，非真实桌面/供应商验收' }, null, 2));
  console.log(JSON.stringify({ passed: true, checks, output }, null, 2));
} finally {
  socket?.close();
  if (browser?.pid) spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await server?.close();
}
