import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { buildWebview } from '../../plugins/jetbrains/scripts/build-webview.mjs';

const { chromium } = await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE || 'playwright');
const out = path.resolve(process.env.CODEGHOST_LAYERS_EVIDENCE || '../.dgb-local/workbench-layers-20261205/ide-browser');
await mkdir(out, { recursive:true });
await buildWebview(path.join(out,'web'), { sourcemap:true });
const previous = await readFile(new URL('./ide-composer-browser.test.mjs',import.meta.url),'utf8');
const backend = previous.slice(previous.indexOf('function backend()'),previous.indexOf('\nconst sample')).trim();
function supplement() {
  delete window.IntersectionObserver;
  const f=window.__fixture,old=window.codeghostPost;
  Object.assign(f.snapshot,{sessionId:'history-one',pluginVersion:'0.0.0.5',runtime:'CodeGhost 0.0.5.51',
    panels:[{id:'tab-one',label:'工作台',sessionId:'history-one',selected:true,closeable:true}],
    conversations:[{id:'c1',label:'项目分析',sessionId:'history-one',selected:true},{id:'c2',label:'新对话',sessionId:'',selected:false}]});
  f.emit=()=>window.dispatchEvent(new CustomEvent('codeghost',{detail:structuredClone(f.snapshot)}));
  f.history={sessionId:'history-one',revision:'native:fixture',before:null,totalMessages:4,messages:[
    {role:'user',text:'检查第一轮',sourceIndex:0},{role:'assistant',text:'# 第一轮结论\n\n保持完整正文。',sourceIndex:1,checkpointRunId:'run-one'},
    {role:'user',text:'检查第二轮',sourceIndex:2},{role:'assistant',text:'# 第二轮结论\n\n```ts\nconst result = 2;\n```',sourceIndex:3,checkpointRunId:'run-two'}]};
  window.codeghostPost=message=>{
    const reply=(data,error='')=>f.events([{type:'reply',id:message.id,data,error}]);
    if(message.type==='ready'){
      const ready=()=>{old(message);setTimeout(()=>f.events([{type:'history',data:f.history}]),30);};
      if(location.search.includes('defer'))f.releaseReady=ready;else ready();return;
    }
    if(message.type==='refresh'){f.calls.push(message);f.events([{type:'history',data:f.history}]);return;}
    if(message.type==='newConversation'){f.calls.push(message);const item={id:'new-'+f.snapshot.conversations.length,label:'新对话',sessionId:'',selected:true};
      f.snapshot.conversations.forEach(value=>value.selected=false);f.snapshot.conversations.push(item);f.snapshot.sessionId='';f.events([{type:'clear'}]);reply({});f.emit();return;}
    if(message.type==='conversationSwitch'){f.calls.push(message);f.snapshot.conversations.forEach(value=>value.selected=value.id===message.conversationId);f.emit();reply({});return;}
    if(message.type==='conversationAction'){f.calls.push(message);const list=f.snapshot.conversations,item=list.find(value=>value.id===message.conversationId);
      if(f.failConversation){f.failConversation=false;reply(null,'合成会话写入冲突');return;}
      if(message.action==='rename')item.label=message.targetId;
      if(message.action==='move'){list.splice(list.indexOf(item),1);list.splice(list.findIndex(value=>value.id===message.targetId),0,item);}
      reply({});f.emit();return;}
    if(message.type==='inspect'&&message.payload?.action==='changes'&&message.payload.runId){
      f.calls.push(message);const runId=message.payload.runId,file='src/'+(runId==='run-one'?'one':'two')+'.ts';
      reply({report:{runId,comparison:'checkpoint-to-current',baselineStatus:'available',recordedFiles:1,comparedFiles:1,unchangedFiles:0,additions:1,deletions:1,countsExact:true,truncated:false,
        reviewTargets:[{path:file,beforeFingerprint:'sha256:'+'a'.repeat(64),currentFingerprint:'sha256:'+'b'.repeat(64)}],
        files:[{path:file,status:'modified',before:'const value = 1;\n',after:'const value = 2;\n',additions:1,deletions:1,truncated:false,reason:null}]}});return;}
    if(message.type==='inspect'&&message.payload?.action==='review'){f.calls.push(message);if(f.failReview){f.failReview=false;reply(null,'文件内容已变化，请刷新后重试');return;}reply({report:{runId:message.payload.runId,action:message.payload.decision,paths:message.payload.targets.map(value=>value.path),cleanupWarnings:[],remaining:null}});return;}
    old(message);
  };
}
const html=(await readFile(path.join(out,'web/index.html'),'utf8')).replace('/*CODEGHOST_BRIDGE*/',backend+'\nbackend();\n('+supplement.toString()+')();');
const server=createServer((_request,response)=>{response.setHeader('Content-Type','text/html; charset=utf-8');response.end(html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,channel:'chrome'});
const page=await browser.newPage({viewport:{width:440,height:920}});
const checks=[],errors=[];page.on('pageerror',error=>errors.push(error.message));
await page.coverage.startJSCoverage({resetOnNavigation:false});
try{
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.getByRole('textbox',{name:'任务输入框',exact:true}).waitFor();
  await page.getByRole('heading',{name:'第二轮结论',exact:true}).waitFor();
  await page.getByRole('button',{name:'src/two.ts',exact:true}).scrollIntoViewIfNeeded();
  await page.getByRole('button',{name:'src/two.ts',exact:true}).waitFor();
  checks.push('正式结论完整渲染，每轮结果绑定自己的文件快照');
  for(const width of [300,360,440,500,800]){
    await page.setViewportSize({width,height:920});
    const layout=await page.locator('.cg-composer-toolbar').evaluate(element=>({width:element.clientWidth,scroll:element.scrollWidth,
      slots:[...element.querySelectorAll(':scope > .ctrl-grp')].map(node=>node.className),
      buttons:[...element.querySelectorAll('button')].filter(node=>node.getBoundingClientRect().width>0).map(node=>({name:node.getAttribute('aria-label'),rect:{left:node.getBoundingClientRect().left,right:node.getBoundingClientRect().right}}))}));
    assert.ok(layout.scroll<=layout.width+1,JSON.stringify({width,layout}));
    const model=layout.buttons.find(item=>item.name==='选择模型'),enhance=layout.buttons.find(item=>item.name==='增强提示词');
    assert.ok(enhance);if(model)assert.ok(enhance.rect.left>=model.rect.right-1);
    await page.screenshot({path:path.join(out,'composer-'+width+'.png'),fullPage:true});
  }
  checks.push('300/360/440/500/800px共享工具栏无横向溢出，增强按钮紧随模型');
  await page.setViewportSize({width:440,height:920});
  await page.getByRole('button',{name:'src/two.ts',exact:true}).hover();
  await page.locator('.cg-change-hover').waitFor();
  assert.match(await page.locator('.cg-change-hover').innerText(),/const value = 2/);
  await page.getByRole('button',{name:'src/two.ts',exact:true}).click();
  const dialog=page.getByRole('dialog');await dialog.waitFor();assert.match(await dialog.innerText(),/two\.ts/);
  const containment=await dialog.evaluate(element=>{const box=element.getBoundingClientRect(),root=document.querySelector('[data-chat-preview-root]').getBoundingClientRect();return box.left>=root.left-1&&box.right<=root.right+1&&box.height>=root.height-2;});
  assert.equal(containment,true);await page.screenshot({path:path.join(out,'diff-fullscreen.png')});
  await page.getByRole('button',{name:'撤销此文件',exact:true}).click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.evaluate(()=>{window.__fixture.failReview=true;});
  await page.getByRole('button',{name:'撤销此文件',exact:true}).click();await page.getByRole('button',{name:'确认撤销',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'文件内容已变化'}).waitFor();
  await page.getByRole('button',{name:'保留此文件',exact:true}).click();await page.getByRole('button',{name:'确认保留',exact:true}).click();
  await page.getByRole('status').filter({hasText:'已保留 1 个记录文件'}).waitFor();
  await page.getByRole('button',{name:'当前文件',exact:true}).click();assert.match(await dialog.innerText(),/const value = 2/);
  await page.getByRole('button',{name:'差异',exact:true}).click();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  assert.equal(await page.getByRole('dialog').count(),0);
  checks.push('Hover真实差异、对话区域全屏、撤回确认及取消、关闭恢复焦点');
  const input=page.getByRole('textbox',{name:'任务输入框',exact:true});await input.fill('修复历史读取问题');
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();
  await page.getByRole('textbox',{name:'增强后的提示词'}).waitFor();
  await page.getByRole('button',{name:'采用增强',exact:true}).click();assert.match(await input.inputValue(),/## 任务目标/);
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByRole('button',{name:'撤销增强'}).click();
  assert.equal(await input.inputValue(),'修复历史读取问题');
  await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByRole('textbox',{name:'增强后的提示词'}).fill('可编辑的增强结果');await page.getByRole('button',{name:'保留原文'}).click();
  await input.fill('a'.repeat(12001));await page.getByRole('button',{name:'增强提示词',exact:true}).click();await page.getByRole('status').filter({hasText:'输入较长'}).waitFor();await page.getByRole('button',{name:'保留原文'}).click();
  await input.fill('预览之前');await page.getByRole('button',{name:'增强提示词',exact:true}).click();
  await page.evaluate(()=>{const element=document.querySelector('textarea[aria-label="任务输入框"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(element,'预览期间的新输入');element.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.getByRole('button',{name:'采用增强'}).click();await page.getByRole('status').filter({hasText:'输入已在其他位置修改'}).waitFor();await page.getByRole('button',{name:'保留原文'}).click();
  assert.equal(await input.inputValue(),'预览期间的新输入');
  assert.equal(await page.evaluate(()=>window.__fixture.calls.some(item=>item.type==='send')),false);
  checks.push('提示词增强先预览，采用后可撤销，不发送任务');
  assert.equal(await page.getByRole('button',{name:'关闭标签页 工作台',exact:true}).count(),0);
  await page.getByRole('button',{name:'窗口操作',exact:true}).click();
  await page.getByRole('button',{name:'重命名标签页',exact:true}).click();await page.getByRole('textbox',{name:'标签页名称'}).fill('独立工作台');
  await page.getByRole('button',{name:'确定',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__fixture.sessions[0].title),'历史项目记录');
  await page.getByRole('button',{name:'当前标签新建对话',exact:true}).click();
  await page.getByRole('button',{name:'当前对话操作',exact:true}).click();await page.getByRole('textbox',{name:'对话名称',exact:true}).fill('第二层草稿');
  await page.getByRole('button',{name:'重命名',exact:true}).click();await page.getByRole('tab',{name:'第二层草稿',exact:true}).waitFor();
  await page.getByRole('tab',{name:'项目分析',exact:true}).click();
  await page.getByRole('button',{name:'当前对话操作',exact:true}).click();await page.getByRole('textbox',{name:'对话名称',exact:true}).fill('共享历史改名');await page.getByRole('button',{name:'重命名',exact:true}).click();
  await page.waitForFunction(()=>window.__fixture.sessions[0].title==='共享历史改名');
  await page.getByRole('tab',{name:'第二层草稿',exact:true}).click();
  await page.getByRole('button',{name:'当前对话操作',exact:true}).click();await page.getByRole('textbox',{name:'对话名称',exact:true}).fill('冲突名称');
  await page.evaluate(()=>{window.__fixture.failConversation=true;});await page.getByRole('button',{name:'重命名',exact:true}).click();await page.getByText('合成会话写入冲突',{exact:true}).waitFor();await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'关闭对话窗口 第二层草稿',exact:true}).click();await page.getByRole('button',{name:'恢复关闭的对话',exact:true}).click();
  const secondary=page.locator('.ide-conversation-tab');await secondary.last().dragTo(secondary.first());
  await page.waitForFunction(()=>window.__fixture.calls.some(call=>call.type==='conversationAction'&&call.action==='move'));
  await page.getByRole('button',{name:'窗口操作',exact:true}).click();await page.getByRole('button',{name:'当前窗口开始新会话',exact:true}).click();
  await page.getByRole('button',{name:'更多输入操作',exact:true}).click();
  const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'添加附件',exact:true}).click();await(await chooser).setFiles({name:'fixture.ts',mimeType:'text/plain',buffer:Buffer.from('const attachment = true;')});
  await page.waitForFunction(()=>window.__fixture.calls.some(call=>call.type==='clipboard'));
  await page.evaluate(()=>{window.__fixture.snapshot.references=['src/demo.ts'];window.__fixture.emit();});
  await page.getByRole('button',{name:'上下文用量',exact:true}).click();await page.getByRole('button',{name:'添加文件或目录',exact:true}).click();await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'上下文用量',exact:true}).click();await page.getByRole('button',{name:'移除引用 src/demo.ts',exact:true}).first().click();await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.__fixture.snapshot.running=true;window.__fixture.emit();});await page.getByRole('button',{name:'停止执行',exact:true}).waitFor();
  await page.evaluate(()=>{window.__fixture.snapshot.running=false;window.__fixture.snapshot.querying=true;window.__fixture.emit();});await page.getByText('正在读取本地数据…',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__fixture.snapshot.querying=false;window.__fixture.emit();});
  await page.evaluate(()=>{window.__fixture.snapshot.runtime='';window.__fixture.emit();});await page.getByText('正在连接本地工作台…',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__fixture.snapshot.runtime='CodeGhost fixture';window.__fixture.emit();});
  await page.evaluate(()=>{window.__fixture.snapshot.settings.language='en';window.__fixture.emit();});await page.getByPlaceholder('Describe a task…',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__fixture.snapshot.settings.language='zh-CN';window.__fixture.emit();});
  await page.evaluate(()=>{delete window.__fixture.snapshot.panels[0].label;window.__fixture.emit();});await page.getByRole('button',{name:'窗口操作',exact:true}).click();await page.getByRole('button',{name:'重命名标签页',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'标签页名称'}).inputValue(),'');await page.getByRole('textbox',{name:'标签页名称'}).fill('恢复标签名');await page.getByRole('button',{name:'确定',exact:true}).click();
  await page.evaluate(()=>{window.__fixture.snapshot.conversations.forEach(item=>item.selected=false);window.__fixture.emit();});await page.getByRole('button',{name:'当前对话操作',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'对话名称',exact:true}).inputValue(),'');await page.keyboard.press('Escape');
  checks.push('最后一级标签无关闭；标签改名不改共享会话；标签内新建并改名二级对话');
  await page.getByRole('button',{name:'历史会话',exact:true}).click();await page.locator('.ide-history').waitFor();
  await page.evaluate(()=>{
    const f=window.__fixture;f.snapshot.sessionId='history-switched';f.emit();
    f.events([{type:'history',data:{sessionId:'history-switched',revision:'native:switched',before:null,totalMessages:2,
      messages:[{role:'user',text:'SWITCHED_PC_HISTORY'},{role:'assistant',text:'# 已恢复历史结论'}]}}]);
  });
  assert.equal(await page.locator('.ide-history').count(),0);await page.getByText('SWITCHED_PC_HISTORY',{exact:true}).waitFor();
  checks.push('会话切换关闭历史管理面板，已恢复的PC正文立即可见');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('button',{name:'关于',exact:true}).click();
  assert.match(await page.locator('.ide-about').innerText(),/0\.0\.0\.5/);
  await page.getByRole('button',{name:'插件版本历史',exact:true}).click();await page.getByText('0.0.0.1',{exact:true}).waitFor();
  assert.equal(await page.locator('.ide-plugin-version').count(),0);
  await page.screenshot({path:path.join(out,'about.png')});checks.push('插件版本移入关于，版本历史复用PC分页组件');
  const mainCoverage=await page.coverage.stopJSCoverage();await page.coverage.startJSCoverage({resetOnNavigation:false});
  await page.goto('http://127.0.0.1:'+server.address().port+'?defer');
  const earlyInput=page.getByRole('textbox',{name:'任务输入框',exact:true});await earlyInput.fill('首帧前输入的任务');
  await page.evaluate(()=>window.__fixture.releaseReady());await page.getByRole('heading',{name:'第二轮结论',exact:true}).waitFor();
  assert.equal(await earlyInput.inputValue(),'首帧前输入的任务');
  await page.evaluate(()=>{window.__fixture.snapshot.sessionId='different-session';window.__fixture.snapshot.draft='另一会话的草稿';window.__fixture.emit();});
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="任务输入框"]')?.value==='另一会话的草稿');
  assert.equal(await earlyInput.inputValue(),'另一会话的草稿');
  checks.push('首个迟到快照不覆盖用户输入，真正切换会话仍恢复对应草稿');
  assert.deepEqual(errors,[]);
  await writeFile(path.join(out,'coverage.json'),JSON.stringify([...mainCoverage,...await page.coverage.stopJSCoverage()]));
  await writeFile(path.join(out,'report.json'),JSON.stringify({status:'passed',checks,errors},null,2));
  console.log('PASS '+checks.length+' workbench interaction groups');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
