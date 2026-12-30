import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp, lstat, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

// 使用显式指定的现有浏览器和本轮隔离用户目录；不安装依赖、不读取个人浏览器配置。
const browserExe = process.env.CODEGHOST_BROWSER_EXE;
if (!browserExe || !path.isAbsolute(browserExe) || !(await lstat(browserExe)).isFile()) {
  throw new Error('CODEGHOST_BROWSER_EXE 必须指向获准的已有浏览器程序');
}
const app = fileURLToPath(new URL('../', import.meta.url));
const output = path.resolve(process.env.CODEGHOST_CHAT_NAVIGATION_OUTPUT || path.resolve(app, '../.dgb-local/chat-navigation-20261123'));
await mkdir(output, { recursive: true });
const reports = [];
const scenarioName = process.env.CODEGHOST_CHAT_BROWSER_SCENARIO || 'navigation';
assert.ok(['navigation', 'skill-learning', 'workbench', 'conversation-polish', 'execution-actions', 'thinking-tags', 'outcome-focus', 'settings-standard', 'review-aside', 'history-scroll'].includes(scenarioName), '不支持的合成浏览器场景');
const fixtureName = ['conversation-polish', 'execution-actions', 'thinking-tags', 'outcome-focus', 'settings-standard', 'review-aside', 'history-scroll'].includes(scenarioName) ? scenarioName : scenarioName === 'workbench' ? 'workbench' : scenarioName === 'skill-learning' ? 'skill-learning' : 'chat-navigation';
const reportName = scenarioName === 'execution-actions' ? '__executionActionsReport' : scenarioName === 'outcome-focus' ? '__outcomeFocusReport' : scenarioName === 'settings-standard' ? '__settingsStandardReport' : scenarioName === 'thinking-tags' ? '__thinkingTagsReport' : scenarioName === 'history-scroll' ? '__historyScrollReport' : scenarioName === 'review-aside' ? '__reviewAsideReport' : scenarioName === 'conversation-polish' ? '__conversationPolishReport' : scenarioName === 'workbench' ? '__workbenchReport' : scenarioName === 'skill-learning' ? '__skillLearningReport' : '__chatNavigationReport';
const server = await createServer({ root: app, configFile: false, envDir: false, appType: 'custom', plugins: [tailwindcss(), react()],
  cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
server.middlewares.use('/chat-navigation-preview', async (_request, response, next) => {
  try {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(await server.transformIndexHtml('/chat-navigation-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8">'
      + `<script>(${interactionBackendFixture.toString()})()</script>`
      + `<script type="module" src="/src/__tests__/${fixtureName}.browser.tsx"></script></html>`));
  } catch (cause) { next(cause); }
});

const pause = duration => new Promise(resolve => setTimeout(resolve, duration));
function protocol(url) {
  const socket = new WebSocket(url), pending = new Map(), listeners = new Map();
  let id = 0;
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const item = pending.get(message.id); if (!item) return;
      pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result);
    } else { for (const handler of listeners.get(message.method) || []) handler(message.params); }
  });
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true });
  });
  return { ready, on(method, handler) { listeners.set(method, [...listeners.get(method) || [], handler]); },
    send(method, params = {}) { return new Promise((resolve, reject) => {
      const sequence = ++id;
      const startupMethod = ['Page.navigate', 'Runtime.evaluate', 'Fetch.continueRequest'].includes(method);
      // 大型 Shell 的 V8 覆盖率/截图传输不属于产品交互耗时；单独限制采证等待。
      const evidenceMethod = ['Profiler.takePreciseCoverage', 'Debugger.enable', 'Debugger.getScriptSource', 'Page.captureScreenshot'].includes(method);
      const timeout = evidenceMethod ? 60000 : startupMethod ? 30000 : 12000;
      const timer = setTimeout(() => { pending.delete(sequence); reject(new Error(`浏览器协议超时：${method}`)); }, timeout);
      pending.set(sequence, { resolve, reject, timer }); socket.send(JSON.stringify({ id: sequence, method, params }));
    }); }, close() { socket.close(); for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('测试结束')); } pending.clear(); } };
}

async function scenario(viewport) {
  const profile = await mkdtemp(path.join(output, 'profile-'));
  let child, client, exited;
  const evidence = { viewport, status: 'running', errors: [], blocked: [], profile, profileRemoved: false };
  try {
    child = spawn(browserExe, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostic = ''; child.stderr.on('data', value => { diagnostic += value.toString(); });
    exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
    const deadline = Date.now() + 12000;
    let port;
    while (!port) {
      try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
      catch { if (Date.now() > deadline) throw new Error(`浏览器未就绪：${diagnostic.slice(-1000)}`); await pause(100); }
    }
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
    client = protocol(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await client.ready;
    await client.send('Page.enable'); await client.send('Runtime.enable');
    // 空页面阶段启用调试器，避免对已载入的大型 Shell 同步补发所有脚本事件。
    if (!['thinking-tags', 'outcome-focus', 'settings-standard'].includes(scenarioName)) await client.send('Debugger.enable');
    await client.send('Page.bringToFront');
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await client.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    client.on('Runtime.exceptionThrown', event => evidence.errors.push(event.exceptionDetails.text));
    if (scenarioName === 'settings-standard') client.on('Page.javascriptDialogOpening', event => {
      const discardDraft = event.type === 'confirm' && event.message === '当前密钥分组有未保存的修改，放弃修改并继续？';
      if (!discardDraft) evidence.errors.push('出现非预期确认：' + event.message);
      void client.send('Page.handleJavaScriptDialog', { accept: discardDraft }).catch(cause => evidence.errors.push(String(cause)));
    });
    if (scenarioName === 'settings-standard') client.on('Runtime.consoleAPICalled', event => {
      const value = event.args.map(arg => arg.value || arg.description || '').join(' ');
      if (value.includes('[settings-test]')) console.log(value);
      if (event.type === 'error') evidence.errors.push(value.slice(0, 1000));
    });
    client.on('Fetch.requestPaused', event => {
      const allowed = new URL(event.request.url).origin === origin;
      if (!allowed) evidence.blocked.push(event.request.url);
      void client.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId }
        : { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(cause => evidence.errors.push(String(cause)));
    });
    await client.send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    if (!['thinking-tags', 'outcome-focus', 'settings-standard'].includes(scenarioName)) {
      await client.send('Profiler.enable');
      await client.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    }
    await client.send('Page.navigate', { url: origin + '/chat-navigation-preview' + (['workbench', 'conversation-polish', 'execution-actions', 'thinking-tags', 'outcome-focus', 'settings-standard', 'review-aside', 'history-scroll'].includes(scenarioName) ? '?fixture=workbench' : '') });
    let result;
    const until = Date.now() + 60000;
    while (!result) {
      if (Date.now() > until) throw new Error('真实浏览器用例超过60秒，保留失败截图');
      const response = await client.send('Runtime.evaluate', { expression: `window.${reportName} || null`, returnByValue: true });
      result = response.result.value; if (!result) await pause(150);
    }
    result.errors = [...evidence.errors, ...result.errors];
    Object.assign(evidence, result);
    if (!['thinking-tags', 'outcome-focus', 'settings-standard'].includes(scenarioName)) {
    const coverage = await client.send('Profiler.takePreciseCoverage');
    coverage.sources = await Promise.all(coverage.result.filter(script =>
      /\/src\/(components\/(HistoryPage|useHistoryViewport|ContextMeter|ContextPopover|ParallelAgentGrid|ChatTaskNavigation|useExecutionDisclosure|DevelopmentActivity|ReasoningMarkdown|GitCommitView|ReviewFileWindow|ReviewFileLabel|ReviewGitFiles|ReviewFileIcon|TaskChanges|ChatLatestControl|SkillLearningPanel|PersonalWorkbench|WorkbenchRuntime|useCompanionCalendar|DesktopCompanion)|api\/(subAgents|subAgentProgress|explicitRules|sessionRules|skillLearning|memoryRecall|annualCoding|workbenchCalendar|workbenchState|workbenchReminders)|lib\/(chatHistoryViewport|conversationBlocks|chatTaskOutline|chatScrollFollow|reasoningMarkdown))\.[tj]sx?/.test(script.url))
      .map(async script => ({ scriptId: script.scriptId, url: script.url, ...(await client.send('Debugger.getScriptSource', { scriptId: script.scriptId })) })));
    await writeFile(path.join(output, `coverage-${viewport.width}.json`), JSON.stringify(coverage));
    }
    assert.equal(result.status, 'passed', result.errors.join('\n'));
    assert.deepEqual(evidence.errors, []);
    if (scenarioName === 'execution-actions') {
      for (const theme of ['dark', 'light']) {
        await client.send('Runtime.evaluate', { expression: `new Promise(resolve => { window.__interaction.dispatch({type:'SET',payload:{themeMode:'${theme}'}}); requestAnimationFrame(() => requestAnimationFrame(() => { document.querySelectorAll('.cg-action-prompt').item(document.querySelectorAll('.cg-action-prompt').length - 1)?.scrollIntoView({block:'center'}); resolve(); })); })`, awaitPromise: true });
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `actions-${viewport.width}-${theme}.png`), Buffer.from(shot.data, 'base64'));
      }
      for (const theme of ['dark', 'light']) for (const view of ['menu', 'limits']) {
        const captured = await client.send('Runtime.evaluate', { expression: `window.__wishCapture('${view}', '${theme}')`, awaitPromise: true });
        assert.equal(captured.exceptionDetails, undefined, '许愿模式采证失败：' + JSON.stringify(captured.exceptionDetails));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `wish-${view}-${viewport.width}-${theme}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    if (scenarioName === 'outcome-focus') {
      await client.send('Runtime.evaluate', { expression: "document.querySelector('.task-result-details > summary').focus()" });
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await client.send('Runtime.evaluate', { expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true });
      const opened = await client.send('Runtime.evaluate', { expression: "document.querySelector('.task-result-details').open", returnByValue: true });
      assert.equal(opened.result.value, true, '真实 Enter 未展开执行详情');
      const position = await client.send('Runtime.evaluate', { expression: "(() => { const button = document.querySelector('.task-result-details > .disclosure-collapse'); button.scrollIntoView({block:'center'}); const bounds=button.getBoundingClientRect(); return {x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2}; })()", returnByValue: true });
      await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...position.result.value });
      await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...position.result.value });
      await client.send('Runtime.evaluate', { expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true });
      const closed = await client.send('Runtime.evaluate', { expression: "document.querySelector('.task-result-details').open", returnByValue: true });
      assert.equal(closed.result.value, false, '真实鼠标未收起执行详情');
      evidence.checks.push('真实键盘Enter展开、鼠标点击底部收起');
      for (const theme of ['dark', 'light']) {
        await client.send('Runtime.evaluate', { expression: `new Promise(resolve => { window.__interaction.dispatch({type:'SET',payload:{themeMode:'${theme}'}}); requestAnimationFrame(() => requestAnimationFrame(resolve)); })`, awaitPromise: true });
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `outcome-${viewport.width}-${theme}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    if (scenarioName === 'settings-standard') {
      for (const theme of ['dark', 'light']) for (const tab of ['models', 'about', 'language', 'mcp', 'diagnostics', 'recovery']) {
        const captured = await client.send('Runtime.evaluate', { expression: `window.__settingsStandardCapture('${tab}', '${theme}')`, awaitPromise: true });
        assert.equal(captured.exceptionDetails, undefined, '设置页采证失败');
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `settings-${viewport.width}-${tab}-${theme}.png`), Buffer.from(shot.data, 'base64'));
      }
      await client.send('Runtime.evaluate', { expression: `window.__settingsStandardCapture('general', 'dark')`, awaitPromise: true });
      const before = await client.send('Runtime.evaluate', { expression: `(() => { const button = [...document.querySelectorAll('.settings-disclosure-trigger')].find(element => element.textContent.trim() === '专业配置'); button.focus(); return button.getAttribute('aria-expanded'); })()`, returnByValue: true });
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
      await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await client.send('Runtime.evaluate', { expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', awaitPromise: true });
      const after = await client.send('Runtime.evaluate', { expression: `[...document.querySelectorAll('.settings-disclosure-trigger')].find(element => element.textContent.trim() === '专业配置').getAttribute('aria-expanded')`, returnByValue: true });
      assert.notEqual(before.result.value, after.result.value, '真实键盘 Enter 未切换 Accordion');
      evidence.checks.push('真实键盘 Enter 切换 Accordion');
    }
    if (scenarioName === 'history-scroll') {
      for (const theme of ['dark', 'light']) {
        const captured = await client.send('Runtime.evaluate', { expression: `window.__historyScrollCapture('${theme}')`, awaitPromise: true });
        assert.equal(captured.exceptionDetails, undefined, '历史加载采证失败：' + JSON.stringify(captured.exceptionDetails));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `history-${viewport.width}-${theme}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    if (scenarioName === 'review-aside') {
      for (const theme of ['dark', 'light']) for (const view of ['list', 'diff', 'meter', 'parallel']) {
        const captured = await client.send('Runtime.evaluate', { expression: `window.__reviewAsideCapture('${view}', '${theme}')`, awaitPromise: true });
        assert.equal(captured.exceptionDetails, undefined, '采证定位失败：' + JSON.stringify(captured.exceptionDetails));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `review-${viewport.width}-${theme}-${view}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    if (scenarioName === 'conversation-polish' || scenarioName === 'thinking-tags') {
      for (const theme of ['dark', 'light']) {
        await client.send('Runtime.evaluate', { expression: `new Promise(resolve => { window.__interaction.dispatch({ type: 'SET', payload: { themeMode: '${theme}' } }); requestAnimationFrame(() => requestAnimationFrame(resolve)); })`, awaitPromise: true });
        await client.send('Runtime.evaluate', { expression: `new Promise(resolve => { const viewport = document.querySelector('.chat-scroll'); viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true })); viewport.scrollTop = 0; document.querySelector('.reasoning-content').scrollTop = 0; requestAnimationFrame(() => requestAnimationFrame(resolve)); })`, awaitPromise: true });
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `polish-${viewport.width}-${theme}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    if (scenarioName !== 'navigation') { return; }
    await client.send('Runtime.evaluate', { expression: `new Promise(resolve => {
      document.querySelector('[aria-label="展开任务导航"]').click();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
    })`, awaitPromise: true });
    const point = await client.send('Runtime.evaluate', { expression: `(() => {
      const element = document.querySelector('.chat-task-list [aria-current="location"]');
      const bounds = element.getBoundingClientRect();
      return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    })()`, returnByValue: true });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point.result.value });
    await pause(250);
    const tooltip = await client.send('Runtime.evaluate', { expression: 'document.querySelector("[role=tooltip]")?.textContent || ""', returnByValue: true });
    assert.match(tooltip.result.value, /合成任务/, '真实鼠标悬停没有显示对话标题');
    const hover = await client.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(output, `chat-${viewport.width}-hover.png`), Buffer.from(hover.data, 'base64'));
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: viewport.width / 2, y: viewport.height - 80 });
    await pause(80);
  } catch (cause) { evidence.status = 'failed'; evidence.errors.push(String(cause?.stack || cause)); }
  finally {
    if (client) {
      try {
        const shot = await client.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(output, `chat-${viewport.width}-${evidence.status}.png`), Buffer.from(shot.data, 'base64'));
        await client.send('Browser.close');
      } catch (cause) { evidence.closeNotice = String(cause); }
      client.close();
    }
    if (child) {
      const stopped = await Promise.race([exited.then(() => true), pause(4000).then(() => false)]);
      if (!stopped) { child.kill(); await exited; }
    }
    // 仅移除本轮新建、真实路径一致的隔离浏览器目录，不触及用户配置。
    if (path.dirname(profile) === output && (await realpath(profile)) === profile && !(await lstat(profile)).isSymbolicLink()) {
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); evidence.profileRemoved = true;
    }
    reports.push(evidence);
    await writeFile(path.join(output, 'browser-report.json'), JSON.stringify(reports, null, 2));
  }
}

try {
  await server.listen();
  await server.warmupRequest(`/src/__tests__/${fixtureName}.browser.tsx`);
  if (scenarioName === 'workbench') { await server.warmupRequest('/src/components/PersonalWorkbench.tsx'); }
  const widths = process.env.CODEGHOST_CHAT_BROWSER_WIDTHS
    ? process.env.CODEGHOST_CHAT_BROWSER_WIDTHS.split(',').map(Number) : [1600, 1280];
  assert.ok(widths.length > 0 && widths.every(width => [1600, 1280].includes(width)), '仅支持既有桌面测试尺寸');
  for (const width of widths) await scenario({ width, height: 1000 });
}
finally { await server.close(); }
console.log(JSON.stringify(reports, null, 2));
assert.ok(reports.every(report => report.status === 'passed'), '真实浏览器用例存在失败，详见本轮回执');
