import './interaction-performance.browser';
import { createActivityStore } from '../api/agentActivity';
import type { Message, Session } from '../data/types';

const report={status:'running',checks:[] as string[],errors:[] as string[],scope:'真实Shell/Chat/执行详情，独立合成IPC，不调用真实模型或写项目'};
const frame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
const assert=(value:unknown,message:string)=>{if(!value)throw Error(message);};
const find=<T extends HTMLElement=HTMLElement>(selector:string)=>{const value=document.querySelector<T>(selector);if(!value)throw Error('缺少 '+selector);return value;};
const wait=async(predicate:()=>unknown,message:string)=>{const end=performance.now()+10000;while(!predicate()){if(performance.now()>end)throw Error(message);await new Promise(r=>setTimeout(r,25));}await frame();};
const patch=async(value:Partial<Session>)=>{window.__interaction.dispatch({type:'UPDATE_SESSION',payload:{id:'interaction-session-0',patch:value}});await frame();};
const click=async(selector:string)=>{find(selector).click();await frame();};
const checks=Array.from({length:75},(_,index)=>({status:index===0?'failed' as const:'passed' as const,command:`node scripts/check-${index}.mjs --test workspace/sample-file-${index}.ts`,cwd:'D:/fixture/interaction-project'}));
async function run(){
  await wait(()=>window.__interaction?.read().sessionId==='interaction-session-0','Shell未就绪');
  const store=createActivityStore(),handle=store.begin('outcome','D:/fixture/interaction-project');
  const call={name:'exec_command',arguments:{cmd:'node',args:['test.mjs']}};
  handle.toolStarted(call);handle.toolFinished(call,{success:false,result:{success:false,exit_code:1,stdout:'长检查输出\n'.repeat(150),stderr:'测试失败'}});
  handle.modelOutput('过程说明\n\n'+Array.from({length:60},(_,i)=>`- 已检查文件 ${i}`).join('\n'));handle.finish('attention','一项检查未通过');
  const user:Message={t:'user',id:'outcome-user',text:'完成检查，把结果和产物交给我。'};
  const result:Message={t:'agent',id:'outcome-result',runId:'outcome',text:'## 处理结果\n\n已生成结果文件；一项检查未通过。',
    verification:{status:'failed',command:'npm test',exitCode:1,checks},artifacts:[{id:'file',kind:'change',title:'result.csv',path:'result.csv',status:'ok'}]};
  await patch({status:'done',streamThinking:'',streamText:'',lastVerification:result.verification,messages:[user,{t:'activity',id:'outcome-activity',activity:store.get('outcome')},result]});
  await wait(()=>document.querySelector('.task-result-details'),'结果未显示');
  assert(!find<HTMLDetailsElement>('.task-result-details').open&&!document.querySelector('.verification-details'),'默认态挂载了长检查清单');
  assert(find('.task-result-warning').textContent?.includes('验证未通过'),'真实失败被隐藏');
  assert(!find('.review-verification').textContent?.includes('差异展示不代表')&&find('.review-verification').textContent?.includes('检查未通过'),'右侧未收敛为简短状态');
  report.checks.push('默认仅结果与失败提醒，长检查清单和技术边界按需查看');
  await click('.task-result-details > summary');await click('.verification-evidence details > summary');
  await wait(()=>document.querySelectorAll('.verification-details li').length===75,'完整检查记录丢失');
  const scroll=find('.chat-scroll'),details=find<HTMLDetailsElement>('.verification-evidence details');
  const footer=find<HTMLButtonElement>('.verification-evidence details > .disclosure-collapse');
  footer.scrollIntoView({block:'center'});await frame();
  assert(scroll.scrollTop>500,'没有复现长内容滚动');
  const rect=footer.getBoundingClientRect();assert(rect.top>=scroll.getBoundingClientRect().top&&rect.bottom<=scroll.getBoundingClientRect().bottom,'底部收起不可见');
  const summary=details.querySelector('summary')!;assert(getComputedStyle(summary).position==='sticky','顶部入口未随内容停靠');
  footer.click();await frame();assert(!details.open&&!document.querySelector('.verification-details'),'底部没有收起长检查记录');
  const anchor=summary.getBoundingClientRect(),viewport=scroll.getBoundingClientRect();assert(anchor.top>=viewport.top-1&&anchor.bottom<=viewport.bottom+1,'收起后展开入口不在视口');
  assert(document.activeElement===summary,'键盘焦点没有回到展开入口');
  report.checks.push('75项长记录可从底部收起，内容卸载、滚动定位和焦点恢复');
  await click('.task-result-details > .disclosure-collapse');assert(!find<HTMLDetailsElement>('.task-result-details').open,'外层执行详情无法独立收起');
  await click('.development-process-toggle');
  const processFooter=find<HTMLButtonElement>('.development-activity > .disclosure-collapse');
  processFooter.scrollIntoView({block:'center'});await frame();processFooter.click();await frame();
  assert(find('.development-process-toggle').getAttribute('aria-expanded')==='false','过程底部未收起');
  assert(find('.development-status-badges').textContent?.includes('失败'),'收起后失败状态丢失');
  report.checks.push('过程底部一键收起，真实失败保留');
  for(const theme of ['dark','light','minimal'] as const){
    window.__interaction.dispatch({type:'SET',payload:{themeMode:theme}});await frame();
    await click('.task-result-details > summary');
    assert(document.documentElement.scrollWidth<=innerWidth,'页面横向溢出 '+theme);
    await click('.task-result-details > .disclosure-collapse');
    report.checks.push(theme+'：结果/详情布局与底部收起，无横向溢出');
  }
  window.__interaction.dispatch({type:'SET',payload:{themeMode:'dark'}});await frame();
  scroll.scrollTop=scroll.scrollHeight;
}
run().then(()=>{report.status='passed';}).catch(error=>{report.status='failed';report.errors.push(String(error.stack||error));})
 .finally(()=>{(window as any).__outcomeFocusReport=report;});
