import assert from 'node:assert/strict';
import path from 'node:path';

/** 真实浏览器检查视觉尺寸、可编辑字段和搜索；IPC为明确的合成夹具。 */
export async function refinementChecks(page, ide, output, report) {
  const prefix = ide ? 'idea' : 'pc';
  await page.getByRole('button', { name: '打开精灵设置', exact: true }).click();
  for (const [name, value] of [['精灵的名字', '可编辑精灵'], ['精灵怎么称呼你', '开发者']]) {
    const input = page.getByRole('textbox', { name, exact: true }); await input.fill(value); await input.blur();
    const field = await input.evaluate(element => { const s = getComputedStyle(element), r = element.getBoundingClientRect();
      return { border: parseFloat(s.borderLeftWidth), bg: s.backgroundColor, width: r.width, height: r.height }; });
    assert.ok(field.border >= 1 && field.width > 100 && field.height >= 36, JSON.stringify(field));
    assert.notEqual(field.bg, 'rgba(0, 0, 0, 0)');
  }
  await page.waitForFunction(() => JSON.parse(window.__personalizationFixture.disk.get('codeghost.prefs.v1')).personalization.name === '可编辑精灵');
  const models = await page.locator('.persona-model-grid > label').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  assert.equal(models.length, 2); assert.ok(Math.abs(models[0].y - models[1].y) < 1 && models[1].x > models[0].x);
  await page.screenshot({ path: path.join(output, prefix + '-refined-companion.png'), animations: 'disabled' });
  if (!ide) {
    await page.getByText('外观、装扮与更多互动', { exact: true }).click();
    await page.getByRole('group', { name: '选择精灵装扮' }).waitFor();
    const outfits = page.getByRole('group', { name: '选择精灵装扮' }).getByRole('button');
    assert.ok(await outfits.count() >= 3);
    for (const outfit of await outfits.all()) {
      await outfit.click(); assert.equal(await outfit.getAttribute('aria-pressed'), 'true');
      assert.ok(await outfit.locator('.companion-art').isVisible());
    }
    assert.equal(await page.locator('.companion-preview-details').getAttribute('open'), null);
    await page.getByText('动作预览', { exact: true }).click();
    await page.getByRole('button', { name: '预览动作', exact: true }).click();
    const character = page.locator('.companion-appearance-preview .companion-character'); await character.scrollIntoViewIfNeeded();
    const bounds = await character.evaluate(element => { const parent = element.closest('.companion-appearance-preview').getBoundingClientRect();
      const child = element.getBoundingClientRect(); return { parent: parent.toJSON(), child: child.toJSON() }; });
    assert.ok(bounds.child.y >= bounds.parent.y && bounds.child.bottom <= bounds.parent.bottom);
    await page.screenshot({ path: path.join(output, 'pc-refined-outfits.png'), animations: 'disabled' });
    await page.getByText('动作预览', { exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '停止预览', exact: true }).count(), 0);
  }
  await page.getByRole('tab', { name: '个性化', exact: true }).or(page.getByRole('button', { name: '个性化', exact: true })).click();
  const language = page.getByRole('combobox', { name: '语言风格', exact: true }); await language.click();
  const search = page.locator('.persona-choice-popover [cmdk-input]');
  await search.fill('wyw'); await page.getByRole('option', { name: '文言文', exact: true }).click();
  assert.ok((await page.getByRole('textbox', { name: 'System Prompt 预览' }).inputValue()).includes('文言文'));
  await language.click(); await search.fill('no-results-fixture'); await page.getByText('没有匹配的选项', { exact: true }).waitFor();
  await search.press('Escape'); await language.waitFor();
  const cards = page.getByRole('radiogroup', { name: '回复风格' }).getByRole('radio');
  for (const card of await cards.all()) { await card.click(); const heights = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1); }
  const dialect = page.getByRole('combobox', { name: '选择具体方言/语言', exact: true });
  await dialect.click(); const dialectSearch = page.locator('.persona-choice-popover [cmdk-input]');
  await dialectSearch.fill('dbh'); await dialectSearch.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 });
  assert.equal(await dialect.getAttribute('aria-expanded'), 'true');
  await page.getByRole('option', { name: '东北话', exact: true }).click();
  assert.ok((await page.getByRole('textbox', { name: 'System Prompt 预览' }).inputValue()).includes('文言文'));
  await language.click(); await search.fill('fy'); await page.getByRole('option', { name: '方言', exact: true }).click();
  for (const [query, label] of [['yy', '粤语'], ['cy', '四川话（川渝）'], ['shh', '上海话（沪语）'], ['tjh', '天津话'], ['mny', '闽南语'], ['twq', '台湾腔'], ['hnh', '河南话']]) {
    await dialect.click(); await dialectSearch.fill(query); await page.getByRole('option', { name: label, exact: true }).click();
  }
  for (const theme of ['dark', 'light']) {
    await page.locator('#app').evaluate((node, theme) => { node.dataset.theme = theme; document.documentElement.dataset.theme = theme; }, theme);
    await dialect.click(); const popup = page.locator('.persona-choice-popover');
    const bounds = await popup.boundingBox(); assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 960);
    await page.screenshot({ path: path.join(output, prefix + '-language-' + theme + '.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', { name: /返回工作区|返回对话/ }).first().click();
  for (const [name, tone] of [['先出计划', 'read'], ['边问边审', 'approval'], ['放手去做', 'full']]) {
    await page.getByRole('button', { name: /^执行方式：/ }).click();
    const item = page.getByRole('menuitemradio', { name: new RegExp(name) }); await item.click();
    const trigger = page.getByRole('button', { name: '执行方式：' + name }); assert.equal(await trigger.getAttribute('data-permission-tone'), tone);
    const icon = await trigger.locator('svg').first().evaluate(node => getComputedStyle(node).color);
    await trigger.click(); const selected = page.getByRole('menuitemradio', { name: new RegExp(name) });
    const colors = await selected.evaluate(node => ({ background: getComputedStyle(node).backgroundColor,
      check: getComputedStyle(node.lastElementChild).color, icon: getComputedStyle(node.firstElementChild).color }));
    assert.equal(colors.check, icon); assert.equal(colors.icon, icon); assert.notEqual(colors.background, 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: path.join(output, prefix + '-permission-' + tone + '.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', { name: '拉取最新代码', exact: true }).click();
  await page.getByRole('button', { name: '克隆远程仓库…', exact: true }).click();
  await page.getByRole('textbox', { name: '仓库地址', exact: true }).fill('https://fixture.invalid/repo');
  await page.getByRole('textbox', { name: '全新克隆目录', exact: true }).fill('fresh-project');
  await page.getByRole('button', { name: '开始克隆', exact: true }).click();
  await page.getByText('fixture Git completed', { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.__personalizationFixture.gitCalls);
  assert.deepEqual(calls.map(item => item.command), ['git_pull', 'git_clone']);
  assert.equal(calls[1].input.repoPath, 'fresh-project');
  await page.evaluate(() => { window.__personalizationFixture.gitFailure = true; });
  await page.getByRole('button', { name: '拉取最新代码', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'fixture Git failure' }).waitFor();
  await page.evaluate(() => { window.__personalizationFixture.gitFailure = false; window.__personalizationFixture.gitSlow = true; });
  await page.getByRole('button', { name: '拉取最新代码', exact: true }).click();
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'fixture Git stopped' }).waitFor();
  report.checks.push(prefix + ' 精灵表单可见且失焦保存、等高卡片、语言拼音搜索与IME、装扮完整、权限语义色、Git入口');
}
