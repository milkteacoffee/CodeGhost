import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

// 实际React/Chrome，宿主与计量使用合成数据，不读个人历史、不请求模型。
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_CONTEXT_EVIDENCE || '../.dgb-local/context-composition-20261206/browser');
await mkdir(output, { recursive: true });
const web = path.join(output, 'web');
await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample')).trim();
const report = { status: 'running', checks: [], errors: [], external: [], scope: '实际React/Chrome，合成宿主与计量；不代表真实供应商验收' };
const server = createServer(async (_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(await readFile(path.join(web, 'index.html')));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const raw = { usedTokens: 10000, estimated: true, basis: 'retained-history', limitTokens: 128000,
  snapshot: { categories: { messages: 4000, systemTools: 2000, skills: 1000, systemPrompt: 1500, mcpTools: 1000, other: 500 },
    overhead: { messages: 0, systemTools: 2000, skills: 0, systemPrompt: 1500, mcpTools: 1000, other: 500 },
    estimatedTotal: 10000, containsMedia: false, observedAt: 1796529600000 },
  cacheUsage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 936 } };
let browser, context, page;
const check = async (label, action) => { await action(); report.checks.push(label); };
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  context = await browser.newContext({ viewport: { width: 420, height: 920 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (report.external.push(route.request().url()), route.abort()));
  await context.addInitScript({ content: '(' + backend + ')();' });
  page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin);
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).fill('保留当前草稿');
  const ring = page.getByRole('button', { name: '上下文用量', exact: true });
  const panel = page.locator('.ide-context-popover');
  await check('未知上下文显示六类未知，不用累计账单冒充组成', async () => {
    await ring.click(); await panel.waitFor();
    assert.equal(await panel.locator('section[aria-label="上下文构成"] li').count(), 6);
    assert.equal(await panel.locator('section[aria-label="上下文构成"] li > span:last-child').allTextContents().then(values => values.join(',')), '—,—,—,—,—,—');
    assert((await panel.innerText()).includes('未回传'));
    assert.equal(await panel.getByRole('button', { name: '整理上下文' }).count(), 0);
  });
  await page.evaluate(value => window.__fixture.events([{ type: 'notice', kind: 'context', context: value }]), raw);
  await check('共享组成顺序、占比、颜色与真实缓存命中可见', async () => {
    await page.waitForFunction(() => document.querySelector('.context-popover-cache strong')?.textContent === '93.6%');
    assert.deepEqual(await panel.locator('section[aria-label="上下文构成"] li').allTextContents(),
      ['消息40.0%', '系统工具20.0%', '技能10.0%', '系统提示词15.0%', 'MCP 工具10.0%', '其他5.0%']);
    assert((await panel.locator('.context-popover-total').innerText()).includes('7.8%'));
    assert.equal(await panel.locator('.context-popover-segments i').count(), 6);
    await page.screenshot({ path: path.join(output, 'composition-dark-420.png') });
  });
  await check('引用查看、移除和新增仍可用，打开面板不读取存储', async () => {
    const before = await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'inspect').length);
    await panel.getByRole('button', { name: '添加文件或目录', exact: true }).click();
    await panel.getByRole('button', { name: '移除引用 src/demo.ts', exact: true }).waitFor();
    await panel.getByRole('button', { name: '移除引用 src/demo.ts', exact: true }).click();
    assert.equal(await panel.locator('.ide-context-item').count(), 0);
    assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'inspect').length), before);
    assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue(), '保留当前草稿');
  });
  await check('新轮保留最近构成与缓存，请求快照跟随流式增长且终态不重复追加', async () => {
    await page.evaluate(value => { const fixture = window.__fixture; fixture.snapshot.running = true;
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
      fixture.events([{ type: 'turn', text: '新轮次' }, { type: 'start', at: '2026-12-06T03:59:59Z' }]);
      fixture.events([{ type: 'notice', kind: 'context', context: { ...value, basis: 'request', cacheUsage: undefined } },
        { type: 'text', text: '输出内容'.repeat(200) }]);
    }, raw);
    await page.waitForFunction(() => document.querySelector('.context-popover-total')?.textContent !== '已用 1万 / 12.8万（7.8%）');
    assert((await panel.innerText()).includes('93.6%'));
    const current = await panel.locator('.context-popover-total').innerText();
    assert(!current.includes('（7.8%）'), current);
    await page.evaluate(value => window.__fixture.events([{ type: 'notice', kind: 'context', context: value }]), raw);
    await page.waitForFunction(() => document.querySelector('.context-popover-total')?.textContent.includes('（7.8%）'));
  });
  await check('终态缺缓存明确未知，分页快照保留未知提示，合法零缓存显示0%', async () => {
    await page.evaluate(value => window.__fixture.events([{ type: 'notice', kind: 'context', context: {
      ...value, cacheUsage: undefined, snapshot: { ...value.snapshot, pendingHistory: true } } }]), raw);
    await page.waitForFunction(() => document.querySelector('.context-popover-cache strong')?.textContent === '未回传');
    assert((await panel.innerText()).includes('历史尚待恢复'));
    await page.evaluate(value => window.__fixture.events([{ type: 'notice', kind: 'context', context: {
      ...value, cacheUsage: { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0 } } }]), raw);
    await page.waitForFunction(() => document.querySelector('.context-popover-cache strong')?.textContent === '0.0%');
  });
  await check('300px窄栏与浅色主题完整可读，内容可滚动且没有页面横向溢出', async () => {
    await page.setViewportSize({ width: 300, height: 600 });
    await page.evaluate(() => { const fixture = window.__fixture; fixture.snapshot.settings.theme = 'light'; fixture.snapshot.ideDark = false;
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) })); });
    await panel.waitFor();
    const bounds = await panel.boundingBox();
    assert(bounds.x >= 0 && bounds.x + bounds.width <= 301);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, 'composition-light-300.png') });
  });
  await check('会话/模型切换和清空去除旧构成，旧核心仅有总量时显示分类未知', async () => {
    await page.evaluate(() => { const fixture = window.__fixture; fixture.snapshot.sessionId = 'another'; fixture.snapshot.running = false;
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) })); });
    await page.waitForFunction(() => document.querySelector('.context-popover-cache strong')?.textContent === '未回传');
    assert.equal((await panel.locator('section[aria-label="上下文构成"] li > span:last-child').allTextContents()).join(','), '—,—,—,—,—,—');
    await page.evaluate(value => window.__fixture.events([{ type: 'notice', kind: 'context', context: value }]), raw);
    await page.evaluate(() => { const fixture = window.__fixture; fixture.snapshot.model = 'new-model';
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) })); });
    await page.waitForFunction(() => !document.querySelector('.context-popover-segments'));
    await page.evaluate(() => window.__fixture.events([{ type: 'notice', kind: 'context', context: { usedTokens: 1500, estimated: true } }]));
    assert.equal((await panel.locator('section[aria-label="上下文构成"] li > span:last-child').allTextContents()).join(','), '—,—,—,—,—,—');
    await page.evaluate(() => window.__fixture.events([{ type: 'clear' }]));
    await page.waitForFunction(() => document.querySelector('.context-popover-total')?.textContent === '占用暂不可用');
    await page.keyboard.press('Escape'); await panel.waitFor({ state: 'hidden' });
  });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await context?.close(); await browser?.close(); await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify(report, null, 2));
}
