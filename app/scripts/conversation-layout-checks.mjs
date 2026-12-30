import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

export async function checkConversationLayout(page, out, {directoryOnly=false}={}) {
  const answer = [
    '已经完成检查，**开发环境可以正常使用。**',
    '| 检查项 | 结果 |',
    '| --- | --- |',
    '| 操作系统 | Windows x64 |',
    '| 项目目录 | `apps/desktop` |',
    '| 单元测试 | 48 项通过 |',
    '| 构建产物 | `dist/index.html` |',
    '',
    '### 本地启动',
    '在项目目录中执行以下命令。',
    '',
    '```sh',
    'npm run dev',
    '```',
    '',
    '启动后，打开终端中显示的本地地址。'
  ].join('\n');
  await page.evaluate(text => {
    const {snapshot,set} = window.__workbenchPC;
    const sessions = snapshot().sessions;
    const first = {...sessions.work[0],title:'检查桌面端开发环境',workspaceKind:'project',
      messages:[{id:'request-1',t:'user',text:'请检查项目的开发环境，告诉我如何启动。'},{id:'response-1',t:'agent',text}]};
    const work = [first,...['优化长文档预览','整理文件结构','生成测试用例','分析启动日志'].map((title,i)=>({
      ...first,id:'preview-'+i,title,workspaceKind:i<2?'project':'ordinary',workspacePath:i<2?first.workspacePath:''
    }))];
    set({sessions:{...sessions,work},sidebarCollapsed:false, reviewCollapsed:true,themeMode:'dark'});
  },answer);
  await page.locator('.response-markdown table').first().waitFor();
  if (directoryOnly) return checkDesktopViews(page, out, true);
  for (const [width,height,theme] of [[1680,1010,'dark'],[1100,780,'light'],[960,650,'dark']]) {
    await page.setViewportSize({width,height});
    await page.evaluate(theme=>window.__workbenchPC.set({themeMode:theme}),theme);
    await page.locator('#app[data-theme="'+theme+'"]').waitFor();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
    const boxes=await page.evaluate(()=>{
      const boxes={};
      for (const selector of ['.topbar','.chat-head','.chat-message-list','.cg-composer-surface','.cg-session-button','.session-item','.session-managed-row','.session-list-toolbar','.chat-task-nav-slot','#chatInput','.composer','.chat-body','.chat-scroll','.cg-composer-toolbar']) {
        const el=document.querySelector(selector); if(!el)continue;
        const {left,width,height}=el.getBoundingClientRect();
        boxes[selector]=[left,width,height].map(Math.round);
      }
      return boxes;
    });
    const [ml,mw] = boxes['.chat-message-list'];
    const [cl,cw] = boxes['.cg-composer-surface'];
    assert.ok(Math.abs((ml + mw/2) - (cl + cw/2)) <= 1);
    assert.ok(Math.abs(ml-cl) <= 2);
    assert.ok(boxes['.chat-head'][2] <= 46 && boxes['.cg-session-button'][2] <= 44);
    console.log(width, ml, mw, cl, cw);
    const input = page.locator('#chatInput');
    await input.fill('请继续检查');
    const send = page.getByRole('button',{name:'发送任务',exact:true});
    await send.click({trial:true});
    const overlaps = await send.evaluate(el=>{
      const a=el.getBoundingClientRect(), b=document.querySelector('.companion-dock-trigger')?.getBoundingClientRect();
      return !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    });
    assert.equal(overlaps,false);
    await input.fill('');
    await page.screenshot({path:path.join(out,'conversation-'+width+'.png')});
    const button = name=>page.getByRole('button',{name,exact:true});
    await button('展开任务导航').click();
    const search = page.getByRole('textbox',{name:'筛选历史任务标题'});
    await search.waitFor();
    assert.equal(await search.evaluate(el=>document.activeElement===el),true);
    await search.fill('开发环境');
    await page.locator('.chat-task-list button').first().click();
    await search.waitFor({state:'hidden'});
    await page.locator('[data-chat-message-index="0"]:focus').waitFor();
    await button('展开任务导航').click();
    await button('返回最新对话').click();
    await page.waitForFunction(()=>{
      const el=document.querySelector('.chat-scroll');
      return el.scrollHeight-el.clientHeight-el.scrollTop < 4;
    });
    await button('展开任务导航').click();
    await search.waitFor();
    await search.press('Escape');
    await search.waitFor({state:'hidden'});
    assert.equal(await button('展开任务导航').evaluate(el=>document.activeElement===el),true);
    await button('系统资源').click();
    const resources=page.locator('.desktop-resources');
    await resources.waitFor();
    await resources.hover();
    await page.keyboard.press('Escape');
    await resources.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth + 1),false);
    await button('展开工作面板').click();
    await button('展开任务导航').click();
    await search.waitFor();
    const bounds = await search.evaluate(el=>{
      const panel=el.closest('nav').getBoundingClientRect();
      const chat=document.querySelector('.chat-body').getBoundingClientRect();
      return [panel.left,panel.right,chat.left,chat.right];
    });
    console.log('navigation', bounds);
    assert.ok(bounds[0] >= bounds[2]-1 && bounds[1] <= bounds[3]+1);
    await input.click();
    await search.waitFor({state:'hidden'});
    await button('收起工作面板').click();
  }
  await checkDesktopViews(page, out);
}

async function checkDesktopViews(page, out, directoryOnly=false) {
  const set = payload => page.evaluate(p=>window.__workbenchPC.set(p),payload);
  const button = name=>page.getByRole('button',{name,exact:true});
  const audit = {};
  const record = async (name, root='body') => {
    audit[name]=await page.locator(root).first().evaluate(el=>{
      const controls=Array.from(el.querySelectorAll('button,input,textarea,select,summary,[role=tab],[role=menuitem]'))
        .filter(node=>node.getClientRects().length && node.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))
        .map(node=>(node.getAttribute('aria-label')||node.innerText||node.placeholder||node.title||node.className||node.tagName).toString().trim().slice(0,45));
      return {controls, text:el.innerText.slice(0,1500)};
    });
  };
  const shot = async name=>{
    await page.mouse.move(0,0);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
    await page.screenshot({path:path.join(out,name+'.png')});
    await record(name, name.startsWith('settings')?'.settings-content':'body');
    console.log(name,await page.evaluate(()=>Array.from(document.querySelectorAll('button, [role="tab"], .settings-content, .cg-composer-toolbar, .chat-head, .sidebar, .chat-body'))
      .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+3)
      .map(el=>[el.className,el.scrollWidth-el.clientWidth]).slice(0,6)));
  };
  await page.setViewportSize({width:1280,height:820});
  await set({themeMode:'light',sidebarCollapsed:false,reviewCollapsed:true});
  const compare = async name=>{
    for(const [width,height] of [[1812,1221],[1208,814]]) {
      await page.setViewportSize({width,height});
      await shot(name+'-'+width);
      const geometry=await page.evaluate(()=>{
        const result = {};
        for(const key of ['.sidebar','.new-conversation-heading','.quick-start-suggestions','.cg-composer-surface','.chat-message-list','.settings-workspace','.right-panel','.session-folder-toggle','.s-title','.chat-head','.ctrl-bar']) {
          const node=document.querySelector(key);
          if(!node || !node.clientWidth) continue;
          const {x,y,width,height}=node.getBoundingClientRect();
          result[key]=[x,y,width,height,parseFloat(getComputedStyle(node).fontSize)].map(Math.round);
        }
        return result;
      });
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(name==='home') {
        const [left,top,w,h] = geometry['.cg-composer-surface'];
        assert.ok(w > (width-geometry['.sidebar'][2])*.82 && left+w<width);
        assert.ok(top+h<=height && height-top-h < 35);
      }
      await writeFile(path.join(out,name+'-'+width+'.json'),JSON.stringify(geometry));
    }
    await page.setViewportSize({width:1280,height:820});
  };
  await shot('chat');
  const original = await page.evaluate(() => window.__workbenchPC.snapshot().sessions);
  const sample = structuredClone(original);
  sample.work[0].messages[0].attachments = [{name:'开发环境说明.md',kind:'text',size:480}];
  sample.work[0].messages[1].artifacts = [
    {id:'1',kind:'change',title:'更新配置',path:'apps/desktop/vite.config.ts',status:'ok'},
    {id:'2',kind:'command',title:'npm run build',status:'ok'},
    {id:'3',kind:'verification',title:'单元测试',status:'ok'},
  ];
  await set({sessions:sample,themeMode:'dark'});
  await button('展开工作面板').click();
  assert.deepEqual(await page.locator('.right-panel-tabs [role=tab]').evaluateAll(tabs=>tabs.map(t=>t.getAttribute('aria-label'))),['工作区文件','网页预览']);
  await page.locator('#right-files-tab').press('ArrowRight');
  await page.locator('#right-browser-tab[aria-selected=true]:focus').waitFor();
  await page.locator('#right-browser-tab').press('Home');
  await page.locator('#right-files-tab[aria-selected=true]:focus').waitFor();
  await button('收起工作面板').click();
  const summary=page.getByRole('dialog',{name:'对话目录',exact:true});
  const openDirectory=async()=>{
    await button('更多会话操作').click();
    await page.getByRole('menuitem',{name:'对话目录',exact:true}).click();
    await summary.waitFor();
    assert.equal(await page.locator('.session-menu').count(),0);
  };
  await openDirectory();
  await summary.getByText('vite.config.ts').waitFor();
  await shot('directory');
  await compare('directory');
  await summary.getByText('开发环境说明.md').click();
  await summary.waitFor({state:'hidden'});
  await page.locator('[data-chat-message-index="0"]:focus').waitFor();
  assert.equal(await button('展开工作面板').isVisible(),true);
  await openDirectory();
  await summary.getByText('npm run build').click();
  await page.locator('[data-chat-message-index="1"]:focus').waitFor();
  const actions = sample.work[0].messages[1].artifacts;
  actions.push({...actions[1],id:'duplicate'}, {...actions[1],id:'failed',status:'failed'});
  sample.work[0].messages[0].attachments=Array.from({length:8},(_,i)=>({name:i+'.md',kind:'text',size:10}));
  await set({sessions:sample});
  await openDirectory();
  await summary.getByText('失败').waitFor();
  assert.equal(await summary.getByText('npm run build',{exact:true}).count(),2);
  const resources=summary.locator('[data-group=resources]');
  assert.equal(await resources.getByText(/\.md$/).count(),6);
  await resources.getByText('显示更多').click();
  assert.equal(await resources.getByText(/\.md$/).count(),8);
  await resources.getByText('收起').click();
  assert.equal(await resources.getByText(/\.md$/).count(),6);
  await page.keyboard.press('Escape');
  await summary.waitFor({state:'hidden'});
  await page.locator('[aria-label="更多会话操作"]:focus').waitFor();
  await page.setViewportSize({width:900,height:540});
  await set({themeMode:'light'});
  await openDirectory();
  const list = summary.locator('.conversation-summary');
  assert.ok(await list.evaluate(node=>node.scrollHeight>node.clientHeight && node.scrollWidth<=node.clientWidth));
  await list.evaluate(node=>{node.scrollTop=node.scrollHeight;});
  await shot('directory-light-small');
  await button('关闭对话目录').click();
  await summary.waitFor({state:'hidden'});
  await openDirectory();
  await set({sessionId:sample.work[1].id});
  await summary.waitFor({state:'hidden'});
  await set({sessions:original,sessionId:original.work[0].id,themeMode:'light'});
  await page.setViewportSize({width:1280,height:820});
  if (directoryOnly) return;
  await button('添加内容').click();
  await page.locator('.composer-add-panel').waitFor();
  for(const action of ['引用项目文件','打开斜杠命令']) assert.equal(await button(action).count(),1);
  await shot('add-menu');
  const addPanel = page.locator('.composer-add-panel');
  for (const [themeMode,width,height] of [['light',1280,820], ['dark',900,540]]) {
    await page.setViewportSize({width,height});
    await set({themeMode});
    await page.locator('#app[data-theme="'+themeMode+'"]').waitFor({timeout:3000});
    await page.mouse.move(0,0);
    await addPanel.screenshot({path:path.join(out,'composer-menu-'+themeMode+'.png')});
    const rows = await addPanel.evaluate(panel => {
      const rect = panel.getBoundingClientRect();
      const items = [...panel.querySelectorAll('.composer-add-action, .composer-video-row label')];
      return {
        fits:rect.top>=0 && rect.bottom<=innerHeight && rect.left>=0 && rect.right<=innerWidth,
        rows:items.map(item=>{
          const label=item.querySelector('span');
          const box=item.getBoundingClientRect();
          return {left:label.getBoundingClientRect().left,top:box.top,bottom:box.bottom,
            fits:label.scrollWidth<=label.clientWidth+1 && label.offsetHeight<=parseFloat(getComputedStyle(label).lineHeight)+1};
        }),
      };
    });
    assert.ok(rows.fits);
    assert.equal(rows.rows.length,7);
    rows.rows.forEach((row,i)=>{
      assert.ok(row.fits && Math.abs(row.left-rows.rows[0].left)<1,JSON.stringify(rows));
      if(i) assert.ok(row.top>=rows.rows[i-1].bottom);
    });
  }
  await addPanel.locator('button').first().focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await button('引用项目文件').evaluate(el=>el===document.activeElement),true);
  await button('视频转写说明').click();
  await addPanel.locator('.video-audio-option p').waitFor({timeout:2000});
  await addPanel.screenshot({path:path.join(out,'composer-menu-help.png')});
  const video = addPanel.getByRole('checkbox');
  await video.check();
  await page.keyboard.press('Escape');
  await button('添加内容').click();
  assert.equal(await video.isChecked(),true);
  await video.uncheck();
  await page.setViewportSize({width:1280,height:820});
  await set({themeMode:'light',sidebarCollapsed:false,reviewCollapsed:true});
  const agent = addPanel.getByRole('combobox');
  await agent.click();
  await addPanel.getByRole('listbox').waitFor({timeout:2000});
  await page.keyboard.press('Escape');
  await addPanel.getByRole('listbox').waitFor({state:'hidden',timeout:2000});
  assert.equal(await addPanel.isVisible(),true);
  await page.keyboard.press('Escape');
  await page.locator('.composer-add-panel').waitFor({state:'hidden'});
  await page.locator('#chatInput').fill('检查现有草稿');
  for(const [label,selector,key] of [
    ['预约执行','.scheduled-editor','schedule-chat'],
    ['增强提示词','.cg-prompt-enhancer','enhance'],
    ['目标与上下文','[role="dialog"]','context']
  ]) {
    await button('添加内容').click();
    await button(label).click();
    const dialog=page.locator(selector).first();
    await dialog.waitFor({timeout:2600});
    await shot(key);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden',timeout:2500});
    assert.equal(await page.locator('#chatInput').inputValue(),'检查现有草稿');
  }
  await button('添加内容').click();
  await button('增强提示词').click();
  await button('使用增强版本').click({timeout:3000});
  assert.notEqual(await page.locator('#chatInput').inputValue(),'检查现有草稿');
  await button('添加内容').click();
  await button('增强提示词').click();
  await button('撤销上次增强').click();
  assert.equal(await page.locator('#chatInput').inputValue(),'检查现有草稿');
  await page.locator('#chatInput').fill('');
  for(const [label,selector,key] of [
    ['更多会话操作','.session-menu','session-menu'],
    ['项目搜索与组件','.project-tools-panel','project-tools'],
    ['分享会话','[role="menu"]','share'],
  ]) {
    await button(label).click();
    const panel=page.locator(selector).first();
    await panel.waitFor();
    await shot(key);
    await page.keyboard.press('Escape');
    await panel.waitFor({state:'hidden'});
  }
  await button('重命名当前会话').click();
  const rename=page.getByRole('textbox',{name:'新的会话名称'});
  await rename.fill('更新开发环境');
  await rename.press('Enter');
  await page.locator('.chat-title-button').getByText('更新开发环境').waitFor();
  await button('重命名当前会话').click();
  await rename.fill('取消修改');
  await rename.press('Escape');
  await page.locator('.chat-title-button').getByText('更新开发环境').waitFor();
  await button('批量管理').click();
  await shot('manage');
  assert.equal(await button('退出批量管理').count(),1);
  await page.getByRole('checkbox',{name:'全选当前列表'}).check();
  assert.equal(await button('批量归档').isEnabled(),true);
  await button('退出批量管理').click();
  const folder=page.locator('[data-project-path] .session-folder-toggle').first();
  await folder.click();
  assert.equal(await folder.getAttribute('aria-expanded'),'false');
  await button('搜索会话').click();
  const search=page.getByRole('searchbox',{name:'搜索会话、任务或历史'});
  await search.fill('文件');
  assert.equal(await folder.getAttribute('aria-expanded'),'true');
  await shot('search');
  await search.press('Escape');
  assert.equal(await folder.getAttribute('aria-expanded'),'false');
  await folder.click();
  const createInProject = page.locator('[data-project-path] .session-create').first();
  const currentPath = await page.locator('[data-project-path]').first().getAttribute('data-project-path');
  await createInProject.focus();
  await createInProject.press('Enter');
  await page.waitForFunction(path=>window.__workbenchPC.snapshot().draftWorkspacePath===path,currentPath);
  await page.locator('.new-conversation-modes [aria-pressed=true]').filter({hasText:'打开已有项目'}).waitFor();
  await button('新建对话').click();
  await page.locator('.new-conversation-heading').waitFor();
  await set({toast:''});
  for (const [entry,id] of [['项目管理','projects'],['技能与连接器','skills']]) {
    await page.locator('.sidebar').getByRole('button',{name:entry,exact:true}).click();
    await page.locator('#settings-tab-'+id+'[aria-selected="true"]').waitFor();
    await page.locator('.settings-content').getByText('正在加载设置…').waitFor({state:'hidden'});
    await page.locator('.settings-content').locator(id==='skills'?'.skills-catalog':':scope > *').first().waitFor();
    await shot('entry-'+id);
    await page.locator('.settings-back').click();
    await page.locator('.settings-workspace').waitFor({state:'hidden'});
  }
  await set({toast:''});
  await shot('start');
  await set({themeMode:'dark'});
  await shot('start-dark');
  await compare('home');
  const draft=page.locator('#chatInput');
  const position=await draft.boundingBox();
  await draft.fill('请保留当前草稿');
  const rev = await page.evaluate(()=>window.__workbenchPC.snapshot().draftRevision);
  await createInProject.click();
  await page.waitForFunction(()=>window.__workbenchPC.snapshot().draftKind==='project');
  await page.locator('#chatInput:focus').waitFor();
  assert.equal(await page.evaluate(()=>window.__workbenchPC.snapshot().draftRevision),rev);
  assert.equal(await draft.inputValue(),'请保留当前草稿');
  await button('普通对话').click();
  await button('打开已有项目').click();
  await page.waitForFunction(()=>window.__workbenchPC.snapshot().draftKind==='project' && Boolean(window.__workbenchPC.snapshot().draftWorkspacePath));
  assert.equal(await button('打开已有项目').getAttribute('aria-pressed'),'true');
  assert.equal(await draft.inputValue(),'请保留当前草稿');
  assert.ok(Math.abs((await draft.boundingBox()).y-position.y)<3);
  await draft.fill('');
  await shot('project-start');
  await button('普通对话').click();
  assert.equal(await button('普通对话').getAttribute('aria-pressed'),'true');
  await page.setViewportSize({width:960,height:650});
  await set({toast:'已保留草稿'});
  await page.locator('#toast').waitFor();
  assert.equal(await page.locator('.composer-box').evaluate(el=>{
    const a=el.getBoundingClientRect();
    return ['.companion-dock-trigger','#toast'].some(selector=>{
      const b=document.querySelector(selector)?.getBoundingClientRect();
      return b && a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom;
    });
  }),false);
  await set({toast:''});
  await shot('start-small');
  await page.setViewportSize({width:1280,height:820});
  await button('打开命令面板').click();
  const command = page.getByRole('combobox',{name:'搜索命令'});
  await command.waitFor();
  await command.press('ArrowDown');
  assert.equal(await command.getAttribute('aria-activedescendant'),'command-option-1');
  await command.fill('主题');
  await command.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  assert.ok(await command.isVisible());
  await shot('commands');
  await command.press('Escape');
  await command.waitFor({state:'hidden'});
  await set({sideTab:'tasks'});
  await page.locator('#automation-workspace[aria-busy="false"]').waitFor();
  await shot('automation');
  assert.equal(await page.getByRole('searchbox',{name:'搜索自动化任务'}).count(),0);
  await button('创建第一个任务').click();
  await page.locator('#scheduled-editor-title').waitFor();
  await shot('schedule');
  await button('关闭定时任务编辑').click();
  await page.locator('#scheduled-editor-title').waitFor({state:'hidden'});
  await page.getByRole('button',{name:/运行记录/}).first().click();
  const history=page.getByRole('searchbox',{name:'搜索运行记录'});
  await history.fill('示例');
  await button('清除任务搜索').click();
  assert.equal(await history.inputValue(),'');
  await set({sideTab:'sessions',themeMode:'light',sidebarCollapsed:true});
  const settings=page.locator('#compact-account-slot .account-settings');
  await settings.click();
  assert.ok((await settings.boundingBox()).y<40);
  await page.locator('.settings-workspace').waitFor();
  await page.locator('.settings-content').getByText('正在加载设置…').waitFor({state:'hidden'});
  await page.locator('.settings-content .settings-disclosure-trigger').first().waitFor();
  await page.getByRole('switch',{name:'修改后自动验证'}).waitFor();
  await page.getByRole('switch',{name:'显示专业配置'}).waitFor();
  await shot('settings');
  const box = await page.locator('.settings-workspace').boundingBox();
  assert.ok(box.x > 30 && Math.abs(2*box.x+box.width-1280) < 2);
  await set({themeMode:'dark'});
  await shot('settings-wide-dark');
  await compare('preferences');
  await page.setViewportSize({width:960,height:650});
  await set({themeMode:'dark'});
  await shot('settings-dark');
  const tabs=page.locator('.settings-tabs [role="tab"]');
  const names=await tabs.evaluateAll(nodes=>nodes.map(node=>node.dataset.section));
  for(const id of names) {
    const tab=page.locator('#settings-tab-'+id);
    await tab.click();
    await page.waitForFunction(id=>document.querySelector('#settings-tab-'+id)?.getAttribute('aria-selected')==='true',id);
    await page.locator('.settings-content').getByText('正在加载设置…').waitFor({state:'hidden'});
    await shot('settings-'+id);
    const sections=page.locator('.settings-content .settings-disclosure-trigger[aria-expanded="false"]');
    const entries=await sections.elementHandles();
    for (const [index,entry] of entries.entries()) {
      if (!await entry.isVisible()) continue;
      await entry.click({timeout:2000});
      await record('expand-'+id+'-'+index,'.settings-content');
      if(await entry.isVisible() && await entry.getAttribute('aria-expanded')==='true') await entry.click();
    }
    assert.ok(await page.locator('.settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1),id);
  }
  await writeFile(path.join(out,'controls.json'), JSON.stringify(audit,null,2));
  console.log('settings tabs',names.length,'views',Object.keys(audit).length);
  await page.locator('.settings-back').click();
  await page.locator('.settings-workspace').waitFor({state:'hidden'});
}
