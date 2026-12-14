import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const app = fileURLToPath(new URL('../', import.meta.url));
const browserExe = process.env.CODEGHOST_BROWSER_EXE;
assert.ok(browserExe && path.isAbsolute(browserExe) && (await lstat(browserExe)).isFile(), '需要已有Chrome路径');
const output = path.join(app, '../.dgb-local/model-brands-20261124/browser');
await mkdir(output, { recursive: true });
const brands = ['OpenAI', 'Claude', 'DeepSeek', 'ZAI', 'Gemini', 'Qwen', 'Kimi', 'Minimax', 'Grok', 'Meta', 'Mistral'];
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom',
  plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { include: ['react', 'react-dom/client', ...brands.map(brand => '@lobehub/icons/es/' + brand + '/components/Mono')] },
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/model-brand-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/model-brand-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body><script type="module" src="/src/__tests__/model-brand.browser.tsx"></script></body></html>'));
  } catch (error) { next(error); }
});
await server.listen();
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const profile = await mkdtemp(path.join(output, 'profile-'));
const chrome = spawn(browserExe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  '--disable-component-update', '--disable-sync', '--hide-scrollbars', 'about:blank'],
{ windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
const report = { status: 'running', scope: '真实React组件与Chrome；独立合成IPC，不接触个人模型、项目或会话', profile, checks: [], errors: [], blocked: [] };
let diagnostic = '', socket, sequence = 0;
const pending = new Map(), listeners = new Map();
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP超时：' + method)); }, 30000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function screenshot(name) {
  await evaluate(`Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})))`);
  const clip = await evaluate('({x:scrollX,y:scrollY,width:innerWidth,height:innerHeight,scale:1})');
  const result = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
  await writeFile(path.join(output, name + '.png'), Buffer.from(result.data, 'base64'));
}
try {
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome启动超时')), 20000);
    chrome.once('error', reject);
    chrome.stderr.on('data', chunk => {
      diagnostic += chunk.toString(); const match = diagnostic.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
  });
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(5000) })).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = message => {
    const value = JSON.parse(message.data);
    if (pending.has(value.id)) {
      const item = pending.get(value.id); pending.delete(value.id); clearTimeout(item.timer);
      if (value.error) item.reject(new Error(JSON.stringify(value.error))); else item.resolve(value.result);
    } else { for (const listener of listeners.get(value.method) ?? []) listener(value.params); }
    if (value.method === 'Runtime.exceptionThrown') report.errors.push(value.params.exceptionDetails);
  };
  listeners.set('Fetch.requestPaused', [event => {
    const allowed = new URL(event.request.url).origin === origin;
    if (!allowed) report.blocked.push(event.request.url);
    command(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed
      ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' })
      .catch(error => report.errors.push(String(error)));
  }]);
  await command('Page.enable'); await command('Runtime.enable'); await command('Page.bringToFront');
  await command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await command('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
  for (const viewport of [{ name: 'wide-dark', width: 1600, height: 1000, zoom: 1, theme: 'dark' },
    { name: 'compact-light', width: 1280, height: 1000, zoom: 1, theme: 'light' },
    { name: 'wide-125', width: 1600, height: 1000, zoom: 1.25, theme: 'dark' }]) {
    await command('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    await command('Page.navigate', { url: origin + '/model-brand-preview' });
    await evaluate(`new Promise((resolve,reject)=>{const deadline=Date.now()+20000;function check(){if(window.modelBrandFixture?.ready){resolve(true);return}if(Date.now()>deadline){reject(new Error('合成界面未就绪'));return}setTimeout(check,30)}check()})`);
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.modelBrandFixture.themeChange('${viewport.theme}');new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    await evaluate('window.modelBrandFixture.run()');
    const layout = await evaluate(`({checks:window.modelBrandFixture.checks,
      overflow:document.documentElement.scrollWidth>innerWidth+1,
      icons:[...document.querySelectorAll('.mm-model-choice .model-brand-icon')].every(icon=>icon.querySelector('svg')||icon.textContent.trim()),
      rows:document.querySelectorAll('.mm-model-choice').length,
      clipped:[...document.querySelectorAll('.mm-model-choice')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.querySelector('.mm-model-name')?.textContent),
      unexpected:window.modelBrandFixture.unexpected})`);
    assert.equal(layout.overflow, false); assert.equal(layout.icons, true); assert.equal(layout.rows, 11);
    assert.equal(await evaluate(`Boolean([...document.querySelectorAll('.mm-model-name')].find(el=>el.textContent==='deepseek-chat'))`), false);
    assert.deepEqual(layout.clipped, []); assert.deepEqual(layout.unexpected, []); assert.equal(layout.checks.length, 5);
    await evaluate(`document.querySelector('.mm-model-selection').scrollIntoView({block:'center',behavior:'instant'})`);
    await screenshot(viewport.name + '-settings');
    await evaluate('window.modelBrandFixture.picker();new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await evaluate(`new Promise((resolve,reject)=>{const end=Date.now()+12000;function ready(){if(document.querySelector('.mp-col-models [data-model-brand="zai"]'))return resolve(true);if(Date.now()>end)return reject(new Error('面板未载入'));setTimeout(ready,25)}ready()})`);
    await screenshot(viewport.name + '-picker');
    report.checks.push({ viewport, ...layout });
  }
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1;
  if (socket?.readyState === WebSocket.OPEN) {
    await writeFile(path.join(output, 'failed-state.txt'), String(await evaluate('document.body.innerText').catch(() => 'unavailable')));
    await screenshot('failed').catch(() => {});
  }
} finally {
  if (socket?.readyState === WebSocket.OPEN) { await command('Browser.close').catch(() => {}); socket.close(); }
  else chrome.kill();
  await server.close();
  await writeFile(path.join(output, 'chrome.log'), diagnostic);
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
