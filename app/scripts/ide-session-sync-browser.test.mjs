import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_SYNC_EVIDENCE || fileURLToPath(new URL('../../.dgb-local/idea-session-sync-20261204/browser', import.meta.url)));
await mkdir(output, { recursive: true });
const web = path.join(output, 'web'); await buildWebview(web, { sourcemap: true });
const previous = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = previous.slice(previous.indexOf('function backend()'), previous.indexOf('\nconst sample')).trim();
assert.ok(backend.endsWith('}'));
function supplement() {
  const f = window.__fixture, old = window.codeghostPost;
  Object.assign(f.snapshot, { sessionId: 'history-one', nativeTabs: true, supportsSync: true,
    conversations: [{ id: 'conversation-one', label: '项目分析', sessionId: 'history-one', selected: true }],
    panels: [{ id: 'first', label: '项目分析', sessionId: 'history-one', selected: true, closeable: true },
      { id: 'second', label: '新对话', selected: false, closeable: true }] });
  f.history = { sessionId: 'history-one', title: '项目分析', revision: 'session-revision', totalMessages: 4, before: null,
    context: { usedTokens: 3200, estimated: false, providerId: 'fixture', model: 'fixture-model' }, messages: [
      { role: 'user', sourceIndex: 0, messageId: 'u1', text: '请分析项目' },
      { role: 'assistant', sourceIndex: 1, text: '# 分析\n\n```ts\nconst result = 1;\n```\n\n| 名称 | 状态 |\n|---|---|\n| 模块 | 就绪 |\n\n![本地成果](artifacts/result.png)', durationMs: 2000, usage: { inputTokens: 80, outputTokens: 20 } },
      { role: 'user', sourceIndex: 2, messageId: 'u2', text: '请继续处理', references: [
        { sessionId: 'history-one', messageId: 'u1', text: '原消息引用摘要', role: 'user' },
        { sessionId: 'history-one', messageId: 'missing', text: '尚未加载的引用', role: 'assistant' }] },
      { role: 'assistant', sourceIndex: 3, text: '处理完成。', durationMs: 1000, usage: { inputTokens: 100, outputTokens: 10, estimated: true } },
    ] };
  window.codeghostPost = message => {
    const reply = (data, error = '') => f.events([{ type: 'reply', id: message.id, data, error }]);
    if (message.type === 'ready') { old(message); setTimeout(() => f.events([{ type: 'history', data: f.history }]), 50); return; }
    if (message.type === 'refresh') { f.calls.push(message); f.events([{ type: 'history', data: f.history }]); return; }
    if (message.type === 'copy' && f.failCopy) { f.failCopy = false; reply(null, '剪贴板暂不可用'); return; }
    if (message.type === 'openSession') { f.calls.push(message);
      if (f.failOpen) { f.failOpen = false; reply(null, '原对话读取失败，当前草稿保留'); return; }
      f.opened = message; reply({}); return; }
    if (message.type === 'inspect' && message.operation === 'sync') {
      if (f.failSync) { f.failSync = false; reply(null, '本地读取失败'); return; }
      f.calls.push(message); reply({ configurationRevision: f.configRevision || 'config-one', sessionRevision: f.history.revision, deleted: Boolean(f.deleted), running: false }); return;
    }
    if (message.type === 'inspect' && ['sessionMove', 'sessionRename', 'sessionDelete'].includes(message.payload?.action)) {
      f.calls.push(message); const input = message.payload, item = f.sessions.find(item => item.id === input.sessionId);
      if (input.action === 'sessionRename') item.title = input.title;
      if (input.action === 'sessionDelete') f.sessions = f.sessions.filter(row => row !== item);
      if (input.action === 'sessionMove') { f.sessions.splice(f.sessions.indexOf(item), 1); f.sessions.splice(f.sessions.findIndex(row => row.id === input.targetSessionId), 0, item); }
      reply({}); return;
    }
    if (message.type === 'inspect' && message.payload?.action === 'sessionFork') {
      f.calls.push(message); f.fork = message.payload;
      if (f.failFork) { f.failFork = false; reply(null, '会话已变化，请刷新后重试'); return; }
      reply({ sessionId: 'new-branch', draft: message.payload.prepare ? '请分析项目' : '', reattachRequired: Boolean(f.reattach) }); return;
    }
    if (message.type === 'inspect' && message.payload?.action === 'imageResource') {
      f.calls.push(message);
      if (f.failImage) { f.failImage = false; reply(null, '图片已变化'); return; }
      reply({ mime: 'image/png', content: f.png, total: f.png.length, next: null, digest: 'fixture-image' }); return;
    }
    if (message.type === 'inspect' && message.payload?.action === 'sessionInfo' && f.missingSession) { reply(null, '会话已变化，请刷新后重试'); return; }
    old(message);
  };
}
const server = createServer(async (req, res) => {
  const file = req.url === '/workbench.js.map' ? 'workbench.js.map' : 'index.html';
  res.setHeader('Content-Type', file.endsWith('.map') ? 'application/json' : 'text/html; charset=utf-8'); res.end(await readFile(path.join(web, file)));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { checks: [], errors: [], external: [], scope: '真实 React/Chrome，合成宿主与本地回执，不调用模型' };
let browser, page;
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 420, height: 900 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript({ content: '(' + backend + ')();(' + supplement.toString() + ')();' });
  page = await context.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin); await page.getByRole('heading', { name: '分析', exact: true }).waitFor();
  assert.equal(await page.locator('.ide-panel-tabs').count(), 0, '原生标签模式不重复绘制一级网页标签');
  assert.equal(await page.getByRole('tablist', { name: '当前标签内的对话', exact: true }).count(), 1, '二级对话保留独立切换条');
  assert.equal(await page.locator('.ide-session-title').count(), 0);
  await page.locator('.cg-composer-toolbar .ide-context-indicator').waitFor();
  assert.equal(await page.getByRole('button', { name: '复制输入', exact: true }).count(), 2);
  await page.getByRole('button', { name: '复制输入', exact: true }).first().click();
  await page.waitForFunction(() => window.__fixture.copied === '请分析项目');
  await page.getByRole('button', { name: '引用输入', exact: true }).first().click();
  assert.match(await page.locator('.ide-composer-quote').innerText(), /请分析项目/);
  assert.match(await page.evaluate(() => window.__fixture.snapshot.draft), /#ide-message-0/);
  await page.getByRole('textbox', { name: '任务输入框' }).fill('带引用的追问');
  await page.getByRole('button', { name: '移除消息引用', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: '任务输入框' }).inputValue(), '带引用的追问');
  await page.getByRole('button', { name: '引用回复', exact: true }).first().click();
  await page.getByRole('button', { name: '移除消息引用', exact: true }).click();
  await page.getByRole('button', { name: '重新编辑', exact: true }).first().click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '重新编辑', exact: true }).first().click();
  await page.getByRole('textbox', { name: '重新编辑消息' }).fill('修改后的目标');
  await page.getByRole('button', { name: '在新标签页继续', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.opened?.draft === '修改后的目标');
  assert.equal(await page.evaluate(() => window.__fixture.fork.index), 0);
  await page.getByRole('button', { name: '重试这条输入', exact: true }).first().click();
  await page.waitForFunction(() => window.__fixture.opened?.retry === true);
  await page.evaluate(() => { window.__fixture.reattach = true; });
  await page.getByRole('button', { name: '重试这条输入', exact: true }).first().click();
  await page.waitForFunction(() => window.__fixture.opened?.reattachRequired === true);
  assert.equal(await page.evaluate(() => window.__fixture.opened.retry), false);
  await page.evaluate(() => { window.__fixture.reattach = false; });
  await page.getByRole('button', { name: '从此回复新建标签页', exact: true }).first().click();
  await page.waitForFunction(() => window.__fixture.fork.index === 2);
  assert.equal(await page.evaluate(() => window.__fixture.fork.prepare), false);
  assert.match(await page.locator('.ide-message-actions small').first().innerText(), /2.0s.*20 输出.*10.0 tok\/s/);
  assert.equal(await page.locator('.response-code-block').count(), 1); assert.equal(await page.locator('.response-table table').count(), 1);
  report.checks.push('每条用户消息复制/编辑/引用/重试，回复分支切点、耗时和吞吐口径、代码与表格');
  await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 8; window.__fixture.png = canvas.toDataURL('image/png').split(',')[1]; window.__fixture.failImage = true; });
  await page.getByRole('button', { name: '查看图片', exact: true }).click();
  await page.getByRole('button', { name: '重试加载图片', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.response-image img')?.complete && document.querySelector('.response-image img')?.naturalWidth === 8);
  await page.locator('.response-image img').evaluate(image => image.src = 'data:image/png;base64,AAAA');
  await page.getByRole('button', { name: '重试加载图片', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.response-image img')?.naturalWidth === 8);
  await page.getByRole('button', { name: '收起图片', exact: true }).click();
  await page.getByRole('button', { name: '查看图片', exact: true }).click();
  await page.getByRole('button', { name: /你.*原消息引用摘要/ }).click();
  await page.getByRole('button', { name: /CodeGhost.*尚未加载的引用/ }).click();
  await page.getByText('原消息不在当前页，请从历史会话加载后定位。', { exact: true }).waitFor();
  await page.evaluate(() => { window.__fixture.failCopy = true; });
  await page.getByRole('button', { name: '复制回复', exact: true }).first().click();
  await page.getByText('剪贴板暂不可用', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'messages-dark.png') });
  report.checks.push('本地图片经宿主按需加载、失败重试、成功预览；未直接访问文件 URL');
  await page.evaluate(() => { window.__fixture.failFork = true; });
  await page.getByRole('button', { name: '重试这条输入', exact: true }).first().click();
  await page.getByText('会话已变化，请刷新后重试', { exact: true }).waitFor();
  for (const width of [300, 420, 500]) {
    await page.setViewportSize({ width, height: 600 });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const nav = page.locator('nav[aria-label="设置分类"]'), main = page.locator('.ide-settings-layout > main');
    const n = await nav.boundingBox(), m = await main.boundingBox();
    assert.ok(m.x >= n.x + n.width - 1); assert.ok(m.width >= width - n.width - 1);
    assert.equal(await nav.evaluate(el => getComputedStyle(el).overflowY), 'auto');
    await page.getByRole('button', { name: '外观', exact: true }).focus(); await page.keyboard.press('End');
    assert.equal(await page.getByRole('button', { name: '关于', exact: true }).getAttribute('aria-current'), 'page');
    await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown');
    assert.equal(await page.getByRole('button', { name: '环境', exact: true }).getAttribute('aria-current'), 'page');
    await page.screenshot({ path: path.join(output, 'settings-left-' + width + '.png') });
    assert.equal(await page.locator('.ide-workbench').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    await page.getByRole('button', { name: '返回对话', exact: true }).click();
  }
  report.checks.push('300/420/500px IDEA 左侧纵向设置导航、独立滚动与键盘上下切换');
  await page.evaluate(() => { window.__fixture.history.revision = 'desktop-update'; window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.operation === 'sync'));
  await page.evaluate(() => { window.__fixture.configRevision = 'config-two'; window.__fixture.configuration.current = { providerId: 'fixture-other', model: 'fixture-model' }; window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(() => window.__fixture.snapshot.providerId === 'fixture-other');
  await page.waitForTimeout(5100);
  await page.evaluate(() => { window.__fixture.failSync = true; window.dispatchEvent(new Event('focus')); });
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.evaluate(() => { window.__fixture.sessions.push({ ...window.__fixture.sessions[0], id: 'history-two', title: '可移动的会话', revision: 'revision-two', archived: false }); });
  await page.getByRole('button', { name: '刷新历史', exact: true }).click();
  await page.locator('.ide-history-entry').nth(1).dragTo(page.locator('.ide-history-entry').first());
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.payload?.action === 'sessionMove'));
  await page.evaluate(() => { window.__fixture.failOpen = true; });
  await page.locator('.history-title').first().click();
  await page.getByText('原对话读取失败，当前草稿保留', { exact: true }).waitFor();
  assert.equal(await page.locator('.ide-history').count(), 1, '打开失败不能提前关掉历史列表');
  await page.locator('.history-title').first().click();
  await page.waitForFunction(() => !document.querySelector('.ide-history'));
  report.checks.push('后台本地同步探针读取新修订并刷新，保留草稿');
  await page.evaluate(() => { window.__fixture.snapshot.nativeTabs = false; window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  await page.locator('.ide-panel-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '标签右移', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.type === 'panelAction' && call.action === 'moveRight'));
  await page.locator('.ide-panel-tabs [role=tab]').last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '标签左移', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.calls.some(call => call.type === 'panelAction' && call.action === 'moveLeft'));
  await page.locator('.ide-panel-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名标签页', exact: true }).click();
  await page.getByRole('textbox', { name: '标签页名称' }).fill('独立标签名称');
  await page.getByRole('menuitem', { name: '确定重命名', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.snapshot.panels[0].label === '独立标签名称');
  assert.notEqual(await page.evaluate(() => window.__fixture.sessions.find(item => item.id === 'history-one').title), '独立标签名称');
  await page.locator('.ide-conversation-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '会话名称', exact: true }).fill('同步后的名称');
  await page.getByRole('menuitem', { name: '确定重命名', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.sessions.find(item => item.id === 'history-one').title === '同步后的名称');
  await page.locator('.ide-conversation-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除共享对话', exact: true }).click();
  await page.waitForFunction(() => !window.__fixture.sessions.some(item => item.id === 'history-one'));
  assert.equal(await page.evaluate(() => window.__fixture.sessions.length), 1);
  await page.evaluate(() => { window.__fixture.snapshot.panels[0].sessionId = ''; window.__fixture.events([{ type: 'clear' }]);
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  await page.locator('.ide-panel-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名标签页', exact: true }).click();
  await page.getByRole('textbox', { name: '标签页名称' }).fill('空标签'); await page.getByRole('menuitem', { name: '确定重命名', exact: true }).click();
  await page.evaluate(() => { window.__fixture.snapshot.panels[0].sessionId = 'history-one'; window.__fixture.missingSession = true;
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  await page.locator('.ide-conversation-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '会话名称', exact: true }).fill('不能改名的会话'); await page.getByRole('menuitem', { name: '确定重命名', exact: true }).click();
  await page.keyboard.press('Escape'); await page.getByText('会话已变化，请刷新后重试', { exact: true }).waitFor();
  await page.evaluate(() => { const f = window.__fixture; f.missingSession = false;
    f.history.messages.push({ role: 'user', sourceIndex: 4, text: '[引用你](#ide-message-0)\n> 原消息\n\n追问 [缺失来源](#ide-message-9999)' });
    f.events([{ type: 'history', data: f.history }]); });
  await page.getByRole('link', { name: '引用你', exact: true }).click();
  await page.getByRole('link', { name: '缺失来源', exact: true }).click();
  await page.getByText('原消息不在当前页，请加载更早消息后定位。', { exact: true }).waitFor();
  await page.evaluate(() => { window.__fixture.snapshot.panels = Array.from({ length: 8 }, (_, i) => ({ id: 'p' + i, label: '会话' + i, selected: !i, closeable: true }));
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  await page.getByRole('button', { name: '重试这条输入', exact: true }).first().click();
  await page.getByText('最多打开8个标签页，请先关闭一个标签页', { exact: true }).waitFor();
  report.checks.push('一级标签独立改名，二级会话改名/删除调用共享修订操作');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'browser-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; if (page) { await page.screenshot({ path: path.join(output, 'failure.png') }); await writeFile(path.join(output, 'failure.html'), await page.content()); } throw error; }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await browser?.close(); server.close(); }
console.log(JSON.stringify(report));
