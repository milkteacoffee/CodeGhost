import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkDesktopFeedback({ page, check, output }) {
  const settle = () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const deadline = performance.now() + 9000;
    while (true) {
      const transitions = document.getAnimations().filter(animation => animation.constructor.name === 'CSSTransition' && (animation.playState === 'running' || animation.pending));
      if (!transitions.length) return;
      if (performance.now() >= deadline) throw new Error('界面过渡未结束：' + JSON.stringify(transitions.map(animation => ({ property: animation.transitionProperty, state: animation.playState, target: animation.effect?.target?.className }))));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  const picker = page.getByRole('dialog', { name: '选择归属项目', exact: true });
  const openPicker = async () => {
    await page.getByRole('button', { name: '更多会话操作', exact: true }).click();
    await page.getByRole('menuitem', { name: /归入项目对话|更换归属项目/ }).click();
    await picker.waitFor();
  };
  await check('自动重试提示与输入框同轴居中，停止等待仍能取消请求', async () => {
    await page.evaluate(() => {
      window.__retrySavedFetch = window.fetch;
      window.fetch = async (input, init) => String(input) === 'https://relay.example.test/v1/chat/completions'
        ? Promise.reject(new TypeError('Failed to fetch'))
        : window.__retrySavedFetch(input, init);
    });
    const input = page.getByRole('textbox', { name: '任务输入框', exact: true }); await input.fill('合成重试布局检查，不执行工具'); await input.press('Enter');
    const notice = page.locator('.retry-wait-notice'); await notice.waitFor();
    const alignment = await notice.evaluate(element => {
      const rect = element.getBoundingClientRect(), chat = element.closest('main').getBoundingClientRect();
      return { offset: Math.abs(rect.x + rect.width / 2 - chat.x - chat.width / 2), width: rect.width, available: chat.width };
    });
    assert.ok(alignment.offset < 2 && alignment.width <= alignment.available, JSON.stringify(alignment));
    await page.screenshot({ path: path.join(output, 'retry-centered.png') });
    await notice.getByRole('button', { name: '停止等待', exact: true }).click(); await notice.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !window.__models.snapshot().sessions.work.some(session => session.status === 'run'));
    await page.evaluate(() => { window.fetch = window.__retrySavedFetch; });
  });
  await page.evaluate(() => {
    const api = window.__models;
    api.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'fixture-conversation', patch: { workspaceKind: 'default', workspacePath: 'D:/fixture/ordinary' } } });
    api.dispatch({ type: 'SET', payload: { sessionId: 'fixture-conversation', sidebarCollapsed: false, reviewCollapsed: true } });
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__projectPicker = { original, selected: null, failure: false, calls: [] };
    const invoke = async (command, args = {}) => {
      const fixture = window.__projectPicker;
      if (command === 'plugin:dialog|open') return fixture.selected;
      if (command === 'set_workspace_root') {
        fixture.calls.push(args.path);
        if (fixture.failure) throw Error('合成目录不可用');
        if (fixture.delayed) return new Promise(resolve => { fixture.resolve = () => resolve({ path: args.path, name: '合成目标', has_git: false }); });
      }
      return original(command, args);
    };
    window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  });
  await check('归入项目先选目标；取消、Esc与浏览取消都保留原会话', async () => {
    await openPicker();
    assert.equal(await picker.getByRole('button', { name: '归入所选项目', exact: true }).isDisabled(), true);
    assert.ok(await picker.getByRole('radio').count() >= 2);
    await picker.getByRole('button', { name: '选择其他文件夹…', exact: true }).click();
    assert.equal(await picker.getByRole('button', { name: '归入所选项目', exact: true }).isDisabled(), true);
    await page.keyboard.press('Escape'); await picker.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation').workspaceKind), 'default');
    await openPicker(); await picker.getByRole('radio').first().check();
    await picker.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation').workspacePath), 'D:/fixture/ordinary');
  });
  await check('所选项目经目录授权后归组，完整消息不丢失且可更换项目', async () => {
    const before = await page.evaluate(() => JSON.stringify(window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation').messages));
    await openPicker();
    const target = picker.getByRole('radio').first(); const selected = await target.inputValue(); await target.check();
    await page.screenshot({ path: path.join(output, 'project-picker.png') });
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click(); await picker.waitFor({ state: 'hidden' });
    const session = await page.evaluate(() => window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation'));
    assert.equal(session.workspaceKind, 'project'); assert.equal(session.workspacePath, selected); assert.equal(JSON.stringify(session.messages), before);
    await openPicker();
    await page.evaluate(() => { window.__projectPicker.selected = 'E:/fixture/new-target'; });
    await picker.getByRole('button', { name: '选择其他文件夹…', exact: true }).click();
    await picker.getByText('E:/fixture/new-target', { exact: true }).waitFor();
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click(); await picker.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation').workspacePath), 'E:/fixture/new-target');
  });
  await check('目录失败可重试；切换会话后迟到结果不会把新会话归组', async () => {
    await openPicker(); await picker.getByRole('radio').first().check();
    await page.evaluate(() => { window.__projectPicker.failure = true; });
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click();
    await picker.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(() => window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation').workspacePath), 'E:/fixture/new-target');
    await page.evaluate(() => { window.__projectPicker.failure = false; window.__projectPicker.delayed = true; });
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__projectPicker.resolve));
    assert.equal(await picker.getByRole('button', { name: '关闭项目选择', exact: true }).isDisabled(), true);
    const before = await page.evaluate(() => {
      const session = window.__models.snapshot().sessions.work.find(item => item.id === 'project-one');
      window.__models.dispatch({ type: 'SET', payload: { sessionId: session.id } }); return JSON.stringify(session);
    });
    await picker.waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.__projectPicker.delayed = false; window.__projectPicker.resolve(); }); await settle();
    assert.equal(await page.evaluate(() => JSON.stringify(window.__models.snapshot().sessions.work.find(item => item.id === 'project-one'))), before);
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { sessionId: 'fixture-conversation' } }));
  });
  await check('项目选择空列表、浏览失败、确认异常和失败重试均有可恢复状态', async () => {
    await page.evaluate(async () => {
      const { mountProjectPickerFixture } = await import('/src/__tests__/session-project-picker.browser.tsx');
      window.__isolatedPicker = mountProjectPickerFixture();
    });
    await picker.getByText('还没有项目，请选择项目文件夹。', { exact: true }).waitFor();
    await page.evaluate(() => { window.__isolatedPicker.fixture.browseFailure = true; });
    await picker.getByRole('button', { name: '选择其他文件夹…', exact: true }).click();
    await picker.getByRole('alert').filter({ hasText: '合成浏览失败' }).waitFor();
    await page.evaluate(() => { window.__isolatedPicker.fixture.browseFailure = false; window.__isolatedPicker.fixture.confirmFailure = true; });
    await picker.getByRole('button', { name: '选择其他文件夹…', exact: true }).click();
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click();
    await picker.getByRole('alert').filter({ hasText: '合成归属失败' }).waitFor();
    await page.evaluate(() => { window.__isolatedPicker.fixture.confirmFailure = false; });
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click();
    await picker.getByRole('alert').filter({ hasText: '未更改项目' }).waitFor();
    await page.evaluate(() => { window.__isolatedPicker.fixture.applied = true; });
    await picker.getByRole('button', { name: '归入所选项目', exact: true }).click();
    await page.waitForFunction(() => window.__isolatedPicker.fixture.dismissed === 1);
    await page.evaluate(() => window.__isolatedPicker.dispose());
  });
  const contrastAudit = async () => page.evaluate(() => {
    const numbers = color => (color.match(/[0-9.]+/g) || []).map(Number);
    const luminance = color => numbers(color).slice(0, 3).map(channel => { const value = channel / 255; return value <= .04045 ? value / 12.92 : Math.pow((value + .055) / 1.055, 2.4); }).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
    const failures = [];
    for (const button of document.querySelectorAll('button:not(:disabled)')) {
      if (!button.getClientRects().length || !button.querySelector('svg') || button.textContent.trim()) continue;
      const icon = button.querySelector('svg'), use = icon.querySelector('use'), reference = use?.getAttribute('href') || use?.getAttribute('xlink:href');
      if (reference && !document.querySelector(reference)) { failures.push({ label: button.getAttribute('aria-label'), missing: reference }); continue; }
      let parent = button, background = '';
      while (parent) { const color = getComputedStyle(parent).backgroundColor; if ((numbers(color)[3] ?? 1) === 1) { background = color; break; } parent = parent.parentElement; }
      if (!background) background = getComputedStyle(document.getElementById('app')).getPropertyValue('--canvas');
      if (background.startsWith('#')) { const channels = background.slice(1).match(/../g).map(channel => parseInt(channel, 16)); background = 'rgb(' + channels.join(',') + ')'; }
      const first = luminance(getComputedStyle(icon).color), second = luminance(background), ratio = (Math.max(first, second) + .05) / (Math.min(first, second) + .05);
      if (ratio < 3) failures.push({ label: button.getAttribute('aria-label') || button.className, ratio, foreground: getComputedStyle(icon).color, background });
    }
    return failures;
  });
  await check('六组明暗自定义配色下，窗口与工作区图标清晰，关闭悬浮保持红底白叉', async () => {
    for (const [themeMode, themeColor, accentColor] of [['light', '#ffffff', '#ffffff'], ['dark', '#111111', '#000000'], ['minimal', '#111111', '#3ec6ff'], ['custom', '#ffffff', '#ffff00'], ['custom', '#050505', '#050505'], ['custom', '#285385', '#ff55cc']]) {
      await page.evaluate(patch => window.__models.dispatch({ type: 'SET', payload: patch }), { themeMode, themeColor, accentColor }); await settle();
      assert.deepEqual(await contrastAudit(), [], themeMode + ' ' + themeColor);
      const close = page.locator('.win-btn--close'); await close.hover();
      await settle();
      const style = await close.evaluate(element => ({ color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor }));
      assert.equal(style.color, 'rgb(255, 255, 255)'); assert.equal(style.background, 'rgb(201, 43, 53)');
      assert.deepEqual(await contrastAudit(), []);
      await page.mouse.move(0, 0);
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '设置', exact: true });
      for (const tab of ['通用', '模型', '用量', 'Agent 与 Skills', '联网搜索', '帮助与诊断', '意见反馈', '关于']) {
        await settings.getByRole('tab', { name: tab, exact: true }).click(); await settle();
        assert.deepEqual(await contrastAudit(), [], themeMode + ' / ' + tab);
      }
      const dismiss = settings.getByRole('button', { name: '关闭窗口', exact: true });
      await dismiss.focus();
      await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
      assert.notEqual(await dismiss.evaluate(element => getComputedStyle(element).outlineStyle), 'none');
      await dismiss.click();
    }
    await page.screenshot({ path: path.join(output, 'custom-theme-icons.png') });
  });
  await check('设置按钮不挤压，输出风格与记忆日期有间距；MCP 操作集中', async () => {
    await page.evaluate(async () => {
      const { persistentStorage, flushPersistentKv } = await import('/src/api/persistentKv.ts');
      const { projectMemoryWorkspaceKey } = await import('/src/api/projectMemory.ts');
      const workspace = projectMemoryWorkspaceKey(window.__models.snapshot().workspacePath);
      persistentStorage.setItem('codeghost.daily-memory.v1', JSON.stringify([{ id: 'feedback-memory', sessionId: 'fixture-conversation', workspace, day: '2026-11-12', updatedAt: '2026-11-12T08:00:00Z', text: '已确认：保留项目配置。' }]));
      persistentStorage.setItem('codeghost.usage-ledger.v1', JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 }));
      await flushPersistentKv();
      window.__models.dispatch({ type: 'SET', payload: { themeMode: 'light', accentColor: '#3ec6ff', textSize: 'large' } });
    });
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await page.getByRole('tab', { name: 'Agent 与 Skills', exact: true }).click();
    const memoryGroup = settings.locator('.agent-settings-group').filter({ has: page.locator('summary', { hasText: '记忆与规则' }) });
    if (await memoryGroup.getAttribute('open') === null) await memoryGroup.locator(':scope > summary').click();
    await settings.locator('.daily-memory-settings .custom-skill-card summary').first().click();
    const memoryButtons = settings.locator('.daily-memory-settings .settings-actions .btn');
    for (const width of [1440, 1100]) {
      await page.setViewportSize({ width, height: 960 }); await settle();
      for (const button of await memoryButtons.all()) assert.equal(await button.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
      const gap = await settings.locator('.settings-field-inline').evaluate(element => getComputedStyle(element).gap); assert.equal(gap, '12px');
      await settings.screenshot({ path: path.join(output, 'settings-memory-' + width + '.png') });
    }
    await settings.getByRole('button', { name: '整理为永久记忆', exact: true }).click();
    assert.equal(await settings.getByRole('button', { name: '取消', exact: true }).evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
    await settings.getByRole('button', { name: '取消', exact: true }).click();
    const advanced = settings.getByRole('switch', { name: '高级功能', exact: true }); if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
    await page.getByRole('tab', { name: 'MCP Servers', exact: true }).click();
    assert.equal(await settings.locator('.settings-connector-toolbar .settings-actions .btn').count(), 2);
    await settings.getByRole('button', { name: '浏览连接器目录', exact: true }).click(); await settings.locator('.preset-catalog').waitFor();
    await settings.getByRole('button', { name: '收起连接器目录', exact: true }).click();
    await settings.getByRole('button', { name: '添加 MCP Server', exact: true }).click();
    assert.ok(await settings.locator('.mcp-server-card').count() > 0);
    await settings.screenshot({ path: path.join(output, 'settings-mcp.png') });
    await page.getByRole('tab', { name: '用量', exact: true }).click();
    await settings.locator('summary', { hasText: '每日已计价花费' }).click(); await settings.getByText('暂无请求记录', { exact: true }).waitFor();
    await settings.screenshot({ path: path.join(output, 'usage-empty.png') });
    await settings.getByRole('button', { name: '关闭窗口', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 960 });
  });
}
