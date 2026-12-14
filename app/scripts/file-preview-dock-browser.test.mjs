// 例外：本专项共享一个隔离浏览器、IPC夹具及失败证据生命周期，连续交互用例保留在同一文件。
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';
import { verifyWorkspaceFileExperience } from './workspace-file-experience-browser-checks.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const output = path.resolve(environment.repositoryRoot, process.env.CODEGHOST_FILE_PREVIEW_EVIDENCE || '.dgb-local/file-preview-dock-20261208/browser');
await mkdir(output, { recursive: true });
const report = { status: 'partial', scope: '真实Shell、对话、目录树、分页及Chrome输入；独立合成IPC，无用户工程或模型请求', checks: [], errors: [] };
let server, browser, page;
const check = async (name, action) => { await action(); report.checks.push(name); console.log('PASS ' + name); };
try {
  await build({ root: environment.appRoot, configFile: false, envDir: false, publicDir: false,
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warn',
    plugins: [tailwindcss(), react()], cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory,
      'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')) } },
    build: { outDir: path.join(output, 'web'), sourcemap: true, lib: {
      entry: path.join(environment.appRoot, 'src/__tests__/file-preview-dock.browser.tsx'), formats: ['es'], fileName: 'fixture', cssFileName: 'fixture' }, minify: false } });
  server = createHttpServer(async (request, response) => {
    try {
      const name = new URL(request.url, 'http://localhost').pathname;
      if (name === '/file-preview-dock') { response.setHeader('Content-Type', 'text/html;charset=utf-8'); response.end(
        '<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/fixture.css"><script type="module" src="/fixture.js"></script>'); return; }
      if (!/^\/(?:assets\/)?[a-zA-Z0-9._-]+$/.test(name)) { response.writeHead(404).end(); return; }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : 'text/javascript');
      response.end(await readFile(path.join(output, 'web', name.slice(1))));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'] });
  page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce' });
  await page.addInitScript({ content: 'if (window === window.top) { (' + interactionBackendFixture.toString() + ')(); }' });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.on('pageerror', error => report.errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') console.log('浏览器错误: ' + message.text().slice(0, 240)); });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/file-preview-dock?fixture=workbench', { waitUntil: 'commit', timeout: 60000 });
  await page.locator('#chatInput').waitFor({ timeout: 60000 });
  await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } }));
  const tree = page.locator('.workspace-file-tree');
  await tree.waitFor();
  await page.waitForFunction(() => window.__previewDockFixture.browserRequests.some(request => request.action === 'open'));
  const firstGrant = await page.evaluate(() => window.__previewDockFixture.browserRequests.find(request => request.action === 'open'));
  assert.equal(firstGrant.root, 'D:/fixture/interaction-project', '从当前会话恢复目录，不要求再次选择');
  const grantsBeforeSwitch = await page.evaluate(() => window.__previewDockFixture.browserRequests.filter(request => request.action === 'open').length);
  await page.evaluate(() => window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-1', patch: { workspacePath: 'D:/fixture/other-project' } } }));
  await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }));
  await page.waitForFunction(count => window.__previewDockFixture.browserRequests.filter(request => request.action === 'open').length > count, grantsBeforeSwitch);
  assert.equal(await page.evaluate(() => window.__previewDockFixture.browserRequests.filter(request => request.action === 'open').at(-1).root), 'D:/fixture/other-project');
  await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-0' } }));
  await page.waitForFunction(count => window.__previewDockFixture.browserRequests.filter(request => request.action === 'open').length > count,
    grantsBeforeSwitch + 1);
  assert.equal(await page.evaluate(() => window.__previewDockFixture.browserRequests.filter(request => request.action === 'open').at(-1).root), 'D:/fixture/interaction-project');
  const preview = () => page.getByRole('region', { name: '文件预览', exact: true });
  const code = () => page.getByRole('region', { name: '文件内容（本页行号）', exact: true });
  const open = async name => { await tree.getByRole('button', { name, exact: true }).click(); await code().waitFor(); };
  const bounds = async () => page.evaluate(() => {
    const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    return { chat: rect('.chat'), preview: rect('.cg-file-dialog'), tree: rect('.workspace-file-tree'),
      parents: ['html', 'body', '#root', '#app', '.body', '#conversation-workspace', '.cg-conversation-primary', '.chat'].map(selector => {
        const element = document.querySelector(selector), style = getComputedStyle(element);
        return { selector, ...rect(selector), cssHeight: style.height, padding: style.padding, margin: style.margin, display: style.display, minHeight: style.minHeight, flex: style.flex };
      }) };
  });
  await check('打开文件与真实对话并排，正文和草稿可操作，无全局模态锁', async () => {
    await open('Mapper000.java');
    const geometry = await bounds(); report.initialGeometry = geometry; assert.ok(geometry.chat.right <= geometry.preview.x + 1);
    assert.ok(geometry.chat.width >= 360 && geometry.preview.width >= 360);
    assert.ok(geometry.chat.bottom <= 1080 && geometry.preview.bottom <= 1080);
    assert.ok(geometry.tree.right <= geometry.preview.x + 1, '文件树在代码左侧');
    assert.ok(Math.abs(geometry.tree.y - geometry.preview.y) < 2, '文件树和代码从同一高度开始');
    assert.ok((await code().boundingBox()).height > geometry.preview.height * .75, '代码占用至少四分之三面板高度');
    await page.locator('#chatInput').fill('我一边看文件一边补充需求');
    assert.equal(await page.locator('#chatInput').inputValue(), '我一边看文件一边补充需求');
    assert.equal(await page.locator('[aria-modal="true"],.cg-file-dialog-overlay').count(), 0);
    assert.equal(await page.evaluate(() => document.body.style.pointerEvents), '');
  });
  await check('标签保留阅读位置，关闭后台和当前标签有稳定邻居，目录树可收起恢复', async () => {
    await code().evaluate(el => { el.scrollTop = 320; });
    const position = await code().evaluate(el => el.scrollTop);
    const reads = await page.evaluate(() => window.__previewDockFixture.reads.length);
    await page.waitForTimeout(100);
    await open('Mapper005.java');
    const keyboardTab = preview().getByRole('tab', { name: 'Mapper005.java', exact: true });
    await keyboardTab.focus(); await page.keyboard.press('Home');
    assert.equal(await preview().getByRole('tab', { name: 'Mapper000.java', exact: true }).getAttribute('aria-selected'), 'true');
    await page.keyboard.press('End');
    assert.equal(await keyboardTab.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight');
    assert.equal(await keyboardTab.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Delete');
    assert.equal(await preview().getByRole('tab', { name: 'Mapper005.java', exact: true }).count(), 0);
    await open('Mapper005.java');
    await preview().getByRole('tab', { name: 'Mapper000.java', exact: true }).click();
    assert.equal(await code().evaluate(el => el.scrollTop), position);
    assert.equal(await page.evaluate(() => window.__previewDockFixture.reads.length), reads + 2);
    await preview().getByRole('button', { name: '关闭标签 Mapper005.java', exact: true }).click();
    assert.equal(await preview().getByRole('tab', { name: 'Mapper005.java', exact: true }).count(), 0);
    await page.getByRole('button', { name: '收起工作区文件树', exact: true }).click();
    assert.equal(await tree.isVisible(), false);
    await page.getByRole('button', { name: '展开工作区文件树', exact: true }).click();
    assert.equal(await tree.isVisible(), true);
    await open('Mapper005.java');
    await preview().getByRole('button', { name: '关闭标签 Mapper005.java', exact: true }).click();
    assert.equal(await preview().getByRole('tab', { name: 'Mapper000.java', exact: true }).getAttribute('aria-selected'), 'true');
    await page.getByRole('button', { name: '在编辑器中打开', exact: true }).click();
    await preview().getByText('已交给本机编辑器', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__previewDockFixture.opened.at(-1)),
      { path: 'Mapper000.java', workspacePath: 'D:/fixture/interaction-project' });
    await page.evaluate(() => { window.__previewDockFixture.failOpen = true; });
    await page.getByRole('button', { name: '在编辑器中打开', exact: true }).click();
    await preview().getByText('合成编辑器打开失败', { exact: true }).waitFor();
    await page.evaluate(() => { window.__previewDockFixture.failOpen = false; });
    await page.evaluate(() => { window.__previewDockFixture.cancelOpen = true; });
    await page.getByRole('button', { name: '在编辑器中打开', exact: true }).click();
    await preview().getByText('已取消选择编辑器', { exact: true }).waitFor();
    await page.evaluate(() => { window.__previewDockFixture.cancelOpen = false; });
  });
  await check('IDEA式标签菜单可批量关闭其他、左右及全部标签', async () => {
    await open('Mapper005.java'); await open('Mapper006.java'); await open('Mapper007.java'); await open('Mapper008.java');
    const contextMenu = async (name, action) => {
      await preview().getByRole('tab', { name, exact: true }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: action, exact: true }).click();
    };
    await contextMenu('Mapper006.java', '关闭右侧标签');
    assert.equal(await preview().getByRole('tab', { name: 'Mapper007.java', exact: true }).count(), 0);
    assert.equal(await preview().getByRole('tab', { name: 'Mapper008.java', exact: true }).count(), 0);
    await contextMenu('Mapper005.java', '关闭其他标签');
    assert.equal(await preview().getByRole('tab').count(), 1);
    assert.equal(await preview().getByRole('tab', { name: 'Mapper005.java', exact: true }).getAttribute('aria-selected'), 'true');
    await open('Mapper006.java'); await open('Mapper007.java');
    await contextMenu('Mapper006.java', '关闭左侧标签');
    assert.equal(await preview().getByRole('tab', { name: 'Mapper005.java', exact: true }).count(), 0);
    assert.equal(await preview().getByRole('tab', { name: 'Mapper007.java', exact: true }).getAttribute('aria-selected'), 'true');
    await contextMenu('Mapper006.java', '关闭全部标签');
    assert.equal(await preview().count(), 0);
    await open('Mapper000.java');
  });
  await check('文件树与代码可拖动分栏，键盘可调整，双击恢复3:7且预览不重挂载', async () => {
    const handle = page.getByRole('separator', { name: '调整文件树与代码宽度，双击恢复默认比例' });
    await handle.dblclick();
    await page.waitForTimeout(100);
    const width = await tree.evaluate(element => element.getBoundingClientRect().width);
    const reads = await page.evaluate(() => window.__previewDockFixture.reads.length);
    const rect = await handle.boundingBox();
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down(); await page.mouse.move(rect.x + 70, rect.y + rect.height / 2, { steps: 5 }); await page.mouse.up();
    assert.ok((await tree.evaluate(element => element.getBoundingClientRect().width)) > width + 30);
    await handle.focus(); await page.keyboard.press('ArrowLeft');
    await handle.dblclick();
    const ratio = await page.locator('.workspace-file-split').evaluate(element => element.querySelector('.workspace-file-tree').getBoundingClientRect().width / element.getBoundingClientRect().width);
    assert.ok(Math.abs(ratio - .3) < .02);
    assert.equal(await page.evaluate(() => window.__previewDockFixture.reads.length), reads);
    assert.equal(await page.locator('[data-file-preview-dock]').count(), 1);
  });
  await check('文件内容和文件树的真实滚轮各自滚动，对话位置保持', async () => {
    const chatTop = await page.locator('.chat-scroll').evaluate(el => el.scrollTop);
    const area = await code().boundingBox(); await page.mouse.move(area.x + area.width / 2, area.y + 80); await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => document.querySelector('.cg-local-preview-page:not([hidden]) .cg-code-view').scrollTop > 100);
    const fileTop = await code().evaluate(el => el.scrollTop);
    const right = await tree.boundingBox(); await page.mouse.move(right.x + right.width / 2, right.y + Math.min(100, right.height / 2)); await page.mouse.wheel(0, 650);
    await page.waitForFunction(() => document.querySelector('.workspace-file-tree').scrollTop > 100);
    assert.equal(await code().evaluate(el => el.scrollTop), fileTop);
    assert.ok(Math.abs(await page.locator('.chat-scroll').evaluate(el => el.scrollTop) - chatTop) <= 2);
  });
  await check('预览内连续切换、目录树与已打开标签保留对话和引用绑定', async () => {
    const dock = preview();
    assert.equal(await dock.getByRole('button', { name: '上一个文件', exact: true }).isDisabled(), true);
    await dock.getByRole('button', { name: '下一个文件', exact: true }).click();
    await code().getByText('// Mapper001.java', { exact: false }).waitFor();
    await tree.getByRole('button', { name: 'Mapper159.java', exact: true }).click();
    await code().getByText('// Mapper159.java', { exact: false }).waitFor();
    assert.equal(await dock.getByRole('button', { name: '下一个文件', exact: true }).isDisabled(), true);
    await dock.getByRole('tab', { name: 'Mapper001.java', exact: true }).click();
    await code().getByText('// Mapper001.java', { exact: false }).waitFor();
    await tree.getByRole('button', { name: 'Mapper000.java', exact: true }).click();
    await code().getByText('// Mapper000.java', { exact: false }).waitFor();
    assert.equal(await page.locator('#chatInput').inputValue(), '我一边看文件一边补充需求');
    assert.equal(await page.getByRole('tree', { name: '项目目录树', exact: true }).count(), 1);
    assert.equal(await dock.getByRole('tree').count(), 0);
    assert.equal(await page.locator('#right-files-view [data-file-preview-dock] .cg-file-dialog').count(), 1);
  });
  await check('预览内展开子目录，导航读取失败保留旧文件并可重试', async () => {
    const dock = preview(); const navigation = tree.getByRole('tree', { name: '项目目录树', exact: true });
    await navigation.getByRole('button', { name: 'nested', exact: true }).click();
    await navigation.getByRole('button', { name: 'deep.ts', exact: true }).waitFor();
    await page.evaluate(() => { window.__previewDockFixture.failRead = true; });
    await navigation.getByRole('button', { name: 'deep.ts', exact: true }).click();
    await dock.getByRole('alert').filter({ hasText: '合成导航读取失败' }).waitFor();
    await code().getByText('// Mapper000.java', { exact: false }).waitFor();
    await page.evaluate(() => { window.__previewDockFixture.failRead = false; });
    await navigation.getByRole('button', { name: 'deep.ts', exact: true }).click();
    await code().getByText('// nested/deep.ts', { exact: false }).waitFor();
    await navigation.getByRole('button', { name: 'nested', exact: true }).click();
    await dock.getByRole('tab', { name: 'Mapper000.java', exact: true }).click();
    await code().getByText('// Mapper000.java', { exact: false }).waitFor();
  });
  await check('选中代码精准引用到当前草稿，路径和页内位置保留且不发送', async () => {
    await code().evaluate(el => {
      const source = el.querySelector('.cg-code-source code');
      const range = document.createRange(); range.selectNodeContents(source);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.getByRole('button', { name: '引用所选代码', exact: true }).click();
    const draft = await page.locator('#chatInput').inputValue();
    assert.equal(draft, '我一边看文件一边补充需求');
    const chip = page.locator('.file-snippet-chip'); assert.equal(await chip.count(), 1);
    assert.match(await chip.innerText(), /interaction-project\/Mapper000\.java:1-/);
    assert.ok((await chip.boundingBox()).height <= 28.5);
    assert.equal(await page.locator('.file-snippet-preview').count(), 0);
    await chip.locator('.file-snippet-trigger').hover();
    await page.locator('.file-snippet-preview').waitFor();
    assert.match(await page.locator('.file-snippet-preview').innerText(), /D:\/fixture\/interaction-project\/Mapper000\.java/);
    assert.match(await page.locator('.file-snippet-preview').innerText(), /第 1 页 · 本页行 1–/);
    assert.match(await page.locator('.file-snippet-preview code').innerText(), /public int value239/);
    await preview().getByText('已加入输入框，尚未发送', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, 'snippet-hover-dark.png') });
    await chip.locator('.file-snippet-remove').click();
    assert.equal(await page.locator('.file-snippet-chip').count(), 0);
  });
  await check('第二页高亮片段保留页内行和字节修订，普通文字或过期会话引用被拒绝', async () => {
    await page.evaluate(() => { window.__previewDockFixture.paginated = true; });
    await page.getByRole('button', { name: '重新读取文件', exact: true }).click();
    await page.getByRole('button', { name: '下一页文件', exact: true }).click();
    await code().getByText('selected', { exact: false }).first().waitFor();
    await code().evaluate(el => {
      const source = el.querySelector('.cg-code-source code'); const text = source.textContent;
      const start = text.indexOf('int selected'); const end = text.indexOf(';', start) + 1;
      const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT); const range = document.createRange();
      let position = 0, node;
      while ((node = walker.nextNode())) {
        if (start >= position && start < position + node.length) range.setStart(node, start - position);
        if (end > position && end <= position + node.length) { range.setEnd(node, end - position); break; }
        position += node.length;
      }
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    const point = await page.evaluate(() => { const rect = window.getSelection().getRangeAt(0).getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; });
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await page.getByRole('menuitem', { name: '引用到 CodeGhost 对话', exact: true }).click();
    const chip = page.locator('.file-snippet-chip'); assert.equal(await chip.count(), 1);
    assert.equal(await page.locator('#chatInput').inputValue(), '我一边看文件一边补充需求');
    await chip.locator('.file-snippet-trigger').focus();
    await page.locator('.file-snippet-preview').waitFor();
    assert.match(await page.locator('.file-snippet-preview').innerText(), /第 2 页 · 本页行 2–2/);
    assert.equal(await page.locator('.file-snippet-preview code').innerText(), 'int selected = 7;');
    await chip.locator('.file-snippet-trigger').press('Escape');
    await page.locator('#chatInput').fill('继续精确修改');
    assert.equal(await chip.count(), 1, '继续输入不能丢弃选区');
    await page.locator('#chatInput').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '复制全部内容', exact: true }).click();
    const quoted = await page.evaluate(() => window.__previewDockFixture.copied);
    assert.match(quoted, /页面起始字节 14/); assert.ok(quoted.includes('b'.repeat(64)));
    assert.ok(quoted.includes('\nint selected = 7;\n')); assert.ok(quoted.startsWith('继续精确修改'));
    await chip.locator('.file-snippet-remove').click();
    await page.locator('#chatInput').fill('我一边看文件一边补充需求');
    await preview().locator('.cg-local-preview-page:not([hidden]) .cg-file-page-tools').evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el); const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
    });
    await page.waitForFunction(() => document.querySelector('.cg-file-snippet-tools button').disabled);
    await code().evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el.querySelector('.cg-code-source code'));
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.waitForFunction(() => !document.querySelector('.cg-file-snippet-tools button').disabled);
    const stale = await page.evaluate(() => {
      const detail = { binding: JSON.stringify(['work','foreign-session','D:/foreign']), path: 'D:/foreign/file.ts', text: 'stale code', side: 'current' };
      window.dispatchEvent(new CustomEvent('codeghost:file-snippet-reference', { detail })); return detail.accepted;
    });
    assert.equal(stale, undefined); assert.equal(await page.locator('#chatInput').inputValue(), '我一边看文件一边补充需求');
    await page.evaluate(() => { window.__previewDockFixture.paginated = false; });
    await page.getByRole('button', { name: '重新读取文件', exact: true }).click();
    await code().waitFor();
  });
  await check('三处胶囊横向排列，移除中间项、粘贴及会话恢复保留原片段', async () => {
    const before = await page.locator('#chatInput').boundingBox();
    const accepted = await page.evaluate(() => {
      const binding = document.querySelector('[data-file-composer]').dataset.fileComposer;
      return ['a.php', 'b.php', 'c.php'].map((name, index) => {
        const detail = { binding, path: 'D:/p/' + name,
          text: '$value = ' + index + ';', side: 'current', startLine: 82, endLine: 86 };
        window.dispatchEvent(new CustomEvent('codeghost:file-snippet-reference', { detail })); return detail.accepted;
      });
    });
    assert.deepEqual(accepted, [true, true, true]);
    const chips = page.locator('.file-snippet-chip'); assert.equal(await chips.count(), 3);
    const top = await chips.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().top));
    assert.ok(Math.max(...top) - Math.min(...top) <= 1);
    assert.ok((await page.locator('.file-snippet-chips').boundingBox()).height <= 34);
    assert.equal((await page.locator('#chatInput').boundingBox()).height, before.height);
    await chips.nth(1).locator('.file-snippet-remove').click(); assert.equal(await chips.count(), 2);
    assert.doesNotMatch(await page.locator('.file-snippet-chips').innerText(), /b\.php/);
    await page.locator('#chatInput').evaluate(element => {
      const data = new DataTransfer(); data.setData('text/plain', '补充粘贴');
      element.focus(); element.setSelectionRange(0, 0);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      const next = '补充粘贴' + element.value;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, next);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await chips.count(), 2);
    await page.locator('#chatInput').evaluate(element => { element.focus(); element.setSelectionRange(0, 0); });
    await page.getByRole('button', { name: '语音输入', exact: true }).click();
    await page.getByRole('button', { name: '结束语音输入', exact: true }).waitFor();
    await page.evaluate(() => window.__previewDockFixture.voice.receive({ kind: 'final', text: '听写补充' }));
    await page.waitForFunction(() => document.querySelector('#chatInput').value.startsWith('听写补充'));
    await page.getByRole('button', { name: '结束语音输入', exact: true }).click();
    assert.equal(await chips.count(), 2, '语音只修改可见文字，隐藏片段保留');
    const original = await page.evaluate(() => window.__interaction.read().sessionId);
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: 'interaction-session-1' } }));
    await page.waitForFunction(() => !document.querySelector('.file-snippet-chip'));
    await page.evaluate(sessionId => window.__interaction.dispatch({ type: 'SET', payload: { sessionId } }), original);
    await page.waitForFunction(() => document.querySelectorAll('.file-snippet-chip').length === 2);
    assert.ok((await page.locator('#chatInput').inputValue()).startsWith('听写补充补充粘贴'));
    await tree.getByRole('button', { name: 'Mapper000.java', exact: true }).waitFor();
    await open('Mapper000.java');
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: 'light' } }));
    await page.screenshot({ path: path.join(output, 'snippet-chips-light.png') });
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: 'dark' } }));
    await chips.first().locator('.file-snippet-remove').click(); await chips.first().locator('.file-snippet-remove').click();
    await page.locator('#chatInput').fill('我一边看文件一边补充需求');
  });
  await check('预览打开时拖动右侧原生滚动条可换文件，不关闭预览', async () => {
    await tree.evaluate(el => { el.scrollTop = 0; });
    const box = await tree.boundingBox();
    const geometry = await tree.evaluate(el => ({ client: el.clientHeight, scroll: el.scrollHeight,
      top: el.scrollTop, gutter: el.offsetWidth - el.clientWidth }));
    report.scrollbarGeometry = geometry;
    assert.ok(geometry.gutter > 0, '原生滚动条必须实际显示，才能验证拖动');
    const track = box.height - 2 * geometry.gutter;
    const thumb = Math.max(2 * geometry.gutter, track * geometry.client / geometry.scroll);
    const y = box.y + geometry.gutter + (track - thumb) * geometry.top / (geometry.scroll - geometry.client) + thumb / 2;
    await page.mouse.move(box.x + box.width - 5, y); await page.mouse.down();
    await page.mouse.move(box.x + box.width - 5, Math.min(box.y + box.height - 30, y + 180), { steps: 10 }); await page.mouse.up();
    await page.waitForFunction(previous => document.querySelector('.workspace-file-tree').scrollTop > previous + 100, geometry.top);
    assert.equal(await preview().count(), 1);
    await open('Mapper100.java'); await preview().getByText('Mapper100.java', { exact: true }).first().waitFor();
  });
  await check('对话滚动和新增回复不卸载文件，关闭后草稿完整', async () => {
    await page.locator('.chat-scroll').evaluate(el => { el.scrollTop = 70; });
    await page.evaluate(() => {
      const s = window.__interaction.read().sessions.work.find(item => item.id === 'interaction-session-0');
      window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id: s.id, patch: { messages: [...s.messages, { t: 'agent', text: '预览打开时仍能看到的新结果' }] } } });
    });
    await page.getByText('预览打开时仍能看到的新结果', { exact: true }).waitFor();
    assert.equal(await preview().count(), 1);
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    assert.equal(await preview().count(), 0);
    assert.equal(await page.locator('#chatInput').inputValue(), '我一边看文件一边补充需求');
  });
  await check('失败可见且可原位重新读取，迟到旧页不覆盖新文件', async () => {
    await tree.evaluate(el => { el.scrollTop = 0; });
    await page.evaluate(() => { window.__previewDockFixture.fail = true; });
    await page.getByRole('button', { name: 'Mapper001.java', exact: true }).click();
    await preview().getByRole('alert').filter({ hasText: '合成文件暂时无法读取' }).waitFor();
    await page.evaluate(() => { window.__previewDockFixture.fail = false; });
    await page.getByRole('button', { name: '重新读取文件', exact: true }).click(); await code().waitFor();
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    await page.evaluate(() => { window.__previewDockFixture.hold = 'Mapper002.java'; });
    await page.getByRole('button', { name: 'Mapper002.java', exact: true }).click();
    await preview().getByText('正在读取文件片段…', { exact: false }).first().waitFor();
    await open('Mapper003.java');
    await page.evaluate(() => { window.__previewDockFixture.hold = ''; window.__previewDockFixture.release(); });
    await code().getByText('// Mapper003.java', { exact: false }).waitFor();
    assert.doesNotMatch(await code().innerText(), /Mapper002/);
  });
  await check('复制成功与失败均有反馈，错误不关闭预览', async () => {
    await preview().getByRole('button', { name: '复制代码', exact: true }).click();
    await preview().getByText('已复制当前页代码', { exact: true }).waitFor();
    assert.match(await page.evaluate(() => window.__previewDockFixture.copied), /^\/\/ Mapper003.java\npublic class/);
    await page.evaluate(() => { window.__previewDockFixture.copyFail = true; });
    await preview().getByRole('button', { name: '复制代码', exact: true }).click();
    await preview().getByText('合成剪贴板不可用', { exact: true }).waitFor();
  });
  await check('专注文件可恢复并排，宽窄桌面与深浅主题保持可用', async () => {
    await page.getByRole('button', { name: '专注文件', exact: true }).click();
    assert.equal(await page.locator('.chat').isVisible(), true);
    await page.getByRole('button', { name: '恢复文件与对话并排', exact: true }).click();
    assert.equal(await page.locator('.chat').isVisible(), true);
    for (const width of [1920, 1440, 1100]) {
      await page.setViewportSize({ width, height: 980 });
      for (const themeMode of ['dark', 'light']) {
        await page.evaluate(themeMode => window.__interaction.dispatch({ type: 'SET', payload: { themeMode } }), themeMode);
        await page.locator('#chatInput').fill('保留并排预览草稿');
        const geometry = await bounds();
        assert.ok(geometry.chat.height > 150 && geometry.preview.height > 180);
        assert.ok(geometry.chat.width >= 330, '合理桌面宽度下聊天仍有可读宽度');
        assert.ok(geometry.chat.right <= geometry.preview.x + 1 || geometry.chat.bottom <= geometry.preview.y + 1);
        assert.ok(geometry.tree.right <= width + 1 && geometry.preview.right <= width + 1);
        await page.screenshot({ path: path.join(output, `dock-${width}-${themeMode}.png`) });
      }
    }
  });
  await check('不同来源预览替换而不叠层，内层已处理的Escape不误关', async () => {
    await page.evaluate(() => window.__previewDockFixture.showOther());
    await preview().getByText('第二个来源的预览', { exact: true }).waitFor();
    assert.equal(await preview().count(), 1);
    await page.locator('#preview-nested-escape').focus(); await page.keyboard.press('Escape');
    assert.equal(await preview().count(), 1);
    await preview().focus(); await page.keyboard.press('Escape');
    assert.equal(await preview().count(), 0);
    assert.equal(await page.locator('#chatInput').inputValue(), '保留并排预览草稿');
  });
  await check('缺少宿主时使用右侧抽屉仍可关闭，剪贴板缺失明确提示并正确归还焦点', async () => {
    await page.locator('[data-file-preview-dock]').evaluate(el => el.removeAttribute('data-file-preview-dock'));
    await tree.evaluate(el => { el.scrollTop = 0; });
    await page.locator('#chatInput').focus();
    await page.getByRole('button', { name: 'Mapper004.java', exact: true }).evaluate(el => el.click());
    await code().waitFor();
    assert.equal(await page.locator('.cg-file-preview-fallback .cg-file-dialog').count(), 1);
    assert.equal(await page.getByRole('button', { name: '专注文件', exact: true }).count(), 1);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
    await preview().getByRole('button', { name: '复制代码', exact: true }).click();
    await preview().getByText('剪贴板不可用，请重试', { exact: true }).waitFor();
    await preview().focus(); await page.keyboard.press('ArrowDown');
    assert.equal(await preview().count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await preview().count(), 0);
    assert.equal(await page.locator('#chatInput').evaluate(el => el === document.activeElement), true);
    await page.locator('.cg-file-preview-dock').evaluate(el => el.setAttribute('data-file-preview-dock', ''));
  });
  await check('PC单一执行菜单保留草稿，无双模式、范围或窗口选择，旧对话仅显式选择后启用工具', async () => {
    await page.getByRole('button', { name: '添加内容', exact: true }).click();
    await page.getByRole('button', { name: '目标与上下文', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.locator('#chatInput').focus();
    assert.equal(await page.getByRole('group', { name: '任务模式', exact: true }).count(), 0);
    const current = await page.evaluate(() => { const state = window.__interaction.read(); return { id: state.sessionId, mode: state.mode }; });
    await page.evaluate(({ id }) => window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id, patch: { interactionMode: 'chat' } } }), current);
    assert.equal(await page.getByRole('combobox', { name: '资源访问范围', exact: true }).count(), 0);
    assert.equal(await page.locator('#chatInput').inputValue(), '保留并排预览草稿');
    await page.getByRole('button', { name: '执行方式：仅预览', exact: true }).click();
    await page.getByRole('menuitemradio').filter({ hasText: '智能审批' }).click();
    assert.equal(await page.getByRole('combobox', { name: '资源访问范围', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '电脑操作…', exact: true }).count(), 0);
    assert.equal(await page.locator('.cg-composer-toolbar .interaction-mode-switch').count(), 0);
    await page.getByRole('button', { name: '执行方式：智能审批', exact: true }).click();
    await page.getByRole('menuitemradio').filter({ hasText: '完全控制' }).click();
    await page.getByRole('button', { name: '执行方式：完全控制', exact: true }).waitFor();
    assert.equal(await page.evaluate(({ id }) => window.__interaction.read().sessions.work.find(item => item.id === id).interactionMode, current), 'execute');
    await page.evaluate(({ id }) => window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id, patch: { status: 'run' } } }), current);
    assert.equal(await page.getByRole('button', { name: '执行方式：完全控制', exact: true }).isDisabled(), true);
    await page.evaluate(({ id }) => window.__interaction.dispatch({ type: 'UPDATE_SESSION', payload: { id, patch: { status: 'done' } } }), current);
  });
  await check('同名文件分别打开和关闭，换目录清空旧标签并使用新的读取授权，最后标签关闭显示空状态', async () => {
    await tree.evaluate(el => { el.scrollTop = 0; });
    await open('Mapper000.java');
    await tree.getByRole('button', { name: 'nested', exact: true }).click();
    await tree.locator('[data-file-path="nested/Mapper000.java"]').getByRole('button', { name: 'Mapper000.java', exact: true }).click();
    await code().getByText('// nested/Mapper000.java', { exact: false }).waitFor();
    assert.equal(await preview().getByRole('tab', { name: 'Mapper000.java', exact: true }).count(), 2);
    await preview().getByRole('button', { name: '关闭标签 nested/Mapper000.java', exact: true }).click();
    assert.equal(await preview().getByRole('tab', { name: 'Mapper000.java', exact: true }).count(), 1);
    const oldToken = await page.evaluate(() => window.__previewDockFixture.readTokens.at(-1));
    await page.evaluate(() => { window.__previewDockFixture.root = 'D:/fixture/second-project'; });
    await page.getByRole('button', { name: '选择本机目录', exact: true }).click();
    await page.getByText('D:/fixture/second-project', { exact: true }).waitFor();
    assert.equal(await preview().count(), 0);
    await open('Mapper000.java');
    assert.notEqual(await page.evaluate(() => window.__previewDockFixture.readTokens.at(-1)), oldToken);
    assert.equal(await preview().getByRole('tab').count(), 1);
    await preview().getByRole('button', { name: '关闭标签 Mapper000.java', exact: true }).click();
    assert.equal(await preview().count(), 0);
    await page.getByText('从左侧选择文件开始预览', { exact: true }).waitFor();
    assert.equal(await tree.isVisible(), true);
    assert.equal(await page.locator('#chatInput').inputValue(), '保留并排预览草稿');
  });
  await check('文档、图片和外部应用继续绑定本次目录授权，复制明确区分源码与非源码', async () => {
    await page.evaluate(() => {
      window.__previewDockFixture.includeResources = true; window.__previewDockFixture.copyFail = false;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => {
        window.__previewDockFixture.copied = text;
      } } });
    });
    await page.getByRole('button', { name: '刷新文件列表', exact: true }).click();
    await tree.getByRole('button', { name: 'guide.md', exact: true }).click();
    await preview().getByRole('button', { name: '查看图片', exact: true }).click();
    await preview().getByRole('region', { name: 'Markdown文档预览', exact: true }).getByRole('img', { name: '示例', exact: true }).waitFor();
    await preview().getByRole('button', { name: '复制代码', exact: true }).click();
    await preview().getByText('请切换到源码或差异后复制代码', { exact: true }).waitFor();
    await preview().getByRole('button', { name: '源码', exact: true }).click(); await code().waitFor();
    await preview().getByRole('button', { name: '复制代码', exact: true }).click();
    assert.match(await page.evaluate(() => window.__previewDockFixture.copied), /^# 示例说明/);
    await tree.getByRole('button', { name: 'page.html', exact: true }).click();
    await preview().locator('iframe').waitFor();
    await preview().getByRole('button', { name: '本机浏览器', exact: true }).click();
    await tree.getByRole('button', { name: 'tiny.png', exact: true }).click();
    await preview().getByRole('img', { name: 'tiny.png', exact: true }).waitFor();
    await tree.getByRole('button', { name: 'report.pdf', exact: true }).click();
    await preview().getByRole('button', { name: '用本机默认应用打开', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__previewDockFixture.opened.at(-1).token),
      await page.evaluate(() => 'preview-fixture-' + window.__previewDockFixture.grant));
    await page.evaluate(() => window.__previewDockFixture.verifyClipboard());
    await preview().getByRole('button', { name: '关闭文件预览', exact: true }).click();
  });
  await check('损坏权限设置时发送保留草稿和历史，提示可恢复错误', async () => {
    const before = await page.evaluate(() => ({ prefs: localStorage.getItem('codeghost.prefs.v1'),
      messages: window.__interaction.read().sessions.work.find(item => item.id === window.__interaction.read().sessionId).messages.length }));
    await page.locator('#chatInput').fill('权限损坏时保留这段草稿');
    await page.evaluate(() => localStorage.setItem('codeghost.prefs.v1', '[]'));
    await page.locator('#chatInput').press('Enter');
    await page.getByText('无法读取安全与权限设置，请到设置中重新读取；输入已保留', { exact: true }).waitFor();
    assert.equal(await page.locator('#chatInput').inputValue(), '权限损坏时保留这段草稿');
    assert.equal(await page.evaluate(() => window.__interaction.read().sessions.work.find(item => item.id === window.__interaction.read().sessionId).messages.length), before.messages);
    await page.evaluate(prefs => localStorage.setItem('codeghost.prefs.v1', prefs), before.prefs);
  });
  await verifyWorkspaceFileExperience({ page, output, check });
  await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: '' } }));
  await page.waitForFunction(() => !document.querySelector('.right-panel'));
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) { report.error = String(error.stack ?? error); console.error(report.error); process.exitCode = 1; }
finally {
  if (page && report.status !== 'passed') await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
  await browser?.close(); server?.closeAllConnections(); server?.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
}
