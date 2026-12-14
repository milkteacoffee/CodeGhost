import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkAppearance({ page, check, output, choose }) {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => {
    document.body.style.zoom = '1';
    const history = window.__models.snapshot().sessions.work.find(session => session.messages.length > 0 && !session.archivedAt);
    if (!history) throw Error('外观验收缺少合成历史会话');
    window.__models.dispatch({ type: 'SET', payload: { sessionId: history.id, workspacePath: 'D:/fixture/interaction-project', themeMode: 'light', accentColor: '#3ec6ff', textSize: 'standard', sidebarCollapsed: false, reviewCollapsed: true } });
  });
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  await check('三种主题的开关和主按钮都跟随选色，浅色不再出现深蓝黑点', async () => {
    for (const theme of ['浅色', '深色', '跟随系统']) {
      await choose('button[aria-label="界面模式"]', theme);
      await page.locator('input[type="color"]').first().fill('#3ec6ff');
      await settle();
      const visual = await page.locator('#app').evaluate(element => {
        const style = getComputedStyle(element), toggle = document.querySelector('.settings-advanced-control .switch');
        return { solid: style.getPropertyValue('--accent-solid').trim(), toggle: getComputedStyle(toggle).backgroundColor,
          dot: getComputedStyle(toggle.querySelector('.cg-switch-thumb')).backgroundColor, on: style.getPropertyValue('--accent-on').trim() };
      });
      assert.equal(visual.solid, '#3ec6ff'); assert.equal(visual.toggle, 'rgb(62, 198, 255)');
      assert.equal(visual.dot, 'rgb(16, 32, 51)');
    }
    await choose('button[aria-label="界面模式"]', '浅色');
    await dialog.screenshot({ path: path.join(output, 'appearance-light-cyan.png') });
  });
  await check('受控浅色与大字号即时生效并写入偏好，不再提供背景选色', async () => {
    await choose('button[aria-label="界面模式"]', '浅色');
    assert.equal((await dialog.innerText()).includes('背景颜色'), false);
    await choose('button[aria-label="界面字号"]', '大字号');
    await settle();
    assert.equal(await page.locator('#app').evaluate(element => getComputedStyle(element).colorScheme), 'light');
    const offSwitch = await dialog.locator('.cg-switch[data-state="unchecked"]').first().evaluate(element => ({
      track: getComputedStyle(element).backgroundColor, dot: getComputedStyle(element.querySelector('.cg-switch-thumb')).backgroundColor,
      backdrop: getComputedStyle(document.getElementById('app')).getPropertyValue('--canvas').trim(),
    }));
    assert.notEqual(offSwitch.track, 'rgb(255, 255, 255)');
    assert.notEqual(offSwitch.track, offSwitch.dot);
    assert.equal(offSwitch.backdrop, '#fafafa');
    assert.equal(await page.locator('.set-row .lbl').first().evaluate(element => getComputedStyle(element).fontSize), '16px');
    await page.evaluate(() => window.__models.flush());
    const saved = await page.evaluate(async () => {
      const { persistentStorage } = await import('/src/api/persistentKv.ts'); return JSON.parse(persistentStorage.getItem('codeghost.prefs.v1'));
    });
    assert.equal(saved.textSize, 'large'); assert.equal(saved.themeMode, 'light');
    await dialog.screenshot({ path: path.join(output, 'appearance-light-large.png') });
    await choose('button[aria-label="界面字号"]', '标准');
    await choose('button[aria-label="界面模式"]', '深色');
    await dialog.getByRole('button', { name: '关闭窗口', exact: true }).click();
  });
  await check('顶部图标和审查图标无边框，文字按钮、悬浮说明与焦点可见', async () => {
    for (const label of ['后台运行管理', '项目搜索与组件', '打开设置']) {
      const button = page.getByRole('button', { name: label, exact: true });
      assert.equal(await button.evaluate(element => getComputedStyle(element).borderTopWidth), '0px');
    }
    const pending = await page.locator('button').evaluateAll(elements => elements.filter(element => element.getClientRects().length && element.querySelector('svg')
      && !element.textContent.trim() && getComputedStyle(element).borderTopWidth !== '0px').map(element => element.getAttribute('aria-label') || element.className));
    assert.deepEqual(pending, []);
    await page.getByRole('button', { name: '后台运行管理', exact: true }).hover();
    await page.getByRole('tooltip').filter({ hasText: '后台运行管理' }).waitFor();
    await page.mouse.move(0, 0);
    await page.getByRole('button', { name: '打开设置', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.getByRole('button', { name: '打开设置', exact: true }).evaluate(element => element === document.activeElement), true);
    assert.notEqual(await page.getByRole('button', { name: '打开设置', exact: true }).evaluate(element => getComputedStyle(element).outlineStyle), 'none');
    assert.equal(await page.getByRole('button', { name: '新建对话', exact: true }).evaluate(element => getComputedStyle(element).borderTopWidth), '0px');
  });
  await page.evaluate(() => {
    window.isTauri = true;
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__appearanceBrowser = { calls: [], state: null };
    const invoke = async (command, args = {}) => {
      if (command !== 'embedded_browser_command') return original(command, args);
      const fixture = window.__appearanceBrowser, request = args.request; fixture.calls.push(request);
      const empty = { owner: request.owner, url: '', title: '', phase: 'idle', canGoBack: false, canGoForward: false, notice: null, popupUrl: null, visible: false };
      if (request.action === 'navigate') fixture.state = { ...empty, url: request.url, title: '合成网页', phase: 'ready' };
      if (request.action === 'close' || !fixture.state) fixture.state = empty;
      if (request.action === 'layout') fixture.state.visible = Boolean(request.visible);
      return { ...fixture.state };
    };
    window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
    window.__models.dispatch({ type: 'SET', payload: { reviewCollapsed: false } });
  });
  await page.getByRole('tab', { name: '浏览器', exact: true }).click();
  await check('浏览器空态只留一行动作，隐私说明按需展开，桌面缩放不裁切', async () => {
    assert.equal(await page.locator('.browser-privacy').getAttribute('open'), null);
    assert.equal(await page.locator('.browser-privacy p').isVisible(), false);
    assert.equal(await page.locator('.browser-empty p').innerText(), '输入地址，按 Enter 打开');
    for (const [width, height, zoom] of [[1440, 960, 1], [1100, 760, 1], [1440, 960, 1.25], [1440, 960, 1.5]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(zoom => { document.body.style.zoom = String(zoom); }, zoom); await settle();
      const geometry = await page.locator('.embedded-browser').evaluate(element => {
        const host = element.querySelector('.browser-viewport'), rect = element.getBoundingClientRect(), view = host.getBoundingClientRect();
        return { rect: { x: rect.x, right: rect.right, bottom: rect.bottom }, view: { width: view.width, height: view.height }, scroll: element.scrollHeight, height: element.clientHeight, viewport: [innerWidth, innerHeight] };
      });
      assert.ok(geometry.rect.right <= width + 2 && geometry.rect.bottom <= height + 2, JSON.stringify(geometry));
      assert.ok(geometry.scroll <= geometry.height + 2 && geometry.view.height >= 100, JSON.stringify(geometry));
      await page.screenshot({ path: path.join(output, 'appearance-browser-' + width + '-' + zoom + '.png') });
    }
    await page.evaluate(() => { document.body.style.zoom = '1'; });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.locator('.browser-privacy summary').click(); assert.equal(await page.locator('.browser-privacy p').isVisible(), true);
    await page.locator('.browser-privacy summary').click();
  });
  await check('浏览器可视区域变更会同步原生边界，弹窗仍优先隐藏网页', async () => {
    await page.getByRole('textbox', { name: '网站地址', exact: true }).fill('localhost:3000'); await page.getByRole('button', { name: '打开', exact: true }).click();
    await page.waitForFunction(() => window.__appearanceBrowser.state?.visible);
    const count = await page.evaluate(() => window.__appearanceBrowser.calls.filter(request => request.action === 'layout').length);
    await page.evaluate(() => window.visualViewport.dispatchEvent(new Event('resize')));
    await page.waitForFunction(count => window.__appearanceBrowser.calls.filter(request => request.action === 'layout').length > count, count);
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.waitForFunction(() => window.__appearanceBrowser.state.visible === false);
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    await page.waitForFunction(() => window.__appearanceBrowser.state.visible);
    await page.getByRole('button', { name: '关闭网页并清除浏览会话', exact: true }).click();
  });
}
