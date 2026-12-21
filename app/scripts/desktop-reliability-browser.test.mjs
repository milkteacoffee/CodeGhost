import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

function desktopBackend() {
  window.__CODEGHOST_TEST__ = true;
  const fixture = { requests: [], aborted: 0, files: new Map(), exports: [], gitStress: false, gitCalls: 0, activeGit: 0, maxActiveGit: 0, diffCalls: 0 };
  window.__reliabilityBackend = fixture;
  const original = window.__TAURI_INTERNALS__.invoke;
  const invoke = async (command, args = {}) => {
    if (fixture.gitStress && command === 'git_status') {
      fixture.gitCalls++; fixture.activeGit++; fixture.maxActiveGit = Math.max(fixture.maxActiveGit, fixture.activeGit);
      try {
        await new Promise(resolve => setTimeout(resolve, 350));
        return { success: true, data: { branch: 'fixture', is_clean: false, files: [{ path: 'fixture.ts', status: 'modified', staged: false, unstaged: true }] } };
      } finally { fixture.activeGit--; }
    }
    if (fixture.gitStress && command === 'git_diff') { fixture.diffCalls++; return { success: true, data: 'diff --git a/fixture.ts b/fixture.ts' }; }
    if (fixture.gitStress && command === 'git_diff_hunks') { fixture.diffCalls++; return { success: true, data: [] }; }
    if (command === 'get_api_key') return 'synthetic-reliability-key';
    if (command === 'read_project_instructions') return [];
    if (command === 'list_configured_providers') return args.providerIds.map(id => ({ id, has_key: id === 'oneapi' }));
    if (command === 'path_exists') return { success: true, data: fixture.files.has(args.path) };
    if (command === 'read_workspace_attachment') {
      const bytes = fixture.files.get(args.path);
      if (!(bytes instanceof Uint8Array)) throw Error('合成素材不存在');
      return { kind: 'image', path: args.path, name: 'fixture.png', content: btoa(String.fromCharCode(...bytes)), size: bytes.length, mime: 'image/png' };
    }
    if (command === 'write_binary_file') {
      if (args.workspacePath !== 'D:/fixture/interaction-project' || !args.createOnly || fixture.files.has(args.path)) throw Error('只允许在合成工作区新建素材');
      const bytes = Uint8Array.from(atob(args.contentBase64), value => value.charCodeAt(0));
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
      fixture.files.set(args.path, bytes);
      return { success: true, data: { path: args.path, bytes: bytes.length, sha256 } };
    }
    if (command === 'write_file') { if (args.workspacePath !== 'D:/fixture/interaction-project') throw Error('越界'); fixture.files.set(args.path, args.content); return { success: true, changed: true }; }
    if (command === 'plugin:dialog|open' && args.options?.directory) return 'D:/fixture/interaction-project';
    if (command === 'plugin:dialog|save') return 'D:/fixture/usage.csv';
    if (command === 'export_usage_report') { fixture.exports.push(args.content); return null; }
    return original(command, args);
  };
  window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    if (!String(input).startsWith('https://reliability.example.test/')) return originalFetch(input, options);
    fixture.requests.push({ url: String(input), body: JSON.parse(String(options.body)) });
    if (String(input).endsWith('/images/generations')) {
      await new Promise(resolve => setTimeout(resolve, 700));
      return Response.json({ data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=' }], usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 100 } } });
    }
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content: '合成流式响应，等待用户停止。' } }] }) + String.fromCharCode(10, 10)));
      const cancel = () => { fixture.aborted++; controller.error(new DOMException('Synthetic abort', 'AbortError')); };
      options.signal.addEventListener('abort', cancel, { once: true }); if (options.signal.aborted) cancel();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  };
}
const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_DESKTOP_RELIABILITY_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'desktop-reliability-20261105', 'desktop-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell/Chat；120个合成历史会话、合成模型与磁盘；非原生桌面或真实Provider验收', checks: [], errors: [], external: [], metrics: {} };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const choose = async (label, option) => { await page.getByRole('combobox', { name: label, exact: true }).click(); await page.getByRole('option', { name: option, exact: true }).click(); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), cacheDir: path.join(output, 'vite-cache'), plugins: [react()], appType: 'custom', resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/desktop-reliability', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/desktop-reliability', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/desktop-reliability.browser.tsx"></script></html>')); } catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture); await context.addInitScript(desktopBackend);
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/desktop-reliability'); await page.waitForFunction(() => Boolean(window.__reliability));
  await page.evaluate(() => window.__reliability.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }));
  await page.waitForFunction(() => Boolean(window.__reliability.snapshot().workspacePath));
  await check('首屏有设置、幽灵品牌与资源，输入框居中且无历史正文', async () => {
    await page.getByRole('button', { name: '打开设置', exact: true }).waitFor();
    await page.getByRole('button', { name: '系统资源', exact: true }).click();
    assert.match(await page.locator('.resource-strip').textContent(), /CPU.*GPU.*内存/s);
    await page.keyboard.press('Escape'); await page.locator('.resource-strip').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.new-conversation-heading img.codeghost-mark').count(), 1); assert.equal(await page.locator('.topbar-center img.codeghost-mark').count(), 1); assert.equal(await page.locator('.assistant-turn').count(), 0);
    await page.waitForFunction(() => { const main = document.querySelector('main.chat'); const composer = document.querySelector('.composer'); return main && composer && main.getBoundingClientRect().width > 300 && composer.getBoundingClientRect().height < 300; });
    const main = await page.locator('main.chat').boundingBox(); const composer = await page.locator('.composer').boundingBox(); assert.ok(Math.abs(composer.y + composer.height / 2 - main.y - main.height / 2) < 60);
    await page.screenshot({ path: path.join(output, 'first-conversation.png') });
  });
  await check('普通自动目录，项目必须选目录，切换保留输入', async () => {
    await page.evaluate(() => window.__reliability.dispatch({ type: 'SET', payload: { draftEntryKind: undefined } }));
    await page.locator('#chatInput').fill('切换模式保留草稿'); await page.getByRole('button', { name: '打开已有项目', exact: true }).click();
    await page.waitForFunction(() => window.__reliability.snapshot().draftKind === 'project');
    assert.equal(await page.locator('#chatInput').inputValue(), '切换模式保留草稿');
    assert.equal(await page.evaluate(() => window.__reliability.snapshot().draftWorkspacePath), 'D:/fixture/interaction-project');
    await page.evaluate(() => window.__reliability.dispatch({ type: 'SET', payload: { draftEntryKind: undefined } })); await page.getByRole('button', { name: '普通对话', exact: true }).click(); await page.waitForFunction(() => Boolean(window.__reliability.snapshot().workspacePath)); assert.equal(await page.locator('#chatInput').inputValue(), '切换模式保留草稿');
  });
  await check('六轮发送停止及时响应，不丢历史且不重复同步写会话镜像', async () => {
    const durations = [];
    for (let count = 0; count < 6; count++) {
      await page.locator('#chatInput').fill('合成发送停止 ' + count); await page.getByRole('button', { name: '发送任务', exact: true }).click(); await page.waitForFunction(count => window.__reliabilityBackend.requests.length > count, count); await page.getByRole('button', { name: '停止当前任务', exact: true }).waitFor();
      durations.push(await page.evaluate(async () => { const start = performance.now(); document.querySelector('[aria-label="停止当前任务"]').click(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); return performance.now() - start; }));
      await page.getByRole('button', { name: '停止当前任务', exact: true }).waitFor({ state: 'detached' });
    }
    report.metrics.stopFrameMs = durations; assert.ok(Math.max(...durations) <= 300); await page.evaluate(() => window.__reliability.flush());
    assert.equal(await page.evaluate(() => window.__reliabilityBackend.aborted), 6); assert.equal(await page.evaluate(() => window.__reliability.snapshot().sessions.work.filter(row => row.id.startsWith('history-')).length), 120); assert.ok(await page.evaluate(() => window.__interactionBackend.writes.filter(key => key === 'codeghost.sessions').length) <= 1);
  });
  await check('独立生成确认弹窗可取消，长提示词不溢出且默认焦点为取消', async () => {
    await page.evaluate(() => { window.__reliability.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }); window.__reliability.dispatch({ type: 'SET', payload: { model: 'gpt-image-1' } }); }); await page.waitForFunction(() => Boolean(window.__reliability.snapshot().workspacePath));
    await page.locator('#chatInput').fill('生成图片，合成回归。' + '长提示词'.repeat(300)); await page.getByRole('button', { name: '发送任务', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '确认本次素材生成' }); await dialog.waitFor(); await settle(); assert.equal(await page.locator('main.chat [role="dialog"]').count(), 0); assert.equal(await page.getByRole('button', { name: '取消生成', exact: true }).evaluate(element => element === document.activeElement), true);
    await dialog.locator('summary').click(); assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
    const bounds = await dialog.boundingBox(); const viewport = page.viewportSize(); assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= viewport.height); assert.ok(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2) < 2);
    const approveBounds = await page.getByRole('button', { name: '确认生成', exact: true }).boundingBox();
    assert.ok(approveBounds.y >= bounds.y && approveBounds.y + approveBounds.height < bounds.y + bounds.height);
    await page.screenshot({ path: path.join(output, 'generation-confirmation.png') });
    const before = await page.evaluate(() => window.__reliabilityBackend.requests.length); await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' }); assert.equal(await page.evaluate(() => window.__reliabilityBackend.requests.length), before); assert.match(await page.locator('#chatInput').inputValue(), /生成图片/);
  });
  await check('生成中进度限宽，合成真实管线完成并按Token缓存倍率入账', async () => {
    await page.getByRole('button', { name: '发送任务', exact: true }).click(); await page.getByRole('button', { name: '确认生成', exact: true }).click(); const progress = page.getByLabel('素材生成进度', { exact: true }); await progress.waitFor(); assert.equal(await progress.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
    const bounds = await progress.boundingBox(); const main = await page.locator('main.chat').boundingBox(); assert.ok(bounds.width <= main.width); await progress.waitFor({ state: 'detached' }); await page.waitForFunction(() => window.__reliability.ledger().entries.some(row => row.modelType === 'image' && row.requests === 1)); assert.ok(Math.abs(await page.evaluate(() => window.__reliability.ledger().entries.find(row => row.modelType === 'image').cost) - 0.00484) < 1e-9);
  });
  await check('类型及具体模型筛选与匿名导出口径一致', async () => {
    await page.evaluate(() => { window.__reliability.account({ providerId: 'fixture-video', model: 'video-alias', modelType: 'video', outcome: 'success', estimate: 8, currency: 'CNY' }); window.__reliability.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'usage' } }); }); await page.locator('.usage-overview').waitFor(); await choose('用量模型类型筛选', '画图'); assert.match(await page.locator('.usage-metrics').innerText(), /0.0048/); assert.doesNotMatch(await page.locator('.usage-metrics').innerText(), /8.0048/); await choose('用量具体模型筛选', 'gpt-image-1 · 合成桌面回归 · 画图'); await page.locator('.usage-details > summary').filter({ hasText: '统计说明与导出' }).click(); await page.getByRole('button', { name: '导出 CSV', exact: true }).click(); await page.waitForFunction(() => window.__reliabilityBackend.exports.length === 1);
    const content = await page.evaluate(() => window.__reliabilityBackend.exports[0]); assert.match(content, /image/); assert.doesNotMatch(content, /video-alias|合成桌面回归/); await page.keyboard.press('Escape');
  });
  await check('不同工具图标可区分，桌面主题缩放无缺失图标或横向溢出', async () => {
    assert.equal(await page.getByRole('button', { name: '项目搜索与组件', exact: true }).locator('use').getAttribute('href'), '#i-toolbox'); assert.equal(await page.getByRole('button', { name: '我的本地小工具', exact: true }).locator('use').getAttribute('href'), '#i-library');
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', 1], [1280, 800, 'light', 1.1]]) {
      await page.setViewportSize({ width, height }); await page.evaluate(({ theme, zoom }) => { window.__reliability.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }); window.__reliability.dispatch({ type: 'SET', payload: { themeMode: theme } }); document.body.style.zoom = String(zoom); }, { theme, zoom }); await settle(); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
      const missing = await page.locator('use').evaluateAll(elements => elements.flatMap(element => { const href = element.getAttribute('href') ?? element.getAttribute('xlink:href'); return href?.startsWith('#') && !document.getElementById(href.slice(1)) ? [href] : []; })); assert.deepEqual(missing, []); await page.screenshot({ path: path.join(output, 'desktop-' + width + '-' + theme + '.png') });
    }
  });
  await check('慢Git响应期间连续40次刷新被合并，隐藏审查不读取差异', async () => {
    await page.evaluate(() => {
      document.body.style.zoom = '1';
      window.__reliabilityBackend.gitStress = true;
      const history = window.__reliability.snapshot().sessions.work.find(row => row.id.startsWith('history-'));
      window.__reliability.dispatch({ type: 'UPDATE_SESSION', payload: { id: history.id, patch: { workspacePath: 'D:/fixture/interaction-project' } } });
      window.__reliability.dispatch({ type: 'SET', payload: { sessionId: history.id, workspacePath: 'D:/fixture/interaction-project', sideTab: 'sessions', reviewCollapsed: false, reviewTab: 'git' } });
    });
    const refresh = page.getByRole('button', { name: '立即刷新 Git 审查', exact: true });
    await refresh.waitFor();
    await refresh.click();
    await page.waitForFunction(() => window.__reliabilityBackend.activeGit === 1);
    const before = await page.evaluate(() => window.__reliabilityBackend.gitCalls);
    const frame = await page.evaluate(async () => {
      const started = performance.now();
      const button = document.querySelector('[aria-label="立即刷新 Git 审查"]');
      for (let index = 0; index < 40; index++) button.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return performance.now() - started;
    });
    await page.waitForFunction(() => window.__reliabilityBackend.activeGit === 0);
    await settle();
    const metrics = await page.evaluate(() => ({ calls: window.__reliabilityBackend.gitCalls, concurrent: window.__reliabilityBackend.maxActiveGit, diffs: window.__reliabilityBackend.diffCalls }));
    assert.equal(metrics.concurrent, 1); assert.ok(metrics.calls - before <= 1); assert.ok(frame <= 250);
    report.metrics.slowGitRefresh = { ...metrics, clicks: 40, frameMs: frame };
    await page.evaluate(() => window.__reliability.dispatch({ type: 'SET', payload: { reviewTab: 'changes' } })); await settle();
    const hiddenCalls = await page.evaluate(() => window.__reliabilityBackend.gitCalls);
    await page.evaluate(() => window.__reliability.dispatch({ type: 'BUMP_WORKSPACE', payload: { path: 'fixture.ts' } }));
    await page.waitForFunction(previous => window.__reliabilityBackend.gitCalls > previous, hiddenCalls);
    await page.waitForFunction(() => window.__reliabilityBackend.activeGit === 0); await settle();
    assert.equal(await page.evaluate(() => window.__reliabilityBackend.diffCalls), metrics.diffs);
    await page.screenshot({ path: path.join(output, 'slow-git-refresh.png') });
  });
  report.unknownIpc = await page.evaluate(() => window.__interactionBackend.unknown); assert.deepEqual(report.unknownIpc, []); assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); process.exitCode = 1; if (page) { report.unknownIpc = await page.evaluate(() => window.__interactionBackend?.unknown); await page.screenshot({ path: path.join(output, 'failed.png') }).catch(() => undefined); } }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await context?.close(); await browser?.close(); await server?.close(); console.log(JSON.stringify({ output, ...report }, null, 2)); }
