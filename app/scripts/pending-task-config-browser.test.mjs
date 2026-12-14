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
const output = path.resolve(process.env.CODEGHOST_QUEUE_OUTPUT
  ?? path.join(environment.repositoryRoot, '.dgb-local/task-queue-20261109/browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { checks: [], errors: [], external: [], scope: '真实Shell/Chat/队列/存储；模型和原生IPC为合成，不收费' };
let server, browser, context, page;
const check = async (name, run) => { console.log('CHECK ' + name); await run(); report.checks.push(name); };
try {
  server = await createServer({ root: environment.appRoot, cacheDir: path.join(output, 'vite-cache'),
    configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), plugins: [react()],
    appType: 'custom', optimizeDeps: { entries: [path.join(environment.appRoot, 'src/__tests__/pending-task-config.browser.tsx')] },
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/queue-preview', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/queue-preview',
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><script type="module" src="/src/__tests__/pending-task-config.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { report.external.push(url.href); return route.abort(); }
    if (url.pathname === '/src/api/agent.ts') {
      const response = await route.fetch();
      const body = await response.text();
      assert.ok(body.includes('async function runAgent(userMessage, options) {'));
      return route.fulfill({ response, body: body.replace('async function runAgent(userMessage, options) {',
        'async function runAgent(userMessage, options) { return window.__queueModel(userMessage, options);') });
    }
    return route.continue();
  });
  await context.addInitScript(interactionBackendFixture);
  await context.addInitScript(() => {
    window.__CODEGHOST_TEST__ = true;
    const restored = sessionStorage.getItem('queue-disk');
    if (restored) { for (const [key, value] of JSON.parse(restored)) { window.__interactionBackend.disk.set(key, value); } }
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'get_api_key') { return Promise.resolve('fixture-not-a-real-key'); }
      if (command === 'read_project_instructions') { return Promise.resolve([]); }
      if (command === 'list_configured_providers') { return Promise.resolve([{ id: 'qwen', has_key: true }]); }
      return invoke(command, args);
    };
    window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
    window.__queueCalls = [];
    window.__queueModel = (text, options) => new Promise((resolve, reject) => {
      window.__queueCalls.push({ text, history: options.history, memory: options.sessionMemory,
        instructions: options.projectInstructions, rounds: options.maxIterations, mode: options.mode });
      options.onModelRequest?.();
      window.__queueFinish = () => resolve({ text: '合成完成：' + text, thinking: '',
        model: options.model, providerId: options.providerId, usage: { inputTokens: 1, outputTokens: 1 },
        toolCalls: 0, rejectedCalls: 0, contextTokens: 2, switched: false, mutated: false });
      options.signal.addEventListener('abort', () => reject(new DOMException('合成取消', 'AbortError')), { once: true });
    });
  });
  page = await context.newPage();
  page.on('pageerror', error => report.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/queue-preview');
  const queue = page.getByRole('region', { name: '待执行任务队列' });
  const input = page.locator('#chatInput');
  await input.waitFor();
  await page.evaluate(async () => {
    const config = await import('/src/api/providerConfig.ts');
    config.saveProviderOverride('qwen', { enabled: true, models: ['fixture-model'], flagshipModel: 'fixture-model' });
    config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
  });
  await check('恢复队列全部暂停，位于输入框上方而非历史消息', async () => {
    await queue.getByRole('button', { name: '展开全部' }).click();
    assert.equal(await queue.locator('li').count(), 6);
    assert.equal(await queue.getByText('已暂停', { exact: true }).count(), 6);
    assert.equal(await page.locator('.chat-scroll .pending-task-queue, .pending-message').count(), 0);
    const box = await queue.boundingBox(); const composer = await page.locator('.composer').boundingBox();
    assert.ok(box.y + box.height <= composer.y + 1);
    assert.equal(await page.evaluate(() => window.__queueCalls.length), 0);
  });
  await check('拖动、上下移动、自定义排序与原位编辑', async () => {
    await queue.getByLabel('拖动排序任务 3').dragTo(queue.locator('li').first());
    assert.match(await queue.locator('li').first().innerText(), /合成排队任务2/);
    await queue.getByLabel('下移任务 1', { exact: true }).click();
    await queue.getByLabel('上移任务 2', { exact: true }).click();
    await queue.locator('li').first().getByRole('button', { name: '编辑', exact: true }).click();
    await queue.getByLabel('编辑待执行任务').fill('编辑后任务锚点');
    await queue.getByRole('button', { name: '保存修改' }).click();
    assert.match(await queue.locator('li').first().innerText(), /编辑后任务锚点/);
    await queue.locator('li').first().getByRole('button', { name: '编辑', exact: true }).click();
    await queue.getByRole('button', { name: '取消编辑' }).click();
  });
  await check('撤回恢复输入，草稿冲突保护，删除不进入模型历史', async () => {
    await input.fill('保留草稿');
    await queue.locator('li').first().getByRole('button', { name: '撤回', exact: true }).click();
    assert.equal(await queue.locator('li').count(), 6);
    assert.equal(await input.inputValue(), '保留草稿');
    await input.fill('');
    await queue.locator('li').first().getByRole('button', { name: '撤回', exact: true }).click();
    assert.equal(await input.inputValue(), '编辑后任务锚点');
    await input.fill('');
    await queue.locator('li').last().getByRole('button', { name: '删除', exact: true }).click();
    assert.equal(await queue.locator('li').count(), 4);
    assert.equal(await page.evaluate(() => window.__queueCalls.length), 0);
  });
  const configure = async (goal, contextMode) => {
    await page.getByRole('button', { name: '目标与上下文', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '目标与上下文', exact: true });
    await dialog.getByLabel('持久目标', { exact: true }).fill(goal);
    await dialog.getByLabel('完成标准', { exact: true }).fill('FIXTURE_ACCEPTANCE');
    await dialog.getByLabel('固定上下文', { exact: true }).fill('FIXTURE_NOTES');
    await dialog.getByLabel('任务上下文', { exact: true }).selectOption(contextMode);
    await dialog.getByLabel('每次任务最多执行轮次').fill('3');
    await dialog.getByRole('button', { name: '保存配置' }).click();
  };
  await check('会话持久目标、固定上下文与轮次真实传入Agent；旧历史不发送', async () => {
    await configure('FIXTURE_GOAL', 'current-task');
    await queue.locator('li').first().getByRole('button', { name: '继续', exact: true }).click();
    await page.waitForFunction(() => window.__queueCalls.length === 1);
    const call = await page.evaluate(() => window.__queueCalls[0]);
    assert.deepEqual(call.history, []); assert.equal(call.memory, undefined); assert.equal(call.rounds, 3);
    assert.equal(call.mode, 'fullauto');
    for (const term of ['FIXTURE_GOAL', 'FIXTURE_ACCEPTANCE', 'FIXTURE_NOTES']) { assert.ok(call.instructions.includes(term)); }
  });
  await check('执行期间新增任务真正排队，按顺序串行执行并取下一轮配置', async () => {
    for (const text of ['队列执行A', '队列执行B']) { await input.fill(text); await input.press('Enter'); }
    assert.equal(await page.evaluate(() => window.__queueCalls.length), 1);
    await configure('NEXT_GOAL', 'conversation');
    await page.evaluate(() => window.__queueFinish());
    await page.waitForFunction(() => window.__queueCalls.length === 2);
    let call = await page.evaluate(() => window.__queueCalls[1]);
    assert.equal(call.text, '队列执行A'); assert.ok(call.instructions.includes('NEXT_GOAL'));
    assert.match(JSON.stringify(call.history), /OLD_CONTEXT_ANCHOR/);
    await page.evaluate(() => window.__queueFinish());
    await page.waitForFunction(() => window.__queueCalls.length === 3);
    call = await page.evaluate(() => window.__queueCalls[2]); assert.equal(call.text, '队列执行B');
  });
  await check('后台管理停止真实Chat执行并暂停同会话队列，收尾后允许继续', async () => {
    await page.getByRole('button', { name: '后台运行管理', exact: true }).click();
    const manager = page.getByRole('dialog', { name: '后台运行', exact: true });
    await manager.getByRole('button', { name: '停止任务', exact: true }).click();
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await page.waitForFunction(() => window.__queue.snapshot().sessions.work[0].status !== 'run');
    await manager.getByText('当前没有运行中的任务。', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => window.__queue.snapshot().sessions.work[0].pendingTasks.every(task => task.paused)), true);
    await manager.getByRole('button', { name: '关闭后台运行管理' }).click();
    await queue.locator('li').first().getByRole('button', { name: '继续', exact: true }).click();
    await page.waitForFunction(() => window.__queueCalls.length === 4);
  });
  await check('200条满额与201条拒绝保留草稿，停止后持久化重启不自动执行', async () => {
    const count = await page.evaluate(() => window.__queue.snapshot().sessions.work[0].pendingTasks.length);
    for (let index = count; index < 200; index++) {
      await input.fill('批量排队' + index); await input.press('Enter');
    }
    await input.fill('第201条保留草稿'); await input.press('Enter');
    assert.equal(await input.inputValue(), '第201条保留草稿');
    assert.equal(await page.evaluate(() => window.__queue.snapshot().sessions.work[0].pendingTasks.length), 200);
    await page.getByRole('button', { name: '停止当前任务', exact: true }).click();
    await page.waitForFunction(() => window.__queue.snapshot().sessions.work[0].status !== 'run');
    await page.evaluate(async () => { await window.__queue.flush();
      sessionStorage.setItem('queue-disk', JSON.stringify([...window.__interactionBackend.disk])); });
    const disk = await page.evaluate(() => JSON.parse(window.__interactionBackend.disk.get('codeghost.sessions')).work[0]);
    assert.equal(disk.pendingTasks.length, 200); assert.ok(disk.pendingTasks.every(item => item.paused));
    assert.equal(disk.taskExecution.goal, 'NEXT_GOAL');
    await page.reload(); await input.waitFor();
    assert.match(await queue.innerText(), /200\/200/);
    assert.equal(await page.evaluate(() => window.__queueCalls.length), 0);
    await page.screenshot({ path: path.join(output, 'queue-dark.png') });
  });
  await check('深浅主题及桌面宽度无横向溢出，配置可关闭且不提交', async () => {
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(() => window.__queue.dispatch({ type: 'SET', payload: { themeMode: 'light' } }));
      await page.getByRole('button', { name: '目标与上下文', exact: true }).click();
      await page.getByRole('button', { name: '恢复默认', exact: true }).click(); await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => window.__queue.snapshot().sessions.work[0].taskExecution.goal), 'NEXT_GOAL');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(output, 'queue-light-' + width + '.png') });
    }
  });
  await check('普通直接发送的生命周期与后台停止保持一致，草稿和会话不丢失', async () => {
    await page.evaluate(() => window.__queue.dispatch({ type: 'CREATE_SESSION', payload: {
      ...window.__queue.snapshot().sessions.work[0], id: 'queue-direct', title: '',
      status: 'done', pendingTasks: [], messages: [], taskExecution: undefined, continuationState: undefined } }));
    await page.waitForFunction(() => window.__queue.snapshot().sessionId === 'queue-direct');
    await queue.waitFor({ state: 'detached' });
    await input.fill('普通直接发送'); await input.press('Enter');
    await page.waitForFunction(() => window.__queueCalls.length === 1);
    await page.getByRole('button', { name: '后台运行管理', exact: true }).click();
    const manager = page.getByRole('dialog', { name: '后台运行', exact: true });
    await manager.getByRole('button', { name: '停止任务', exact: true }).click();
    await manager.getByRole('button', { name: '确认停止', exact: true }).click();
    await manager.getByText('当前没有运行中的任务。', { exact: false }).waitFor();
    await manager.getByRole('button', { name: '关闭后台运行管理' }).click();
    assert.equal(await page.evaluate(() => window.__queue.snapshot().sessionId), 'queue-direct');
    const background = await page.getByRole('button', { name: '后台运行管理', exact: true }).boundingBox();
    const brand = await page.locator('.topbar-center .brand').boundingBox();
    assert.ok(background.x + background.width <= brand.x || background.x >= brand.x + brand.width, '后台入口不遮挡品牌');
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  const coverage = await page.coverage.stopJSCoverage();
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(coverage));
  report.status = 'implemented'; report.browser = await browser.version();
} catch (error) {
  report.status = 'partial'; report.failure = String(error);
  if (page) { report.diagnostics = await page.evaluate(() => ({
    unknown: window.__interactionBackend?.unknown, calls: window.__interactionBackend?.calls.slice(-30),
    queueCalls: window.__queueCalls, sessions: window.__queue?.snapshot().sessions,
  })).catch(() => ({})); }
  if (page) { await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); }
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  if (context) { await context.close(); } if (browser) { await browser.close(); } if (server) { await server.close(); }
}
console.log(JSON.stringify(report));
