import assert from 'node:assert/strict';
import path from 'node:path';

const frames = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const distance = page => page.locator('.chat-scroll').evaluate(element =>
  element.scrollHeight - element.clientHeight - element.scrollTop);

export async function checkChatFollowing({ page, check, output }) {
  await page.evaluate(() => {
    const session = window.__models.snapshot().sessions.work.find(item => item.id === 'fixture-conversation');
    window.__chatFollowBase = structuredClone(session);
    const messages = Array.from({ length: 16 }, (_, index) => [
      { t: 'user', text: `第 ${index + 1} 项开发任务`, time: '12:00' },
      { t: 'agent', text: `### 验证 ${index + 1}\n\n已检查项目文件，并完成专项测试。\n\n`
        + '这是合成的长对话记录，用来验证布局与最新消息跟随。\n\n'.repeat(3), time: '12:01' },
    ]).flat();
    window.__models.dispatch({ type: 'UPDATE_SESSION', payload: { id: session.id, patch: { messages } } });
    window.__models.dispatch({ type: 'SET', payload: { sessionId: session.id } });
  });
  await frames(page);
  await page.locator('.chat-scroll').evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await frames(page);
  await page.screenshot({ path: path.join(output, 'chat-follow-latest.png') });
  await check('宽屏正文收束、输入区同轴且图标无框，不增加模型或网络调用', async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await frames(page);
    const geometry = await page.evaluate(() => {
      const messages = document.querySelector('.chat-message-list').getBoundingClientRect();
      const composer = document.querySelector('.composer-box').getBoundingClientRect();
      const style = getComputedStyle(document.querySelector('.response-markdown'));
      return { width: messages.width, centerDifference: Math.abs(messages.x + messages.width / 2
        - composer.x - composer.width / 2), textSize: style.fontSize,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
    });
    assert.ok(geometry.width <= 1000, JSON.stringify(geometry));
    assert.ok(geometry.centerDifference <= 2, JSON.stringify(geometry));
    assert.equal(geometry.textSize, '15px');
    assert.equal(geometry.overflow, false);
    await page.screenshot({ path: path.join(output, 'workbench-wide-dark.png') });
    await page.setViewportSize({ width: 1440, height: 960 });
    await frames(page);
  });
  await check('输入区增高、视口变化时自动跟随最新，不依赖新Token', async () => {
    assert.ok(await distance(page) <= 2);
    await page.locator('.composer').evaluate(element => {
      element.style.minHeight = `${element.getBoundingClientRect().height + 160}px`;
    });
    await frames(page);
    await frames(page);
    assert.ok(await distance(page) <= 2, `输入区增高后距底部 ${await distance(page)}px`);
    await page.locator('.composer').evaluate(element => element.style.removeProperty('min-height'));
    await page.setViewportSize({ width: 1440, height: 780 });
    await frames(page);
    assert.ok(await distance(page) <= 2);
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check('连续异步输出和被动滚动始终跟随，不显示无意义返回按钮', async () => {
    await page.evaluate(async () => {
      for (let index = 0; index < 24; index += 1) {
        const state = window.__models.snapshot();
        const session = state.sessions.work.find(item => item.id === state.sessionId);
        const messages = [...session.messages, { t: 'agent', text: `实时进度 ${index + 1}：完成文件检查。`, time: '12:02' }];
        window.__models.dispatch({ type: 'UPDATE_SESSION', payload: { id: session.id, patch: { messages } } });
        await new Promise(resolve => requestAnimationFrame(resolve));
        document.querySelector('.chat-scroll').dispatchEvent(new Event('scroll'));
      }
    });
    await frames(page);
    assert.ok(await distance(page) <= 2);
    assert.equal(await page.getByRole('button', { name: '回到最新消息', exact: true }).count(), 0);
  });
  await check('主动向上阅读暂停跟随，新消息不抢位置；悬浮入口恢复跟随', async () => {
    await page.locator('.chat-scroll').hover();
    await page.mouse.wheel(0, -650);
    await page.getByRole('button', { name: '回到最新消息', exact: true }).waitFor();
    await frames(page);
    const position = await page.locator('.chat-scroll').evaluate(element => element.scrollTop);
    await page.evaluate(() => {
      const state = window.__models.snapshot();
      const session = state.sessions.work.find(item => item.id === state.sessionId);
      window.__models.dispatch({ type: 'UPDATE_SESSION', payload: { id: session.id, patch: {
        messages: [...session.messages, { t: 'agent', text: '新的完成状态\n\n'.repeat(12), time: '12:03' }],
      } } });
    });
    await frames(page);
    assert.ok(Math.abs(await page.locator('.chat-scroll').evaluate(element => element.scrollTop) - position) < 2);
    const control = page.locator('.chat-latest');
    assert.ok((await control.boundingBox()).height <= 1, '返回入口不得再占整行空间');
    await page.screenshot({ path: path.join(output, 'chat-follow-reading-history.png') });
    await page.getByRole('button', { name: '回到最新消息', exact: true }).click();
    await frames(page);
    assert.ok(await distance(page) <= 2);
  });
  await check('键盘浏览历史、切换会话和异步恢复历史均正常', async () => {
    await page.locator('.chat-scroll').focus();
    await page.keyboard.press('Home');
    await page.getByRole('button', { name: '回到最新消息', exact: true }).waitFor();
    const other = await page.evaluate(() => window.__models.snapshot().sessions.work.find(item =>
      item.id !== 'fixture-conversation').id);
    await page.evaluate(id => window.__models.dispatch({ type: 'SET', payload: { sessionId: id } }), other);
    await frames(page);
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { sessionId: 'fixture-conversation' } }));
    await frames(page);
    assert.ok(await distance(page) <= 2);
    assert.equal(await page.locator('.chat-latest').count(), 0);
  });
  await check('工具内部长内容滚动不关闭外层跟随，异步高度变化继续追底', async () => {
    await page.locator('.chat-message-list').evaluate(element => {
      const nested = document.createElement('pre');
      nested.id = 'follow-nested-content';
      nested.style.cssText = 'height:100px;overflow-y:auto;white-space:pre-wrap';
      nested.textContent = '合成工具输出\n'.repeat(80);
      element.append(nested);
      nested.scrollTop = 200;
    });
    await frames(page);
    await page.locator('#follow-nested-content').hover();
    await page.mouse.wheel(0, -50);
    await frames(page);
    assert.equal(await page.locator('.chat-latest').count(), 0);
    await page.locator('#follow-nested-content').evaluate(element => element.remove());
    await frames(page);
    assert.ok(await distance(page) <= 2);
  });
  await page.evaluate(() => {
    const session = window.__chatFollowBase;
    window.__models.dispatch({ type: 'UPDATE_SESSION', payload: { id: session.id, patch: session } });
    delete window.__chatFollowBase;
  });
  await frames(page);
}
