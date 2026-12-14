import assert from 'node:assert/strict';
import path from 'node:path';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';

export async function verifyClientUiDetails({ page, check, label, theme, textSize, output }) {
  await page.evaluate(({ theme, textSize }) => {
    window.__uiDetailsRestore = window.__interaction.read();
    const original = window.__uiDetailsRestore.sessions.work[0];
    window.__interaction.dispatch({ type: 'SET', payload: { themeMode: theme, textSize, sidebarCollapsed: false,
      sessions: { work: [{ ...original, workspaceKind: 'project' }] } } });
  }, { theme, textSize });
  await check(label + '：项目徽章默认单独显示，悬浮和键盘显露动作且不抖动', async () => {
    await page.locator('.cg-conversation-tabs').getByRole('button', { name: '项目', exact: true }).click();
    const summary = page.locator('.project-session-group > summary').first();
    await summary.waitFor();
    await page.locator('#chatInput').focus();
    await page.mouse.move(1000, 20);
    await settleVisualTransitions(page);
    const opacity = () => summary.evaluate(element => [...element.querySelector('.project-session-actions').children]
      .map(child => Number(getComputedStyle(child).opacity)));
    assert.deepEqual(await opacity(), [1, 0]);
    const before = await summary.locator('.project-session-label').boundingBox();
    await summary.hover();
    await settleVisualTransitions(page);
    assert.deepEqual(await opacity(), [0, 1]);
    assert.deepEqual(await summary.locator('.project-session-label').boundingBox(), before);
    await page.mouse.move(1000, 20);
    await summary.focus();
    await settleVisualTransitions(page);
    assert.deepEqual(await opacity(), [0, 1]);
    await page.keyboard.press('Enter');
    assert.equal(await summary.evaluate(element => element.parentElement.open), false);
    await page.keyboard.press('Enter');
    assert.equal(await summary.evaluate(element => element.parentElement.open), true);
    await page.screenshot({ path: path.join(output, 'sidebar-' + label + '.png') });
  });
  await check(label + '：搜索仅由外层显示柔和焦点环，输入无原生线框', async () => {
    const search = page.getByRole('searchbox', { name: '搜索会话、任务或历史' });
    await search.focus();
    await settleVisualTransitions(page);
    const styles = await search.evaluate(element => {
      const input = getComputedStyle(element), wrapper = getComputedStyle(element.parentElement);
      return { border: input.borderWidth, outline: input.outlineStyle, shadow: input.boxShadow,
        wrapperBorder: wrapper.borderWidth, wrapperShadow: wrapper.boxShadow };
    });
    assert.equal(styles.border, '0px'); assert.equal(styles.outline, 'none'); assert.equal(styles.shadow, 'none');
    assert.equal(styles.wrapperBorder, '0px'); assert.notEqual(styles.wrapperShadow, 'none');
    await search.fill('不存在的合成关键词');
    await page.getByRole('button', { name: '清除会话搜索', exact: true }).click();
    assert.equal(await search.inputValue(), '');
    assert.equal(await page.locator('.project-session-group').count(), 1);
  });
  await check(label + '：命令面板搜索无硬边框，键盘选择、筛选、关闭和焦点返回可用', async () => {
    await page.locator('#chatInput').focus();
    await page.keyboard.press('Control+Shift+P');
    const palette = page.getByRole('dialog', { name: '命令面板', exact: true });
    const input = palette.getByRole('textbox', { name: '搜索命令' });
    await input.waitFor(); await settleVisualTransitions(page);
    const style = await input.evaluate(element => { const style = getComputedStyle(element); return { outline: style.outlineStyle, border: style.borderWidth, shadow: style.boxShadow, focused: document.activeElement === element }; });
    assert.deepEqual(style, { outline: 'none', border: '0px', shadow: 'none', focused: true });
    assert.equal(await palette.locator('.command-search kbd').evaluate(element => getComputedStyle(element).borderWidth), '0px');
    await input.press('ArrowDown');
    assert.equal(await palette.getByRole('option').nth(1).getAttribute('aria-selected'), 'true');
    await input.fill('不存在的合成命令xyz');
    await palette.getByText('没有匹配的命令', { exact: true }).waitFor();
    await input.press('Escape'); await palette.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#chatInput').evaluate(element => element === document.activeElement), true);
  });
  await check(label + '：执行模式收进模型旁徽章，切换真实状态且不显示独立方案气泡', async () => {
    const original = await page.evaluate(() => window.__interaction.read().exec);
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { exec: 'plan' } }));
    const badge = page.locator('.composer-execution-badge');
    await badge.getByText('先看方案', { exact: true }).waitFor();
    assert.equal(await page.locator('.composer-box > .sub').filter({ hasText: '当前为「先给我看方案」' }).count(), 0);
    assert.equal(await badge.evaluate(element => element.closest('.ctrl-models').querySelector('.sel-model') !== null), true);
    await badge.click();
    await page.locator('.exec-dropdown').getByRole('button', { name: '执行方式：边做边问我', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__interaction.read().exec), 'autoedit');
    assert.equal(await badge.innerText(), '边做边问');
    await page.evaluate(exec => window.__interaction.dispatch({ type: 'SET', payload: { exec } }), original);
  });
  await check(label + '：快捷键说明仅在帮助浮层，逐项捕获、冲突、取消和恢复可用', async () => {
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'shortcuts' } }));
    const settings = page.locator('.modal-settings');
    await settings.getByRole('button', { name: '快捷键帮助', exact: true }).waitFor();
    assert.equal(await settings.getByRole('button', { name: '点击组合键修改', exact: true }).count(), 0);
    assert.equal(await settings.locator('.shortcut-instructions').count(), 0);
    assert.equal(await settings.getByText('快捷键规则', { exact: true }).count(), 0);
    await settings.getByRole('button', { name: '快捷键帮助', exact: true }).hover();
    await page.getByRole('tooltip').filter({ hasText: '点击下方的按键组合修改' }).waitFor();
    const row = settings.locator('.shortcut-row').filter({ hasText: '打开命令面板' });
    const capture = row.locator('.shortcut-capture');
    const original = await capture.innerText();
    assert.equal(await capture.evaluate(element => getComputedStyle(element).borderWidth), '0px');
    assert.equal(await capture.evaluate(element => getComputedStyle(element).backgroundColor === getComputedStyle(element.closest('.shortcut-row')).backgroundColor), false);
    await capture.click();
    assert.match(await capture.innerText(), /请按组合键/);
    await page.keyboard.press('Escape');
    assert.equal(await settings.isVisible(), true); assert.equal(await capture.innerText(), original);
    await capture.click(); await page.keyboard.press('Control+Shift+Y');
    assert.equal(await capture.innerText(), 'Ctrl+Shift+Y');
    await capture.click(); await page.keyboard.press('Control+N');
    assert.match(await capture.innerText(), /请按组合键/);
    await page.keyboard.press('Escape');
    assert.equal(await capture.innerText(), 'Ctrl+Shift+Y');
    await page.getByRole('button', { name: '清除“打开命令面板”快捷键', exact: true }).click();
    assert.equal(await capture.innerText(), '未设置');
    await page.getByRole('button', { name: '恢复默认快捷键', exact: true }).click();
    assert.equal(await capture.innerText(), 'Ctrl+K');
    await page.screenshot({ path: path.join(output, 'shortcuts-' + label + '.png') });
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
  });
  await page.evaluate(() => {
    const original = window.__uiDetailsRestore;
    window.__interaction.dispatch({ type: 'SET', payload: { sessions: original.sessions, sessionId: original.sessionId,
      modalSettings: false, settingsInitialTab: original.settingsInitialTab, sideTab: 'sessions' } });
    delete window.__uiDetailsRestore;
  });
}
