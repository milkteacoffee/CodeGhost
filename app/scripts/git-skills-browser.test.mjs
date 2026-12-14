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
const output = path.resolve(environment.repositoryRoot, '.dgb-local/git-skills-20261106/browser-' + Date.now());
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const report = { status: 'running', scope: '真实Shell/设置/命令面板；隔离桌面Chrome与合成原生KV，无Provider或用户项目', checks: [], errors: [], external: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
async function openSettings() {
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  await page.getByRole('tab', { name: 'Agent 与 Skills', exact: true }).click();
  await page.getByLabel('CodeGhost 内置 Skills', { exact: true }).scrollIntoViewIfNeeded();
}
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom', cacheDir: path.join(output, 'vite-cache'),
    plugins: [react()], resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/.dgb-local/**'] } } });
  server.middlewares.use('/git-skills-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/git-skills-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>')); }
    catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    const fixture = window.__interactionBackend;
    for (const [key, value] of JSON.parse(sessionStorage.getItem('synthetic-skill-disk') || '[]')) fixture.disk.set(key, value);
    const previous = window.__TAURI_INTERNALS__.invoke;
    const invoke = async (command, args) => {
      const result = await previous(command, args);
      if (command.startsWith('persistent_kv_')) sessionStorage.setItem('synthetic-skill-disk', JSON.stringify([...fixture.disk]));
      return result;
    };
    window.__TAURI_INTERNALS__.invoke = invoke;
    window.__TAURI__.core.invoke = invoke;
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/git-skills-preview');
  await page.locator('.assistant-turn').last().waitFor({ state: 'attached' });
  await openSettings();
  const section = page.getByLabel('CodeGhost 内置 Skills', { exact: true });
  const debugSwitch = page.getByRole('switch', { name: '启用内置 Skill：缺陷定位与修复', exact: true });
  await check('全新设置显示六项内置技能，无需安装或模型请求', async () => {
    assert.equal(await section.getByRole('switch').count(), 6);
    assert.ok((await section.innerText()).includes('已启用 6 / 6'));
    assert.equal(await debugSwitch.getAttribute('aria-checked'), 'true');
  });
  await check('源文与资源可展开阅读，不在会话中全量注入', async () => {
    const article = section.locator('article').filter({ hasText: 'codeghost-git-delivery' });
    const source = article.getByLabel('codeghost-git-delivery 技能源文');
    assert.equal(await source.isVisible(), false);
    await article.getByText('查看 SKILL.md', { exact: true }).click();
    assert.match(await source.innerText(), /name: codeghost-git-delivery/);
    const resource = article.getByText('references/push-failures.md', { exact: true });
    await resource.click();
    assert.match(await article.innerText(), /Authentication failed/);
    await page.screenshot({ path: path.join(output, 'skills-dark.png') });
  });
  await check('逐项停用同步到Agent列表和读取，再加载仍保留', async () => {
    await debugSwitch.click();
    assert.equal(await debugSwitch.getAttribute('aria-checked'), 'false');
    const result = await page.evaluate(async () => {
      const { getAgentSettings } = await import('/src/api/agentSettings.ts');
      const { listAvailableSkills, readAvailableSkill } = await import('/src/api/skillRegistry.ts');
      const { flushPersistentKv } = await import('/src/api/persistentKv.ts');
      await flushPersistentKv();
      let denied = '';
      try { await readAvailableSkill(getAgentSettings(), 'codeghost-debug', 'D:/fixture/interaction-project'); } catch (error) { denied = String(error); }
      return { count: (await listAvailableSkills(getAgentSettings(), 'D:/fixture/interaction-project')).length, denied };
    });
    assert.equal(result.count, 5); assert.match(result.denied, /不存在或已停用/);
    await page.reload(); await page.locator('.assistant-turn').last().waitFor({ state: 'attached' }); await openSettings();
    assert.equal(await debugSwitch.getAttribute('aria-checked'), 'false');
    await debugSwitch.click();
  });
  await check('全局停用拒绝使用，关闭项目发现不关闭内置技能', async () => {
    await page.getByRole('switch', { name: '启用 Skills', exact: true }).click();
    assert.equal(await debugSwitch.isDisabled(), true);
    assert.equal(await page.evaluate(async () => { const { getAgentSettings } = await import('/src/api/agentSettings.ts'); const { listAvailableSkills } = await import('/src/api/skillRegistry.ts'); return (await listAvailableSkills(getAgentSettings())).length; }), 0);
    await page.getByRole('switch', { name: '启用 Skills', exact: true }).click();
    await page.getByRole('switch', { name: '自动发现项目 Skills', exact: true }).click();
    assert.equal(await page.evaluate(async () => { const { getAgentSettings } = await import('/src/api/agentSettings.ts'); const { listAvailableSkills } = await import('/src/api/skillRegistry.ts'); return (await listAvailableSkills(getAgentSettings())).length; }), 6);
  });
  await check('桌面明暗主题与较小桌面窗口没有横向溢出', async () => {
    for (const [theme, width] of [['light', 1440], ['dark', 1100]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(value => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: value } }), theme);
      await section.locator('article').first().scrollIntoViewIfNeeded();
      const bounds = await section.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
      assert.ok(bounds.scroll <= bounds.client + 1, JSON.stringify(bounds));
      await page.screenshot({ path: path.join(output, 'skills-' + theme + '-' + width + '.png') });
    }
  });
  await check('命令面板选择技能插入原对话，不提前执行操作', async () => {
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    await page.keyboard.press('Control+Shift+P');
    await page.getByRole('textbox', { name: '搜索命令', exact: true }).fill('codeghost-skill-authoring');
    await page.getByRole('option', { name: /Skill：codeghost-skill-authoring/ }).click();
    assert.match(await page.locator('#chatInput').inputValue(), /请使用 Skill「codeghost-skill-authoring」处理/);
    assert.equal(await page.getByRole('dialog', { name: '命令面板', exact: true }).count(), 0);
  });
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.status = 'passed'; report.finishedAt = new Date().toISOString();
} catch (error) {
  report.status = 'failed'; report.failure = String(error);
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') });
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await server?.close(); console.log(output);
}
