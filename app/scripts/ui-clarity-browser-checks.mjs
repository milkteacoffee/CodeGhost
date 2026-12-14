import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkUiClarity({ page, check, output }) {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await check('品牌在首屏、双侧栏与125%缩放下始终位于窗口正中', async () => {
    for (const [width, zoom, collapsed] of [[1680, 1, false], [1440, 1, true], [1280, 1.25, false], [1120, 1, false]]) {
      await page.setViewportSize({ width, height: 960 });
      await page.evaluate(({ zoom, collapsed }) => { document.body.style.zoom = String(zoom); window.__models.dispatch({ type: 'SET', payload: { sidebarCollapsed: collapsed, reviewCollapsed: collapsed } }); }, { zoom, collapsed });
      await settle();
      const brand = await page.locator('.topbar .brand').boundingBox();
      assert.ok(brand && Math.abs(brand.x + brand.width / 2 - width / 2) <= 2, JSON.stringify({ width, zoom, brand }));
      for (const selector of ['.topbar-start', '.topbar-end']) {
        const bounds = await page.locator(selector).boundingBox();
        assert.ok(bounds && (selector.endsWith('start') ? bounds.x + bounds.width <= brand.x : bounds.x >= brand.x + brand.width));
      }
      const resources = await page.locator('.resource-strip').boundingBox();
      const controls = await page.locator('.window-controls').boundingBox();
      assert.ok(resources && controls && controls.x - resources.x - resources.width < 50 * zoom, JSON.stringify({ width, zoom, resources, controls }));
      assert.ok(controls.x + controls.width >= width - 2, '窗口控制必须守在窗口右端');
      await page.screenshot({ path: path.join(output, 'clarity-titlebar-' + width + '.png') });
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.evaluate(() => { document.body.style.zoom = '1'; window.__models.dispatch({ type: 'SET', payload: { sidebarCollapsed: false, reviewCollapsed: false } }); });
  });
  await check('项目工具和后台数量悬浮/聚焦显示简短用途', async () => {
    for (const [name, title] of [['项目搜索与组件', '项目工具'], ['后台运行管理', '后台运行管理']]) {
      const button = page.getByRole('button', { name, exact: true });
      await button.hover();
      const tooltip = page.getByRole('tooltip'); await tooltip.waitFor();
      assert.ok((await tooltip.innerText()).includes(title));
      assert.ok((await tooltip.innerText()).length < 100);
      await page.mouse.move(800, 400);
      await tooltip.waitFor({ state: 'hidden' });
      await button.focus(); await page.getByRole('tooltip').waitFor();
      await button.blur();
    }
    await page.getByRole('textbox', { name: '任务输入框', exact: true }).hover();
    await page.waitForTimeout(350);
    assert.equal(await page.getByRole('tooltip').count(), 0, '任务输入框不应再弹出冗长填写说明');
  });
  await check('Agent默认只展示常用偏好，记忆与技能按需展开，高级配置不丢失', async () => {
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.getByRole('tab', { name: 'Agent 与 Skills', exact: true }).click();
    const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
    if (await advanced.getAttribute('aria-checked') === 'true') await advanced.click();
    assert.equal(await page.getByRole('switch', { name: '修改后自动验证', exact: true }).isVisible(), true);
    assert.equal(await page.getByRole('combobox', { name: '输出风格', exact: true }).isVisible(), true);
    assert.equal(await page.getByRole('combobox', { name: '任务执行轮次', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '新建自定义 Agent', exact: true }).count(), 0);
    const summaries = page.locator('.agent-settings-group > summary');
    assert.deepEqual(await summaries.allTextContents(), ['记忆与规则', '技能 Skills']);
    for (const summary of await summaries.all()) {
      assert.equal(await summary.evaluate(element => element.parentElement.open), false);
      await summary.click(); assert.equal(await summary.evaluate(element => element.parentElement.open), true);
      await summary.click();
    }
    await page.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: path.join(output, 'clarity-agent-basic.png') });
    const before = await page.evaluate(async () => JSON.stringify((await import('/src/api/agentSettings.ts')).getAgentSettings()));
    await advanced.click();
    for (const title of ['执行与缓存', '自定义输出风格', '自定义 Agent', '斜杠命令', '自动化 Hooks']) {
      const summary = summaries.filter({ hasText: title }); await summary.click(); await summary.click();
    }
    await advanced.click();
    assert.equal(await page.evaluate(async () => JSON.stringify((await import('/src/api/agentSettings.ts')).getAgentSettings())), before);
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
  });
  await check('收起分组内的技能、缓存和输出风格可编辑并持久化', async () => {
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__claritySkillInvoke = original;
      const invoke = (command, args) => command === 'list_project_skills' ? Promise.resolve([{ name: 'fixture-skill', description: '合成项目技能', source: '.agents/skills/fixture/SKILL.md' }, { name: 'fallback-skill', description: '', source: '.agents/skills/fallback/SKILL.md' }]) : original(command, args);
      window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
    });
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.getByRole('tab', { name: 'Agent 与 Skills', exact: true }).click();
    const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
    if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
    await page.getByRole('button', { name: '导入项目配置', exact: true }).click();
    const group = title => page.locator('.agent-settings-group').filter({ has: page.locator(':scope > summary').filter({ hasText: title }) });
    await group('技能 Skills').locator(':scope > summary').click();
    assert.equal(await page.getByText('fixture-skill', { exact: true }).isVisible(), true);
    for (const name of ['启用 Skills', '自动发现项目 Skills', '加载项目规则']) {
      const button = page.getByRole('switch', { name, exact: true }); const before = await button.getAttribute('aria-checked');
      await button.click(); assert.notEqual(await button.getAttribute('aria-checked'), before); await button.click();
    }
    for (let index = 0; index < 2; index++) await page.getByRole('button', { name: '新建自定义 Skill', exact: true }).click();
    await page.getByRole('textbox', { name: 'Skill 名称', exact: true }).first().fill('清晰技能');
    await page.getByRole('textbox', { name: 'Skill 描述', exact: true }).first().fill('合成使用场景');
    await page.getByRole('textbox', { name: 'Skill 指令', exact: true }).first().fill('只读检查输入，给出验证结果');
    const enabled = page.getByRole('switch', { name: '启用自定义 Skill', exact: true }).first(); await enabled.click(); await enabled.click();
    assert.equal(await page.evaluate(async () => (await import('/src/api/agentSettings.ts')).getAgentSettings().userSkills[0].name), '清晰技能');
    for (let index = 0; index < 2; index++) await page.getByRole('button', { name: '删除自定义 Skill', exact: true }).first().click();
    await group('执行与缓存').locator(':scope > summary').click();
    const rounds = page.getByRole('combobox', { name: '任务执行轮次', exact: true }); await rounds.click(); await page.getByRole('option', { name: '20 轮', exact: true }).click();
    assert.equal(await page.evaluate(async () => (await import('/src/api/agentSettings.ts')).getAgentSettings().executionRoundBudget), 20);
    await rounds.click(); await page.getByRole('option', { name: '40 轮（默认）', exact: true }).click();
    for (const name of ['文件读取缓存', '目录执行缓存', 'Git与索引执行缓存', '只读重复回灌']) {
      const button = page.getByRole('switch', { name, exact: true }); const before = await button.getAttribute('aria-checked');
      await button.click(); assert.notEqual(await button.getAttribute('aria-checked'), before); await button.click();
    }
    await group('自定义输出风格').locator(':scope > summary').click();
    for (let index = 0; index < 2; index++) await page.getByRole('button', { name: '新建输出风格', exact: true }).click();
    await page.getByRole('textbox', { name: '输出风格名称', exact: true }).first().fill('精简结果');
    await page.getByRole('textbox', { name: '输出风格内容', exact: true }).first().fill('只给结论和必要证据');
    const styleId = await page.evaluate(async () => (await import('/src/api/agentSettings.ts')).getAgentSettings().customOutputStyles[0].id);
    const styles = page.getByRole('combobox', { name: '输出风格', exact: true }); await styles.scrollIntoViewIfNeeded(); await settle(); await styles.click(); const styleOption = page.getByRole('option').filter({ hasText: '精简结果' }); await styleOption.waitFor(); const styleBounds = await styleOption.boundingBox(); assert.ok(styleBounds); await page.mouse.click(styleBounds.x + styleBounds.width / 2, styleBounds.y + styleBounds.height / 2);
    assert.equal(await page.evaluate(async () => (await import('/src/api/agentSettings.ts')).getAgentSettings().outputStyleId), styleId);
    await page.getByRole('button', { name: '删除输出风格', exact: true }).first().click();
    assert.equal(await page.evaluate(async () => (await import('/src/api/agentSettings.ts')).getAgentSettings().outputStyleId), 'default');
    await page.getByRole('button', { name: '删除输出风格', exact: true }).first().click();
    await advanced.click();
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭窗口', exact: true }).click();
    await page.evaluate(() => { window.__TAURI_INTERNALS__.invoke = window.__claritySkillInvoke; window.__TAURI__.core.invoke = window.__claritySkillInvoke; });
    await page.getByRole('button', { name: '项目搜索与组件', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '项目搜索与组件', exact: true }).getAttribute('aria-expanded'), 'true');
    await page.getByRole('button', { name: '项目搜索与组件', exact: true }).click();
  });
  await check('普通目录与零分支不显示错误；真实Git错误可展开且迟到请求不串项目', async () => {
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__clarityIpc = { git: 'normal' };
      const invoke = async (command, args) => {
        if (command === 'git_list_branches') {
          if (window.__clarityIpc.git === 'late') return new Promise(resolve => { window.__lateBranches = resolve; });
          if (window.__clarityIpc.git === 'missing') return { success: false, error: 'Not a git repository in the active workspace' };
          if (window.__clarityIpc.git === 'error') return { success: false, error: 'Access denied' };
          if (window.__clarityIpc.git === 'empty') return { success: true, data: [] };
        }
        if (command === 'search_files') return [{ path: 'D:/fixture/interaction-project/src/example.ts', relative_path: 'src/example.ts', file_name: 'example.ts', is_dir: false, size: 22 }];
        if (command === 'read_file') return { success: true, data: 'file-reference-sentinel' };
        if (command === 'plugin:dialog|open') return window.__clarityIpc.selection === undefined ? ['D:/fixture/attachment.txt'] : window.__clarityIpc.selection;
        if (command === 'read_attachment') return { path: args.path, name: 'attachment.txt', kind: 'text', mime: 'text/plain', size: 19, content: 'attachment-sentinel' };
        return original(command, args);
      };
      window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
    });
    const refresh = async mode => {
      await page.evaluate(mode => { window.__clarityIpc.git = mode; window.__models.dispatch({ type: 'SET', payload: { workspaceRevision: window.__models.snapshot().workspaceRevision + 1 } }); }, mode);
      await settle();
    };
    for (const mode of ['missing', 'empty']) { await refresh(mode); await page.waitForFunction(() => !document.querySelector('.branch-switcher')); assert.equal(await page.getByText('Not a git repository in the active workspace', { exact: true }).count(), 0); }
    await refresh('error');
    await page.getByRole('button', { name: '管理 Git 分支', exact: true }).click();
    const issue = page.locator('.branch-error');
    assert.equal(await issue.locator('summary').innerText(), '无法读取 Git 项目文件夹');
    assert.equal(await issue.getAttribute('open'), null); await issue.locator('summary').click();
    assert.equal(await issue.locator('pre').innerText(), 'Access denied');
    await refresh('late'); await page.waitForFunction(() => Boolean(window.__lateBranches));
    await refresh('normal'); await page.getByRole('button', { name: '管理 Git 分支', exact: true }).waitFor();
    await page.evaluate(() => window.__lateBranches({ success: false, error: 'Not a git repository in the active workspace' }));
    await settle(); assert.equal(await page.getByRole('button', { name: '管理 Git 分支', exact: true }).isVisible(), true);
  });
  await check('原位编辑与主输入等宽，文件/命令候选、附件选择粘贴拖放及错误反馈可用', async () => {
    await page.getByRole('button', { name: '编辑并重发', exact: true }).first().click();
    const editor = page.getByRole('form', { name: '编辑当前消息', exact: true });
    const input = editor.getByRole('textbox', { name: '消息内容', exact: true });
    const bounds = await editor.boundingBox(); const main = await page.locator('.composer-box').last().boundingBox();
    assert.ok(bounds && main && bounds.width >= main.width * .85, JSON.stringify({ bounds, main }));
    await editor.evaluate(element => { for (const type of ['dragenter', 'dragover', 'dragleave']) element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); });
    await page.evaluate(() => { window.__clarityIpc.selection = null; });
    await editor.getByRole('button', { name: '编辑消息添加附件', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.inline-message-editor [disabled]'));
    await page.evaluate(() => { window.__clarityIpc.selection = Array.from({ length: 13 }, (_, index) => 'D:/fixture/' + index + '.txt'); });
    await editor.getByRole('button', { name: '编辑消息添加附件', exact: true }).click();
    assert.ok((await editor.getByRole('alert').innerText()).includes('最多'));
    await editor.evaluate(element => { const dataTransfer = new DataTransfer(); for (let index = 0; index < 13; index++) dataTransfer.items.add(new File(['note'], index + '.txt', { type: 'text/plain' })); element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })); });
    assert.ok((await editor.getByRole('alert').innerText()).includes('最多'));
    await page.evaluate(() => { window.__clarityIpc.selection = 'D:/fixture/attachment.txt'; });
    await editor.getByRole('button', { name: '编辑消息添加附件', exact: true }).click();
    await editor.getByRole('button', { name: '移除编辑附件 attachment.txt', exact: true }).waitFor();
    await editor.getByRole('button', { name: '移除编辑附件 attachment.txt', exact: true }).click();
    await page.evaluate(() => { delete window.__clarityIpc.selection; });
    await editor.getByRole('button', { name: '编辑消息引用文件', exact: true }).click();
    await page.locator('.reference-autocomplete').waitFor(); await input.press('Escape');
    await editor.getByRole('button', { name: '编辑消息选择命令', exact: true }).click();
    await page.locator('.reference-autocomplete').waitFor(); await input.press('Escape');
    await editor.getByRole('button', { name: '编辑消息引用文件', exact: true }).click();
    await page.getByRole('button', { name: /引用 example.ts/ }).click();
    assert.ok((await input.inputValue()).includes('@src/example.ts'));
    await editor.getByRole('button', { name: '编辑消息选择命令', exact: true }).click();
    await page.locator('.reference-autocomplete .autocomplete-item').first().click();
    assert.ok((await input.inputValue()).includes('/'));
    await editor.getByRole('button', { name: '编辑消息添加附件', exact: true }).click();
    await editor.getByRole('button', { name: '移除编辑附件 attachment.txt', exact: true }).waitFor();
    await editor.getByRole('button', { name: '移除编辑附件 attachment.txt', exact: true }).click();
    await input.evaluate(element => { const clipboardData = new DataTransfer(); clipboardData.items.add(new File(['pasted-note'], 'pasted.txt', { type: 'text/plain' })); element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })); });
    await editor.getByRole('button', { name: '移除编辑附件 pasted.txt', exact: true }).waitFor();
    await editor.evaluate(element => { const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(['dropped-note'], 'dropped.txt', { type: 'text/plain' })); element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })); });
    await editor.getByRole('button', { name: '移除编辑附件 dropped.txt', exact: true }).waitFor();
    await editor.evaluate(element => { const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(['video'], 'unsupported.mp4', { type: 'video/mp4' })); element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })); });
    assert.ok((await editor.getByRole('alert').innerText()).includes('视频需要本机'));
    await page.screenshot({ path: path.join(output, 'clarity-inline-editor.png') });
    await editor.getByRole('button', { name: '取消', exact: true }).click();
  });
  await check('编辑引用和附件进入实际请求，原附件必须补齐或显式移除，主草稿不受影响', async () => {
    await page.evaluate(() => {
      const session = window.__models.snapshot().sessions.work[0];
      window.__models.dispatch({ type: 'UPDATE_MODE_SESSION', payload: { mode: 'work', id: session.id, patch: { messages: session.messages.map((message, index) => index === 0 ? { ...message, references: [{ messageId: 'ref-fixture', text: 'original-reference-message' }, { messageId: 'remove-fixture', text: 'remove-this-reference' }], attachments: [{ name: 'old.txt', kind: 'text', size: 10 }, { name: 'attachment.txt', kind: 'text', size: 19 }] } : message) } } });
    });
    const main = page.getByRole('textbox', { name: '任务输入框', exact: true }); await main.fill('保留独立草稿');
    await page.getByRole('button', { name: '编辑并重发', exact: true }).first().click();
    const editor = page.getByRole('form', { name: '编辑当前消息', exact: true });
    assert.equal(await editor.getByRole('button', { name: '发送', exact: true }).isEnabled(), false);
    await editor.locator('.composer-reference > summary').first().click();
    await editor.getByRole('textbox', { name: '编辑引用内容 1', exact: true }).fill('reference-message-sentinel');
    await editor.locator('.composer-reference > summary').last().click();
    await editor.getByRole('button', { name: '移除编辑引用 2', exact: true }).click();
    await editor.getByRole('button', { name: '移除原附件 old.txt', exact: true }).click();
    await editor.getByRole('button', { name: '编辑消息添加附件', exact: true }).click();
    await editor.getByRole('button', { name: '移除编辑附件 attachment.txt', exact: true }).waitFor();
    await editor.getByRole('textbox', { name: '消息内容', exact: true }).fill('读取 @src/example.ts 并只回复，不修改文件');
    await editor.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.inline-message-editor'));
    await page.waitForFunction(() => window.__models.snapshot().sessions.work[0].status !== 'run');
    const request = await page.evaluate(() => JSON.stringify(window.__chatRequests.at(-1)));
    for (const sentinel of ['file-reference-sentinel', 'attachment-sentinel', 'reference-message-sentinel']) assert.ok(request.includes(sentinel), sentinel);
    assert.equal(await main.inputValue(), '保留独立草稿');
    const last = await page.evaluate(() => window.__models.snapshot().sessions.work[0].messages.filter(message => message.t === 'user').at(-1));
    assert.equal(last.attachments[0].name, 'attachment.txt'); assert.equal(last.references[0].messageId, 'ref-fixture');
    assert.equal(last.references.length, 1); assert.equal(last.references[0].text, 'reference-message-sentinel');
  });
}
