import assert from 'node:assert/strict';
import { join } from 'node:path';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';

export async function checkNextUiMaterial({ page, check, output }) {
  await check('新版设置三主题材质及紧凑桌面、次级更新按钮、版本标签及桌面留白', async () => {
    for (const [themeMode, width, height] of [['dark', 1440, 960], ['light', 1440, 960], ['dark', 1100, 760], ['custom', 1100, 760]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(themeMode => {
        document.body.style.zoom = '1';
        window.__models.dispatch({ type: 'SET', payload: { themeMode, themeColor: '#ffffff', accentColor: '#3ec6ff', textSize: 'standard', modalSettings: true, settingsInitialTab: 'general' } });
      }, themeMode);
      const dialog = page.getByRole('dialog', { name: '设置', exact: true });
      await dialog.waitFor(); await settleVisualTransitions(page);
      const material = await dialog.evaluate(element => {
        const style = getComputedStyle(element), content = element.querySelector('.settings-content');
        return { radius: style.borderRadius, shadow: style.boxShadow, padding: parseFloat(getComputedStyle(content).paddingLeft), overflow: content.scrollWidth > content.clientWidth + 2 };
      });
      assert.equal(material.radius, '18px'); assert.notEqual(material.shadow, 'none'); assert.ok(material.padding >= 28); assert.equal(material.overflow, false);
      assert.equal(await page.locator('.modal-mask').last().evaluate(element => getComputedStyle(element).backdropFilter), 'blur(6px)');
      const select = page.getByRole('combobox', { name: '界面模式', exact: true });
      assert.equal(await select.evaluate(element => getComputedStyle(element).borderTopColor), 'rgba(0, 0, 0, 0)');
      assert.equal(await select.locator('svg').getAttribute('stroke-width'), '1.5');
      await page.mouse.move(0, 0);
      await dialog.screenshot({ path: join(output, 'v002-general-' + themeMode + '.png') });
      const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
      const original = await advanced.getAttribute('aria-checked');
      await advanced.focus(); await page.keyboard.press('Space'); assert.notEqual(await advanced.getAttribute('aria-checked'), original);
      await page.keyboard.press('Enter'); assert.equal(await advanced.getAttribute('aria-checked'), original);
      assert.equal(await advanced.locator('.cg-switch-thumb').count(), 1);
      assert.equal(await advanced.evaluate(element => getComputedStyle(element, '::after').content), 'none');
      await page.getByRole('tab', { name: '关于', exact: true }).click();
      const update = page.getByRole('button', { name: '检查更新', exact: true });
      assert.equal(await update.evaluate(element => element.classList.contains('cg-button--secondary')), true);
      await page.locator('.cg-version-badge').waitFor();
      assert.equal(await page.locator('.cg-version-badge').evaluate(element => getComputedStyle(element).borderRadius), '999px');
      await dialog.screenshot({ path: join(output, 'v002-about-' + themeMode + '.png') });
      await dialog.getByRole('button', { name: '关闭窗口', exact: true }).click();
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { themeMode: 'dark', modalSettings: true, settingsInitialTab: 'general' } }));
    assert.equal(await page.locator('.modal-settings').evaluate(element => getComputedStyle(element).animationName), 'none');
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });
}
