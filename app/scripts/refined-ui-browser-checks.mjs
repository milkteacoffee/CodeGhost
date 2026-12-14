import assert from 'node:assert/strict';
import { join } from 'node:path';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';

export async function checkRefinedUi({ page, check, output }) {
  await check('旧极简偏好恢复为深色，保留原强调色、底色与字号', async () => {
    await page.evaluate(async () => {
      const { persistentStorage } = await import('/src/api/persistentKv.ts');
      const prefs = JSON.parse(persistentStorage.getItem('codeghost.prefs.v1') || '{}');
      persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ ...prefs, themeMode: 'minimal', themeColor: '#123456', accentColor: '#a29edc', textSize: 'large' }));
      await window.__models.flush();
    });
    await page.reload(); await page.waitForFunction(() => Boolean(window.__models));
    const restored = await page.evaluate(() => { const state = window.__models.snapshot(); return { themeMode: state.themeMode, themeColor: state.themeColor, accentColor: state.accentColor, textSize: state.textSize }; });
    assert.deepEqual(restored, { themeMode: 'dark', themeColor: '#123456', accentColor: '#a29edc', textSize: 'large' });
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'general', themeMode: 'dark', accentColor: '#3ec6ff', textSize: 'standard' } }));
    const mode = page.getByRole('combobox', { name: '界面模式', exact: true });
    await mode.scrollIntoViewIfNeeded(); await settleVisualTransitions(page);
    await mode.focus(); await page.keyboard.press('ArrowDown'); await page.getByRole('option').first().waitFor();
    assert.deepEqual(await page.getByRole('option').allTextContents(), ['深色', '浅色', '自定义']);
    await page.keyboard.press('Escape');
  });
  await check('模型表单无重边框，主保存按钮可辨认，取消为幽灵按钮', async () => {
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    const address = page.locator('#model-base-url'); await address.waitFor();
    assert.equal(await address.evaluate(element => element.classList.contains('cg-field-control')), true);
    await address.focus(); await settleVisualTransitions(page);
    const field = await address.evaluate(element => { const style = getComputedStyle(element); return { border: style.borderTopColor, shadow: style.boxShadow, radius: parseFloat(style.borderRadius) }; });
    assert.equal(field.border, 'rgba(0, 0, 0, 0)'); assert.notEqual(field.shadow, 'none'); assert.ok(field.radius >= 10);
    const save = page.getByRole('button', { name: '保存配置', exact: true });
    assert.equal(await save.evaluate(element => element.classList.contains('cg-button--primary')), true);
    const cancel = page.getByRole('button', { name: '取消', exact: true });
    assert.equal(await cancel.evaluate(element => element.classList.contains('cg-button--ghost')), true);
    assert.equal(await cancel.evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
    await page.mouse.move(0, 0); await page.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: join(output, 'refined-model-dark.png') });
  });
  await check('反馈与帮助操作层级清晰、文本域可编辑且桌面内容不溢出', async () => {
    await page.getByRole('tab', { name: '意见反馈', exact: true }).click();
    const content = page.getByRole('textbox', { name: '详细描述', exact: true }); await content.waitFor();
    await content.fill('这是隔离浏览器里的界面合成反馈，不会发送。');
    assert.equal(await content.evaluate(element => element.classList.contains('cg-field-control')), true);
    assert.equal(await page.getByRole('button', { name: '登录账号', exact: true }).evaluate(element => element.classList.contains('cg-button--ghost')), true);
    assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
    assert.equal(await page.locator('.feedback-actions').evaluate(element => element.getBoundingClientRect().top >= element.parentElement.querySelector('fieldset').getBoundingClientRect().bottom), true);
    await page.locator('.feedback-actions').scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0); await page.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: join(output, 'refined-feedback-dark.png') });
    await page.getByRole('tab', { name: '帮助与诊断', exact: true }).click();
    assert.equal(await page.locator('.support-head-actions').evaluate(element => getComputedStyle(element).alignItems), 'center');
    await page.mouse.move(0, 0); await page.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: join(output, 'refined-support-dark.png') });
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
  });
  await check('全部设置分类在深浅主题与紧凑桌面下无横向溢出', async () => {
    for (const themeMode of ['dark', 'light']) {
      await page.setViewportSize({ width: themeMode === 'dark' ? 1440 : 1100, height: 900 });
      await page.evaluate(themeMode => window.__models.dispatch({ type: 'SET', payload: { themeMode, modalSettings: true, settingsInitialTab: 'general' } }), themeMode);
      const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
      if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
      for (const tab of ['通用', '模型', '用量', 'Agent 与 Skills', '联网搜索', '帮助与诊断', '意见反馈', '关于', '代码智能', 'MCP Servers', '快捷键']) {
        await page.getByRole('tab', { name: tab, exact: true }).click(); await settleVisualTransitions(page);
        assert.equal(await page.locator('.settings-content').evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, themeMode + ' ' + tab);
        await page.mouse.move(0, 0);
        await page.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: join(output, 'refined-' + themeMode + '-' + tab.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '') + '.png') });
      }
      await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    }
  });
}
