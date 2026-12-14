import './interaction-performance.browser';
import { createActivityStore } from '../api/agentActivity';
import { restoreActivity } from '../api/activityPersistence';
import type { Message, Session } from '../data/types';

const report = {status:'running',checks:[] as string[],errors:[] as string[],scope:'真实Shell/Chat/DevelopmentActivity，独立合成IPC，无模型或Git写入'};
const frame = () => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
const assert = (v:unknown,m:string) => {if(!v)throw Error(m);};
const wait = async(p:()=>unknown,m:string) => {const end=performance.now()+10000;while(!p()){if(performance.now()>end)throw Error(m);await new Promise(r=>setTimeout(r,25));}await frame();};
const find = <T extends HTMLElement=HTMLElement>(s:string) => {const el=document.querySelector<T>(s);if(!el)throw Error('缺少 '+s);return el;};
const patch = async(value:Partial<Session>) => {window.__interaction.dispatch({type:'UPDATE_SESSION',payload:{id:'interaction-session-0',patch:value}});await frame();};
const thought='<thinking>**核对依据**\n\n- 保留 `src/request.ts`\n\n```xml\n<thinking>代码示例</thinking>\n```\n</thinking>';
const result='<thinking>**检查摘要**\n\n- 原断言保持</thinking>## 提交结果\n\n已核对 `git status`。\n\n    <thinking>缩进代码示例</thinking>\n\n- 一项通过\n- 一项未验证';
const leaked='<name="content" string="true">it.each(Array.from({ length: 4 }, (_, index) => ({ index })))(\'WEBP 第$index字节高位\', () => {});</name><name="path" string="true">frontend/electron/provider-image-chat-signature.test.ts</name>';
const tool='<｜DSML｜invoke name="write_file"><｜DSML｜parameter name="content" string="true">const marker = "<thinking>源码示例</thinking>";\n![x](https://example.invalid/no-request)</｜DSML｜parameter></｜DSML｜invoke>';
async function run(){
  await wait(()=>window.__interaction?.read().sessionId==='interaction-session-0','Shell未就绪');
  const user:Message={t:'user',id:'thinking-user',text:'修复模型标签，保留代码示例。'};
  const store=createActivityStore();const handle=store.begin('thinking','D:/fixture/interaction-project');
  const call={name:'read_file',arguments:{path:'src/request.ts'}};
  handle.toolStarted(call);handle.toolFinished(call,{success:false,result:{success:false,error:'合成读取失败'}});
  handle.modelOutput('<thinking> </thinking>**提交前核对**\n\n保留 `src/request.ts`。</thinking>提交成功：\n\n- 保留原文件\n- 等待确认');
  handle.modelOutput('<think>检查权限</think>下一步：\n\n使用 `git status`。');
  handle.modelOutput('<thinking> </thinking>');
  handle.modelOutput(leaked);
  const activity=():Message=>({t:'activity',id:'thinking-activity',activity:store.get('thinking')});
  await patch({status:'run',messages:[user,activity()],streamThinking:thought,streamText:''});
  await wait(()=>document.querySelectorAll('.development-commentary').length===3,'有效进展或空包装过滤错误');
  const rows=[...document.querySelectorAll<HTMLElement>('.development-commentary')];
  assert(rows[0].querySelector('ul')&&rows[0].querySelector('.reasoning-panel'),'进展Markdown与思考未分开');
  assert(rows.every(el=>!el.textContent?.includes('<thinking>')&&!el.textContent?.includes('</think')),'正文泄漏标签');
  assert(!document.querySelector('.reasoning-content'),'思考没有默认折叠');
  rows[0].querySelector<HTMLElement>('summary')?.click();await frame();
  assert(rows[2].querySelectorAll('.model-tool-block').length===1&&!rows[2].textContent?.includes('name=')&&!rows[2].textContent?.includes('WEBP'),'执行进展参数泄漏或同组参数未归并');
  assert(rows[0].querySelector('strong')?.textContent==='提交前核对','重复关闭标签未归入思考');
  rows[0].querySelector<HTMLElement>('summary')?.click();await frame();
  for(const text of ['<thi','<thinking>仅流式摘要','<thinking>仅流式摘要</think','<thinking>仅流式摘要</thinking>正文\n\n- `git status`']){
    await patch({streamText:text});const stream=find('.streaming');
    assert(!stream.textContent?.includes('<thi')&&!stream.textContent?.includes('</think')&&!stream.textContent?.includes('仅流式摘要'),'流式分片泄漏');
  }
  assert(find('.streaming').querySelector('ul'),'流式正文列表未渲染');
  report.checks.push('两种标签/空包装/重复闭合与任意流式分片，执行进展分离且默认折叠');
  for(const text of ['<na','<name="pa','<name="path" string="true">a.ts','<｜DSM','<｜DSML｜invoke name="write_file">',leaked,tool]){
    await patch({streamText:text});const stream=find('.streaming');
    assert(!stream.textContent?.includes('<')&&!stream.textContent?.includes('WEBP')&&!stream.textContent?.includes('a.ts'),'工具分片或源码闪出');
  }
  assert(find('.streaming .model-tool-state').textContent==='未执行','正文包装误标为执行');
  const native=find<HTMLDetailsElement>('.development-activity > details.reasoning-panel');
  native.querySelector<HTMLElement>('summary')?.click();await frame();
  for(const text of ['<thi','<na','<name="pa','<｜DSM',tool.slice(0,60)]){
    await patch({streamThinking:text});
    const body=document.querySelector('.development-activity > details.reasoning-panel .reasoning-content');
    assert(!body?.textContent?.includes('<')&&!body?.textContent?.includes('name='),'展开中的原生思考字段半标签泄漏');
  }
  await patch({streamThinking:thought});
  report.checks.push('参数/DSML流式半标签和源码默认收拢，执行进展不露底层字段');
  handle.finish('attention','合成读取失败');
  const historical=activity();historical.activity=restoreActivity(JSON.parse(JSON.stringify(historical.activity)));
  const rawResult=JSON.parse(JSON.stringify({t:'agent',id:'thinking-result',text:result+'\n\n'+tool,thinking:thought+'\n'+leaked,
    verification:{status:'failed',command:'npm test',exitCode:1}})) as Message;
  await patch({status:'done',streamThinking:'',streamText:'',messages:[user,historical,rawResult]});
  find('.development-process-toggle').click();await frame();
  assert(document.querySelectorAll('.development-commentary').length===3,'历史恢复丢失进展');
  assert(rows[0].textContent?.includes('提交成功')||find('.development-commentary ul'),'历史Markdown丢失');
  for(const theme of ['dark','light','minimal'] as const){
    window.__interaction.dispatch({type:'SET',payload:{themeMode:theme}});await frame();
    const panel=find<HTMLDetailsElement>('.reasoning-panel');if(!panel.open){panel.querySelector<HTMLElement>('summary')?.click();await frame();}
    assert(find('.reasoning-content strong').textContent==='核对依据','原生摘要标签未清理或Markdown未渲染');
    assert(find('.reasoning-content pre').textContent?.includes('<thinking>代码示例</thinking>'),'代码标签示例被删除');
    assert(getComputedStyle(panel).borderLeftWidth==='2px','思考指示线缺失');
    const markdown=find('.assistant-conclusion .response-markdown');
    assert(markdown.querySelector('h2')&&markdown.querySelector('ul')&&markdown.querySelector('code'),'历史正文Markdown未渲染');
    assert(markdown.querySelector('pre')?.textContent?.includes('<thinking>缩进代码示例</thinking>'),'缩进代码被误吞成思考');
    const block=find<HTMLDetailsElement>('.assistant-conclusion .model-tool-block');
    assert(!block.open&&!block.querySelector('.model-tool-body'),'历史工具正文未默认收拢');
    block.querySelector<HTMLElement>('summary')?.click();await frame();
    assert(block.querySelector('pre')?.textContent?.includes('const marker = "<thinking>源码示例</thinking>";'),'源码参数未按代码原样显示');
    assert(!block.querySelector('img,script,a')&&!block.textContent?.includes('DSML'),'包装未清理或参数被当Markdown执行');
    block.querySelector<HTMLElement>('summary')?.click();await frame();
    assert(find('.development-failure').textContent?.includes('失败'),'原失败记录被展示修复覆盖');
    assert(!document.querySelector('img[src*="example.invalid"],script[data-model]'),'模型内容触发外部请求');
    assert(document.documentElement.scrollWidth<=innerWidth,'页面横向溢出');
    for(const el of document.querySelectorAll<HTMLElement>('.development-commentary-content,.reasoning-panel,.response-markdown'))assert(el.scrollWidth<=el.clientWidth+1,'内容溢出 '+theme);
    report.checks.push(theme+'：原生摘要、正文标题/列表/代码、旧记录恢复、代码示例与宽度检查');
    report.checks.push(theme+'：正文/思考/进展工具参数折叠、可展开原代码、失败状态保留且不请求远程图片');
  }
  window.__interaction.dispatch({type:'SET',payload:{themeMode:'dark'}});await frame();
  find('.chat-scroll').scrollTop=0;
}
run().then(()=>{report.status='passed';}).catch(e=>{report.status='failed';report.errors.push(String(e.stack||e));})
  .finally(()=>{(window as any).__thinkingTagsReport=report;});
