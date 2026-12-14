import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

export async function inspectComposerSurface(page) {
  return page.locator('#chatInput').evaluate(element => {
    const input = getComputedStyle(element);
    const frame = getComputedStyle(element.closest('.composer-box'));
    return {
      borders: ['Top', 'Right', 'Bottom', 'Left'].map(side => input['border' + side + 'Width']),
      outline: input.outlineStyle, shadow: input.boxShadow, background: input.backgroundColor,
      frameBorder: frame.borderTopWidth, frameColor: frame.borderTopColor,
      frameShadow: frame.boxShadow, frameOutline: frame.outlineStyle, frameOutlineWidth: frame.outlineWidth,
    };
  });
}

export function assertFlatComposer(surface) {
  assert.deepEqual(surface.borders, ['0px', '0px', '0px', '0px']);
  assert.equal(surface.outline, 'none');
  assert.equal(surface.shadow, 'none');
  assert.match(surface.background, /^rgba\(\d+,\s*\d+,\s*\d+,\s*0\)$/);
  assert.ok(parseFloat(surface.frameBorder) > 0 && parseFloat(surface.frameBorder) <= 1, surface.frameBorder);
}

export async function verifyWorkbenchVisuals({ page, output, check }) {
  const previous = await page.evaluate(() => {
    const state = window.__newConversation.snapshot();
    return { session: state.sessions.work[0], themeMode: state.themeMode, themeColor: state.themeColor, textSize: state.textSize,
      sidebarCollapsed: state.sidebarCollapsed, reviewCollapsed: state.reviewCollapsed };
  });
  const metrics = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const settleTheme = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const screenshot = name => page.screenshot({ path: path.join(output, name + '.png') });
  const inspect = () => page.evaluate(() => {
    const app = document.querySelector('#app');
    const style = getComputedStyle(app);
    const rgb = value => {
      const probe = document.createElement('span');
      probe.style.color = value; app.append(probe);
      const channels = getComputedStyle(probe).color.match(/[\d.]+/g).slice(0, 3).map(Number);
      probe.remove();
      return channels.map(channel => {
        const normalized = channel / 255;
        return normalized <= .04045 ? normalized / 12.92 : ((normalized + .055) / 1.055) ** 2.4;
      }).reduce((total, channel, index) => total + channel * [.2126, .7152, .0722][index], 0);
    };
    const contrast = (foreground, background) => {
      const levels = [rgb(style.getPropertyValue(foreground)), rgb(style.getPropertyValue(background))].sort((left, right) => right - left);
      return (levels[0] + .05) / (levels[1] + .05);
    };
    return { theme: app.dataset.theme, viewport: innerWidth, document: document.documentElement.scrollWidth,
      bodyText: getComputedStyle(document.querySelector('.assistant-conclusion .response-markdown')).fontSize,
      userText: getComputedStyle(document.querySelector('.msg-user .response-markdown')).fontSize,
      inputText: getComputedStyle(document.querySelector('#chatInput')).fontSize,
      headerHeight: document.querySelector('.topbar').getBoundingClientRect().height,
      inputBorder: getComputedStyle(document.querySelector('.composer-box')).borderTopWidth,
      surfaceDistinct: style.getPropertyValue('--surface-shell').trim() !== style.getPropertyValue('--canvas').trim(),
      textContrast: contrast('--ink-2', '--canvas'), captionContrast: contrast('--ink-3', '--surface-1') };
  });
  try {
    await check('统一视觉：深浅与极简主题的对话、代码和侧栏保持可读', async () => {
      await page.evaluate(() => {
        window.__newConversation.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'saved', patch: {
          title: '整理项目中的重复工作', messages: [
            { t: 'user', text: '帮我整理项目中的 CSV 文件，保留原文件，并给出可复用的处理规则。' },
            { t: 'agent', text: '## 已整理处理方案\n\n先核对样本与字段，再生成可复用的本地规则。原文件保持只读，输出保存到你确认的位置。\n\n- 核对列名与必填字段\n- 按确认的规则去重\n- 生成独立结果，保留校验报告\n\n```typescript\nconst result = validateRows(inputRows);\nawait writeNewOutput(result);\n```\n\n**下一步**：选择一个获准样本，确认预期结果。这里是界面测试数据，没有实际读取或生成文件。' },
          ] } } });
        window.__newConversation.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } });
      });
      await page.locator('.response-markdown pre').waitFor();
      for (const theme of ['dark', 'light', 'minimal', 'custom']) {
        await page.evaluate(themeMode => window.__newConversation.dispatch({ type: 'SET', payload: { themeMode, themeColor: '#f2e4d5' } }), theme);
        await page.waitForFunction(theme => document.querySelector('#app').dataset.theme === theme, theme);
        await settleTheme();
        await page.locator('#chatInput').focus();
        const surface = await inspectComposerSurface(page);
        assertFlatComposer(surface);
        const result = await inspect();
        assert.ok(result.document <= result.viewport, JSON.stringify(result));
        assert.ok(parseFloat(result.bodyText) >= 15 && parseFloat(result.userText) >= 15 && parseFloat(result.inputText) >= 15, JSON.stringify(result));
        assert.ok(result.textContrast >= 4.5 && result.captionContrast >= 4.5, JSON.stringify(result));
        assert.equal(result.headerHeight, 46); assert.equal(result.inputBorder, '1px'); assert.equal(result.surfaceDistinct, true);
        metrics.push({ ...result, surface }); await screenshot('workbench-' + theme + '-1440');
      }
    });
    await check('统一视觉：大字号保留完整标尺，正文与输入同轴且品牌不受主题重绘', async () => {
      await page.evaluate(() => window.__newConversation.dispatch({ type: 'SET', payload: { textSize: 'large' } }));
      await settleTheme();
      const result = await inspect();
      assert.equal(result.bodyText, '17px'); assert.equal(result.inputText, '17px');
      const alignment = await page.evaluate(() => {
        const content = document.querySelector('.chat-message-list').getBoundingClientRect();
        const frame = document.querySelector('.composer-box').getBoundingClientRect();
        return { contentCenter: content.x + content.width / 2, inputCenter: frame.x + frame.width / 2,
          logo: document.querySelector('.topbar .codeghost-mark').getAttribute('src'),
          headingBorder: getComputedStyle(document.querySelector('.response-markdown h2')).borderBottomWidth };
      });
      assert.ok(Math.abs(alignment.contentCenter - alignment.inputCenter) < 2, JSON.stringify(alignment));
      assert.equal(alignment.logo, '/icon-codeghost.svg'); assert.equal(alignment.headingBorder, '0px');
      metrics.push({ ...result, alignment }); await screenshot('workbench-custom-large');
      await page.evaluate(() => window.__newConversation.dispatch({ type: 'SET', payload: { textSize: 'standard' } }));
    });
    await check('统一视觉：桌面小窗口、长标题、键盘焦点与快速收放不丢草稿', async () => {
      await page.evaluate(() => window.__newConversation.dispatch({ type: 'SET', payload: { themeMode: 'dark' } }));
      await page.evaluate(() => window.__newConversation.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'saved', patch: { title: '整理项目中的重复工作与校验报告'.repeat(8) } } }));
      await settleTheme();
      await page.getByRole('button', { name: '打开设置', exact: true }).focus();
      const idle = await inspectComposerSurface(page);
      const input = page.locator('#chatInput'); await input.fill('视觉回归草稿，不发送请求'); await input.focus();
      const focus = await inspectComposerSurface(page);
      assertFlatComposer(focus);
      assert.notEqual(focus.frameColor, idle.frameColor);
      assert.equal(focus.frameShadow, idle.frameShadow, '聚焦不能再叠加一层光圈');
      await input.press('Shift+Enter'); await page.keyboard.insertText('第二行草稿');
      assert.equal(await input.inputValue(), '视觉回归草稿，不发送请求\n第二行草稿');
      await input.fill('视觉回归草稿，不发送请求');
      await page.keyboard.press('Tab');
      const controlFocus = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement);
        return { input: document.activeElement.id === 'chatInput', outline: style.outlineStyle,
          width: style.outlineWidth };
      });
      assert.equal(controlFocus.input, false);
      assert.equal(controlFocus.outline, 'solid'); assert.equal(controlFocus.width, '2px');
      await page.emulateMedia({ forcedColors: 'active' });
      await input.focus();
      const highContrast = await inspectComposerSurface(page);
      assertFlatComposer(highContrast);
      assert.equal(highContrast.frameOutline, 'solid');
      assert.equal(highContrast.frameOutlineWidth, '2px');
      metrics.push({ focus, idle, controlFocus, highContrast });
      await screenshot('workbench-high-contrast-focus');
      await page.emulateMedia({ forcedColors: 'none' });
      for (const [width, height] of [[1280, 800], [1024, 720]]) {
        await page.setViewportSize({ width, height });
        const layout = await page.evaluate(() => {
          const box = document.querySelector('.composer-box').getBoundingClientRect();
          const send = document.querySelector('[aria-label="发送任务"]').getBoundingClientRect();
          return { viewport: innerWidth, document: document.documentElement.scrollWidth,
            footerFits: send.right <= box.right && send.bottom <= box.bottom };
        });
        assert.ok(layout.document <= width && layout.footerFits, JSON.stringify(layout));
        metrics.push({ width, height, ...layout }); await screenshot('workbench-desktop-' + width);
      }
      const timings = [];
      for (let index = 0; index < 12; index++) {
        const elapsed = await page.evaluate(async () => {
          const started = performance.now();
          const button = document.querySelector('.topbar [aria-controls="sidebar-panel"]');
          const expanded = button.getAttribute('aria-expanded'); button.click();
          while (button.getAttribute('aria-expanded') === expanded) await new Promise(requestAnimationFrame);
          return performance.now() - started;
        });
        assert.ok(elapsed < 1000, '侧栏点击没有及时响应: ' + elapsed); timings.push(elapsed);
      }
      assert.equal(await input.inputValue(), '视觉回归草稿，不发送请求');
      metrics.push({ interaction: '12次连续侧栏收放', samplesMs: timings, maxMs: Math.max(...timings), backend: 'synthetic' });
      await input.fill(''); await page.setViewportSize({ width: 1440, height: 960 });
    });
    await check('统一视觉：设置导航、模型入口与键盘关闭保留', async () => {
      for (const theme of ['dark', 'light']) {
        await page.evaluate(themeMode => window.__newConversation.dispatch({ type: 'SET', payload: {
          themeMode, modalSettings: true, settingsInitialTab: 'general' } }), theme);
        const dialog = page.getByRole('dialog', { name: '设置', exact: true });
        await dialog.locator('#settings-tab-general').waitFor();
        await settleTheme();
        await dialog.locator('#settings-tab-general').click();
        assert.equal(await dialog.locator('#settings-tab-general').getAttribute('aria-selected'), 'true');
        await screenshot('settings-general-' + theme);
        await dialog.locator('#settings-tab-models').click();
        assert.equal(await dialog.locator('#settings-tab-models').getAttribute('aria-selected'), 'true');
        const picker = dialog.locator('.mm-provider-selector');
        assert.equal(await picker.getAttribute('open'), null);
        assert.equal(await dialog.locator('.mm-side').isVisible(), false);
        if (theme === 'dark') {
          await picker.locator('summary').click();
          await picker.locator('.mm-item').filter({ hasText: 'DeepSeek' }).click();
          await page.waitForFunction(() => window.__newConversation.snapshot().mmProvider === 'deepseek');
          assert.equal(await picker.getAttribute('open'), null);
          const url = dialog.locator('#model-base-url');
          await url.fill('https://ui-test.invalid/v1');
          await picker.locator('summary').click();
          page.once('dialog', event => event.dismiss());
          await picker.locator('.mm-item').filter({ hasText: 'Anthropic' }).click();
          assert.equal(await page.evaluate(() => window.__newConversation.snapshot().mmProvider), 'deepseek');
          assert.equal(await url.inputValue(), 'https://ui-test.invalid/v1');
          assert.notEqual(await picker.getAttribute('open'), null);
          page.once('dialog', event => event.accept());
          await picker.locator('.mm-item').filter({ hasText: 'Anthropic' }).click();
          await page.waitForFunction(() => window.__newConversation.snapshot().mmProvider === 'anthropic');
          assert.equal(await picker.getAttribute('open'), null);
        }
        await dialog.locator('#model-api-key').waitFor();
        assert.ok((await dialog.locator('#model-base-url').boundingBox()).width > 400);
        assert.equal(await page.locator('.modal-mask').evaluate(element => getComputedStyle(element).backdropFilter), 'none');
        await screenshot('settings-models-' + theme);
        await picker.locator('summary').click(); await screenshot('settings-providers-' + theme);
        await picker.locator('summary').click();
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      }
      assert.equal(await page.getByRole('button', { name: '打开设置', exact: true }).isVisible(), true);
    });
  } finally {
    await page.evaluate(previous => {
      window.__newConversation.dispatch({ type: 'UPDATE_SESSION', payload: { id: 'saved', patch: previous.session } });
      window.__newConversation.dispatch({ type: 'SET', payload: { modalSettings: false, themeMode: previous.themeMode, themeColor: previous.themeColor, textSize: previous.textSize,
        sidebarCollapsed: previous.sidebarCollapsed, reviewCollapsed: previous.reviewCollapsed } });
    }, previous);
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.emulateMedia({ forcedColors: 'none' });
    await writeFile(path.join(output, 'visual-metrics.json'), JSON.stringify({ metrics, paidProvider: 'not_run', nativeGui: 'not_run' }, null, 2));
  }
}
