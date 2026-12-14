import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const browserExe = process.env.CODEGHOST_BROWSER_EXE;
assert.ok(browserExe && path.isAbsolute(browserExe) && (await lstat(browserExe)).isFile(), '需要已有Chrome绝对路径');
const output = path.resolve(app, '../.dgb-local/provider-icon-theme-20261204/browser');
await mkdir(output, { recursive: true });
const entry = path.join(app, '.dgb-local/provider-icon-theme-20261204/index.html');
await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><script type="module" src="/src/__tests__/provider-avatar.browser.tsx"></script></html>');
const result = await build({ root: app, configFile: false, envDir: false, publicDir: false,
  plugins: [tailwindcss(), react()], resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, target: 'es2022', sourcemap: true, rollupOptions: { input: entry } } });
const files = new Map(result.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
for (const item of result.output.filter(item => item.fileName.endsWith('.map'))) await writeFile(path.join(output, path.basename(item.fileName)), item.source);
const server = createServer((request, response) => {
  const name = new URL(request.url, 'http://localhost').pathname.slice(1);
  const key = name === 'preview' ? [...files.keys()].find(file => file.endsWith('.html')) : name;
  response.setHeader('Content-Type', key?.endsWith('.js') ? 'application/javascript' : key?.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
  response.end(files.get(key) ?? '');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(path.join(output, 'chrome-profile-'));
const chrome = spawn(browserExe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  '--disable-component-update', '--disable-sync', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
const report = { status: 'running', scope: '真实共享React组件和Chrome；合成宿主、凭据和模型配置，不调用真实模型', checks: [], errors: [], external: [] };
let socket, sequence = 0, diagnostic = '';
const pending = new Map();
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP超时：' + method)); }, 30000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function waitFor(expression) {
  await evaluate(`new Promise((resolve,reject)=>{const end=Date.now()+12000;function check(){if(${expression})return resolve(true);if(Date.now()>end)return reject(Error('界面等待超时'));setTimeout(check,25)}check()})`);
}
async function screenshot(name) {
  const result = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(output, name + '.png'), Buffer.from(result.data, 'base64'));
}
const key = value => command('Input.dispatchKeyEvent', { type: 'keyDown', key: value });
try {
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Chrome启动超时')), 20000);
    chrome.once('error', reject); chrome.stderr.on('data', chunk => {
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
      if (value.error) item.reject(Error(JSON.stringify(value.error))); else item.resolve(value.result);
    } else if (value.method === 'Runtime.exceptionThrown') report.errors.push(value.params.exceptionDetails);
    else if (value.method === 'Fetch.requestPaused') {
      const event = value.params; const allowed = new URL(event.request.url).origin === origin;
      if (!allowed) report.external.push(event.request.url);
      command(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId }
        : { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(error => report.errors.push(String(error)));
    }
  };
  await command('Page.enable'); await command('Runtime.enable'); await command('Debugger.enable'); await command('Page.bringToFront');
  await command('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
  await command('Profiler.enable'); await command('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  await command('Page.addScriptToEvaluateOnNewDocument', { source: '(' + interactionBackendFixture.toString() + ')();' + `
    const originalInvoke=window.__TAURI_INTERNALS__.invoke;
    window.__ollamaFixture={hold:true,requests:[],pending:new Map()};
    window.__ollamaFixture.release=()=>{window.__ollamaFixture.hold=false;for(const release of window.__ollamaFixture.pending.values())release();window.__ollamaFixture.pending.clear()};
    window.__TAURI_INTERNALS__.invoke=async(command,args={})=>{
      if(command==='get_api_key')return ['oneapi','siliconflow','oneapi-three'].includes(args.providerId)?'synthetic-avatar-key':'';
      if(command==='list_configured_providers')return ['oneapi','siliconflow','oneapi-three'].map(id=>({id,has_key:true}));
      if(command==='discover_model_catalog')return [{id:'fixture-model'}];
      if(command==='get_local_model_environment')return {availableMemoryBytes:16000000000,logicalProcessors:8,dedicatedVideoMemoryBytes:null,unifiedMemory:false,modelDiskAvailableBytes:100000000000};
      if(command==='abort_http_provider_fetch'){
        const release=window.__ollamaFixture.pending.get(args.requestId);
        if(release){window.__ollamaFixture.pending.delete(args.requestId);release()}return;
      }
      if(command==='http_provider_stream'){
        const url=new URL(args.request.url);if(url.origin!=='http://127.0.0.1:11434')throw Error('拒绝非合成本地地址');
        window.__ollamaFixture.requests.push({path:url.pathname,body:args.request.body});
        const respond=()=>{const data=url.pathname==='/api/tags'?{models:[{name:'qwen2.5-coder:7b',size:4700000000,details:{parameter_size:'7B'}}]}:url.pathname==='/api/show'?{details:{},capabilities:['completion','tools','vision']}:{done:true};
          args.onChunk.onmessage({kind:'headers',status:200,headers:[['content-type','application/json']]});
          args.onChunk.onmessage({kind:'data',bytes:[...new TextEncoder().encode(JSON.stringify(data))]});};
        if(url.pathname==='/api/tags'&&window.__ollamaFixture.hold)return new Promise(resolve=>window.__ollamaFixture.pending.set(args.request.requestId,()=>{respond();resolve()}));
        respond();return;
      }
      return originalInvoke(command,args);
    };window.__TAURI__.core.invoke=window.__TAURI_INTERNALS__.invoke;` });
  const coverages = [];
  for (const theme of ['dark', 'light']) {
    await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await command('Page.navigate', { url: origin + '/preview' }); await waitFor('window.__providerAvatars?.ready');
    await evaluate(`window.__providerAvatars.setTheme('${theme}')`); await waitFor(`document.querySelector('#app').dataset.theme==='${theme}'`);
    await evaluate(`document.querySelector('#model-provider-select').click()`); await waitFor(`document.querySelector('[role=listbox]')`);
    await waitFor(`document.querySelector('[role=listbox]').textContent.includes('已连接')`);
    const options = await evaluate(`Object.fromEntries([...document.querySelectorAll('[role=option]')].map(el=>[el.querySelector('.provider-option-label').textContent,{initial:el.querySelector('.provider-avatar')?.textContent,tone:el.querySelector('.provider-avatar')?.dataset.avatarTone,check:el.querySelector('.provider-option-check')&&getComputedStyle(el.querySelector('.provider-option-check')).display}]))`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('[role=option] .provider-option-label'),el=>el.textContent).filter(name=>name.startsWith('deepkey.top')).length`), 1);
    for (const [name, initial] of [['deepkey.top · 已连接', 'D'], ['硅基流动 · 已连接', '硅'], ['3hdmx.com · 已连接', '3']]) assert.equal(options[name]?.initial, initial);
    assert.equal(options['deepkey.top · 已连接'].check, 'block');
    const identity = Object.fromEntries(Object.entries(options).map(([name, value]) => [name, { initial: value.initial, tone: value.tone }]));
    if (report.identity) assert.deepEqual(identity, report.identity); else report.identity = identity;
    await screenshot(theme + '-relay-dropdown');
    await evaluate(`Array.from(document.querySelectorAll('[role=option]')).find(el=>el.querySelector('.provider-option-label')?.textContent==='3hdmx.com · 已连接').click()`);
    await waitFor(`document.querySelector('#provider-display-name')?.value==='3hdmx.com'`);
    assert.equal(await evaluate(`document.querySelector('#model-provider-select .provider-avatar').textContent`), '3');
    await evaluate(`document.querySelector('[aria-label="模型运行位置"] button').click()`);
    await waitFor(`document.querySelector('#model-provider-select [data-provider-brand="anthropic"]')`);
    await evaluate(`document.querySelector('#model-provider-select').click()`);
    assert.equal(await evaluate(`document.querySelectorAll('[role=option] .provider-brand-icon > svg').length`), 14);
    assert.equal(await evaluate(`document.querySelectorAll('[role=option] .provider-avatar').length`), 0);
    await screenshot(theme + '-official-dropdown'); await key('Escape');
    await evaluate(`window.__providerAvatars.mode('picker')`);
    await waitFor(`document.querySelector('.composer-tools .sel-model')`);
    await evaluate(`document.querySelector('.composer-tools .sel-model').click()`); await waitFor(`document.querySelector('.mp-col-prov')`);
    const marks = await evaluate(`Object.fromEntries([...document.querySelectorAll('.mp-col-prov .mp-tree-item')].map(el=>[el.querySelector('.mp-tree-name')?.textContent,el.querySelector('.provider-avatar')?.textContent]))`);
    assert.deepEqual(marks, { 'deepkey.top': 'D', '硅基流动': '硅', '3hdmx.com': '3' });
    await screenshot(theme + '-composer-picker');
    await evaluate(`Array.from(document.querySelectorAll('.mp-col-prov button')).find(el=>el.querySelector('.mp-tree-name')?.textContent==='3hdmx.com').click()`);
    await waitFor(`document.querySelector('.mp-col-models button[aria-label="选择模型：fixture-model"]')||document.querySelector('.mp-col-models .mp-tree-item')`);
    await evaluate(`Array.from(document.querySelectorAll('.mp-col-models button')).find(el=>el.textContent.includes('fixture-model')).click()`);
    await waitFor(`window.__providerAvatars.currentProvider==='oneapi-three'`);
    await evaluate(`window.__providerAvatars.mode('settings');window.__providerAvatars.logo('data:image/png;base64,broken')`);
    await waitFor(`document.querySelector('#custom-logo .provider-avatar').textContent==='D'`);
    await evaluate(`window.__providerAvatars.logo(window.__providerAvatars.PNG)`);
    await waitFor(`document.querySelector('#custom-logo img')?.naturalWidth===1`);
    assert.equal(await evaluate(`Boolean(document.querySelector('#missing-name .lucide-server'))`), true);
    assert.equal(await evaluate(`Boolean(document.querySelector('#unsafe-logo img'))`), false);
    const brandAppearance = await evaluate(`(()=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
      const rgb=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3)};
      const luminance=channels=>channels.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
      const colors={};const base=luminance(rgb(getComputedStyle(document.querySelector('#app')).backgroundColor));
      for(const icon of document.querySelectorAll('.color-sample .provider-icon')){const fg=luminance(rgb(getComputedStyle(icon).color));colors[icon.dataset.providerBrand]={color:getComputedStyle(icon).color,ratio:(Math.max(fg,base)+.05)/(Math.min(fg,base)+.05),size:icon.querySelector('svg').getAttribute('width')}};
      return {colors,mono:[...document.querySelectorAll('#mono-samples > .provider-icon')].map(el=>({color:getComputedStyle(el).color,parent:getComputedStyle(el.parentElement).color,avatar:el.querySelector('.provider-avatar')&&getComputedStyle(el.querySelector('.provider-avatar')).color})),models:[...document.querySelectorAll('#model-color-samples .model-brand-icon')].map(el=>({brand:el.dataset.modelBrand,color:getComputedStyle(el).color}))};
    })()`);
    assert.equal(Object.keys(brandAppearance.colors).length, 15);
    for (const [id, value] of Object.entries(brandAppearance.colors)) {
      assert.ok(value.ratio>=3,theme+':'+id+':'+value.ratio);assert.equal(value.size,'16');
    }
    for (const item of brandAppearance.mono) { assert.equal(item.color,item.parent);if(item.avatar)assert.equal(item.avatar,item.parent); }
    for (const model of brandAppearance.models) assert.equal(model.color,brandAppearance.colors[model.brand==='claude'?'anthropic':model.brand].color);
    (report.brandAppearance??={})[theme]=brandAppearance;
    const contrast = await evaluate(`(()=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
      const rgba=(color,base)=>{ctx.clearRect(0,0,1,1);if(base){ctx.fillStyle=base;ctx.fillRect(0,0,1,1)}ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3)};
      const luminance=channels=>channels.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
      const base=getComputedStyle(document.querySelector('#app')).backgroundColor;
      return [...new Map([...document.querySelectorAll('.tone-sample .provider-avatar')].map(el=>{const style=getComputedStyle(el);const fg=luminance(rgba(style.color));const bg=luminance(rgba(style.backgroundColor,base));return [el.dataset.avatarTone,(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)]})).entries()];
    })()`);
    assert.equal(contrast.length, 6); for (const [tone, ratio] of contrast) assert.ok(ratio >= 4.5, theme + ':' + tone + ':' + ratio);
    (report.contrast ??= {})[theme] = Object.fromEntries(contrast);
    assert.equal(await evaluate(`document.querySelector('#app').scrollWidth>document.querySelector('#app').clientWidth+1`), false);
    report.checks.push(theme + '：真实第三方选项、14家官方SVG、快捷选模、选中勾和自定义图片失败恢复');
    await evaluate(`window.__ollamaFixture.hold=true;window.__providerAvatars.mode('local')`);
    await waitFor(`document.querySelector('.ollama-accent')?.textContent==='正在连接 Ollama…'`);
    assert.equal(await evaluate(`document.querySelector('[aria-label="选择本地服务"] svg').getAttribute('width')`),'16');
    assert.equal(await evaluate(`Boolean(document.querySelector('.local-model-settings .lucide-hard-drive'))`),false);
    const localColors=await evaluate(`({color:getComputedStyle(document.querySelector('.ollama-accent')).color,icon:getComputedStyle(document.querySelector('.local-model-settings .provider-icon')).color,brand:document.querySelector('.local-model-settings').style.getPropertyValue('--brand-color')})`);
    assert.equal(localColors.color,localColors.icon);assert.equal(localColors.brand,'#0268CA');
    await screenshot(theme+'-ollama-connecting');
    await evaluate(`Array.from(document.querySelectorAll('.local-model-settings button')).find(el=>el.textContent==='取消等待').click()`);
    await waitFor(`document.querySelector('.local-model-settings').textContent.includes('已取消等待')`);
    await evaluate(`window.__ollamaFixture.hold=false;Array.from(document.querySelectorAll('.local-model-settings button')).find(el=>el.textContent.includes('刷新模型')).click()`);
    await waitFor(`document.querySelector('.ollama-accent')?.textContent==='Ollama 已连接'`);
    await waitFor(`Boolean(document.querySelector('.ollama-model-count'))`);
    assert.equal(await evaluate(`document.querySelector('.ollama-model-count').textContent`),'· 1');
    await evaluate(`document.querySelector('[aria-label="选择本地服务"]').click()`);
    assert.equal(await evaluate(`document.querySelector('[role=option] .provider-icon').dataset.providerBrand`),'ollama');
    await evaluate(`document.querySelector('[aria-label="选择本地服务"]').click()`);
    await waitFor(`!document.querySelector('[role=listbox]')`);
    await evaluate(`Array.from(document.querySelectorAll('.local-model-settings button')).find(el=>el.getAttribute('aria-label')==='加载并使用 qwen2.5-coder:7b').click()`);
    await waitFor(`window.__providerAvatars.currentProvider==='ollama'`);
    await screenshot(theme+'-ollama-installed');
    assert.equal(await evaluate(`window.__ollamaFixture.requests.some(item=>item.path==='/api/pull'||(item.path==='/api/generate'&&JSON.parse(item.body).prompt))`),false);
    report.checks.push(theme+'：品牌色、单色继承、16px、本地连接/取消重试、已安装模型和无Prompt加载');
    const coverage = await command('Profiler.takePreciseCoverage');
    for (const item of coverage.result) if (item.url.startsWith(origin) && !item.url.endsWith('.css')) {
      item.source = String(files.get(new URL(item.url).pathname.slice(1)) ?? '');
      assert.ok(item.source, '覆盖率必须对应本次构建源码'); coverages.push(item);
    }
  }
  for (const theme of ['dark', 'light']) for (const width of [300, 440, 500]) {
    await command('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false });
    await command('Page.navigate', { url: origin + '/preview?ide' }); await waitFor('window.__providerAvatars?.ready');
    await evaluate(`window.__providerAvatars.setTheme('${theme}');[...document.querySelectorAll('nav button')].find(el=>el.getAttribute('aria-label')==='模型').click()`);
    await waitFor(`document.querySelectorAll('.provider-card').length===3`);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.provider-card .provider-avatar'),el=>el.textContent)`), ['D', '硅', '3']);
    assert.equal(await evaluate(`document.querySelector('.provider-card .provider-avatar').dataset.avatarTone`), 'cyan');
    await evaluate(`document.querySelector('[aria-label="添加供应商"]').click()`); await waitFor(`document.querySelector('[role=listbox]')`);
    assert.equal(await evaluate(`document.querySelectorAll('[role=option] .provider-brand-icon > svg').length`), 14);
    assert.equal(await evaluate(`document.querySelector('.ide-settings').scrollWidth>document.querySelector('.ide-settings').clientWidth+1`), false);
    await screenshot(`ide-${theme}-${width}`); await key('Escape');
    report.checks.push(`IDE ${theme} ${width}px：同源品牌/头像及列表边界`);
  }
  const ideCoverage = await command('Profiler.takePreciseCoverage');
  for (const item of ideCoverage.result) if (item.url.startsWith(origin) && !item.url.endsWith('.css')) {
    item.source = String(files.get(new URL(item.url).pathname.slice(1)) ?? '');
    assert.ok(item.source, 'IDE覆盖率必须对应本次构建源码'); coverages.push(item);
  }
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(coverages));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack ?? error); process.exitCode = 1;
  if (socket?.readyState === WebSocket.OPEN) {
    await writeFile(path.join(output, 'failed-state.txt'), String(await evaluate('document.body.innerText').catch(() => 'unavailable')));
    await screenshot('failed').catch(() => {});
  }
} finally {
  if (socket?.readyState === WebSocket.OPEN) { await command('Browser.close').catch(() => {}); socket.close(); } else chrome.kill();
  await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(output, 'chrome.log'), diagnostic);
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
