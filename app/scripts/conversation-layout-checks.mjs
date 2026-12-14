import path from 'node:path';
import assert from 'node:assert/strict';

export async function checkConversationLayout(page, out) {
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
      messages:[{t:'user',text:'请检查项目的开发环境，告诉我如何启动。'},{t:'agent',text}]};
    const work = [first,...['优化长文档预览','整理文件结构','生成测试用例','分析启动日志'].map((title,i)=>({
      ...first,id:'preview-'+i,title,workspaceKind:i<2?'project':'ordinary',workspacePath:i<2?first.workspacePath:''
    }))];
    set({sessions:{...sessions,work},sidebarCollapsed:false, reviewCollapsed:true,themeMode:'dark'});
  },answer);
  await page.locator('.response-markdown table').first().waitFor();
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
}
