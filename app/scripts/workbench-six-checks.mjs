import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkWorkbenchSix(page, out) {
  const shot = name => page.screenshot({path:path.join(out, name + '.png')});
  const button = name => page.getByRole('button', { name, exact:true });
  const set = payload => page.evaluate(p => window.__workbenchPC.set(p), payload);
  try {
    await set({sidebarCollapsed:false, reviewCollapsed:false, themeMode:'dark'});
    const filter = page.getByRole('searchbox', {name:'筛选已加载文件'});
    await filter.waitFor();
    await button('nested').click();
    await button('inside.md').waitFor();
    await button('刷新文件列表').click();
    await page.locator('[role="tree"][aria-busy="false"]').waitFor();
    await button('inside.md').waitFor();
    const count = () => page.evaluate(() => window.__interactionBackend.layerCalls.filter(c => c.command === 'local_file_browser').length);
    const before = await count();
    const tree = await page.locator('[role="tree"]').elementHandle();
    await filter.fill('INSIDE');
    assert.equal(await tree.isVisible(), false);
    await button('nested/inside.md').waitFor();
    assert.equal(await count(), before);
    await filter.press('Escape');
    assert.equal(await tree.isVisible(), true);
    await page.evaluate(()=>{window.__interactionBackend.manyFiles=true;});
    await button('刷新文件列表').click();
    await page.locator('[role="tree"][aria-busy="false"]').waitFor();
    await filter.fill('large-');
    const results = page.locator('.workspace-filter-results');
    await results.getByText('200 个匹配文件').waitFor();
    assert.equal(await results.locator('button').count(),81);
    await button('显示更多文件').click();
    assert.equal(await results.locator('button').count(),161);
    await filter.fill('large-199.ts');
    await filter.press('Enter');
    await page.waitForFunction(()=>window.__interactionBackend.layerCalls.some(c=>c.args?.request?.path==='large-199.ts' && c.args.request.action==='read'));
    await page.waitForFunction(()=>document.querySelector('input[type="search"][aria-label="筛选已加载文件"]').value==='');
    await page.evaluate(()=>{window.__interactionBackend.manyFiles=false;});
    await button('inside.md').waitFor();
    await page.waitForFunction(() => document.querySelector('.workspace-file-tree').clientWidth >= 180);
    await page.waitForFunction(()=>document.querySelector('.cg-file-dialog')?.textContent.includes('localPreview'));
    assert.equal(await page.getByLabel('下一页文件',{exact:true}).count(),0);
    await shot('workspace-dark');
    await button('src/main.ts').click();
    await page.mouse.move(0,0);
    const view = page.locator('.cg-file-dialog .review-lines');
    await view.getByLabel('双栏对照',{exact:true}).click();
    await view.locator('.review-pair .add').waitFor();
    assert.equal(await view.locator('.cg-diff-changed').count(), 2);
    await view.getByLabel('下一处变更').click();
    await view.getByLabel('批注新行 1').click();
    await view.locator('textarea').fill('核对更新值');
    await view.getByLabel('统一视图').click();
    assert.equal(await view.locator('textarea').inputValue(), '核对更新值');
    await view.getByLabel('双栏对照').click();
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text => {window.feedback=text;}}}));
    await view.getByLabel('复制批注').click();
    assert.equal(await page.evaluate(() => window.feedback), '### src/main.ts（任务变更）\n- 新行 1 · 核对更新值');
    await shot('review-dark');
    await page.evaluate(() => Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));
    await view.getByLabel('复制批注').click();
    await view.getByLabel('手动复制批注').waitFor();
    await set({themeMode:'light',sidebarCollapsed:true});
    await page.setViewportSize({width:1100,height:760});
    await page.locator('#app[data-theme="light"]').waitFor();
    await shot('review-light');
    assert.equal(await view.evaluate(el=>el.scrollWidth > el.clientWidth+1), false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth+1), false);
    await page.evaluate(()=>window.__workbenchPC.showApproval(true));
    await page.waitForFunction(()=>document.activeElement?.textContent === '拒绝');
    assert.equal(await page.getByRole('tooltip').count(),0);
    await shot('approval-light');
    await page.mouse.move(0,0);
    await page.getByRole('tooltip').waitFor({state:'hidden',timeout:1000}).catch(()=>{});
    if (await page.getByRole('tooltip').count()) {
      await page.keyboard.press('Escape');
      await page.getByRole('tooltip').waitFor({state:'hidden'});
    }
    await page.keyboard.press('Escape');
    await page.locator('.approval-modal').waitFor({state:'detached'});
  } catch(error) {
    await shot('failure');
    console.error((await page.locator('body').innerText()).slice(0,750));
    throw error;
  }
}
