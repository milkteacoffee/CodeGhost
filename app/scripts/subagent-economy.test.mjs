import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
const disk=new Map();
globalThis.localStorage={ getItem:key=>disk.get(key)??null,setItem:(key,value)=>disk.set(key,String(value)),removeItem:key=>disk.delete(key) };
const keyRequests=[];
let nativeBodySent=false;
const searchPayload=()=>JSON.stringify({results:[{title:'公开资料',url:'https://source.example.com/article',snippet:'公开资料结论B。'}]});
const invoke=async(command,args)=>{
  if(command==='plugin:http|fetch'){
    assert.ok(args.clientConfig.url.startsWith('https://search.example.com/'));
    const headers=JSON.stringify(args.clientConfig.headers);
    assert.ok(!headers.includes('synthetic-parent-credential')&&!headers.includes('synthetic-worker-credential'));
    searchRequests++;return 41;
  }
  if(command==='plugin:http|fetch_send')return {status:200,statusText:'OK',url:'https://search.example.com/api',headers:[['content-type','application/json']],rid:42};
  if(command==='plugin:http|fetch_read_body'){
    if(nativeBodySent)return [1];nativeBodySent=true;return [...new TextEncoder().encode(searchPayload()),0];
  }
  if(command==='plugin:http|fetch_cancel_body'||command==='plugin:http|fetch_cancel')return null;
  if(command==='get_api_key'){keyRequests.push(args.providerId);assert.equal(args.providerId,'oneapi');return 'synthetic-worker-credential';}
  if(command==='read_file'){assert.equal(args.path,'guide.md');return {success:true,data:'本地资料第1页；完整输出引用fixture-output。'};}
  if(command==='read_tool_output'){assert.equal(args.id,'fixture-output');return {content:'本地资料第2页，结论A。',next_offset:null};}
  return null;
};
globalThis.window={__TAURI_INTERNALS__:{invoke},__TAURI__:{core:{invoke}},__CODEGHOST_TEST__:true,dispatchEvent:()=>true,addEventListener:()=>{},removeEventListener:()=>{}};
(await import('../src/__tests__/persistent-kv-fixture.ts')).installPersistentKvFixture();
const {saveModelRoutingConfig,getModelRoutingConfig,saveProviderOverride}=await import('../src/api/providerConfig.ts');
const {saveSearchConfig}=await import('../src/api/webSearch.ts');
const {runAgent}=await import('../src/api/agent.ts');
const {readUsageLedger}=await import('../src/api/usageLedger.ts');
const {createActivityStore}=await import('../src/api/agentActivity.ts');
const {restoreActivity}=await import('../src/api/activityPersistence.ts');
saveProviderOverride('deepseek',{baseUrl:'https://parent.example.com/v1',protocol:'openai',modelCapabilities:{'fixture-main':{tools:true,contextTokens:1_000_000,maxOutputTokens:65_536}}});
saveProviderOverride('oneapi',{baseUrl:'https://worker.example.com/v1',protocol:'openai',modelCapabilities:{'fixture-small':{tools:true,contextTokens:24_000,maxOutputTokens:4096}}});
saveModelRoutingConfig({...getModelRoutingConfig(),cheapModel:{providerId:'oneapi',model:'fixture-small'}});
saveSearchConfig({enabled:true,providerId:'custom',endpoint:'https://search.example.com/api',apiKey:'synthetic-search-credential'});
let parentRequests=0,childRequests=0,searchRequests=0;
const stages=new Map(),store=createActivityStore(),activity=store.begin('economy','D:/synthetic-economy');
function stream(content,calls=[]){return new Response(`data: ${JSON.stringify({choices:[{delta:{content,...(calls.length?{tool_calls:calls.map((call,index)=>({index,id:`c${index}`,type:'function',function:{name:call.name,arguments:JSON.stringify(call.arguments)}}))}:{})}}],usage:{prompt_tokens:7,completion_tokens:3}})}\n\ndata: [DONE]\n\n`,{status:200,headers:{'content-type':'text/event-stream'}});}
globalThis.fetch=async(url,init)=>{
  if(String(url).startsWith('https://search.example.com/')){
    searchRequests++;return new Response(JSON.stringify({results:[{title:'公开资料',url:'https://source.example.com/article',snippet:'公开资料结论B。'}]}),{status:200,headers:{'content-type':'application/json'}});
  }
  const body=JSON.parse(init.body),headers=new Headers(init.headers);
  const system=body.messages.find(message=>message.role==='system').content;
  assert.equal(system.split('ECONOMY_PROTECTED_RULE').length-1,1,'系统规则不得丢失或被重复拼接');
  if(system.includes('<subagent_execution_contract>')){
    childRequests++;
    assert.ok(String(url).startsWith('https://worker.example.com/'));
    assert.equal(headers.get('authorization'),'Bearer synthetic-worker-credential');
    assert.equal(body.model,'fixture-small');assert.equal(body.max_tokens??body.max_completion_tokens,4096);
    assert.ok(!JSON.stringify(body).includes('PRIVATE_PARENT_HISTORY'));
    const contract=JSON.parse(system.match(/<subagent_execution_contract>\s*([\s\S]*?)\s*<\/subagent_execution_contract>/)[1]);
    assert.equal(contract.reasoningLevel,'model-default');assert.equal(contract.maxIterations,4);
    const names=body.tools.map(tool=>tool.function.name);
    for(const name of ['web_search','read_tool_output'])assert.ok(names.includes(name));
    for(const name of ['exec_command','write_file','dispatch_subagents'])assert.ok(!names.includes(name));
    const local=body.messages.some(message=>message.role==='user'&&String(message.content).includes('TASK_LOCAL'));
    const key=local?'local':'web',stage=stages.get(key)??0;stages.set(key,stage+1);
    if(local&&stage===0)return stream('',[{name:'read_file',arguments:{path:'guide.md'}}]);
    if(local&&stage===1)return stream('',[{name:'read_tool_output',arguments:{id:'fixture-output',offset:0}}]);
    if(!local&&stage===0)return stream('',[{name:'web_search',arguments:{query:'合成公开资料',limit:1}}]);
    return stream(local?'结论A；来源：guide.md及fixture-output续页。':'结论B；来源：https://source.example.com/article；仅核对搜索摘要。');
  }
  parentRequests++;assert.ok(String(url).startsWith('https://parent.example.com/'));
  assert.equal(headers.get('authorization'),'Bearer synthetic-parent-credential');assert.equal(body.model,'fixture-main');
  if(parentRequests===1)return stream('',[{name:'dispatch_subagents',arguments:{tasks:[
    {id:'local',title:'本地文档整理',profile:'research',instruction:'TASK_LOCAL：阅读guide.md和其输出续页，给出简短结论与来源。'},
    {id:'web',title:'公开资料搜索',profile:'research',instruction:'TASK_WEB：搜索公开资料，回传标题、链接、结论和未确认项。'},
  ]}}]);
  const tool=body.messages.findLast(message=>message.role==='tool').content;
  assert.ok(tool.includes('Tool 1 succeeded (dispatch_subagents)'));
  assert.ok(tool.includes('fixture-small'));
  assert.ok(tool.includes('source.example.com/article'));
  return stream('两份资料已回收，来源与未确认项保留。');
};
const result=await runAgent('整理本地文档并搜索公开资料',{providerId:'deepseek',model:'fixture-main',apiKey:'synthetic-parent-credential',
  workspacePath:'D:/synthetic-economy',sessionId:'synthetic-economy',useSelectedModel:true,maxIterations:8,maxContextTokens:1_000_000,reasoningLevel:'超高',
  projectInstructions:'ECONOMY_PROTECTED_RULE：只读资料，不授予写权限。',
  history:[{role:'user',content:'PRIVATE_PARENT_HISTORY'}],onSubAgentUpdate:(batch,task)=>activity.subAgentUpdated(batch,task)});
assert.equal(parentRequests,2);assert.equal(childRequests,5);assert.equal(searchRequests,1);assert.ok(keyRequests.length>0);
assert.equal(result.usage.inputTokens,49);assert.equal(result.usage.outputTokens,21);assert.ok(!result.planIncomplete);
activity.finish('done','资料回收完成');
const restored=restoreActivity(store.get('economy'));
const entries=restored.entries.filter(entry=>entry.kind==='subagent');
assert.equal(entries.length,2);assert.ok(entries.every(entry=>entry.status==='completed'&&entry.subAgentModel==='oneapi · fixture-small'));
const ledger=readUsageLedger();
const workers=ledger.entries.filter(entry=>entry.purpose==='subagent');
assert.equal(workers.reduce((sum,entry)=>sum+entry.requests,0),5);
assert.ok(workers.every(entry=>entry.providerId==='oneapi'&&entry.model==='fixture-small'));
assert.equal(ledger.entries.reduce((sum,entry)=>sum+entry.requests,0),7,'父子用量不得重复记账');
assert.equal(ledger.entries.reduce((sum,entry)=>sum+entry.inputTokens,0),49);
const evidence='../.dgb-local/subagent-economy-20261125';await mkdir(evidence,{recursive:true});
await writeFile(evidence+'/economy-production.json',JSON.stringify({status:'passed',scope:'生产runAgent；模型/搜索HTTP与文件IPC为合成，禁止真实网络及个人凭据',
  parentRequests,childRequests,searchRequests,credentialIsolation:true,protectedRulesOnce:true,parentHistoryExcluded:true,
  actualModels:entries.map(entry=>entry.subAgentModel),ledgerRequests:7,ledgerInputTokens:49},null,2));
console.log('PASS 主模型锁定→跨供应商经济子模型→搜索/文档续读→来源回灌→实际模型持久化→用量只记一次；均为离线夹具');
