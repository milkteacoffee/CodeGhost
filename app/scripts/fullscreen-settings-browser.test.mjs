import { runFullscreenSettingsChecks } from './fullscreen-settings-browser-checks.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { runUpdateRecoveryChecks } from './update-recovery-browser-checks.mjs';
import { runRecoveryCenterChecks } from './recovery-center-browser-checks.mjs';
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
const output = process.env.CODEGHOST_SETTINGS_BROWSER_OUTPUT ?? path.join(app, '../.dgb-local/storage-retry-20261125/browser');
await mkdir(output, { recursive: true });
const brands = ['OpenAI', 'Claude', 'DeepSeek', 'ZAI', 'Gemini', 'Qwen', 'Kimi', 'Minimax', 'Grok', 'Meta', 'Mistral'];
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom',
  plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { include: ['react', 'react-dom/client', ...brands.map(brand => '@lobehub/icons/es/' + brand + '/components/Mono')] },
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/fullscreen-settings-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/fullscreen-settings-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body><script type="module" src="/src/__tests__/fullscreen-settings.browser.tsx"></script></body></html>'));
  } catch (error) { next(error); }
});
await server.listen();
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const profile = await mkdtemp(path.join(output, 'profile-'));
const chrome = spawn(browserExe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  '--disable-component-update', '--disable-sync', '--hide-scrollbars', 'about:blank'],
{ windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
const report = { status: 'running', scope: '真实React组件与Chrome；独立合成IPC，不接触个人模型、项目或会话；关于页公开配置读取由夹具直接返回离线', profile, checks: [], errors: [], consoleErrors: [], blocked: [] };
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
    if (value.method === 'Runtime.consoleAPICalled' && value.params.type === 'error') report.consoleErrors.push({
      text: value.params.args.map(item => item.value ?? item.description).join(' '), stack: value.params.stackTrace?.callFrames?.slice(0, 12),
    });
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
    window.__settingsForbiddenCalls = [];
    window.__settingsOfflinePublicReads = [];
    window.__settingsFailStorageWrites = false;
    window.__settingsUpdateMode = false;
    window.__settingsUpdateVersion = '0.0.99.1';
    window.__settingsUpdateInstalls = 0; window.__settingsUpdateCancels = 0; window.__settingsGuideUrls = [];
    window.__settingsRecoveryPoints = [{schemaVersion:1,version:'0.0.4.1',sha256:'b'.repeat(64),bytes:53618176,createdAt:1795600000000}];
    let updateRead = false;
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args={}) => {
      if (/^persistent_kv_(get|set|remove|compare_exchange|compare_exchange_guarded)$/.test(command)) {
        const keys=[args.key,...(args.guards??[]).map(item=>item.key)];
        if(keys.some(key=>typeof key!=='string'||key.length>160||!key.startsWith('codeghost.')||!/^[A-Za-z0-9._-]+$/.test(key)||key.startsWith('codeghost.key.'))) throw Error('存储键包含非法字符');
        if(command==='persistent_kv_set'&&args.key==='codeghost.retry-fixture.v1'&&window.__settingsFailStorageWrites) throw Error('合成原生写入失败');
        if(window.__settingsFailRecoveryWrites&&['persistent_kv_set','persistent_kv_compare_exchange'].includes(command)&&args.key===window.fullscreenSettings?.recoveryPromptKey) throw Error('合成恢复写入失败');
      }
      if(window.__settingsUpdateMode) {
        if(command==='plugin:dialog|save')return 'D:/fixture/CodeGhost-recovery.exe';
        if(command==='export_codeghost_restore_point'){(window.__settingsRecoveryExports??=[]).push(args);return null;}
        if(command==='codeghost_recovery_status') return {supported:true,reason:'',points:window.__settingsRecoveryPoints,unavailable:window.__settingsBadRecoveryPoints??0,retention:2,currentSha256:'d'.repeat(64)};
        if(command==='create_codeghost_restore_point') {if(window.__settingsRecoveryFailure)throw Error('合成恢复点写盘失败');if(!window.__settingsRecoveryPoints.some(p=>p.sha256==='d'.repeat(64)))window.__settingsRecoveryPoints.push({schemaVersion:1,version:args.currentVersion,sha256:'d'.repeat(64),bytes:53618176,createdAt:Date.now()});return null;}
        if(command==='prepare_codeghost_rollback') {if(window.__settingsRecoveryFailure)throw Error('合成恢复点校验失败');const point=window.__settingsRecoveryPoints.find(p=>p.sha256===args.id);if(!point)throw Error('恢复点不可用');return {version:point.version,sha256:point.sha256,bytes:point.bytes};}
        if(command==='codeghost_update_capability') return {supported:true,reason:''};
        if(command==='download_codeghost_update') return {version:args.input.version,sha256:args.input.sha256,bytes:53617152};
        if(command==='cancel_codeghost_update') {window.__settingsUpdateCancels++;return null;}
        if(command==='install_codeghost_update') {if(window.__settingsRecoveryInstallFailure)throw Error('合成回退助手未就绪');window.__settingsUpdateInstalls++;return null;}
        if(command==='open_external_https_url') {if(window.__settingsGuideFailure) throw Error('合成浏览器不可用');window.__settingsGuideUrls.push(args.url);return null;}
        if(command==='plugin:http|fetch') {updateRead=false;return 17;}
        if(command==='plugin:http|fetch_send') return {status:200,statusText:'OK',url:'https://modelghost.cn/api/public/client-config/codeghost',headers:[['content-type','application/json']],rid:18};
        if(command==='plugin:http|fetch_read_body') {
          if(updateRead)return [1];updateRead=true;
          return [...new TextEncoder().encode(JSON.stringify({code:0,data:{product:'codeghost',docs_url:'https://modelghost.cn/codeghost-docs.html',changelog_url:'https://modelghost.cn/changelog.html',support_url:'https://modelghost.cn/contact.html',privacy_url:'https://modelghost.cn/privacy.html',release:{version:window.__settingsUpdateVersion,sha256:'a'.repeat(64),published:true,channel:'preview',format:'portable-exe',signed:false,download_url:'https://modelghost.cn/downloads/CodeGhost.exe',released_at:'2026-11-25T00:00:00Z'}}})),0];
        }
        if(command.startsWith('plugin:http|fetch_cancel'))return null;
      }
      if (command === 'get_mcp_headers') return '';
      if (command === 'get_api_key') return '';
      if (command === 'plugin:http|fetch') {
        const request=args.clientConfig;
        if(request?.method==='GET'&&request.url==='https://modelghost.cn/api/public/client-config/codeghost'
          &&!request.headers.some(([name])=>/authorization|api-key/i.test(name))) {
          window.__settingsOfflinePublicReads.push({method:request.method,url:request.url});
          throw Error('合成官网离线；未访问公网');
        }
        window.__settingsForbiddenCalls.push(command); throw Error('禁止模型和外部网络');
      }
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
  await runFullscreenSettingsChecks({evaluate,command,screenshot,report,origin,listeners});
  await runUpdateRecoveryChecks({evaluate,command,screenshot,report,origin,listeners});
  await runRecoveryCenterChecks({evaluate,command,screenshot,report,origin,listeners});
  report.componentErrors=await evaluate('window.fullscreenSettingsConsoleErrors');
  assert.deepEqual(report.componentErrors,[]);
  assert.deepEqual(report.errors,[]); assert.deepEqual(report.consoleErrors,[]); assert.deepEqual(report.blocked,[]); report.status='passed';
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
