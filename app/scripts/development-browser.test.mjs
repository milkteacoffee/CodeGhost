import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置独立浏览器 CLI 与 Chromium 路径');
const session = `codeghost-development-test-${process.pid}`;
const base = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420';
assert.equal(new URL(base).hostname, '127.0.0.1');
const evidence = fileURLToPath(new URL('../../.dgb-local/development', import.meta.url));
mkdirSync(evidence, { recursive: true });
function browser(...args) {
  if (args[0] === '--executable-path') {
    const log = path.join(evidence, 'browser-launch.log');
    const descriptor = openSync(log, 'w');
    try {
      const result = spawnSync(cli, ['--session', session, ...args], { timeout: 25000, windowsHide: true, stdio: ['ignore', descriptor, descriptor] });
      if (result.error || result.status !== 0) throw new Error(`启动浏览器：${result.error?.message || readFileSync(log, 'utf8')}`);
      return readFileSync(log, 'utf8');
    } finally { closeSync(descriptor); }
  }
  const result = spawnSync(cli, ['--session', session, ...args], { encoding: 'utf8', windowsHide: true, timeout: 25000 });
  if (result.status !== 0) throw new Error(`${args[0]}: ${result.error?.message || result.stderr || result.stdout}`);
  return result.stdout;
}
const evaluate = body => browser('eval', `(async()=>{const check=(condition,message)=>{if(!condition)throw Error(message)};${body};return 'passed'})()`);
function viewport(width, height) {
  try { browser('set', 'viewport', String(width), String(height)); }
  catch (error) { if (!String(error).includes('EOF while parsing')) throw error; }
  evaluate(`check(innerWidth===${width}&&innerHeight===${height},'独立核实视口尺寸')`);
}

try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', base);
  browser('wait', '.chat');
  browser('set', 'media', 'dark', 'no-preference');
  viewport(1440, 1000);
  // 独立浏览器内挂载真实 Chat/Sidebar/Companion 与真实会话 reducer，事件为明确的模拟输入。
  // 不注入正式应用、不调用 Provider、不执行原生工具。
  evaluate(`
    const chatSource=await (await fetch('/src/components/Chat.tsx')).text();
    const mainSource=await (await fetch('/src/main.tsx')).text();
    const dependency=(source,part)=>[...source.matchAll(/from "([^"]+)"/g)].map(match=>match[1]).find(url=>url.includes(part));
    const React=(await import(dependency(chatSource,'/react.js'))).default;
    const {createRoot}=(await import(dependency(mainSource,'/react-dom_client.js'))).default;
    const {AppProvider,useAppDispatch,useAppState}=await import(dependency(chatSource,'/store/store.tsx'));
    const {Chat}=await import('/src/components/Chat.tsx');
    const {Sidebar}=await import('/src/components/Sidebar.tsx');
    const {CodingCompanion}=await import('/src/components/CodingCompanion.tsx');
    const {IconSprite}=await import('/src/components/Icons.tsx');
    window.events=await import(dependency(chatSource,'/api/agentActivity.ts'));
    window.fixture={id:'development-fixture',title:'开发过程浏览器验证',model:'fixture',time:'12:00',status:'done',badge:['done','已结束'],meta:'模拟事件',chips:[],files:[],messages:Array.from({length:16},(_,i)=>({t:i%2?'text':'user',text:'历史记录 '+i+'\\n'+('用于验证查看较早消息时不会被新输出拉走。\\n').repeat(3)}))};
    localStorage.setItem('codeghost.sessions',JSON.stringify({work:[window.fixture]}));
    document.getElementById('root').remove();
    const host=document.createElement('div');host.id='root';document.body.append(host);
    function Bridge(){window.dispatch=useAppDispatch();const state=useAppState();window.fixtureState=state;return React.createElement('div',{id:'app'},React.createElement(IconSprite),React.createElement('div',{className:'body'},React.createElement(Sidebar),React.createElement(Chat),React.createElement('div',{className:'review-column',style:{width:310,flex:'none',justifyContent:'end'}},React.createElement(CodingCompanion,{sessionKey:state.mode+':'+state.sessionId}))))}
    createRoot(host).render(React.createElement(AppProvider,null,React.createElement(Bridge)));
  `);
  browser('wait', '.chat-message-list');
  browser('click', '[aria-label="重命名当前会话"]');
  browser('fill', '[aria-label="新的会话名称"]', '连续开发体验验收');
  browser('press', 'Enter');
  evaluate(`check(document.querySelector('.chat-title').textContent.includes('连续开发体验验收'),'点击标题可保存新名称');check(document.querySelector('.sidebar').textContent.includes('连续开发体验验收'),'标题同步侧栏');`);
  browser('click', '[aria-label="重命名当前会话"]');
  browser('fill', '[aria-label="新的会话名称"]', '   ');
  browser('press', 'Enter');
  evaluate(`check(document.querySelector('.chat-title-editor input').getAttribute('aria-invalid')==='true','空白名称拒绝保存');`);
  browser('fill', '[aria-label="新的会话名称"]', '不保存的名字');
  evaluate(`document.querySelector('.chat-title-editor input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:true}));check(document.querySelector('.chat-title-editor'),'中文组词期间不能提交');`);
  browser('press', 'Escape');
  evaluate(`check(document.querySelector('.chat-title').textContent.includes('连续开发体验验收'),'Escape保留原标题');`);
  evaluate(`let first=true;window.trace=events.agentActivities.begin('work:development-fixture','D:/fixture',activity=>{dispatch(first?{type:'APPEND_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,message:{t:'activity',activity}}}:{type:'UPDATE_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,index:fixture.messages.length,patch:{activity}}});first=false});`);
  browser('wait', '.development-activity');
  browser('snapshot', '-i');
  evaluate(`
    trace.subAgentUpdated('batch-one',{id:'review',title:'审查模块',status:'pending'});
    trace.subAgentUpdated('batch-one',{id:'review',title:'审查模块',status:'running'});
    trace.subAgentUpdated('batch-two',{id:'review',title:'依赖定位',status:'pending'});
  `);
  browser('wait', '.development-timeline [data-kind="subagent"][data-status="running"]');
  evaluate(`check(document.querySelector('[aria-label="子任务执行概况"]').textContent.includes('2 项'),'相同任务ID跨批次独立显示');check(document.querySelector('.development-timeline [data-kind="subagent"][data-status="pending"]').textContent.includes('排队中'),'待执行真实状态');trace.subAgentUpdated('batch-one',{id:'review',title:'审查模块',status:'completed'});trace.subAgentUpdated('batch-two',{id:'review',title:'依赖定位',status:'blocked'});`);
  browser('wait', '.development-timeline [data-kind="subagent"][data-status="blocked"]');
  evaluate(`check(document.querySelector('.development-timeline [data-kind="subagent"][data-status="completed"]').textContent.includes('已回收'),'完成只表示回收而非独立验收');check(document.querySelector('.development-timeline [data-kind="subagent"][data-status="blocked"]').textContent.includes('依赖任务未成功'),'展示阻断原因');`);
  browser('screenshot', path.join(evidence, 'subagents-live.png'));
  evaluate(`dispatch({type:'SET_SESSION_STREAM_THINKING',payload:{mode:'work',id:fixture.id,streamThinking:'先检查当前需求'}});dispatch({type:'SET_SESSION_STREAM',payload:{mode:'work',id:fixture.id,streamText:'正在处理代码'}});`);
  browser('wait', '.assistant-turn .streaming');
  evaluate(`const turn=document.querySelector('.development-activity').closest('.assistant-turn');check(turn.querySelector('.reasoning-panel')&&turn.querySelector('.streaming'),'实时分析、开发过程和输出在同一回复');check(!document.querySelector('.chat-message-list > .development-activity'),'不再单独绘制过程回复');dispatch({type:'SET_SESSION_STREAM_THINKING',payload:{mode:'work',id:fixture.id,streamThinking:''}});dispatch({type:'SET_SESSION_STREAM',payload:{mode:'work',id:fixture.id,streamText:''}});`);
  evaluate(`window.edit={name:'replace_text',arguments:{path:'src/'+('very-long-directory/').repeat(10)+'feature.ts',content:'never display source'}};trace.toolStarted(edit);`);
  browser('wait', '.development-activity [data-status="running"][data-kind="tool"]');
  evaluate(`check(document.querySelector('.coding-companion').dataset.phase==='coding','精灵与过程状态一致');check(document.querySelector('.development-current-file').textContent.endsWith('feature.ts'),'真实路径展示');const row=document.querySelector('.development-timeline li[data-kind="tool"]');const marker=row.querySelector('.development-marker');marker.scrollIntoView({block:'center'});const samples=[];for(const delay of [0,100,160,240]){await new Promise(r=>setTimeout(r,delay));samples.push(getComputedStyle(marker).transform)}check(new Set(samples).size>1,'操作有真实动画：'+JSON.stringify({samples,hidden:document.hidden,visible:marker.closest('section').dataset.visible,animation:getComputedStyle(marker).animationName,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches}));check(!row.textContent.includes('never display'),'不复制源码');`);
  browser('screenshot', path.join(evidence, 'live-coding.png'));
  evaluate(`document.querySelector('.chat-scroll').scrollTop=0;`);
  browser('wait', '[aria-label="回到最新消息"]');
  evaluate(`trace.toolFinished(edit,{success:true});trace.publish({phase:'thinking',detail:'模型正在返回思考摘要'});await new Promise(r=>setTimeout(r,150));check(document.querySelector('.chat-scroll').scrollTop<5,'查看历史时不强制追底');`);
  browser('click', '[aria-label="回到最新消息"]');
  evaluate(`const el=document.querySelector('.chat-scroll');check(el.scrollHeight-el.clientHeight-el.scrollTop<5,'可回到最新');window.command={name:'exec_command',arguments:{cmd:'node',args:['--test']}};trace.toolStarted(command,true);`);
  browser('wait', '.development-activity[data-phase="verifying"]');
  evaluate(`trace.toolFinished(command,{success:false,result:{exit_code:1}});trace.toolFinished({name:'delete_file',arguments:{path:'do-not-delete.ts'}},{success:false});trace.finish('attention','验证失败，需要继续处理');`);
  browser('wait', '.development-timeline [data-status="blocked"]');
  evaluate(`const panel=document.querySelector('.development-activity');check(panel.textContent.includes('退出码 1'),'失败有退出码');check(panel.textContent.includes('未执行'),'拒绝不冒充执行');check(panel.textContent.includes('1 次失败'),'保留失败统计');`);
  browser('screenshot', path.join(evidence, 'failed-and-blocked.png'));
  browser('click', '[aria-label="收起开发过程"]');
  evaluate(`check(!document.querySelector('.development-timeline'),'折叠后不挂载时间线');`);
  browser('click', '[aria-label="展开开发过程"]');
  viewport(1024, 640);
  evaluate(`const panel=document.querySelector('.development-activity');check(panel.scrollWidth<=panel.clientWidth+1,'长路径小窗口不横向溢出');check(document.documentElement.scrollWidth<=innerWidth,'页面不横向溢出');`);
  browser('set', 'media', 'dark', 'reduced-motion');
  evaluate(`let first=true;window.secondTrace=events.agentActivities.begin('work:development-fixture','D:/fixture',activity=>{dispatch(first?{type:'APPEND_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,message:{t:'activity',activity}}}:{type:'UPDATE_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,index:fixture.messages.length+1,patch:{activity}}});first=false});secondTrace.toolStarted(edit);`);
  browser('wait', '.development-activity[data-live="true"]');
  evaluate(`check(getComputedStyle(document.querySelector('.development-activity[data-live="true"] .development-marker')).animationName==='none','遵循减少动态效果');`);
  browser('screenshot', path.join(evidence, 'compact-view.png'));
  evaluate(`secondTrace.finish('done','本轮操作完成');dispatch({type:'APPEND_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,message:{t:'text',text:'已经完成本轮操作。',thinking:'保留可展示的思考摘要',usage:{inputTokens:18281,outputTokens:569},durationMs:107000}}});`);
  browser('wait', '.response-metrics');
  evaluate(`const reply=[...document.querySelectorAll('.assistant-turn')].at(-1);check(reply.querySelector('.development-activity')&&reply.querySelector('.assistant-response'),'完成输出留在原回复');check(reply.textContent.includes('18.28K')&&reply.textContent.includes('569')&&reply.textContent.includes('1 分 47 秒'),'用量和耗时自动选择单位');`);
  browser('screenshot', path.join(evidence, 'unified-response.png'));
  evaluate(`
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedText=text}}});
    const last=[...document.querySelectorAll('.assistant-response')].at(-1);
    const action=label=>last.querySelector('button[aria-label="'+({'复制':'复制正文','引用':'引用消息'}[label])+'"]');
    check(action('复制')&&action('引用'),'真实结论具有复制与引用操作');
    action('复制').click();await new Promise(r=>setTimeout(r,40));
    check(window.copiedText==='已经完成本轮操作。','复制保留原始正文，不混入摘要或计量');
    const count=document.querySelectorAll('.msg-user').length;action('引用').click();await new Promise(r=>setTimeout(r,40));
    check(document.querySelector('.composer').textContent.includes('已经完成本轮操作。'),'引用进入草稿预览');
    check(document.querySelectorAll('.msg-user').length===count,'引用不会自动发送');
    document.querySelector('button[aria-label="移除引用"]').click();await new Promise(r=>setTimeout(r,40));
    const textarea=document.querySelector('.composer textarea');const setValue=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
    setValue.call(textarea,'原有草稿');textarea.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,40));
    document.querySelector('.msg-user button[aria-label="编辑并重发"]').click();await new Promise(r=>setTimeout(r,40));
    check(textarea.value.includes('历史记录 0'),'编辑载入原消息');
    check(document.querySelectorAll('.msg-user').length===count,'编辑保留原历史');
    textarea.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,40));
    check(document.querySelectorAll('.msg-user').length===count,'输入法组词回车不发送');
    [...document.querySelectorAll('button')].find(button=>button.textContent==='取消编辑').click();await new Promise(r=>setTimeout(r,40));
    check(textarea.value==='原有草稿','取消编辑恢复先前草稿');
    const time=document.querySelector('.chat-title').parentElement.textContent;
    check(/\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}/.test(time),'标题下显示真实日期');
    navigator.clipboard.writeText=async()=>{throw Error('permission denied')};action('复制').click();await new Promise(r=>setTimeout(r,40));
    check(String(window.fixtureState.toast).includes('复制失败'),'剪贴板失败有提示');
  `);
  evaluate(`let first=true;window.thirdTrace=events.agentActivities.begin('work:development-fixture','D:/fixture',activity=>{dispatch(first?{type:'APPEND_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,message:{t:'activity',activity}}}:{type:'UPDATE_SESSION_MESSAGE',payload:{mode:'work',id:fixture.id,index:fixture.messages.length+3,patch:{activity}}});first=false});thirdTrace.toolStarted(edit);`);
  evaluate(`thirdTrace.subAgentUpdated('restart-batch',{id:'unfinished',title:'未完成子任务',status:'pending'});`);
  // 原生 reload 会加载真实 App，由本地会话恢复逻辑收束未完成轮次。
  browser('reload');
  browser('wait', '.development-activity');
  evaluate(`check(document.querySelector('.chat-title').textContent.includes('连续开发体验验收'),'改名重启后保留');`);
  evaluate(`const panels=[...document.querySelectorAll('.development-activity')];check(panels.every(panel=>panel.dataset.live==='false'),'重启后不假装任务运行');check(panels.at(-1).textContent.includes('上次运行已中断'),'保留中断说明');check(panels[0].textContent.includes('1 次失败'),'已结束轮次证据保留');const scroll=document.querySelector('.chat-scroll');await new Promise(r=>setTimeout(r,200));check(scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<8,'再次打开定位最新历史');`);
  evaluate(`const child=[...document.querySelectorAll('[data-kind="subagent"]')].find(row=>row.textContent.includes('未完成子任务'));check(child&&child.dataset.status==='interrupted','重启后排队子任务保持中断，不自动重放');`);
  browser('screenshot', path.join(evidence, 'recovered.png'));
  browser('click', '[aria-label="新建对话"]');
  evaluate(`check(!document.querySelector('.development-activity'),'新会话不显示旧活动');check(document.querySelector('.coding-companion').dataset.phase==='idle','精灵也切换会话');`);
  console.log('开发过程真实浏览器交互通过：同步、动画、滚动、失败/拒绝、折叠、窄窗、恢复、会话隔离。事件为模拟输入，非真实 Provider 证据。');
} finally { try { browser('close'); } catch (error) { console.error('关闭独立浏览器失败', error.message); process.exitCode=1; } }
