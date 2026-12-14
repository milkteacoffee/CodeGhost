import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { verifyAutomationDashboard } from './automation-dashboard-browser-checks.mjs';
import { verifyClientUiDetails } from './client-ui-details-browser-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_SCHEDULED_OUTPUT ?? path.join(environment.repositoryRoot,
  '.dgb-local/scheduled-tasks-20261108/browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', checks: [], errors: [], blocked: [],
  scope: '真实Shell与桌面DOM，合成IPC和独立目录；不访问个人配置、不发付费模型请求' };
let server, browser, currentPage;
const check = async (name, operation) => { await operation(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, appType: 'custom',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/scheduled-preview', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/scheduled-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version();
  for (const { width, height, theme, textSize = 'standard', deviceScaleFactor = 1 } of [
    { width: 1600, height: 960, theme: 'dark' }, { width: 1100, height: 820, theme: 'dark' },
    { width: 1440, height: 900, theme: 'light' }, { width: 1100, height: 820, theme: 'light', textSize: 'large' },
    { width: 1280, height: 768, theme: 'dark', deviceScaleFactor: 1.25 },
  ]) {
    const label = [width, theme, textSize, deviceScaleFactor].join('-');
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, locale: 'zh-CN' });
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) { return route.continue(); }
      report.blocked.push(route.request().url()); return route.abort();
    });
    await context.addInitScript(interactionBackendFixture);
    await context.addInitScript(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
        if (command === 'list_configured_providers') { return [{ id: 'deepseek', has_key: true }]; }
        if (command === 'get_api_key') { return null; }
        return original(command, args);
      };
      window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
    });
    const page = await context.newPage();
    currentPage = page;
    page.on('pageerror', error => report.errors.push(error.message));
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await page.goto(origin + '/scheduled-preview', { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
    await verifyClientUiDetails({ page, check, label, theme, textSize, output });
    await page.evaluate(async () => {
      const { saveProviderOverride } = await import('/src/api/providerConfigStore.ts');
      saveProviderOverride('deepseek', { enabled: true, models: ['fixture-model'], pricing: {
        'fixture-model': { currency: 'CNY', inputPerMillion: 1, outputPerMillion: 2 } } });
      window.__interaction.dispatch({ type: 'SET', payload: { providerId: 'deepseek', model: 'fixture-model' } });
    });
    await check(label + '：一级自动化切换主区域并保留聊天草稿', async () => {
      await page.locator('#chatInput').fill('合成保留草稿');
      await page.locator('#chatInput').evaluate(element => { element.dataset.automationRetained = 'yes'; });
      await page.getByRole('button', { name: '自动化', exact: true }).click();
      await page.getByRole('button', { name: '创建第一个任务', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '新建定时任务', exact: true }).count(), 0);
      assert.match(await page.locator('#automation-workspace').innerText(), /把重复的事，交给自动化/);
      assert.equal(await page.locator('main.chat').isVisible(), false);
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await page.getByRole('button', { name: '任务', exact: true }).count(), 0);
      const metrics = await page.locator('#automation-workspace').boundingBox();
      assert.ok(metrics.width > 500 && metrics.x > 180, JSON.stringify(metrics));
      await page.getByRole('button', { name: '会话', exact: true }).click();
      assert.equal(await page.locator('#chatInput').inputValue(), '合成保留草稿');
      assert.equal(await page.locator('#chatInput').getAttribute('data-automation-retained'), 'yes');
      await page.getByRole('button', { name: '自动化', exact: true }).click();
      assert.equal(await page.getByText('当前对话暂无计划').count(), 0);
    });
    await check(label + '：聊天预约复制草稿、模型与目录，取消不发送且恢复焦点', async () => {
      await page.getByRole('button', { name: '会话', exact: true }).click();
      await page.getByRole('button', { name: '预约执行', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: '新建定时任务', exact: true });
      assert.equal(await drawer.getByLabel('Agent 指令', { exact: true }).inputValue(), '合成保留草稿');
      assert.equal(await drawer.getByRole('checkbox').last().isChecked(), false);
      await drawer.getByRole('button', { name: /执行设置/ }).click();
      assert.ok(await drawer.getByLabel('项目目录', { exact: true }).inputValue());
      assert.match(await drawer.getByRole('combobox', { name: '执行模型', exact: true }).innerText(), /fixture-model/);
      await drawer.getByLabel('Agent 指令', { exact: true }).fill('只修改预约，不改聊天');
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      assert.equal(await page.locator('#chatInput').inputValue(), '合成保留草稿');
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '预约执行');
      await page.getByRole('button', { name: '自动化', exact: true }).click();
      assert.equal(await page.locator('.automation-task-card').count(), 0);
    });
    await check(label + '：核心表单、默认折叠、居中弹窗与必填禁用', async () => {
      await page.evaluate(({ theme, textSize }) => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme, textSize } }), { theme, textSize });
      await page.getByRole('button', { name: '创建第一个任务', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建定时任务', exact: true });
      const settings = dialog.getByRole('button', { name: /执行设置/ });
      assert.equal(await settings.getAttribute('aria-expanded'), 'false');
      assert.equal(await dialog.getByLabel('项目目录', { exact: true }).isVisible(), false);
      assert.equal(await dialog.getByRole('combobox', { name: '执行模型', exact: true }).isVisible(), false);
      assert.equal(await dialog.getByText('本地自动执行', { exact: true }).count(), 0);
      assert.equal(await dialog.locator('.scheduled-core > *').count(), 3);
      await dialog.getByLabel('任务名称', { exact: true }).focus();
      await page.keyboard.press('Shift+Tab');
      assert.equal(await dialog.getByRole('button', { name: '关闭定时任务编辑' }).evaluate(element => element === document.activeElement), true);
      await page.keyboard.press('Shift+Tab');
      assert.equal(await dialog.getByRole('button', { name: '取消', exact: true }).evaluate(element => element === document.activeElement), true);
      await dialog.getByRole('checkbox').last().check();
      assert.equal(await dialog.getByRole('button', { name: '创建并启用' }).isEnabled(), false);
      const metrics = await dialog.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const core = element.querySelector('.scheduled-core').getBoundingClientRect();
        const row = [...element.querySelector('.scheduled-time-row').children].map(control => control.getBoundingClientRect());
        const coreFields = [...element.querySelector('.scheduled-core').children].map(control => control.getBoundingClientRect());
        const footer = element.querySelector('footer').getBoundingClientRect();
        return { centered: Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 2 && Math.abs(rect.y + rect.height / 2 - innerHeight / 2) < 2 && rect.width <= 672,
          fits: rect.top >= 0 && rect.bottom <= innerHeight + 1 && footer.bottom <= rect.bottom,
          coreHeight: core.height, instructionHeight: element.querySelector('textarea').clientHeight,
          gaps: coreFields.slice(1).map((field, index) => field.top - coreFields[index].bottom),
          nameHeight: element.querySelector('.scheduled-name-input').getBoundingClientRect().height,
          resize: getComputedStyle(element.querySelector('textarea')).resize,
          equalWidths: row.length === 2 && Math.abs(row[0].width - row[1].width) < 2,
          sameRow: row.every(control => Math.abs(control.y + control.height / 2 - row[0].y - row[0].height / 2) < 2),
          overflow: element.scrollWidth > element.clientWidth + 1,
          background: getComputedStyle(element).backgroundColor,
          inputBackground: getComputedStyle(element.querySelector('textarea')).backgroundColor };
      });
      assert.equal(metrics.centered, true, JSON.stringify(metrics)); assert.equal(metrics.fits, true);
      assert.ok(metrics.instructionHeight >= 128 && metrics.instructionHeight <= 192, JSON.stringify(metrics));
      assert.ok(metrics.coreHeight < 500); assert.equal(metrics.nameHeight, 40);
      assert.ok(metrics.gaps.every(gap => Math.abs(gap - 24) < 2), JSON.stringify(metrics));
      assert.equal(metrics.resize, 'none'); assert.equal(metrics.equalWidths, true, JSON.stringify(metrics)); assert.equal(metrics.sameRow, true);
      assert.equal(metrics.overflow, false); assert.notEqual(metrics.background, metrics.inputBackground);
      await dialog.getByLabel('Agent 指令', { exact: true }).focus();
      await page.waitForFunction(() => document.getAnimations().every(animation => !(animation instanceof CSSTransition) || animation.playState !== 'running'));
      const focusStyle = await dialog.getByLabel('Agent 指令', { exact: true }).evaluate(element => { const style = getComputedStyle(element); return { border: style.borderWidth, outline: style.outlineStyle, shadow: style.boxShadow }; });
      assert.equal(focusStyle.border, '0px'); assert.equal(focusStyle.outline, 'none'); assert.notEqual(focusStyle.shadow, 'none');
      await page.screenshot({ path: path.join(output, 'core-' + label + '.png') });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
    });
    await check(label + '：创建每日任务、模型绑定与显式授权', async () => {
      await page.getByRole('button', { name: '创建第一个任务', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建定时任务', exact: true });
      await dialog.getByLabel('任务名称', { exact: true }).fill('合成每日检查');
      await dialog.getByLabel('Agent 指令', { exact: true }).fill('只读检查最近改动并报告风险');
      await dialog.getByRole('button', { name: /执行设置/ }).click();
      await dialog.getByLabel('每次预算（¥）', { exact: true }).fill('2.5');
      await dialog.getByLabel('最长运行（分钟）', { exact: true }).fill('15');
      await dialog.getByRole('combobox', { name: '执行模型', exact: true }).click();
      await dialog.getByRole('option', { name: /fixture-model/ }).click();
      await dialog.getByRole('button', { name: /执行设置/ }).click();
      assert.equal(await dialog.getByRole('button', { name: '创建并启用' }).isEnabled(), false);
      await dialog.getByLabel('任务名称', { exact: true }).fill('   ');
      await dialog.getByRole('checkbox').last().check();
      assert.equal(await dialog.getByRole('button', { name: '创建并启用' }).isEnabled(), false);
      await dialog.getByLabel('任务名称', { exact: true }).fill('合成每日检查');
      await dialog.getByLabel('执行时间', { exact: true }).fill('');
      await dialog.getByRole('checkbox').last().check();
      assert.equal(await dialog.getByRole('button', { name: '创建并启用' }).isEnabled(), false);
      await dialog.getByLabel('执行时间', { exact: true }).fill('09:00');
      await dialog.getByRole('checkbox').last().check();
      await dialog.getByRole('button', { name: '创建并启用' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.locator('.automation-task-card').filter({ hasText: '合成每日检查' }).waitFor();
      assert.equal(await page.evaluate(() => window.__interaction.read().sessionId), 'interaction-session-0');
      assert.equal(await page.locator('.automation-task-card').count(), 1);
    });
    await check(width + '：暂停、每周重启、改动撤销旧授权与Esc返回', async () => {
      await page.getByRole('button', { name: '暂停计划', exact: true }).click();
      await page.getByRole('button', { name: '编辑 / 启用', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '编辑定时任务', exact: true });
      assert.equal(await dialog.getByRole('button', { name: /执行设置/ }).getAttribute('aria-expanded'), 'false');
      await dialog.getByRole('button', { name: /执行设置/ }).click();
      assert.equal(await dialog.getByLabel('每次预算（¥）', { exact: true }).inputValue(), '2.5');
      assert.equal(await dialog.getByLabel('最长运行（分钟）', { exact: true }).inputValue(), '15');
      assert.match(await dialog.getByRole('combobox', { name: '执行模型', exact: true }).innerText(), /fixture-model/);
      await dialog.getByLabel('每次预算（¥）', { exact: true }).fill('0');
      await dialog.getByRole('button', { name: /执行设置/ }).click();
      await dialog.getByRole('checkbox').last().check();
      await dialog.getByRole('button', { name: '保存并启用' }).click();
      await dialog.getByRole('alert').waitFor();
      assert.equal(await dialog.getByRole('button', { name: /执行设置/ }).getAttribute('aria-expanded'), 'true');
      await dialog.getByLabel('每次预算（¥）', { exact: true }).fill('2.5');
      await dialog.screenshot({ path: path.join(output, 'settings-' + label + '.png') });
      await dialog.getByRole('button', { name: /执行设置/ }).click();
      await dialog.getByRole('combobox', { name: '重复方式', exact: true }).click();
      await dialog.getByRole('option', { name: '每周', exact: true }).click();
      await dialog.getByRole('combobox', { name: '星期', exact: true }).click();
      await dialog.getByRole('option', { name: '周五', exact: true }).click();
      await dialog.getByRole('checkbox').last().check();
      await dialog.getByLabel('执行时间', { exact: true }).fill('16:30');
      assert.equal(await dialog.getByRole('button', { name: '保存并启用' }).isEnabled(), false);
      await dialog.getByRole('checkbox').last().check();
      await dialog.getByRole('button', { name: '保存并启用' }).click();
      await dialog.waitFor({ state: 'detached' });
      assert.match(await page.locator('.automation-task-card').innerText(), /每周五 16:30/);
      await page.getByRole('button', { name: '编辑', exact: true }).click();
      await dialog.getByRole('combobox', { name: '重复方式', exact: true }).click();
      await dialog.getByRole('option', { name: '仅一次', exact: true }).click();
      await dialog.getByLabel('执行日期', { exact: true }).fill('2020-01-01T12:00');
      await dialog.getByRole('checkbox').last().check();
      assert.equal(await dialog.getByRole('button', { name: '保存并启用' }).isEnabled(), false);
      await dialog.getByRole('combobox', { name: '重复方式', exact: true }).focus();
      await page.keyboard.press('ArrowDown');
      await dialog.getByRole('option', { name: '每天', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('dialog').count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('dialog').count(), 0);
    });
    await check(width + '：手动运行确认、失败暂停、结果不抢占对话', async () => {
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: '立即运行', exact: true }).click();
      await page.getByRole('button', { name: /运行记录/ }).click();
      await page.getByRole('button', { name: '查看结果', exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector('.automation-run')?.textContent.includes('密钥'));
      assert.equal(await page.evaluate(() => window.__interaction.read().sessionId), 'interaction-session-0');
      await page.getByRole('button', { name: /全部任务/ }).click();
      assert.match(await page.locator('.automation-task-card').innerText(), /需处理/);
      await page.getByRole('button', { name: /运行记录/ }).click();
      await page.getByRole('button', { name: '查看结果', exact: true }).click();
      await page.waitForFunction(() => window.__interaction.read().sessionId.startsWith('scheduled-'));
      assert.match(await page.locator('.chat').innerText(), /缺少密钥/);
    });
    await check(width + '：筛选任务与桌面边界无溢出', async () => {
      await page.getByRole('button', { name: '自动化', exact: true }).click();
      await page.getByRole('searchbox', { name: '搜索自动化任务' }).fill('不存在');
      assert.equal(await page.locator('.automation-task-card').count(), 0);
      await page.getByRole('searchbox', { name: '搜索自动化任务' }).fill('');
      const overflow = await page.evaluate(() => ({ document: document.documentElement.scrollWidth > innerWidth + 1,
        cards: [...document.querySelectorAll('.automation-task-card')].some(element => element.scrollWidth > element.clientWidth + 1) }));
      assert.deepEqual(overflow, { document: false, cards: false });
      await page.screenshot({ path: path.join(output, 'scheduled-' + label + '.png') });
      await page.getByRole('button', { name: '编辑 / 启用', exact: true }).click();
      await page.getByRole('dialog').screenshot({ path: path.join(output, 'editor-' + label + '.png') });
      await page.keyboard.press('Escape');
    });
    await verifyAutomationDashboard({ page, check, label, textSize, output });
    const coverage = await page.coverage.stopJSCoverage();
    await writeFile(path.join(output, 'coverage-' + label + '.json'), JSON.stringify(coverage.filter(entry =>
      /ScheduledTask|scheduledTask|Automation|WorkspaceNavigation/.test(entry.url))));
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.blocked, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack ?? error);
  if (currentPage && !currentPage.isClosed()) {
    await currentPage.screenshot({ path: path.join(output, 'failure.png') });
    await writeFile(path.join(output, 'failure.html'), await currentPage.content());
  }
  throw error;
}
finally {
  if (browser) { await browser.close(); }
  if (server) { await server.close(); }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
