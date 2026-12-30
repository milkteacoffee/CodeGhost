import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkProjectConventions({ page, output, check }) {
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    const fixture = window.conventionFixture = { mode: 'normal', scans: [] };
    const invoke = async (command, args) => {
      if (command === 'path_exists') return { success: true, data: false };
      if (command === 'read_project_instructions') return fixture.mode === 'normal'
        ? [{ path: 'AGENTS.md', content: '优先使用已有封装。' }] : [];
      if (command !== 'read_project_conventions') return original(command, args);
      fixture.scans.push(args.workspacePath);
      if (fixture.mode === 'error') throw Error('合成读取失败');
      return { partial: fixture.mode === 'partial', files: fixture.mode === 'normal' ? [
        { path: 'docs/代码规范.md', kind: 'guide', content: '组件命名使用大驼峰。', stamp: 'a'.repeat(64) },
        { path: '.editorconfig', kind: 'config', content: 'indent_size = 2', stamp: 'b'.repeat(64) },
        { path: 'src/api/orders.ts', kind: 'helper', content: 'export function loadOrder() {}\nexport function saveOrder() {}', stamp: 'c'.repeat(64) },
      ] : [] };
    };
    window.__TAURI_INTERNALS__.invoke = window.__TAURI__.core.invoke = invoke;
  });
  const patch = values => page.evaluate(async data => {
    const { getAgentSettings, saveAgentSettings } = await import('/src/api/agentSettings.ts');
    saveAgentSettings({ ...getAgentSettings(), ...data });
  }, values);
  const mode = value => page.evaluate(next => { window.conventionFixture.mode = next; }, value);
  const panel = page.locator('.convention-memory');
  const open = () => page.getByRole('button', { name: /代码规范与常用方法/ }).click();
  const toggle = panel.getByRole('switch');
  const refresh = panel.getByRole('button', { name: '重新扫描' });
  const clear = panel.getByRole('button', { name: '清除规范缓存' });
  const scans = () => page.evaluate(() => window.conventionFixture.scans);
  const workspace = workspacePath => page.evaluate(value => window.__interaction.dispatch({
    type: 'SET', payload: { workspacePath: value },
  }), workspacePath);
  const root = 'D:/fixture/interaction-project';
  const readMemory = () => page.evaluate(() => ['codeghost.user-memory.v1', 'codeghost.project-memory.v1']
    .map(key => window.__interactionBackend.disk.get(key) ?? null));
  await check('全局偏好示例仅新建草稿，切换范围后仍可继续编辑', async () => {
    await page.getByRole('searchbox', { name: '搜索设置' }).fill('代码规范');
    await page.locator('#settings-tab-agent').click();
    const before = await readMemory();
    const group = page.getByRole('group', { name: '全局偏好示例' });
    await group.waitFor({ state: 'visible' });
    assert.equal(await group.getByRole('button').count(), 3);
    await page.screenshot({ path: path.join(output, 'memory-templates.png') });
    await group.getByRole('button', { name: /结论优先/ }).press('Enter');
    const title = page.getByLabel('个人记忆标题'), content = page.getByLabel('个人记忆内容');
    assert.equal(await title.inputValue(), '结论优先');
    assert.match(await content.inputValue(), /先给结论/);
    await content.fill('先说结论，再列待办。');
    await page.getByRole('button', { name: '稍后编辑' }).click();
    await group.waitFor({ state: 'hidden' });
    const personal = page.getByRole('button', { name: '全局记忆', exact: true });
    await personal.press('ArrowRight');
    const project = page.getByRole('button', { name: '当前项目记忆', exact: true });
    await project.press('ArrowLeft');
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    assert.equal(await content.inputValue(), '先说结论，再列待办。');
    await page.keyboard.press('Escape');
    await project.click();
    assert.deepEqual(await readMemory(), before);
    assert.equal(await page.getByText('先说结论，再列待办。').count(), 0);
  });
  await check('打开项目记忆只读缓存，主动扫描可核对规范与常用方法来源', async () => {
    await open();
    assert.deepEqual(await scans(), []);
    assert.equal(await clear.isDisabled(), true);
    await refresh.focus();
    await page.keyboard.press('Enter');
    await panel.getByText('loadOrder').waitFor({ timeout: 5000 });
    const more = panel.locator('summary[aria-label="src/api/orders.ts 另 1 项"]');
    assert.equal(await panel.getByText('saveOrder').isVisible(), false);
    await more.press('Enter');
    await panel.getByText('saveOrder').waitFor({ timeout: 2000 });
    await more.press('Space');
    assert.equal(await panel.getByText('saveOrder').isVisible(), false);
    assert.deepEqual(await scans(), [root]);
    for (const value of ['AGENTS.md', '优先使用已有封装', 'docs/代码规范.md', '大驼峰', 'indent_size=2', 'src/api/orders.ts']) {
      assert.ok((await panel.innerText()).includes(value), value);
    }
    assert.doesNotMatch(await panel.innerText(), /阿里编码规范/);
    assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    await page.screenshot({ path: path.join(output, 'conventions.png') });
  });
  await check('键盘切换规范面板，明暗主题和 125% 缩放下来源及操作保持可见', async () => {
    const trigger = page.getByRole('button', { name: /代码规范与常用方法/ });
    await trigger.press('Enter');
    await panel.waitFor({ state: 'hidden' });
    await trigger.press('Enter');
    await panel.waitFor({ state: 'visible' });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => {
        document.documentElement.style.zoom = '1.25';
        window.__interaction.dispatch({ type: 'SET', payload: { themeMode: value } });
      }, theme);
      await page.locator('#app[data-theme="' + theme + '"]').waitFor();
      await panel.scrollIntoViewIfNeeded();
      assert.ok(await panel.evaluate(element => [element, ...element.querySelectorAll('.convention-actions, .convention-sources, li')]
        .every(row => row.scrollWidth <= row.clientWidth + 1)));
      assert.ok(await refresh.isVisible() && await clear.isVisible());
      await page.screenshot({ path: path.join(output, 'conventions-' + theme + '-125.png') });
    }
    await page.evaluate(() => { document.documentElement.style.zoom = ''; });
  });
  await check('暂停整理、关闭项目规则或切换项目都不会沿用其他项目的规范', async () => {
    await toggle.click();
    await panel.getByText(/已暂停整理/).waitFor();
    assert.equal(await page.evaluate(async () => (await import('/src/api/agentSettings.ts')).getAgentSettings().projectConventionsEnabled), false);
    await toggle.click();
    await panel.getByText('loadOrder').waitFor();
    await patch({ projectRulesEnabled: false });
    await panel.getByText(/项目规则已关闭/).waitFor();
    assert.equal(await toggle.isDisabled(), true);
    assert.equal(await refresh.count(), 0);
    await patch({ projectRulesEnabled: true });
    await workspace('D:/fixture/second');
    await open();
    assert.doesNotMatch(await panel.innerText(), /loadOrder/);
    await workspace(root);
    await open();
    await panel.getByText('loadOrder').waitFor();
    assert.deepEqual(await scans(), [root]);
    await mode('error');
    await refresh.click();
    await panel.getByRole('alert').waitFor();
    assert.match(await panel.innerText(), /loadOrder/);
    await clear.click();
    await panel.getByText('loadOrder').waitFor({ state: 'detached' });
    assert.equal(await clear.isDisabled(), true);
  });
  await check('扫描不完整时提示补查，未发现规范时标明内置技能是否可用', async () => {
    await mode('partial');
    await refresh.click();
    await panel.getByText(/仅扫描了部分文件/).waitFor();
    await mode('empty');
    await refresh.click();
    await panel.getByText(/默认参考内置的阿里编码规范/).waitFor();
    await patch({ disabledBuiltinSkills: ['codeghost-alibaba-style'] });
    await panel.getByText(/阿里编码规范技能不可用/).waitFor();
    await patch({ disabledBuiltinSkills: [] });
    await panel.getByText(/默认参考内置的阿里编码规范/).waitFor();
    await patch({ skillsEnabled: false });
    await panel.getByText(/阿里编码规范技能不可用/).waitFor();
    await patch({ skillsEnabled: true });
  });
  await check('手动添加项目规范后优先使用项目约定，清除扫描缓存保留手动记忆', async () => {
    const before = await readMemory();
    const templates = page.getByRole('group', { name: '项目约定示例' });
    await templates.getByRole('button', { name: /复用公共方法/ }).press('Space');
    assert.match(await page.getByLabel('项目记忆标题').inputValue(), /开发约定/);
    assert.match(await page.getByLabel('项目记忆内容').inputValue(), /工具函数/);
    await page.keyboard.press('Escape');
    await templates.waitFor({ state: 'hidden' });
    assert.deepEqual(await readMemory(), before);
    await panel.getByText(/默认参考内置的阿里编码规范/).waitFor();
    await page.getByRole('button', { name: '新建记忆', exact: true }).click();
    assert.equal(await page.getByLabel('项目记忆内容').inputValue(), '');
    await page.getByLabel('项目记忆标题').fill('项目编码规范');
    await page.getByLabel('项目记忆内容').fill('优先使用订单查询接口。');
    await page.getByRole('button', { name: '保存记忆' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await panel.getByText(/项目记忆已有约定/).waitFor();
    await clear.click();
    await panel.getByText(/项目记忆已有约定/).waitFor({ state: 'detached' });
    await page.getByText('优先使用订单查询接口。', { exact: true }).waitFor();
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    assert.match(await page.getByLabel('项目记忆内容').inputValue(), /工具函数/);
    await page.keyboard.press('Escape');
    // 后续用例返回工作区时，只同意丢弃本轮夹具中未提交的两条示例。
    page.once('dialog', dialog => dialog.type() === 'confirm' && dialog.message().includes('未保存的记忆草稿')
      ? dialog.accept() : dialog.dismiss());
  });
}
