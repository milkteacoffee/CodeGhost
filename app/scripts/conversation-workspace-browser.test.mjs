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
import { checkLiveActivity } from './live-activity-browser-checks.mjs';
import { checkSessionGroups } from './session-group-browser-checks.mjs';
import { checkDesktopFeedback } from './desktop-feedback-browser-checks.mjs';
import { checkDesktopLayout } from './desktop-layout-browser-checks.mjs';
import { checkChatFollowing } from './chat-follow-browser-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_CONVERSATION_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/session-groups-20261112/browser'));
await mkdir(output, { recursive: true });
const report = { scope: '真实 Shell、Sidebar、Chat 与 CSS，合成内存 IPC 及模型流，不访问个人目录或付费模型', checks: [], errors: [], external: [] };
let server, browser, context, page;
let coverage = [];
const check = async (name, run) => {
  await run(); report.checks.push(name);
  await writeFile(path.join(output, 'progress.json'), JSON.stringify({ current: name, checks: report.checks }, null, 2));
};
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), plugins: [tailwindcss(), react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/conversation-preview', async (request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/conversation-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/model-settings.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); report.external.push(route.request().url()); return route.abort(); });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    window.__CODEGHOST_TEST__ = true;
    const savedDisk = sessionStorage.getItem('codeghost.fixture.native-disk');
    if (savedDisk) for (const [key, value] of JSON.parse(savedDisk)) window.__interactionBackend.disk.set(key, value);
    const original = window.__TAURI_INTERNALS__.invoke;
    const invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return 'synthetic-model-key';
      if (command === 'read_project_instructions') return [];
      if (command === 'workspace_lock_acquire') return 'fixture-lease';
      if (command === 'workspace_lock_release') return null;
      if (['set_workspace_root', 'authorize_workspace'].includes(command)) return { path: args.path, name: String(args.path).split('/').pop(), has_git: false };
      return original(command, args);
    };
    window.__TAURI_INTERNALS__.invoke = invoke;
    window.__TAURI__.core.invoke = invoke;
  });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(60_000);
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/conversation-preview', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.__models));
  await check('普通与项目会话按目录区分、折叠并可搜索', async () => {
    await page.evaluate(() => {
      const base = window.__models.snapshot().sessions.work[0];
      window.__models.dispatch({ type: 'UPDATE_SESSION', payload: { id: base.id, patch: { workspacePath: 'D:/fixture/ordinary', workspaceKind: 'default' } } });
      for (const [id, title, workspacePath] of [['project-one', '接口开发', 'D:/fixture/project-one'], ['project-two', '同项目排查', 'd:/fixture/project-one'], ['other-project', '另一个项目', 'D:/fixture/project-other']]) {
        window.__models.dispatch({ type: 'CREATE_SESSION', payload: { ...base, id, title, workspacePath, workspaceKind: 'project' } });
      }
    });
    const expandSidebar = page.getByRole('button', { name: '展开会话侧栏', exact: true });
    if (await expandSidebar.isVisible()) await expandSidebar.click();
    await page.getByRole('button', { name: '项目', exact: true }).click();
    const groups = page.locator('.project-session-group');
    await page.waitForFunction(() => document.querySelectorAll('.project-session-group').length === 2);
    const group = groups.filter({ has: page.locator('summary', { hasText: 'project-one' }) });
    assert.equal(await group.locator('.session-item').count(), 2);
    await group.locator('summary').click();
    assert.equal(await group.getByRole('button', { name: '在 project-one 新建对话', exact: true }).isVisible(), true);
    assert.equal(await group.locator('.session-item').first().isVisible(), false);
    await group.locator('summary').click();
    await page.getByRole('searchbox', { name: '搜索会话、任务或历史' }).fill('接口开发');
    await page.waitForFunction(() => document.querySelectorAll('.project-session-group').length === 1);
    await page.getByRole('searchbox', { name: '搜索会话、任务或历史' }).fill('');
  });
  await checkSessionGroups({ page, check, output });
  await check('项目内新建绑定原目录，普通新建不继承项目或旧历史', async () => {
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.getByRole('button', { name: '在 project-one 新建对话', exact: true }).click();
    await page.waitForFunction(() => window.__models.snapshot().workspacePath.toLowerCase() === 'd:/fixture/project-one');
    assert.equal(await page.evaluate(() => window.__models.snapshot().draftKind), 'project');
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessionId), '');
    assert.equal(await page.getByRole('button', { name: '选择本次会话的项目文件夹', exact: true }).innerText().then(text => text.trim()), 'project-one');
    await page.screenshot({ path: path.join(output, 'project-conversation.png') });
    assert.equal(await page.locator('.new-conversation-kind').innerText(), '项目对话');
    assert.equal(await page.locator('.new-conversation-modes').count(), 0);
    await page.getByRole('button', { name: '普通', exact: true }).click();
    await page.locator('.conversation-session-group[data-kind="ordinary"]').getByRole('button', { name: '新建对话', exact: true }).click();
    await page.waitForFunction(() => window.__models.snapshot().draftKind === 'default');
    assert.equal(await page.evaluate(() => window.__models.snapshot().draftWorkspacePath), '');
    assert.equal(await page.locator('.new-conversation-kind').innerText(), '普通对话');
    assert.equal(await page.locator('.new-conversation-modes').count(), 0);
    await page.evaluate(() => {
      const sessions = window.__models.snapshot().sessions.work;
      window.__models.dispatch({ type: 'SET', payload: { sessionId: 'fixture-conversation', sessions: { work: [...sessions].sort((first, second) => Number(second.id === 'fixture-conversation') - Number(first.id === 'fixture-conversation')) } } });
    });
  });
  await checkDesktopLayout({ page, check, output });
  await checkLiveActivity({ page, check, output });
  await checkChatFollowing({ page, check, output });
  await check('未知斜杠和路径可按回车发送，原文进入模型请求', async () => {
    await page.evaluate(() => {
      window.__slashRequests = [];
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (String(input) !== 'https://relay.example.test/v1/chat/completions') return original(input, init);
        window.__slashRequests.push(JSON.parse(String(init.body)));
        return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '已收到路径。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      };
    });
    for (const text of ['/unknown-path', '/usr/local/project/src/main.ts', '/forma-frontend-design-studio 从github获取这个项目']) {
      const before = await page.evaluate(() => window.__slashRequests.length);
      const composer = page.getByRole('textbox', { name: '任务输入框', exact: true });
      await composer.fill(text);
      assert.equal(await page.locator('.reference-autocomplete').count(), 0);
      await composer.press('Enter');
      await page.waitForFunction(before => window.__slashRequests.length > before && window.__models.snapshot().sessions.work[0].status !== 'run', before);
      assert.equal(await page.evaluate(text => window.__slashRequests.at(-1).messages.some(message => message.role === 'user' && String(message.content).includes(text)), text), true);
      assert.equal(await composer.inputValue(), '');
    }
  });
  await checkDesktopFeedback({ page, check, output });
  await check('运行状态不泄漏旧会话，桌面缩放无横向溢出', async () => {
    await page.evaluate(() => window.__models.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }));
    assert.equal(await page.locator('.run-progress-notice').count(), 0);
    for (const scale of [1, 1.25, 1.5]) {
      await page.evaluate(scale => { document.documentElement.style.zoom = String(scale); }, scale);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
    }
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = { message: String(error), stack: error.stack };
  if (page) {
    report.diagnostics = await page.evaluate(() => ({ session: window.__models?.snapshot().sessions.work[0], calls: window.__interactionBackend?.calls.slice(-25), unknown: window.__interactionBackend?.unknown })).catch(() => null);
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  if (page) coverage = await page.coverage.stopJSCoverage().catch(() => []);
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(coverage));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
}
console.log(JSON.stringify(report, null, 2));
