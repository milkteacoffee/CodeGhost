import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkSettingsRefinement({ page, check, output, choose }) {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => {
    document.body.style.zoom = '1';
    window.__models.dispatch({ type: 'SET', payload: { themeMode: 'dark' } });
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__refinement = { account: { loggedIn: false }, selection: null, calls: [], submissions: [], mode: 'failure' };
    const invoke = async (command, args = {}) => {
      const fixture = window.__refinement;
      fixture.calls.push(command);
      if (command === 'get_account_status') {
        if (fixture.account === 'error') throw Error('合成登录状态读取失败');
        return fixture.account;
      }
      if (command === 'open_account_login') { if (fixture.loginError) throw Error('合成登录失败'); return null; }
      if (command === 'plugin:dialog|open') {
        if (fixture.selection === 'error') throw Error('合成文件选择失败');
        return fixture.selection;
      }
      if (command === 'detect_web_browsers') return [
        { id: 'edge', name: 'Microsoft Edge', path: 'C:/Synthetic/Edge/msedge.exe', source: 'system' },
        { id: 'chrome', name: 'Google Chrome', path: 'C:/Synthetic/Chrome/chrome.exe', source: 'user' },
      ];
      if (command === 'submit_feedback') {
        fixture.submissions.push(args.input);
        if (fixture.mode === 'failure') throw Error('合成网络断开，请重试');
        if (fixture.mode === 'pending') return new Promise(resolve => { fixture.resolve = resolve; });
        return { id: 'synthetic-feedback-receipt' };
      }
      return original(command, args);
    };
    window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  });
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  const general = () => page.getByRole('tab', { name: '通用', exact: true });
  await general().click();
  const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
  if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
  await check('通用设置按需展开，重复更新入口移除且关于仍可检查', async () => {
    assert.deepEqual(await page.locator('.settings-content > .settings-disclosure > summary').allTextContents(), ['浏览器与文件位置', '执行资源', '语言与文化标准']);
    for (const details of await page.locator('.settings-content > .settings-disclosure').all()) assert.equal(await details.getAttribute('open'), null);
    assert.equal(await page.getByRole('button', { name: '配置浏览器', exact: true }).isVisible(), false);
    await choose('button[aria-label="界面模式"]', '自定义');
    await page.locator('input[type="color"]').first().fill('#3ec6ff');
    await page.locator('input[type="color"]').last().fill('#202933');
    assert.equal(await page.evaluate(() => window.__models.snapshot().themeColor), '#202933');
    await choose('button[aria-label="界面模式"]', '深色');
    assert.equal(await dialog.getByRole('button', { name: '自动检查更新', exact: true }).count(), 0);
    assert.equal(await dialog.getByText('版本状态', { exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: '立即检查更新', exact: true }).count(), 0);
    await page.getByRole('tab', { name: '关于', exact: true }).click();
    const action = dialog.getByRole('button', { name: '检查更新', exact: true });
    await action.waitFor();
    assert.equal(await action.count(), 1);
    await general().click();
    await page.locator('.settings-content > .settings-disclosure > summary').filter({ hasText: '浏览器与文件位置' }).click();
    await page.evaluate(() => { window.__refinement.selection = 'D:/fixture/interaction-project'; });
    await page.getByRole('button', { name: '选择默认项目文件夹', exact: true }).click();
    await page.getByRole('button', { name: '清除默认项目文件夹', exact: true }).waitFor();
    await page.getByRole('button', { name: '清除默认项目文件夹', exact: true }).click();
    await page.getByRole('button', { name: '清除默认项目文件夹', exact: true }).waitFor({ state: 'hidden' });
    await page.locator('.settings-content > .settings-disclosure > summary').filter({ hasText: '执行资源' }).click();
    await page.getByRole('spinbutton', { name: 'Agent 内存上限 MiB', exact: true }).fill('4096');
    await page.getByRole('button', { name: '应用内存上限', exact: true }).click();
    await page.getByRole('button', { name: '应用内存上限', exact: true }).waitFor({ state: 'visible' });
  });
  await check('浏览器检测有显式按钮，Edge与Chrome均需确认，取消不保存', async () => {
    const before = await page.evaluate(async () => (await import('/src/api/webBrowser.ts')).getWebBrowserChoice() ?? null);
    await page.getByRole('button', { name: '配置浏览器', exact: true }).click();
    const browserDialog = page.getByRole('dialog', { name: '确认网页浏览器配置', exact: true });
    await browserDialog.getByRole('radio', { name: /Microsoft Edge/ }).waitFor();
    await browserDialog.getByRole('radio', { name: /Microsoft Edge/ }).check();
    await browserDialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await page.evaluate(async () => (await import('/src/api/webBrowser.ts')).getWebBrowserChoice() ?? null), before);
    for (const [name, expected] of [['Microsoft Edge', 'edge'], ['Google Chrome', 'chrome']]) {
      await page.getByRole('button', { name: '配置浏览器', exact: true }).click();
      await browserDialog.getByRole('radio', { name: new RegExp(name) }).check();
      await browserDialog.getByRole('button', { name: '确认配置', exact: true }).click();
      await browserDialog.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(async () => (await import('/src/api/webBrowser.ts')).getWebBrowserChoice()?.browser), expected);
      assert.ok((await page.locator('.web-browser-setting').innerText()).includes(name));
    }
  });
  await check('语言增强默认精简，技术栈与术语可展开编辑，警告和保存不丢失', async () => {
    const locale = page.locator('.locale-settings');
    await locale.locator(':scope > summary').click();
    assert.equal(await locale.getByRole('checkbox', { includeHidden: true }).count(), 12);
    assert.equal(await locale.getByRole('checkbox', { includeHidden: true }).first().isVisible(), false);
    await choose('[aria-label="增强模式"]', '关闭');
    assert.match(await locale.locator('.locale-cost').innerText(), /0 字符 · 约 0 Token/);
    await choose('[aria-label="增强模式"]', '严格');
    const automatic = locale.getByRole('switch', { name: '自动按供应商启用', exact: true });
    await automatic.click(); await automatic.click();
    const stacks = locale.locator('.settings-disclosure > summary').filter({ hasText: '国内技术栈' });
    await stacks.click();
    const stack = locale.getByRole('checkbox', { name: '微信小程序', exact: true });
    await stack.check(); assert.ok((await stacks.innerText()).includes('已选 1 项'));
    await stack.uncheck(); await stack.check();
    await locale.locator('.settings-disclosure > summary').filter({ hasText: '自定义术语' }).click();
    const add = locale.getByRole('button', { name: '新增术语', exact: true });
    await add.click(); await add.click();
    await locale.getByRole('textbox', { name: '推荐中文', exact: true }).first().fill('事务');
    await locale.getByRole('textbox', { name: '英文术语', exact: true }).first().fill('term-2');
    await locale.getByRole('textbox', { name: '英文术语', exact: true }).first().blur();
    assert.match(await locale.getByRole('alert').innerText(), /重复/);
    await locale.getByRole('button', { name: '删除 term-1', exact: true }).click();
    await add.click();
    assert.equal(await locale.getByRole('textbox', { name: '英文术语', exact: true }).last().inputValue(), 'term-3');
    await locale.getByRole('textbox', { name: '英文术语', exact: true }).last().fill('transaction');
    await locale.getByRole('textbox', { name: '英文术语', exact: true }).last().blur();
    await locale.getByRole('textbox', { name: '推荐中文', exact: true }).last().fill('事务');
    await choose('[aria-label="增强模式"]', '标准');
    const saved = await page.evaluate(async () => (await import('/src/api/localeEnhancementStore.ts')).getLocaleEnhancementConfig());
    assert.equal(saved.glossaryOverrides.transaction, '事务'); assert.deepEqual(saved.stacks, ['wechat-miniprogram']);
    await advanced.click(); await advanced.click();
    assert.equal(await locale.getAttribute('open'), null);
    assert.deepEqual(await page.evaluate(async () => (await import('/src/api/localeEnhancementStore.ts')).getLocaleEnhancementConfig()), saved);
    await locale.locator(':scope > summary').click();
    await dialog.screenshot({ path: path.join(output, 'settings-language-refined.png') });
  });
  await check('反馈表单明确下一步，登录异常、附件选取、去重及五附件上限可恢复', async () => {
    await page.getByRole('tab', { name: '意见反馈', exact: true }).click();
    const feedback = page.locator('.feedback-settings');
    await feedback.getByRole('button', { name: '登录账号', exact: true }).waitFor();
    assert.match(await feedback.locator('#feedback-submit-hint').innerText(), /先登录/);
    assert.equal(await feedback.getByRole('button', { name: '提交反馈', exact: true }).isEnabled(), false);
    await feedback.getByRole('button', { name: '登录账号', exact: true }).click();
    await page.evaluate(() => { window.__refinement.loginError = true; });
    await feedback.getByRole('button', { name: '登录账号', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.feedback-error')?.textContent.includes('合成登录失败'));
    await feedback.getByRole('textbox', { name: '标题', exact: true }).fill('');
    await page.evaluate(() => { window.__refinement.account = 'error'; });
    await feedback.getByRole('button', { name: '刷新登录状态', exact: true }).click();
    await feedback.getByRole('alert').filter({ hasText: '合成登录状态读取失败' }).waitFor();
    assert.match(await feedback.getByRole('alert').filter({ hasText: '合成登录状态读取失败' }).innerText(), /合成登录状态/);
    await page.evaluate(() => { window.__refinement.account = { loggedIn: true }; });
    await feedback.getByRole('button', { name: '刷新登录状态', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.feedback-account strong')?.textContent === '官网账号');
    await page.evaluate(() => { window.__refinement.account = { loggedIn: true, email: 'synthetic@example.test' }; });
    await feedback.getByRole('button', { name: '刷新登录状态', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.feedback-account strong')?.textContent === 'synthetic@example.test');
    await page.evaluate(() => { window.__refinement.account = { loggedIn: true, name: '合成反馈用户' }; });
    await feedback.getByRole('button', { name: '刷新登录状态', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.feedback-account strong')?.textContent === '合成反馈用户');
    assert.match(await feedback.locator('#feedback-submit-hint').innerText(), /标题/);
    await choose('[aria-label="反馈类型"]', '新想法');
    assert.match(await feedback.getByRole('textbox', { name: '详细描述', exact: true }).getAttribute('placeholder'), /解决什么问题/);
    await choose('[aria-label="反馈类型"]', '功能问题');
    await feedback.getByRole('textbox', { name: '标题', exact: true }).fill('设置界面反馈');
    assert.match(await feedback.locator('#feedback-submit-hint').innerText(), /详细描述/);
    await feedback.getByRole('textbox', { name: '详细描述', exact: true }).fill('改进高级设置布局，使操作更清晰直观。');
    assert.match(await feedback.locator('#feedback-submit-hint').innerText(), /确认/);
    const attach = feedback.getByRole('button', { name: /添加图片或视频/ });
    await page.evaluate(() => { window.__refinement.selection = null; }); await attach.click();
    assert.equal(await feedback.locator('.feedback-files li').count(), 0);
    await page.evaluate(() => { window.__refinement.selection = 'error'; }); await attach.click();
    assert.match(await feedback.getByRole('alert').innerText(), /合成文件选择失败/);
    await page.evaluate(() => { window.__refinement.selection = ['D:/fixture/screen.png', 'D:/fixture/demo.mp4', 'D:/fixture/screen.png']; }); await attach.click();
    assert.equal(await feedback.locator('.feedback-files li').count(), 2);
    await page.evaluate(() => { window.__refinement.selection = ['D:/fixture/a.png', 'D:/fixture/b.png', 'D:/fixture/c.png', 'D:/fixture/d.png']; }); await attach.click();
    assert.match(await feedback.getByRole('alert').innerText(), /最多添加 5/);
    assert.equal(await feedback.locator('.feedback-files li').count(), 2);
    await feedback.getByRole('button', { name: '移除 screen.png', exact: true }).click();
    await page.evaluate(() => { window.__refinement.selection = 'D:/fixture/single.png'; }); await attach.click();
    await page.evaluate(() => { window.__refinement.selection = ['D:/fixture/a.png', 'D:/fixture/b.png', 'D:/fixture/c.png']; }); await attach.click();
    assert.equal(await feedback.locator('.feedback-files li').count(), 5); assert.equal(await attach.isEnabled(), false);
    await feedback.getByRole('button', { name: '移除 c.png', exact: true }).click(); assert.equal(await attach.isEnabled(), true);
    await feedback.locator('.help-details > summary').filter({ hasText: '联系方式' }).click();
    await feedback.getByRole('textbox', { name: '联系方式', exact: true }).fill('synthetic@example.test');
    await feedback.getByRole('checkbox').check();
    assert.equal(await feedback.getByRole('button', { name: '提交反馈', exact: true }).isEnabled(), true);
    assert.equal(await feedback.locator('#feedback-submit-hint').innerText(), '');
    await dialog.screenshot({ path: path.join(output, 'settings-feedback-refined.png') });
  });
  await check('反馈提交失败可原位重试，忙碌防重放，切页保留草稿并显示回执', async () => {
    const feedback = page.locator('.feedback-settings');
    await feedback.getByRole('button', { name: '提交反馈', exact: true }).click();
    await feedback.getByRole('button', { name: '重试提交', exact: true }).waitFor();
    assert.match(await feedback.getByRole('alert').innerText(), /网络断开/);
    await page.evaluate(() => { window.__refinement.mode = 'pending'; });
    await feedback.getByRole('button', { name: '重试提交', exact: true }).click();
    await feedback.getByRole('button', { name: '提交中…', exact: true }).waitFor();
    assert.equal(await feedback.getByRole('textbox', { name: '标题', exact: true }).isEnabled(), false);
    assert.equal(await feedback.getByRole('button', { name: /添加图片或视频/ }).isEnabled(), false);
    await general().click(); await page.getByRole('tab', { name: '意见反馈', exact: true }).click();
    await feedback.getByRole('button', { name: '提交中…', exact: true }).waitFor();
    await page.evaluate(() => window.__refinement.resolve({ id: 'synthetic-feedback-receipt' }));
    await feedback.getByRole('button', { name: '再写一条', exact: true }).waitFor();
    assert.match(await feedback.locator('.feedback-success').innerText(), /synthetic-feedback-receipt/);
    const submissions = await page.evaluate(() => window.__refinement.submissions);
    assert.equal(submissions.length, 2); assert.deepEqual(submissions[0], submissions[1]);
    assert.equal(submissions[0].contact, 'synthetic@example.test'); assert.equal(submissions[0].attachments.length, 4);
    assert.equal(Object.hasOwn(submissions[0], 'consent'), false);
    await feedback.getByRole('button', { name: '再写一条', exact: true }).click();
    assert.equal(await feedback.getByRole('textbox', { name: '标题', exact: true }).inputValue(), '');
    assert.equal(await feedback.locator('.feedback-files li').count(), 0);
    assert.equal(await feedback.getByRole('button', { name: '提交反馈', exact: true }).isEnabled(), false);
  });
  await check('三主题、桌面小窗口与125%缩放，分组和反馈操作不溢出', async () => {
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', 1], [1280, 900, 'light', 1.25], [1120, 800, 'minimal', 1]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(({ theme, zoom }) => { document.body.style.zoom = String(zoom); window.__models.dispatch({ type: 'SET', payload: { themeMode: theme } }); }, { theme, zoom });
      for (const tab of ['通用', '意见反馈']) {
        await page.getByRole('tab', { name: tab, exact: true }).click(); await settle();
        assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
        assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
        if (tab === '意见反馈') {
          const footer = await page.locator('.feedback-actions').boundingBox();
          const panel = await page.locator('.settings-content').boundingBox();
          assert.ok(footer && panel && footer.y + footer.height <= panel.y + panel.height + 1, JSON.stringify({ footer, panel }));
        }
        const controls = await page.locator('.settings-content .btn:visible').evaluateAll(elements => elements.map(element => ({ name: element.innerText || element.getAttribute('aria-label'), width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })));
        assert.ok(controls.every(control => control.name && control.width >= 30 && control.height >= 28), JSON.stringify(controls));
        await dialog.screenshot({ path: path.join(output, 'settings-refined-' + width + '-' + theme + '-' + tab + '.png') });
      }
    }
    await page.evaluate(() => { document.body.style.zoom = '1'; });
    await dialog.getByRole('button', { name: '关闭窗口', exact: true }).click();
  });
}
