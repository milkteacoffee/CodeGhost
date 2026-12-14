import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { checkWorkbenchReadability } from './workbench-readability-browser-checks.mjs';
import { checkSidebarFlow } from './sidebar-flow-browser-checks.mjs';
import { checkLandingLayout } from './landing-layout-browser-checks.mjs';
import { checkUnifiedConversations } from './unified-conversations-browser-checks.mjs';
import { checkModelSettingsEntry } from './model-settings-entry-browser-checks.mjs';
import { checkWorkspaceSelection } from './workspace-selection-browser-checks.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const browserExe = process.env.CODEGHOST_BROWSER_EXE;
assert.ok(browserExe && path.isAbsolute(browserExe) && (await lstat(browserExe)).isFile(), '需要已有Chrome路径');
const readabilityMode = process.env.CODEGHOST_COMPOSER_SCENARIO === 'readability';
const sidebarFlowMode = process.env.CODEGHOST_COMPOSER_SCENARIO === 'sidebar-flow';
const landingMode = process.env.CODEGHOST_COMPOSER_SCENARIO === 'landing';
const unifiedMode = process.env.CODEGHOST_COMPOSER_SCENARIO === 'unified';
const modelSettingsMode = process.env.CODEGHOST_COMPOSER_SCENARIO === 'model-settings';
const workspaceMode = process.env.CODEGHOST_COMPOSER_SCENARIO === 'workspace-selection';
const fixtureName = modelSettingsMode ? 'model-settings-entry' : workspaceMode || readabilityMode || sidebarFlowMode || landingMode || unifiedMode ? 'workbench-readability' : 'composer-noise';
const output = path.resolve(process.env.CODEGHOST_COMPOSER_OUTPUT || path.join(app, '../.dgb-local/composer-noise-20261125/browser'));
await mkdir(output, { recursive: true });
const brands = ['OpenAI', 'Claude', 'DeepSeek', 'ZAI', 'Gemini', 'Qwen', 'Kimi', 'Minimax', 'Grok', 'Meta', 'Mistral'];
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom',
  plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { include: ['react', 'react-dom/client', ...brands.map(brand => '@lobehub/icons/es/' + brand + '/components/Mono')] },
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/composer-noise-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/composer-noise-preview', `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body><script type="module" src="/src/__tests__/${fixtureName}.browser.tsx"></script></body></html>`));
  } catch (error) { next(error); }
});
await server.listen();
// 先完成隔离开发夹具的转换，避免把冷缓存编译瀑布误判为产品页面加载失败。
const warmupStarted = Date.now();
let warmupTimer;
try {
  await Promise.race([
    (async () => {
      await server.warmupRequest(`/src/__tests__/${fixtureName}.browser.tsx`);
      await server.waitForRequestsIdle();
    })(),
    new Promise((_, reject) => { warmupTimer = setTimeout(() => reject(Error('隔离夹具预热超时')), 60000); }),
  ]);
} catch (error) {
  await server.close();
  throw error;
} finally {
  clearTimeout(warmupTimer);
}
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const profile = await mkdtemp(path.join(output, 'profile-'));
const chrome = spawn(browserExe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  '--disable-component-update', '--disable-sync', '--hide-scrollbars', 'about:blank'],
{ windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
const report = { status: 'running', scope: '真实React组件与Chrome；独立合成IPC，不接触个人模型、项目或会话', profile, warmupMs: Date.now() - warmupStarted, checks: [], errors: [], blocked: [] };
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
  // 只截取当前桌面视口；扩展画布会临时改变媒体查询并触发产品的窄窗口收栏逻辑。
  const result = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip });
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
      if (command === 'get_api_key') return 'synthetic-ui-only-key';
      if (command === 'plugin:http|fetch') return new Promise(() => {});
      if (['get_workspace_info','authorize_workspace','set_workspace_root'].includes(command)) return {path:'D:/fixture/CodeGhost-desktop-long-project-name',name:'CodeGhost-desktop-long-project-name',branch:'feature/long-branch-context-layout',has_git:true};
      if (command === 'git_list_branches') return {success:true,data:[{name:'feature/long-branch-context-layout',current:true,remote:false,upstream:'',localName:'feature/long-branch-context-layout'}]};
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
  const viewports = modelSettingsMode ? [
    { name: 'wide-dark', width: 1920, height: 1080, zoom: 1, theme: 'dark' },
    { name: 'desktop-dark', width: 1280, height: 900, zoom: 1, theme: 'dark' },
    { name: 'desktop-light', width: 1280, height: 900, zoom: 1, theme: 'light' },
    { name: 'small-desktop', width: 1100, height: 720, zoom: 1, theme: 'dark' },
    { name: 'desktop-125', width: 1440, height: 1000, zoom: 1.25, theme: 'dark' },
  ] : landingMode ? [
    { name: 'large-dark', width: 2560, height: 1440, zoom: 1, theme: 'dark' },
    { name: 'reference-dark', width: 1680, height: 1080, zoom: 1, theme: 'dark' },
    { name: 'desktop-light', width: 1440, height: 900, zoom: 1, theme: 'light' },
    { name: 'short-dark', width: 1280, height: 600, zoom: 1, theme: 'dark' },
    { name: 'split-dark', width: 1440, height: 900, zoom: 1, theme: 'dark', review: true },
    { name: 'desktop-150', width: 1280, height: 900, zoom: 1.5, theme: 'dark' },
    { name: 'small-desktop', width: 960, height: 640, zoom: 1, theme: 'dark' },
    { name: 'narrow-desktop', width: 800, height: 640, zoom: 1, theme: 'dark' },
    { name: 'compact-150', width: 960, height: 720, zoom: 1.5, theme: 'dark' },
  ] : workspaceMode ? [
    { name: 'desktop-dark', width: 1440, height: 960, zoom: 1, theme: 'dark' },
    { name: 'desktop-light', width: 1280, height: 800, zoom: 1, theme: 'light' },
  ] : readabilityMode || sidebarFlowMode ? [
    { name: 'wide-dark', width: 1600, height: 1000, zoom: 1, theme: 'dark', review: true },
    { name: 'desktop-light', width: 1440, height: 1000, zoom: 1, theme: 'light', review: true },
    { name: 'compact-dark', width: 1280, height: 900, zoom: 1, theme: 'dark', review: true },
    { name: 'desktop-150', width: 1920, height: 1200, zoom: 1.5, theme: 'dark', review: true },
  ] : [{ name: 'wide-dark', width: 1600, height: 1000, zoom: 1, theme: 'dark' },
    { name: 'compact-light', width: 1280, height: 900, zoom: 1, theme: 'light' },
    { name: 'compact-dark', width: 1100, height: 900, zoom: 1, theme: 'dark' },
    { name: 'split-dark', width: 1280, height: 900, zoom: 1, theme: 'dark', review: true },
    { name: 'wide-125', width: 1600, height: 1000, zoom: 1.25, theme: 'dark', review: true }];
  for (const viewport of viewports) {
    await command('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    const loaded = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('页面加载超时')), 30000);
      listeners.set('Page.loadEventFired', [() => { clearTimeout(timer); resolve(true); }]); });
    const navigation = await command('Page.navigate', { url: origin + '/composer-noise-preview' + (sidebarFlowMode || workspaceMode ? '?sidebar-flow=1' : unifiedMode ? '?unified=1' : '') });
    report.navigation = { viewport: viewport.name, ...navigation };
    assert.equal(navigation.errorText, undefined, '浏览器必须成功打开本轮隔离页面');
    await loaded;
    const readyUntil = Date.now() + 20000;
    while (!await evaluate(`Boolean(window.composerNoise?.ready && (${unifiedMode} || document.querySelector('.workspace-session')))`)) {
      if (Date.now() > readyUntil) throw Error('界面未就绪'); await new Promise(resolve => setTimeout(resolve, 40));
    }
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.composerNoise.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}',sidebarCollapsed:false,reviewCollapsed:${!viewport.review}}});new Promise(r=>setTimeout(r,220))`);
    if (workspaceMode) {
      const workspace = await checkWorkspaceSelection({ evaluate, viewport, screenshot });
      report.checks.push({viewport,workspace}); continue;
    }
    if (modelSettingsMode) {
      const modelSettings = await checkModelSettingsEntry({ evaluate, command, viewport, screenshot });
      report.checks.push({ viewport, modelSettings });
      continue;
    }
    if (unifiedMode) {
      const unified = await checkUnifiedConversations({ evaluate, command, viewport, screenshot });
      report.checks.push({ viewport, unified });
      continue;
    }
    if (landingMode) {
      const landing = await checkLandingLayout({ evaluate, viewport, screenshot });
      report.checks.push({ viewport, landing });
      continue;
    }
    const layout = await evaluate(`(()=>{
      const box=document.querySelector('.composer-box'),bar=box.querySelector('.ctrl-bar');
      const selectors=['.workspace-session','.branch-trigger','.agent-select','.sel-model','.composer-execution-badge','.send-btn'];
      const rect=el=>{const r=el.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,center:r.y+r.height/2,right:r.right}};
      const controls=selectors.map(selector=>({selector,...rect(box.querySelector(selector))}));
      return{controls,box:rect(box),bar:rect(bar),wrap:getComputedStyle(bar).flexWrap,
        overflow:bar.scrollWidth>bar.clientWidth+1,pageOverflow:document.documentElement.scrollWidth>innerWidth+1,
        surface:getComputedStyle(box).backgroundColor,canvas:getComputedStyle(document.querySelector('#app')).getPropertyValue('--canvas').trim(),
        placeholder:document.querySelector('#chatInput').placeholder,
        selected:{border:getComputedStyle(document.querySelector('.session-item.active')).borderTopWidth,shadow:getComputedStyle(document.querySelector('.session-item.active')).boxShadow},
        warning:{background:getComputedStyle(document.querySelector('.task-result-warning')).backgroundColor,left:getComputedStyle(document.querySelector('.task-result-warning')).borderLeftWidth},
        details:{open:document.querySelector('.task-result-details').open,background:getComputedStyle(document.querySelector('.task-result-details')).backgroundColor,border:getComputedStyle(document.querySelector('.task-result-details')).borderTopWidth}}
    })()`);
    assert.equal(layout.wrap, 'nowrap'); assert.equal(layout.overflow, false); assert.equal(layout.pageOverflow, false);
    assert.ok(Math.max(...layout.controls.map(c=>c.center))-Math.min(...layout.controls.map(c=>c.center))<2, '所有输入控件应在同一行');
    for (const control of layout.controls) { assert.ok(control.width>20); assert.ok(control.x>=layout.bar.x-1 && control.right<=layout.bar.right+1, control.selector+'不能超出工具栏'); }
    assert.equal(layout.placeholder, '输入你的需求…'); assert.equal(layout.selected.border, '0px'); assert.equal(layout.selected.shadow, 'none');
    // CSS的2px细线在桌面缩放下会取整，允许至多一个物理像素误差。
    assert.ok(Math.abs(parseFloat(layout.warning.left)*viewport.zoom-2*viewport.zoom)<=1.01,JSON.stringify(layout.warning)); assert.equal(layout.details.open, false); assert.equal(layout.details.background, 'rgba(0, 0, 0, 0)'); assert.equal(layout.details.border, '0px');
    const readability = readabilityMode || sidebarFlowMode ? await checkWorkbenchReadability({ evaluate, viewport }) : undefined;
    const sidebarFlow = sidebarFlowMode ? await checkSidebarFlow({ evaluate, command, viewport, screenshot }) : undefined;
    await screenshot(viewport.name+'-composer');
    await evaluate(`document.querySelector('.task-result-details > summary').click();new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    assert.equal(await evaluate(`document.querySelector('.task-result-details').open`),true);
    await evaluate(`document.querySelector('.task-result-details > summary').click();document.querySelector('.workspace-session').click();new Promise(r=>setTimeout(r,100))`);
    const branch = await evaluate(`(()=>{const e=document.querySelector('.branch-menu'),r=e.getBoundingClientRect();return{width:r.width,top:r.top,bottom:r.bottom,left:r.left,right:r.right,viewport:innerWidth,items:e.querySelectorAll('[role="menuitem"]').length,clipped:!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}})()`);
    assert.ok(branch.items>0 && branch.width>200); assert.ok(branch.left>=0&&branch.right<=branch.viewport+1&&branch.top>=0); assert.equal(branch.clipped,false);
    await screenshot(viewport.name+'-branch');
    await evaluate(`document.querySelector('.workspace-session').click();document.querySelector('.workspace-session').click();new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    assert.ok(await evaluate(`(()=>{const r=document.querySelector('.workspace-menu').getBoundingClientRect();return r.width>200&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0})()`));
    await evaluate(`document.querySelector('.workspace-session').click();document.querySelector('.sel-model').click();new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    assert.ok(await evaluate(`(()=>{const r=document.querySelector('.model-dropdown').getBoundingClientRect();return r.width>200&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0})()`));
    await screenshot(viewport.name+'-model');
    await evaluate(`document.querySelector('.sel-model').click();document.querySelector('#chatInput').focus();new Promise(r=>setTimeout(r,220))`);
    const focus = await evaluate(`({shadow:getComputedStyle(document.querySelector('.composer-box')).boxShadow,outline:getComputedStyle(document.querySelector('#chatInput')).outlineStyle})`);
    assert.notEqual(focus.shadow,'none'); assert.equal(focus.outline,'none');
    // 留出运行中停止按钮的真实宽度；发送与中止行为由既有独立回归验证。
    const stopReserve = await evaluate(`(()=>{const bar=document.querySelector('.ctrl-bar'),group=bar.querySelector('.ctrl-submit'),stop=document.createElement('button');stop.className='stop-task-btn';stop.setAttribute('aria-label','停止宽度占位');stop.textContent='■';group.prepend(stop);const r=group.getBoundingClientRect(),b=bar.getBoundingClientRect();const result={overflow:bar.scrollWidth>bar.clientWidth+1,right:r.right,barRight:b.right};return result})()`);
    assert.equal(stopReserve.overflow,false); assert.ok(stopReserve.right<=stopReserve.barRight+1);
    await screenshot(viewport.name+'-stop-space');
    report.checks.push({viewport,layout,branch,focus,stopReserve,...(readability ? {readability} : {}),...(sidebarFlow ? {sidebarFlow} : {})});
  }
  assert.deepEqual(report.errors,[]); assert.deepEqual(report.blocked,[]); report.status='passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1;
  if (socket?.readyState === WebSocket.OPEN) {
    report.page = await evaluate('({url:location.href,ready:document.readyState,title:document.title})').catch(error => ({ error: String(error) }));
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
