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
const output = path.resolve(process.env.CODEGHOST_FEEDBACK_BROWSER_OUTPUT || path.join(app, '../.dgb-local/borderless-feedback-20261125/browser'));
await mkdir(output, { recursive: true });
const brands = ['OpenAI', 'Claude', 'DeepSeek', 'ZAI', 'Gemini', 'Qwen', 'Kimi', 'Minimax', 'Grok', 'Meta', 'Mistral'];
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom',
  plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
  optimizeDeps: { include: ['react', 'react-dom/client', ...brands.map(brand => '@lobehub/icons/es/' + brand + '/components/Mono')] },
  resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/borderless-feedback-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/borderless-feedback-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body><script type="module" src="/src/__tests__/ui-refinement.browser.tsx"></script></body></html>'));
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
    const state = window.__borderlessFeedback = { loggedIn: false, loginCalls: 0, submissions: 0, copied: '', finish: null };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { state.copied = text; } } });
    window.__TAURI_INTERNALS__.invoke = async (command, args={}) => {
      if (command === 'get_account_status') return {loggedIn:state.loggedIn,email:state.loggedIn?'synthetic@example.test':null};
      if (command === 'open_account_login') { state.loginCalls++; return; }
      if (command === 'plugin:dialog|open') return ['D:/fixture/screenshot.png'];
      if (command === 'submit_feedback') { state.submissions++; return new Promise((resolve,reject)=>{state.finish=ok=>ok?resolve({id:'synthetic-receipt'}):reject(Error('合成断网，草稿保留'));}); }
      if (command === 'discover_project_check_report') return {checks:[],unavailable:[]};
      if (command === 'lsp_disconnect_all') return null;
      if (command === 'model_trace_status') return {mode:'off',retentionDays:30,directory:'D:/fixture/log',fileCount:0,totalBytes:0,maxTotalBytes:33554432,maxFiles:128};
      return original(command,args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  ` });
  const frame = 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))';
  async function waitFor(expression) {
    await evaluate(`new Promise((resolve,reject)=>{const deadline=Date.now()+20000;function check(){if(${expression}){resolve(true);return}if(Date.now()>deadline){reject(Error('界面等待超时'));return}setTimeout(check,30)}check()})`);
  }
  for (const viewport of [{ name: 'wide-dark', width: 1600, height: 1000, zoom: 1, theme: 'dark' },
    { name: 'compact-light', width: 1280, height: 1000, zoom: 1, theme: 'light' },
    { name: 'wide-125', width: 1600, height: 1000, zoom: 1.25, theme: 'dark' }]) {
    await command('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    await command('Page.navigate', { url: origin + '/borderless-feedback-preview' });
    await waitFor('window.uiRefinement?.ready && document.querySelector("#chatInput")');
    await evaluate(`document.documentElement.style.zoom='${viewport.zoom}';window.uiRefinement.dispatch({type:'SET',payload:{themeMode:'${viewport.theme}'}});${frame}`);
    await evaluate(`window.uiRefinement.dispatch({type:'UPDATE_SESSION',payload:{id:'polish',patch:{messages:[
      {t:'user',id:'short',text:'继续开发下一个版本',time:'12:00'},
      {t:'agent',id:'reply',text:'已整理本次界面修改，操作详情可以按需查看。'},
      {t:'user',id:'long',text:'保留所有消息操作，并确认长文本不会被工具栏遮住。\\n\\n'+ '这是一条用于验证换行与排版的合成记录。'.repeat(12),time:'12:01'}]}}});${frame}`);
    await waitFor('document.querySelectorAll(".user-message-footer .message-actions").length===2');
    const bubbles = await evaluate(`[...document.querySelectorAll('.msg-user:not(.is-editing) > .bubble')].map(e=>{const c=getComputedStyle(e),t=e.querySelector('.response-markdown').getBoundingClientRect(),f=e.parentElement.querySelector('.user-message-footer').getBoundingClientRect();return {border:c.borderWidth,shadow:c.boxShadow,radius:parseFloat(c.borderTopLeftRadius),padding:parseFloat(c.paddingLeft),overlap:f.top<t.bottom-1,buttons:e.parentElement.querySelectorAll('.message-actions button').length,opacity:getComputedStyle(e.parentElement.querySelector('.message-actions')).opacity,overflow:e.scrollWidth>e.clientWidth+1}})`);
    assert.ok(bubbles.every(x=>x.border==='0px'&&x.shadow==='none'&&!x.overlap&&!x.overflow&&x.buttons===5));
    assert.ok(bubbles.every(x=>Math.abs(x.radius-18)<.1&&Math.abs(x.padding-20)<.1));
    assert.ok(bubbles.every(x=>x.opacity==='0'));
    await screenshot(viewport.name+'-chat');
    await evaluate(`document.querySelector('.user-message-footer button[aria-label="复制正文"]').focus();${frame}`);
    await screenshot(viewport.name+'-chat-focus');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".user-message-footer .message-actions")).opacity'),'1');
    await evaluate(`document.querySelector('.user-message-footer button[aria-label="复制正文"]').click();${frame}`);
    assert.equal(await evaluate('window.__borderlessFeedback.copied'),'继续开发下一个版本');
    await evaluate(`document.querySelector('.user-message-footer button[aria-label="编辑并重发"]').click();${frame}`);
    assert.equal(await evaluate('document.querySelector(".msg-user.is-editing .bubble").getBoundingClientRect().width>document.querySelector(".msg-user.is-editing").getBoundingClientRect().width*.95'),true);
    assert.equal(await evaluate('document.querySelector(".msg-user.is-editing .user-message-footer") === null'),true);
    await evaluate(`document.querySelector('.msg-user.is-editing [aria-label="取消"]').click();${frame}`);
    assert.equal(await evaluate('document.querySelectorAll(".msg-user.is-editing").length'),0);
    report.checks.push({viewport,bubbles,chat:'复制、焦点与编辑取消保持有效；重试和分叉未触发模型'});

    await evaluate(`window.uiRefinement.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'feedback'}});${frame}`);
    await waitFor('document.querySelector(".feedback-account[data-signed-in=false]") && document.querySelector(".feedback-account .btn")');
    const account = await evaluate(`(()=>{const e=document.querySelector('.feedback-account'),c=getComputedStyle(e);return {border:c.borderWidth,shadow:c.boxShadow,bg:c.backgroundColor,fields:[...document.querySelectorAll('.feedback-field input,.feedback-field textarea,.feedback-field .bounded-select')].map(e=>{const c=getComputedStyle(e);return {border:c.borderWidth,shadow:c.boxShadow}}),disabled:document.querySelector('.feedback-actions button').disabled,checked:document.querySelector('.feedback-consent input').checked}})()`);
    assert.equal(account.border,'0px');assert.equal(account.shadow,'none');assert.equal(account.disabled,true);assert.equal(account.checked,false);
    assert.ok(account.fields.every(x=>x.border==='0px'&&x.shadow==='none'));
    const spacing = await evaluate(`(()=>{const first=document.querySelector('.feedback-fields-top'),label=first.querySelector('.feedback-field'),next=first.nextElementSibling,login=document.querySelector('.feedback-account .btn');return {labelGap:getComputedStyle(label).gap,childMargin:getComputedStyle(label).marginBottom,groupMargin:getComputedStyle(first).marginBottom,actualGap:(next.getBoundingClientRect().top-first.getBoundingClientRect().bottom)/Number(document.documentElement.style.zoom||1),underline:getComputedStyle(login).textDecorationLine}})()`);
    assert.equal(spacing.labelGap,'8px');assert.equal(spacing.childMargin,'0px');assert.equal(spacing.groupMargin,'24px');
    assert.ok(Math.abs(spacing.actualGap-24)<1);assert.equal(spacing.underline,'none');
    await screenshot(viewport.name+'-feedback');
    await evaluate(`document.querySelector('.feedback-account .btn').click();${frame}`);
    assert.equal(await evaluate('window.__borderlessFeedback.loginCalls'),1);
    await evaluate(`window.__borderlessFeedback.loggedIn=true;document.querySelector('[aria-label="刷新登录状态"]').click();${frame}`);
    await waitFor('document.querySelector(".feedback-account[data-signed-in=true]")');
    await evaluate(`import('/src/api/feedback.ts').then(f=>f.editFeedback({title:'界面反馈合成验证',content:'用于验证表单交互与隐私同意，不向任何真实服务发送。'}));${frame}`);
    assert.equal(await evaluate('document.querySelector(".feedback-actions button").disabled'),true);
    await evaluate(`document.querySelector('.feedback-consent input').focus();${frame}`);
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await command('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await evaluate(frame);
    assert.equal(await evaluate('document.querySelector(".feedback-consent input").checked'),true);
    assert.equal(await evaluate('document.querySelector(".feedback-actions button").disabled'),false);
    const checkbox = await evaluate(`(()=>{const e=document.querySelector('.feedback-consent-check');return {bg:getComputedStyle(e).backgroundColor,ring:getComputedStyle(e).boxShadow,check:getComputedStyle(e.querySelector('.ic')).opacity}})()`);
    assert.equal(checkbox.bg,'rgb(59, 130, 246)');assert.equal(checkbox.check,'1');assert.notEqual(checkbox.ring,'none');
    await evaluate(`document.querySelector('.feedback-attach').click();${frame}`);
    await waitFor('document.querySelectorAll(".feedback-files li").length===1');
    await evaluate(`document.querySelector('.feedback-field input').focus();${frame}`);
    await screenshot(viewport.name+'-feedback-focus');
    const field = await evaluate(`(()=>{const c=getComputedStyle(document.querySelector('.feedback-field input'));return {outline:c.outlineStyle,shadow:c.boxShadow,border:c.borderWidth}})()`);
    assert.equal(field.outline,'none');assert.equal(field.border,'0px');assert.ok(field.shadow.endsWith('0px 0px 0px 1px'));

    await evaluate(`document.querySelector('.feedback-field .bounded-select').focus();${frame}`);
    await evaluate(`document.querySelector('.feedback-field .bounded-select').click();${frame}`);
    await waitFor('document.querySelector(".feedback-settings [role=listbox]")');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".feedback-settings [role=listbox]")).borderWidth'),'0px');
    await screenshot(viewport.name+'-feedback-select');
    if (await evaluate('!!document.querySelector(".feedback-settings [role=listbox]")')) {
      await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    }
    await evaluate(frame);
    assert.equal(await evaluate('!!document.querySelector(".feedback-settings form")'),true);
    await evaluate(`document.querySelector('.feedback-settings form').requestSubmit();${frame}`);
    await waitFor('window.__borderlessFeedback.finish');
    assert.equal(await evaluate('document.querySelector(".feedback-settings fieldset").disabled'),true);
    assert.equal(await evaluate('document.querySelector(".feedback-attach").matches(":disabled")'),true);
    await evaluate(`window.__borderlessFeedback.finish(false);${frame}`);
    await waitFor('document.querySelector(".feedback-error")');
    assert.equal(await evaluate('document.querySelector(".feedback-field input").value'),'界面反馈合成验证');
    assert.equal(await evaluate('document.querySelector(".feedback-consent input").checked'),true);
    assert.equal(await evaluate('document.querySelectorAll(".feedback-files li").length'),1);
    assert.equal(await evaluate('window.__borderlessFeedback.submissions'),1);
    assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth+1'),false);
    assert.deepEqual(await evaluate('window.__interactionBackend.unknown'),[]);
    report.checks.push({viewport,account,field,checkbox,feedback:'未登录阻止提交、登录刷新、空格同意、附件、忙碌禁用与失败草稿保留；仅合成IPC'});
  }

  const coverage = await command('Profiler.takePreciseCoverage');
  await writeFile(path.join(output,'coverage.json'),JSON.stringify(coverage.result.filter(item=>/FeedbackSettings|MessageActions|Chat\.tsx/.test(item.url))));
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
