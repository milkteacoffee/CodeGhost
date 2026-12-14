import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-economy-route-'));
fs.writeFileSync(path.join(root,'source.txt'),'actual fixture file for read-only selection');
installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const config=await import('../src/api/providerConfig.ts');
const {selectReadOnlyModel}=await import('../src/api/taskRouting.ts');
const {runAgent}=await import('../src/api/agent.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const {executeHeadless}=await import('../src/api/headless.ts');
const {saveAgentSettings,getAgentSettings}=await import('../src/api/agentSettings.ts');
const {persistentStorage}=await import('../src/api/persistentKv.ts');
const fallback={providerId:'qwen',model:'fixture-primary'},cheap={providerId:'deepseek',model:'fixture-economy'};
const needs={tools:true,vision:false,audio:false,estimatedTokens:2000};
const base={strategy:'standard',failoverEnabled:false,providerOrder:[],modelOrder:{},readOnlyEconomyEnabled:true,cheapModel:cheap};
const capabilities={tools:true,vision:true,contextTokens:200000};
function setup(){
  config.saveProviderOverride('qwen',{enabled:true,models:['fixture-primary','fixture-local'],modelCapabilities:{'fixture-local':capabilities,'fixture-primary':capabilities}});
  config.saveProviderOverride('deepseek',{enabled:true,models:['fixture-economy'],modelCapabilities:{'fixture-economy':capabilities}});
  config.saveModelRoutingConfig(base);
  saveAgentSettings({...getAgentSettings(),hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,fileReadCacheEnabled:false,readOnlyOutputReuseEnabled:false});
}
const choose=patch=>selectReadOnlyModel({fallback,allowedTools:['read_file'],needs,...patch},config.getModelRoutingConfig());
setup();
test('旧配置缺开关、错误值和关闭时保留原模型，保存后true/false严格持久化',()=>{
  for(const value of [undefined,false,'true',1]){
    persistentStorage.setItem('codeghost.model-routing.v1',JSON.stringify({...base,readOnlyEconomyEnabled:value}));
    assert.equal(config.getModelRoutingConfig().readOnlyEconomyEnabled,false);assert.equal(choose().tier,'selected');
  }
  config.saveModelRoutingConfig(base);assert.equal(config.getModelRoutingConfig().readOnlyEconomyEnabled,true);
  config.saveModelRoutingConfig({...base,readOnlyEconomyEnabled:false});assert.equal(choose().tier,'selected');setup();
});
test('只有明确已知全只读工具范围选择配置经济模型，原参数不修改',()=>{
  setup();const input={fallback,allowedTools:['read_file','git_status','list_dir'],needs};const original=structuredClone(input);
  const decision=selectReadOnlyModel(input,config.getModelRoutingConfig());assert.deepEqual(decision.target,cheap);assert.equal(decision.tier,'cheap');assert.deepEqual(input,original);
  for(const allowedTools of [undefined,[],['write_file'],['read_file','write_file'],['constructor'],['mcp_call_tool'],['dispatch_subagents'],['rename_symbol']])assert.equal(choose({allowedTools}).tier,'selected');
});
test('手动锁定/计划/子任务/既有架构执行策略保留原分工，不依据任务关键词降级',()=>{
  setup();for(const patch of [{useSelectedModel:true},{mode:'plan'},{isSubAgent:true}])assert.equal(choose(patch).tier,'selected');
  config.saveModelRoutingConfig({...base,strategy:'architect-executor'});assert.equal(choose().tier,'selected');setup();
});
test('未配置目标、未知供应商/模型、停用或目标与原模型相同均回退',()=>{
  for(const target of [undefined,{providerId:'missing',model:'x'},{...cheap,model:'unknown'},fallback]){
    setup();config.saveModelRoutingConfig({...base,cheapModel:target});assert.equal(choose().tier,'selected');
  }
  setup();config.saveProviderOverride('deepseek',{enabled:false});assert.equal(choose().tier,'selected');setup();
});
test('工具/上下文未知或不够、明确图片不支持、音频协议未接入均保留原模型',()=>{
  for(const cap of [{},{tools:false,contextTokens:200000},{tools:true},{tools:true,contextTokens:1000},{tools:true,contextTokens:200000,vision:false}]){
    setup();config.saveProviderOverride('deepseek',{modelCapabilities:{'fixture-economy':cap}});
    const decision=choose({needs:cap.vision===false?{...needs,vision:true}:needs});assert.equal(decision.tier,'selected');
  }
  setup();assert.equal(choose({needs:{...needs,estimatedTokens:NaN}}).tier,'selected');
  assert.equal(choose({needs:{...needs,audio:true}}).tier,'selected');
  assert.equal(choose({needs:{...needs,vision:true}}).tier,'cheap');setup();
});
let requests=[],keyReads=[],tools=[],keyMode='ok',fetchMode='normal',controller;
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(command,args)=>{
  if(command==='get_api_key'){
    keyReads.push(args.providerId);
    if(keyMode==='cancel'){controller.abort();return 'fixture-cheap-key';}
    if(keyMode==='error')throw new Error('explicit credential-service fixture');
    return keyMode==='missing'?'':`fixture-key-${args.providerId}`;
  }
  if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
  if(command==='read_file')tools.push(command);
  return original(command,args);
},new Map());
window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body);requests.push({url:String(url),body,authorization:new Headers(init.headers).get('authorization')});
  if(fetchMode==='abort'){controller.abort();throw controller.signal.reason;}
  if(fetchMode==='failover'&&body.model===cheap.model)return new Response('unavailable',{status:503});
  if(fetchMode==='failure')return new Response('explicit model failure',{status:400});
  if(fetchMode==='partial'){
    const partial='data: '+JSON.stringify({choices:[{delta:{content:'Observed partial output'}}]})+'\n\n';
    return new Response(new ReadableStream({start(stream){stream.enqueue(new TextEncoder().encode(partial));},pull(stream){stream.error(new Error('explicit stream failure'));}}),{headers:{'content-type':'text/event-stream'}});
  }
  const delta=fetchMode==='read'&&requests.length===1?{tool_calls:[{index:0,id:'read-1',type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'source.txt'})}}]}:
    fetchMode==='write'&&requests.length===1?{tool_calls:[{index:0,id:'write-1',type:'function',function:{name:'write_file',arguments:JSON.stringify({path:'forbidden.txt',content:'cannot write'})}}]}:{content:'Read-only fixture task completed'};
  return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:2,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
function reset(){setup();config.resetProviderFailure('qwen');config.resetProviderFailure('deepseek');requests=[];keyReads=[];tools=[];keyMode='ok';fetchMode='normal';controller=new AbortController();}
const options=patch=>({providerId:fallback.providerId,model:fallback.model,apiKey:'primary-fixture-key',workspacePath:root,mode:'fullauto',allowedTools:['read_file'],maxIterations:3,maxContextTokens:200000,autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,...patch});
test('实际Agent只读运行选择经济模型与它自己的凭据，用量/实际返回和路由事件一致',async()=>{
  reset();fetchMode='read';const events=[];const result=await runAgent('只读取本机文件',options({onModelRoute:e=>events.push(e)}));
  assert.equal(requests.length,2);assert.equal(tools.length,1);assert.ok(requests.every(r=>r.body.model===cheap.model&&r.authorization==='Bearer fixture-key-deepseek'));
  assert.ok(requests.every(r=>r.body.tools.every(t=>t.function.name==='read_file')));assert.ok(requests[1].body.messages.some(m=>String(m.content).includes('actual fixture file')));
  assert.equal(result.model,cheap.model);assert.equal(result.providerId,cheap.providerId);assert.equal(result.mutated,false);
  assert.deepEqual(events.map(e=>[e.tier,e.status]),[['cheap','started'],['cheap','completed']]);assert.match(events[0].reason,/明确只读/);
  assert.ok(result.usageByRoute.every(r=>r.providerId===cheap.providerId&&r.model===cheap.model));
  console.log('EVIDENCE economy actual shared Agent/Node file:1 real read,2 SSE-fixture model requests,configured economy target,credential isolated,read-only tool set unchanged; no actual billing claim');
});
test('同供应商经济模型用正确同站凭据，手动锁定与含写工具不会请求经济模型',async()=>{
  reset();config.saveModelRoutingConfig({...base,cheapModel:{providerId:'qwen',model:'fixture-local'}});const local=await runAgent('读取',options());
  assert.equal(local.switched,true);assert.equal(requests[0].body.model,'fixture-local');assert.equal(requests[0].authorization,'Bearer primary-fixture-key');assert.equal(keyReads.length,0);
  for(const patch of [{useSelectedModel:true},{allowedTools:['read_file','write_file']},{allowedTools:undefined}]){
    reset();await runAgent('只读关键词不能替代工具范围',options(patch));assert.equal(requests[0].body.model,fallback.model);assert.ok(!keyReads.includes('deepseek'));
  }
});
test('缺少或不可读经济凭据先回原模型并说明，不向错误接入点发送任务',async()=>{
  for(const mode of ['missing','error']){reset();keyMode=mode;const events=[];await runAgent('读取',options({onModelRoute:e=>events.push(e)}));
    assert.equal(requests.length,1);assert.equal(requests[0].body.model,fallback.model);assert.equal(requests[0].authorization,'Bearer primary-fixture-key');
    assert.equal(events[0].tier,'selected');assert.match(events[0].reason,/凭据/);
  }
});
test('经济模型返回写调用仍被原白名单拒绝，不增加写授权',async()=>{
  reset();fetchMode='write';const observed=[];const result=await runAgent('读取',options({onToolCall:(call,result)=>observed.push(result)}));
  assert.equal(fs.existsSync(path.join(root,'forbidden.txt')),false);assert.equal(result.mutated,false);assert.ok(observed.some(r=>!r.success));
  assert.ok(requests.every(r=>r.body.tools.every(t=>t.function.name==='read_file')));
});
test('模型失败或部分输出错误不自动切回原模型重放工具任务，失败事件不冒充完成',async()=>{
  for(const mode of ['failure','partial']){reset();fetchMode=mode;const events=[];
    await assert.rejects(runAgent('读取',options({onModelRoute:e=>events.push(e)})));
    assert.ok(requests.length>0&&requests.every(r=>r.body.model===cheap.model));assert.equal(tools.length,0);
    assert.ok(events.some(e=>e.status==='failed'));assert.ok(!events.some(e=>e.status==='completed'));
  }
});
test('凭据检查中取消不发模型请求，不借回退重放；路由观察异常不改变运行',async()=>{
  reset();keyMode='cancel';await assert.rejects(runAgent('读取',options({signal:controller.signal})));assert.equal(requests.length,0);
  reset();const result=await runAgent('读取',options({onModelRoute:()=>{throw new Error('observer fixture');}}));assert.equal(result.model,cheap.model);assert.equal(requests.length,1);
});
test('实际请求逐次复核声明能力，后续图片或过大上下文不向经济模型发送',async()=>{
  for(const kind of ['context','vision','tools']){
    reset();config.saveProviderOverride('deepseek',{modelCapabilities:{'fixture-economy':{tools:kind==='tools'?false:true,vision:false,contextTokens:1000}}});
    const messages=kind==='vision'?[{role:'user',content:[{type:'image_url',image_url:{url:'https://example.invalid/input.png'}}]}]:[{role:'user',content:kind==='context'?'x'.repeat(5000):'request'}];
    const definitions=kind==='tools'?[{name:'read_file',description:'Read',parameters:{type:'object',properties:{}}}]:[];
    await assert.rejects(streamChatDetailed(cheap.providerId,cheap.model,messages,()=>{},undefined,definitions,'fixture-key-deepseek',undefined,undefined,{requireDeclaredCapabilities:true}),/CAPABILITY/);
    assert.equal(requests.length,0);
  }
});
test('已授权故障切换改用原模型时实际凭据独立，结束tier不得继续标cheap',async()=>{
  reset();fetchMode='failover';config.saveModelRoutingConfig({...base,failoverEnabled:true,providerOrder:['deepseek','qwen'],modelOrder:{deepseek:[cheap.model],qwen:[fallback.model]}});
  const events=[];const result=await runAgent('读取',options({onModelRoute:e=>events.push(e)}));
  assert.equal(result.providerId,'qwen');assert.ok(requests.some(r=>r.body.model===cheap.model));assert.ok(requests.some(r=>r.body.model===fallback.model));
  assert.ok(requests.filter(r=>r.body.model===fallback.model).every(r=>r.authorization==='Bearer fixture-key-qwen'));
  assert.equal(events[0].tier,'cheap');assert.equal(events.at(-1).tier,'selected');assert.match(events.at(-1).reason,/故障切换/);
});
test('经济模型请求期间用户取消保留中断终态，不再请求其他模型',async()=>{
  reset();fetchMode='abort';const events=[];await assert.rejects(runAgent('读取',options({signal:controller.signal,onModelRoute:e=>events.push(e)})));
  assert.deepEqual(events.map(e=>e.status),['started','failed']);assert.match(events.at(-1).error,/取消/);
  assert.equal(requests.length,1);assert.equal(requests[0].body.model,cheap.model);
});
test('headless显式model锁定原模型，未显式指定的只读运行才使用经济模型并发出notice',async()=>{
  reset();const events=[];const terminal=await executeHeadless({prompt:'读取',workspace:root,allowWrite:false,outputFormat:'json',model:fallback.model,maxRounds:2},
    {resolveModel:()=>({...fallback,apiKey:'primary-fixture-key'}),onEvent:e=>events.push(e)});
  assert.equal(terminal.exitCode,0);assert.equal(requests[0].body.model,fallback.model);assert.ok(events.some(e=>e.type==='notice'&&e.message.includes('手动锁定')));
  reset();const autoEvents=[];const auto=await executeHeadless({prompt:'读取',workspace:root,allowWrite:false,outputFormat:'json',maxRounds:2},
    {resolveModel:()=>({...fallback,apiKey:'primary-fixture-key'}),onEvent:e=>autoEvents.push(e)});
  assert.equal(auto.exitCode,0);assert.equal(requests[0].body.model,cheap.model);assert.ok(autoEvents.some(e=>e.type==='notice'&&e.message.includes('只读经济模型')));
});
