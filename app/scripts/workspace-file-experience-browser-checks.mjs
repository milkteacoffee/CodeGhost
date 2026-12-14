import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyWorkspaceFileExperience({ page, output, check }) {
  const tree = page.locator('.workspace-file-tree');
  const preview = page.getByRole('region', { name: '文件预览', exact: true });
  await page.evaluate(() => { window.__previewDockFixture.advanced = true; });
  await tree.getByRole('button', { name: '刷新文件列表', exact: true }).click();
  await check('空目录无红色报错，目录工具栏滚动时仍可操作且展开收缩复用缓存', async () => {
    await tree.getByRole('button', { name: 'empty-folder', exact: true }).click();
    await tree.getByText('空', { exact: true }).waitFor();
    assert.equal(await tree.getByRole('alert').count(), 0);
    const header = tree.locator('.cg-local-files > header');
    const initial = await header.boundingBox();
    await tree.evaluate(element => { element.scrollTop = element.scrollHeight; });
    const after = await header.boundingBox();
    assert.ok(Math.abs(initial.y - after.y) < 2, JSON.stringify({ initial, after }));
    await tree.getByRole('button', { name: '全部展开文件路径', exact: true }).click();
    await tree.getByRole('button', { name: 'deep.ts', exact: true }).waitFor();
    const count = await page.evaluate(() => window.__previewDockFixture.browserRequests.filter(value => value.action === 'list').length);
    await tree.getByRole('button', { name: '全部收缩文件路径', exact: true }).click();
    assert.equal(await tree.getByRole('button', { name: 'deep.ts', exact: true }).count(), 0);
    await tree.getByRole('button', { name: '全部展开文件路径', exact: true }).click();
    await tree.getByRole('button', { name: 'deep.ts', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__previewDockFixture.browserRequests.filter(value => value.action === 'list').length), count);
    await page.screenshot({ path: path.join(output, 'tree-sticky-expanded.png') });
  });
  await check('定位当前文件与跟随切换使用当前预览，手动收缩不会被立即反向展开', async () => {
    await tree.getByRole('button', { name: 'deep.ts', exact: true }).click();
    await preview.getByRole('tab', { name: 'deep.ts', exact: true }).waitFor();
    await tree.getByRole('button', { name: '刷新文件列表', exact: true }).click();
    await tree.locator('[role="tree"][aria-busy="false"]').waitFor();
    assert.equal(await tree.locator('[data-file-path="nested"]').getAttribute('aria-expanded'), 'true');
    assert.equal(await tree.locator('[data-file-path="nested/deep.ts"]').getAttribute('aria-selected'), 'true');
    await tree.getByRole('button', { name: 'deep.ts', exact: true }).focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'nested');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'deep.ts');
    await preview.getByRole('tab', { name: 'deep.ts', exact: true }).waitFor();
    await tree.getByRole('button', { name: '全部收缩文件路径', exact: true }).click();
    assert.equal(await tree.getByRole('button', { name: 'deep.ts', exact: true }).count(), 0);
    await tree.getByRole('button', { name: '定位当前浏览文件', exact: true }).click();
    await tree.getByRole('button', { name: 'deep.ts', exact: true }).waitFor();
    const follow = tree.getByRole('button', { name: '追踪当前浏览文件', exact: true });
    await follow.click(); assert.equal(await follow.getAttribute('aria-pressed'), 'false');
    await follow.click(); assert.equal(await follow.getAttribute('aria-pressed'), 'true');
  });
  await check('长 Markdown 深浅主题，刷新期间不撤下正文，失败保留位置并可重试', async () => {
    await page.evaluate(() => {
      window.__previewDockFixture.sniffFiles['long.md'] = ['# 长文档\n\n' + '含有 **加粗** 和 `a/b.ts` 的段落。\n\n'.repeat(350),
        '\n\n|列|值|\n|---|---|\n|结尾|完成|\n\n<script>throw Error("unexpected")</script>'];
    });
    const refresh = tree.getByRole('button', { name: '刷新文件列表', exact: true });
    await refresh.click();
    assert.ok((await refresh.boundingBox()).width >= 24);
    await tree.getByRole('button', { name: 'long.md', exact: true }).click();
    const doc = preview.getByRole('region', { name: 'Markdown文档预览' });
    await doc.getByRole('heading', { name: '长文档' }).waitFor();
    assert.equal(await doc.locator('script').count(), 0);
    assert.equal(await doc.locator('td').last().textContent(), '完成');
    for (const themeMode of ['dark', 'light']) {
      await page.evaluate(themeMode => window.__interaction.dispatch({ type: 'SET', payload: { themeMode } }), themeMode);
      await doc.evaluate(el => { el.scrollTop = 320; });
      await page.evaluate(() => { window.__previewDockFixture.hold = 'long.md'; });
      await preview.getByRole('button', { name: '刷新文档预览' }).click();
      await preview.getByText(/正在刷新，仍显示/).waitFor();
      assert.equal(await doc.evaluate(el => el.scrollTop), 320);
      await page.screenshot({ path: path.join(output, 'markdown-refresh-' + themeMode + '.png') });
      await page.evaluate(() => {
        const fixture = window.__previewDockFixture;
        fixture.hold = ''; fixture.fail = true; fixture.release();
      });
      await preview.getByText(/仍显示上次内容/).waitFor();
      assert.equal(await doc.evaluate(el => el.scrollTop), 320);
      await page.evaluate(() => { window.__previewDockFixture.fail = false; });
      await preview.getByRole('button', { name: '刷新文档预览' }).click();
      await preview.getByText(/正在刷新，仍显示/).waitFor({ state: 'hidden' });
      assert.equal(await doc.evaluate(el => el.scrollTop), 320);
    }
    await preview.getByRole('button', { name: '关闭标签 long.md', exact: true }).click();
  });
  await check('配置键等号值注释和三层彩虹括号在实际组件中具有不同颜色', async () => {
    await tree.getByRole('button', { name: '.env.develop', exact: true }).click();
    const active = preview.locator('.cg-local-preview-page:not([hidden])');
    await active.locator('.cg-config-value').first().waitFor();
    const colors = await active.evaluate(element => ['.hljs-attr', '.cg-config-equals', '.cg-config-value', '.hljs-comment']
      .map(selector => getComputedStyle(element.querySelector(selector)).color));
    assert.equal(new Set(colors).size, 4);
    assert.equal(await tree.locator('[data-file-path=".env.develop"] [data-file-type="settings"]').count(), 1);
    await page.screenshot({ path: path.join(output, 'config-highlight.png') });
    await tree.getByRole('button', { name: 'brackets.ts', exact: true }).click();
    await active.locator('.cg-bracket-2').first().waitFor();
    const bracketColors = await active.evaluate(element => [0, 1, 2].map(level => getComputedStyle(element.querySelector('.cg-bracket-' + level)).color));
    assert.equal(new Set(bracketColors).size, 3);
    await page.screenshot({ path: path.join(output, 'rainbow-brackets.png') });
    await tree.getByRole('button', { name: 'legacy.txt', exact: true }).click();
    await active.getByLabel('文本编码', { exact: true }).selectOption('GB18030');
    await page.waitForFunction(() => window.__previewDockFixture.browserRequests.some(value => value.action === 'readPage' && value.path === 'legacy.txt' && value.encoding === 'GB18030'));
    await preview.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  });
  await check('新会话与已有会话共用左右分组，桌面窗口和125%缩放没有空占位或越界', async () => {
    const sessionId = await page.evaluate(() => window.__interaction.read().sessionId);
    try {
      await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sidebarCollapsed: true, reviewCollapsed: true } }));
      for (const fresh of [false, true]) {
        if (fresh) await page.evaluate(() => window.__interaction.dispatch({ type: 'START_NEW_SESSION', payload: { kind: 'default' } }));
        else await page.evaluate(id => window.__interaction.dispatch({ type: 'SET', payload: { sessionId: id } }), sessionId);
        for (const [width, height, zoom] of [[1440, 960, 1], [1024, 768, 1], [1440, 960, 1.25]]) {
          await page.setViewportSize({ width, height });
          await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
          const toolbar = page.locator('.cg-composer-toolbar');
          await toolbar.waitFor();
          const layout = await toolbar.evaluate(element => {
            const frame = element.closest('.composer-box').getBoundingClientRect();
            return { groups: element.querySelectorAll(':scope > .cg-composer-group').length,
              outside: [...element.querySelectorAll('button')].filter(control => { const box = control.getBoundingClientRect();
                return box.width && (box.left < frame.left - 1 || box.right > frame.right + 1 || box.bottom > frame.bottom + 1); }).map(control => control.getAttribute('aria-label')),
              blank: [...element.children].filter(child => !child.textContent && !child.querySelector('button,svg')).length };
          });
          assert.equal(layout.groups, 2); assert.deepEqual(layout.outside, [], JSON.stringify({ fresh, width, zoom, layout }));
          assert.equal(layout.blank, 0);
          await page.screenshot({ path: path.join(output, 'composer-' + (fresh ? 'new' : 'chat') + '-' + width + '-' + zoom + '.png') });
        }
      }
    } finally {
      await page.evaluate(id => { document.documentElement.style.zoom = '1'; window.__interaction.dispatch({ type: 'SET', payload: { sessionId: id, sidebarCollapsed: false, reviewCollapsed: false } }); }, sessionId);
      await page.setViewportSize({ width: 1920, height: 1080 });
    }
  });
}
