import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_FEEDBACK_BOUNDARY_OUTPUT
  || path.join(environment.repositoryRoot, '.dgb-local/desktop-feedback-20261112/boundaries'));
await mkdir(output, { recursive: true });
const report = { scope: '真实组件与CSS；合成目录授权、内存存储，无付费模型', checks: [], errors: [], external: [] };
const check = async (name, run) => { await run(); report.checks.push(name); };
let server, browser, context, page;
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false,
    publicDir: path.join(environment.appRoot, 'public'), plugins: [react()], appType: 'custom',
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true,
      watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/feedback-boundaries', async (request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/feedback-boundaries',
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/model-settings.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    window.__CODEGHOST_TEST__ = true;
    const original = window.__TAURI_INTERNALS__.invoke;
    const invoke = async (command, args = {}) => {
      if (command === 'get_api_key') return 'synthetic-model-key';
      if (command === 'read_project_instructions') return [];
      if (['set_workspace_root', 'authorize_workspace'].includes(command))
        return { path: args.path, name: '合成项目', has_git: false };
      return original(command, args);
    };
    window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  });
  page = await context.newPage();
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.goto(origin + '/feedback-boundaries', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.__models));
  await check('会话重命名与移回普通对话保留目录和消息', async () => {
    await page.evaluate(() => {
      window.__models.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'fixture-conversation',
        patch: { workspaceKind: 'project', workspacePath: 'D:/fixture/boundary-project' } } });
    });
    const before = await page.evaluate(() => JSON.stringify(window.__models.snapshot().sessions.work[0].messages));
    const more = page.getByRole('button', { name: '更多会话操作', exact: true });
    await more.click(); await page.getByRole('menuitem', { name: '重命名会话', exact: true }).click();
    await page.getByRole('textbox', { name: '新的会话名称', exact: true }).fill('重命名边界验证');
    await page.getByRole('button', { name: '保存名称', exact: true }).click();
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].title === '重命名边界验证');
    await more.click(); await page.getByRole('menuitem', { name: '移到普通对话', exact: true }).click();
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].workspaceKind === 'default');
    const session = await page.evaluate(() => window.__models.snapshot().sessions.work[0]);
    assert.equal(session.workspacePath, 'D:/fixture/boundary-project');
    assert.equal(JSON.stringify(session.messages), before);
  });
  await check('只切换最近目录不会擅自改变普通对话分类', async () => {
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: {
      recentWorkspacePaths: ['D:/fixture/recent-directory'] } }));
    await page.getByRole('button', { name: '选择本次会话的项目文件夹', exact: true }).click();
    await page.getByRole('menuitem', { name: '切换到 recent-directory', exact: true }).click();
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].workspacePath === 'D:/fixture/recent-directory');
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work[0].workspaceKind), 'default');
  });
  await check('切换会话后的迟到目录失败不覆盖新会话', async () => {
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      const invoke = (command, args) => command === 'set_workspace_root' && args?.path === 'D:/fixture/late-directory'
        ? new Promise((resolve, reject) => { window.__boundaryDirectoryReject = () => reject(Error('合成迟到失败')); })
        : original(command, args);
      window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
      window.__models.dispatch({ type: 'SET', payload: { recentWorkspacePaths: ['D:/fixture/late-directory'] } });
    });
    await page.getByRole('button', { name: '选择本次会话的项目文件夹', exact: true }).click();
    await page.getByRole('menuitem', { name: '切换到 late-directory', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__boundaryDirectoryReject));
    await page.evaluate(() => {
      const base = window.__models.snapshot().sessions.work[0];
      window.__models.dispatch({ type: 'CREATE_SESSION', payload: { ...base, id: 'boundary-other',
        title: '其他会话', workspacePath: 'D:/fixture/other' } });
      window.__models.dispatch({ type: 'SET', payload: { sessionId: 'boundary-other' } });
    });
    await page.waitForFunction(() => window.__models.snapshot().sessionId === 'boundary-other');
    await page.evaluate(async () => {
      window.__boundaryDirectoryReject();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const sessions = await page.evaluate(() => window.__models.snapshot().sessions.work);
    assert.equal(sessions.find(session => session.id === 'boundary-other').workspacePath, 'D:/fixture/other');
    assert.equal(sessions.find(session => session.id === 'fixture-conversation').workspacePath, 'D:/fixture/recent-directory');
  });
  await check('无目录记忆空态和删除二次确认真实生效', async () => {
    await page.evaluate(async () => {
      const { mountMemoryBoundaryFixture } = await import('/src/__tests__/desktop-feedback-boundaries.browser.tsx');
      window.__disposeMemoryBoundary = mountMemoryBoundaryFixture('');
    });
    const memory = page.getByRole('region', { name: '永久与单日记忆管理', exact: true });
    await memory.getByText('选择会话工作区后查看该目录的单日记忆；不同目录不会混用。', { exact: true }).waitFor();
    await page.evaluate(async () => {
      window.__disposeMemoryBoundary();
      const { persistentStorage, flushPersistentKv } = await import('/src/api/persistentKv.ts');
      const { projectMemoryWorkspaceKey } = await import('/src/api/projectMemory.ts');
      const { mountMemoryBoundaryFixture } = await import('/src/__tests__/desktop-feedback-boundaries.browser.tsx');
      persistentStorage.setItem('codeghost.daily-memory.v1', JSON.stringify([{ id: 'boundary-memory',
        sessionId: 'fixture-conversation', workspace: projectMemoryWorkspaceKey('D:/fixture/boundary-project'),
        day: '2026-11-12', updatedAt: '2026-11-12T08:00:00Z', text: '合成摘录：保留目录。' }]));
      await flushPersistentKv();
      window.__disposeMemoryBoundary = mountMemoryBoundaryFixture('D:/fixture/boundary-project');
    });
    await memory.locator('.custom-skill-card summary').click();
    await memory.getByRole('button', { name: '删除摘录', exact: true }).click();
    assert.equal(await memory.locator('.custom-skill-card').count(), 1);
    await memory.getByRole('button', { name: '确认删除此条', exact: true }).click();
    await memory.getByText('当前日期 0 条，最多展示最近 20 条；删除日记不会删除会话或永久记忆。', { exact: true }).waitFor();
    assert.equal(await memory.locator('.custom-skill-card').count(), 0);
    await page.evaluate(() => window.__disposeMemoryBoundary());
  });
  await check('项目选择处理非Error异常，内嵌过程显示真实等待状态', async () => {
    await page.evaluate(async () => {
      const { mountPickerBoundaryFixture } = await import('/src/__tests__/desktop-feedback-boundaries.browser.tsx');
      window.__disposePickerBoundary = mountPickerBoundaryFixture();
    });
    const picker = page.getByRole('dialog', { name: '选择归属项目', exact: true });
    await picker.getByRole('button', { name: '选择其他文件夹…', exact: true }).click();
    await picker.getByRole('alert').filter({ hasText: '选择项目失败，请重试。' }).waitFor();
    assert.equal(await picker.getByRole('button', { name: '选择其他文件夹…', exact: true }).isEnabled(), true);
    await page.evaluate(async () => {
      window.__disposePickerBoundary();
      const { mountEmbeddedActivityFixture } = await import('/src/__tests__/desktop-feedback-boundaries.browser.tsx');
      window.__disposeActivityBoundary = mountEmbeddedActivityFixture();
    });
    const activity = page.locator('.development-activity.embedded');
    await activity.waitFor(); assert.equal(await activity.getAttribute('data-quiet'), 'true');
    assert.equal(await activity.locator('.development-heading > img').count(), 0);
    await page.evaluate(() => window.__disposeActivityBoundary());
  });
  await check('空目录键不生成无效项目标签', async () => {
    const options = await page.evaluate(async () => {
      const { sessionProjectOptions } = await import('/src/api/sessionProjects.ts');
      return sessionProjectOptions([{ workspaceKind: 'project', workspacePath: '/' }], []);
    });
    assert.deepEqual(options, []);
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack || error); process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
} finally {
  if (page) await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage().catch(() => [])));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
}
console.log(JSON.stringify(report, null, 2));
