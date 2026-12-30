import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { checkProjectConventions } from './project-conventions-browser-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const output = path.resolve(environment.repositoryRoot, '.dgb-local/git-skills-20261106/browser-' + Date.now());
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const report = { status: 'running', scope: '真实Shell/设置/命令面板；隔离桌面Chrome与合成原生KV，无Provider或用户项目', checks: [], errors: [], external: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
async function openSettings() {
  await page.locator('.sidebar').getByRole('button', { name: '技能与连接器', exact: true }).click();
  await page.locator('#settings-tab-skills[aria-selected="true"]').waitFor();
  await page.locator('.skills-card').first().waitFor();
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
  await page.goto(origin + '/git-skills-preview?fixture=workbench');
  await page.locator('.assistant-turn').last().waitFor({ state: 'attached' });
  await openSettings();
  const section = page.getByLabel('技能与服务列表', { exact: true });
  const styleSwitch = page.getByRole('switch', { name: '启用 阿里编码规范（实践摘要）', exact: true });
  await check('全新设置显示十项内置技能，阿里编码规范默认启用', async () => {
    const builtin = section.locator('article').filter({ hasText: '内置 Skill' });
    assert.equal(await builtin.count(), 10);
    assert.equal(await builtin.getByRole('switch', { checked: true }).count(), 10);
    assert.equal(await styleSwitch.getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByLabel('SKILL.md 说明').count(), 0);
    await section.getByRole('searchbox').fill('阿里');
    assert.equal(await builtin.count(), 1);
    await builtin.getByRole('button', { name: /查看 阿里编码规范/ }).click();
    assert.match(await page.getByLabel('SKILL.md 说明').innerText(), /无项目规范时.*已有封装[\s\S]*BigDecimal/);
    await section.getByRole('searchbox').fill('');
  });
  await check('选择技能显示正文，资源由运行时按需读取，不在会话中全量注入', async () => {
    await section.getByRole('button', { name: /查看 Git提交与推送/ }).click();
    const source = page.getByLabel('SKILL.md 说明');
    await source.getByText(/references\/push-failures\.md/).first().waitFor();
    assert.doesNotMatch(await source.innerText(), /Authentication failed/);
    const resource = await page.evaluate(async () => {
      const { getAgentSettings } = await import('/src/api/agentSettings.ts');
      const { readAvailableSkillResource } = await import('/src/api/skillRegistry.ts');
      return readAvailableSkillResource(getAgentSettings(), 'codeghost-git-delivery', 'references/push-failures.md', 'D:/fixture/interaction-project');
    });
    assert.match(resource, /Authentication failed/);
    await page.screenshot({ path: path.join(output, 'skills-dark.png') });
  });
  await check('逐项停用同步到Agent列表和读取，再加载仍保留', async () => {
    await styleSwitch.click();
    assert.equal(await styleSwitch.getAttribute('aria-checked'), 'false');
    const result = await page.evaluate(async () => {
      const { getAgentSettings } = await import('/src/api/agentSettings.ts');
      const { listAvailableSkills, readAvailableSkill } = await import('/src/api/skillRegistry.ts');
      const { flushPersistentKv } = await import('/src/api/persistentKv.ts');
      await flushPersistentKv();
      let denied = '';
      try { await readAvailableSkill(getAgentSettings(), 'codeghost-alibaba-style', 'D:/fixture/interaction-project'); } catch (error) { denied = String(error); }
      return { count: (await listAvailableSkills(getAgentSettings(), 'D:/fixture/interaction-project')).length, denied };
    });
    assert.equal(result.count, 9); assert.match(result.denied, /不存在或已停用/);
    await page.reload(); await page.locator('.assistant-turn').last().waitFor({ state: 'attached' }); await openSettings();
    assert.equal(await styleSwitch.getAttribute('aria-checked'), 'false');
    await styleSwitch.click();
  });
  await check('全局停用拒绝使用，关闭项目发现不关闭内置技能', async () => {
    await page.getByRole('button', { name: /技能偏好/ }).click();
    await page.getByRole('switch', { name: '启用 Skills', exact: true }).click();
    assert.equal(await styleSwitch.isDisabled(), true);
    assert.equal(await page.evaluate(async () => { const { getAgentSettings } = await import('/src/api/agentSettings.ts'); const { listAvailableSkills } = await import('/src/api/skillRegistry.ts'); return (await listAvailableSkills(getAgentSettings())).length; }), 0);
    await page.getByRole('switch', { name: '启用 Skills', exact: true }).click();
    await page.getByRole('switch', { name: '自动发现项目 Skills', exact: true }).click();
    assert.equal(await page.evaluate(async () => { const { getAgentSettings } = await import('/src/api/agentSettings.ts'); const { listAvailableSkills } = await import('/src/api/skillRegistry.ts'); return (await listAvailableSkills(getAgentSettings())).length; }), 10);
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
  await checkProjectConventions({ page, output, check });
  await check('命令面板选择技能插入原对话，不提前执行操作', async () => {
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    await page.locator('.settings-workspace').waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+Shift+P');
    await page.getByRole('combobox', { name: '搜索命令', exact: true }).fill('codeghost-alibaba-style');
    await page.getByRole('option', { name: /Skill：codeghost-alibaba-style/ }).click();
    assert.match(await page.locator('#chatInput').inputValue(), /请使用 Skill「codeghost-alibaba-style」处理/);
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
