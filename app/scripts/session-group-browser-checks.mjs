import assert from 'node:assert/strict';
import { settleVisualTransitions } from './settle-visual-transitions.mjs';
import path from 'node:path';

/** 标题负责折叠，新建独立；搜索按需展开，不再依赖左右分类Tab。 */
export async function checkSessionGroups({ page, check, output }) {
  const ordinary=page.locator('.conversation-session-group[data-kind="ordinary"]');
  const projects=page.locator('.conversation-session-group[data-kind="project"]');
  const headings=[ordinary.locator('.conversation-group-heading'),projects.locator('.conversation-group-heading')];
  const open=async heading=>{if(await heading.getAttribute('aria-expanded')!=='true')await heading.click();};
  const snapshot=()=>page.evaluate(()=>{const s=window.__models.snapshot();return{id:s.sessionId,sessions:JSON.stringify(s.sessions)};});
  const ordinaryButton=headings[0],projectButton=headings[1];
  const search=page.getByRole('searchbox',{name:'搜索会话、任务或历史'});
  const show=async kind=>{assert.equal(await page.locator('.conversation-session-group[data-kind="'+kind+'"]').isVisible(),true);};
  const toggle=button=>button.click();
  const key=kind=>'codeghost.sidebar-group.'+kind+'.collapsed.v1';
  const expanded=async(button,value)=>page.waitForFunction(({kind,value})=>document.querySelector('.conversation-session-group[data-kind="'+kind+'"] button[aria-expanded]')?.getAttribute('aria-expanded')===String(value),{kind:button===ordinaryButton?'ordinary':'project',value});
  await check('上下分组同时可见，标题数量常驻，新建图标键盘可达',async()=>{
    assert.equal(await page.locator('.cg-conversation-tabs').count(),0);await open(headings[0]);await open(headings[1]);
    const a=await ordinary.boundingBox(),b=await projects.boundingBox();assert.ok(a&&b&&b.y>a.y);
    for(const[group,heading,icon]of[[ordinary,headings[0],'lucide-message-square'],[projects,headings[1],'lucide-folder']]){
      assert.equal(await heading.locator('.conversation-group-count').count(),1);assert.equal(await heading.locator('svg.'+icon).count(),1);
      const id=await heading.getAttribute('aria-controls');assert.equal(await page.locator('[id="'+id+'"]').count(),1);
      assert.equal(await group.locator('.conversation-group-create').count(),0);
    }
  });
  await check('标题只折叠，选中会话和项目子目录状态保留，键盘独立展开',async()=>{
    const before=await snapshot(),project=projects.locator('.project-session-group').first(),hasProject=await project.count()>0;
    if(hasProject&&await project.getAttribute('open')!==null)await project.locator('summary').click();
    await headings[0].click();assert.equal(await headings[0].getAttribute('aria-expanded'),'false');assert.equal(await headings[1].getAttribute('aria-expanded'),'true');
    await headings[1].click();await headings[1].focus();await page.keyboard.press('Enter');assert.equal(await headings[1].getAttribute('aria-expanded'),'true');
    if(hasProject)assert.equal(await project.getAttribute('open'),null);
    await headings[0].focus();await page.keyboard.press('Space');assert.equal(await headings[0].getAttribute('aria-expanded'),'true');assert.deepEqual(await snapshot(),before);
    if(hasProject)await project.locator('summary').click();
  });
  await check('顶部统一新建创建普通草稿，不继承旧项目或改写历史',async()=>{
    const before=await snapshot(),button=page.locator('.sidebar-new-conversation');await button.focus();assert.equal(await button.evaluate(e=>e===document.activeElement),true);await button.click();
    assert.equal(await page.evaluate(()=>window.__models.snapshot().draftKind),'default');assert.equal(await page.evaluate(()=>window.__models.snapshot().draftWorkspacePath),'');assert.equal((await snapshot()).id,'');assert.equal((await snapshot()).sessions,before.sessions);
    await page.evaluate(id=>window.__models.dispatch({type:'SET',payload:{sessionId:id}}),before.id);
  });
  await check('搜索默认隐藏，临时展开匹配分组，Escape清除并恢复折叠偏好',async()=>{
    const before=await snapshot();await headings[0].click();const search=page.getByRole('searchbox',{name:'搜索会话、任务或历史'});
    assert.equal(await search.count(),0);await page.getByRole('button',{name:'搜索会话',exact:true}).click();await search.fill('不存在的合成会话查询');
    assert.equal(await headings[0].getAttribute('aria-expanded'),'true');await page.keyboard.press('Escape');assert.equal(await search.count(),0);
    assert.equal(await headings[0].getAttribute('aria-expanded'),'false');assert.deepEqual(await snapshot(),before);await headings[0].click();
  });
  await check('项目目录不再重复放置新增按钮，标题折叠仍保留准确路径',async()=>{
    const project=projects.locator('.project-session-group').first();if(!await project.count())return;const before=await snapshot(),path=await project.locator('summary').getAttribute('title');
    assert.ok(path);assert.equal(await project.locator('.project-new-session').count(),0);await project.locator('summary').click();await project.locator('summary').click();assert.deepEqual(await snapshot(),before);
  });
  await check('搜索临时展开折叠组、允许收起，清空后恢复原偏好，重复搜索仍自动展开', async () => {
    await toggle(ordinaryButton); await toggle(projectButton);
    if(!await search.count())await page.getByRole('button',{name:'搜索会话',exact:true}).click();
    await search.fill('接口开发');
    await expanded(projectButton, true);
    assert.equal(await projects.getByRole('button', { name: '接口开发', exact: true }).isVisible(), true);
    await toggle(projectButton); await expanded(projectButton, false);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), key('project')), 'true');
    await search.fill(''); await expanded(projectButton, false);
    await search.fill('接口开发'); await expanded(projectButton, true);
    await search.fill('无匹配合成词');
    assert.equal(await ordinary.locator('.conversation-group-count').innerText(), '0');
    assert.equal(await projects.locator('.conversation-group-count').innerText(), '0');
    assert.equal(await projects.getByText('没有匹配的项目', { exact: true }).isVisible(), true);
    await search.fill('');
    await expanded(ordinaryButton, false); await expanded(projectButton, false);
  });
  await check('折叠偏好经原生持久接口保存并在刷新后恢复，不改写会话历史', async () => {
    const before = await page.evaluate(() => JSON.stringify(window.__models.snapshot().sessions));
    await page.evaluate(() => window.__models.flush());
    for (const kind of ['ordinary', 'project']) {
      assert.equal(await page.evaluate(key => window.__interactionBackend.disk.get(key), key(kind)), 'true');
    }
    await page.evaluate(() => sessionStorage.setItem('codeghost.fixture.native-disk', JSON.stringify([...window.__interactionBackend.disk])));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__models));
    const expand = page.getByRole('button', { name: '展开会话侧栏', exact: true });
    if (await expand.isVisible()) await expand.click();
    await expanded(ordinaryButton, false); await expanded(projectButton, false);
    assert.equal(await page.evaluate(() => JSON.stringify(window.__models.snapshot().sessions)), before);
    await toggle(ordinaryButton); await toggle(projectButton);
  });
  await check('连续收放不丢状态、计数及会话管理继续可用', async () => {
    for (let index = 0; index < 20; index += 1) { await toggle(ordinaryButton); await toggle(projectButton); }
    await expanded(ordinaryButton, true); await expanded(projectButton, true);
    await page.getByRole('button', { name: '批量管理', exact: true }).click();
    await show('ordinary');
    const checkbox = ordinary.getByRole('checkbox').first();
    await checkbox.check();
    await checkbox.uncheck();
    assert.equal(await checkbox.isChecked(), false);
    await checkbox.check();
    await toggle(ordinaryButton); await toggle(ordinaryButton);
    assert.equal(await checkbox.isChecked(), true);
    await page.getByRole('button', { name: '退出批量管理', exact: true }).click();
  });
  await check('统一新建不依赖展开或搜索结果，取消导入仍保留当前草稿',async()=>{
    const original=await snapshot();await toggle(ordinaryButton);await toggle(projectButton);
    const button=page.getByRole('button',{name:'新建对话',exact:true});assert.equal(await button.count(),1);assert.equal(await page.getByRole('button',{name:'新建项目对话',exact:true}).count(),0);await button.click();
    assert.equal((await snapshot()).id,'');assert.equal(await page.locator('#sidebar-panel').isVisible(),true);assert.equal((await snapshot()).sessions,original.sessions);
    if(!await search.count())await page.getByRole('button',{name:'搜索会话',exact:true}).click();await search.fill('无匹配合成词');await button.click();assert.equal(await search.count(),0);assert.equal((await snapshot()).sessions,original.sessions);
    await page.evaluate(()=>{window.__groupImportOriginal=window.__TAURI_INTERNALS__.invoke;const invoke=(c,a)=>c==='plugin:dialog|open'?Promise.resolve(null):window.__groupImportOriginal(c,a);window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;});
    try{await page.getByRole('button',{name:'导入会话',exact:true}).click();assert.equal((await snapshot()).id,'');}finally{await page.evaluate(()=>{window.__TAURI_INTERNALS__.invoke=window.__groupImportOriginal;window.__TAURI__.core.invoke=window.__groupImportOriginal;});}
    await toggle(ordinaryButton);await toggle(projectButton);await page.evaluate(id=>window.__models.dispatch({type:'SET',payload:{sessionId:id}}),original.id);
  });
  await check('双主题、桌面小窗口及150%缩放下图标可见、无裁切和横向溢出', async () => {
    for (const [theme, width, scale] of [['dark', 1440, 1], ['light', 1100, 1], ['dark', 1440, 1.5]]) {
      await page.setViewportSize({ width, height: 960 });
      await page.evaluate(({ theme, scale }) => {
        window.__models.dispatch({ type: 'SET', payload: { themeMode: theme, textSize: scale > 1 ? 'large' : 'standard' } });
        document.documentElement.style.zoom = String(scale);
      }, { theme, scale });
      for (const button of [ordinaryButton, projectButton]) {
        await show(button === ordinaryButton ? 'ordinary' : 'project');
        assert.equal(await button.isVisible(), true);
        assert.equal(await button.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
        assert.equal(await button.locator('svg').first().getAttribute('stroke-width'), '1.5');
        assert.ok(await button.locator('svg').first().locator('path,polyline').count() > 0);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
      await settleVisualTransitions(page); await page.screenshot({ path: path.join(output, `session-groups-${theme}-${width}-${scale}.png`) });
    }
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; window.__models.dispatch({ type: 'SET', payload: { themeMode: 'dark', textSize: 'standard' } }); });
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await check('缓存会话行的选择、归档、恢复、取消删除和确认删除仍生效', async () => {
    const previous = await page.evaluate(() => {
      const state = window.__models.snapshot();
      window.__models.dispatch({ type: 'CREATE_SESSION', payload: { ...state.sessions.work[0], id: 'row-regression', title: '行操作回归',
        workspaceKind: 'default', archivedAt: undefined, messages: [{ t: 'user', text: '合成行操作' }] } });
      return state.sessionId;
    });
    const side = page.locator('.sidebar');
    await show('ordinary');
    await side.getByRole('button', { name: '行操作回归', exact: true }).click();
    await side.getByRole('button', { name: '行操作回归', exact: true }).hover();
    await side.getByRole('button', { name: '归档会话：行操作回归', exact: true }).click();
    await side.getByRole('button', { name: '展开已归档历史对话', exact: true }).click();
    await side.getByRole('button', { name: '行操作回归', exact: true }).hover();
    await side.getByRole('button', { name: '恢复会话：行操作回归', exact: true }).click();
    await side.getByRole('button', { name: '会话', exact: true }).click();
    await show('ordinary');
    await side.getByRole('button', { name: '行操作回归', exact: true }).hover();
    page.once('dialog', dialog => dialog.dismiss());
    await side.getByRole('button', { name: '删除会话：行操作回归', exact: true }).click();
    assert.equal(await side.getByRole('button', { name: '行操作回归', exact: true }).isVisible(), true);
    page.once('dialog', dialog => dialog.accept());
    await side.getByRole('button', { name: '删除会话：行操作回归', exact: true }).click();
    assert.equal(await side.getByRole('button', { name: '行操作回归', exact: true }).count(), 0);
    await page.evaluate(sessionId => window.__models.dispatch({ type: 'SET', payload: { sessionId } }), previous);
  });
}
