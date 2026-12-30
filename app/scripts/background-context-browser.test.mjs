import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_BACKGROUND_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'release-background-context-20261104', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell/设置/上下文组件，合成更新IPC与会话流；不替换当前程序、不调用付费模型', checks: [], errors: [], external: [] };
let server, browser, context, page;
const warningOnly = process.argv.includes('--warning-only');
const check = async (name, run) => {
  if (warningOnly && !name.startsWith('指令异常及历史验证警告')) return;
  if (process.argv.includes('--project-only') && !name.startsWith('项目文件、内容')) return;
  console.log('CHECK ' + name); await run(); report.checks.push(name);
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), plugins: [tailwindcss(), react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/background-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/background-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/background-context.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const ready = await fetch(origin + '/background-preview', { signal: AbortSignal.timeout(15000) });
  assert.equal(ready.status, 200); await ready.text();
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const restoredDisk = sessionStorage.getItem('codeghost.background-restart');
    if (restoredDisk) for (const [key, value] of JSON.parse(restoredDisk)) window.__interactionBackend.disk.set(key, value);
    const nativeInvoke = window.__TAURI_INTERNALS__.invoke;
    const fixture = { calls: [], finish: undefined, cancelled: false, read: false, failDownload: false, searches: [], oldResolved: false };
    fixture.contextRequests = [];
    fixture.contextLeases = new Set();
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      if (!fixture.contextRun || !String(input).startsWith('https://context.example.test/')) return originalFetch(input, options);
      fixture.contextRequests.push(JSON.parse(String(options.body)));
      if (fixture.manualCompaction) {
        if (fixture.manualCompaction === 'pending') await new Promise(resolve => { fixture.finishCompaction = resolve; });
        const summary = { choices: [{ delta: { content: '手动整理合成摘要' }, finish_reason: 'stop' }], usage: { prompt_tokens: 130, completion_tokens: 10 } };
        return new Response('data: ' + JSON.stringify(summary) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      if (fixture.contextRequests.length > 1) return new Response('合成读取成功后的模型请求失败', { status: 400 });
      const event = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'desktop-context-read', type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/context.ts' }) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 120, completion_tokens: 10 } };
      return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    window.__backgroundIpc = fixture;
    fixture.progress = payload => { for (const item of window.__interactionBackend.handlers.values()) if (item.event === 'codeghost://update-progress') item.callback({ event: item.event, id: 1, payload }); };
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      fixture.calls.push(command);
      if (fixture.contextRun && command === 'get_api_key') return 'synthetic-context-key';
      if (fixture.contextRun && command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: id === 'oneapi' }));
      if (fixture.contextRun && command === 'read_file') return { success: true, data: 'DESKTOP_INTERRUPTED_ANCHOR'.repeat(300) };
      if (fixture.contextRun && command === 'read_project_instructions') return [];
      if (fixture.contextRun && command === 'workspace_lock_acquire') {
        if (fixture.contextLeases.size) throw new Error('合成工作区锁已被占用');
        fixture.contextLeases.add('context-lease'); return 'context-lease';
      }
      if (fixture.contextRun && command === 'workspace_lock_release') {
        if (!fixture.contextLeases.delete(args.leaseId)) throw new Error('合成工作区锁不存在');
        return null;
      }
      if (command === 'search_files') {
        fixture.searches.push({ command, ...args });
        if (args.query === 'old') { await new Promise(resolve => setTimeout(resolve, 800)); fixture.oldResolved = true; }
        if (args.query === 'failed') throw '合成文件搜索失败';
        return [{ relative_path: `src/${args.query}.ts`, path: args.workspacePath + `/src/${args.query}.ts`, file_name: args.query + '.ts', is_dir: false, size: 20 }];
      }
      if (command === 'search_content') {
        fixture.searches.push({ command, ...args });
        return { success: true, data: [{ path: 'src/math.ts', line: 12, text: 'const sample = a+b[0];' }], search_summary: { note: '合成有界文本检索，跳过依赖目录。' } };
      }
      if (command === 'search_symbols') { fixture.searches.push({ command, ...args }); return [{ relative_path: 'src/math.ts', name: 'calculate', line: 7, signature: 'function calculate()', kind: 'function' }]; }
      if (command === 'codeghost_update_capability') return { supported: true, reason: '' };
      if (command === 'download_codeghost_update') {
        fixture.cancelled = false;
        await new Promise(resolve => { fixture.finish = resolve; });
        if (fixture.cancelled) throw '下载已取消';
        if (fixture.failDownload) throw '合成下载断开';
        return { version: '99.0.0.999', sha256: 'a'.repeat(64), bytes: 62000000 };
      }
      if (command === 'install_codeghost_update') return null;
      if (command === 'cancel_codeghost_update') { fixture.cancelled = true; fixture.finish?.(); return null; }
      if (command === 'plugin:http|fetch') { fixture.read = false; return 7; }
      if (command === 'plugin:http|fetch_send') return { status: 200, statusText: 'OK', url: 'https://modelghost.cn/api/public/client-config/codeghost', headers: [['content-type', 'application/json']], rid: 8 };
      if (command === 'plugin:http|fetch_read_body') {
        if (fixture.read) return [1]; fixture.read = true;
        const body = { code: 0, data: { product: 'codeghost', docs_url: 'https://modelghost.cn/codeghost-docs.html', changelog_url: 'https://modelghost.cn/changelog.html', support_url: 'https://modelghost.cn/contact.html', privacy_url: 'https://modelghost.cn/privacy.html',
          release: { channel: 'preview', version: '99.0.0.999', published: true, download_url: 'https://modelghost.cn/downloads/CodeGhost.exe', sha256: 'a'.repeat(64), format: 'portable-exe', signed: false, released_at: '2026-11-04T00:00:00Z' } } };
        return [...new TextEncoder().encode(JSON.stringify(body)), 0];
      }
      if (command.startsWith('plugin:http|fetch_cancel')) return null;
      return nativeInvoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  page.on('crash', () => console.error('桌面测试渲染进程意外退出'));
  page.on('requestfailed', request => console.error('测试请求失败', request.url(), request.failure()?.errorText));
  page.setDefaultTimeout(30000);
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/background-preview', { waitUntil: 'domcontentloaded', timeout: 60000 }); await page.locator('#chatInput').waitFor();
  const input = page.locator('#chatInput');
  const notice = page.getByRole('button', { name: '查看后台更新', exact: true });
  const detail = page.getByRole('region', { name: '后台更新详情' });
  const composition = page.getByRole('region', { name: '上下文用量明细' });
  await check('项目文件、内容和符号可直接搜索；组件按需展示，迟到结果不覆盖新查询', async () => {
    assert.equal(await page.locator('.ctrl-workspace .project-language-status').count(), 0);
    await input.fill('检查计算逻辑');
    await page.getByRole('button', { name: '项目搜索与组件', exact: true }).click();
    const tools = page.getByRole('dialog', { name: '当前项目工具' });
    const search = tools.getByRole('searchbox', { name: '搜索当前项目', exact: true });
    const componentsBefore = await page.evaluate(() => window.__backgroundIpc.calls.filter(command => command === 'discover_project_check_report').length);
    await search.fill('old'); await page.waitForFunction(() => window.__backgroundIpc.searches.some(item => item.query === 'old'));
    await search.fill('new'); await tools.getByText('src/new.ts', { exact: true }).waitFor();
    await page.waitForFunction(() => window.__backgroundIpc.oldResolved);
    assert.equal(await tools.getByText('src/old.ts', { exact: true }).count(), 0);
    await search.press('Enter');
    await tools.getByRole('button', { name: '移除 src/new.ts' }).waitFor();
    await tools.getByRole('button', { name: '文件内容', exact: true }).click();
    await search.fill('a+b[0]'); await tools.getByText('src/math.ts:12', { exact: true }).waitFor();
    const content = await page.evaluate(() => window.__backgroundIpc.searches.filter(item => item.command === 'search_content').at(-1));
    assert.equal(content.pattern, 'a\\+b\\[0\\]'); assert.equal(content.workspacePath, 'D:/fixture/interaction-project'); assert.equal(content.maxResults, 50);
    await search.press('Enter');
    await tools.getByRole('button', { name: '代码符号', exact: true }).click();
    await search.fill('calculate'); await tools.getByText('src/math.ts:7', { exact: true }).waitFor();
    await tools.getByRole('button', { name: '刷新代码索引', exact: true }).click();
    await tools.getByText('0 个源码文件 · 0 个符号', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__backgroundIpc.calls.filter(command => command === 'discover_project_check_report').length), componentsBefore);
    for (const [width, height, zoom] of [[1440, 960, '1'], [1024, 720, '1'], [1440, 960, '1.25']]) {
      await page.setViewportSize({ width, height }); await page.locator('html').evaluate((element, value) => { element.style.zoom = value; }, zoom);
      const box = await tools.boundingBox(); assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1);
    }
    await page.locator('html').evaluate(element => { element.style.zoom = ''; }); await page.setViewportSize({ width: 1440, height: 960 });
    await search.press('Enter');
    await tools.getByRole('button', { name: '移除 src/math.ts:12' }).click();
    await tools.screenshot({ animations: 'disabled', path: path.join(output, 'project-selection.png') });
    await search.press('Control+Enter');
    await tools.waitFor({ state: 'detached' });
    const chips = page.locator('.composer .file-reference-chip');
    await chips.nth(1).waitFor();
    assert.deepEqual(await chips.locator(':scope > span:last-of-type').allTextContents(), ['new.ts', 'math.ts:7']);
    assert.equal(await input.inputValue(), '检查计算逻辑');
    await page.locator('#chatInput:focus').waitFor({ timeout: 3000 });
    await page.keyboard.press('Control+z');
    await chips.first().waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), '检查计算逻辑');
    await input.fill('');
    await page.getByRole('button', { name: '项目搜索与组件', exact: true }).click();
    await tools.screenshot({ animations: 'disabled', path: path.join(output, 'project-empty.png') });
    await tools.getByRole('button', { name: '语言与本机组件', exact: true }).click();
    await page.waitForFunction(previous => window.__backgroundIpc.calls.filter(command => command === 'discover_project_check_report').length > previous, componentsBefore);
    await tools.getByRole('button', { name: '重新识别本机组件' }).waitFor();
    await tools.screenshot({ animations: 'disabled', path: path.join(output, 'topbar-project-tools.png') });
    await page.keyboard.press('Escape'); assert.equal(await tools.count(), 0);
    await page.locator('.project-tools-trigger:focus').waitFor({ timeout: 3000 });
    await page.getByRole('button', { name: '项目搜索与组件', exact: true }).click(); await search.fill('failed');
    await tools.getByRole('alert').getByText('合成文件搜索失败', { exact: false }).waitFor();
    await page.evaluate(() => window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: { workspacePath: 'D:/fixture/other-project' } } }));
    await tools.waitFor({ state: 'detached' }); await page.getByRole('button', { name: '项目搜索与组件', exact: true }).click();
    assert.equal(await search.inputValue(), ''); assert.equal(await tools.getByRole('alert').count(), 0);
    await tools.getByRole('button', { name: '关闭项目工具', exact: true }).click();
    await page.evaluate(() => window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: { workspacePath: 'D:/fixture/interaction-project' } } }));
  });
  await check('上下文构成展示保留累计估算，最近请求输入仅作参考', async () => {
    await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
    assert.equal(await composition.locator('li').count(), 6);
    for (const label of ['消息', '系统工具', '技能', '系统提示词', 'MCP 工具', '其他']) assert.ok((await composition.textContent()).includes(label));
    assert.match(await composition.textContent(), /当前会话保留的累计上下文/); assert.match(await composition.textContent(), /最近请求输入：2.4K Token/);
    assert.equal(await composition.locator('header strong').innerText(), '累计上下文');
    assert.equal(await composition.locator('details').getAttribute('open'), null);
    assert.equal(await composition.getByText('最近请求输入：2.4K Token', { exact: false }).isVisible(), false);
    await composition.getByText('用量与记忆详情', { exact: true }).click();
    assert.equal(await composition.getByText('最近请求输入：2.4K Token', { exact: false }).isVisible(), true);
    await composition.getByText('用量与记忆详情', { exact: true }).click();
    const widths = await composition.locator('.context-usage-bar > i').evaluateAll(elements => elements.map(element => parseFloat(element.style.width)));
    assert.ok(Math.abs(widths.reduce((sum, value) => sum + value, 0) - 100) < 0.0001);
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', '1'], [1024, 720, 'light', '1'], [1440, 960, 'dark', '1.25']]) {
      await page.setViewportSize({ width, height }); await page.locator('#app').evaluate((element, value) => { element.dataset.theme = value; }, theme);
      await page.locator('html').evaluate((element, value) => { element.style.zoom = value; }, zoom);
      const box = await composition.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
      await composition.screenshot({ path: path.join(output, `composition-${width}-${theme}-${zoom}.png`) });
    }
    await page.locator('html').evaluate(element => { element.style.zoom = ''; }); await page.setViewportSize({ width: 1440, height: 960 });
    await composition.getByRole('button', { name: '收起上下文用量' }).click();
    await page.getByRole('button', { name: '查看上下文用量' }).click();
    await composition.getByRole('button', { name: '调整上下文上限' }).click();
    await page.getByRole('dialog', { name: '对话上限' }).waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '查看上下文用量');
  });
  await check('切换旧会话由本会话历史恢复估算，不沿用其他会话或假造系统开销', async () => {
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { sessionId: 'context-empty' } }));
    await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
    assert.match(await composition.textContent(), /从本会话保存的历史[\s\S]*旧版未保存/); assert.equal(await composition.locator('li').count(), 6);
    assert.doesNotMatch(await composition.textContent(), /2\.4K/);
    assert.equal(await composition.locator('li').filter({ hasText: '系统工具' }).locator('.context-usage-count').innerText(), '—');
    assert.match(await composition.locator('[aria-label="自动压缩状态"]').textContent(), /文本对话已启用[\s\S]*不再按轮数或固定百分比提前整理/);
    await composition.screenshot({ path: path.join(output, 'restored-history.png') });
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { sessionId: 'context-main' } }));
  });
  await check('40次上下文快照同步更新不写历史，显式flush合并保存最后一份', async () => {
    const result = await page.evaluate(async () => {
      await window.__background.flush();
      const before = window.__interactionBackend.kvWrites.filter(key => key === 'codeghost.sessions').length;
      const usage = window.__background.snapshot().sessions.work[0].contextUsage;
      for (let index = 0; index < 40; index++) {
        window.__background.dispatch({ type: 'SET_SESSION_CONTEXT_USAGE', payload: { mode: 'work', id: 'context-main', usage: { ...usage, reportedTotal: 2361 + index } } });
      }
      const immediateWrites = window.__interactionBackend.kvWrites.filter(key => key === 'codeghost.sessions').length - before;
      await window.__background.flush();
      const flushedWrites = window.__interactionBackend.kvWrites.filter(key => key === 'codeghost.sessions').length - before;
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: { status: 'done' } } });
      await window.__background.flush();
      return { immediateWrites, flushedWrites, saved: JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions')).work[0].contextUsage };
    });
    assert.equal(result.immediateWrites, 0); assert.equal(result.flushedWrites, 1); assert.equal(result.saved.reportedTotal, 2400);
  });
  await check('重新进入平台仍恢复本会话请求统计、历史估算与自动压缩说明', async () => {
    await page.evaluate(() => sessionStorage.setItem('codeghost.background-restart', JSON.stringify([...window.__interactionBackend.disk])));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForFunction(() => !!window.__background);
    await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
    assert.match(await composition.textContent(), /最近请求输入：2.4K Token/);
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { sessionId: 'context-empty' } }));
    await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
    assert.match(await composition.textContent(), /从本会话保存的历史[\s\S]*旧版未保存/);
    assert.match(await composition.locator('[aria-label="自动压缩状态"]').textContent(), /文本对话已启用/);
    await composition.screenshot({ path: path.join(output, 'after-restart.png') });
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { sessionId: 'context-main' } }));
  });
  await check('生成模型明确提示仅发送确认的提示词，已保存压缩摘要不会被误报为丢失', async () => {
    await page.evaluate(() => {
      window.__background.dispatch({ type: 'SET', payload: { sessionId: 'context-empty', model: 'gpt-image-1.5', providerId: 'openai', modelSelectionExplicit: true } });
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-empty', patch: {
        memory: { text: '合成已保存摘要：保留蓝色规则，尚未验证。', turnAt: 3, updatedAt: '2026-11-04T07:00:00Z', foldedMessages: 4, degraded: true },
      } } });
    });
    await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
    assert.match(await composition.textContent(), /最近整理发生在第 3 轮[\s\S]*当前使用本地摘录/);
    assert.match(await composition.textContent(), /直连生成只发送本次确认的提示词[\s\S]*切回文本模型/);
    await composition.screenshot({ path: path.join(output, 'generation-context-boundary.png') });
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { sessionId: 'context-main', model: 'fixture-model', modelSelectionExplicit: false } }));
  });
  await check('执行中工具结果与流式输出计入主读数，旧请求与完成态不串入', async () => {
    await page.keyboard.press('Escape');
    const values = await page.evaluate(() => {
      const session = window.__background.snapshot().sessions.work.find(item => item.id === 'context-main');
      window.__liveContextRestore = structuredClone(session);
      const startedAt = new Date().toISOString();
      const usage = { ...session.contextUsage, categories: { ...session.contextUsage.categories, systemTools: session.contextUsage.categories.systemTools + 45000 },
        estimatedTotal: session.contextUsage.estimatedTotal + 45000, reportedTotal: 1, observedAt: Date.parse(startedAt), containsMedia: true };
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: {
        status: 'run', badge: ['run', '执行中'], startedAt, streamText: '正在分析项目', contextUsage: usage,
        recordedUsage: { input: 1200000, output: 3000, estimated: true } } } });
      return { expected: usage.estimatedTotal + Math.ceil('正在分析项目'.length / 4) + 4 };
    });
    await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
    const total = await composition.locator('.context-usage-total b').innerText();
    assert.ok(total.includes(+(values.expected / 1000).toFixed(2) + 'K'));
    assert.equal(await composition.locator('details').getAttribute('open'), null);
    await composition.screenshot({ path: path.join(output, 'live-cumulative-context.png') });
    await composition.getByText('用量与记忆详情', { exact: true }).click();
    assert.match(await composition.textContent(), /含估算/);
    assert.match(await composition.textContent(), /图片使用粗估值/);
    await composition.getByText('用量与记忆详情', { exact: true }).click();
    await page.evaluate(() => {
      const current = window.__background.snapshot().sessions.work.find(item => item.id === 'context-main');
      const usage = current.contextUsage;
      window.__background.dispatch({ type: 'SET_SESSION_CONTEXT_USAGE', payload: { mode: 'work', id: current.id, usage: { ...usage,
        categories: { ...usage.categories, systemTools: usage.categories.systemTools + 180000 }, estimatedTotal: usage.estimatedTotal + 180000 } } });
    });
    assert.equal(await composition.locator('.context-usage-status strong').innerText(), '按窗口压力触发');
    assert.equal(await composition.getByRole('progressbar').getAttribute('aria-valuenow'), '100');
    await composition.screenshot({ path: path.join(output, 'context-pressure-before-compaction.png') });
    await page.evaluate(() => {
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: window.__liveContextRestore } });
      delete window.__liveContextRestore;
    });
    await page.keyboard.press('Escape');
  });
  await check('多轮新增工具原文后累计增长，最近请求变小和重新进入均不归零', async () => {
    await page.keyboard.press('Escape');
    const result = await page.evaluate(async () => {
      const current = window.__background.snapshot().sessions.work.find(session => session.id === 'context-main');
      const before = window.__background.context(current.contextUsage, current).estimatedTotal;
      const messages = [...current.messages];
      for (let turn = 0; turn < 2; turn++) messages.push({ t: 'user', text: '继续第' + turn + '轮' },
        { t: 'text', text: '已读取第' + turn + '轮', contextMessages: [{ role: 'assistant', content: '已读取第' + turn + '轮', toolExchange: [{
          call: { id: 'turn-' + turn, name: 'read_file', arguments: { path: 'src/fixture.ts' } }, content: 'BROWSER_TOOL_ANCHOR'.repeat(2400), isError: false,
        }] }] });
      messages.push({ id: 'recent-user', t: 'user', text: '继续保留最近这轮' },
        { id: 'recent-reply', t: 'text', text: '合成最新回复' });
      const usage = { ...current.contextUsage, reportedTotal: 1 };
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: current.id, patch: { messages, contextUsage: usage } } });
      await window.__background.flush();
      return { before, after: window.__background.context(usage, { ...current, messages }).estimatedTotal };
    });
    assert.ok(result.after > result.before); report.cumulative = result;
    const readout = await page.locator('.ctx-summary .ctx-val b').innerText();
    await page.getByRole('button', { name: '查看上下文用量' }).click();
    assert.match(await composition.textContent(), /最近请求输入：1 Token/);
    await page.evaluate(() => sessionStorage.setItem('codeghost.background-restart', JSON.stringify([...window.__interactionBackend.disk])));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForFunction(() => !!window.__background);
    assert.equal(await page.locator('.ctx-summary .ctx-val b').innerText(), readout);
    await page.getByRole('button', { name: '查看上下文用量' }).click();
    await composition.screenshot({ path: path.join(output, 'cumulative-after-restart.png') });
    await page.keyboard.press('Escape');
  });
  await check('超出可用预算才整理；面板内按需查看，重启仍保留原文和摘要', async () => {
    const result = await page.evaluate(async () => {
      const current = window.__background.snapshot().sessions.work.find(session => session.id === 'context-main');
      window.__background.dispatch({ type: 'SET', payload: { ctxMax: 10000 } });
      const prepared = await window.__background.prepare({ text: '继续' }, { session: current, providerId: 'fixture', model: 'fixture', maxContextTokens: 10000 }, {
        persist: patch => window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: current.id, patch } }),
        notify: () => undefined,
        compact: async () => ({ text: '合成模型整理，保留 BROWSER_TOOL_ANCHOR 与目标，不调用真实供应商', degraded: false }),
      });
      await window.__background.flush();
      const saved = JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions')).work.find(session => session.id === current.id);
      return { folded: prepared.folded, memory: prepared.memory, after: window.__background.context(current.contextUsage, prepared).estimatedTotal,
        originalsIntact: JSON.stringify(saved.messages) === JSON.stringify(current.messages),
        latestIntact: prepared.history.some(message => message.content === '继续保留最近这轮'), count: saved.messages.length };
    });
    assert.ok(result.folded.count > 0); assert.ok(result.memory.beforeTokens > result.memory.inputBudget);
    assert.ok(result.after < result.memory.inputBudget); assert.ok(result.originalsIntact); assert.ok(result.latestIntact);
    report.compaction = result;
    assert.equal(await page.getByText(/最近整理发生|机械折叠/).count(), 0);
    const openDetails = async () => {
      await page.getByRole('button', { name: '查看上下文用量' }).click(); await composition.waitFor();
      await composition.getByText('用量与记忆详情', { exact: true }).click();
      const details = await composition.innerText();
      assert.match(details, /最近整理发生在第[\s\S]*模型整理已返回/);
      assert.match(details, /触发时预计输入[\s\S]*可用输入预算/);
    };
    await openDetails();
    await page.keyboard.press('Escape');
    await page.evaluate(() => sessionStorage.setItem('codeghost.background-restart', JSON.stringify([...window.__interactionBackend.disk])));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForFunction(() => !!window.__background);
    assert.equal(await page.getByText(/最近整理记录|机械折叠/).count(), 0);
    assert.equal(await page.evaluate(() => window.__background.snapshot().sessions.work.find(session => session.id === 'context-main').messages.length), result.count);
    await openDetails();
    await composition.screenshot({ path: path.join(output, 'automatic-compaction-record.png') });
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { ctxMax: 200000 } }));
  });
  await check('桌面手动压缩不删原文；无旧段时不请求，迟到摘要不覆盖会话', async () => {
    const original = await page.evaluate(async () => {
      const current = window.__background.snapshot().sessions.work.find(session => session.id === 'context-main');
      const ipc = window.__backgroundIpc;
      ipc.contextRun = true; ipc.manualCompaction = 'success'; ipc.contextRequests.length = 0;
      window.__CODEGHOST_TEST__ = true;
      const config = await import('/src/api/providerConfig.ts');
      config.saveProviderOverride('oneapi', { enabled: true, baseUrl: 'https://context.example.test/v1', protocol: 'openai', models: ['fixture-context'], flagshipModel: 'fixture-context' });
      config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['oneapi'], modelOrder: {} });
      window.__background.dispatch({ type: 'SET', payload: { providerId: 'oneapi', model: 'fixture-context', modelSelectionExplicit: true } });
      const messages = Array.from({ length: 10 }, (_, index) => ({ id: 'manual-' + index, t: index % 2 ? 'text' : 'user', text: '手动整理原文 ' + index }));
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: current.id, patch: { messages, memory: undefined, turnCount: undefined } } });
      return { session: current, messages };
    });
    const sendCompact = async () => { await input.fill('/compact'); await page.getByRole('button', { name: '发送任务', exact: true }).click(); };
    await sendCompact();
    await page.getByText('已整理 6 条上下文，原始聊天记录仍保留', { exact: true }).waitFor();
    const read = () => page.evaluate(() => window.__background.snapshot().sessions.work.find(session => session.id === 'context-main'));
    const compacted = await read();
    assert.deepEqual(compacted.messages, original.messages);
    assert.equal(compacted.memory.throughMessageId, 'manual-5');
    assert.equal(compacted.turnCount, 5);
    await sendCompact();
    await page.getByText('当前会话没有足够的早期消息可以压缩', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__backgroundIpc.contextRequests.length), 1);
    await page.evaluate(() => {
      window.__backgroundIpc.manualCompaction = 'pending';
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: { memory: undefined } } });
    });
    await sendCompact();
    await page.waitForFunction(() => typeof window.__backgroundIpc.finishCompaction === 'function');
    await page.evaluate(() => {
      const current = window.__background.snapshot().sessions.work.find(session => session.id === 'context-main');
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: current.id,
        patch: { messages: [...current.messages, { id: 'newer', t: 'user', text: '压缩期间新增原文' }] } } });
    });
    await page.waitForFunction(() => window.__background.snapshot().sessions.work.find(session => session.id === 'context-main').messages.at(-1)?.id === 'newer');
    await page.evaluate(() => window.__backgroundIpc.finishCompaction());
    await page.getByText('压缩期间会话已变化，未覆盖新内容', { exact: true }).waitFor();
    const changed = await read();
    assert.equal(changed.memory, undefined);
    assert.equal(changed.messages.at(-1).id, 'newer');
    await page.evaluate(session => {
      const ipc = window.__backgroundIpc;
      ipc.contextRun = false; ipc.manualCompaction = undefined; ipc.finishCompaction = undefined; ipc.contextRequests.length = 0;
      delete window.__CODEGHOST_TEST__;
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: session } });
    }, original.session);
  });
  await check('指令异常及历史验证警告：整会话统一黄灯，不伪造检查通过', async () => {
    await input.fill('黄灯验证期间保留草稿');
    await page.evaluate(() => {
      const current = window.__background.snapshot().sessions.work.find(session => session.id === 'context-main');
      const completion = window.__background.completion({ rejectedCalls: 0, commandWarnings: 1, commandIncomplete: true }, 2);
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: current.id, patch: { ...completion,
        messages: [...current.messages, { t: 'text', text: '项目交付已完成，保留指令警告', commandWarnings: 1 }] } } });
    });
    await page.locator('.chat-head .badge-pending').getByText('执行结束 · 指令警告', { exact: true }).waitFor();
    await page.locator('.verification-summary-heading').filter({ hasText: '执行结束 · 存在指令执行失败' }).waitFor();
    assert.equal(await page.locator('.session-item.active .s-dot').evaluate(element => getComputedStyle(element).backgroundColor),
      await page.locator('.chat-head .badge .dot').evaluate(element => getComputedStyle(element).backgroundColor));
    await page.screenshot({ path: path.join(output, 'command-warning-yellow.png') });
    await page.evaluate(() => {
      const current = window.__background.snapshot().sessions.work.find(session => session.id === 'context-main');
      const completion = window.__background.completion({ rejectedCalls: 0, commandWarnings: 1, verification: { status: 'failed' } }, 2);
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: current.id, patch: { ...completion,
        messages: [...current.messages.slice(0, -1), { t: 'text', text: '真实项目验证失败', verification: { status: 'failed' } }] } } });
    });
    await page.locator('.chat-head .badge-pending').getByText('执行结束 · 存在警告', { exact: true }).waitFor();
    await page.locator('.verification-summary-heading').filter({ hasText: '验证未通过' }).waitFor();
    assert.equal(await page.locator('.chat-head .badge-err, .task-result-error').count(), 0);
    assert.equal(await page.locator('.session-item.active .s-dot').evaluate(element => getComputedStyle(element).backgroundColor),
      await page.locator('.chat-head .badge .dot').evaluate(element => getComputedStyle(element).backgroundColor));
    assert.equal(await input.inputValue(), '黄灯验证期间保留草稿');
    await page.screenshot({ path: path.join(output, 'verification-warning-yellow.png') });
  });
  await check('真实Chat与Agent读取后模型失败仍保存工具记忆，而不是只留红色错误', async () => {
    await page.keyboard.press('Escape');
    await page.evaluate(async () => {
      window.__contextFailureRestore = structuredClone(window.__background.snapshot().sessions.work.find(item => item.id === 'context-main'));
      window.__backgroundIpc.contextRun = true;
      window.__CODEGHOST_TEST__ = true;
      const config = await import('/src/api/providerConfig.ts');
      config.saveProviderOverride('oneapi', { enabled: true, baseUrl: 'https://context.example.test/v1', protocol: 'openai', models: ['fixture-context'], flagshipModel: 'fixture-context' });
      config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['oneapi'], modelOrder: {} });
      window.__background.dispatch({ type: 'SET', payload: { providerId: 'oneapi', model: 'fixture-context', modelSelectionExplicit: true, exec: 'fullauto' } });
    });
    await input.fill('只读 src/context.ts 后简要回答，不修改文件');
    await page.getByRole('button', { name: '发送任务', exact: true }).click();
    await page.waitForFunction(() => window.__backgroundIpc.contextRequests.length >= 2
      || window.__background.snapshot().sessions.work.find(item => item.id === 'context-main').status === 'err');
    const diagnostics = await page.evaluate(() => ({ requests: window.__backgroundIpc.contextRequests.length,
      calls: window.__backgroundIpc.calls.slice(-30), unknown: window.__interactionBackend.unknown,
      messages: window.__background.snapshot().sessions.work.find(item => item.id === 'context-main').messages.slice(-3) }));
    assert.equal(diagnostics.requests, 2, JSON.stringify(diagnostics));
    await page.waitForFunction(() => window.__background.snapshot().sessions.work.find(item => item.id === 'context-main').status === 'err');
    const result = await page.evaluate(async () => {
      await window.__background.flush();
      const session = JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions')).work.find(item => item.id === 'context-main');
      const history = (await import('/src/api/sessionHistory.ts')).sessionHistory(session.messages);
      return { partial: session.messages.filter(item => item.partialResponse), history, requests: window.__backgroundIpc.contextRequests.length };
    });
    assert.equal(result.requests, 2);
    assert.equal(result.partial.length, 1);
    assert.match(JSON.stringify(result.history), /DESKTOP_INTERRUPTED_ANCHOR/);
    assert.match(result.partial[0].text, /不代表完整回复、操作成功或任务完成/);
    await page.getByRole('button', { name: '查看上下文用量' }).click();
    await composition.screenshot({ path: path.join(output, 'interrupted-tools-retained.png') });
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.__backgroundIpc.contextRun = false;
      delete window.__CODEGHOST_TEST__;
      window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: window.__contextFailureRestore } });
      window.__background.dispatch({ type: 'SET', payload: { providerId: 'openai', model: 'fixture-model', modelSelectionExplicit: false } });
      delete window.__contextFailureRestore;
    });
  });
  await check('点击下载自动关闭设置；输入草稿和主界面操作保持可用', async () => {
    await input.fill('下载期间保留的未发送输入');
    await page.evaluate(() => window.__background.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'about' } }));
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    await page.waitForFunction(() => !window.__background.snapshot().modalSettings && !!window.__backgroundIpc.finish);
    assert.equal(await input.inputValue(), '下载期间保留的未发送输入'); assert.equal(await input.isEditable(), true);
    await input.fill('可以继续编辑输入'); await input.focus();
    await page.evaluate(() => window.__backgroundIpc.progress({ phase: 'downloading', sha256: 'a'.repeat(64), received: 31000000, total: 62000000 }));
    await notice.getByText('后台下载 50%', { exact: true }).waitFor();
    await notice.click(); await detail.waitFor();
    assert.equal(await detail.getByRole('progressbar').getAttribute('value'), '50');
    await page.evaluate(() => window.__backgroundIpc.progress({ phase: 'retrying', sha256: 'a'.repeat(64), received: 31000000, total: 62000000, retryAttempt: 1, retryLimit: 4 }));
    await detail.getByText('下载暂时中断，正在自动重连', { exact: false }).waitFor();
    assert.equal(await detail.getByRole('progressbar').getAttribute('value'), '50');
    await detail.screenshot({ path: path.join(output, 'retrying-download.png') });
    await input.click(); assert.equal(await detail.count(), 0);
    await page.evaluate(() => window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: { status: 'run', streamText: '下载期间仍在流式输出的任务' } } }));
    await page.getByText('下载期间仍在流式输出的任务', { exact: true }).waitFor();
    const start = Date.now();
    for (let index = 0; index < 10; index++) await page.locator('[aria-controls="sidebar-panel"]').click();
    report.sidebarToggleMs = Date.now() - start;
    assert.equal(await detail.count(), 0); assert.equal(await input.inputValue(), '可以继续编辑输入');
    await page.screenshot({ path: path.join(output, 'background-working.png') });
  });
  await check('失败详情可直接重试，重复点击只发起一次下载，不打断输入和对话', async () => {
    await page.evaluate(() => { window.__backgroundIpc.failDownload = true; window.__backgroundIpc.finish(); });
    await page.waitForFunction(() => window.__background.update.getSnapshot().status === 'available');
    await notice.click(); await detail.getByText('合成下载断开', { exact: true }).waitFor();
    await page.evaluate(() => { window.__backgroundIpc.failDownload = false; });
    const draft = await input.inputValue();
    await detail.getByRole('button', { name: '重试下载', exact: true }).evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(() => window.__backgroundIpc.calls.filter(command => command === 'download_codeghost_update').length === 2);
    assert.equal(await input.inputValue(), draft); assert.equal(await input.isEditable(), true);
    assert.equal(await page.evaluate(() => window.__backgroundIpc.calls.filter(command => command === 'install_codeghost_update').length), 0);
    await detail.getByRole('button', { name: '最小化更新', exact: true }).click();
  });
  await check('下载完成只显示就绪入口，不抢焦点、不自动安装，稍后保留下载', async () => {
    await input.focus(); await page.evaluate(() => window.__backgroundIpc.finish()); await notice.getByText('更新已就绪', { exact: true }).waitFor();
    assert.equal(await input.evaluate(element => element === document.activeElement), true);
    assert.equal(await detail.count(), 0);
    assert.equal(await page.evaluate(() => window.__backgroundIpc.calls.filter(command => command === 'install_codeghost_update').length), 0);
    await notice.click(); assert.equal(await detail.getByRole('button', { name: '更新并重启', exact: true }).isDisabled(), true);
    await detail.getByRole('button', { name: '稍后更新', exact: true }).click();
    assert.equal(await detail.count(), 0); assert.equal(await page.evaluate(() => window.__background.update.getSnapshot().status), 'ready');
    assert.equal(await page.evaluate(() => window.__backgroundIpc.calls.filter(command => command === 'download_codeghost_update').length), 2);
  });
  await check('结束任务后点击即安装，并先保存会话，无重复确认', async () => {
    await page.evaluate(() => window.__background.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'context-main', patch: { status: 'done', streamText: '' } } }));
    await notice.click(); await detail.getByRole('button', { name: '更新并重启', exact: true }).click();
    await page.waitForFunction(() => window.__backgroundIpc.calls.filter(command => command === 'install_codeghost_update').length === 1);
    assert.equal(await page.getByRole('group', { name: '确认重启更新' }).count(), 0);
    assert.equal(await page.locator('#app').getAttribute('inert'), '');
    assert.ok(await page.evaluate(() => JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions')).work[0].contextUsage));
  });
  if (warningOnly || process.argv.includes('--project-only')) assert.equal(report.checks.length, 1);
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage())); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await page.screenshot({ path: path.join(output, 'failed.png') }); throw error; }
finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report }, null, 2));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
}
