import assert from 'node:assert/strict';
import { settleWorkbench } from './workbench-readability-browser-checks.mjs';

/** 实际 Shell、侧栏和 Chat；合成会话与 IPC，禁止付费模型和真实文件写入。 */
export async function checkUnifiedConversations({ evaluate, command, viewport, screenshot }) {
  const wait = expression => evaluate(`new Promise((resolve,reject)=>{const end=performance.now()+10000;const check=()=>{
    if(${expression})return resolve(true);if(performance.now()>end)return reject(Error(${JSON.stringify(expression)}));requestAnimationFrame(check)};check()})`);
  const pointer = async expression => {
    await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    const point = await evaluate(`(()=>{const e=${expression};if(!e)throw Error('缺少点击目标');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);if(r.width<1||r.height<1||!e.contains(hit))throw Error(JSON.stringify({target:e.outerHTML.slice(0,250),hit:hit?.outerHTML.slice(0,250),x,y,sidebar:window.composerNoise.snapshot().sidebarCollapsed}));return{x,y}})()`);
    await command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    await command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
    await command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
    await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
  };
  const click = selector => pointer(`document.querySelector(${JSON.stringify(selector)})`);
  const type = (selector, text) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const snapshot = () => evaluate(`(()=>{const s=window.composerNoise.snapshot();return{id:s.sessionId,revision:s.draftRevision,sessions:JSON.stringify(s.sessions),prompt:document.querySelector('#chatInput').value}})()`);
  const group = kind => `.conversation-session-group[data-kind="${kind}"] .conversation-group-heading`;
  const archive = '.conversation-session-group[data-kind="archived"]';
  const select = title => pointer(`[...document.querySelectorAll('.session-item')].find(e=>e.querySelector('.s-title').textContent===${JSON.stringify(title)})`);
  const before = await snapshot();
  await evaluate(`window.__unifiedClicks=[];document.addEventListener('click',e=>window.__unifiedClicks.push({label:e.target.closest('button')?.getAttribute('aria-label'),cls:e.target.closest('button')?.className,x:e.clientX,y:e.clientY,collapsed:window.composerNoise.snapshot().sidebarCollapsed}),true)`);
  assert.equal(before.id, '');
  assert.equal(await evaluate(`!!document.querySelector('.new-conversation-heading')`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.sidebar-new-conversation').length`), 1);
  assert.equal(await evaluate(`document.querySelectorAll('.conversation-group-create,.project-new-session,.cg-workspace-navigation [aria-label="历史"],.cg-workspace-navigation [aria-label="会话"]').length`), 0);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.cg-workspace-navigation button')].map(e=>e.textContent.trim())`), ['自动化', 'Agent 技能']);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.conversation-session-group')].map(e=>e.dataset.kind)`), ['ordinary', 'project', 'archived']);
  assert.equal(await evaluate(`document.querySelector('${archive} .conversation-group-content').hidden`), true);
  await click(group('archived'));
  assert.equal(await evaluate(`window.composerNoise.snapshot().sidebarCollapsed`),false,JSON.stringify(await evaluate(`window.__unifiedClicks`)));
  assert.equal((await snapshot()).id, '');
  assert.equal(await evaluate(`!!document.querySelector('.new-conversation-heading')`), true);
  await screenshot(viewport.name + '-archive-unselected-hero');
  await click(group('archived'));
  await click('[aria-label="打开命令面板"]');
  await type('[aria-label="搜索命令"]','查看归档对话');
  await pointer(`[...document.querySelectorAll('.command-item')].find(e=>e.textContent.includes('查看归档对话'))`);
  await wait(`!document.querySelector('.command-palette')&&document.querySelector('${archive} .conversation-group-heading').getAttribute('aria-expanded')==='true'`);
  assert.equal((await snapshot()).id,'');

  const draft = '折叠分组时保留当前输入，不自动选择旧会话。';
  await type('#chatInput', draft);
  for (const kind of ['ordinary', 'project', 'archived']) { await click(group(kind)); await click(group(kind)); }
  assert.deepEqual(await snapshot(), { ...before, prompt: draft });
  await select('阅读当前项目并核对实现与验证结果');
  await wait(`window.composerNoise.snapshot().sessionId==='visual' && !!document.querySelector('.assistant-conclusion')`);
  assert.equal(await evaluate(`document.querySelectorAll('.session-item.active').length`), 1);
  await type('#chatInput', '当前对话的未发送草稿');
  const selected = await snapshot();
  for (const kind of ['ordinary', 'project', 'archived']) await click(group(kind));
  assert.deepEqual(await snapshot(), selected);
  for (const kind of ['ordinary', 'project', 'archived']) await click(group(kind));
  await settleWorkbench(evaluate);
  const typography = await evaluate(`(()=>{const body=document.querySelector('.assistant-conclusion > .response-markdown'),code=body.querySelector('li code'),strong=body.querySelector('strong'),warning=document.querySelector('.task-result-warning'),label=document.querySelector('.task-result-details > summary');
    const style=e=>{const s=getComputedStyle(e);return{weight:Number(s.fontWeight),color:s.color,background:s.backgroundColor,border:s.borderTopWidth,size:parseFloat(s.fontSize)}};
    return{body:style(body),code:style(code),strong:style(strong),warning:style(warning),label:style(label),pageOverflow:document.documentElement.scrollWidth>innerWidth+1}})()`);
  assert.equal(typography.body.weight,400); assert.equal(typography.label.weight,500); assert.equal(typography.warning.weight,500);
  assert.ok(typography.strong.weight>typography.body.weight); assert.equal(typography.code.border,'0px');
  assert.notEqual(typography.code.background,'rgba(0, 0, 0, 0)'); assert.notEqual(typography.body.color,typography.label.color);
  assert.equal(typography.pageOverflow,false);
  await screenshot(viewport.name + '-conversation-hierarchy');

  await select('归档记录：仅在点击后打开');
  await wait(`window.composerNoise.snapshot().sessionId==='archived-fixture' && !!document.querySelector('.archived-notice')`);
  const archived = await snapshot();
  await click(group('archived')); assert.deepEqual(await snapshot(), archived);
  await click('.sidebar-new-conversation'); await wait(`window.composerNoise.snapshot().sessionId===''&&!!document.querySelector('.new-conversation-heading')`);
  assert.equal(await evaluate(`document.querySelectorAll('.session-item.active').length`), 0);
  await type('#chatInput', draft);
  // 搜索可匹配归档数量，但不会偷偷展开归档或选择第一条结果。
  await click('[aria-label="搜索会话"]'); await type('[type="search"][aria-label="搜索会话、任务或历史"]','归档记录');
  assert.equal(await evaluate(`document.querySelector('${archive} .conversation-group-count').textContent`),'1');
  assert.equal(await evaluate(`document.querySelector('${archive} .conversation-group-content').hidden`),true);
  assert.equal((await snapshot()).prompt,draft); assert.equal((await snapshot()).id,'');
  await click(group('archived'));
  assert.equal(await evaluate(`document.querySelector('[type="search"]').value`),'归档记录');
  assert.equal(await evaluate(`document.querySelector('${archive} .conversation-group-content').hidden`),false);
  assert.equal((await snapshot()).prompt,draft); assert.equal((await snapshot()).id,'');
  await click(group('archived'));
  await evaluate(`document.querySelector('[type="search"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);

  // 导入加入归档并显露入口，当前正文与草稿都不被导入抢占。
  await evaluate(`window.sidebarFlowNative.dialog='D:/fixture/import.md'`);
  await click('[aria-label="导入会话"]');
  await wait(`window.composerNoise.snapshot().sessions.work.some(s=>s.title==='导入的合成记录（导入）')`);
  assert.equal((await snapshot()).id,''); assert.equal((await snapshot()).prompt,draft);
  assert.equal(await evaluate(`document.querySelector('${archive} .conversation-group-content').hidden`),false);
  await select('导入的合成记录（导入）'); await wait(`window.composerNoise.snapshot().sessionId.startsWith('work-import-')`);
  await click('.sidebar-new-conversation');

  // 同时选中活动和归档：归档按钮只作用于活动，恢复按钮只作用于归档。
  await evaluate(`(()=>{const s=window.composerNoise.snapshot().sessions.work.find(s=>s.id==='ordinary');window.composerNoise.dispatch({type:'UPSERT_BACKGROUND_SESSION',payload:{...s,id:'running-fixture',title:'正在运行的合成任务',status:'run'}})})()`);
  await click('[aria-label="批量管理"]');
  await click('[aria-label="全选当前列表"]');
  assert.equal(await evaluate(`document.querySelector('[aria-label="选择会话：正在运行的合成任务"]').checked`),false);
  const oldArchivedAt = await evaluate(`window.composerNoise.snapshot().sessions.work.find(s=>s.id==='archived-fixture').archivedAt`);
  await click('[aria-label="批量归档"]');
  await wait(`window.composerNoise.snapshot().sessions.work.find(s=>s.id==='ordinary').archivedAt`);
  assert.equal(await evaluate(`window.composerNoise.snapshot().sessions.work.find(s=>s.id==='archived-fixture').archivedAt`),oldArchivedAt);
  await click('[aria-label="全选当前列表"]'); await click('[aria-label="批量恢复"]');
  await wait(`!window.composerNoise.snapshot().sessions.work.find(s=>s.id==='archived-fixture').archivedAt`);
  assert.equal(await evaluate(`window.composerNoise.snapshot().sessions.work.find(s=>s.id==='running-fixture').status`),'run');
  await click('[aria-label="退出批量管理"]');
  assert.equal((await snapshot()).id,'');
  await screenshot(viewport.name + '-unified-sidebar');
  // 功能入口独立于会话列表：自动化中也可直接选记录或新建，绝不依赖“会话”菜单。
  await click('.cg-workspace-navigation [aria-label="自动化"]');
  await wait(`window.composerNoise.snapshot().sideTab==='tasks'`);
  assert.equal(await evaluate(`document.querySelector('.sidebar .side-scroll').getBoundingClientRect().height>0`), true);
  await select('普通会话：说明使用步骤');
  await wait(`window.composerNoise.snapshot().sideTab==='sessions'&&window.composerNoise.snapshot().sessionId==='ordinary'`);
  await click('.cg-workspace-navigation [aria-label="自动化"]');
  await click('.sidebar-new-conversation');
  await wait(`window.composerNoise.snapshot().sideTab==='sessions'&&window.composerNoise.snapshot().sessionId===''&&!!document.querySelector('.new-conversation-heading')`);
  assert.equal(await evaluate(`document.querySelectorAll('.session-item.active').length`), 0);
  await screenshot(viewport.name + '-flat-sidebar-hero');
  // 首次无历史也显示三个空分组及全部入口；只有用户显式收起才隐藏侧栏。
  await evaluate(`window.composerNoise.dispatch({type:'SET',payload:{sessions:{work:[]},sessionId:'',sideTab:'sessions',sidebarCollapsed:false}})`);
  await wait(`document.querySelectorAll('.conversation-session-group').length===3&&!!document.querySelector('.new-conversation-heading')`);
  assert.equal(await evaluate(`document.querySelector('#sidebar-panel').getBoundingClientRect().width>0`), true);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.conversation-session-group > .conversation-group-header .conversation-group-count')].map(e=>e.textContent)`), ['0', '0', '0']);
  await screenshot(viewport.name + '-empty-sidebar-hero');
  return {startupHero:true,singleNewEntry:true,collapsedArchive:true,explicitSelection:true,groupDraftPreserved:true,
    searchWithoutSelection:true,importWithoutSelection:true,scopedBatchActions:true,runningProtected:true,flatNavigation:true,
    automationRecordSelection:true,automationNewHero:true,emptySidebarVisible:true,typography};
}
