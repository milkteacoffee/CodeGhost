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
const output = path.resolve(process.env.CODEGHOST_GIT_REVIEW_OUTPUT || path.join(environment.repositoryRoot, '.dgb-local/git-review-20261111/browser'));
await mkdir(output, { recursive: true });
const result = { scope: '真实RightPanel/Review，桌面Chrome，合成IPC与36个文件；非准确EXE或用户项目验收', checks: [], errors: [], external: [] };
let server, browser, page;
const check = async (name, run) => { await run(); result.checks.push(name); console.log('PASS ' + name); };
try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false, publicDir: path.join(environment.appRoot, 'public'), appType: 'custom', plugins: [react()],
    cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/portable-launcher/**'] } } });
  server.middlewares.use('/git-review-preview', async (_request, response, next) => {
    try { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(await server.transformIndexHtml('/git-review-preview',
      '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><div id="root"></div><script type="module" src="/src/__tests__/git-review.browser.tsx"></script></html>')); } catch (error) { next(error); }
  });
  await server.listen(); const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true }); result.browser = await browser.version();
  const context = await browser.newContext({ viewport: { width: 1120, height: 720 }, deviceScaleFactor: 1.25, locale: 'zh-CN' });
  await context.addInitScript(interactionBackendFixture);
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); result.external.push(route.request().url()); return route.abort(); });
  page = await context.newPage(); page.on('pageerror', error => result.errors.push(String(error)));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await page.goto(origin + '/git-review-preview');
  await check('36个文件加载后可接受且点击文件显示对应Diff', async () => {
    await page.getByRole('button', { name: '全部接受', exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.review-batch-actions button')?.disabled);
    await page.getByRole('button', { name: 'src/file-12.ts', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diff-path')?.textContent === 'src/file-12.ts');
    assert.match(await page.locator('.diff-code').innerText(), /after src\/file-12.ts/);
    await page.screenshot({ path: path.join(output, 'git-36-files.png') });
    result.layout = await page.evaluate(() => Object.fromEntries(['.review-body', '.diff-pane', '.diff-code'].map(selector => {
      const element = document.querySelector(selector), bounds = element.getBoundingClientRect();
      return [selector, { top: bounds.top, height: bounds.height, bottom: bounds.bottom, reviewBottom: document.querySelector('.review').getBoundingClientRect().bottom }];
    })));
    assert.equal(await page.locator('.review .diff-pane').count(), 0, '差异不能继续挤在审查窄栏');
    const dock = await page.locator('#file-review-window').boundingBox(), chat = await page.locator('.chat').boundingBox();
    assert.ok(dock.x >= chat.x + chat.width - 1 && dock.width >= 300, '文件窗口必须在对话旁边且有可读宽度');
    assert.ok(result.layout['.diff-code'].height >= 120, '差异必须有可阅读高度');
  });
  const reset = async options => {
    const generation = await page.locator('[data-fixture-generation]').getAttribute('data-fixture-generation');
    await page.evaluate(options => window.__gitReviewFixture.reset(options), options || {});
    await page.waitForFunction(previous => document.querySelector('[data-fixture-generation]')?.getAttribute('data-fixture-generation') !== previous, generation);
    await page.getByRole('button', { name: options?.source && options.source !== 'git' ? 'src/task.ts' : 'doc/设计说明.md', exact: true }).click();
  };
  await check('读取缓慢不锁死全部接受和文件切换，迟到结果不能覆盖新文件', async () => {
    await reset({ hold: true });
    await page.getByText('正在读取差异…', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '全部接受', exact: true }).isEnabled(), true);
    await page.getByRole('button', { name: 'src/file-8.ts', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diff-path')?.textContent === 'src/file-8.ts');
    await page.evaluate(() => window.__gitReviewFixture.release());
    await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('after src/file-8.ts'));
    assert.doesNotMatch(await page.locator('.diff-code').innerText(), /after doc/);
  });
  await check('失败有明确错误和重试，切换Git与提交历史正常', async () => {
    await reset({ fail: true });
    await page.getByRole('alert').filter({ hasText: '合成差异读取失败' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '全部接受', exact: true }).isEnabled(), true);
    await page.evaluate(() => { window.__gitReviewFixture.wire.fail = false; });
    await page.getByRole('button', { name: '重试差异', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('after'));
    for (let index = 0; index < 10; index++) {
      await page.getByRole('tab', { name: '提交历史', exact: true }).click();
      await page.getByRole('tab', { name: '文件变更', exact: true }).click();
    }
    await page.waitForFunction(() => !document.querySelector('.review-batch-actions button')?.disabled);
  });
  await check('单文件接受真实转入暂存列表且快速重复点击只处理一次', async () => {
    await reset();
    await page.getByRole('button', { name: 'src/file-12.ts', exact: true }).click();
    await page.getByRole('button', { name: '接受文件', exact: true }).evaluate(button => { button.click(); button.click(); button.click(); });
    await page.getByRole('button', { name: 'src/file-12.ts', exact: true }).filter({ hasText: '已暂存' }).waitFor();
    assert.equal(await page.locator('.file-row').count(), 36);
    assert.equal(await page.getByRole('button', { name: '接受文件', exact: true }).count(), 0);
    await page.waitForFunction(() => window.__gitReviewFixture.wire.calls.some(call => call.command === 'git_diff' && call.args.staged === true));
    assert.equal(await page.evaluate(() => window.__gitReviewFixture.wire.calls.filter(call => call.command === 'git_stage_file').length), 1);
    assert.equal(await page.evaluate(() => window.__gitReviewFixture.wire.files.find(file => file.path === 'src/file-12.ts').staged), true);
  });
  await check('拒绝必须确认，取消不执行；确认只处理所选文件', async () => {
    await reset();
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: '拒绝文件', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__gitReviewFixture.wire.calls.filter(call => call.command === 'git_discard_unstaged_file').length), 0);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '拒绝文件', exact: true }).click();
    await page.getByRole('button', { name: 'doc/设计说明.md', exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.locator('.file-row').count(), 35);
  });
  await check('全部接受完成后可前往提交历史，无任务成功状态依赖', async () => {
    await reset();
    await page.getByRole('button', { name: '全部接受', exact: true }).click();
    await page.getByRole('button', { name: '前往提交历史', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '提交已接受变更', exact: true }).isEnabled(), true);
    assert.equal(await page.evaluate(() => window.__gitReviewFixture.wire.calls.filter(call => call.command === 'git_stage_file').length), 36);
    await page.getByRole('tab', { name: '文件变更', exact: true }).click();
  });
  await check('单块同样可审查，接受与拒绝均调用原生块接口', async () => {
    await reset();
    await page.locator('.git-hunk-controls summary').click();
    await page.getByRole('button', { name: '接受变更块', exact: true }).click();
    await page.getByRole('button', { name: 'doc/设计说明.md', exact: true }).filter({ hasText: '已暂存' }).waitFor();
    assert.equal(await page.locator('.git-hunk-controls').count(), 0);
    assert.equal(await page.evaluate(() => window.__gitReviewFixture.wire.calls.filter(call => call.command === 'git_accept_hunk').length), 1);
    await reset();
    await page.locator('.git-hunk-controls summary').click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '拒绝变更块', exact: true }).click();
    await page.getByRole('button', { name: 'doc/设计说明.md', exact: true }).waitFor({ state: 'detached' });
  });
  await check('部分读取失败可见降级提示，空差异和大文件不冒称完整', async () => {
    for (const variant of ['diff-failure', 'hunk-failure']) {
      await reset({ variant }); await page.locator('.git-diff-notice.warning').waitFor();
      assert.match(await page.locator('.git-diff-notice.warning').innerText(), /读取失败/);
    }
    await reset({ variant: 'empty' });
    await page.getByText('没有可显示的文本差异；二进制、空文件或仅文件属性变更仍可按文件审查。', { exact: true }).waitFor();
    await reset({ variant: 'huge' });
    await page.getByText('共 1501 行，展示 1200 行，省略 301 行；文件操作仍作用于整个文件。', { exact: true }).waitFor();
    assert.equal(await page.locator('.diff-code .dl').count(), 1200);
  });
  await check('提交历史可以填写说明、提交暂存内容并显式推送', async () => {
    await reset({ history: true });
    await page.getByRole('button', { name: '全部接受', exact: true }).click();
    await page.getByRole('button', { name: '前往提交历史', exact: true }).click();
    await page.getByText('独立测试提交', { exact: true }).waitFor();
    await page.getByRole('textbox', { name: 'Git 提交说明', exact: true }).fill('独立夹具提交说明');
    await page.getByRole('button', { name: '提交已接受变更', exact: true }).click();
    await page.waitForFunction(() => window.__gitReviewFixture.wire.calls.some(call => call.command === 'git_commit'));
    await page.getByRole('button', { name: '推送到远端', exact: true }).click();
    await page.waitForFunction(() => window.__gitReviewFixture.wire.calls.some(call => call.command === 'git_push'));
    await page.getByRole('tab', { name: '文件变更', exact: true }).click();
    await page.getByRole('combobox', { name: '文件比较基准', exact: true }).selectOption('changes');
    await page.getByRole('combobox', { name: '文件比较基准', exact: true }).selectOption('git');
  });
  await check('只保留文件变更入口，内容读取按需且不妨碍对话', async () => {
    await reset();
    assert.equal(await page.getByRole('tab', { name: '文件变更', exact: true }).count(), 1);
    assert.equal(await page.getByRole('tab', { name: 'Git 变更', exact: true }).count(), 0);
    assert.equal(await page.getByRole('tab', { name: '任务变更', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.__gitReviewFixture.wire.calls.some(call => call.command === 'read_file')), false);
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.getByRole('region', { name: '文件内容', exact: true }).filter({ hasText: 'full contents doc/设计说明.md' }).waitFor();
    await page.getByRole('textbox', { name: '并排对话输入', exact: true }).fill('仍可正常输入');
    assert.equal(await page.getByRole('textbox', { name: '并排对话输入', exact: true }).inputValue(), '仍可正常输入');
    const call = await page.evaluate(() => window.__gitReviewFixture.wire.calls.find(call => call.command === 'read_file'));
    assert.equal(call.args.workspacePath, 'D:/git-review-isolated-fixture');
    assert.equal(call.args.path, 'doc/设计说明.md');
  });
  await check('文件审查仅在右栏二级视图，关闭和Escape返回列表，不会自动重开', async () => {
    assert.equal(await page.getByRole('button', { name: '展开文件审查', exact: true }).count(), 0);
    assert.equal(await page.locator('#right-review-view #file-review-window').count(), 1);
    assert.equal(await page.getByRole('button', { name: '返回变更文件列表', exact: true }).count(), 1);
    await page.getByRole('button', { name: '关闭文件审查', exact: true }).click();
    await page.locator('#file-review-window').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '立即刷新 Git 审查', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.review-batch-actions button')?.disabled);
    assert.equal(await page.locator('#file-review-window').count(), 0);
    await page.getByRole('button', { name: 'src/file-8.ts', exact: true }).click();
    await page.locator('#file-review-window').press('Escape');
    await page.locator('#file-review-window').waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button', { name: 'src/file-8.ts', exact: true }).evaluate(button => document.activeElement === button), true);
  });
  await check('文件内容失败可重试，迟到读取不能覆盖另一个文件', async () => {
    await reset({ fileReadFailure: true });
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成文件读取失败' }).waitFor();
    await page.evaluate(() => { window.__gitReviewFixture.wire.fileReadFailure = false; });
    await page.getByRole('button', { name: '重试文件', exact: true }).click();
    await page.getByRole('region', { name: '文件内容', exact: true }).waitFor();
    await page.getByRole('button', { name: '差异', exact: true }).click();
    await page.evaluate(() => { window.__gitReviewFixture.wire.hold = true; });
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.getByText('正在读取文件…', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'src/file-8.ts', exact: true }).click();
    await page.evaluate(() => window.__gitReviewFixture.release());
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.review-file-content')?.textContent.includes('full contents src/file-8.ts'));
    assert.doesNotMatch(await page.locator('.review-file-content').innerText(), /doc\/设计说明/);
  });
  await check('非Git项目也只有一个入口，任务快照可查看差异、内容与删除前文件', async () => {
    await reset({ source: 'task' });
    assert.equal(await page.getByRole('combobox', { name: '文件比较基准', exact: true }).inputValue(), 'changes');
    await page.getByRole('button', { name: 'src/task.ts', exact: true }).click();
    assert.match(await page.locator('.task-diff-code').innerText(), /old task/);
    await page.getByRole('button', { name: '当前文件', exact: true }).click();
    assert.match(await page.locator('.review-file-content').innerText(), /new task/);
    await page.getByRole('button', { name: 'src/removed.ts', exact: true }).click();
    await page.getByRole('button', { name: '删除前文件', exact: true }).click();
    assert.match(await page.locator('.review-file-content').innerText(), /removed task/);
    await page.getByRole('button', { name: '撤销此文件', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '确认撤销改动', exact: true });
    assert.equal(await confirmation.evaluate(element => !!element.closest('#file-review-window')), true);
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await page.screenshot({ path: path.join(output, 'task-docked.png') });
  });
  await check('比较基准与提交历史切换清除旧窗口且不串用数据', async () => {
    await page.getByRole('combobox', { name: '文件比较基准', exact: true }).selectOption('git');
    await page.locator('#file-review-window').waitFor({ state: 'detached' });
    await page.getByText('当前目录未初始化 Git', { exact: false }).waitFor();
    await page.getByRole('combobox', { name: '文件比较基准', exact: true }).selectOption('changes');
    await page.getByRole('button', { name: 'src/task.ts', exact: true }).click();
    await page.getByRole('tab', { name: '提交历史', exact: true }).click();
    assert.equal(await page.locator('#file-review-window').count(), 0);
    await page.getByRole('tab', { name: '文件变更', exact: true }).click();
    assert.equal(await page.getByRole('combobox', { name: '文件比较基准', exact: true }).inputValue(), 'changes');
    assert.equal(await page.locator('#file-review-window').count(), 0);
  });
  await check('已暂存和部分暂存文件均列出，暂存差异只读且不误用未暂存块', async () => {
    await reset();
    await page.evaluate(() => {
      const fixture = window.__gitReviewFixture;
      fixture.wire.files[0].staged = true;
      fixture.wire.files[1].staged = true; fixture.wire.files[1].unstaged = false;
      fixture.dispatch({ type: 'BUMP_WORKSPACE' });
    });
    await page.getByRole('button', { name: 'src/file-1.ts', exact: true }).filter({ hasText: '已暂存' }).waitFor();
    assert.equal(await page.locator('.file-row').count(), 36);
    await page.getByRole('button', { name: 'doc/设计说明.md', exact: true }).click();
    await page.getByRole('combobox', { name: 'Git差异范围', exact: true }).selectOption('staged');
    await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('index doc/设计说明.md'));
    assert.equal(await page.getByRole('button', { name: '接受文件', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '拒绝文件', exact: true }).count(), 0);
    assert.equal(await page.locator('.git-hunk-controls').count(), 0);
    await page.screenshot({ path: path.join(output, 'staged-read-only.png') });
    await page.getByRole('combobox', { name: 'Git差异范围', exact: true }).selectOption('unstaged');
    await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('after doc/设计说明.md'));
    assert.equal(await page.getByRole('button', { name: '接受文件', exact: true }).isEnabled(), true);
    await page.getByRole('button', { name: 'src/file-1.ts', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('index src/file-1.ts'));
    await page.evaluate(() => { window.__gitReviewFixture.wire.fail = true; });
    await page.getByRole('button', { name: '立即刷新 Git 审查', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成差异读取失败' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '拒绝文件', exact: true }).count(), 0);
    await page.evaluate(() => { window.__gitReviewFixture.wire.fail = false; });
    await page.getByRole('button', { name: '重试差异', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('index src/file-1.ts'));
  });
  await check('Git已干净仍自动显示当前会话快照，新消息不丢快照且尊重手动基准', async () => {
    await reset();
    await page.evaluate(() => {
      const fixture = window.__gitReviewFixture;
      fixture.wire.files = []; fixture.wire.source = 'task-git';
      fixture.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'git-ui', patch: { messages: [
        { t: 'user', text: '修改文件', time: '10:00' },
        { t: 'activity', checkpointRunId: 'task-fixture', taskWorkspacePath: 'D:/git-review-isolated-fixture', time: '10:01' },
        { t: 'user', text: '继续下一轮', time: '10:02' },
        { t: 'activity', checkpointRunId: 'foreign-run', taskWorkspacePath: 'D:/other-workspace', time: '10:03' },
      ] } } });
      fixture.dispatch({ type: 'BUMP_WORKSPACE' });
    });
    await page.getByRole('button', { name: 'src/task.ts', exact: true }).waitFor();
    assert.equal(await page.getByRole('combobox', { name: '文件比较基准', exact: true }).inputValue(), 'changes');
    const taskRead = await page.evaluate(() => window.__gitReviewFixture.wire.calls.filter(call => call.command === 'get_task_changes').at(-1));
    assert.equal(taskRead.args.runId, 'task-fixture');
    await page.getByRole('button', { name: 'src/removed.ts', exact: true }).click();
    assert.match(await page.locator('.task-diff-code').innerText(), /removed task/);
    await page.getByRole('combobox', { name: '文件比较基准', exact: true }).selectOption('git');
    await page.getByText('暂无待审变更', { exact: false }).waitFor();
    await page.evaluate(() => window.__gitReviewFixture.dispatch({ type: 'BUMP_WORKSPACE' }));
    assert.equal(await page.getByRole('combobox', { name: '文件比较基准', exact: true }).inputValue(), 'git');
    await page.getByRole('combobox', { name: '文件比较基准', exact: true }).selectOption('changes');
    await page.getByRole('button', { name: 'src/task.ts', exact: true }).waitFor();
  });
  await check('普通桌面窗口与大窗口中差异可读、末尾文件可滚动点击', async () => {
    await reset();
    for (const viewport of [{ width: 1120, height: 720 }, { width: 1440, height: 960 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(viewport);
      await page.getByRole('button', { name: 'src/file-9.ts', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.diff-code')?.textContent.includes('after src/file-9.ts'));
      const bounds = await page.locator('.diff-code').boundingBox();
      assert.ok(bounds.height >= 120); assert.ok(bounds.y + bounds.height <= viewport.height);
      await page.screenshot({ path: path.join(output, 'desktop-' + viewport.width + '.png') });
    }
  });
  await check('真实Shell双主题及125%缩放中，对话与文件并排且关闭恢复原侧栏', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.__gitReviewFixture.reset({ shell: true }));
    await page.locator('#review-file-dock').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: 'doc/设计说明.md', exact: true }).click();
    await page.locator('.diff-code .dl').first().waitFor();
    for (const [width, theme] of [[1440, 'dark'], [1120, 'light'], [1152, 'light']]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(theme => { document.getElementById('app').dataset.theme = theme; }, theme);
      assert.equal(await page.evaluate(() => window.devicePixelRatio), 1.25);
      const layout = await page.evaluate(() => {
        const box = selector => { const value = document.querySelector(selector).getBoundingClientRect(); return { x: value.x, y: value.y, width: value.width, height: value.height, right: value.right, bottom: value.bottom }; };
        return { chat: box('.chat'), dock: box('#file-review-window'), body: box('.body'), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
      });
      assert.equal(layout.overflow, false, '真实工作区不能横向溢出');
      assert.ok(layout.chat.width >= 275 && layout.dock.width >= 260, JSON.stringify(layout));
      assert.ok(layout.dock.x >= layout.chat.right - 1 && layout.dock.bottom <= layout.body.bottom + 1);
      await page.locator('#chatInput').fill('审查时仍可继续输入');
      assert.equal(await page.locator('#chatInput').inputValue(), '审查时仍可继续输入');
      const sendBox = await page.locator('.send-btn').boundingBox(), chatBox = await page.locator('.chat').boundingBox();
      assert.ok(sendBox.x + sendBox.width <= chatBox.x + chatBox.width + 1, '发送按钮不能溢出到文件窗口');
      assert.deepEqual(await page.locator('img').evaluateAll(images => images.filter(image => !image.complete || image.naturalWidth === 0).map(image => image.src)), []);
      await page.screenshot({ path: path.join(output, 'shell-' + width + '-' + theme + '-dpi125.png') });
    }
    await page.getByRole('button', { name: '关闭文件审查', exact: true }).click();
    await page.locator('#file-review-window').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#sidebar-panel').isVisible(), true);
  });
  assert.deepEqual(result.errors, []); assert.deepEqual(result.external, []);
} catch (error) { result.failure = String(error.stack || error); result.calls = await page?.evaluate(() => window.__gitReviewFixture?.wire.calls.slice(-10)); process.exitCode = 1; if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); }
finally {
  if (page) await writeFile(path.join(output, 'coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage().catch(() => [])));
  await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2));
  await browser?.close(); await server?.close();
}
