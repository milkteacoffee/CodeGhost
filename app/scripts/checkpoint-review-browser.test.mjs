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
const output = path.resolve(process.env.CODEGHOST_REVIEW_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/checkpoint-review-20261111/browser'));
await mkdir(output, { recursive: true });
const result = { scope: '真实Chat、TaskChanges和运行提示组件；桌面Chrome；隔离内存IPC，不使用个人文件、配置或付费模型；非准确EXE验收', checks: [], errors: [], external: [] };
let server, browser, context, page;
const check = async (name, run) => { await run(); result.checks.push(name); console.log('PASS ' + name); };
const file = name => page.locator('details.task-change-file').filter({ has: page.getByTitle('D:/checkpoint-review-desktop-fixture/' + name, { exact: true }) });
const calls = () => page.evaluate(() => window.__checkpointFixture.wire.calls.filter(call => call.command === 'review_checkpoint'));
const reset = async () => { await page.evaluate(() => window.__checkpointFixture.reset()); await page.getByRole('button', { name: '全部保留', exact: true }).waitFor(); await page.waitForFunction(() => !document.querySelector('[aria-label="刷新任务文件差异"]')?.disabled); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false, appType: 'custom', plugins: [tailwindcss(), react()],
    cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': environment.versionHistory } }, server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/checkpoint-review-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/checkpoint-review-preview', '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/checkpoint-review.browser.tsx"></script></html>')); } catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); result.browser = await browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.addInitScript(interactionBackendFixture);
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); result.external.push(route.request().url()); return route.abort(); });
  page = await context.newPage(); page.on('pageerror', error => result.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/checkpoint-review-preview'); await reset();
  await check('审查文件使用统一后缀图标、宽松行距、红绿计数，范围说明仅在帮助浮层', async () => {
    const icons = page.locator('.task-change-file > summary .review-file-icon');
    assert.equal(await icons.count(), 3);
    assert.ok((await icons.evaluateAll(elements => elements.map(element => element.getAttribute('data-file-type')))).every(kind => kind === 'typescript'));
    const row = page.locator('.task-change-file > summary').first();
    assert.equal(await row.evaluate(element => getComputedStyle(element).paddingTop), '6px');
    const added = await row.locator('.review-file-delta.added').evaluate(element => getComputedStyle(element).color);
    const removed = await row.locator('.review-file-delta.deleted').evaluate(element => getComputedStyle(element).color);
    assert.notEqual(added, removed);
    assert.equal(await page.getByText('比较说明', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '比较范围说明', exact: true }).hover();
    await page.getByRole('tooltip').filter({ hasText: '比较任务快照与当前文件' }).waitFor();
    await page.screenshot({ path: path.join(output, 'review-refined.png'), fullPage: true });
  });
  await check('批量审查使用图标加明确操作文字，悬浮说明清晰，保留可访问名称', async () => {
    for (const name of ['全部保留', '全部撤销']) {
      const button = page.getByRole('button', { name, exact: true });
      const label = name === '全部保留' ? '保留改动' : '撤销改动';
      assert.equal((await button.innerText()).trim(), label);
      assert.equal(await button.locator('svg').count(), 1);
      assert.equal(await button.evaluate(node => getComputedStyle(node).borderStyle), 'none');
      await button.hover({ force: true });
      await page.getByRole('tooltip').filter({ hasText: label }).waitFor();
    }
  });
  await check('运行中明确说明禁用原因，停止不等于完成，安全收尾后才解锁', async () => {
    await page.evaluate(() => window.__checkpointFixture.run());
    await page.getByText('修改中，结束后可审查', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '全部保留', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '停止并审查', exact: true }).click();
    await page.getByRole('button', { name: '正在停止…', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '全部撤销', exact: true }).isDisabled(), true);
    assert.equal(await page.evaluate(() => window.__checkpointFixture.wire.stopCount), 1);
    assert.equal((await calls()).length, 0);
    await page.evaluate(() => window.__checkpointFixture.finish());
    await page.waitForFunction(() => document.querySelector('[aria-label="全部保留"]')?.disabled === false);
  });
  await check('逐文件保留可取消，确认后仅移除该记录，重新打开仍保持结果', async () => {
    await file('src/main.ts').locator('summary').click();
    await file('src/main.ts').getByRole('button', { name: '保留此文件', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '确认保留改动' }); await dialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await calls()).length, 0);
    await file('src/main.ts').getByRole('button', { name: '保留此文件', exact: true }).click();
    await dialog.getByRole('button', { name: '确认保留', exact: true }).click();
    await file('src/main.ts').waitFor({ state: 'detached' });
    assert.equal((await calls())[0].args.action, 'keep');
    assert.deepEqual((await calls())[0].args.targets.map(target => target.path), ['src/main.ts']);
    await page.getByRole('button', { name: '重新打开审查' }).click();
    await file('src/new.ts').waitFor(); assert.equal(await file('src/main.ts').count(), 0);
  });
  await check('撤销新增文件有明确警告且仅选择该文件', async () => {
    await file('src/new.ts').locator('summary').click();
    await file('src/new.ts').getByRole('button', { name: '撤销此文件' }).click();
    const dialog = page.getByRole('dialog', { name: '确认撤销改动' }); assert.match(await dialog.innerText(), /新增的文件会删除/);
    await dialog.getByRole('button', { name: '确认撤销', exact: true }).click();
    await file('src/new.ts').waitFor({ state: 'detached' });
    assert.equal((await calls()).at(-1).args.action, 'restore'); assert.equal((await calls()).at(-1).args.all, false);
  });
  await check('过期差异拒绝覆盖，刷新后可重新审查', async () => {
    await reset(); await page.evaluate(() => window.__checkpointFixture.mutate());
    await page.getByRole('button', { name: '全部撤销', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '查看差异后已变化' }).waitFor();
    assert.equal(await page.evaluate(() => window.__checkpointFixture.wire.resolved.size), 0);
    await page.getByRole('button', { name: '刷新任务文件差异', exact: true }).click();
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await page.locator('.empty-review').filter({ hasText: '本次任务的已记录改动已完成审查' }).waitFor();
    assert.equal((await calls()).at(-1).args.targets.length, 4);
    assert.equal((await calls()).at(-1).args.all, true);
  });
  await check('快速重复确认只执行一次，处理中不能切换任务', async () => {
    await reset(); await page.evaluate(() => { window.__checkpointFixture.wire.hold = true; });
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    const confirm = page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true });
    await confirm.evaluate(button => { button.click(); button.click(); button.click(); });
    await page.getByRole('button', { name: '处理中…', exact: true }).waitFor();
    assert.equal((await calls()).length, 1); assert.equal(await page.locator('#task-change-snapshot').isDisabled(), true);
    await page.evaluate(() => window.__checkpointFixture.release());
    await page.locator('.empty-review').filter({ hasText: '本次任务的已记录改动已完成审查' }).waitFor();
  });
  await check('原生失败保留记录并支持显式重试，清理警告不伪装完全成功', async () => {
    await reset(); await page.evaluate(() => { window.__checkpointFixture.wire.fail = true; });
    await page.getByRole('button', { name: '全部撤销', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '模拟文件权限失败' }).waitFor();
    assert.equal(await page.evaluate(() => window.__checkpointFixture.wire.resolved.size), 0);
    await page.evaluate(() => { window.__checkpointFixture.wire.fail = false; window.__checkpointFixture.wire.cleanupWarning = true; });
    await page.getByRole('button', { name: '全部撤销', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).click();
    await page.getByText(/部分旧备份清理未完成/).waitFor();
  });
  await check('归档只读和不完整比较不可批量确认', async () => {
    await reset(); await page.getByRole('button', { name: '切换归档状态' }).click();
    assert.equal(await page.getByRole('button', { name: '全部保留', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '切换归档状态' }).click();
    await page.evaluate(() => { window.__checkpointFixture.wire.partial = true; });
    await page.getByRole('button', { name: '刷新任务文件差异', exact: true }).click();
    await page.getByText(/部分文件暂时无法检查/).waitFor();
    assert.equal(await page.getByRole('button', { name: '全部保留', exact: true }).isDisabled(), true);
    assert.equal(await file('src/main.ts').getByRole('button', { name: '保留此文件' }).count(), 0);
  });
  await check('桌面双主题与110%缩放可见可用，无横向溢出，Esc可取消确认', async () => {
    await reset();
    for (const [width, theme, zoom] of [[1440, 'dark', 1], [1100, 'light', 1.1]]) {
      await page.setViewportSize({ width, height: 960 }); await page.evaluate(({ theme, zoom }) => { document.querySelector('#app').setAttribute('data-theme', theme); document.body.style.zoom = String(zoom); }, { theme, zoom });
      await page.getByRole('button', { name: '全部保留', exact: true }).click();
      const dialog = page.getByRole('dialog'); await dialog.getByRole('button', { name: '取消', exact: true }).focus(); await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
      assert.equal(await page.locator('aside').evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
      await page.screenshot({ path: path.join(output, 'desktop-' + width + '-' + theme + '.png') });
    }
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => { document.querySelector('#app').setAttribute('data-theme', 'dark'); document.body.style.zoom = '1'; });
  const toggleChat = () => page.getByRole('button', { name: '切换真实聊天' }).click();
  const noChatReview = async () => {
    assert.equal(await page.locator('.chat .task-checkpoint-bar').count(), 0);
    assert.equal(await page.locator('.chat').getByText('本轮改动可撤销', { exact: true }).count(), 0);
    assert.equal(await page.locator('.chat').getByRole('button', { name: '停止并审查', exact: true }).count(), 0);
  };
  await check('重新打开真实聊天没有审查卡片，右侧保留取消不执行且确认绑定当前任务', async () => {
    await reset(); await toggleChat(); await page.locator('#chatInput').waitFor(); await noChatReview();
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '确认保留改动' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await calls()).length, 0);
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    await dialog.getByRole('button', { name: '确认保留', exact: true }).click();
    await page.locator('.empty-review').filter({ hasText: '本次任务的已记录改动已完成审查' }).waitFor();
    const request = (await calls()).at(-1).args;
    assert.equal(request.runId, 'review-run'); assert.equal(request.workspacePath, 'D:/checkpoint-review-desktop-fixture');
    assert.equal(request.action, 'keep'); assert.equal(request.all, true); assert.equal(request.targets.length, 4);
    await noChatReview(); await toggleChat();
  });
  await check('聊天保持可用，右侧撤销失败不丢记录，可重试完成', async () => {
    await reset(); await toggleChat(); await noChatReview();
    await page.evaluate(() => { window.__checkpointFixture.wire.fail = true; });
    await page.getByRole('button', { name: '全部撤销', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '模拟文件权限失败' }).waitFor();
    assert.equal(await page.evaluate(() => window.__checkpointFixture.wire.resolved.size), 0);
    await page.locator('#chatInput').fill('审查失败也不影响继续编辑');
    assert.equal(await page.locator('#chatInput').inputValue(), '审查失败也不影响继续编辑');
    await page.evaluate(() => { window.__checkpointFixture.wire.fail = false; });
    await page.getByRole('button', { name: '全部撤销', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认撤销', exact: true }).click();
    await page.locator('.empty-review').filter({ hasText: '本次任务的已记录改动已完成审查' }).waitFor();
    assert.equal((await calls()).at(-1).args.action, 'restore');
    await noChatReview(); await toggleChat();
  });
  await check('逐文件保留和全部处理都只在右侧展示，聊天不再重复入口', async () => {
    await reset(); await toggleChat();
    await file('src/main.ts').locator('summary').click();
    await file('src/main.ts').getByRole('button', { name: '保留此文件', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await file('src/main.ts').waitFor({ state: 'detached' }); await noChatReview();
    await page.screenshot({ path: path.join(output, 'chat-without-review-card.png') });
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await page.locator('.empty-review').filter({ hasText: '本次任务的已记录改动已完成审查' }).waitFor();
    assert.equal((await calls()).at(-1).args.targets.length, 3); await noChatReview(); await toggleChat();
  });
  await check('不完整比较仍禁止批量确认，不丢快照且聊天无审查卡', async () => {
    await reset(); await page.evaluate(() => { window.__checkpointFixture.wire.partial = true; });
    await page.getByRole('button', { name: '刷新任务文件差异', exact: true }).click();
    await page.getByText('部分文件暂时无法检查', { exact: true }).waitFor();
    await toggleChat(); await noChatReview();
    assert.equal(await page.getByRole('button', { name: '全部保留', exact: true }).isDisabled(), true);
    assert.equal((await calls()).length, 0); assert.equal(await page.evaluate(() => window.__checkpointFixture.wire.resolved.size), 0);
    await toggleChat();
  });
  await check('真实右侧审查栏逐文件确认正常且与聊天并排', async () => {
    await reset(); await toggleChat(); await noChatReview();
    await page.getByRole('button', { name: '切换真实审查栏' }).click();
    await page.getByRole('button', { name: 'src/main.ts', exact: true }).click();
    await page.locator('#file-review-window').getByRole('button', { name: '保留此文件', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await page.getByRole('button', { name: 'src/main.ts', exact: true }).waitFor({ state: 'detached' });
    await noChatReview(); await page.screenshot({ path: path.join(output, 'real-review-and-chat.png') });
    await page.getByRole('button', { name: '切换真实审查栏' }).click(); await toggleChat();
  });
  await check('历史消息缺少可选元数据时聊天仍无重复入口', async () => {
    await reset(); await page.evaluate(() => { window.__checkpointFixture.wire.omitMetadata = true; });
    await toggleChat(); await page.locator('#chatInput').waitFor(); await noChatReview();
    await page.evaluate(() => { window.__checkpointFixture.wire.checkpointVisible = false; window.__checkpointFixture.refreshChat(); });
    await noChatReview(); await toggleChat();
  });
  await check('恢复会话的运行提示在右侧提供后台管理，聊天不显示审查按钮', async () => {
    await reset(); await toggleChat();
    await page.getByRole('button', { name: '切换真实审查栏' }).click();
    await page.evaluate(() => window.__checkpointFixture.chatStatus('run'));
    await page.locator('.review').getByRole('button', { name: '查看后台运行', exact: true }).waitFor();
    await noChatReview();
    await page.evaluate(() => { window.__checkpointBackgroundOpened = 0; window.addEventListener('codeghost:background-manager', () => { window.__checkpointBackgroundOpened++; }, { once: true }); });
    await page.locator('.review').getByRole('button', { name: '查看后台运行', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__checkpointBackgroundOpened), 1);
    await page.evaluate(() => window.__checkpointFixture.chatStatus('done'));
    await page.getByRole('button', { name: '切换真实审查栏' }).click(); await toggleChat();
  });
  await check('右侧清理警告和原生字符串错误可见，不伪装为完成', async () => {
    await reset(); await toggleChat();
    await page.evaluate(() => { window.__checkpointFixture.wire.fail = true; window.__checkpointFixture.wire.failAsText = true; });
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '模拟原生文本错误' }).waitFor();
    await page.evaluate(() => { window.__checkpointFixture.wire.fail = false; window.__checkpointFixture.wire.cleanupWarning = true; });
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await page.getByText(/部分旧备份清理未完成/).waitFor(); await noChatReview(); await toggleChat();
  });
  await check('Diff原生字符串错误保留安全记录并允许重试', async () => {
    await reset(); await page.evaluate(() => { window.__checkpointFixture.wire.fail = true; window.__checkpointFixture.wire.failAsText = true; });
    await page.getByRole('button', { name: '全部保留', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认保留', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '模拟原生文本错误' }).waitFor();
    assert.equal(await page.evaluate(() => window.__checkpointFixture.wire.resolved.size), 0);
  });
  assert.deepEqual(result.errors, []); assert.deepEqual(result.external, []); result.status = 'passed';
} catch (error) { result.status = 'failed'; result.error = String(error.stack || error); if (page) await page.screenshot({ path: path.join(output, 'failed.png') }); throw error; }
finally {
  if (page) await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  if (context) await context.close(); if (browser) await browser.close(); if (server) await server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ output, ...result }, null, 2));
}
