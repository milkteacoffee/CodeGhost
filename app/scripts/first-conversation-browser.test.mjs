import assert from 'node:assert/strict';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { assertFlatComposer, inspectComposerSurface, verifyWorkbenchVisuals } from './workbench-visual-checks.mjs';
import { verifyComposerToolbar } from './composer-toolbar-browser-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_NEW_CONVERSATION_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'update-new-conversation-20261104', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell/新对话交互，合成原生目录/模型配置；不读取个人数据，不调用付费模型', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), plugins: [tailwindcss(), react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/new-conversation', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/new-conversation', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/new-conversation.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const fixture = { paths: [], created: 0, cancelSelection: true, failPath: false };
    window.__newConversationIpc = fixture;
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (command === 'list_configured_providers') return [{ id: 'openai', has_key: true }];
      if (command === 'get_api_key') return args.providerId === 'openai' ? 'synthetic-test-only-no-network' : null;
      if (command === 'plugin:dialog|open') return fixture.cancelSelection ? null : 'D:/fixture/selected';
      if (command === 'create_project_workspace') { fixture.created++; throw '不允许未确认就创建目录'; }
      if (['set_workspace_root', 'authorize_workspace'].includes(command)) {
        if (fixture.failPath) throw '合成目录不可用'; fixture.paths.push(args.path);
        return { path: args.path, name: args.path.split(/[\\/]/).at(-1), has_git: false };
      }
      return invoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/new-conversation'); await page.getByText('只属于原项目的合成历史', { exact: true }).waitFor();
  const input = page.locator('#chatInput'); const send = page.getByRole('button', { name: '发送任务', exact: true });
  const workspace = page.getByRole('button', { name: '选择本次会话的项目文件夹', exact: true });
  const centered = async () => {
    await page.locator('.chat--first-conversation').waitFor();
    assert.equal(await page.getByRole('button', { name: '任务设置', exact: true }).count(), 0);
    await input.focus();
    assertFlatComposer(await inspectComposerSurface(page));
    const hasHistory = await page.evaluate(() => window.__newConversation.snapshot().sessions.work.some(session => session.messages.length || session.archivedAt || session.status === 'run'));
    assert.equal(await page.locator('.chat-head,.chat-scroll,.review-column,.companion-host,.composer-resize').count(), 0);
    assert.equal(await page.locator('.sidebar-column').count(), hasHistory ? 1 : 0);
    assert.equal(await page.locator('.topbar [aria-controls="sidebar-panel"]').count(), hasHistory ? 1 : 0);
    assert.equal(await page.locator('.topbar [aria-controls="review-panel"]').count(), 0);
    assert.equal(await page.getByRole('button', { name: '返回历史对话', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '打开设置', exact: true }).isVisible(), true);
    assert.equal(await page.getByLabel('系统资源', { exact: true }).isVisible(), true);
    assert.equal(await page.locator('.topbar .brand-name').textContent(), 'CodeGhost');
    assert.equal(await page.locator('main textarea').count(), 1);
    const bounds = await page.locator('.composer').boundingBox(); const body = await page.locator('main.chat').boundingBox();
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - body.x - body.width / 2) < 3);
    assert.ok(Math.abs(bounds.y + bounds.height / 2 - body.y - body.height / 2) < 3);
    assert.ok(bounds.x >= body.x && bounds.y >= body.y && bounds.x + bounds.width <= body.x + body.width + 1 && bounds.y + bounds.height <= body.y + body.height + 1);
  };
  await check('已有消息时两侧开关可用，点击收放不会损坏历史', async () => {
    const left = page.locator('.topbar [aria-controls="sidebar-panel"]');
    const right = page.locator('.topbar [aria-controls="review-panel"]');
    assert.equal(await left.count(), 1); assert.equal(await right.count(), 1);
    assert.equal(await left.getAttribute('aria-expanded'), 'true');
    await left.click(); await page.locator('#sidebar-panel[hidden]').waitFor({ state: 'attached' });
    assert.equal(await left.getAttribute('aria-expanded'), 'false');
    await left.click(); await page.locator('#sidebar-panel:not([hidden])').waitFor();
    await right.click(); await page.locator('#review-panel.review-column').waitFor();
    assert.equal(await right.getAttribute('aria-expanded'), 'true');
    await right.click(); await page.locator('#review-panel.companion-host').waitFor({ state: 'attached' });
    assert.equal(await right.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work[0].messages[0].text), '只属于原项目的合成历史');
  });
  await verifyComposerToolbar({ page, output, check });
  if (process.env.CODEGHOST_VISUAL_CHECKS === '1') await verifyWorkbenchVisuals({ page, output, check });
  await check('有历史时新建保留侧栏，在主对话区居中且不带入原历史', async () => {
    await page.getByRole('button', { name: '普通', exact: true }).click();
    await page.getByRole('button', { name: '新建对话', exact: true }).click(); await centered();
    assert.equal(await input.inputValue(), ''); assert.equal(await send.isDisabled(), true);
    assert.equal(await page.locator('main').getByText('只属于原项目的合成历史', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '模型：未选择模型', exact: true }).count(), 1);
    assert.match(await workspace.textContent(), /interaction-project/);
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work.length), 1);
    assert.equal(await page.locator('.topbar .brand-name').textContent(), 'CodeGhost');
    assert.equal(await page.locator('.new-conversation-heading img.codeghost-mark').count(), 1);
    assert.equal(await page.locator('.new-conversation-heading img').isVisible(), true);
    assert.equal(await page.locator('.new-conversation-heading img').evaluate(image => image.complete && image.naturalWidth > 0), true);
    await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, 'new-conversation-1440-dark.png') });
  });
  await check('普通对话使用默认目录，模型选择不能绕过；取消和坏目录保留草稿', async () => {
    await input.fill('合成新对话草稿，不允许自动请求'); await input.press('Enter');
    assert.equal(await send.isDisabled(), true); assert.equal(await input.inputValue(), '合成新对话草稿，不允许自动请求');
    await workspace.click();
    await page.getByRole('menuitem', { name: '选择其他目录', exact: true }).click(); assert.equal(await input.inputValue(), '合成新对话草稿，不允许自动请求');
    await workspace.click(); await page.locator('#workspace-path-input').fill('relative/path'); await page.getByRole('button', { name: '使用目录', exact: true }).click();
    await page.getByText('请输入绝对路径', { exact: false }).waitFor(); assert.equal(await send.isDisabled(), true);
    await page.locator('#workspace-path-input').fill('D:/fixture/new-location'); await page.getByRole('button', { name: '使用目录', exact: true }).click();
    await workspace.getByText('new-location', { exact: true }).waitFor(); assert.equal(await send.isDisabled(), true);
    await page.getByRole('button', { name: '连接模型', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await settings.locator('#settings-tab-models[aria-selected="true"]').waitFor();
    await page.keyboard.press('Escape'); await settings.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '合成新对话草稿，不允许自动请求');
    await page.getByRole('button', { name: '模型：未选择模型', exact: true }).click();
    const model = page.locator('.mp-col-models button[aria-label^="选择模型："]').first(); await model.waitFor(); await model.click();
    await page.waitForFunction(() => window.__newConversation.snapshot().modelSelectionExplicit);
    assert.equal(await send.isEnabled(), true); assert.equal(await input.inputValue(), '合成新对话草稿，不允许自动请求');
    await input.press('Shift+Enter'); assert.match(await input.inputValue(), /\n/);
    assert.equal(await page.evaluate(() => window.__newConversationIpc.created), 0);
  });
  await check('点击左侧历史会话恢复原对话，项目入口明确要求已有项目且不继承默认目录', async () => {
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.sidebar-column .session-item').filter({ hasText: '原项目历史' }).click();
    await page.getByText('只属于原项目的合成历史', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessionId), 'saved');
    await page.evaluate(() => window.__newConversation.dispatch({ type: 'SET', payload: { defaultWorkspacePath: 'D:/fixture/default-location' } }));
    await page.getByRole('button', { name: '新建项目对话', exact: true }).click(); await centered();
    assert.equal(await input.inputValue(), ''); assert.equal(await send.isDisabled(), true);
    assert.equal(await page.locator('.new-conversation-kind').innerText(), '项目对话');
    assert.equal(await page.locator('.new-conversation-hint').count(), 0);
    assert.equal(await page.locator('.composer-box').getByRole('button', { name: '选择本次会话的项目文件夹', exact: true }).count(), 1);
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessionId), '');
    assert.match(await workspace.textContent(), /选择已有项目/);
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().workspacePath), '');
    await input.fill('合成项目草稿'); await input.press('Enter');
    assert.equal(await send.isDisabled(), true); assert.equal(await page.evaluate(() => window.__newConversationIpc.created), 0);
    await page.keyboard.press('Escape'); await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, 'project-conversation-1440-dark.png') });
    await workspace.click(); await page.locator('#workspace-path-input').fill('D:/fixture/existing-project'); await page.getByRole('button', { name: '使用目录', exact: true }).click();
    await workspace.getByText('existing-project', { exact: true }).waitFor(); assert.equal(await send.isEnabled(), true);
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().defaultWorkspacePath), 'D:/fixture/default-location');
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work[0].messages[0].text), '只属于原项目的合成历史');
  });
  await check('默认新对话可预览默认保存位置，桌面窗口/主题/缩放保持居中可用', async () => {
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.sidebar-column .session-item').filter({ hasText: '原项目历史' }).click();
    await page.getByRole('button', { name: '普通', exact: true }).click();
    await page.getByRole('button', { name: '新建对话', exact: true }).click(); await workspace.getByText('default-location', { exact: true }).waitFor();
    await input.fill('默认位置的新草稿'); assert.equal(await send.isEnabled(), true);
    for (const [width, height, theme, zoom] of [[1440, 960, 'light', 1], [1024, 720, 'dark', 1],
      [1440, 960, 'minimal', 1], [1440, 960, 'dark', 1.25]]) {
      await page.setViewportSize({ width, height }); await page.evaluate(({ theme, zoom }) => { window.__newConversation.dispatch({ type: 'SET', payload: { themeMode: theme } }); document.documentElement.style.zoom = String(zoom); }, { theme, zoom });
      await centered(); await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, `new-${width}-${theme}-${zoom}.png`) });
    }
  });
  await check('只有归档历史仍可通过左侧历史打开；空会话居中，有首条消息后恢复底部输入', async () => {
    await page.evaluate(() => {
      document.documentElement.style.zoom = '1';
      window.__newConversation.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'saved', patch: { archivedAt: '2026-11-04T00:00:00Z' } } });
    });
    await page.getByRole('button', { name: '展开已归档历史对话', exact: true }).click();
    await page.locator('.sidebar-column .session-item').filter({ hasText: '原项目历史' }).click();
    await page.getByText('只属于原项目的合成历史', { exact: true }).waitFor();
    assert.equal(await input.isDisabled(), true);
    await page.evaluate(() => {
      const previous = window.__newConversation.snapshot().sessions.work[0];
      window.__newConversation.dispatch({ type: 'CREATE_SESSION', payload: { ...previous, id: 'empty-check', archivedAt: undefined, messages: [], status: 'done' } });
    });
    await centered();
    await page.evaluate(() => window.__newConversation.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'empty-check', patch: { messages: [{ t: 'user', text: '合成首条消息：只验证布局切换，不请求模型' }] } } }));
    await page.locator('.chat-scroll').waitFor();
    assert.equal(await page.locator('.chat--first-conversation').count(), 0);
    const composer = await page.locator('.composer-box').boundingBox(); const body = await page.locator('.body').boundingBox();
    assert.ok(composer.y > body.y + body.height / 2);
  });
  await check('完全无历史时同样显示位置和模型选择，不预先创建空会话', async () => {
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; }); await page.goto(origin + '/new-conversation?empty'); await input.waitFor(); await centered();
    assert.equal(await page.getByRole('button', { name: '返回历史对话', exact: true }).count(), 0);
    assert.equal(await send.isDisabled(), true); assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work.length), 0);
    for (const sidebarCollapsed of [false, true]) {
      for (const reviewCollapsed of [false, true]) {
        await page.evaluate(preferences => window.__newConversation.dispatch({ type: 'SET', payload: preferences }), { sidebarCollapsed, reviewCollapsed });
        await centered();
      }
    }
    await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, 'empty-startup-no-panel-toggles.png') });
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage())); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error.stack ?? error); if (page) await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, 'failed.png') }); throw error; }
finally {
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report }, null, 2));
}
