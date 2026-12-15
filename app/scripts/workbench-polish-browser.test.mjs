import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const app = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(process.env.CODEGHOST_POLISH_EVIDENCE || path.join(app, '../.dgb-local/workbench-polish-20261205/browser'));
await mkdir(out, { recursive: true });
const entry = path.join(app, '.dgb-local/workbench-polish/pc.html');
await mkdir(path.dirname(entry), { recursive: true });
await writeFile(entry, '<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/workbench-layers-pc.browser.tsx"></script>');
const bundle = await build({ root: app, configFile: false, envDir: false, publicDir: false,
  plugins: [react(), tailwindcss()], resolve: { alias: { '@generated/version-history': path.join(app, 'src/data/versionHistory.generated.ts') } },
  build: { write: false, sourcemap: true, rollupOptions: { input: entry } } });
const assets = new Map(bundle.output.map(item => [item.fileName, item.type === 'asset' ? item.source : item.code]));
assets.set('icon-codeghost.svg', await readFile(path.join(app, 'public/icon-codeghost.svg')));
for (const item of bundle.output.filter(item => item.fileName.endsWith('.map'))) await writeFile(path.join(out, path.basename(item.fileName)), item.source);
// 每端使用独立构建上下文，避免同进程第二次Rolldown构建偶发停在输出阶段。
const builder = new URL('../../plugins/jetbrains/scripts/build-webview.mjs', import.meta.url).href;
execFileSync(process.execPath, ['--input-type=module', '--eval',
  `const {buildWebview}=await import(${JSON.stringify(builder)});await buildWebview(${JSON.stringify(path.join(out, 'ide'))},{sourcemap:true});process.exit(0);`],
{ timeout: 120000, windowsHide: true, maxBuffer: 4_000_000, stdio: 'pipe' });
console.log('PC与IDE测试页面构建完成');
const oldPc = await readFile(new URL('./workbench-layers-pc-browser.test.mjs', import.meta.url), 'utf8');
const pcBase = oldPc.slice(oldPc.indexOf('function supplement()'), oldPc.indexOf('\nconst report='));
const oldIde = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const ideBase = oldIde.slice(oldIde.indexOf('function backend()'), oldIde.indexOf('\nconst sample'));
function pcFixture() {
  const original = window.__TAURI_INTERNALS__.invoke;
  const entries = [{ name: 'src', path: 'src', directory: true }, { name: 'demo.ts', path: 'demo.ts', directory: false },
    { name: 'script.js', path: 'script.js', directory: false }, { name: 'main.py', path: 'main.py', directory: false },
    { name: 'data.json', path: 'data.json', directory: false }, { name: 'README.md', path: 'README.md', directory: false },
    { name: 'image.png', path: 'image.png', directory: false }, { name: '.env', path: '.env', directory: false }];
  const f = window.__interactionBackend; f.polishCalls = [];
  const invoke = async (command, args = {}) => {
    if (command !== 'local_file_browser') return original(command, args);
    const r = args.request; f.polishCalls.push(r);
    if (f.failFileAction) { const string = f.failFileAction === 'string'; f.failFileAction = false;
      if (string) throw '合成字符串文件错误'; throw Error('合成过期文件拒绝'); }
    if (r.action === 'open') return { root: '\\\\?\\D:\\fixture\\local-files', token: 'safe', path: '', omitted: false, entries };
    if (r.action === 'list') return { path: r.path, omitted: Boolean(f.fileOmitted), entries: f.fileEmpty ? []
      : r.path === 'src' ? [{ name: 'deep.tsx', path: 'src/deep.tsx', directory: false }] : entries };
    if (r.action === 'reference') return { path: '\\\\?\\D:\\fixture\\local-files\\' + r.path };
    if (r.action === 'prepare') return { fingerprint: 'before' };
    if (r.action === 'createFile' || r.action === 'createFolder') entries.push({ name: r.target, path: r.target, directory: r.action === 'createFolder' });
    if (r.action === 'delete') { entries.splice(entries.findIndex(item => item.path === r.path), 1); return { recoveryPath: 'D:/fixture/.codeghost-file-trash/recovered' }; }
    if (r.action === 'read') return { path: r.path, kind: 'text', content: 'const preview = true;\n' };
    return {};
  };
  window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
}
function ideFixture() {
  const f = window.__fixture, original = window.codeghostPost;
  f.snapshot.panels = [{ id: 'tab-one', label: '工作台', selected: true, closeable: false }];
  f.snapshot.conversations = [{ id: 'c1', label: '历史分析', sessionId: 'history-one', selected: true }, { id: 'c2', label: '草稿任务', sessionId: '', selected: false }];
  f.configuration.promptEnhancement = { template: '目标：{{prompt}}' };
  const emit = () => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) }));
  window.codeghostPost = message => {
    const reply = (data, error = '') => f.events([{ type: 'reply', id: message.id, data, error }]);
    if (message.type === 'panelAction' && message.action === 'duplicate') {
      f.calls.push(message); const source = f.snapshot.panels.find(item => item.id === message.panelId);
      f.snapshot.panels.push({ ...source, id: 'tab-copy', label: source.label + ' 副本', selected: false, closeable: true });
      f.snapshot.panels[0].closeable = true; reply({}); emit(); return;
    }
    if (message.type === 'closePanel') {
      f.calls.push(message); f.snapshot.panels = f.snapshot.panels.filter(item => item.id !== message.panelId); emit(); return;
    }
    if (message.type === 'inspect' && message.operation === 'configuration' && message.payload?.action === 'savePromptEnhancement') {
      f.calls.push(message); const p = message.payload;
      if (p.expectedTemplate !== f.configuration.promptEnhancement.template) reply(null, '模板已在另一端修改');
      else { f.configuration.promptEnhancement = p.promptEnhancement; reply(f.configuration); } return;
    }
    if (message.type === 'inspect' && message.operation === 'workspace' && message.payload?.action === 'sessionInfo') {
      f.calls.push(message); reply({ revision: 'current' }); return;
    }
    if (message.type === 'conversationAction') {
      f.calls.push(message); const item = f.snapshot.conversations.find(item => item.id === message.conversationId);
      if (f.failConversation) { f.failConversation = false; reply(null, '合成会话冲突'); return; }
      if (message.action === 'rename' && item) item.label = message.targetId;
      if (message.action === 'close') f.snapshot.conversations = f.snapshot.conversations.filter(candidate => candidate !== item);
      if (message.action === 'duplicate') f.snapshot.conversations.push({ ...item, id: 'copied', label: item.label + ' 副本' });
      reply({}); emit(); return;
    }
    if (message.type === 'newConversation') { f.calls.push(message); f.snapshot.conversations.push({ id: 'new', label: '新对话', sessionId: '', selected: false }); emit(); return; }
    original(message);
  };
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost'); const ide = url.pathname.startsWith('/ide');
    const key = url.pathname === '/' ? [...assets.keys()].find(key => key.endsWith('.html')) : url.pathname.slice(1);
    const value = ide ? await readFile(path.join(out, 'ide', url.pathname === '/ide/' ? 'index.html' : url.pathname.slice(5)))
      : assets.get(key) ?? await readFile(path.join(app, 'public', key));
    res.setHeader('Content-Type', key.endsWith('.js') ? 'application/javascript' : key.endsWith('.css') ? 'text/css'
      : key.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8'); res.end(value || '');
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browserServer = await chromium.launchServer({ channel: 'chrome', headless: true });
const browser = await chromium.connect(browserServer.wsEndpoint());
const report = { checks: [], errors: [], navigation: [], status: 'running', scope: '真实双端React/Chrome，合成IPC；不等同原生IDE或真实模型' };
const coverage = [];
async function navigate(page, url) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = Date.now();
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      report.navigation.push({ attempt, elapsedMs: Date.now() - started, passed: true }); return; }
    catch (error) { report.navigation.push({ attempt, elapsedMs: Date.now() - started, passed: false, error: error.message });
      if (attempt === 2) throw error; await page.goto('about:blank'); }
  }
}
try {
  const pc = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  await pc.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await pc.addInitScript({ content: '(' + interactionBackendFixture.toString() + ')();' + pcBase + ';supplement();(' + pcFixture.toString() + ')();' });
  const page = await pc.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage({ resetOnNavigation: false }); await navigate(page, origin);
  console.log('PC页面已加载');
  const input = page.locator('#chatInput'); await input.waitFor();
  await page.evaluate(() => window.__workbenchPC.set({ sidebarCollapsed: false }));
  const nav = page.locator('.cg-workspace-navigation .cg-navigation-item'); await nav.first().waitFor();
  assert.equal(await nav.count(), 2);
  const styles = await nav.evaluateAll(nodes => nodes.map(node => { const s = getComputedStyle(node); return [s.backgroundColor, s.padding, s.borderWidth, node.getBoundingClientRect().height]; }));
  assert.deepEqual(styles[0], styles[1]); report.checks.push('PC新建与自动化同款无底板导航');
  assert.equal(await page.getByRole('tab', { name: '变更审查', exact: true }).count(), 0);
  const review = page.locator('#right-changes-view');
  await review.locator('.task-change-file summary').first().click();
  await review.locator('.task-diff-row.add').waitFor();
  assert.equal(await review.getByRole('button', { name: '接受全部更改', exact: true }).isDisabled(), true);
  report.checks.push('默认任务审查内联红绿Diff，部分比较拒绝批量操作');
  await page.evaluate(() => { window.__interactionBackend.singleFile = true; });
  await review.getByRole('button', { name: '刷新任务文件差异', exact: true }).click();
  for (const [label, confirm] of [['接受全部更改', '确认保留'], ['撤销全部更改', '确认撤销']]) {
    await review.getByRole('button', { name: label, exact: true }).click();
    await review.getByRole('button', { name: confirm, exact: true }).click();
    await review.getByRole('status').filter({ hasText: /已保留|已撤销/ }).waitFor();
  }
  report.checks.push('当前任务接受/撤销均需确认并提交准确检查点');
  assert.equal(await page.getByRole('tab', { name: 'Git 历史', exact: true }).count(), 0);
  await page.getByRole('tab', { name: '工作区文件', exact: true }).click(); await page.getByRole('button', { name: '浏览当前项目', exact: true }).click();
  await page.getByRole('button', { name: 'demo.ts', exact: true }).waitFor();
  assert.equal(await page.locator('.cg-file-root').innerText(), 'D:\\fixture\\local-files');
  const tree = page.getByRole('tree');
  assert.equal(await tree.locator('[data-file-type=typescript]').count(), 1);
  await tree.getByRole('button', { name: 'src', exact: true }).click(); await tree.getByRole('button', { name: 'deep.tsx', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__interactionBackend.polishCalls.filter(call => call.action === 'list' && call.path === 'src').length), 1);
  await tree.getByRole('button', { name: 'src', exact: true }).click(); assert.equal(await tree.getByRole('button', { name: 'deep.tsx', exact: true }).count(), 0);
  report.checks.push('文件类型图标、设备前缀展示与目录懒加载');
  await input.fill('原有草稿'); await tree.getByRole('button', { name: 'demo.ts', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '引用路径到对话输入', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#chatInput').value.includes('demo.ts'));
  assert.ok((await input.inputValue()).startsWith('原有草稿')); report.checks.push('右键路径引用保留草稿且未自动发送');
  await tree.getByRole('button', { name: 'demo.ts', exact: true }).click({ button: 'right' }); await page.getByRole('menuitem', { name: '新建文件', exact: true }).click();
  await page.getByLabel('相对所选根目录的目标路径').fill('new.ts'); await page.getByRole('button', { name: '确认操作', exact: true }).click(); await tree.getByRole('button', { name: 'new.ts', exact: true }).waitFor();
  await tree.getByRole('button', { name: 'new.ts', exact: true }).click({ button: 'right' }); await page.getByRole('menuitem', { name: '删除到恢复区', exact: true }).click();
  await page.getByRole('button', { name: '确认删除', exact: true }).click(); await page.getByRole('status').filter({ hasText: '已移至恢复区' }).waitFor();
  report.checks.push('右键创建与确认删除真实请求闭环');
  for (const [label, action] of [['重命名', 'rename'], ['复制到…', 'copy'], ['移动到…', 'move']]) {
    await tree.getByRole('button', { name: 'demo.ts', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    await page.getByLabel('相对所选根目录的目标路径').fill(action + '.ts'); await page.getByRole('button', { name: '确认操作', exact: true }).click();
    await page.waitForFunction(action => window.__interactionBackend.polishCalls.some(call => call.action === action && call.fingerprint === 'before'), action);
    await page.getByRole('status').filter({ hasText: '文件操作已完成' }).waitFor();
  }
  await tree.getByRole('button', { name: 'demo.ts', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制完整路径', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '路径已复制' }).waitFor();
  assert.ok((await page.evaluate(() => navigator.clipboard.readText())).endsWith('demo.ts'));
  await tree.getByRole('button', { name: 'demo.ts', exact: true }).click(); await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  report.checks.push('文件右键改名/复制/移动带指纹，路径剪贴板与全屏预览');
  await tree.getByRole('button', { name: '预览 demo.ts', exact: true }).click(); await page.getByRole('dialog').waitFor(); await page.keyboard.press('Escape');
  await tree.getByRole('button', { name: '引用路径 demo.ts', exact: true }).click();
  await page.getByRole('button', { name: '刷新文件列表', exact: true }).click();
  await tree.getByRole('button', { name: 'demo.ts', exact: true }).click({ button: 'right' });
  await page.keyboard.press('End'); await page.keyboard.press('Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp');
  await page.evaluate(() => { window.__interactionBackend.failFileAction = true; });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click(); await page.getByRole('alert').filter({ hasText: '合成过期文件拒绝' }).waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '关闭目录', exact: true }).click(); await page.getByRole('button', { name: '选择目录', exact: true }).click();
  await tree.getByRole('button', { name: 'demo.ts', exact: true }).waitFor();
  await page.evaluate(() => window.__workbenchPC.set({ reviewCollapsed: true }));
  await page.evaluate(() => window.__workbenchPC.set({ reviewCollapsed: false }));
  report.checks.push('文件行快捷动作、键盘菜单、过期错误与目录关闭重开');
  await page.evaluate(() => { window.__interactionBackend.fileOmitted = true; window.__interactionBackend.fileEmpty = true; });
  await page.getByRole('button', { name: '刷新文件列表', exact: true }).click();
  await tree.getByText('此目录没有可显示的文件', { exact: true }).waitFor();
  await page.getByText('目录较大，仅展示部分文件；请展开子目录浏览。', { exact: true }).waitFor();
  await page.evaluate(() => { window.__interactionBackend.fileOmitted = false; window.__interactionBackend.fileEmpty = false; window.__interactionBackend.failFileAction = 'string'; });
  await page.getByRole('button', { name: '刷新文件列表', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '合成字符串文件错误' }).waitFor();
  await page.getByRole('button', { name: '刷新文件列表', exact: true }).click();
  await page.locator('.cg-file-root').click({ button: 'right' }); await page.getByRole('menuitem', { name: '新建文件夹', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click(); await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('codeghost:local-file-reference', { detail: { sessionId: 'other-session', path: 'D:/fixture/never-sent' } })));
  assert.ok(!(await input.inputValue()).includes('never-sent')); report.checks.push('空目录/省略说明/非Error失败/根目录菜单和跨会话引用保护');
  await page.getByRole('tab', { name: '工作区文件', exact: true }).click();
  await input.fill('修复任务'); await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.locator('.cg-prompt-enhancer summary').click(); await page.getByLabel('提示词增强模板').fill('自定义目标：{{prompt}}');
  await page.getByRole('button', { name: '保存模板', exact: true }).click(); await page.getByText('模板已保存，双端共用', { exact: true }).waitFor();
  await page.getByRole('button', { name: '采用增强', exact: true }).click(); assert.equal(await input.inputValue(), '自定义目标：修复任务');
  report.checks.push('PC自定义模板保存与预览采用');
  await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.locator('.cg-prompt-enhancer textarea[aria-label="增强后的提示词"]').waitFor();
  await page.evaluate(() => { const input = document.querySelector('#chatInput'); const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '预览期间的新输入'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByRole('button', { name: '采用增强', exact: true }).click();
  await page.getByText('输入已在其他位置修改，请关闭后重新增强，原输入已保留。', { exact: true }).waitFor();
  await page.keyboard.press('Escape'); assert.equal(await input.inputValue(), '预览期间的新输入');
  report.checks.push('预览期间改写草稿时拒绝旧增强结果覆盖');
  await page.getByRole('button', { name: /^执行方式：/ }).click();
  await page.getByRole('menuitemradio', { name: /先给我看方案/ }).click();
  await page.getByRole('button', { name: /^执行方式：/ }).click(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('End');
  await page.getByRole('menuitemradio', { name: /边做边问我/ }).click();
  await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.locator('.cg-prompt-enhancer summary').click();
  await page.getByLabel('提示词增强模板').fill('缺少占位符'); await page.getByRole('button', { name: '预览模板效果', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '模板须包含' }).waitFor();
  await page.getByRole('button', { name: '恢复默认模板', exact: true }).click(); await page.getByRole('button', { name: '预览模板效果', exact: true }).click();
  await page.getByRole('button', { name: '采用增强', exact: true }).click();
  await page.getByRole('button', { name: '增强提示词', exact: true }).click(); await page.getByRole('button', { name: '撤销增强', exact: true }).click();
  assert.equal(await input.inputValue(), '预览期间的新输入'); report.checks.push('PC执行选择、模板校验与增强撤销');
  await page.screenshot({ path: path.join(out, 'pc-dark.png') });
  coverage.push(...await page.coverage.stopJSCoverage()); await pc.close();
  console.log('PC页面专项通过');
  const ide = await browser.newContext({ viewport: { width: 440, height: 900 }, reducedMotion: 'reduce' });
  await ide.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await ide.addInitScript({ content: ideBase + ';backend();(' + ideFixture.toString() + ')();' });
  const view = await ide.newPage(); view.setDefaultTimeout(10000); view.on('pageerror', error => report.errors.push(error.message));
  await view.coverage.startJSCoverage({ resetOnNavigation: false }); await navigate(view, origin + '/ide/');
  console.log('IDE页面已加载');
  await view.getByRole('textbox', { name: '任务输入框' }).waitFor();
  assert.equal(await view.locator('.ide-header [role=toolbar] button').count(), 5);
  assert.equal(await view.locator('.ide-conversation-bar button:not([role=tab])').count(), 0);
  report.checks.push('插件工具栏恰好五个入口，二级会话无重复按钮');
  await view.getByRole('tab', { name: '工作台', exact: true }).click({ button: 'right' });
  assert.equal(await view.getByRole('menuitem', { name: '关闭标签页', exact: true }).count(), 0);
  await view.getByRole('menuitem', { name: '重命名标签页', exact: true }).click();
  await view.getByLabel('标签页名称').fill('一级标签'); await view.getByRole('menuitem', { name: '确定重命名', exact: true }).click();
  await view.getByRole('tab', { name: '一级标签', exact: true }).click({ button: 'right' });
  await view.getByRole('menuitem', { name: '复制标签页', exact: true }).click();
  await view.getByRole('tab', { name: '一级标签 副本', exact: true }).click({ button: 'right' });
  await view.getByRole('menuitem', { name: '关闭标签页', exact: true }).click();
  await view.waitForFunction(() => window.__fixture.snapshot.panels.length === 1);
  report.checks.push('一级标签右键改名/复制/关闭，最后一个无关闭项');
  await view.getByRole('tab', { name: '一级标签', exact: true }).click({ button: 'right' });
  await view.getByRole('menuitem', { name: '复制标签页', exact: true }).click();
  const copiedTab = view.getByRole('tab', { name: '一级标签 副本', exact: true });
  await copiedTab.click({ button: 'right' }); await view.getByRole('menuitem', { name: '标签左移', exact: true }).click();
  await copiedTab.click({ button: 'right' }); await view.getByRole('menuitem', { name: '标签右移', exact: true }).click();
  await copiedTab.dragTo(view.getByRole('tab', { name: '一级标签', exact: true }));
  await copiedTab.focus(); await view.keyboard.press('Home'); await view.keyboard.press('End'); await view.keyboard.press('ArrowLeft'); await view.keyboard.press('ArrowRight');
  await copiedTab.click({ button: 'right' }); await view.getByRole('menuitem', { name: '恢复关闭的标签', exact: true }).click();
  await view.getByRole('tab', { name: '草稿任务', exact: true }).click({ button: 'right' }); await view.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await view.getByLabel('会话名称').fill('右键重命名'); await view.getByRole('menuitem', { name: '确定重命名', exact: true }).click();
  await view.getByRole('tab', { name: '右键重命名', exact: true }).waitFor();
  await view.getByRole('tab', { name: '右键重命名', exact: true }).click({ button: 'right' }); await view.getByRole('menuitem', { name: '复制会话', exact: true }).click();
  await view.getByRole('tab', { name: '右键重命名 副本', exact: true }).waitFor(); report.checks.push('二级会话右键重命名/复制绑定被点击项');
  const duplicateConversation = view.getByRole('tab', { name: '右键重命名 副本', exact: true });
  await duplicateConversation.dragTo(view.getByRole('tab', { name: '历史分析', exact: true }));
  await duplicateConversation.click({ button: 'right' }); await view.getByRole('menuitem', { name: '关闭会话窗口', exact: true }).click();
  await view.getByRole('tab', { name: '历史分析', exact: true }).click({ button: 'right' }); await view.getByRole('menuitem', { name: '恢复关闭的会话', exact: true }).click();
  await view.getByRole('tab', { name: '历史分析', exact: true }).click({ button: 'right' }); await view.getByRole('menuitem', { name: '删除共享对话', exact: true }).click();
  await view.getByRole('button', { name: '新建会话', exact: true }).click();
  report.checks.push('标签与会话移动/关闭/恢复/删除入口无重复，新增会话独立');
  await view.getByRole('tab', { name: '一级标签', exact: true }).click({ button: 'right' });
  await view.evaluate(() => { window.__fixture.failPanelAction = true; });
  await view.getByRole('menuitem', { name: '恢复关闭的标签', exact: true }).click();
  await view.getByText('窗口操作暂不可用', { exact: true }).waitFor(); await view.keyboard.press('Escape');
  await view.getByRole('tab', { name: '右键重命名', exact: true }).click({ button: 'right' });
  await view.evaluate(() => { window.__fixture.failConversation = true; });
  await view.getByRole('menuitem', { name: '关闭会话窗口', exact: true }).click();
  await view.getByText('合成会话冲突', { exact: true }).waitFor(); await view.keyboard.press('Escape');
  await view.getByRole('button', { name: /^执行方式：/ }).click();
  assert.equal(await view.getByRole('menuitemradio', { name: /放手去做/ }).isDisabled(), true);
  await view.getByRole('menuitemradio', { name: /先给我看方案/ }).click(); report.checks.push('共用执行菜单不扩大旧插件权限');
  await view.getByRole('button', { name: /^执行方式：/ }).click(); await view.locator('.cg-execution-menu summary').click();
  await view.getByRole('menuitemradio', { name: /^只读 / }).click();
  await view.getByRole('button', { name: /^执行方式：/ }).click(); await view.keyboard.press('Home'); await view.keyboard.press('ArrowUp');
  await view.getByRole('menuitemradio', { name: /先给我看方案/ }).click();
  const ideInput = view.getByRole('textbox', { name: '任务输入框' }); await ideInput.fill('插件任务');
  await view.getByRole('button', { name: '增强提示词', exact: true }).click(); await view.locator('.cg-prompt-enhancer summary').click();
  await view.getByLabel('提示词增强模板').fill('插件模板：{{prompt}}'); await view.getByRole('button', { name: '保存模板', exact: true }).click();
  await view.getByText('模板已保存，双端共用', { exact: true }).waitFor(); await view.getByRole('button', { name: '采用增强', exact: true }).click();
  assert.equal(await ideInput.inputValue(), '插件模板：插件任务'); report.checks.push('插件通过共享配置协议保存模板并采用');
  await view.getByRole('button', { name: '增强提示词', exact: true }).click(); await view.locator('.cg-prompt-enhancer summary').click();
  await view.getByLabel('提示词增强模板').fill('待保存模板：{{prompt}}');
  await view.evaluate(() => { window.__fixture.configuration.promptEnhancement.template = '另一端：{{prompt}}'; });
  await view.getByRole('button', { name: '保存模板', exact: true }).click();
  await view.getByText('模板已在另一端修改', { exact: true }).waitFor(); await view.getByRole('button', { name: '保留原文', exact: true }).click();
  await view.evaluate(() => { window.__fixture.failConfiguration = true; });
  await view.getByRole('button', { name: '增强提示词', exact: true }).click(); await view.locator('.cg-prompt-enhancer [role=status]').waitFor();
  await view.keyboard.press('Escape'); await view.evaluate(() => { window.__fixture.failConfiguration = false; });
  assert.equal(await ideInput.inputValue(), '插件模板：插件任务'); report.checks.push('插件模板加载失败和跨端冲突均保留原输入');
  await view.screenshot({ path: path.join(out, 'ide-dark-440.png') });
  await view.setViewportSize({ width: 340, height: 800 });
  assert.ok(await view.locator('.cg-composer-toolbar').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await view.screenshot({ path: path.join(out, 'ide-dark-340.png') });
  coverage.push(...await view.coverage.stopJSCoverage()); await ide.close();
  assert.deepEqual(report.errors, []); report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failure = error.stack; console.error(error.stack); }
finally {
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); await writeFile(path.join(out, 'coverage.json'), JSON.stringify(coverage));
  const ownedBrowser = browserServer.process();
  const timeout = new Promise(resolve => { const timer = setTimeout(resolve, 5000); timer.unref(); });
  await Promise.race([browser.close().catch(() => undefined), timeout]);
  if (ownedBrowser.exitCode === null) {
    // 只回收本脚本持有的Chrome子进程，避免浏览器关闭回执挂起拖住已完成的验收。
    try { execFileSync('taskkill.exe', ['/PID', String(ownedBrowser.pid), '/T', '/F'], { timeout: 10000, windowsHide: true, stdio: 'pipe' }); }
    catch (error) { if (error.status !== 128) report.cleanupWarning = String(error.message); }
  }
  server.closeAllConnections(); server.close();
  await writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exit(report.status === 'passed' ? 0 : 1);
