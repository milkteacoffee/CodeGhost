import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkTypography({ page, check, output }) {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => { document.body.style.zoom = '1'; });
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
  if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
  const tabs = await dialog.getByRole('tab').allTextContents();
  for (const [themeMode, textSize, themeColor] of [
    ['dark', 'standard', '#181c23'], ['light', 'standard', '#ffffff'],
    ['custom', 'large', '#f2e8ed'],
  ]) {
    await check(`全部设置页字号与层级：${themeMode}/${textSize}`, async () => {
      await page.evaluate(payload => window.__models.dispatch({ type: 'SET', payload }), { themeMode, textSize, themeColor });
      await settle();
      for (const title of tabs) {
        await dialog.getByRole('tab', { name: title.trim(), exact: true }).click();
        await settle();
        const audit = await dialog.evaluate(element => {
          const small = [...element.querySelectorAll('*')].filter(target => {
            if (target.closest('svg, .provider-mark') || !target.getClientRects().length) return false;
            const style = getComputedStyle(target);
            return style.visibility !== 'hidden' && style.display !== 'none'
              && [...target.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
              && Number.parseFloat(style.fontSize) < 12;
          }).map(target => ({ tag: target.tagName, class: target.className, size: getComputedStyle(target).fontSize }));
          const heading = element.querySelector('.settings-page-heading h2');
          const tab = element.querySelector('[role="tab"][aria-selected="true"]');
          return { small, heading: heading ? Number.parseFloat(getComputedStyle(heading).fontSize) : 20,
            tab: Number.parseFloat(getComputedStyle(tab).fontSize), overflow: element.scrollWidth > element.clientWidth + 2 };
        });
        assert.deepEqual(audit.small, [], title);
        assert.equal(audit.overflow, false, title);
        assert.ok(audit.heading > audit.tab, title);
      }
    });
  }
  await page.getByRole('tab', { name: '模型', exact: true }).click();
  if (await page.locator('.mm-adv-toggle').getAttribute('aria-expanded') === 'true') await page.locator('.mm-adv-toggle').click();
  await check('接入类型图标和两步核心配置明确，高级项不会抢在基础字段之前', async () => {
    const groups = await page.locator('.mm-grp').evaluateAll(elements => elements.map(element => ({
      text: element.textContent, icon: element.querySelector('svg')?.getAttribute('class'),
    })));
    assert.deepEqual(groups.map(group => group.text), ['官方直连', '第三方中转站']);
    assert.ok(groups.every(group => group.icon?.includes('lucide-')));
    assert.notEqual(groups[0].icon, groups[1].icon);
    assert.deepEqual(await page.locator('.mm-step-heading').allTextContents(), ['01连接信息', '02选择模型']);
    assert.equal(await page.locator('.mm-diagnostics').count(), 0);
    assert.equal(await page.locator('#mm-advanced-content').count(), 0);
    await page.locator('.mm-adv-toggle').click();
    assert.equal(await page.locator('.mm-advanced .settings-disclosure[open]').count(), 0);
    await page.locator('.mm-advanced .settings-disclosure > summary').filter({ hasText: '模型能力与协议' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#output-model').isVisible(), true);
    await page.locator('.mm-adv-toggle').click();
  });
  for (const [width, height, zoom, themeMode, textSize] of [
    [1100, 800, 1, 'dark', 'standard'], [1440, 960, 1, 'light', 'standard'],
    [1920, 1080, 1.5, 'dark', 'large'], [2560, 1440, 1, 'custom', 'large'],
  ]) {
    await check(`模型配置桌面窗口：${width}/${zoom}/${textSize}`, async () => {
      await page.setViewportSize({ width, height });
      await page.evaluate(({ zoom, themeMode, textSize }) => {
        document.body.style.zoom = String(zoom);
        window.__models.dispatch({ type: 'SET', payload: { themeMode, textSize } });
      }, { zoom, themeMode, textSize });
      await settle();
      await page.locator('#model-api-key').scrollIntoViewIfNeeded();
      assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
      assert.equal(await page.locator('.mm-detail').evaluate(element => element.scrollWidth <= element.clientWidth + 2), true);
      const bounds = await dialog.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0
        && bounds.x + bounds.width <= width + 2 && bounds.y + bounds.height <= height + 2);
      await dialog.screenshot({ path: path.join(output, `model-typography-${width}-${themeMode}-${textSize}.png`) });
    });
  }
  await page.evaluate(() => {
    document.body.style.zoom = '1';
    window.__models.dispatch({ type: 'SET', payload: { themeMode: 'dark', textSize: 'standard' } });
  });
  await dialog.getByRole('button', { name: '关闭窗口', exact: true }).click();
}
