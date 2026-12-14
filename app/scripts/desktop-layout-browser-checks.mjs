import assert from 'node:assert/strict';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';
import path from 'node:path';

export async function checkDesktopLayout({ page, check, output }) {
  const original = await page.evaluate(() => {
    const state = window.__models.snapshot();
    return { sidebarCollapsed: state.sidebarCollapsed, reviewCollapsed: state.reviewCollapsed, themeMode: state.themeMode };
  });
  const left = page.getByRole('separator', { name: '调整会话侧栏宽度', exact: true });
  const right = page.getByRole('separator', { name: '调整审查侧栏宽度', exact: true });
  const geometry = () => page.evaluate(() => {
    const rect = selector => {
      const node = document.querySelector(selector);
      const bounds = node.getBoundingClientRect();
      return { x: bounds.x, width: bounds.width, right: bounds.right, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
    };
    return { body: rect('#app .body'), left: rect('.sidebar-column'), chat: rect('#app .chat'), right: rect('.review-column'),
      messages: rect('.chat-message-list'), composer: rect('#app .composer'), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
  });
  await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } }));
  await left.waitFor(); await right.waitFor();
  await check('会话任务历史图标互不重复、图形存在且有悬浮说明', async () => {
    const icons = [];
    for (const label of ['会话', '任务', '历史']) {
      const button = page.locator('.side-tabs').getByRole('button', { name: label, exact: true });
      const svg = button.locator('svg').first();
      icons.push(await svg.getAttribute('class'));
      assert.equal(await svg.getAttribute('stroke-width'), '1.5');
      assert.ok(await svg.locator('path, rect, circle').count() > 0);
      await button.hover();
      await page.getByRole('tooltip').filter({ hasText: label }).waitFor();
    }
    assert.equal(new Set(icons).size, 3);
  });
  await check('新主题层不被旧样式覆盖：下划线Tabs、自定义下拉与弱化资源监控', async () => {
    const tab = page.getByRole('tab', { name: '变更审查', exact: true });
    assert.equal(await tab.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await tab.evaluate(node => getComputedStyle(node).borderRadius), '0px');
    assert.equal(await page.locator('.cg-tab-indicator').isVisible(), true);
    const select = page.getByRole('combobox', { name: '文件比较基准', exact: true });
    assert.equal(await select.evaluate(node => node.tagName), 'BUTTON');
    assert.equal(await select.evaluate(node => getComputedStyle(node).borderTopWidth), '1px');
    assert.ok(await select.evaluate(node => parseFloat(getComputedStyle(node).paddingLeft)) >= 12);
    assert.equal(await page.locator('.resource-strip').evaluate(node => getComputedStyle(node).opacity), '0.65');
  });
  await check('左右侧栏连续拖动到边界，始终保留可用工作区且可复位', async () => {
    for (const [separator, target] of [[left, 3000], [right, -1000]]) {
      const bounds = await separator.boundingBox();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(target, bounds.y + bounds.height / 2, { steps: 15 });
      await page.mouse.up();
      await page.waitForFunction(() => document.querySelector('#app .chat').clientWidth >= 479);
      const sizes = await geometry();
      assert.ok(sizes.chat.width >= 479, JSON.stringify(sizes));
      assert.ok(sizes.left.x >= sizes.body.x - 1);
      assert.ok(sizes.right.right <= sizes.body.right + 1);
      assert.equal(sizes.overflow, false);
      await separator.focus(); await page.keyboard.press('Home');
      assert.equal(await separator.getAttribute('aria-valuenow'), await separator.getAttribute('aria-valuemin'));
      if (separator === left) for (const button of await page.locator('.side-tabs button').all()) {
        assert.equal(await button.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      }
      await separator.dblclick();
    }
    assert.equal(await left.getAttribute('aria-valuenow'), '248');
    assert.equal(await right.getAttribute('aria-valuenow'), '320');
  });
  await check('桌面窗口由1100到2560自适应双栏、主内容与输入框，双主题无横向溢出', async () => {
    for (const [theme, width, height] of [['dark', 1100, 760], ['light', 1440, 960], ['dark', 1920, 1080], ['light', 2560, 1440]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(themeMode => window.__models.dispatch({ type: 'SET', payload: { themeMode } }), theme);
      await page.waitForFunction(() => document.querySelector('#app .chat').clientWidth >= 479);
      const sizes = await geometry();
      assert.equal(sizes.overflow, false, JSON.stringify(sizes));
      assert.ok(sizes.chat.width >= 479, JSON.stringify(sizes));
      assert.ok(sizes.composer.x >= sizes.chat.x - 1 && sizes.composer.right <= sizes.chat.right + 1, JSON.stringify(sizes));
      assert.ok(sizes.right.right <= sizes.body.right + 1, JSON.stringify(sizes));
      assert.ok(Math.abs(sizes.left.width - Number(await left.getAttribute('aria-valuenow'))) <= 1, JSON.stringify(sizes));
      assert.ok(Math.abs(sizes.right.width - Number(await right.getAttribute('aria-valuenow'))) <= 1, JSON.stringify(sizes));
      if (width >= 1920) {
        assert.ok(Math.abs(sizes.messages.width - 768) <= 1, JSON.stringify(sizes));
        assert.ok(Math.abs(sizes.messages.x + sizes.messages.width / 2
          - sizes.chat.x - sizes.chat.width / 2) <= 1, JSON.stringify(sizes));
      }
      await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, 'adaptive-' + width + '-' + theme + '.png') });
    }
  });
  await check('缩窄时暂时适配而不覆盖用户宽度，150%缩放仍有完整输入和可见图标', async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await left.focus(); await page.keyboard.press('End');
    const preferred = await left.getAttribute('aria-valuenow');
    assert.ok(Number(preferred) > 420);
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.waitForFunction(() => document.querySelector('#app .chat').clientWidth >= 479);
    assert.ok(Number(await left.getAttribute('aria-valuenow')) < Number(preferred));
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForFunction(preferred => document.querySelector('[aria-label="调整会话侧栏宽度"]').getAttribute('aria-valuenow') === preferred, preferred);
    await left.dblclick(); await right.dblclick();
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => { document.documentElement.style.zoom = '1.5'; });
    await page.waitForFunction(() => document.querySelector('#app .chat').clientWidth >= 479);
    assert.equal((await geometry()).overflow, false);
    assert.equal(await page.getByRole('textbox', { name: '任务输入框', exact: true }).isVisible(), true);
    for (const button of await page.locator('.side-tabs button').all()) {
      assert.equal(await button.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    }
    await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, 'adaptive-scale-150.png') });
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(payload => window.__models.dispatch({ type: 'SET', payload }), original);
}
