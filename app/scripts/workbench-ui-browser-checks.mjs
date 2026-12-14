import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkWorkbenchUi({ page, check, output }) {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const fits = async locator => {
    const bounds = await locator.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(bounds && bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= viewport.width + 2 && bounds.y + bounds.height <= viewport.height + 2, JSON.stringify({ bounds, viewport }));
    assert.equal(await locator.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
  };
  await check('桌面三主题全分类可达、控件成组且无横向溢出', async () => {
    await page.setViewportSize({ width: 1440, height: 960 });
    const canvases = [];
    for (const theme of ['dark', 'light', 'minimal']) {
      await page.evaluate(theme => {
        document.body.style.zoom = '1';
        window.__models.dispatch({ type: 'SET', payload: { themeMode: theme, sidebarCollapsed: false, reviewCollapsed: true } });
      }, theme);
      await settle();
      const colors = await page.locator('#app').evaluate(element => { const style = getComputedStyle(element); return { canvas: style.getPropertyValue('--canvas').trim(), solid: style.getPropertyValue('--accent-solid').trim() }; });
      canvases.push(colors.canvas);
      assert.equal(colors.solid, '#3ec6ff', '切换明暗不替换用户选择的按钮强调色');
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '设置', exact: true });
      const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
      if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
      for (const name of ['通用', '模型', '用量', 'Agent 与 Skills', '联网搜索', '帮助与诊断', '意见反馈', '关于', '代码智能', 'MCP Servers', '快捷键']) {
        await page.getByRole('tab', { name, exact: true }).click();
        await settle();
        await fits(dialog);
        await fits(page.locator('.settings-content'));
        if (theme === 'dark' || ['通用', '模型', '用量'].includes(name)) await dialog.screenshot({ path: path.join(output, 'v010-settings-' + theme + '-' + name.replaceAll(' ', '-') + '.png') });
      }
      await dialog.getByRole('button', { name: '关闭窗口', exact: true }).click();
      await page.screenshot({ path: path.join(output, 'v010-workspace-' + theme + '.png') });
    }
    assert.equal(new Set(canvases).size, 3, '三主题底色仍各自独立，控件颜色跟随用户而非静默改色');
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { themeMode: 'custom', accentColor: '#d98453' } }));
    await settle();
    assert.equal(await page.locator('#app').evaluate(element => getComputedStyle(element).getPropertyValue('--accent').trim()), '#d98453');
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { themeMode: 'dark', accentColor: '#3ec6ff' } }));
  });
  await check('后台管理与双侧栏保留完整交互，桌面缩放不裁切', async () => {
    await page.getByRole('button', { name: '后台运行管理', exact: true }).click();
    await fits(page.getByRole('dialog', { name: '后台运行', exact: true }));
    await page.screenshot({ path: path.join(output, 'v010-background-manager.png') });
    await page.getByRole('button', { name: '关闭后台运行管理', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => { document.body.style.zoom = '1.25'; window.__models.dispatch({ type: 'SET', payload: { themeMode: 'light', sidebarCollapsed: false, reviewCollapsed: false } }); });
    await settle();
    await fits(page.locator('#app'));
    assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).isEditable(), true);
    await page.screenshot({ path: path.join(output, 'v010-workspace-125.png') });
    await page.evaluate(() => { document.body.style.zoom = '1'; });
  });
  await check('首次普通与项目对话品牌独立居中，输入框单层无内边框', async () => {
    for (const [width, height, theme, zoom] of [[1440, 960, 'dark', 1], [1280, 900, 'light', 1.25], [1120, 800, 'minimal', 1]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(({ theme, zoom }) => {
        document.body.style.zoom = String(zoom);
        window.__models.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } });
        window.__models.dispatch({ type: 'SET', payload: { themeMode: theme } });
      }, { theme, zoom });
      await page.locator('.chat--first-conversation').waitFor();
      await settle();
      assert.equal(await page.locator('.new-conversation-heading').isVisible(), true);
      assert.equal(await page.locator('.composer-box .new-conversation-heading').count(), 0);
      assert.equal(await page.locator('#sidebar-panel').count(), 0);
      const input = page.getByRole('textbox', { name: '任务输入框', exact: true });
      assert.equal(await input.evaluate(element => getComputedStyle(element).borderTopWidth), '0px');
      await fits(page.locator('.composer'));
      const hero = await page.locator('.new-conversation-heading').boundingBox();
      const box = await page.locator('.composer-box').boundingBox();
      assert.ok(hero && box && hero.y + hero.height <= box.y + 2);
      await page.screenshot({ path: path.join(output, 'v010-first-' + theme + '.png') });
      await page.getByRole('button', { name: '项目对话', exact: true }).click();
      assert.equal(await page.getByRole('button', { name: '项目对话', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.getByText('请选择项目文件夹', { exact: true }).isVisible(), true);
      await input.fill('尚未选择目录的合成项目任务');
      assert.equal(await page.getByRole('button', { name: '发送任务', exact: true }).isEnabled(), false);
      await input.fill('');
    }
    await page.evaluate(() => { document.body.style.zoom = '1'; });
  });
}
