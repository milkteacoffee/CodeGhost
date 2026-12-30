import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { browserTestEnvironment } from './browser-test-environment.mjs';
import { interactionBackendFixture } from './interaction-performance-fixture.mjs';

const environment = browserTestEnvironment(import.meta.url);
const { chromium } = createRequire(import.meta.url)(fileURLToPath(environment.moduleUrl));
const baseline = process.argv.includes('--baseline');
const panelAudit = process.argv.includes('--panel-audit');
const sessionAudit = process.argv.includes('--session-audit');
assert.ok(!sessionAudit || !panelAudit, '长会话与面板专项分别执行');
const baselineRef = process.env.CODEGHOST_PERFORMANCE_BASELINE ?? 'HEAD';
const coverage = process.env.CODEGHOST_PERFORMANCE_COVERAGE === 'true';
const originals = new Map();
if (baseline) {
  const changed = execFileSync('git', ['diff', '--name-only', baselineRef, '--', 'app/src'], { cwd: environment.repositoryRoot,
    encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  for (const relative of changed) {
    if (relative.includes('/__tests__/')) continue;
    let source;
    try { source = execFileSync('git', ['show', baselineRef + ':' + relative],
      { cwd: environment.repositoryRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { continue; }
    originals.set(path.resolve(environment.repositoryRoot, relative).replaceAll('\\', '/'),
      relative === 'app/src/App.tsx' ? source.replace(/^function Shell\(\)/m, 'export function Shell()') : source);
  }
}
const output = path.resolve(process.env.CODEGHOST_INTERACTION_OUTPUT ?? path.join(environment.repositoryRoot,
  '.dgb-local', 'interaction-performance-20261103', (baseline ? 'before-' : 'after-') + Date.now()));
const CLICK_COUNT = 24;
const P95_FRAME_BUDGET_MS = 100;
const MAX_FRAME_BUDGET_MS = 250;
const timingFailures = [];
const viewport = { width: Number(process.env.CODEGHOST_DESKTOP_WIDTH ?? 1600),
  height: Number(process.env.CODEGHOST_DESKTOP_HEIGHT ?? 1000) };
assert.ok(viewport.width >= 1024 && viewport.height >= 720, '只接受桌面窗口尺寸');
const report = { status: 'running', baseline, scope: '真实 Shell/页面；160 条当前消息、120 会话；独立桌面浏览器，合成 IPC',
  baselineRef: baseline ? baselineRef : null, checks: [], errors: [], blocked: [], metrics: {} };
await mkdir(output, { recursive: true });
let server, browser, context, page;
const check = async (name, action) => { await action(); report.checks.push(name); };
const counts = () => page.evaluate(() => ({ ...window.__interactionRenders }));
const percentile = (values, ratio) => values.slice().sort((left, right) => left - right)[Math.ceil(values.length * ratio) - 1];

async function measure(name, action, count = CLICK_COUNT) {
  await page.evaluate(() => { window.__interactionCommits.length = 0; window.__interactionLongTasks.length = 0; });
  const before = await counts();
  const nativeBefore = await page.evaluate(() => window.__interactionBackend.calls.length);
  const durations = [];
  const samples = [];
  for (let index = 0; index < count; index += 1) {
    durations.push(await page.evaluate(async command => {
      const start = performance.now();
      if (command === 'left') document.querySelector('[aria-controls="sidebar-panel"]').click();
      if (command === 'right') document.querySelector('[aria-controls="review-panel"]').click();
      if (command === 'toast') window.__interaction.dispatch({ type: 'TOAST', payload: '合成提示 ' + start });
      if (command.startsWith('selector:')) document.querySelector(command.slice('selector:'.length)).click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return performance.now() - start;
    }, action));
    if (panelAudit) samples.push(await page.evaluate(() => ({
      heap: performance.memory?.usedJSHeapSize ?? null, nodes: document.getElementsByTagName('*').length,
    })));
  }
  await page.evaluate(() => window.__interaction.flush());
  const after = await counts();
  const stats = await page.evaluate(() => ({ commits: window.__interactionCommits,
    longTasks: window.__interactionLongTasks, nativeCalls: window.__interactionBackend.calls }));
  const value = { p50Ms: percentile(durations, 0.5), p95Ms: percentile(durations, 0.95), maxMs: Math.max(...durations),
    renders: Object.fromEntries(Object.keys(after).map(key => [key, after[key] - (before[key] ?? 0)])),
    commitCount: stats.commits.length, maxRenderMs: Math.max(0, ...stats.commits.map(commit => commit.duration)),
    longTasks: stats.longTasks, nativeCalls: stats.nativeCalls.slice(nativeBefore).reduce((result, command) => {
      result[command] = (result[command] ?? 0) + 1; return result;
    }, {}) };
  report.metrics[name] = value;
  if (panelAudit) Object.assign(value, { durations, samples });
  if (!baseline) {
    if (value.p95Ms > P95_FRAME_BUDGET_MS) timingFailures.push(name + ' P95 ' + value.p95Ms + 'ms');
    if (value.maxMs > MAX_FRAME_BUDGET_MS) timingFailures.push(name + ' max ' + value.maxMs + 'ms');
  }
  return value;
}

async function openGit() {
  assert.equal(await page.getByRole('tab', { name: '变更审查', exact: true }).count(), 0);
  await page.keyboard.press('Control+Shift+p');
  await page.getByRole('combobox', { name: '搜索命令' }).fill('Git 暂存与提交历史');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Git 暂存与提交历史' }).waitFor();
  await page.getByRole('tab', { name: '文件变更', selected: true }).waitFor();
}

async function auditSessions(origin) {
  report.scope += ' · 页面导航、流式正文、侧栏切换与合成存储恢复。仅统计采样时的 JS 堆';
  const url = origin + '/interaction-preview';
  const count = 20;
  const cdp = await context.newCDPSession(page);
  async function sample(group, index, action) {
    const metric = report.metrics[group] ??= { samples: [] };
    report.current = { group, index };
    const ms = await action();
    assert.ok(Number.isFinite(ms) && ms > 0);
    const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    metric.samples.push({ ms, heap });
    const durations = metric.samples.map(s => s.ms);
    metric.p50Ms = percentile(durations, 0.5);
    metric.p95Ms = percentile(durations, 0.95);
    metric.peakHeapBytes = Math.max(...metric.samples.map(s => s.heap));
    assert.deepEqual(await page.evaluate(() => window.__interactionBackend.unknown), []);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.blocked, []);
    delete report.current;
  }
  // 从导航起点计时，等到最后一条正文与可用输入框均已布局。第一轮单列 Vite 冷启动。
  async function navigate(marker) {
    await page.goto(marker ? url + '?restore' : url, { waitUntil: 'commit' });
    return page.evaluate(async marker => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      do {
        await frame();
        const input = document.querySelector('#chatInput');
        const last = document.querySelectorAll('.assistant-turn');
        if (window.__interaction?.read().sessionId === 'interaction-session-0'
          && input?.clientHeight && !input.disabled && last.length === 80
          && last[79].textContent.includes(marker || '合成回复 79') && last[79].clientHeight) {
          await frame();
          return performance.now();
        }
      } while (performance.now() < 15000);
      throw new Error('工作台未恢复完整正文与输入框');
    }, marker);
  }
  await sample('coldNavigation', 0, () => navigate(''));
  for (let i = 0; i < count; i++) {
    await sample('firstView', i, () => navigate(''));
    for (const target of [1, 0]) {
      await sample(target ? 'switchToShort' : 'switchToLong', i, () => page.evaluate(async target => {
        const title = [...document.querySelectorAll('.sidebar .session-item .s-title')]
          .find(el => el.textContent === '合成会话 ' + target);
        if (!title) throw new Error('测试会话不可见');
        const start = performance.now();
        title.closest('button').click();
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        do {
          await frame();
          const turns = document.querySelectorAll('.assistant-turn');
          if (window.__interaction.read().sessionId === 'interaction-session-' + target
            && turns.length === (target ? 1 : 80) && turns[turns.length - 1].textContent.includes('合成回复 ' + (target ? 0 : 79))) {
            await frame();
            return performance.now() - start;
          }
        } while (performance.now() - start < 5000);
        throw new Error('切换会话后正文不一致');
      }, target));
    }
    const marker = '本轮恢复标记第' + i + '次';
    await sample('streamCommit', i, () => page.evaluate(async marker => {
      const { dispatch } = window.__interaction;
      const target = { mode: 'work', id: 'interaction-session-0' };
      dispatch({ type: 'UPDATE_MODE_SESSION', payload: { ...target, patch: { status: 'run' } } });
      dispatch({ type: 'SET_SESSION_STREAM_PATCH', payload: { ...target, streamText: '正在检查长会话' } });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const waitText = async text => {
        const start = performance.now();
        while (!document.querySelector('.streaming.assistant-response')?.textContent.includes(text)) {
          if (performance.now() - start > 5000) throw new Error('流式显示超时');
          await frame();
        }
        await frame();
      };
      await waitText('正在检查长会话');
      const start = performance.now();
      dispatch({ type: 'SET_SESSION_STREAM_PATCH', payload: { ...target, streamText: '正在检查长会话\n\n' + marker } });
      await waitText(marker);
      return performance.now() - start;
    }, marker));
    await page.evaluate(async marker => {
      const { dispatch, flush } = window.__interaction;
      dispatch({ type: 'UPDATE_SESSION', payload: { id: 'interaction-session-0', patch: { status: 'done', streamText: '' } } });
      dispatch({ type: 'UPDATE_MESSAGE', payload: { index: 159, patch: { text: marker } } });
      const start = performance.now();
      while (window.__interaction.read().sessions.work[0].messages[159].text !== marker) {
        if (performance.now() - start > 5000) throw new Error('正文未写入会话');
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      await flush();
      const saved = window.__interactionBackend.disk.get('codeghost.sessions');
      if (!saved?.includes(marker)) throw new Error('存储缺少当前标记');
      sessionStorage.setItem('interaction.saved', saved);
    }, marker);
    await sample('restore', i, () => navigate(marker));
  }
  await cdp.detach();
  report.status = 'passed';
}

try {
  server = await createServer({ root: environment.appRoot, configFile: false, envDir: false,
    appType: 'custom', cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@generated/version-history': environment.versionHistory } },
    plugins: [tailwindcss(), { name: 'interaction-render-counters', enforce: 'pre',
      resolveId(source, importer) {
        if (!importer || !source.startsWith('.')) return;
        const resolved = path.resolve(path.dirname(importer.split('?')[0]), source).replaceAll('\\', '/');
        return [resolved, resolved + '.tsx', resolved + '.ts', resolved + '.css'].find(candidate => originals.has(candidate));
      },
      load(id) { return originals.get(id.replaceAll('\\', '/').split('?')[0]); },
      transform(code, id) {
      const normalized = id.replaceAll('\\', '/').split('?')[0];
      // 公开检出仅有当前版本时，也使用同样的分页负载。合成条目只存在于本次测试服务器。
      if (normalized === environment.versionHistory.replaceAll('\\', '/')) {
        return code + '\nVERSION_HISTORY.splice(1, VERSION_HISTORY.length, ...Array.from({ length: 41 }, (_, index) => ({ ...VERSION_HISTORY[0], version: "v0.0.0." + (41 - index), title: "分页样例" })));';
      }
      const original = originals.get(normalized);
      code = original ?? code;
      const entries = { 'Chat.tsx': 'Chat', 'Sidebar.tsx': 'Sidebar', 'Review.tsx': 'WorkspaceReview',
        'TopBar.tsx': 'WorkbenchTopBar', 'Modals.tsx': 'ModalSettings' };
      const component = entries[normalized.split('/').at(-1)];
      if (coverage || !normalized.includes('/src/components/') || !component) return original;
      const anchor = code.split('\n').find(line => line.includes('function ' + component + '('))?.trim();
      assert.ok(anchor);
      return code.replace(anchor, anchor + ' window.__interactionRenders ??= {}; window.__interactionRenders.' +
        component + ' = (window.__interactionRenders.' + component + ' ?? 0) + 1;');
    } }, react()], server: { host: '127.0.0.1', port: 0, strictPort: true } });
  server.middlewares.use('/interaction-preview', async (_request, response, next) => {
    try {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(await server.transformIndexHtml('/interaction-preview', '<!doctype html><html lang="zh-CN">' +
        '<meta charset="UTF-8"><script type="module" src="/src/__tests__/interaction-performance.browser.tsx"></script></html>'));
    } catch (error) { next(error); }
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: environment.browser, headless: true });
  report.browser = await browser.version(); report.viewport = viewport;
  context = await browser.newContext({ viewport, locale: 'zh-CN' });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    report.blocked.push(route.request().url()); return route.abort();
  });
  await context.addInitScript(interactionBackendFixture);
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(String(error)));
  if (coverage) await page.coverage.startJSCoverage({ resetOnNavigation: false });
  if (!sessionAudit) {
    await page.goto(origin + '/interaction-preview');
    await page.locator('.assistant-turn').last().waitFor({ state: 'attached' });
    await page.locator('.sidebar .session-item').first().waitFor();
    await page.waitForFunction(() => window.__interaction?.read().sessionId === 'interaction-session-0');
    await page.evaluate(() => window.__interaction.flush());
    await page.locator('#chatInput').fill('性能回归保留的草稿');
  }
  if (sessionAudit) {
    await auditSessions(origin);
  } else if (panelAudit) {
    report.scope += ' · 面板与审查专项，堆占用为浏览器采样';
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
    for (const side of ['left', 'right']) {
      const before = await metrics();
      const result = await measure(side + '-panel', side);
      const after = await metrics();
      for (const name of ['LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration'])
        result[name + 'Ms'] = 1000 * (after[name] - before[name]);
      result.peakHeap = Math.max(...result.samples.map(s => s.heap ?? 0));
    }
    await cdp.detach();
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
    if (!baseline) await check('右侧无审查，Git 命令可达，提交草稿和搜索可恢复', async () => {
      page.setDefaultTimeout(6500);
      await page.getByRole('button', { name: '搜索会话', exact: true }).click();
      const search = page.getByRole('searchbox', { name: '搜索会话、任务或历史' });
      await search.fill('合成会话 1');
      for (let i = 0; i < 2; i++) await page.locator('[aria-controls="sidebar-panel"]').click();
      assert.equal(await search.inputValue(), '合成会话 1');
      await openGit();
      await page.getByRole('tab', { name: '提交历史', exact: true }).click();
      const commit = page.getByRole('textbox', { name: 'Git 提交说明' });
      await commit.fill('合成说明不提交');
      await page.getByRole('button', { name: '关闭 Git 窗口' }).click();
      await page.locator('[aria-controls="review-panel"]').click();
      await openGit();
      await page.getByRole('tab', { name: '提交历史', exact: true }).click();
      assert.equal(await commit.inputValue(), '合成说明不提交');
      assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
      await page.screenshot({ path: path.join(output, 'review.png') });
      await page.getByRole('button', { name: '关闭 Git 窗口' }).click();
    });
    if (!baseline) await check('结论下方按轮展示文件、悬停预览、取消审查无写入', async () => {
      const collapsed = await page.evaluate(() => window.__interaction.read().reviewCollapsed);
      await page.evaluate(() => {
        const original = window.__TAURI_INTERNALS__.invoke;
        const calls = window.__reviewCalls = [];
        window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
          if (cmd === 'get_task_changes') {
            calls.push(args);
            const path = args.runId === 'turn-new' ? 'src/main.ts' : 'src/old.ts';
            if (args.runId === 'turn-large') {
              return { runId: args.runId, comparison: 'checkpoint-to-current', baselineStatus: 'available',
                files: [{ path: 'long.md', status: 'unavailable', before: null, after: null, truncated: true, reason: '比较预算不足' }],
                recordedFiles: 1, comparedFiles: 0, unchangedFiles: 0, countsExact: false,
                truncated: true, coverage: 'recorded-paths-only', limitation: '仅比较记录路径', reviewTargets: [] };
            }
            return { runId: args.runId, comparison: 'checkpoint-to-current', baselineStatus: 'available',
              files: [{ path, status: 'modified', before: 'const title = "before";\n', after: 'const title = "updated";\n',
                additions: 1, deletions: 1, truncated: false, reason: null }],
              recordedFiles: 1, comparedFiles: 1, unchangedFiles: 0, additions: 1, deletions: 1, countsExact: true,
              truncated: false, coverage: 'recorded-paths-only', limitation: '仅比较记录路径', reason: null,
              reviewTargets: [{ path, beforeFingerprint: 'sha256:' + 'a'.repeat(64), currentFingerprint: 'sha256:' + 'b'.repeat(64) }] };
          }
          if (cmd === 'read_task_file_page' && args.request.path === 'long.md') {
            calls.push({ workspacePath: args.workspacePath, ...args.request });
            return { offset: 0, text: 'large-page', totalBytes: 1800000, next: 10, revision: 'b'.repeat(64) };
          }
          if (cmd === 'read_file_page' && args.path === 'notes.md') {
            calls.push(args);
            return { offset: 0, text: 'current-page', totalBytes: 12, next: null, revision: 'a'.repeat(64) };
          }
          return original(cmd, args);
        };
        const add = payload => window.__interaction.dispatch({ type: 'APPEND_MESSAGE', payload });
        for (const run of ['turn-old', 'turn-large', 'recorded', 'turn-new']) {
          add({ t: 'user', text: '修改文件 ' + run });
          add({ t: 'text', text: '已更新 ' + run, taskWorkspacePath: 'D:/fixture/interaction-project',
            ...run === 'recorded' ? { artifacts: [{ id: 'notes', path: 'notes.md', title: 'notes.md', kind: 'change', status: 'ok' }] }
              : { checkpointRunId: run } });
        }
      });
      const scroll = page.locator('.chat-scroll');
      await page.getByText('已更新 turn-new', { exact: true }).scrollIntoViewIfNeeded();
      await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
      const card = id => page.locator('.turn-changes [data-checkpoint-run="' + id + '"]');
      const current = card('turn-new');
      const file = current.getByRole('button', { name: 'src/main.ts', exact: true });
      await file.hover();
      const preview = page.locator('.cg-change-hover');
      await preview.getByText(/updated/).first().waitFor();
      assert.equal(await page.evaluate(() => window.__interaction.read().reviewCollapsed), collapsed);
      await page.screenshot({ path: path.join(output, 'turn-preview.png') });
      for (const action of ['保留', '撤销']) {
        await current.getByRole('button', { name: '全部' + action }).click();
        const dialog = current.getByRole('dialog', { name: '确认' + action + '改动' });
        assert.equal(await dialog.locator('li').innerText(), 'src/main.ts');
        await dialog.getByRole('button', { name: '取消' }).click();
      }
      await page.locator('.turn-changes').filter({ hasText: '无修改前快照' }).getByRole('button', { name: 'notes.md' }).hover();
      await preview.getByText('current-page').waitFor();
      await card('turn-large').scrollIntoViewIfNeeded();
      await card('turn-large').getByRole('button', { name: 'long.md' }).hover();
      await preview.getByText('large-page').waitFor();
      assert.ok(await card('turn-large').getByRole('button', { name: '全部撤销' }).isDisabled());
      await card('turn-old').scrollIntoViewIfNeeded();
      await card('turn-old').getByRole('button', { name: 'src/old.ts' }).waitFor();
      await file.click();
      const pane = page.locator('[aria-label="所选任务文件差异"]');
      await pane.getByRole('button', { name: '撤销此文件' }).click();
      await pane.getByRole('button', { name: '取消' }).click();
      await page.getByRole('button', { name: '关闭文件预览' }).click();
      assert.equal(await card('turn-old').getByText('src/main.ts').count(), 0);
      assert.ok(await page.evaluate(() => window.__reviewCalls.every(call =>
        call.workspacePath === 'D:/fixture/interaction-project' && (call.runId === 'turn-old' || call.runId === 'turn-new'
          || call.runId === 'turn-large' && (!call.path || call.path === 'long.md' && call.side === 'current' && call.maxLines === 35)
          || call.path === 'notes.md' && call.request.maxCharacters === 2400))));
      assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
    });
    assert.deepEqual(await page.evaluate(() => window.__interactionBackend.unknown), []);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.blocked, []);
    report.status = 'passed';
  } else {
  await check('连续左右侧栏切换且草稿、会话不丢失', async () => {
    const left = await measure('left-panel', 'left');
    const right = await measure('right-panel', 'right');
    assert.equal(await page.evaluate(() => window.__interaction.read().sidebarCollapsed), false);
    assert.equal(await page.evaluate(() => window.__interaction.read().reviewCollapsed), false);
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
    assert.equal(await page.locator('.msg-user').count(), 80);
    if (!baseline && !coverage) {
      assert.equal(left.renders.Chat, 0); assert.equal(right.renders.Chat, 0);
      assert.equal(left.nativeCalls.git_list_branches ?? 0, 0);
      assert.ok((right.nativeCalls.git_status ?? 0) <= 12);
    }
  });
  await check('连续提示不重绘历史消息，输入区不再生成重复设置入口', async () => {
    const toast = await measure('toast', 'toast');
    if (!baseline && !coverage) assert.equal(toast.renders.Chat, 0);
    assert.equal(await page.getByRole('button', { name: '任务设置', exact: true }).count(), 0);
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
  });
  await check('模型与执行方式下拉连续开关', async () => {
    await measure('model-menu', 'selector:.sel-model', 12);
    const trigger = '.cg-execution-trigger[aria-label^="执行方式"]';
    assert.equal(await page.locator(trigger).isVisible(), true);
    await measure('execution-menu', 'selector:' + trigger, 12);
    assert.equal(await page.evaluate(() => window.__interaction.read().modelPanelOpen), false);
    assert.equal(await page.evaluate(() => window.__interaction.read().execPanelOpen), false);
  });
  await check('同一事件内快速点击保留奇偶性，不丢弃用户动作', async () => {
    const burst = async (selector, count) => page.evaluate(async ({ selector, count }) => {
      const button = document.querySelector(selector);
      for (let index = 0; index < count; index += 1) button.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, { selector, count });
    for (const [selector, field] of [['[aria-controls="sidebar-panel"]', 'sidebarCollapsed'],
      ['[aria-controls="review-panel"]', 'reviewCollapsed']]) {
      await burst(selector, 50);
      if (!baseline) assert.equal(await page.evaluate(field => window.__interaction.read()[field], field), false);
      await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } }));
      await burst(selector, 51);
      if (!baseline) assert.equal(await page.evaluate(field => window.__interaction.read()[field], field), true);
      await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } }));
    }
  });
  await check('桌面左右拖宽按帧合并，松手或失焦保存最终宽度', async () => {
    const before = await counts();
    for (const [side, expected] of [['left', 370], ['right', 430]]) {
      const result = await page.evaluate(async ({ side, expected }) => {
        const label = side === 'left' ? '调整会话侧栏宽度' : '调整审查侧栏宽度';
        const separator = document.querySelector('[aria-label="' + label + '"]');
        const before = window.__interactionBackend.calls.filter(command => command === 'persistent_kv_set').length;
        const key = 'codeghost.' + side + 'Width';
        const legacyBefore = window.__interactionBackend.writes.filter(value => value === key).length;
        const initialWidth = Number(separator.getAttribute('aria-valuenow'));
        const startX = 500;
        separator.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: startX }));
        for (let index = 0; index < 200; index += 1) {
          const width = index === 199 ? expected : 280 + index % 50;
          window.dispatchEvent(new MouseEvent('mousemove', { clientX: startX + (width - initialWidth) * (side === 'left' ? 1 : -1) }));
        }
        const writesDuringDrag = window.__interactionBackend.calls.filter(command => command === 'persistent_kv_set').length - before;
        const legacyDuringDrag = window.__interactionBackend.writes.filter(value => value === key).length - legacyBefore;
        await new Promise(resolve => requestAnimationFrame(resolve));
        window.dispatchEvent(new Event(side === 'left' ? 'mouseup' : 'blur'));
        await window.__interaction.flush();
        return { writesDuringDrag, legacyDuringDrag,
          legacyWrites: window.__interactionBackend.writes.filter(value => value === key).length - legacyBefore,
          value: window.__interactionBackend.disk.get(key),
          writes: window.__interactionBackend.calls.filter(command => command === 'persistent_kv_set').length - before };
      }, { side, expected });
      report.metrics['drag-' + side] = result;
      if (baseline) await page.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup')));
      assert.equal(result.value, String(expected));
      if (!baseline) {
        assert.equal(result.writesDuringDrag, 0); assert.equal(result.writes, 2);
        assert.equal(result.legacyDuringDrag, 0); assert.equal(result.legacyWrites, 1);
      }
    }
    const separator = page.getByRole('separator', { name: '调整会话侧栏宽度' });
    await separator.focus(); await separator.press('Home');
    assert.equal(await separator.getAttribute('aria-valuenow'), '180');
    const maximum = Number(await separator.getAttribute('aria-valuemax'));
    await separator.press('End'); assert.equal(Number(await separator.getAttribute('aria-valuenow')), maximum);
    await separator.press('ArrowLeft'); assert.equal(Number(await separator.getAttribute('aria-valuenow')), maximum - 10);
    await separator.press('Enter'); assert.equal(Number(await separator.getAttribute('aria-valuenow')), maximum - 10);
    if (!baseline && !coverage) assert.equal((await counts()).Chat - before.Chat, 0);
  });
  await check('会话、自动化、历史、审查视图和收起恢复', async () => {
    const navigation = page.locator('.cg-workspace-navigation');
    await navigation.getByRole('button', { name: '自动化', exact: true }).click();
    await page.locator('#automation-title').waitFor();
    await page.locator('.sidebar .session-item').filter({ has: page.getByText('合成会话 0', { exact: true }) }).click();
    await page.waitForFunction(() => window.__interaction.read().sessionId === 'interaction-session-0');
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
    await page.getByRole('button', { name: '搜索会话', exact: true }).click();
    const search = page.getByRole('searchbox', { name: '搜索会话、任务或历史', exact: true });
    await search.fill('合成会话 1');
    const searchNode = await search.elementHandle();
    await page.locator('[aria-controls="sidebar-panel"]').click();
    await page.locator('[aria-controls="sidebar-panel"]').click();
    if (!baseline) { assert.equal(await search.inputValue(), '合成会话 1'); assert.equal(await searchNode.evaluate(node => node.isConnected), true); }
    await search.fill('');
    await openGit();
    await page.getByRole('tab', { name: '提交历史', exact: true }).click();
    await page.getByRole('textbox', { name: 'Git 提交说明' }).fill('合成说明不提交');
    await page.keyboard.press('Escape');
    await openGit();
    await page.getByRole('tab', { name: '提交历史', exact: true }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Git 提交说明' }).inputValue(), '合成说明不提交');
    await page.getByRole('button', { name: '关闭 Git 窗口' }).click();
    await page.getByRole('tab', { name: '网页预览', exact: true }).click();
    await page.getByRole('textbox', { name: '网站地址' }).fill('localhost:3000');
    await page.locator('[aria-controls="review-panel"]').click();
    await page.locator('[aria-controls="review-panel"]').click();
    assert.equal(await page.getByRole('textbox', { name: '网站地址' }).inputValue(), 'localhost:3000');
    await page.getByRole('tab', { name: '工作区文件', exact: true }).click();
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
  });
  await check('全部设置分类切页、帮助、反馈和关于可交互', async () => {
    const openedAt = await page.evaluate(() => {
      window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: true } });
      return performance.now();
    });
    await page.getByRole('region', { name: '常用设置', exact: true }).waitFor();
    report.metrics.settingsStartup = { elapsedMs: await page.evaluate(start => performance.now() - start, openedAt) };
    const tabs = await page.locator('.settings-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => node.dataset.section));
    for (const id of ['general', 'models', 'usage', 'diagnostics', 'feedback', 'about', 'agent', 'skills', 'search', 'developer']) {
      assert.ok(tabs.includes(id), '缺少设置分类 ' + id);
    }
    const before = await counts();
    const durations = [];
    const samples = [];
    for (const tab of [...tabs, ...tabs]) {
      const target = page.locator('#settings-tab-' + tab);
      await target.evaluate(button => button.addEventListener('click', () => {
        const start = performance.now();
        const tab = button.dataset.section;
        window.__settingsTiming = new Promise(resolve => {
          const sample = () => {
            const elapsed = performance.now() - start;
            if (document.getElementById('settings-tab-' + tab)?.getAttribute('aria-selected') === 'true'
              && document.getElementById('settings-panel')?.getAttribute('aria-labelledby') === 'settings-tab-' + tab) resolve(elapsed);
            else if (elapsed > 3000) resolve(null);
            else requestAnimationFrame(sample);
          };
          requestAnimationFrame(() => requestAnimationFrame(sample));
        });
      }, { once: true, capture: true }));
      await target.click();
      const duration = await page.evaluate(() => window.__settingsTiming);
      assert.ok(Number.isFinite(duration), '设置分类未激活 ' + tab);
      durations.push(duration);
      samples.push({ tab, duration: durations.at(-1) });
      assert.equal(await page.locator('#settings-tab-' + tab).getAttribute('aria-selected'), 'true');
    }
    report.metrics['settings-pages'] = { p95Ms: percentile(durations, 0.95), maxMs: Math.max(...durations),
      chatRenders: (await counts()).Chat - before.Chat, samples };
    if (!baseline && !coverage) assert.equal(report.metrics['settings-pages'].chatRenders, 0);
    if (!baseline && report.metrics['settings-pages'].p95Ms > P95_FRAME_BUDGET_MS) timingFailures.push('settings-pages P95 ' + report.metrics['settings-pages'].p95Ms + 'ms');
    if (!baseline) {
      await page.locator('#settings-tab-feedback').click();
      const storage = () => page.evaluate(() => window.__interactionBackend.disk.get('codeghost.reuse-study.v1') ?? null);
      await page.getByRole('button', { name: /复用回访/ }).click();
      const saveStudy = page.getByRole('button', { name: '保存回访' });
      await saveStudy.waitFor();
      assert.equal(await saveStudy.isDisabled(), true);
      const studyMark = page.locator('.reuse-study .feedback-consent-check svg');
      assert.equal(await studyMark.count(), 0);
      assert.equal(await storage(), null);
      const channel = page.getByRole('combobox', { name: '获知渠道' });
      await channel.scrollIntoViewIfNeeded();
      await channel.focus();
      await channel.press('Home');
      await channel.press('Enter');
      assert.ok((await channel.textContent()).includes('GitHub'));
      await page.locator('.reuse-study .feedback-consent').click();
      assert.equal(await studyMark.isVisible(), true);
      await saveStudy.click();
      await page.getByText('已保存到本机。', { exact: true }).waitFor();
      assert.equal(await studyMark.count(), 0);
      assert.equal(JSON.parse(await storage())[0].source, 'github');
      await page.getByRole('button', { name: '预览已存汇总' }).click();
      const summary = await page.locator('.reuse-study-preview').textContent();
      assert.equal(JSON.parse(summary)[0].来源, 'GitHub');
      assert.doesNotMatch(summary, /since|fixture|合成会话|草稿/);
      await page.screenshot({ path: path.join(output, 'reuse.png') });
      await page.evaluate(() => {
        const disk = window.__interactionBackend.disk;
        const key = 'codeghost.reuse-study.v1';
        const [first] = JSON.parse(disk.get(key));
        disk.set(key, JSON.stringify([{ ...first, failure: 'check' }]));
      });
      await page.locator('.reuse-study .feedback-consent').click();
      await saveStudy.click();
      await page.getByText('记录已由其他窗口修改，请重新读取。', { exact: true }).waitFor();
      assert.equal(JSON.parse(await storage())[0].failure, 'check');
      await page.locator('.reuse-study').getByRole('button', { name: '重新读取' }).click();
      await page.locator('.reuse-study:not(:disabled)').waitFor();
      const studyPicker = page.getByRole('combobox', { name: '选择回访记录' });
      await studyPicker.scrollIntoViewIfNeeded();
      await studyPicker.click();
      await page.getByRole('option', { name: /#1/ }).click();
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: '删除本机记录' }).click();
      await page.getByText('本机记录已删除。', { exact: true }).waitFor();
      assert.equal(await storage(), null);
      assert.equal(await page.evaluate(() => window.__interactionBackend.calls.includes('submit_feedback')), false);
      await page.locator('#settings-tab-about').click();
      const history = page.getByRole('list', { name: 'CodeGhost 历史版本更新记录' });
      const latest = await history.locator('li strong').first().textContent();
      assert.equal(await history.locator('li').count(), 20);
      const pager = page.getByRole('navigation', { name: '历史版本分页' });
      await pager.getByRole('button', { name: '下一页', exact: true }).click();
      assert.notEqual(await history.locator('li strong').first().textContent(), latest);
      await pager.getByRole('button', { name: '上一页', exact: true }).click();
      assert.equal(await history.locator('li strong').first().textContent(), latest);
      await pager.getByRole('button', { name: '最早版本', exact: true }).click();
      assert.equal(await history.locator('li strong').last().textContent(), 'v0.0.0.1');
      await pager.getByRole('button', { name: '最新版本', exact: true }).click();
      assert.equal(await history.locator('li strong').first().textContent(), latest);
    }
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: false } }));
    await page.getByRole('separator', { name: '调整会话侧栏宽度' }).press('Home');
    await page.getByRole('separator', { name: '调整审查侧栏宽度' }).press('Home');
    await page.getByRole('button', { name: '上下文用量', exact: true }).click();
    await page.locator('#context-popover-title').waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Shift+p');
    await page.getByRole('combobox', { name: '搜索命令' }).fill('设置上下文上限');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: '对话上限' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
  });
  if (!baseline) await check('查看长历史与回到最新只更新滚动控件，显式定位仍可用', async () => {
    const before = await counts();
    const scroll = page.locator('.chat-scroll');
    await scroll.evaluate(element => { element.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 })); element.scrollTop = 0; });
    await page.getByRole('button', { name: '回到最新消息', exact: true }).waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('codeghost:scroll-to-latest')));
    await page.waitForFunction(() => { const element = document.querySelector('.chat-scroll');
      return element.scrollHeight - element.clientHeight - element.scrollTop < 8; });
    await scroll.evaluate(element => { element.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 })); element.scrollTop = 0; });
    await page.getByRole('button', { name: '回到最新消息', exact: true }).click();
    await page.waitForFunction(() => { const element = document.querySelector('.chat-scroll');
      return element.scrollHeight - element.clientHeight - element.scrollTop < 8; });
    if (!coverage) assert.equal((await counts()).Chat - before.Chat, 0);
  });
  if (!baseline) await check('拖宽边界、相同宽度和拖动中收起保留最终值', async () => {
    for (const side of ['left', 'right']) {
      await page.getByRole('separator', { name: side === 'left' ? '调整审查侧栏宽度' : '调整会话侧栏宽度' }).press('Home');
      const separator = page.getByRole('separator', { name: side === 'left' ? '调整会话侧栏宽度' : '调整审查侧栏宽度' });
      await separator.focus(); await separator.press('Home');
      await separator.press(side === 'left' ? 'ArrowRight' : 'ArrowLeft');
      assert.equal(await separator.getAttribute('aria-valuenow'), side === 'left' ? '190' : '270');
      await separator.press('End'); await separator.press('Home');
      await page.evaluate(() => window.__interaction.flush());
      const writes = await page.evaluate(() => window.__interactionBackend.writes.length);
      await separator.press('Home'); await separator.press('Enter');
      await page.evaluate(() => window.__interaction.flush());
      assert.equal(await page.evaluate(() => window.__interactionBackend.writes.length), writes);
      const result = await page.evaluate(async side => {
        const separator = document.querySelector('[aria-label="' + (side === 'left' ? '调整会话侧栏宽度' : '调整审查侧栏宽度') + '"]');
        const maximum = separator.getAttribute('aria-valuemax');
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10 }));
        separator.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: side === 'left' ? 5000 : -5000 }));
        window.dispatchEvent(new MouseEvent('mouseup'));
        await window.__interaction.flush();
        return { actual: window.__interactionBackend.disk.get('codeghost.' + side + 'Width'), maximum };
      }, side);
      assert.equal(result.actual, result.maximum);
    }
    await page.getByRole('separator', { name: '调整审查侧栏宽度' }).press('Home');
    await page.evaluate(async () => {
      const separator = document.querySelector('[aria-label="调整会话侧栏宽度"]');
      separator.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: Number(separator.getAttribute('aria-valuenow')) }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 315 }));
      window.__interaction.dispatch({ type: 'TOGGLE_SIDEBAR', payload: { side: 'left' } });
      await new Promise(resolve => requestAnimationFrame(resolve));
      await window.__interaction.flush();
    });
    assert.equal(await page.evaluate(() => window.__interactionBackend.disk.get('codeghost.leftWidth')), '315');
    await page.locator('[aria-controls="sidebar-panel"]').click();
    assert.equal(await page.getByRole('separator', { name: '调整会话侧栏宽度' }).getAttribute('aria-valuenow'), '315');
    await page.getByRole('separator', { name: '调整会话侧栏宽度' }).press('Home');
    await page.getByRole('separator', { name: '调整审查侧栏宽度' }).press('Home');
  });
  if (!baseline) await check('命令面板、模型设置、对话选模与本地工具可打开，不跳素材页或丢草稿', async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('codeghost:command-palette')));
    await page.getByRole('dialog', { name: '命令面板', exact: true }).waitFor();
    await page.getByRole('combobox', { name: '搜索命令' }).fill('侧栏');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { modalModels: true } }));
    await page.getByRole('button', { name: '返回工作区', exact: true }).first().click();
    await page.evaluate(() => window.dispatchEvent(new Event('codeghost:generation-studio')));
    assert.equal(await page.getByRole('main', { name: '素材生成工作台', exact: true }).count(), 0);
    assert.equal(await page.getByRole('dialog', { name: '生成素材', exact: true }).count(), 0);
    await measure('conversation-model-picker', 'selector:.sel-model');
    assert.equal(await page.locator('#review-panel').isVisible(), true);
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
    for (const [event, close] of [['maker', '关闭工具制作'], ['library', '关闭工具库'],
      ['maintenance', '关闭维护'], ['transfer', '关闭开放资产']]) {
      await page.evaluate(event => window.dispatchEvent(new CustomEvent('codeghost:local-tool-' + event,
        { detail: event === 'maintenance' ? { registrationId: 'a'.repeat(64) } : {} })), event);
      await page.getByRole('alert').filter({ hasText: '合成性能场景不访问本地工具资产' }).waitFor();
      await page.getByRole('button', { name: close, exact: true }).click();
      if (event === 'maintenance' || event === 'transfer') await page.getByRole('button', { name: '关闭工具库', exact: true }).click();
    }
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { exec: 'plan', model: '' } }));
    assert.match(await page.locator('.cg-execution-trigger').textContent(), /先出计划/);
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { exec: 'fullauto', model: 'fixture-model' } }));
    assert.match(await page.locator('.cg-execution-trigger').textContent(), /放手去做/);
    assert.equal(await page.locator('#chatInput').inputValue(), '性能回归保留的草稿');
  });
  report.unknown = await page.evaluate(() => window.__interactionBackend.unknown);
  assert.deepEqual(report.unknown, []);
  await page.screenshot({ path: path.join(output, 'desktop.png') });
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
  }
  assert.deepEqual(timingFailures, []);
} catch (error) {
  report.status = 'failed'; report.failure = String(error.stack ?? error);
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => undefined);
  process.exitCode = 1;
} finally {
  if (page) report.unknown = await page.evaluate(() => window.__interactionBackend?.unknown).catch(() => []);
  if (coverage && page) await writeFile(path.join(output, 'v8-coverage.json'), JSON.stringify(await page.coverage.stopJSCoverage()));
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context?.close(); await browser?.close(); await server?.close();
  console.log(JSON.stringify({ status: report.status, output, metrics: report.metrics, failure: report.failure }, null, 2));
}
