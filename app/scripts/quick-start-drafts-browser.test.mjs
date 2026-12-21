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
import { settleVisualTransitions } from './settle-visual-transitions.mjs';
import { QUICK_STARTS, PROJECT_QUICK_STARTS } from '../src/api/quickStarts.ts';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_QUICK_START_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'quick-start-drafts', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实Shell与草稿交互，合成原生环境；不读取个人配置、不调用付费模型', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { await run(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'),
    plugins: [tailwindcss(), react()], appType: 'custom', resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/quick-start-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/quick-start-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/new-conversation.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); report.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__quickStartCalls = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      window.__quickStartCalls.push(command);
      if (command === 'plugin:dialog|open' && args.options?.directory) return window.__projectPath ?? null;
      if (command === 'set_workspace_root') return { path: args.path, name: '合成项目', has_git: false };
      if (window.__fixtureConfigured && command === 'list_configured_providers') return [{ id: 'openai', has_key: true }];
      if (window.__fixtureConfigured && command === 'get_api_key') return 'synthetic-fixture';
      return original(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
  });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/quick-start-preview?empty');
  const input = page.locator('#chatInput'); await input.waitFor();
  const examples = page.getByRole('group', { name: '需求示例，选择后填入草稿', exact: true });
  const send = page.locator('.send-btn');
  await check('普通与打开已有项目是同一分段控件，项目入口一击打开系统选择且保留草稿', async () => {
    const modes = page.getByRole('group', { name: '选择工作目录', exact: true });
    const ordinary = modes.getByRole('button', { name: '普通对话', exact: true });
    const project = modes.getByRole('button', { name: '打开已有项目', exact: true });
    await input.fill('仅检查界面，不执行 /src');
    const before = await page.evaluate(() => window.__quickStartCalls.length);
    const initialPath = await page.evaluate(() => window.__newConversation.snapshot().workspacePath);
    await project.click();
    await page.waitForFunction(() => document.activeElement?.id === 'chatInput');
    assert.equal(await ordinary.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().workspacePath), initialPath);
    assert.equal(await input.inputValue(), '仅检查界面，不执行 /src');
    assert.equal(await page.evaluate(() => window.__quickStartCalls.filter(command => command === 'plugin:dialog|open').length), 1);
    await page.evaluate(() => { window.__projectPath = 'D:/fixture/project'; });
    await project.focus(); await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__newConversation.snapshot().draftWorkspacePath === 'D:/fixture/project');
    assert.equal(await project.getAttribute('aria-pressed'), 'true');
    assert.equal(await ordinary.getAttribute('aria-pressed'), 'false');
    assert.equal(await input.inputValue(), '仅检查界面，不执行 /src');
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().draftKind), 'project');
    const layout = await modes.evaluate(element => {
      const selected = element.querySelector('[aria-pressed="true"]'), other = element.querySelector('[aria-pressed="false"]');
      const style = getComputedStyle(element), active = getComputedStyle(selected), idle = getComputedStyle(other);
      return { display: style.display, gap: parseFloat(style.gap), border: active.borderWidth, active: active.backgroundColor, idle: idle.backgroundColor, height: selected.getBoundingClientRect().height };
    });
    assert.equal(layout.display, 'flex'); assert.ok(layout.gap >= 4 && layout.height >= 32);
    assert.equal(layout.border, '0px'); assert.notEqual(layout.active, layout.idle);
    await ordinary.focus(); await page.keyboard.press('Space');
    assert.equal(await ordinary.getAttribute('aria-pressed'), 'true');
    assert.equal(await input.inputValue(), '仅检查界面，不执行 /src');
    const calls = await page.evaluate(start => window.__quickStartCalls.slice(start), before);
    assert.deepEqual(calls.filter(command => /get_api_key|chat|generate|create_project|exec_command|write_file|http_request/.test(command)), []);
    await input.fill('');
  });
  await check('未配置模型也能选择示例，只有草稿变化，不执行任务或创建项目', async () => {
    await examples.waitFor(); assert.equal(await examples.getByRole('button').count(), 3);
    await page.getByText('让需求落地，让你更省心', { exact: true }).waitFor();
    const before = await page.evaluate(() => window.__quickStartCalls.length);
    const heading = page.locator('.new-conversation-heading');
    const beforeY = (await heading.boundingBox()).y;
    await examples.getByRole('button', { name: '做一个待办清单', exact: true }).click();
    assert.ok(Math.abs((await heading.boundingBox()).y - beforeY) < 2);
    assert.equal(await input.inputValue(), QUICK_STARTS[0].prompt);
    assert.equal(await input.evaluate(element => element === document.activeElement), true);
    assert.equal(await examples.count(), 0); assert.equal(await send.isDisabled(), false);
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work.length), 0);
    const calls = await page.evaluate(start => window.__quickStartCalls.slice(start), before);
    assert.deepEqual(calls.filter(command => /get_api_key|chat|generate|create_project|exec_command|write_file|http_request/.test(command)), []);
  });
  await check('草稿可编辑，打开再关闭模型设置不会丢失或自动发送', async () => {
    await input.fill('我的实际需求 /project/src，不允许自动发送');
    const dialog = page.getByRole('dialog', { name: '连接模型', exact: true });
    await input.evaluate(el => el.setSelectionRange(3, 3));
    for (const action of ['hint', 'key', 'arrow']) {
      if (action === 'hint') await page.locator('.new-conversation-setup').click();
      if (action === 'key') await input.press('Enter');
      if (action === 'arrow') await send.click();
      await dialog.waitFor();
      assert.equal(await dialog.locator('.settings-sidebar').count(), 0);
      assert.equal(await dialog.locator('#model-api-key').count(), 1);
      if (action === 'key') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: '完成并返回任务' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.id === 'chatInput');
      assert.equal(await input.evaluate(el => el.selectionStart), 3);
    }
    assert.equal(await input.inputValue(), '我的实际需求 /project/src，不允许自动发送');
    assert.equal(await examples.count(), 0);
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work.length), 0);
  });
  await check('切换类型保留需求，清空后显示项目示例，缺少模型或项目不能误执行', async () => {
    await page.getByRole('button', { name: '打开已有项目', exact: true }).click();
    assert.equal(await input.inputValue(), '我的实际需求 /project/src，不允许自动发送');
    await input.fill('');
    await examples.getByRole('button', { name: '了解这个项目', exact: true }).waitFor();
    assert.equal(await input.inputValue(), '');
    await examples.getByRole('button', { name: '了解这个项目', exact: true }).click();
    assert.equal(await input.inputValue(), PROJECT_QUICK_STARTS[0].prompt); assert.equal(await send.isDisabled(), false);
    await input.fill(''); await examples.waitFor();
  });
  await check('桌面大小、125%缩放及明暗主题下示例可见，品牌与输入区不溢出', async () => {
    for (const variant of [{ name: 'dark-1440', width: 1440, height: 960, themeMode: 'dark', zoom: '1' },
      { name: 'light-1120', width: 1120, height: 800, themeMode: 'light', zoom: '1' },
      { name: 'light-1120-125', width: 1120, height: 720, themeMode: 'light', zoom: '1.25' },
      { name: 'dark-960-125', width: 960, height: 600, themeMode: 'dark', zoom: '1.25' },
      { name: 'dark-125', width: 1440, height: 960, themeMode: 'dark', zoom: '1.25' }]) {
      await page.setViewportSize({ width: variant.width, height: variant.height });
      await page.evaluate(value => { window.__newConversation.dispatch({ type: 'SET', payload: { themeMode: value.themeMode } }); document.documentElement.style.zoom = value.zoom; }, variant);
      await settleVisualTransitions(page); await examples.waitFor();
      await page.locator('.chat--first-conversation').evaluate(element => { element.scrollTop = 0; });
      const submit = await send.boundingBox();
      assert.ok(submit && submit.y + submit.height <= variant.height, JSON.stringify({ variant, submit }));
      const bounds = await examples.boundingBox(); assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= variant.width + 1 && bounds.y + bounds.height <= variant.height + 1);
      const modes = await page.locator('.new-conversation-modes').boundingBox();
      const composer = await page.locator('.composer-box').boundingBox();
      assert.ok(modes && composer && Math.abs(modes.x + modes.width / 2 - composer.x - composer.width / 2) < 2, JSON.stringify({ modes, composer }));
      const layout = await examples.evaluate(element => {
        const group = getComputedStyle(element), button = getComputedStyle(element.querySelector('button'));
        return { display: group.display, gap: parseFloat(group.gap), padding: parseFloat(button.paddingTop), radius: parseFloat(button.borderRadius) };
      });
      assert.equal(layout.display, 'flex'); assert.ok(layout.gap >= 8 && layout.padding >= 8 && layout.radius >= 6);
      assert.equal(await page.locator('.new-conversation-heading img.codeghost-mark').isVisible(), true);
      await page.screenshot({ path: path.join(output, variant.name + '.png') });
    }
  });
  await check('已有连接直接选模，选定前后都不自动发送', async () => {
    await page.evaluate(() => {
      window.__fixtureConfigured = true;
      window.__newConversation.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'project' } });
    });
    await page.locator('.workspace-session.needs-workspace').waitFor();
    await input.fill('检查已有项目');
    await input.press('Shift+Enter');
    assert.equal(await input.inputValue(), '检查已有项目\n');
    await input.press('Enter');
    await page.locator('.new-conversation-setup').filter({ hasText: '选择模型' }).waitFor();
    await send.click();
    const pick = page.getByRole('button', { name: '选择模型：fixture-chat', exact: true });
    await pick.waitFor();
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().model), '');
    await pick.click();
    await page.waitForFunction(() => document.activeElement?.id === 'chatInput' && window.__newConversation.snapshot().model === 'fixture-chat');
    assert.equal(await input.inputValue(), '检查已有项目\n');
    assert.equal(await send.getAttribute('aria-label'), '发送任务');
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessions.work.length), 0);
  });
  await check('继续上次仅在点击后恢复最近可用历史，不受列表排序与归档干扰', async () => {
    await page.evaluate(() => {
      const api = window.__newConversation;
      const item = { title: '最近任务', id: 'last', startedAt: '2026-11-10', status: 'done', time: '', model: 'fixture-chat',
        badge: ['done', '完成'], workspacePath: 'D:/fixture/project', chips: [], files: [], messages: [{ t: 'user', text: '历史内容' }] };
      api.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } });
      api.dispatch({ type: 'SET', payload: { sessions: { ...api.snapshot().sessions, work: [
        { ...item, id: 'old', title: '旧任务', startedAt: '2026-11-01' }, item,
        { ...item, id: 'archived', title: '已归档', startedAt: '2026-12-01', archivedAt: '2026-12-10' },
      ] } } });
    });
    const resume = page.getByRole('button', { name: '继续上次 · 最近任务' });
    await resume.waitFor();
    assert.equal(await page.evaluate(() => window.__newConversation.snapshot().sessionId), '');
    await resume.click();
    await page.waitForFunction(() => window.__newConversation.snapshot().sessionId === 'last');
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage())); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error.stack ?? error);
  if (page) await page.screenshot({ path: path.join(output, 'failed.png') }); throw error;
} finally {
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report }, null, 2));
}
