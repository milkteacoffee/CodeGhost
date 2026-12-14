import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

/** 生产Shell／文件树／分页预览；仅注入合成文件，不读取用户项目。 */
export async function verifyGitConfigPreview({ page, tree, preview, code, selector, reads, open, check, output }) {
  await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
  await page.setViewportSize({ width: 1440, height: 960 });
  const ignore = '# synthetic project files\r\n.idea\r\n/vendor/\r\n*.log\r\n!important.log\r\n**/cache?.[ch]\r\n\\#literal\r\n\\!literal\r\nfolder/#name\r\n# <script>never()</script>\r\n';
  const attributes = '# synthetic attributes\n*.txt text eol=lf -diff !merge\n"path with space/*" filter=lfs\n';
  const modules = '[submodule "synthetic"]\npath = thirdparty/synthetic\nurl = https://example.invalid/synthetic.git\n';
  await page.evaluate(files => { Object.assign(window.__previewDockFixture.sniffFiles, files); }, {
    '.gitignore': [ignore], '.gitattributes': [attributes], '.gitmodules': [modules], 'rules.customtext': ['*.log\n!keep.log\n'],
  });
  await tree.getByRole('button', { name: /刷新/ }).click();
  await check('Git三类配置在文件树和标签显示专属橙色图标，自动识别各自语言', async () => {
    for (const [name, language] of [['.gitignore', 'gitignore'], ['.gitattributes', 'gitattributes'], ['.gitmodules', 'ini']]) {
      const icon = tree.getByRole('button', { name, exact: true }).locator('svg[data-file-type=git]');
      await icon.waitFor(); assert.equal(await icon.getAttribute('class').then(value => value.includes('lucide-git-branch')), true);
      assert.equal(await icon.evaluate(element => getComputedStyle(element).color), 'rgb(249, 115, 22)');
      const before = await reads(); await open(name);
      await page.waitForFunction(expected => document.querySelector('.cg-local-preview-page:not([hidden]) .cg-code-source code')?.dataset.language === expected, language);
      assert.equal(await reads(), before + 1); assert.equal(await selector().inputValue(), 'auto');
      assert.equal(await preview.getByRole('tab', { name, exact: true }).locator('svg[data-file-type=git]').count(), 1);
    }
  });
  await check('Git Ignore注释取反通配符目录分别着色，复制与转义保持完整原文', async () => {
    await preview.getByRole('tab', { name: '.gitignore', exact: true }).click();
    await code().locator('.cg-ignore-negation').first().waitFor();
    assert.match(await selector().locator('option:checked').textContent(), /自动 · Git Ignore/);
    for (const token of ['.hljs-comment', '.cg-ignore-negation', '.cg-ignore-glob', '.cg-ignore-separator', '.cg-ignore-escape']) assert.ok(await code().locator(token).count());
    // HTML解析会将CRLF规范化为LF；复制断言仍检查原始CRLF字节序列。
    assert.equal(await code().textContent(), ignore.replace(/\r\n/g, '\n'));
    assert.equal(await code().locator('script,img,.hljs-variable,.hljs-built_in,.cg-bracket-unmatched').count(), 0);
    assert.equal(await code().locator('.hljs-comment').count(), 2);
    await preview.getByRole('button', { name: '复制代码', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__previewDockFixture.copied), ignore);
  });
  await check('手动Git Ignore和纯文本切换不读文件，选择按标签保留', async () => {
    const before = await reads(); await selector().selectOption('plaintext');
    await page.waitForFunction(() => !document.querySelector('.cg-local-preview-page:not([hidden]) .cg-code-source code span'));
    assert.equal(await code().textContent(), ignore);
    await preview.getByRole('button', { name: '复制代码', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__previewDockFixture.copied), ignore);
    await selector().selectOption('gitignore'); await code().locator('.cg-ignore-glob').first().waitFor();
    await preview.getByRole('button', { name: '复制代码', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__previewDockFixture.copied), ignore);
    assert.equal(await reads(), before);
    await open('rules.customtext'); assert.match(await selector().locator('option:checked').textContent(), /纯文本/);
    const unknownReads = await reads(); await selector().selectOption('gitignore'); await code().locator('.cg-ignore-negation').waitFor();
    assert.equal(await reads(), unknownReads);
    await preview.getByRole('tab', { name: '.gitignore', exact: true }).click(); assert.equal(await selector().inputValue(), 'gitignore');
    await selector().selectOption('auto');
  });
  await check('Git Attributes属性与值分色、GitModules INI预览均不进入Shell', async () => {
    await preview.getByRole('tab', { name: '.gitattributes', exact: true }).click();
    await code().locator('.hljs-attr').first().waitFor(); assert.equal(await code().textContent(), attributes);
    assert.ok(await code().locator('.hljs-string').count());
    assert.equal(await code().locator('.hljs-built_in,.hljs-variable,.cg-bracket-unmatched').count(), 0);
    await preview.getByRole('tab', { name: '.gitmodules', exact: true }).click();
    assert.equal(await code().getAttribute('data-language'), 'ini'); assert.equal(await code().textContent(), modules);
  });
  const colors = [];
  await check('深浅主题及桌面缩放中颜色可区分，语言菜单与复制按钮可操作', async () => {
    await preview.getByRole('tab', { name: '.gitignore', exact: true }).click(); await code().locator('.cg-ignore-negation').waitFor();
    for (const [theme, width, height, zoom] of [['dark', 1440, 960, 1], ['light', 1440, 960, 1], ['dark', 1024, 768, 1.25]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(value => window.__interaction.dispatch({ type: 'SET', payload: { themeMode: value } }), theme);
      await page.waitForFunction(value => document.querySelector('#app')?.dataset.theme === value, theme);
      await page.evaluate(value => { document.documentElement.style.zoom = String(value); }, zoom);
      const sample = await code().evaluate(element => {
        const css = selector => getComputedStyle(element.querySelector(selector));
        return { path: getComputedStyle(element).color, comment: css('.hljs-comment').color, italic: css('.hljs-comment').fontStyle,
          negation: css('.cg-ignore-negation').color, glob: css('.cg-ignore-glob').color, separator: css('.cg-ignore-separator').color };
      });
      for (const key of ['comment', 'negation', 'glob', 'separator']) assert.notEqual(sample[key], sample.path, theme + ':' + key);
      assert.notEqual(sample.negation, sample.glob); assert.equal(sample.italic, 'italic');
      const bounds = await preview.boundingBox();
      for (const item of [selector(), preview.getByRole('button', { name: '复制代码', exact: true })]) {
        const box = await item.boundingBox(); assert.ok(box.width >= 24 && box.height >= 20);
        assert.ok(box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width + 1);
      }
      colors.push({ theme, width, zoom, ...sample });
      await page.screenshot({ path: path.join(output, 'git-' + theme + '-' + width + '-' + zoom + '.png') });
    }
  });
  await writeFile(path.join(output, 'git-config-colors.json'), JSON.stringify(colors, null, 2));
}
