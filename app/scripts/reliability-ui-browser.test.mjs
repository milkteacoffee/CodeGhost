import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const app = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(app, process.env.CODEGHOST_RELIABILITY_OUTPUT || '../.dgb-local/reliability-ui-20261126');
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
  server = await createServer({ root: app, configFile: false, envDir: false, cacheDir: resolve(output, 'vite-cache'), logLevel: 'error',
    resolve: { alias: { '@generated/version-history': resolve(app, 'src/data/versionHistory.generated.ts') } },
    optimizeDeps: { entries: [] }, plugins: [react(), {
    name: 'reliability-fixture', configureServer(vite) { vite.middlewares.use(async (req, res, next) => {
      if (req.url !== '/') return next();
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(await vite.transformIndexHtml('/', '<html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/reliability.browser.tsx"></script></html>'));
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
  await waitFor("document.querySelector('.verification-badge.is-valid') && document.querySelector('.draft-recovery-notice')");
  assert.equal(await evaluate("document.querySelector('textarea').value"), '');
  assert.equal(await evaluate("Boolean(document.querySelector('.task-result-details:not([open]) > summary .verification-badge.is-valid'))"), true, '折叠执行记录默认可见验证徽章');
  await evaluate("[...document.querySelectorAll('.draft-recovery-notice button')].find(b => b.textContent === '恢复').click()");
  await waitFor("document.querySelector('textarea').value === '需要保护的历史草稿'");
  checks.push('恢复草稿需要显式点击，默认不覆盖输入');
  await pause(400);
  await call('Page.reload');
  await waitFor("Boolean(document.querySelector('.draft-recovery-notice'))");
  assert.equal(await evaluate("document.querySelector('textarea').value"), '');
  checks.push('重新打开保留历史草稿，不自动发送或填入');
  await evaluate("window.reliability.changeVersion()");
  await waitFor("Boolean(document.querySelector('.verification-badge.is-stale'))");
  assert.equal(await evaluate("document.querySelectorAll('.verification-badge.is-valid').length"), 0);
  await waitFor("document.querySelector('.review-verification-details > summary')?.textContent === '验证已失效 · 代码已变更'");
  assert.equal(await evaluate("document.querySelectorAll('.verification-evidence.passed').length"), 0, '过期徽章不能同时保留绿色通过卡片');
  await evaluate("document.querySelector('.review-verification-details > summary').click()");
  await waitFor("Boolean(document.querySelector('.workspace-version-status'))");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.workspace-version-status code')].map(code => code.textContent)"), ['bbbbbbbbbb', 'aaaaaaaaaa']);
  checks.push('内容变化使可见徽章失效，右栏检查详情可核对当前版本和验证基准');
  await evaluate("document.querySelector('.failure-usage-summary .settings-disclosure-trigger').click()");
  assert.match(await evaluate("document.querySelector('.failure-usage-summary').textContent"), /2 次待对账/);
  checks.push('费用默认为小字，展开可看未知金额说明');
  await evaluate("[...document.querySelectorAll('.draft-recovery-notice button')].find(b => b.textContent === '清空').click()");
  await waitFor("!document.querySelector('.draft-recovery-notice')");
  await evaluate("document.querySelector('textarea').focus()");
  await call('Input.insertText', { text: '正在编辑的新草稿' });
  await pause(400);
  await evaluate("document.querySelector('#session').click()");
  await pause(200);
  await evaluate("document.querySelector('#session').click()");
  await waitFor("Boolean(document.querySelector('.draft-recovery-notice'))");
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('codeghost.composer-drafts.v1')).entries.find(e => e.key === 'work:one').text"), '正在编辑的新草稿');
  checks.push('切换会话不把旧草稿写入新会话，也不丢失未发送文本');
  await evaluate("[...document.querySelectorAll('.draft-recovery-notice button')].find(b => b.textContent === '恢复').click()");
  await waitFor("document.querySelector('textarea').value === '正在编辑的新草稿'");
  await evaluate("document.querySelector('#send').click()");
  await pause(400);
  await call('Page.reload');
  await waitFor("Boolean(document.querySelector('textarea'))");
  assert.equal(await evaluate("Boolean(document.querySelector('.draft-recovery-notice'))"), false);
  checks.push('成功发送后的草稿会清除，不在重开时重复恢复已发送文字');
  await evaluate("document.querySelector('textarea').focus()");
  await call('Input.insertText', { text: '截图用未发送草稿' });
  await pause(400);
  await call('Page.reload');
  await waitFor("Boolean(document.querySelector('.draft-recovery-notice'))");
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
