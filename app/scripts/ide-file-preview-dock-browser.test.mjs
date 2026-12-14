import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_IDE_PREVIEW_EVIDENCE || '../.dgb-local/file-preview-dock-20261208/ide');
await mkdir(output, { recursive: true });
const web = path.join(output, 'web');
await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample')).trim();

function previewFixture() {
  const fixture = window.__fixture;
  const original = window.codeghostPost;
  fixture.holdConfiguration = false; fixture.heldConfiguration = false;
  fixture.releaseConfiguration = () => {};
  fixture.holdSend = false; fixture.heldSend = false; fixture.releaseSend = () => {};
  fixture.snapshot.sessionId = 'preview-session';
  fixture.snapshot.nativeTabs = true;
  const difference = { path: 'sample.ts', status: 'modified', before: 'const old = 1;\n', after: 'const next = 2;\n',
    additions: 1, deletions: 1, truncated: false, reason: null };
  const history = { sessionId: 'preview-session', title: '并排文件验证', revision: 'preview-history', totalMessages: 2,
    before: null, messages: [{ role: 'user', sourceIndex: 0, text: '请修改示例' },
      { role: 'assistant', sourceIndex: 1, text: '已完成示例修改。\n\n' + '保留可以继续阅读的对话。\n\n'.repeat(30),
        checkpointRunId: 'preview-run' }] };
  window.codeghostPost = message => {
    if (message.type === 'permission') {
      fixture.calls.push(message); fixture.snapshot.permission = message.value; fixture.snapshot.interactionMode = 'execute';
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) })); return;
    }
    if (fixture.holdConfiguration && message.type === 'inspect' && message.operation === 'configuration') {
      fixture.heldConfiguration = true;
      fixture.releaseConfiguration = () => { fixture.holdConfiguration = false; fixture.heldConfiguration = false; original(message); };
      return;
    }
    if (fixture.holdSend && message.type === 'send') {
      fixture.heldSend = true;
      fixture.releaseSend = () => { fixture.holdSend = false; fixture.heldSend = false; original(message); };
      return;
    }
    if (message.type === 'messageClipboard' && message.operation === 'copy') {
      fixture.copied = message.text;
      fixture.events([{ type: 'reply', id: message.id, data: {} }]); return;
    }
    if (['interactionMode', 'accessScope', 'computerTarget'].includes(message.type)) {
      fixture.calls.push(message);
      if (message.type === 'computerTarget') fixture.snapshot.computerTarget = message.target;
      else fixture.snapshot[message.type] = message.value;
      if (message.type === 'accessScope' && message.value === 'project') fixture.snapshot.computerTarget = undefined;
      window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(fixture.snapshot) }));
      fixture.events([{ type: 'reply', id: message.id, data: {} }]);
      return;
    }
    if (message.type === 'ready') {
      original(message);
      setTimeout(() => fixture.events([{ type: 'history', data: history }]), 50);
      return;
    }
    const action = message.type === 'inspect' && message.operation === 'workspace' && message.payload?.action;
    const reply = data => fixture.events([{ type: 'reply', id: message.id, data }]);
    if (action === 'computerWindows') { reply({ supported: true, platform: 'windows', windows: [{ id: 'isolated-window', title: '独立测试窗口', processId: 1 }] }); return; }
    if (action === 'changes') {
      reply({ report: { runId: 'preview-run', files: [{ ...difference, before: undefined, after: undefined }, { ...difference, path: 'second.ts', before: undefined, after: undefined }],
        recordedFiles: 2, comparedFiles: 2, unchangedFiles: 0, additions: 2, deletions: 2, countsExact: true,
        truncated: false, baselineStatus: 'available', reviewTargets: [] } });
      return;
    }
    if (action === 'diff') { reply({ file: { ...difference, path: message.payload.path } }); return; }
    if (action === 'filePage') {
      fixture.calls.push(message);
      const text = message.payload.side === 'before' ? '// 修改前文件\nconst old = 1;\n' : '// 当前文件\n' + 'const value = 2;\n'.repeat(240);
      reply({ page: { text, offset: 0, totalBytes: new TextEncoder().encode(text).length,
        next: null, revision: 'a'.repeat(64) } });
      return;
    }
    original(message);
  };
}

const server = createServer(async (_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(await readFile(path.join(web, 'index.html')));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { status: 'partial', checks: [], errors: [], external: [],
  scope: '生产IDE工作台及共享预览的真实Chrome交互；合成宿主回执，无用户项目、IDE进程或模型调用' };
let browser, page;
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE
    || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' });
  await page.addInitScript({ content: '(' + backend + ')();(' + previewFixture.toString() + ')();' });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage();
  await page.goto(origin);
  await page.locator('.cg-result-review > summary').click();
  await page.getByRole('button', { name: 'sample.ts', exact: true }).click();
  await page.getByRole('region', { name: 'sample.ts 的代码差异', exact: true }).waitFor();
  const preview = page.getByRole('region', { name: '文件预览', exact: true });
  const input = page.getByRole('textbox', { name: '任务输入框', exact: true });
  await input.fill('一边查看文件，一边继续补充需求');
  assert.equal(await preview.count(), 1);
  assert.equal(await page.locator('[aria-modal="true"]').count(), 0);
  report.checks.push('真实IDE工作台展开代码差异时仍能输入，保持非模态布局');
  await preview.getByRole('button', { name: '下一个文件', exact: true }).click();
  await preview.getByRole('region', { name: 'second.ts 的代码差异', exact: true }).waitFor();
  assert.equal(await preview.getByRole('button', { name: '下一个文件', exact: true }).isDisabled(), true);
  await preview.getByRole('button', { name: '上一个文件', exact: true }).click();
  await preview.getByRole('navigation').getByRole('button', { name: 'second.ts', exact: true }).click();
  await preview.getByRole('tab', { name: 'sample.ts', exact: true }).click();
  await preview.getByRole('region', { name: 'sample.ts 的代码差异', exact: true }).waitFor();
  assert.equal(await input.inputValue(), '一边查看文件，一边继续补充需求');
  await preview.getByRole('button', { name: '关闭标签 second.ts', exact: true }).click();
  assert.equal(await preview.getByRole('tab', { name: 'second.ts', exact: true }).count(), 0);
  await page.getByRole('button', { name: '在编辑器中打开', exact: true }).click();
  await preview.getByText('已交给本机编辑器', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'openFile').at(-1).path), 'sample.ts');
  await page.getByRole('button', { name: '复制代码', exact: true }).click();
  await preview.getByText('已复制当前差异中的代码', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__fixture.copied), 'const old = 1;\nconst next = 2;');
  await preview.getByRole('button', { name: '收起预览文件列表', exact: true }).click();
  assert.equal(await preview.getByRole('complementary', { name: '预览文件列表', exact: true }).count(), 0);
  await preview.getByRole('button', { name: '展开预览文件列表', exact: true }).click();
  report.checks.push('IDE预览内切换下一文件和已打开标签，不关闭预览、不丢草稿');
  await page.getByRole('button', { name: '当前文件', exact: true }).click();
  const code = page.getByRole('region', { name: '文件内容（本页行号）', exact: true });
  const rect = await code.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 60); await page.mouse.wheel(0, 450);
  await page.waitForFunction(() => document.querySelector('.cg-code-view').scrollTop > 100);
  assert.equal(await input.inputValue(), '一边查看文件，一边继续补充需求');
  report.checks.push('文件正文通过IDE分页传输，真实滚轮独立滚动且草稿保留');
  await code.evaluate(el => {
    const source = el.querySelector('.cg-code-source code');
    const range = document.createRange(); range.selectNodeContents(source);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await page.getByRole('button', { name: '引用所选代码', exact: true }).click();
  assert.match(await input.inputValue(), /D:\/fixture\/project\/sample\.ts/);
  assert.match(await input.inputValue(), /const value = 2;/);
  assert.match(await input.inputValue(), /第 1 页 · 本页行 1–/);
  await input.fill('一边查看文件，一边继续补充需求');
  report.checks.push('IDE预览选区携带原文和文件来源追加草稿，不触发send');
  await page.getByRole('button', { name: '修改前文件', exact: true }).click();
  await code.getByText('old', { exact: false }).first().waitFor();
  const partial = await code.evaluate(el => {
    const source = el.querySelector('.cg-code-source code');
    const span = source.querySelector('span') || source;
    const range = document.createRange(); range.selectNodeContents(span);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    return range.toString();
  });
  await page.getByRole('button', { name: '引用所选代码', exact: true }).click();
  assert.match(await input.inputValue(), /修改前文件 · 第 1 页/);
  assert.ok((await input.inputValue()).includes('\n' + partial + '\n'));
  await input.fill('一边查看文件，一边继续补充需求');
  await page.getByRole('button', { name: '差异', exact: true }).click();
  const difference = page.getByRole('region', { name: 'sample.ts 的代码差异', exact: true });
  await difference.waitFor();
  await difference.evaluate(el => {
    const before = el.querySelector('.task-diff-row.del code');
    const after = el.querySelector('.task-diff-row.add code'); const range = document.createRange();
    range.setStart(before.firstChild, 6); range.setEnd(after.firstChild, after.textContent.length);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await page.getByRole('button', { name: '引用所选代码', exact: true }).click();
  const diffDraft = await input.inputValue();
  assert.match(diffDraft, /差异选区/); assert.ok(diffDraft.includes('\nold = 1;\nconst next = 2;\n'));
  assert.ok(!diffDraft.includes('本页行') && !diffDraft.includes('−') && !diffDraft.includes('+const'));
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length), 0);
  report.checks.push('修改前单个高亮片段和跨行差异选区均精确保留代码，排除差异符号与行号');
  await page.getByRole('button', { name: '当前文件', exact: true }).click(); await code.waitFor();
  for (const width of [1100, 420]) {
    await page.setViewportSize({ width, height: 900 });
    const geometry = await page.evaluate(() => {
      const rect = selector => {
        const value = document.querySelector(selector).getBoundingClientRect();
        return { x: value.x, y: value.y, right: value.right, bottom: value.bottom, height: value.height };
      };
      const body = document.querySelector('.cg-file-dialog-body');
      return { chat: rect('.ide-workbench'), file: rect('.cg-file-dialog'), code: rect('.cg-code-view'),
        outerScroll: body.scrollHeight - body.clientHeight, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.ok(!geometry.overflow && geometry.chat.bottom <= 901 && geometry.file.bottom <= 901);
    assert.ok(geometry.chat.height >= 150 && geometry.file.height >= 180);
    assert.ok(geometry.outerScroll <= 1 && geometry.code.bottom <= geometry.file.bottom + 1);
    assert.ok(width > 760 ? geometry.chat.right <= geometry.file.x + 1 : geometry.file.right <= width + 1 && geometry.file.x >= 0);
    await page.screenshot({ path: path.join(output, `ide-preview-${width}.png`) });
  }
  await page.getByRole('button', { name: '专注文件', exact: true }).click();
  assert.equal(await input.isVisible(), false);
  await page.getByRole('button', { name: '恢复文件与对话并排', exact: true }).click();
  await input.fill('关闭预览后仍保留的草稿');
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  assert.equal(await preview.count(), 0);
  assert.equal(await input.inputValue(), '关闭预览后仍保留的草稿');
  report.checks.push('IDE工具窗口宽窄布局、专注切换与关闭均保留对话草稿');
  await page.setViewportSize({ width: 1100, height: 900 });
  assert.equal(await page.getByRole('group', { name: '任务模式', exact: true }).count(), 0);
  await page.evaluate(() => { window.__fixture.snapshot.interactionMode = 'chat'; window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  await page.waitForFunction(() => !document.querySelector('[aria-label="资源访问范围"]'));
  assert.equal(await input.inputValue(), '关闭预览后仍保留的草稿');
  await page.getByRole('button', { name: '执行方式：仅预览', exact: true }).click();
  await page.getByRole('menuitemradio').filter({ hasText: '智能审批' }).click();
  assert.equal(await page.getByRole('combobox', { name: '资源访问范围', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '电脑操作…', exact: true }).count(), 0);
  assert.equal(await page.locator('.cg-composer-toolbar .interaction-mode-switch').count(), 0);
  await page.getByRole('button', { name: '打开斜杠命令', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => { window.__fixture.snapshot.running = true; window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  await page.waitForFunction(() => document.querySelector('button[aria-label="执行方式：智能审批"]')?.disabled);
  assert.equal(await page.getByRole('button', { name: '执行方式：智能审批', exact: true }).isDisabled(), true);
  await page.evaluate(() => { window.__fixture.snapshot.running = false; window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(window.__fixture.snapshot) })); });
  report.checks.push('单一执行方式菜单保留草稿，底栏移除双模式、范围与窗口选择，运行期间禁止切换');
  const beforeSends = await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length);
  await input.fill('点击时的原始需求');
  await page.evaluate(() => { window.__fixture.holdConfiguration = true; });
  await input.press('Enter');
  await page.waitForFunction(() => window.__fixture.heldConfiguration);
  assert.equal(await input.getAttribute('readonly'), '');
  await page.evaluate(() => window.__fixture.events([{ type: 'draftRestored', text: '等待期间写入的新需求' }]));
  await page.evaluate(() => window.__fixture.releaseConfiguration());
  await page.getByText('等待期间输入已修改，本次未发送，请确认后重试', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), '等待期间写入的新需求');
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length), beforeSends);
  await page.evaluate(() => { window.__fixture.holdConfiguration = true; });
  await input.press('Enter');
  await page.waitForFunction(() => window.__fixture.heldConfiguration);
  await page.evaluate(() => {
    const snapshot = window.__fixture.snapshot;
    snapshot.workspace = 'D:/fixture/other';
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(snapshot) }));
    snapshot.workspace = 'D:/fixture/project';
    window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(snapshot) }));
    window.__fixture.releaseConfiguration();
  });
  await page.getByText('会话、项目或任务上下文已变化，本次未发送，输入已保留', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').length), beforeSends);
  await page.evaluate(() => { window.__fixture.holdSend = true; });
  await input.press('Enter');
  await page.waitForFunction(() => window.__fixture.heldSend);
  await page.evaluate(() => window.__fixture.events([{ type: 'draftRestored', text: '受理前又写的新草稿' }]));
  await page.evaluate(() => window.__fixture.releaseSend());
  await page.getByRole('button', { name: '允许一次', exact: true }).waitFor();
  assert.equal(await input.inputValue(), '受理前又写的新草稿');
  const submitted = await page.evaluate(() => window.__fixture.calls.filter(item => item.type === 'send').at(-1));
  assert.equal(submitted.text, '等待期间写入的新需求');
  assert.equal(submitted.sessionId, 'preview-session');
  assert.equal(submitted.workspace, 'D:/fixture/project');
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
  await input.fill('原输入被准确受理');
  await input.press('Enter');
  await page.getByRole('button', { name: '允许一次', exact: true }).waitFor();
  assert.equal(await input.inputValue(), '');
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
  report.checks.push('发送等待期间宿主恢复新草稿、目录来回切换均阻断旧请求；恢复后精确发送且迟到受理不清空新草稿');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
  await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  report.status = 'passed';
} catch (error) {
  report.failure = error.stack; console.error(error); process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') });
} finally {
  await browser?.close(); server.closeAllConnections(); server.close();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
