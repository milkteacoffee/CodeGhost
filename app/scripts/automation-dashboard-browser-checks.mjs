import assert from 'node:assert/strict';
import path from 'node:path';

export async function verifyAutomationDashboard({ page, check, label, textSize, output }) {
  await check(label + '：状态筛选、长内容和主题层级', async () => {
    await page.evaluate(async () => {
      const { scheduledTaskStore } = await import('/src/api/scheduledTaskStore.ts');
      await scheduledTaskStore.change(data => {
        const original = data.tasks[0];
        data.tasks.push({ ...original, id: 'fixture-enabled', name: '待执行代码检查', enabled: true,
          nextRunAt: Date.now() + 86400000, prompt: '检查当前项目的改动并整理摘要。'.repeat(100),
          model: 'very-long-fixture-model-name-'.repeat(10), workspace: 'D:/fixture/' + 'long-project-'.repeat(30) });
        data.tasks.push({ ...original, id: 'fixture-paused', name: '手动暂停任务', enabled: false });
        data.tasks.push({ ...original, id: 'fixture-running', name: '正在执行任务', enabled: true, nextRunAt: Date.now() + 86400000 });
        data.runs.unshift({ id: 'fixture-active-run', taskId: 'fixture-running', taskName: '正在执行任务', status: 'running',
          startedAt: Date.now(), scheduledAt: Date.now(), summary: '合成状态展示，不启动真实执行。' });
      });
    });
    await page.locator('.automation-task-card').filter({ hasText: '待执行代码检查' }).waitFor();
    assert.equal(await page.locator('.automation-task-card').count(), 4);
    const runningCard = page.getByRole('article', { name: '正在执行任务', exact: true });
    assert.equal(await runningCard.getByRole('button', { name: '编辑', exact: true }).isEnabled(), false);
    assert.equal(await runningCard.getByRole('button', { name: '删除', exact: true }).isEnabled(), false);
    assert.equal(await runningCard.getByRole('button', { name: '停止本次', exact: true }).isEnabled(), true);
    await page.getByRole('combobox', { name: '任务状态' }).click();
    await page.getByRole('option', { name: '已暂停', exact: true }).click();
    assert.equal(await page.locator('.automation-task-card').count(), 1);
    assert.match(await page.locator('.automation-task-card').innerText(), /手动暂停任务/);
    await page.getByRole('combobox', { name: '任务状态' }).click();
    await page.getByRole('option', { name: '需处理', exact: true }).click();
    assert.equal(await page.locator('.automation-task-card').count(), 1);
    await page.getByRole('searchbox', { name: '搜索自动化任务' }).fill('无匹配的合成筛选');
    assert.equal(await page.locator('.automation-task-card').count(), 0);
    assert.equal(await page.getByRole('button', { name: '新建定时任务', exact: true }).isVisible(), true);
    assert.equal(await page.getByRole('button', { name: '创建第一个任务', exact: true }).count(), 0);
    await page.getByRole('searchbox', { name: '搜索自动化任务' }).fill('');
    await page.getByRole('combobox', { name: '任务状态' }).click();
    await page.getByRole('option', { name: '全部状态', exact: true }).click();
    const visuals = await page.evaluate(() => {
      const main = document.querySelector('#automation-workspace');
      const card = document.querySelector('.automation-task-card');
      const navigation = document.querySelector('.cg-workspace-navigation button[aria-pressed="true"]');
      return { overflow: document.documentElement.scrollWidth > innerWidth + 1 || [...main.querySelectorAll('article')].some(element => element.scrollWidth > element.clientWidth + 1),
        padding: Number.parseFloat(getComputedStyle(card).paddingLeft),
        differentLayers: getComputedStyle(main).backgroundColor !== getComputedStyle(card).backgroundColor,
        selectedBackground: getComputedStyle(navigation).backgroundColor,
        fontSize: Number.parseFloat(getComputedStyle(card.querySelector('p')).fontSize) };
    });
    assert.equal(visuals.overflow, false); assert.ok(visuals.padding >= 24);
    assert.equal(visuals.differentLayers, true); assert.notEqual(visuals.selectedBackground, 'rgba(0, 0, 0, 0)');
    assert.ok(visuals.fontSize >= (textSize === 'large' ? 16 : 14));
    await page.screenshot({ path: path.join(output, 'dashboard-' + label + '.png') });
    await page.evaluate(async () => {
      const { scheduledTaskStore } = await import('/src/api/scheduledTaskStore.ts');
      await scheduledTaskStore.change(data => { data.tasks = data.tasks.filter(task => !task.id.startsWith('fixture-'));
        data.runs = data.runs.filter(run => run.id !== 'fixture-active-run'); });
    });
  });
  await check(label + '：存储失败禁用操作、重新读取可恢复', async () => {
    await page.evaluate(async () => {
      const { scheduledTaskStore } = await import('/src/api/scheduledTaskStore.ts');
      await scheduledTaskStore.change(() => { throw new Error('合成保存失败'); }).catch(() => undefined);
    });
    await page.getByRole('alert').filter({ hasText: '定时任务变更未保存' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '新建定时任务', exact: true }).isEnabled(), false);
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '定时任务变更未保存' }).waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button', { name: '新建定时任务', exact: true }).isEnabled(), true);
  });
  await check(label + '：删除确认保留结果、运行记录独立搜索', async () => {
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: '删除', exact: true }).click();
    assert.equal(await page.locator('.automation-task-card').count(), 1);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await page.locator('.automation-task-card').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /运行记录/ }).click();
    assert.equal(await page.locator('.automation-run').count(), 1);
    await page.getByRole('searchbox', { name: '搜索运行记录' }).fill('没有这个记录');
    assert.equal(await page.locator('.automation-run').count(), 0);
    await page.getByRole('button', { name: '清除任务搜索', exact: true }).click();
    assert.equal(await page.locator('.automation-run').count(), 1);
  });
  await check(label + '：无历史新用户入口、侧栏收放与切回聊天', async () => {
    await page.evaluate(() => window.__interaction.dispatch({ type: 'SET', payload: { sessions: { work: [] }, sessionId: '', sideTab: 'sessions', sidebarCollapsed: true } }));
    await page.getByRole('button', { name: '自动化', exact: true }).click();
    await page.locator('#automation-workspace').waitFor();
    assert.equal(await page.getByRole('navigation', { name: '工作内容' }).isVisible(), true);
    await page.getByRole('button', { name: '收起会话侧栏', exact: true }).click();
    assert.equal(await page.locator('#automation-workspace').isVisible(), true);
    await page.getByRole('button', { name: '展开会话侧栏', exact: true }).click();
    await page.getByRole('button', { name: '会话', exact: true }).click();
    assert.equal(await page.locator('#chatInput').isVisible(), true);
    assert.equal(await page.locator('#automation-workspace').count(), 0);
  });
}
