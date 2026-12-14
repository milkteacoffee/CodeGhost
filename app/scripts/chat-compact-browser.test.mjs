import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.CODEGHOST_COMPACT_EVIDENCE || '../.dgb-local/composer-restore-20261206/browser');
await mkdir(output, { recursive: true });
const web = path.join(output, 'web');
await buildWebview(web, { sourcemap: true });
const source = await readFile(new URL('./ide-composer-browser.test.mjs', import.meta.url), 'utf8');
const backend = source.slice(source.indexOf('function backend()'), source.indexOf('\nconst sample')).trim();

function supplement() {
  const f = window.__fixture, old = window.codeghostPost;
  f.snapshot.conversations = [{ id: 'c1', label: '正在处理的对话', selected: true }, { id: 'c2', label: '另一个对话', selected: false }];
  f.snapshot.panels = [{ id: 'p1', label: '标签一', selected: true }, { id: 'p2', label: '标签二', selected: false, closeable: true }];
  f.configuration.providers[0].models[0].reasoning = { kind: 'effort', canDisable: false, levels: ['low', 'high', 'xhigh'] };
  f.configuration.promptEnhancement = { template: '请完成以下需求：\n{{prompt}}\n请验证结果。' };
  f.emit = () => window.dispatchEvent(new CustomEvent('codeghost', { detail: structuredClone(f.snapshot) }));
  window.codeghostPost = message => {
    if (message.type === 'inspect' && message.payload?.action === 'savePromptEnhancement') {
      f.configuration.promptEnhancement = message.payload.promptEnhancement;
      f.events([{ type: 'reply', id: message.id, data: f.configuration }]); return;
    }
    if (message.type === 'openSession') {
      f.calls.push(message); f.snapshot.sessionId = message.sessionId; f.snapshot.draft = '';
      f.emit(); f.events([{ type: 'clear' }, { type: 'history', data: { sessionId: message.sessionId,
        revision: 'history-revision', messages: [{ role: 'user', text: '历史原始提问', sourceIndex: 0 },
          { role: 'assistant', text: '历史完整回答', sourceIndex: 1 }], before: null, totalMessages: 2 } },
        { type: 'reply', id: message.id, data: {} }]); return;
    }
    old(message);
  };
}

const server = createServer(async (_, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(await readFile(path.join(web, 'index.html')));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const report = { status: 'running', checks: [], layouts: [], errors: [], external: [],
  scope: '实际React/Chrome/CSS与共享控件；宿主、模型和历史均为隔离合成夹具' };
let browser, page;
try {
  browser = await chromium.launch({ executablePath: process.env.CODEGHOST_BROWSER_EXECUTABLE || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 420, height: 920 }, reducedMotion: 'reduce' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  await context.addInitScript({ content: '(' + backend + ')();(' + supplement.toString() + ')();' });
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin);
  await page.getByRole('button', { name: '执行模型', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '思考强度', exact: true }).count(), 0);
  assert.equal(await page.locator('.cg-composer-context').count(), 0);
  assert.equal(await page.locator('.ide-project-path').innerText(), '@project');
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { window.__fixture.snapshot.settings.theme = theme; window.__fixture.emit(); }, theme);
    for (const width of [300, 360, 420, 500, 900]) {
      await page.setViewportSize({ width, height: 920 });
      const layout = await page.locator('.cg-composer-toolbar').evaluate(bar => {
        const bounds = bar.getBoundingClientRect();
        const controls = [...bar.querySelectorAll('button')].filter(button => button.offsetWidth > 0).map(button => {
          const r = button.getBoundingClientRect();
          return { label: button.getAttribute('aria-label'), x: r.x, right: r.right, y: r.y, width: r.width, height: r.height,
            display: getComputedStyle(button).display };
        });
        return { left: bounds.left, right: bounds.right, controls, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(layout.overflow, false, JSON.stringify({ width, theme, layout }));
      assert.equal(layout.controls[0].label, '更多输入操作');
      assert.match(layout.controls[1].label, /^执行方式：/);
      assert.deepEqual(layout.controls.slice(2).map(item => item.label), ['执行模型', '增强提示词', '上下文用量', '发送任务']);
      for (const [index, control] of layout.controls.entries()) {
        assert.ok(control.x >= layout.left - 1 && control.right <= layout.right + 1, JSON.stringify({ width, theme, layout }));
        assert.ok(control.height <= 30 && control.width >= 24, JSON.stringify({ width, theme, layout }));
        if (index) assert.ok(control.x >= layout.controls[index - 1].right - 1, JSON.stringify(layout));
      }
      assert.ok(['flex', 'inline-flex'].includes(layout.controls[1].display));
      assert.ok(Math.max(...layout.controls.map(item => item.y)) - Math.min(...layout.controls.map(item => item.y)) <= 2);
      report.layouts.push({ width, theme, ...layout });
      if (width === 420) await page.screenshot({ path: path.join(output, 'chat-' + theme + '.png') });
    }
  }
  report.checks.push('300–900px深浅主题无横向溢出、遮挡或执行模式纵向错位；统一执行工具顺序');
  await page.setViewportSize({ width: 420, height: 920 });
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  const reasoning = page.getByRole('group', { name: '当前模型思考设置', exact: true });
  assert.equal(await reasoning.getByText('关闭', { exact: true }).count(), 0);
  await reasoning.getByRole('button', { name: '超高思考', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.snapshot.reasoning === 'xhigh');
  await page.keyboard.press('Escape');
  assert.match(await page.getByRole('button', { name: '执行模型', exact: true }).innerText(), /超高/);
  await page.getByRole('button', { name: '上下文用量', exact: true }).click();
  await page.getByText('尚未引用文件，可用 @ 添加', { exact: true }).waitFor();
  await page.getByRole('button', { name: '添加文件或目录', exact: true }).click();
  await page.getByRole('button', { name: '移除引用 src/demo.ts', exact: true }).click();
  await page.getByText('尚未引用文件，可用 @ 添加', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).fill('保留我的任务草稿');
  await page.getByRole('button', { name: '增强提示词', exact: true }).click();
  await page.getByRole('textbox', { name: '增强后的提示词', exact: true }).filter({ visible: true }).waitFor();
  await page.getByRole('button', { name: '采用增强', exact: true }).click();
  const draft = await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue();
  assert.match(draft, /保留我的任务草稿/); assert.match(draft, /请验证结果/);
  report.checks.push('思考只暴露实际能力；上下文空状态与本地自定义模板增强可操作');
  await page.evaluate(() => window.__fixture.events([
    { type: 'turn', text: '独立统计验收' },
    { type: 'activity', stepId: 'cmd-1', tool: 'exec_command', preview: 'fixture' },
    { type: 'tool', stepId: 'cmd-1', tool: 'exec_command', success: true },
    { type: 'notice', kind: 'file-stats', files: 2, additions: 3, deletions: 1, exact: true },
  ]));
  assert.equal(await page.getByLabel('任务状态', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '查看过程', exact: true }).last().click();
  await page.getByLabel('任务状态', { exact: true }).waitFor();
  assert.equal(await page.locator('.ide-composer .ide-task-status').count(), 0);
  assert.equal(await page.locator('.ide-assistant .ide-task-status').count(), 1);
  assert.equal(await page.locator('.development-process-body').count(), 1);
  await page.getByRole('textbox', { name: '任务输入框', exact: true }).fill(draft);
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.getByRole('heading', { name: '历史会话', exact: true }).waitFor();
  assert.equal(await page.locator('.ide-composer').count(), 0);
  assert.equal(await page.getByLabel('任务状态', { exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, 'history.png') });
  await page.getByRole('button', { name: '关闭历史', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue(), draft);
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await page.getByRole('button', { name: /历史项目记录/ }).first().click();
  await page.getByText('历史完整回答', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('任务状态', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue(), '');
  report.checks.push('历史页无输入框和旧统计，返回草稿保留，续聊切换不会借用旧任务统计');
  const code = Array.from({ length: 25 }, (_, index) => `const item${index} = ${index};`).join('\n') + '\n';
  await page.evaluate(code => window.__fixture.events([{ type: 'turn', text: '展示长代码' },
    { type: 'result', success: true, durationMs: 47000, text: '# 完整结论\n\n正文说明\n\n```ts\n' + code + '```\n\n最终文字完整显示。' }]), code);
  const fold = page.locator('.ide-assistant .expandable-code').last();
  assert.equal(await fold.getAttribute('data-collapsed'), 'true');
  await fold.getByRole('button', { name: /展开全文（25行/ }).click();
  assert.equal(await fold.getAttribute('data-collapsed'), 'false');
  await page.getByRole('button', { name: '复制代码', exact: true }).last().click();
  await page.waitForFunction(code => window.__fixture.copied === code, code);
  await page.getByText('最终文字完整显示。', { exact: true }).waitFor();
  assert.match(await page.locator('.ide-message-actions').last().innerText(), /已工作 47.0s/);
  report.checks.push('仅长代码默认折叠，真实行字符计数、展开与完整复制，结论和真实耗时可见');
  await page.screenshot({ path: path.join(output, 'chat-result.png') });
  await page.getByRole('button', { name: '执行模型', exact: true }).click();
  await page.getByRole('button', { name: '默认思考', exact: true }).click();
  await page.waitForFunction(() => window.__fixture.snapshot.reasoning === '');
  const configure = async (capability, value = '') => {
    await page.evaluate(({ capability, value }) => {
      window.__fixture.configuration.providers[0].models[0].reasoning = capability;
      window.__fixture.snapshot.reasoning = value; window.__fixture.emit();
    }, { capability, value });
    await page.getByRole('button', { name: '刷新供应商', exact: true }).click();
  };
  await configure({ kind: 'toggle', canDisable: true, levels: [] });
  const thinking = page.getByRole('switch', { name: '思考开关', exact: true });
  await thinking.click(); await page.waitForFunction(() => window.__fixture.snapshot.reasoning === 'on');
  await thinking.click(); await page.waitForFunction(() => window.__fixture.snapshot.reasoning === 'off');
  await configure({ kind: 'effort', canDisable: true, levels: ['low', 'high'], defaultLevel: 'high' });
  await thinking.click(); await page.waitForFunction(() => window.__fixture.snapshot.reasoning === 'high');
  await thinking.click(); await thinking.click();
  await page.evaluate(() => { window.__fixture.snapshot.running = true; window.__fixture.emit(); });
  assert.equal(await thinking.isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '高思考', exact: true }).isDisabled(), true);
  await page.evaluate(() => { window.__fixture.snapshot.running = false; window.__fixture.emit(); });
  for (const kind of ['unknown', 'none', 'always']) {
    await configure({ kind, canDisable: false, levels: [] });
    assert.equal(await page.getByRole('group', { name: '当前模型思考设置' }).getByRole('button').count(), 0);
  }
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__fixture.events([
    { type: 'notice', kind: 'context', context: { usedTokens: 6400, limitTokens: 8000, estimated: false } },
    { type: 'usage', usage: { inputTokens: 6200, outputTokens: 200, estimated: false } },
  ]));
  await page.getByRole('button', { name: '上下文用量', exact: true }).click();
  await page.getByText('上下文 6,400 / 8,000 · 用量 6,400 Tokens', { exact: true }).waitFor();
  assert.equal(await page.locator('.ide-context-indicator').getAttribute('data-level'), 'warning');
  await page.screenshot({ path: path.join(output, 'context-detail.png') });
  await page.keyboard.press('Escape');
  report.checks.push('模型菜单唯一思考入口支持默认/开关/档位/锁定与未知能力，引用移除和真实上下文弹窗闭环');
  assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = String(error); process.exitCode = 1;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') });
} finally {
  if (page) await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  if (browser) await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
