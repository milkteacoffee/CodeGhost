import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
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
const output = path.join(app, '../.dgb-local/ui-v0040-20261125/browser');
await mkdir(output, { recursive: true });
const brands = ['OpenAI', 'Claude', 'DeepSeek', 'ZAI', 'Gemini', 'Qwen', 'Kimi', 'Minimax', 'Grok', 'Meta', 'Mistral'];
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom',
  plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { include: ['react', 'react-dom/client', ...brands.map(brand => '@lobehub/icons/es/' + brand + '/components/Mono')] },
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/ui-v0040-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/ui-v0040-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body><script type="module" src="/src/__tests__/ui-v0040.browser.tsx"></script></body></html>'));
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
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP超时：' + method + ' ' + String(params.expression ?? '').slice(0,140))); }, 30000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function screenshot(name) {
  await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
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

  await command('Page.addScriptToEvaluateOnNewDocument', { source: '(' + interactionBackendFixture.toString() + ')();' + `
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args={}) => {
      if (command === 'discover_project_check_report') return {checks:[],unavailable:[]};
      if (command === 'discover_local_components') return {workspacePath:args.workspacePath,checkedDirectories:3,omittedDirectories:0,warnings:['合成识别提示：版本与SDK将在实际使用时验证'],components:[
        {id:'node',name:'Node.js',kind:'runtime',command:'node',args:[],extensions:[],source:'bundled'},
        {id:'npm',name:'npm',kind:'runtime',command:'npm',args:[],extensions:[],source:'bundled'},
        {id:'pnpm',name:'pnpm',kind:'runtime',command:'pnpm',args:[],extensions:[],source:'local'},
        {id:'java',name:'Java',kind:'runtime',command:'java',args:[],extensions:[],source:'local'},
        {id:'python',name:'Python',kind:'runtime',command:null,args:[],extensions:[],source:null},
        {id:'git',name:'Git',kind:'runtime',command:'git',args:[],extensions:[],source:'local'}]};
      if (command === 'model_trace_status') return {mode:'off',retentionDays:30,directory:'D:/fixture/log',fileCount:0,totalBytes:0,maxTotalBytes:33554432,maxFiles:128};
      if (command === 'lsp_disconnect_all') return null;
      if (command === 'search_workspace_files' || command === 'search_files' || command === 'search_symbols') return [];
      return original(command,args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  ` });
  for (const viewport of [{ name: 'wide-dark', width: 1600, height: 1000, zoom: 1, theme: 'dark' },
    { name: 'compact-light', width: 1280, height: 900, zoom: 1, theme: 'light' },
    { name: 'wide-125', width: 1600, height: 1000, zoom: 1.25, theme: 'dark' }]) {
    await command('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    const loaded = new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('页面加载超时')),30000);listeners.set('Page.loadEventFired',[()=>{clearTimeout(timer);resolve(true)}])});
    await command('Page.navigate', { url: origin + '/ui-v0040-preview' });
    await loaded;
    const readyUntil=Date.now()+20000;while(!await evaluate('Boolean(window.visualV0040?.ready)')){if(Date.now()>readyUntil)throw Error('界面未就绪');await new Promise(resolve=>setTimeout(resolve,40));}
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.visualV0040.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}'}});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    const messages = await evaluate(`({user:getComputedStyle(document.querySelector('.msg-user .bubble')).backgroundColor,border:getComputedStyle(document.querySelector('.msg-user .bubble')).borderTopWidth,assistant:getComputedStyle(document.querySelector('.msg-agent')).backgroundColor,avatar:document.querySelector('.assistant-turn-heading img').checkVisibility(),userLabel:!!document.querySelector('.message-role'),nav:document.querySelectorAll('.skills-navigation-entry').length})`);
    assert.notEqual(messages.user,'rgba(0, 0, 0, 0)');assert.equal(messages.assistant,'rgba(0, 0, 0, 0)');assert.equal(messages.border,'0px');assert.equal(messages.avatar,true);assert.equal(messages.userLabel,false);assert.equal(messages.nav,1);
    await screenshot(viewport.name+'-messages');
    await evaluate(`document.querySelector('.skills-navigation-entry').click();new Promise(r=>setTimeout(r,350))`);
    await evaluate(`new Promise((resolve,reject)=>{let n=0;const p=()=>{if(document.querySelector('.skills-workspace'))return resolve(true);if(++n>150)return reject(Error('技能工作区未打开'));setTimeout(p,40)};p()})`);
    const skills = await evaluate(`(()=>{const root=document.querySelector('.skills-workspace'),body=root.querySelector('.skills-workspace-body'),left=root.querySelector('.skills-catalog');return{dialog:root.getAttribute('aria-modal'),cards:root.querySelectorAll('.skills-card').length,ratio:left.getBoundingClientRect().width/body.getBoundingClientRect().width,border:getComputedStyle(root.querySelector('.skills-card')).borderTopWidth,shadow:getComputedStyle(root.querySelector('.skills-card')).boxShadow,overflow:root.scrollWidth>root.clientWidth+1}})()`);
    assert.equal(skills.dialog,'true');assert.ok(skills.cards>3);assert.ok(skills.ratio>.58&&skills.ratio<.62);assert.equal(skills.border,'0px');assert.notEqual(skills.shadow,'none');assert.equal(skills.overflow,false);
    await screenshot(viewport.name+'-skills');
    await evaluate(`document.querySelector('.skills-card').click();new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    assert.ok(await evaluate(`!!document.querySelector('.skill-document h1')`));
    await screenshot(viewport.name+'-skill-details');
    await evaluate(`[...document.querySelectorAll('.skills-card')].find(el=>el.textContent.includes('合成文档整理')).click();new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    assert.ok(await evaluate(`!!document.querySelector('textarea[aria-label="Skill 指令"]')`));
    await evaluate(`(()=>{const input=document.querySelector('input[aria-label="Skill 描述"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'经过浏览器验证的描述');input.dispatchEvent(new Event('input',{bubbles:true}))})();new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    assert.equal(await evaluate(`window.visualV0040.settings().userSkills[0].description`),'经过浏览器验证的描述');
    await evaluate(`[...document.querySelectorAll('.skills-card')].find(el=>el.textContent.includes('合成 MCP 服务')).click();new Promise(r=>setTimeout(r,80))`);
    const mcp = await evaluate(`({url:!!document.querySelector('input[aria-label="服务 URL"]'),headers:!!document.querySelector('textarea[aria-label="MCP 请求头"]'),connections:window.__interactionBackend.calls.filter(name=>/mcp_connect|mcp_start/.test(name)).length})`);
    assert.equal(mcp.url,true);assert.equal(mcp.headers,true);assert.equal(mcp.connections,0);
    await screenshot(viewport.name+'-mcp');
    await evaluate(`document.querySelector('[aria-label="关闭 Agent 技能"]').click();window.visualV0040.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'models'}});new Promise(r=>setTimeout(r,300))`);
    await evaluate(`new Promise((resolve,reject)=>{let n=0;const p=()=>{if(document.querySelector('.settings-models .mm-actions'))return resolve(true);if(++n>150)return reject(Error('模型设置未打开'));setTimeout(p,40)};p()})`);
    await evaluate(`document.querySelector('.mm-provider-selector > summary').click();[...document.querySelectorAll('.mm-item')].find(el=>el.textContent.includes('OpenAI')).click();new Promise(r=>setTimeout(r,100))`);
    assert.equal(await evaluate("document.querySelectorAll('.mm-model-choice').length"),40);
    const actions = await evaluate(`(()=>{const a=document.querySelector('.settings-models .mm-actions'),list=document.querySelector('.mm-model-selection');a.scrollIntoView({block:'end'});const r=a.getBoundingClientRect(),l=list?.getBoundingClientRect();return{position:getComputedStyle(a).position,overlap:l?Math.max(r.top,l.top)<Math.min(r.bottom,l.bottom):false,visible:r.bottom<=innerHeight+1}})()`);
    assert.equal(actions.position,'static');assert.equal(actions.overlap,false);assert.equal(actions.visible,true);
    await screenshot(viewport.name+'-model-save');
    await evaluate(`window.visualV0040.dispatch({type:'SET',payload:{modalSettings:false}});window.visualV0040.failStorage()`);
    assert.ok(await evaluate(`document.querySelector('.persistence-status')?.textContent.includes('磁盘空间不足')`));
    await screenshot(viewport.name+'-storage');
    report.checks.push({viewport,messages,skills,mcp,actions});
  }
  assert.deepEqual(report.errors,[]);report.status='passed';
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
