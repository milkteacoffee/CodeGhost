import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_NAVIGATION_EVIDENCE || '../.dgb-local/metrics-navigation-20261206/browser');
await mkdir(output, { recursive: true });
const web = path.join(output, 'web');
await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample')).trim();
const report = { status: 'running', checks: [], errors: [], external: [], scope: '实际React与Chrome；合成IDE宿主及非敏感历史，无模型请求' };
const server = createServer(async (_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(await readFile(path.join(web, 'index.html')));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser, context, page;
const check = async (label, operation) => { await operation(); report.checks.push(label); };
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  context = await browser.newContext({ viewport: { width: 420, height: 920 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (report.external.push(route.request().url()), route.abort()));
  await context.addInitScript({ content: '(' + backend + ')();' });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin);
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).fill('保留当前草稿');
  await page.evaluate(() => {
    const fixture = window.__fixture;
    fixture.snapshot.sessionId = 'long-history';
    window.dispatchEvent(new CustomEvent('codeghost', { detail: fixture.snapshot }));
    fixture.events([{ type: 'history', data: { sessionId: 'long-history', revision: 'one', before: 10,
      messages: Array.from({ length: 80 }, (_, index) => [
        { role: 'user', text: '合成任务 ' + (index + 1) + '：核对历史定位', sourceIndex: 10 + index * 2 },
        { role: 'assistant', text: '## 完整结论\n\n' + ('这是第 ' + (index + 1) + ' 轮的合成输出，用于测试滚动位置。\n\n').repeat(4), sourceIndex: 11 + index * 2,
          durationMs: 305100, usage: { inputTokens: 3095620, outputTokens: 9013 },
          usageByRoute: [{ phase: 'executor', providerId: 'fixture', model: 'fixture-model', inputTokens: 3095620, outputTokens: 9013 }] },
      ]).flat() } }]);
  });
  await page.locator('.ide-history-navigation').waitFor();
  const nav = page.getByRole('navigation', { name: '对话任务历史', exact: true });
  const viewport = page.locator('.ide-transcript');
  await check('轮末统计使用PC同一默认折叠容器、紧凑Token与中文耗时，不再混入操作行', async () => {
    const metric = page.locator('.task-usage').last();
    assert.equal(await metric.getAttribute('open'), null);
    await metric.locator('summary').first().click();
    for (const text of ['输入 3.1M', '输出 9.01K', '执行阶段耗时 5 分 5 秒', '阶段均速 29.5 tok/s']) assert((await metric.innerText()).includes(text));
    assert.equal(await page.locator('.ide-message-actions small').count(), 0);
    await page.screenshot({ path: path.join(output, 'metrics-long-history.png') });
    await metric.locator('summary').first().click();
  });
  await check('左侧默认细条、目录分页与轮次悬浮提示，不挤压输入框', async () => {
    assert((await nav.boundingBox()).width <= 32);
    assert(await nav.locator('.chat-task-list li').count() <= 60);
    await nav.getByRole('button', { name: '返回最新对话', exact: true }).click();
    const selected = nav.locator('[aria-current="location"]');
    await selected.hover(); await page.getByRole('tooltip').waitFor();
    assert((await page.getByRole('tooltip').innerText()).includes('合成任务 80'));
    await page.mouse.move(400, 900);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  });
  await check('点击和上下轮定位、筛选已加载标题，展开导航不改变正文宽度', async () => {
    const width = (await viewport.boundingBox()).width;
    await nav.getByRole('button', { name: '展开任务导航', exact: true }).click();
    assert.equal((await viewport.boundingBox()).width, width);
    await nav.getByRole('textbox', { name: '筛选已加载对话', exact: true }).fill('合成任务 30：');
    await nav.locator('.chat-task-list button').click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-ide-turn') === '29');
    await nav.getByRole('textbox', { name: '筛选已加载对话', exact: true }).fill('');
    await nav.getByRole('button', { name: '下一个历史任务', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-ide-turn') === '30');
    await nav.getByRole('button', { name: '上一个历史任务', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-ide-turn') === '29');
    await nav.getByRole('button', { name: '收起任务导航', exact: true }).click();
  });
  await check('读取更早历史保留原消息屏幕位置，目录随分页更新', async () => {
    await page.evaluate(() => {
      const original = window.codeghostPost;
      window.codeghostPost = message => {
        if (message.type !== 'history') return original(message);
        window.__fixture.calls.push(message);
        window.__fixture.events([{ type: 'history', prepend: true, data: { sessionId: 'long-history', revision: 'one', before: null, messages: [
          { role: 'user', text: '更早任务', sourceIndex: 0 }, { role: 'assistant', text: '更早结论', sourceIndex: 1 },
        ] } }]);
      };
    });
    const target = page.locator('.ide-turn').filter({ hasText: '合成任务 30：' });
    const before = (await target.boundingBox()).y;
    await nav.getByRole('button', { name: '加载更早历史', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.ide-turn').length === 81);
    assert(Math.abs((await target.boundingBox()).y - before) <= 2);
    assert.equal(await nav.getByRole('button', { name: '加载更早历史', exact: true }).count(), 0);
  });
  await check('目录滚轮可滚动；回看历史时流式追加不抢位置', async () => {
    const list = nav.locator('.chat-task-nav-scroll');
    await list.hover(); await page.mouse.wheel(0, 800);
    await page.waitForFunction(() => document.querySelector('.chat-task-nav-scroll').scrollTop > 0);
    const top = await viewport.evaluate(element => element.scrollTop);
    await page.evaluate(() => { const fixture = window.__fixture; fixture.snapshot.running = true;
      window.dispatchEvent(new CustomEvent('codeghost', { detail: fixture.snapshot }));
      fixture.events([{ type: 'turn', text: '新增轮次' }, { type: 'thinking', text: '合成思考摘要' }, { type: 'text', text: '正在输出' }]); });
    await page.waitForFunction(() => document.querySelectorAll('.ide-turn').length === 82);
    assert(Math.abs((await viewport.evaluate(element => element.scrollTop)) - top) <= 2);
    assert.equal(await page.locator('.ide-turn').last().locator('.task-usage').count(), 0);
    await nav.getByRole('button', { name: '返回最新对话', exact: true }).click();
    await page.waitForFunction(() => { const element = document.querySelector('.ide-transcript'); return element.scrollHeight - element.scrollTop - element.clientHeight < 4; });
  });
  await check('切换历史会话后导航与统计重置，零值保持真实且不自动发送', async () => {
    await page.evaluate(() => { const fixture = window.__fixture; fixture.snapshot.running = false; fixture.snapshot.sessionId = 'short-history';
      window.dispatchEvent(new CustomEvent('codeghost', { detail: fixture.snapshot }));
      fixture.events([{ type: 'clear' }, { type: 'history', data: { sessionId: 'short-history', revision: 'two', before: null, messages: [
        { role: 'user', text: '新会话', sourceIndex: 0 }, { role: 'assistant', text: '新结论', sourceIndex: 1, durationMs: 0, usage: { inputTokens: 0, outputTokens: 0 } },
      ] } }]); });
    await page.waitForFunction(() => document.querySelectorAll('.chat-task-list li').length === 1);
    const metric = page.locator('.task-usage'); await metric.locator('summary').click();
    assert((await metric.innerText()).includes('输入 0')); assert((await metric.innerText()).includes('0 毫秒'));
    assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length), 0);
    await metric.locator('summary').click();
  });
  for (const width of [300, 420, 900]) {
    await page.setViewportSize({ width, height: 920 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  }
  await page.setViewportSize({ width: 420, height: 920 });
  await page.screenshot({ path: path.join(output, 'history-navigation.png') });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack;
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  server.closeAllConnections(); server.close();
  if (page && !page.isClosed()) await page.goto('about:blank', { waitUntil: 'commit', timeout: 10000 });
  await browser?.close();
}
console.log(JSON.stringify(report));
