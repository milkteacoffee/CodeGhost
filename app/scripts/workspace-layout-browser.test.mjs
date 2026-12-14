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
const output = path.join(app, '../.dgb-local/workspace-layout-20261125/browser');
await mkdir(output, { recursive: true });
const brands = ['OpenAI', 'Claude', 'DeepSeek', 'ZAI', 'Gemini', 'Qwen', 'Kimi', 'Minimax', 'Grok', 'Meta', 'Mistral'];
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom',
  plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { include: ['react', 'react-dom/client', ...brands.map(brand => '@lobehub/icons/es/' + brand + '/components/Mono')] },
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/workspace-layout-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/workspace-layout-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body><script type="module" src="/src/__tests__/ui-refinement.browser.tsx"></script></body></html>'));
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
  await command('Profiler.enable');await command('Profiler.startPreciseCoverage',{callCount:true,detailed:true});
  await command('Page.addScriptToEvaluateOnNewDocument', { source: '(' + interactionBackendFixture.toString() + ')();' + `
    const original = window.__TAURI_INTERNALS__.invoke;
    const state = window.__layout = { profile:{loggedIn:false}, calls:[], current:'main', failAccount:false, holdBranches:false, pendingBranches:[], holdMutation:false, pendingMutation:null };
    window.__TAURI_INTERNALS__.invoke = async (command,args={}) => {
      if (['get_account_status','logout_account','open_account_login','open_account_home','git_list_branches','git_switch_branch','git_create_branch','git_delete_branch'].includes(command)) state.calls.push({command,args});
      if(command==='get_account_status'){if(state.failAccount)throw Error('合成账号离线');return {...state.profile};}
      if(command==='logout_account'){if(state.failLogout)throw Error('合成退出失败');state.profile={loggedIn:false};return;}
      if(command==='open_account_login'||command==='open_account_home'){if(state.failLogin)throw Error('合成浏览器不可用');return;}
      if(command==='git_list_branches'){
        if(state.holdBranches)return new Promise(resolve=>state.pendingBranches.push(resolve));
        return {success:true,data:[{name:state.current,current:true,remote:false,upstream:'',localName:state.current},{name:'feature/ui',current:false,remote:false,upstream:'',localName:'feature/ui'}]};
      }
      if(command==='git_switch_branch'){
        if(state.holdMutation)return new Promise(resolve=>{state.pendingMutation=()=>resolve({success:true,data:'synthetic switched'})});
        state.current=args.branch;return {success:true,data:'synthetic switched'};
      }
      if(command==='git_create_branch'){state.current=args.branch;return {success:true,data:'synthetic created'};}
      if(command==='git_delete_branch')return {success:true,data:'synthetic deleted'};
      if(['get_workspace_info','set_workspace_root','authorize_workspace'].includes(command))return {path:args.path||args.workspacePath||'D:/fixture/interaction-project',name:'合成项目',has_git:true};
      if(command==='lsp_disconnect_all')return null;
      if(command==='model_trace_status')return {mode:'off',retentionDays:30,directory:'D:/fixture/log',fileCount:0,totalBytes:0,maxTotalBytes:33554432,maxFiles:128};
      return original(command,args);
    };
    window.__TAURI__.core.invoke=window.__TAURI_INTERNALS__.invoke;
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{state.copied=value}}});
  ` });
  const frame='new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))';
  async function waitFor(expression){await evaluate(`new Promise((resolve,reject)=>{const until=Date.now()+20000;function poll(){if(${expression})return resolve(true);if(Date.now()>until)return reject(Error('布局验收等待超时'));setTimeout(poll,25)}poll()})`);}
  async function click(selector){await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus();${frame}`);await evaluate(`document.querySelector(${JSON.stringify(selector)}).click();${frame}`);}
  async function escape(){await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await evaluate(frame);}
  for(const viewport of [{name:'wide-dark',width:1600,height:1000,zoom:1,theme:'dark'},{name:'compact-light',width:1280,height:1000,zoom:1,theme:'light'},{name:'wide-125',width:1600,height:1000,zoom:1.25,theme:'dark'}]){
    await command('Emulation.setDeviceMetricsOverride',{width:viewport.width,height:viewport.height,deviceScaleFactor:1,mobile:false});
    await command('Page.navigate',{url:origin+'/workspace-layout-preview'});
    await waitFor('window.uiRefinement?.ready&&document.querySelector("#chatInput")&&document.querySelector(".branch-trigger")');
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.uiRefinement.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}',sidebarCollapsed:false}});${frame}`);
    await evaluate(`window.uiRefinement.dispatch({type:'UPDATE_SESSION',payload:{id:'polish',patch:{messages:[{t:'user',id:'ui-user',text:'继续开发下一个版本。保留所有操作入口，工具栏不要盖住正文。'.repeat(4),time:'12:00'},{t:'agent',id:'ui-agent',text:'## 合成回复\\n\\n保留代码审查与任务进度。'}]}}});${frame}`);
    await waitFor('document.querySelector(".user-message-footer button")');
    const layout=await evaluate(`(()=>{const user=document.querySelector('.msg-user'),bubble=user.querySelector('.bubble'),footer=user.querySelector('.user-message-footer'),c=getComputedStyle(bubble),assistant=document.querySelector('.assistant-response'),a=getComputedStyle(assistant),project=document.querySelector('.ctrl-project').getBoundingClientRect(),model=document.querySelector('.ctrl-models').getBoundingClientRect(),send=document.querySelector('.ctrl-submit').getBoundingClientRect();return {border:c.borderWidth,shadow:c.boxShadow,radius:c.borderRadius,maxWidth:c.maxWidth,ratio:bubble.getBoundingClientRect().width/user.getBoundingClientRect().width,footerOutside:footer.parentElement===user&&footer.getBoundingClientRect().top>=bubble.getBoundingClientRect().bottom,actions:user.querySelectorAll('.message-actions button').length,assistantBg:a.backgroundColor,assistantBorder:a.borderWidth,projectLeft:project.left,modelLeft:model.left,sendRight:send.right,projectTop:project.top,modelTop:model.top,topAccount:!!document.querySelector('.topbar .account-menu-wrap'),sideBranch:!!document.querySelector('.sidebar .branch-switcher'),dock:document.querySelector('.sidebar-system-tray').getBoundingClientRect().toJSON(),overflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
    assert.equal(layout.border,'0px');assert.equal(layout.shadow,'none');assert.equal(layout.radius,'18px 18px 5px');assert.ok(layout.ratio<=.801);assert.equal(layout.footerOutside,true);assert.equal(layout.actions,5);
    assert.equal(layout.assistantBg,'rgba(0, 0, 0, 0)');assert.equal(layout.assistantBorder,'0px');assert.equal(layout.topAccount,false);assert.equal(layout.sideBranch,false);assert.equal(layout.overflow,false);
    assert.ok(layout.projectLeft<layout.sendRight&&layout.dock.left<32&&layout.dock.bottom<=viewport.height);
    await screenshot(viewport.name+'-workspace');
    await click('.user-message-footer [aria-label="复制正文"]');assert.ok((await evaluate('window.__layout.copied')).startsWith('继续开发'));
    const style=await evaluate(`(()=>{const b=document.querySelector('.user-message-footer button');const c=getComputedStyle(b);return {border:c.borderWidth,bg:c.backgroundColor,outline:c.outlineStyle}})()`);
    assert.equal(style.border,'0px');assert.equal(style.bg,'rgba(0, 0, 0, 0)');assert.equal(style.outline,'none');
    await click('[aria-label="登录/同步账号"]');assert.equal(await evaluate('window.__layout.calls.filter(x=>x.command==="open_account_login").length'),1);
    await evaluate(`window.__layout.profile={loggedIn:true,name:'合成用户',email:'synthetic@example.test'};for(const h of window.__interactionBackend.handlers.values())if(h.event==='account://callback')h.callback({payload:{ok:true,message:'合成登录成功',profile:window.__layout.profile}});${frame}`);
    await waitFor('document.querySelector(".account-identity.signed-in")');
    await click('[aria-label="打开 ModelGhost 账户菜单"]');await waitFor('document.activeElement?.getAttribute("role")==="menuitem"');
    assert.equal(await evaluate('document.querySelectorAll(".sidebar-system-tray [role=menuitem]").length'),5);
    await screenshot(viewport.name+'-account');await escape();
    assert.equal(await evaluate('document.activeElement===document.querySelector(".account-identity")'),true);
    await click('.account-settings');await waitFor('document.querySelector(".modal-settings")');
    await screenshot(viewport.name+'-settings');await escape();await waitFor('!document.querySelector(".modal-settings")');
    await click('.branch-trigger');await waitFor('document.querySelector(".branch-menu")');
    await screenshot(viewport.name+'-branches');
    await click('.branch-option:not(.current)');await waitFor('document.querySelector(".branch-trigger")?.textContent.includes("feature/ui")');
    const call=await evaluate('window.__layout.calls.find(x=>x.command==="git_switch_branch")');assert.equal(call.args.repoPath,'D:/fixture/interaction-project');assert.equal(call.args.workspacePath,call.args.repoPath);
    await evaluate(`window.uiRefinement.dispatch({type:'UPDATE_SESSION',payload:{id:'polish',patch:{status:'run'}}});${frame}`);
    assert.equal(await evaluate('document.querySelector(".branch-trigger").disabled'),true);
    await evaluate(`window.uiRefinement.dispatch({type:'UPDATE_SESSION',payload:{id:'polish',patch:{status:'done'}}});window.uiRefinement.dispatch({type:'SET',payload:{sidebarCollapsed:true}});${frame}`);
    assert.equal(await evaluate('document.querySelector(".sidebar-system-tray").dataset.compact'),'true');
    await click('[aria-label="打开 ModelGhost 账户菜单"]');
    await evaluate(`document.querySelector('.account-menu-item.danger').click();${frame}`);await waitFor('document.querySelector(".account-identity.signed-out:not(:disabled)")');
    await screenshot(viewport.name+'-compact-tray');
    assert.deepEqual(await evaluate('window.__interactionBackend.unknown'),[]);
    report.checks.push({viewport,layout,style,account:'合成登录回调/菜单/设置/退出和收起侧栏入口通过',branch:'仅合成Git切换，授权参数与执行中禁用保持'});
  }
  // 仅合成后端验证失败恢复与路径隔离，不执行真实账号或Git写入。
  await evaluate(`window.__layout.profile={loggedIn:true,name:'合成用户',email:'synthetic@example.test',avatarUrl:'${origin}/missing-avatar.png'};for(const h of window.__interactionBackend.handlers.values())if(h.event==='account://callback')h.callback({payload:{ok:true,message:'合成状态更新',profile:window.__layout.profile}});${frame}`);
  await waitFor('document.querySelector(".account-identity.signed-in:not(:disabled)")');
  await evaluate(`document.querySelector('.account-identity-avatar img')?.dispatchEvent(new Event('error'));${frame}`);
  assert.equal(await evaluate('document.querySelector(".account-identity-avatar").textContent.trim()'),'合');
  await click('.account-identity');await waitFor('document.querySelector(".account-menu")');
  await evaluate(`window.__layout.failAccount=true;document.querySelector('.account-menu-item').click();${frame}`);
  await waitFor('document.querySelector(".account-identity-copy").textContent.includes("同步暂不可用")');
  assert.equal(await evaluate('!!document.querySelector(".account-identity.signed-in")'),true);
  await evaluate(`window.__layout.failAccount=false;document.querySelector('.account-menu-item').click();${frame}`);await waitFor('document.querySelector(".account-identity:not(:disabled)")');
  await evaluate(`document.querySelectorAll('.account-menu-item')[1].click();${frame}`);await waitFor('!document.querySelector(".account-menu")');
  await click('.account-identity');await waitFor('document.querySelector(".account-menu")');
  await evaluate(`document.querySelectorAll('.account-menu-item')[2].click();${frame}`);await waitFor('document.querySelector(".account-identity.signed-out:not(:disabled)")');
  const switched=await evaluate('window.__layout.calls.slice(-3).map(x=>x.command)');assert.ok(switched.includes('logout_account')&&switched.includes('open_account_login'));
  await evaluate(`window.__layout.failLogin=true;document.querySelector('.account-identity').click();${frame}`);await waitFor('document.querySelector(".account-identity:not(:disabled)")');
  await evaluate(`window.__layout.failLogin=false;window.__layout.profile={loggedIn:true,name:'合成用户'};for(const h of window.__interactionBackend.handlers.values())if(h.event==='account://callback')h.callback({payload:{ok:true,message:'合成状态更新',profile:window.__layout.profile}});${frame}`);
  await waitFor('document.querySelector(".account-identity.signed-in:not(:disabled)")');await click('.account-identity');
  await evaluate(`window.__layout.failLogout=true;document.querySelector('.account-menu-item.danger').click();${frame}`);await waitFor('document.querySelector(".account-identity.signed-in:not(:disabled)")');
  await escape();await evaluate('window.__layout.failLogout=false');
  await click('.branch-trigger');await click('[aria-label="新建分支"]');
  await evaluate(`const input=document.querySelector('[aria-label="新分支名称"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'feature/new');input.dispatchEvent(new Event('input',{bubbles:true}));${frame}`);
  await evaluate(`document.querySelector('.branch-create').requestSubmit();${frame}`);await waitFor('document.querySelector(".branch-trigger")?.textContent.includes("feature/new")');
  await click('.branch-trigger');const beforeDelete=await evaluate('window.__layout.calls.filter(x=>x.command==="git_delete_branch").length');
  await evaluate(`window.confirm=()=>false;document.querySelector('.branch-delete').click();${frame}`);
  assert.equal(await evaluate('window.__layout.calls.filter(x=>x.command==="git_delete_branch").length'),beforeDelete);
  await evaluate(`window.confirm=()=>true;document.querySelector('.branch-delete').click();${frame}`);
  assert.equal(await evaluate('window.__layout.calls.filter(x=>x.command==="git_delete_branch").length'),beforeDelete+1);
  await evaluate(`window.__layout.holdMutation=true;document.querySelector('.branch-option:not(.current)').click();${frame}`);await waitFor('window.__layout.pendingMutation');
  await evaluate(`window.__layout.current='other-main';window.uiRefinement.dispatch({type:'CREATE_SESSION',payload:{...window.uiRefinement.snapshot().sessions.work.find(x=>x.id==='polish'),id:'layout-other-project',title:'合成另一个项目',workspacePath:'D:/fixture/other-project',workspaceKind:'project'}});window.uiRefinement.dispatch({type:'SET',payload:{sessionId:'layout-other-project'}});${frame}`);
  await waitFor('document.querySelector(".branch-trigger")?.textContent.includes("other-main")');
  const revision=await evaluate('window.uiRefinement.snapshot().workspaceRevision');
  await evaluate(`window.__layout.pendingMutation();${frame}`);
  assert.equal(await evaluate('window.uiRefinement.snapshot().workspaceRevision'),revision);
  assert.equal(await evaluate('document.querySelector(".branch-trigger").textContent.includes("other-main")'),true);
  report.checks.push({edgeCases:'头像失败回退、账号同步失败/恢复、切换账号、浏览器失败、退出失败、官网跳转、新建分支、安全删除确认和跨项目迟到结果隔离通过'});
  const coverage = await command('Profiler.takePreciseCoverage');
  await writeFile(path.join(output,'coverage.json'),JSON.stringify(coverage.result.filter(item=>/AccountStatusBar|WorkspaceBranchControl|UserMessage|MessageList/.test(item.url))));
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
