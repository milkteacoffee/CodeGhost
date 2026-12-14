import assert from 'node:assert/strict';
import { settleWorkbench } from './workbench-readability-browser-checks.mjs';

/** 使用实际Shell、目录入口和外观设置，所有IPC仍为隔离合成数据。 */
export async function checkSidebarFlow({ evaluate, command, viewport, screenshot }) {
  const wait = expression => evaluate(`new Promise((resolve,reject)=>{const end=performance.now()+10000;const check=()=>{
    if(${expression})return resolve(true);if(performance.now()>end)return reject(Error(${JSON.stringify(expression)}));requestAnimationFrame(check)};check()})`);
  const click = selector => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('缺少元素：'+${JSON.stringify(selector)});e.click()})()`);
  const type = (selector, text) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const state = () => evaluate(`(()=>{const s=window.composerNoise.snapshot();return{id:s.sessionId,kind:s.draftKind,path:s.draftWorkspacePath,theme:s.themeMode,sessions:JSON.stringify(s.sessions),revision:s.draftRevision}})()`);
  const before = await state();
  assert.equal(await evaluate('window.sidebarFlowNative.initialTheme'),'dark');
  assert.equal(await evaluate(`document.querySelectorAll('.cg-conversation-tabs,.conversation-mode-switch,.new-conversation-kind').length`),0);
  assert.equal(await evaluate(`document.querySelector('[aria-label="搜索会话、任务或历史"]')===null`),true);
  const groups = await evaluate(`[...document.querySelectorAll('.conversation-session-group')].map(e=>({kind:e.dataset.kind,top:e.getBoundingClientRect().top,hidden:!!e.closest('[hidden]'),count:e.querySelector('.conversation-group-count').textContent}))`);
  assert.deepEqual(groups.map(x=>x.kind),['ordinary','project','archived']);assert.equal(groups[0].hidden,false);assert.equal(groups[1].hidden,false);
  assert.ok(groups[1].top>groups[0].top);assert.deepEqual(groups.map(x=>x.count),['1','2','0']);
  await click('button[aria-label="搜索会话"]');
  await type('[aria-label="搜索会话、任务或历史"]','未选中的');
  await wait(`document.querySelectorAll('.session-item').length===1`);
  await evaluate(`document.querySelector('[aria-label="搜索会话、任务或历史"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await wait(`!document.querySelector('[aria-label="搜索会话、任务或历史"]')&&document.querySelectorAll('.session-item').length===3`);
  assert.equal(await evaluate(`document.activeElement?.getAttribute('aria-label')`),'搜索会话');
  await click('button[aria-label="搜索会话"]');await type('[aria-label="搜索会话、任务或历史"]','不存在的记录');
  await click('.chat-head');await wait(`!document.querySelector('[aria-label="搜索会话、任务或历史"]')`);
  assert.equal(await evaluate(`document.querySelectorAll('.session-item').length`),3);
  await click('button[aria-label="批量管理"]');await wait(`!!document.querySelector('[aria-label="全选当前列表"]')`);
  await click('button[aria-label="退出批量管理"]');
  for(const kind of ['ordinary','project']){
    await click(`.conversation-session-group[data-kind="${kind}"] .conversation-group-heading`);
    assert.equal(await evaluate(`document.querySelector('.conversation-session-group[data-kind="${kind}"] .conversation-group-content').hidden`),true);
    await click(`.conversation-session-group[data-kind="${kind}"] .conversation-group-heading`);
  }
  await screenshot(viewport.name+'-vertical-groups');
  await click('.sidebar-new-conversation');
  await wait(`window.composerNoise.snapshot().sessionId===''&&window.composerNoise.snapshot().draftKind==='default'&&document.querySelector('.workspace-session').textContent.includes('Chats')`);
  assert.equal(await evaluate(`document.querySelectorAll('.conversation-mode-switch,.new-conversation-kind').length`),0);
  await settleWorkbench(evaluate);
  const composerClarity=await evaluate(`(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return[...ctx.getImageData(0,0,1,1).data].map((x,i)=>i===3?x/255:x)};
    const mix=(a,b)=>a.slice(0,3).map((x,i)=>x*a[3]+b[i]*(1-a[3]));
    const lum=a=>a.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4}).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
    const probe=document.createElement('span');probe.style.color='var(--workbench-label)';document.querySelector('#app').append(probe);const labelColor=getComputedStyle(probe).color;probe.remove();
    return ['.sel-model','.composer-execution-badge','.quick-start-suggestions button','#chatInput'].map(selector=>{
      const el=document.querySelector(selector);if(!el)throw Error('缺少文字目标：'+selector);
      const style=getComputedStyle(el,selector==='#chatInput'?'::placeholder':null);let bg=[255,255,255];const chain=[];
      for(let n=el;n;n=n.parentElement)chain.unshift(n);for(const n of chain)bg=mix(rgba(getComputedStyle(n).backgroundColor),bg);
      const a=lum(mix(rgba(style.color),bg)),b=lum(bg);return{selector,color:style.color,labelColor,weight:Number(style.fontWeight),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    });
  })()`);
  for(const item of composerClarity){assert.ok(item.ratio>=4.5,JSON.stringify(item));assert.ok(item.weight>=500,JSON.stringify(item));}
  for(const item of composerClarity.slice(0,2))assert.equal(item.color,item.labelColor,'模型与执行方式必须使用主工具栏文字令牌');
  await click('.quick-start-suggestions button');
  assert.ok(await evaluate(`document.querySelector('#chatInput').value.trim().length>0`));assert.equal((await state()).sessions,before.sessions);
  await screenshot(viewport.name+'-ordinary-draft');
  const prompt='保留这段草稿，选择或清除项目时都不丢失。';await type('#chatInput',prompt);
  const revision=(await state()).revision;
  await click('.workspace-session');
  await type('#workspace-path-input','D:/fixture/selected-project');
  await evaluate(`document.querySelector('.workspace-path-form').requestSubmit()`);
  await wait(`window.composerNoise.snapshot().draftKind==='project'`);
  assert.equal((await state()).path,'D:/fixture/selected-project');assert.equal((await state()).revision,revision);
  assert.equal(await evaluate(`document.querySelector('#chatInput').value`),prompt);
  await click('.workspace-session');await evaluate(`[...document.querySelectorAll('.workspace-option')].find(e=>e.textContent.includes('不在项目中工作')).click()`);
  await wait(`window.composerNoise.snapshot().draftKind==='default'&&document.querySelector('.workspace-session').textContent.includes('Chats')`);
  assert.equal((await state()).path,'');assert.equal(await evaluate(`document.querySelector('#chatInput').value`),prompt);
  // 取消、拒绝访问、对话切换后的迟到选择都不得改变新的输入归属。
  await evaluate(`window.sidebarFlowNative.dialog=null`);await click('.workspace-session');await click('.workspace-browse');
  assert.equal((await state()).kind,'default');assert.equal(await evaluate(`document.querySelector('#chatInput').value`),prompt);
  await evaluate(`window.sidebarFlowNative.denied=true`);await click('.workspace-session');await type('#workspace-path-input','D:/fixture/denied');await evaluate(`document.querySelector('.workspace-path-form').requestSubmit()`);
  await wait(`!!document.querySelector('.workspace-path-form [role="alert"]')`);assert.equal((await state()).kind,'default');
  await evaluate(`window.sidebarFlowNative.denied=false;window.sidebarFlowNative.defer=true`);await type('#workspace-path-input','D:/fixture/late-project');await evaluate(`document.querySelector('.workspace-path-form').requestSubmit()`);
  await wait(`!!window.sidebarFlowNative.resolvePending`);
  await evaluate(`window.composerNoise.dispatch({type:'SET',payload:{sessionId:'normal'}});window.sidebarFlowNative.defer=false;window.sidebarFlowNative.resolvePending()`);
  await wait(`window.composerNoise.snapshot().sessionId==='normal'`);assert.equal((await state()).sessions,before.sessions);
  assert.equal(await evaluate(`document.querySelectorAll('.conversation-group-create,.project-new-session').length`),0);
  await evaluate(`window.composerNoise.dispatch({type:'START_NEW_SESSION',payload:{kind:'project',workspacePath:'D:/fixture/group-project'}})`);
  await wait(`window.composerNoise.snapshot().draftWorkspacePath==='D:/fixture/group-project'`);
  await screenshot(viewport.name+'-project-draft');
  await evaluate(`window.composerNoise.dispatch({type:'SET',payload:{modalSettings:true,settingsInitialTab:'appearance'}})`);
  await wait(`!!document.querySelector('[role="combobox"][aria-label="界面模式"]')`);
  assert.equal(await evaluate(`document.querySelector('.modal-settings').textContent.includes('背景颜色')`),false);
  const themeTrigger='[role="combobox"][aria-label="界面模式"]';await click(themeTrigger);
  await wait(`document.querySelectorAll('[role="option"]').length===3`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[role="option"]')].map(e=>e.textContent.trim())`),['浅色','深色','跟随系统']);
  await evaluate(`[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent==='跟随系统').click()`);
  for(const theme of ['dark','light']){
    await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
    await wait(`document.querySelector('#app').dataset.theme==='${theme}'`);assert.equal((await state()).theme,'system');
  }
  await screenshot(viewport.name+'-system-appearance');
  await command('Emulation.setEmulatedMedia',{features:[]});
  await evaluate(`window.composerNoise.dispatch({type:'SET',payload:{sessionId:'visual',workspacePath:'D:/fixture/CodeGhost-desktop-long-project-name',modalSettings:false,themeMode:'${viewport.theme}'}})`);
  await wait(`!!document.querySelector('.branch-trigger')&&!document.querySelector('.modal-settings')`);
  assert.equal((await state()).sessions,before.sessions);
  return {verticalGroups:true,hiddenSearch:true,escapeAndOutside:true,independentCollapse:true,defaultOrdinary:true,
    selectedProject:true,clearProject:true,promptPreserved:true,cancelAndFailure:true,lateSelectionIgnored:true,systemTheme:true,legacyCustomNormalized:true,historyUnchanged:true,composerClarity};
}
