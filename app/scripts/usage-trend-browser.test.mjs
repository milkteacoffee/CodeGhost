import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { startUsageTrendPreview } from './usage-trend-browser-preview.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(process.env.CODEGHOST_USAGE_TREND_OUTPUT ?? path.join(environment.repositoryRoot, '.dgb-local', 'usage-provider-trend-20261102', 'browser-' + Date.now()));
await mkdir(output, { recursive: true });
const report = { status: 'running', scope: '真实用量组件与CSS、隔离浏览器和合成台账；非真实桌面或供应商账单验收',
  checks: [], pageErrors: [], consoleErrors: [], externalRequests: [], screenshots: [], cleanup: {} };
let server, browser, context, page;
const check = async (name, action) => {
  try { await action(); report.checks.push({ name, status: 'passed' }); }
  catch (error) { report.checks.push({ name, status: 'failed', error: String(error) }); throw error; }
};
const choose = async (label, value) => {
  const sharedProvider = label === '趋势供应商';
  const trigger = page.getByRole('combobox', { name: sharedProvider ? '用量供应商筛选' : label, exact: true });
  if (sharedProvider && !(await trigger.isVisible())) await page.locator('.usage-filters > summary').click();
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await trigger.click();
  const option = sharedProvider ? page.getByRole('option').filter({ hasText: value }) : page.getByRole('option', { name: value, exact: true });
  await option.waitFor(); assert.equal(await option.count(), 1); await option.click();
};
const capture = async name => {
  await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true });
  report.screenshots.push(name + '.png');
};
const noOverflow = async () => assert.ok(await page.evaluate(() => {
  const content = document.querySelector('.settings-content');
  return document.documentElement.scrollWidth <= innerWidth + 1 && content.scrollWidth <= content.clientWidth + 1;
}), '页面和设置正文不应被图表撑出横向滚动');

try {
  server = await startUsageTrendPreview(0);
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, timezoneId: 'Asia/Shanghai' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.externalRequests.push(route.request().url());
    return route.abort();
  });
  page = await context.newPage();
  page.on('pageerror', error => report.pageErrors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') report.consoleErrors.push(message.text()); });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  const visit = async (query = '') => {
    await page.goto(origin + '/usage-trend-preview' + query);
    await page.getByRole('heading', { name: '用量', exact: true }).waitFor();
  };
  await visit();
  const initial = await page.evaluate(() => ({ ledger: localStorage.getItem('codeghost.usage-ledger.v1'),
    provider: localStorage.getItem('codeghost.provider-config.v1'), budget: localStorage.getItem('codeghost.usage-budget.v1') }));
  await check('默认近7天、Token指标、六条线及其他三家汇总', async () => {
    assert.equal(await page.locator('.usage-trend-line').count(), 6);
    assert.equal(await page.getByRole('button', { name: 'Token 用量', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('.usage-trend-legend').textContent(), /其他 3 家供应商/);
    await noOverflow();
  });
  await capture('desktop-dark');
  await check('用量总览为单张三列卡，图表无边框，底部列表可展开且保留导出入口', async () => {
    const metrics = page.getByRole('group', { name: '用量总览', exact: true });
    assert.equal(await metrics.locator(':scope > div').count(), 3);
    const columns = await metrics.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').map(Number.parseFloat));
    assert.equal(columns.length, 3);
    assert.ok(columns.every(width => Math.abs(width - columns[0]) < 2));
    const chart = page.locator('.usage-provider-trend');
    assert.equal(await chart.evaluate(element => getComputedStyle(element).borderWidth), '0px');
    assert.equal(await chart.evaluate(element => getComputedStyle(element).boxShadow), 'none');
    const disclosures = page.locator('.usage-overview .settings-disclosure');
    assert.ok(await disclosures.count() >= 6);
    for (const summary of await disclosures.locator(':scope > summary').all()) {
      assert.ok(await summary.evaluate(element => element.getBoundingClientRect().height >= 60));
      assert.equal(await summary.locator('svg').count(), 1);
    }
    const exports = disclosures.filter({ has: page.locator('summary', { hasText: '统计说明与导出' }) });
    assert.equal(await exports.getAttribute('open'), null);
    await exports.locator('summary').click();
    await exports.getByRole('button', { name: '导出 JSON', exact: true }).waitFor();
    await exports.locator('summary').click();
    await noOverflow();
  });
  await check('移除滑块后图表支持Home、方向键、End且每日数值与原始合成记录一致', async () => {
    assert.equal(await page.getByRole('slider').count(), 0);
    const chart = page.locator('.usage-trend-plot');
    const date = page.getByLabel('趋势日期', { exact: true });
    await chart.focus(); await chart.press('Home');
    assert.equal(await date.inputValue(), '2026-10-27');
    await chart.press('ArrowRight');
    assert.equal(await date.inputValue(), '2026-10-28');
    await chart.press('End');
    assert.equal(await date.inputValue(), '2026-11-02');
    const expected = JSON.parse(initial.ledger).entries.filter(entry => entry.day === '2026-11-02' && entry.providerId === 'anthropic')
      .reduce((total, entry) => total + entry.inputTokens + entry.outputTokens, 0).toLocaleString('zh-CN');
    assert.ok((await page.locator('.usage-trend-legend').textContent()).includes(expected + ' Token'));
  });
  await check('渐变填充与轻基线真实渲染，日期选择与前后按钮正确夹紧', async () => {
    assert.equal(await page.locator('.usage-trend-area').count(), await page.locator('.usage-trend-line').count());
    assert.equal(await page.locator('.usage-trend-plot linearGradient').count(), await page.locator('.usage-trend-line').count());
    assert.equal(await page.locator('.usage-trend-baseline line').evaluate(element => getComputedStyle(element).display), 'block');
    assert.equal(await page.locator('.usage-trend-axis:not(.usage-trend-baseline) line').first().evaluate(element => getComputedStyle(element).display), 'none');
    const date = page.getByLabel('趋势日期', { exact: true });
    await date.fill('2026-10-27');
    assert.equal(await page.getByRole('button', { name: '趋势前一天', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '趋势后一天', exact: true }).click();
    assert.equal(await date.inputValue(), '2026-10-28');
    await date.fill('2026-11-02');
    assert.equal(await page.getByRole('button', { name: '趋势后一天', exact: true }).isDisabled(), true);
    await capture('refined-trend-dark');
  });
  await check('悬浮与鼠标点击可选择日期，左右边缘安全夹紧', async () => {
    const plot = page.locator('.usage-trend-plot > svg');
    const bounds = await plot.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 60);
    assert.equal(await page.getByLabel('趋势日期', { exact: true }).inputValue(), '2026-10-30');
    await page.mouse.click(bounds.x + 1, bounds.y + 50);
    assert.equal(await page.getByLabel('趋势日期', { exact: true }).inputValue(), '2026-10-27');
    await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + 50);
    assert.equal(await page.getByLabel('趋势日期', { exact: true }).inputValue(), '2026-11-02');
  });
  await check('切换请求指标、供应商筛选，精确计数与原记录一致', async () => {
    await page.getByRole('button', { name: '请求次数', exact: true }).click();
    await choose('趋势供应商', '公司中转站（合成）');
    assert.equal(await page.locator('.usage-trend-line').count(), 1);
    const requests = JSON.parse(initial.ledger).entries.filter(entry => entry.day === '2026-11-02' && entry.providerId === 'oneapi-fixture')
      .reduce((total, entry) => total + entry.requests, 0);
    assert.match(await page.locator('.usage-trend-legend strong').textContent(), new RegExp('^' + requests + ' 次$'));
  });
  await check('未定价花费显示未知并断线，不伪装成零元', async () => {
    await page.getByRole('button', { name: '已计价花费', exact: true }).click();
    assert.equal(await page.locator('.usage-trend-legend strong').textContent(), '未定价');
    const path = await page.locator('.usage-trend-line').getAttribute('d');
    assert.ok((path.match(/M/g) ?? []).length > 1);
    await choose('趋势供应商', '未定价供应商（合成）');
    assert.match(await page.locator('.usage-trend-warning').textContent(), /尚无已计价花费/);
    assert.equal(await page.locator('.usage-trend-legend strong').textContent(), '未定价');
    assert.match(await page.locator('.usage-trend-legend small').textContent(), /次未定价/);
  });
  await capture('unpriced-cost');
  await check('30天显示历史供应商；缩短范围保留选择并显示无记录', async () => {
    await choose('统计范围', '近 30 天');
    assert.equal(await page.getByLabel('趋势日期', { exact: true }).getAttribute('min'), '2026-10-04');
    await choose('趋势供应商', 'historical-fixture');
    await choose('统计范围', '近 7 天');
    assert.match(await page.locator('.usage-trend-empty').textContent(), /暂无已记录请求/);
    assert.match(await page.getByRole('combobox', { name: '用量供应商筛选' }).textContent(), /historical-fixture/);
    assert.equal(await page.locator('.usage-trend-plot').count(), 0);
  });
  await check('60天范围共享筛选、补齐无活动日期，图形坐标有限', async () => {
    await choose('趋势供应商', '全部供应商');
    await choose('统计范围', '近 60 天');
    await page.getByRole('button', { name: 'Token 用量', exact: true }).click();
    const date = page.getByLabel('趋势日期', { exact: true });
    assert.equal(await date.getAttribute('min'), '2026-09-04');
    await page.locator('.usage-trend-plot').focus(); await page.locator('.usage-trend-plot').press('Home');
    assert.equal(await date.inputValue(), '2026-09-04');
    assert.ok((await page.locator('.usage-trend-legend strong').allTextContents()).every(text => text === '0 Token'));
    assert.ok((await page.locator('.usage-trend-line').evaluateAll(lines => lines.map(line => line.getAttribute('d')))).every(value => !/NaN|Infinity/.test(value)));
  });
  await check('刷新重新读取合成台账；不会写模型配置、预算或用量记录', async () => {
    await page.evaluate(() => localStorage.setItem('codeghost.usage-ledger.v1', JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 })));
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    assert.match(await page.locator('.usage-trend-empty').textContent(), /暂无已记录请求/);
    await page.evaluate(value => localStorage.setItem('codeghost.usage-ledger.v1', value), initial.ledger);
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    assert.equal(await page.locator('.usage-trend-line').count(), 6);
    assert.deepEqual(await page.evaluate(() => ({ ledger: localStorage.getItem('codeghost.usage-ledger.v1'),
      provider: localStorage.getItem('codeghost.provider-config.v1'), budget: localStorage.getItem('codeghost.usage-budget.v1') })), initial);
    assert.equal(await page.getByRole('tab', { name: '意见反馈', exact: true }).count(), 1);
  });
  await check('最小桌面窗口下图表完整显示，不撑宽设置正文', async () => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await noOverflow();
    const plot = page.locator('.usage-trend-plot');
    assert.ok(await plot.evaluate(element => element.clientWidth > 0 && element.scrollWidth <= element.clientWidth + 1));
    await capture('desktop-compact-dark');
  });
  await check('浅色与历史主题回退保持坐标和线型可用', async () => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await visit('?theme=light'); await noOverflow();
    const contrast = await page.locator('.usage-trend-line').evaluateAll(lines => {
      const luminance = color => {
        const channels = color.match(/[0-9.]+/g).slice(0, 3).map(value => {
          const channel = Number(value) / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      return lines.map(line => 1.05 / (luminance(getComputedStyle(line).stroke) + 0.05));
    });
    assert.ok(contrast.every(value => value >= 3), '浅色背景上的每条数据线保持可辨对比度');
    await capture('desktop-light');
    await visit('?theme=minimal');
    assert.equal(new Set(await page.locator('.usage-trend-line').evaluateAll(lines => lines.map(line => line.getAttribute('stroke-dasharray')))).size, 6);
  });
  await check('CSS缩放后的指针坐标仍正确（不是系统DPI验收）', async () => {
    await visit();
    await page.locator('#app').evaluate(element => { element.style.zoom = '1.25'; });
    const plot = page.locator('.usage-trend-plot > svg');
    await plot.scrollIntoViewIfNeeded();
    const bounds = await plot.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 60);
    assert.equal(await page.getByLabel('趋势日期', { exact: true }).inputValue(), '2026-10-30');
  });
  await check('空记录与损坏台账分别显示空状态和错误，不显示虚假零消耗', async () => {
    await visit('?mode=empty');
    assert.equal(await page.locator('.usage-trend-plot').count(), 0);
    assert.match(await page.locator('.usage-trend-empty').textContent(), /暂无已记录请求/);
    await page.goto(origin + '/usage-trend-preview?mode=broken');
    await page.getByRole('heading', { name: '用量统计不可用', exact: true }).waitFor();
    assert.match(await page.getByRole('alert').textContent(), /不能将此状态当作零消耗/);
    assert.equal(await page.locator('.usage-metrics').count(), 0);
  });
  await check('无异常控制台、页面错误或外网请求', async () => {
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.consoleErrors, []);
    assert.deepEqual(report.externalRequests, []);
  });
  const coverage = await page.coverage.stopJSCoverage();
  await writeFile(path.join(output, 'coverage-v8.json'), JSON.stringify(coverage));
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = String(error.stack ?? error);
  throw error;
} finally {
  if (context) { await context.close(); report.cleanup.context = 'closed'; }
  if (browser) { await browser.close(); report.cleanup.browser = 'closed'; }
  if (server) { await server.close(); report.cleanup.server = 'closed'; }
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify({ output, ...report }, null, 2) + String.fromCharCode(10));
}
