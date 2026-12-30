import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyComposerToolbar({ page, output, check }) {
  const input = page.locator('#chatInput');
  const previous = await input.inputValue();
  const execution = page.locator('.cg-execution-trigger[aria-label^="执行方式"]');
  const state = await page.evaluate(() => ({ exec: window.__newConversation.snapshot().exec }));
  const draft = '工具栏回归草稿，不发送模型请求';
  try {
    await input.fill(draft);
    await check('输入工具栏：无重复设置入口，模式、模型、附件、项目与上下文直接可用', async () => {
      assert.equal(await page.getByRole('button', { name: '任务设置', exact: true }).count(), 0);
      assert.equal(await page.locator('.composer-options-toggle,.composer[data-options-open]').count(), 0);
      for (const control of [execution, page.locator('.sel-model'),
        page.getByRole('button', { name: '添加内容', exact: true }),
        page.getByRole('button', { name: '选择本次会话的项目文件夹', exact: true }),
        page.getByRole('button', { name: '查看上下文用量', exact: true }),
        page.getByRole('button', { name: '发送任务', exact: true })]) {
        assert.equal(await control.count(), 1);
        assert.equal(await control.isVisible(), true);
      }
      await page.getByRole('button', { name: '添加内容', exact: true }).click();
      await page.getByRole('group', { name: '添加内容选项', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('group', { name: '添加内容选项', exact: true }).count(), 0);
      await page.locator('.sel-model').focus(); await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.__newConversation.snapshot().modelPanelOpen);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !window.__newConversation.snapshot().modelPanelOpen);
      for (let index = 0; index < 12; index++) {
        await page.locator('.sel-model').click();
        assert.equal(await page.locator('.sel-model').getAttribute('aria-expanded'), index % 2 === 0 ? 'true' : 'false');
      }
      await execution.click(); await input.click();
      await page.waitForFunction(() => !window.__newConversation.snapshot().execPanelOpen);
      await page.locator('.sel-model').click(); await input.click();
      await page.waitForFunction(() => !window.__newConversation.snapshot().modelPanelOpen);
    });
    await check('输入工具栏：三种常规方式和单次许愿，键盘开关与连续点击不丢草稿', async () => {
      for (const [mode, label] of [['plan', '先出计划'], ['autoedit', '边问边审'], ['fullauto', '放手去做']]) {
        await execution.focus(); await page.keyboard.press('Enter');
        await page.locator('.cg-execution-menu').getByRole('menuitemradio', { name: new RegExp(label) }).click();
        assert.equal(await execution.textContent(), label);
        assert.equal(await page.evaluate(() => window.__newConversation.snapshot().exec), mode);
        assert.equal(await page.locator('.cg-execution-menu').count(), 0);
      }
      await execution.click();
      await page.getByRole('menuitemcheckbox', { name: /许愿模式/ }).click();
      assert.equal(await execution.textContent(), '放手去做');
      assert.equal(await page.locator('.cg-wish-controls').count(), 1);
      assert.equal(await page.evaluate(() => window.__newConversation.snapshot().exec), 'fullauto');
      assert.equal(await input.inputValue(), draft);
      await page.getByRole('button', { name: '退出许愿模式' }).click();
      assert.equal(await execution.textContent(), '放手去做');
      for (let index = 0; index < 12; index++) {
        await execution.click();
        assert.equal(await execution.getAttribute('aria-expanded'), index % 2 === 0 ? 'true' : 'false');
      }
      await execution.focus(); await page.keyboard.press('Enter');
      await page.keyboard.press('Tab'); await page.keyboard.press('Escape');
      await page.waitForFunction(() => !window.__newConversation.snapshot().execPanelOpen);
      assert.equal(await input.inputValue(), draft);
    });
    await check('输入工具栏：桌面窗口与125%缩放下所有底部操作均在输入区内', async () => {
      for (const [width, height, zoom] of [[1440, 960, 1], [1024, 720, 1], [1440, 960, 1.25]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(zoom => { document.documentElement.style.zoom = String(zoom); }, zoom);
        const layout = await page.locator('.ctrl-bar').evaluate(toolbar => {
          const frame = toolbar.closest('.composer-box').getBoundingClientRect();
          const visible = [...toolbar.querySelectorAll('button,[role="combobox"]')]
            .filter(control => control.getBoundingClientRect().width > 0);
          return { width: innerWidth, documentWidth: document.documentElement.scrollWidth,
            outside: visible.filter(control => {
              const box = control.getBoundingClientRect();
              return box.left < frame.left - 1 || box.right > frame.right + 1 || box.bottom > frame.bottom + 1;
            }).map(control => control.getAttribute('aria-label')) };
        });
        assert.ok(layout.documentWidth <= layout.width, JSON.stringify(layout));
        assert.deepEqual(layout.outside, [], JSON.stringify(layout));
        assert.equal(await input.inputValue(), draft);
        await page.screenshot({ path: path.join(output, `composer-toolbar-${width}-${zoom}.png`) });
      }
    });
  } finally {
    await page.evaluate(state => {
      document.documentElement.style.zoom = '1';
      window.__newConversation.dispatch({ type: 'SET', payload: { ...state, execPanelOpen: false, modelPanelOpen: false } });
    }, state);
    await page.setViewportSize({ width: 1440, height: 960 });
    await input.fill(previous);
  }
}
