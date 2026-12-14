import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkReconnectUi({ page, check, output }) {
  await check('工具制作仅在高级Agent设置，常用导航前置', async () => {
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
    if (await advanced.getAttribute('aria-checked') === 'true') await advanced.click();
    const titles = await page.getByRole('tablist', { name: '设置分类' }).getByRole('tab').allTextContents();
    assert.deepEqual(titles.slice(0, 8), ['通用', '模型', '用量', 'Agent 与 Skills', '联网搜索', '帮助与诊断', '意见反馈', '关于']);
    await page.getByRole('tab', { name: 'Agent 与 Skills', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '制作本地小工具', exact: true }).count(), 0);
    await advanced.click();
    assert.equal(await page.getByRole('button', { name: '制作本地小工具', exact: true }).isVisible(), false);
    await page.locator('.agent-settings-group > summary').filter({ hasText: '执行与缓存' }).click();
    assert.equal(await page.getByRole('button', { name: '制作本地小工具', exact: true }).isVisible(), true);
    assert.equal(await page.getByRole('button', { name: '我的本地小工具', exact: true }).isVisible(), true);
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    assert.equal(await page.locator('.topbar').getByRole('button', { name: '制作本地小工具', exact: true }).count(), 0);
  });
  await check('常用设置长说明默认折叠且可展开，错误与确认不隐藏', async () => {
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    for (const title of ['通用', 'Agent 与 Skills', '用量', '帮助与诊断', '意见反馈', '关于']) {
      await page.getByRole('tab', { name: title, exact: true }).click();
      if (title === '意见反馈') { const consent = page.getByRole('checkbox', { name: /同意发送反馈/ }); await consent.check(); await consent.uncheck(); }
      if (title === 'Agent 与 Skills') {
        for (const summary of await page.locator('.agent-settings-group > summary').all()) {
          if (!await summary.evaluate(element => element.parentElement.open)) await summary.click();
        }
      }
      if (title === '用量') {
        for (const summary of await page.locator('.usage-overview .settings-disclosure > summary').all()) {
          if (await summary.isVisible() && !await summary.evaluate(element => element.parentElement.open)) await summary.click();
        }
      }
      const details = page.getByRole('dialog', { name: '设置', exact: true }).locator('.help-details');
      for (const detail of await details.all()) {
        assert.equal(await detail.getAttribute('open'), null);
        await detail.locator(':scope > summary').click();
        assert.equal(await detail.locator('.help-details-content').isVisible(), true);
        await detail.locator(':scope > summary').click();
      }
    }
    await page.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: path.join(output, 'settings-short-explanations.png') });
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
  });
  await check('后台下载与品牌名称不重叠，桌面125%缩放仍可操作', async () => {
    await page.evaluate(() => window.__models.showUpdate({ status: 'downloading', progress: { phase: 'downloading', received: 86, total: 100, sha256: 'fixture' }, message: '合成后台下载' }));
    for (const [width, height, zoom, theme] of [[1440, 960, 1, 'dark'], [1280, 900, 1.25, 'light'], [1120, 800, 1, 'dark']]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(({ zoom, theme }) => { document.body.style.zoom = String(zoom); window.__models.dispatch({ type: 'SET', payload: { themeMode: theme } }); }, { zoom, theme });
      await page.getByRole('button', { name: '查看后台更新', exact: true }).waitFor();
      const brand = await page.locator('.topbar .brand').boundingBox();
      const notice = await page.locator('.update-notice-trigger').boundingBox();
      assert.ok(brand && notice && brand.x + brand.width <= notice.x, JSON.stringify({ width, zoom, brand, notice }));
      assert.ok(notice.x + notice.width <= width);
      await page.getByRole('button', { name: '查看后台更新', exact: true }).click();
      assert.equal(await page.getByRole('region', { name: '后台更新详情' }).isVisible(), true);
      await page.getByRole('button', { name: '最小化更新', exact: true }).click();
      await page.screenshot({ path: path.join(output, 'reconnect-topbar-' + width + '.png') });
    }
    for (const change of [{ status: 'downloading', progress: undefined }, { status: 'downloading', progress: { phase: 'verifying', received: 100, total: 100, sha256: 'fixture' } }, { status: 'ready' }]) {
      await page.evaluate(change => window.__models.showUpdate(change), change);
      assert.equal(await page.getByRole('button', { name: '查看后台更新', exact: true }).isVisible(), true);
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => { document.body.style.zoom = '1'; window.__models.showUpdate({ status: 'idle' }); });
  });
  await check('原位编辑取消保留原文及输入框草稿', async () => {
    const composer = page.getByRole('textbox', { name: '任务输入框', exact: true });
    await composer.fill('保留这个未发送的草稿');
    await page.getByRole('button', { name: '编辑并重发', exact: true }).first().click();
    await page.getByRole('textbox', { name: '消息内容', exact: true }).press('Escape');
    await page.getByRole('button', { name: '编辑并重发', exact: true }).first().click();
    const editor = page.getByRole('form', { name: '编辑当前消息', exact: true });
    const messageInput = editor.getByRole('textbox', { name: '消息内容', exact: true });
    await messageInput.press('Shift+Enter');
    await messageInput.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })));
    assert.equal(await editor.isVisible(), true);
    await messageInput.fill('取消的修改');
    assert.equal(await composer.inputValue(), '保留这个未发送的草稿');
    assert.equal(await editor.evaluate(element => Boolean(element.closest('.msg-user .bubble'))), true);
    await page.screenshot({ path: path.join(output, 'inline-message-editor.png') });
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await composer.inputValue(), '保留这个未发送的草稿');
    assert.equal(await page.locator('.msg-user .response-markdown').first().innerText(), '合成历史');
  });
  await check('原位编辑发送及单条重试直接进入同会话，不覆盖输入草稿', async () => {
    await page.evaluate(() => {
      window.__CODEGHOST_TEST__ = true;
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const syntheticInvoke = async (command, args) => {
        if (command === 'read_project_instructions') return [];
        if (command === 'workspace_lock_acquire') return 'fixture-lease';
        if (command === 'workspace_lock_release') return null;
        return invoke(command, args);
      };
      window.__TAURI_INTERNALS__.invoke = syntheticInvoke;
      window.__TAURI__.core.invoke = syntheticInvoke;
      const original = window.fetch.bind(window);
      window.__chatRequests = [];
      window.fetch = async (input, init) => {
        const url = String(input);
        if (['https://relay.example.test/v1/chat/completions', 'https://next.example.test/v1/chat/completions'].includes(url)) {
          window.__chatRequests.push(JSON.parse(String(init.body)));
          if (window.__chatMode === 'length-once') { window.__chatMode = ''; return new Response('data: {"choices":[{"delta":{"content":"未完成"},"finish_reason":"length"}]}\n\n'); }
          if (window.__chatMode === 'hold') { window.__chatMode = ''; await new Promise(resolve => { window.__completeChat = resolve; }); }
          if (window.__chatMode === 'reconnect-once') { window.__chatMode = ''; throw new TypeError('Failed to fetch'); }
          return new Response('data: {"choices":[{"delta":{"content":"连接已恢复。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        }
        return original(input, init);
      };
      window.__models.dispatch({ type: 'SET', payload: { providerId: 'oneapi-fixture', model: 'fixture-chat', thinking: false, defaultWorkspacePath: 'D:/fixture/interaction-project' } });
      window.__models.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: 'fixture-conversation', patch: { workspacePath: 'D:/fixture/interaction-project' } } });
    });
    await page.getByRole('button', { name: '编辑并重发', exact: true }).first().click();
    const text = '只回复连接已恢复，不要修改文件';
    await page.getByRole('textbox', { name: '消息内容', exact: true }).fill(text);
    await page.getByRole('textbox', { name: '消息内容', exact: true }).press('Control+Enter');
    await page.waitForFunction(text => window.__models.snapshot().sessions.work[0].messages.some(message => message.t === 'user' && message.text === text), text);
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue(), '保留这个未发送的草稿');
    const before = await page.evaluate(() => window.__models.snapshot().sessions.work[0].messages.filter(message => message.t === 'user').length);
    await page.getByRole('button', { name: '重试此消息', exact: true }).last().click();
    await page.waitForFunction(before => window.__models.snapshot().sessions.work[0].messages.filter(message => message.t === 'user').length === before + 1, before);
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    assert.ok(await page.evaluate(() => window.__chatRequests.length >= 2), JSON.stringify(await page.evaluate(() => ({ unknown: window.__interactionBackend.unknown, messages: window.__models.snapshot().sessions.work[0].messages.filter(message => message.t === 'agent').map(message => ({ text: message.text, failure: message.failure })) }))));
    assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).inputValue(), '保留这个未发送的草稿');
    await page.screenshot({ path: path.join(output, 'single-message-retry.png') });
  });
  await check('普通发送与队列沿用原上下文，失败消息可直接重试且保留新草稿', async () => {
    const composer = page.getByRole('textbox', { name: '任务输入框', exact: true });
    await page.getByRole('button', { name: '引用消息', exact: true }).first().click();
    await page.evaluate(() => { window.__chatMode = 'hold'; });
    await composer.fill('普通文本任务，只需回复，不修改文件'); await composer.press('Enter');
    await page.waitForFunction(() => Boolean(window.__completeChat));
    await composer.fill('队列文本任务，只需回复，不修改文件'); await composer.press('Enter');
    await page.waitForFunction(() => document.body.textContent.includes('队列文本任务'));
    await page.evaluate(() => { window.__completeChat(); delete window.__completeChat; });
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].messages.some(message => message.t === 'user' && message.text === '队列文本任务，只需回复，不修改文件'));
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    await page.evaluate(() => { window.__chatMode = 'length-once'; });
    await composer.fill('失败后可重试的文本任务'); await composer.press('Enter');
    const retry = page.getByRole('button', { name: '检查后重试', exact: true }).last(); await retry.waitFor();
    await composer.fill('失败后也要保留的新草稿'); await retry.click();
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    assert.equal(await composer.inputValue(), '失败后也要保留的新草稿');
    await page.evaluate(() => { window.__chatMode = 'reconnect-once'; });
    await composer.fill('展示断联自动重连，只需回复'); await composer.press('Enter');
    await page.getByText('连接中断，正在自动重连。', { exact: true }).waitFor();
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    assert.equal(await page.getByText('连接中断，正在自动重连。', { exact: true }).count(), 0);
  });
}
