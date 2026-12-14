import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkSettingsDensity({ page, check, output, choose }) {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => { document.body.style.zoom = '1'; });
  await page.getByRole('button', { name: '打开设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  const advanced = page.getByRole('switch', { name: '高级功能', exact: true });
  if (await advanced.getAttribute('aria-checked') !== 'true') await advanced.click();
  const section = label => page.locator('.settings-disclosure').filter({ has: page.locator(':scope > summary > span').filter({ hasText: new RegExp('^' + label + '$') }) });
  await page.evaluate(async () => {
    const { persistentStorage, flushPersistentKv } = await import('/src/api/persistentKv.ts');
    const day = new Date().toLocaleDateString('sv-SE');
    persistentStorage.setItem('codeghost.usage-ledger.v1', JSON.stringify({ entries: [
      { day, purpose: 'development', providerId: 'oneapi-fixture', model: 'fixture-chat', modelType: 'text', requests: 2, failures: 0, cancelledRequests: 0, inputTokens: 500, outputTokens: 200, cost: 0.01, unpricedRequests: 0, estimatedRequests: 0, sessionIds: [] },
      { day, purpose: 'generation', providerId: 'oneapi-fixture', model: 'gpt-image-1', modelType: 'image', requests: 1, failures: 0, cancelledRequests: 0, inputTokens: 100, outputTokens: 100, cost: 0.02, unpricedRequests: 1, estimatedRequests: 1, sessionIds: [] },
    ], expiredRequests: 0, omittedRequests: 0 }));
    await flushPersistentKv();
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__density = { detection: 'ready', calls: [] };
    const invoke = async (command, args = {}) => {
      if (window.__density.projectError && ['refresh_workspace_index', 'discover_project_check_report'].includes(command)) throw Error('合成项目识别失败');
      if (command === 'get_mcp_headers' || command === 'get_mcp_oauth_credential') return null;
      if (command === 'lsp_disconnect_all' || command === 'delete_mcp_headers' || command === 'delete_mcp_oauth_credential') return null;
      if (command === 'discover_local_components') {
        window.__density.calls.push(command);
        if (window.__density.detection === 'error') throw Error('合成组件识别失败');
        return { workspacePath: args.workspacePath || '', checkedDirectories: 1, omittedDirectories: 0, warnings: ['合成组件版本需要验证'], components: [
          { id: 'node', name: 'Node.js', kind: 'runtime', command: 'C:/Synthetic/node.exe', args: [], extensions: [], source: 'bundled' },
          { id: 'optional', name: '可选组件', kind: 'runtime', command: null, args: [], extensions: [], source: 'system' },
        ] };
      }
      return original(command, args);
    };
    window.__TAURI_INTERNALS__.invoke = invoke; window.__TAURI__.core.invoke = invoke;
  });
  await check('用量默认仅展示核心汇总和主趋势，筛选与明细可键盘展开', async () => {
    await page.getByRole('tab', { name: '用量', exact: true }).click();
    assert.equal(await page.locator('.usage-metrics').isVisible(), true);
    assert.equal(await page.locator('.usage-provider-trend').isVisible(), true);
    for (const label of ['筛选用量', '花费上限', '共享预约与对账', '用量明细']) {
      assert.equal(await section(label).getAttribute('open'), null, label);
    }
    assert.equal(await page.getByRole('group', { name: '用量筛选', exact: true }).isVisible(), false);
    assert.equal(await page.getByRole('button', { name: '保存花费上限', exact: true }).isVisible(), false);
    await section('筛选用量').locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await page.getByRole('group', { name: '用量筛选', exact: true }).waitFor();
    await choose('button[aria-label="用量模型类型筛选"]', '画图');
    assert.equal(await page.locator('.usage-metrics > div').nth(1).locator('strong').innerText(), '1');
    await section('筛选用量').locator(':scope > summary').click();
    assert.match(await section('筛选用量').locator(':scope > summary').innerText(), /已选 1 项/);
    assert.equal(await page.locator('.usage-metrics > div').nth(1).locator('strong').innerText(), '1');
    await section('筛选用量').locator(':scope > summary').click();
    await page.getByRole('button', { name: '重置筛选', exact: true }).click();
    assert.equal(await page.locator('.usage-metrics > div').nth(1).locator('strong').innerText(), '3');
    await section('筛选用量').locator(':scope > summary').click();
    await section('用量明细').locator(':scope > summary').click();
    await page.getByRole('region', { name: '用量分组统计', exact: true }).waitFor();
    await section('用量明细').locator(':scope > summary').click();
  });
  await check('预算编辑收起后保留拦截警告，重新展开保留已保存金额', async () => {
    await section('花费上限').locator(':scope > summary').click();
    await page.getByRole('textbox', { name: '每天花费上限（元）', exact: true }).fill('0');
    await page.getByRole('button', { name: '保存花费上限', exact: true }).click();
    await page.getByText('花费上限已保存。下次请求前生效，正在进行的请求不会撤回。', { exact: true }).waitFor();
    await section('花费上限').locator(':scope > summary').click();
    const warning = page.locator('.usage-budget > .usage-budget-status .is-blocked');
    await warning.first().waitFor();
    assert.match(await warning.first().innerText(), /暂停新请求/);
    await section('花费上限').locator(':scope > summary').click();
    assert.equal(await page.getByRole('textbox', { name: '每天花费上限（元）', exact: true }).inputValue(), '0');
    await page.getByRole('textbox', { name: '每天花费上限（元）', exact: true }).fill('');
    await page.getByRole('button', { name: '保存花费上限', exact: true }).click();
    await section('花费上限').locator(':scope > summary').click();
    await section('共享预约与对账').locator(':scope > summary').click();
    await page.getByRole('button', { name: '刷新共享状态', exact: true }).click();
    await section('共享预约与对账').locator(':scope > summary').click();
  });
  await check('代码智能默认隐藏组件清单和配置，检测动作与警告可见', async () => {
    await page.getByRole('tab', { name: '代码智能', exact: true }).click();
    await page.getByRole('button', { name: '重新识别本机组件', exact: true }).click();
    await page.getByText('合成组件版本需要验证', { exact: true }).waitFor();
    assert.equal(await section('组件清单').getAttribute('open'), null);
    assert.equal(await page.getByText('Node.js', { exact: true }).isVisible(), false);
    assert.equal(await section('语言服务器').getAttribute('open'), null);
    await section('组件清单').locator(':scope > summary').click();
    await page.getByText('Node.js', { exact: true }).waitFor();
    await section('组件清单').locator(':scope > summary').click();
    await page.evaluate(() => window.__models.dispatch({ type: 'SET', payload: { workspacePath: 'D:/fixture/interaction-project' } }));
    await page.getByRole('button', { name: '刷新语言与验证命令', exact: true }).click();
    await section('项目语言与验证命令').locator(':scope > summary').waitFor();
    assert.equal(await section('项目语言与验证命令').getAttribute('open'), null);
    await section('项目语言与验证命令').locator(':scope > summary').click();
    await section('项目语言与验证命令').locator(':scope > summary').click();
    await page.evaluate(() => { window.__density.projectError = true; });
    await page.getByRole('button', { name: '刷新语言与验证命令', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '索引统计失败' }).first().waitFor();
    await page.getByRole('alert').filter({ hasText: '验证命令发现失败' }).first().waitFor();
    await page.evaluate(() => { window.__density.projectError = false; });
    await section('语言服务器').locator(':scope > summary').click();
    await page.getByRole('button', { name: '添加语言服务器', exact: true }).click();
    const name = page.getByRole('textbox', { name: '语言服务器名称', exact: true }).last();
    await name.waitFor(); await name.fill('');
    await page.locator('.mcp-server-card > .settings-disclosure > summary').filter({ hasText: '未命名语言服务器' }).waitFor();
    await name.fill('合成语言服务器');
    await page.getByRole('textbox', { name: '语言服务器启动程序', exact: true }).last().fill('synthetic-lsp');
    assert.equal(await name.isVisible(), true);
    await page.getByRole('textbox', { name: '匹配的文件扩展名', exact: true }).last().fill('.ts');
    await page.getByRole('switch', { name: '启用语言服务器', exact: true }).last().click();
    await page.getByRole('button', { name: '删除语言服务器', exact: true }).last().click();
    await section('语言服务器').locator(':scope > summary').click();
    await page.evaluate(() => { window.__density.detection = 'error'; });
    await page.getByRole('button', { name: '重新识别本机组件', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '合成组件识别失败' }).waitFor();
    await page.evaluate(() => { window.__density.detection = 'ready'; });
    await page.getByRole('button', { name: '重新识别本机组件', exact: true }).click();
    await section('组件清单').locator(':scope > summary').waitFor();
  });
  await check('MCP已有连接配置默认收起，新连接编辑不中途收起，连接按钮始终可见', async () => {
    await page.getByRole('tab', { name: 'MCP Servers', exact: true }).click();
    assert.equal(await section('调用审计').getAttribute('open'), null);
    await page.getByRole('button', { name: '添加 MCP Server', exact: true }).click();
    const card = page.locator('.mcp-server-card').last();
    await card.getByRole('textbox', { name: 'MCP Server 名称', exact: true }).fill('');
    await card.locator('.settings-disclosure > summary').filter({ hasText: '未命名 Server' }).waitFor();
    await card.getByRole('textbox', { name: 'MCP Server 名称', exact: true }).fill('合成 MCP');
    await card.getByRole('switch', { name: '启用 MCP Server', exact: true }).click();
    await card.getByRole('textbox', { name: '启动程序', exact: true }).fill('synthetic-server');
    assert.equal(await card.getByRole('textbox', { name: 'MCP Server 名称', exact: true }).isVisible(), true);
    await card.locator('.settings-disclosure > summary').click();
    assert.equal(await card.getByRole('textbox', { name: '启动程序', exact: true }).isVisible(), false);
    assert.equal(await card.getByRole('button', { name: '连接测试', exact: true }).isVisible(), true);
    assert.equal(await card.getByRole('button', { name: '连接测试', exact: true }).isDisabled(), true);
    await card.locator('.settings-disclosure > summary').click();
    await card.getByRole('button', { name: '删除 MCP Server', exact: true }).click();
    await section('调用审计').locator(':scope > summary').click();
    await page.getByRole('textbox', { name: '搜索 MCP 调用审计', exact: true }).fill('没有的工具');
    await section('调用审计').locator(':scope > summary').click();
  });
  await check('快捷键以操作名和组合键展示，搜索、录入、取消及恢复仍可用', async () => {
    await page.getByRole('tab', { name: '快捷键', exact: true }).click();
    assert.equal(await page.locator('.shortcut-row').count(), 9);
    assert.equal(await page.getByText('全局搜索并执行 CodeGhost 操作', { exact: true }).isVisible(), false);
    const search = page.getByRole('searchbox', { name: '搜索快捷键', exact: true });
    await search.fill('不存在的操作'); await page.getByText('没有匹配的快捷键', { exact: true }).waitFor();
    await search.fill('聚焦'); assert.equal(await page.locator('.shortcut-row').count(), 1);
    const capture = page.getByRole('button', { name: '修改“聚焦任务输入框”快捷键', exact: true });
    await capture.click(); await page.keyboard.press('Control+Alt+J');
    assert.equal(await capture.innerText(), 'Ctrl+Alt+J');
    await capture.click(); await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), true);
    await page.getByRole('button', { name: '清除“聚焦任务输入框”快捷键', exact: true }).click();
    assert.equal(await capture.innerText(), '未设置');
    await page.getByRole('button', { name: '恢复默认快捷键', exact: true }).click();
    await search.fill('');
  });
  await check('四个设置页在桌面窗口和125%缩放下无横向溢出', async () => {
    for (const [width, zoom] of [[1440, 1], [1100, 1], [1440, 1.25]]) {
      await page.setViewportSize({ width, height: 960 });
      await page.evaluate(value => { document.body.style.zoom = String(value); }, zoom);
      for (const tab of ['用量', '代码智能', 'MCP Servers', '快捷键']) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const bounds = await page.locator('.settings-content').evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
        assert.ok(bounds.scroll <= bounds.width + 2, JSON.stringify({ tab, width, zoom, bounds }));
        await dialog.screenshot({ path: path.join(output, 'density-' + tab + '-' + width + '-' + zoom + '.png') });
      }
    }
  });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => { document.body.style.zoom = '1'; });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
}
