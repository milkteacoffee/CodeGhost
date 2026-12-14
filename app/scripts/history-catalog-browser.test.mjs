import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';
const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const out = path.resolve(process.env.CODEGHOST_HISTORY_EVIDENCE || fileURLToPath(new URL('../../.dgb-local/history-continuation-20261205/ide-browser', import.meta.url)));
await mkdir(out, { recursive: true });
const web = path.join(out, 'web'); await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample'));
function supplement() {
  const f = window.__fixture, original = window.codeghostPost;
  f.sessions = Array.from({ length: 236 }, (_, i) => ({ id: `session-${i}`, title: i === 230 ? '最后一页目标' : `共享会话${i}`,
    workspaceKind: i % 3 ? 'project' : 'default', workspacePath: i % 3 === 0 ? '' : i % 3 === 1 ? f.snapshot.workspace : 'D:/fixture/another',
    canManage: i % 3 === 1, canContinue: i % 3 === 1, archived: false, revision: 'rev-' + i }));
  window.codeghostPost = message => {
    const input = message.payload;
    const reply = (data, error = '') => f.events([{ type: 'reply', id: message.id, data, error }]);
    if (message.type === 'inspect' && input?.action === 'sessionList') {
      f.calls.push(message);
      if (f.failList) { f.failList = false; reply(null, '独立读取故障'); return; }
      const rows = f.sessions.filter(item => item.archived === !!input.archived
        && (input.kind === 'all' || item.workspaceKind === input.kind)
        && (item.title + ' ' + item.workspacePath).includes(input.query || ''));
      const offset = Number(input.cursor || 0);
      reply({ sessions: rows.slice(offset, offset + 100), total: rows.length, nextCursor: rows.length > offset + 100 ? String(offset + 100) : null }); return;
    }
    if (message.type === 'inspect' && input?.action === 'sessionPreview') {
      f.calls.push(message); const item = f.sessions.find(item => item.id === input.sessionId);
      reply({ ...item, sessionId: item.id, revision: f.previewChanged ? 'changed' : item.revision,
        before: input.before === undefined ? 1 : null, messages: [{ sourceIndex: input.before === undefined ? 1 : 0,
          role: input.before === undefined ? 'assistant' : 'user', text: input.before === undefined
            ? '# 完整结论\n\n```ts\nconst shared = true;\n```\n\n| 项目 | 结果 |\n| --- | --- |\n| 同步 | 保留 |' : '普通对话原始请求' }] }); return;
    }
    original(message);
  };
}
const server = createServer(async (req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(await readFile(path.join(web, 'index.html'))); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { checks: [], errors: [], scope: '真实React/Chrome，合成IPC，不是原生存储或真实Provider验收' };
let browser, page;
try {
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript({ content: '(' + backend + ')();(' + supplement.toString() + ')();' });
  page = await context.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage(); await page.goto(origin);
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.getByText('PC与插件共享历史 · 已载入 100 / 236', { exact: true }).waitFor();
  await page.getByRole('button', { name: '加载更多会话', exact: true }).click();
  await page.getByText('PC与插件共享历史 · 已载入 200 / 236', { exact: true }).waitFor();
  await page.getByRole('button', { name: '加载更多会话', exact: true }).click();
  await page.getByText('PC与插件共享历史 · 已载入 236 / 236', { exact: true }).waitFor();
  report.checks.push('236条全部可达，分页不截断到最近100/200条');
  await page.getByRole('button', { name: '普通对话', exact: true }).click();
  await page.getByText('PC与插件共享历史 · 已载入 79 / 79', { exact: true }).waitFor();
  await page.locator('.ide-history .history-title').first().click();
  await page.getByRole('heading', { name: '完整结论', exact: true }).waitFor();
  assert.equal(await page.getByRole('table').count(), 1); assert.match(await page.locator('pre').innerText(), /const shared = true/);
  assert.equal(await page.getByRole('button', { name: '在当前项目续聊' }).count(), 0);
  await page.getByRole('button', { name: '加载更早消息', exact: true }).click();
  await page.getByText('普通对话原始请求', { exact: true }).waitFor();
  report.checks.push('普通对话可预览，结论/代码/表格渲染，较早消息分页，未授予当前项目执行权');
  await page.getByRole('button', { name: '返回历史列表', exact: true }).click();
  await page.getByRole('button', { name: '项目对话', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索历史', exact: true }).fill('another');
  await page.getByText('PC与插件共享历史 · 已载入 78 / 78', { exact: true }).waitFor();
  await page.locator('.ide-history .history-title').first().click(); await page.getByRole('heading', { name: '完整结论', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '在当前项目续聊' }).count(), 0);
  await page.evaluate(() => { window.__fixture.previewChanged = true; });
  await page.getByRole('button', { name: '加载更早消息', exact: true }).click();
  await page.getByText('此会话已在另一端更新，请刷新后重新读取', { exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: '完整结论', exact: true }).count(), 1);
  report.checks.push('按项目路径搜索其他项目，预览修订变化保留已有正文并要求刷新');
  await page.getByRole('button', { name: '返回历史列表', exact: true }).click();
  await page.evaluate(() => { window.__fixture.failList = true; });
  await page.getByRole('button', { name: '刷新历史', exact: true }).click();
  await page.getByText('独立读取故障', { exact: true }).waitFor();
  assert.equal(await page.locator('.ide-history-entry').count(), 78);
  await page.getByRole('button', { name: '重试读取', exact: true }).click();
  await page.getByText('独立读取故障', { exact: true }).waitFor({ state: 'hidden' });
  report.checks.push('读取故障保留原列表，重试可恢复');
  assert.deepEqual(report.errors, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(out, 'history-360.png') });
  await writeFile(path.join(out, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage())); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; await page?.screenshot({ path: path.join(out, 'failure.png') }); throw error; }
finally { await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); await browser?.close(); server.close(); }
console.log(JSON.stringify(report));
