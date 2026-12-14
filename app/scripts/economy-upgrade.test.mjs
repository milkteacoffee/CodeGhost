import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-economy-upgrade-'));
fs.writeFileSync(path.join(root,'source.txt'),'actual file already read before upgrade');installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const config=await import('../src/api/providerConfig.ts');
const {persistentStorage}=await import('../src/api/persistentKv.ts');
const {selectReadOnlyModel,selectEconomyUpgrade}=await import('../src/api/taskRouting.ts');
const {canUpgradeEconomyFailure,matchesEconomyUpgrade,listFailoverTraces,clearFailoverTraces,formatFailoverEvent}=await import('../src/api/providerFailover.ts');
const {runAgent}=await import('../src/api/agent.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const {TaskBudgetPaused}=await import('../src/api/taskUsageBudget.ts');
const {saveAgentSettings,getAgentSettings}=await import('../src/api/agentSettings.ts');
const cheap={providerId:'qwen',model:'fixture-cheap'},primary={providerId:'qwen',model:'fixture-primary'};
const route={from:cheap,to:primary};
const base={strategy:'standard',failoverEnabled:false,providerOrder:[],modelOrder:{},readOnlyEconomyEnabled:true,readOnlyEconomyUpgradeEnabled:true,cheapModel:cheap};
const caps={tools:true,vision:true,contextTokens:200000};
let requests=[],reads=0,events=[],keyReads=[],mode='missing',failed=false,controller;
const originalInvoke=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(command,args)=>{
 if(command==='get_api_key'){keyReads.push(args.providerId);return 'qwen-own-fixture-key';}
 if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
 if(command==='read_file')reads++;
 return originalInvoke(command,args);
},new Map());window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
function setup(patch={}){
 config.saveProviderOverride('qwen',{enabled:true,models:['fixture-primary','fixture-cheap','fixture-third'],modelCapabilities:{'fixture-primary':caps,'fixture-cheap':caps,'fixture-third':caps}});
 config.saveProviderOverride('deepseek',{enabled:true,models:['fixture-cross'],modelCapabilities:{'fixture-cross':caps}});
 config.saveModelRoutingConfig({...base,...patch});config.resetProviderFailure('qwen');config.resetProviderFailure('deepseek');clearFailoverTraces();
 saveAgentSettings({...getAgentSettings(),hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,fileReadCacheEnabled:false,readOnlyOutputReuseEnabled:false});
 requests=[];reads=0;events=[];keyReads=[];failed=false;mode='missing';controller=new AbortController();
}
const definitions=[{name:'read_file',description:'Read',parameters:{type:'object',properties:{path:{type:'string'}}}}];
function sse(delta){return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:3,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});}
function failure(kind){
 if(kind==='cancel'){controller.abort();throw controller.signal.reason;}
 if(kind==='network')throw new Error('explicit network fixture');
 if(kind.startsWith('partial')){
  const delta=kind==='partial-text'?{content:'some visible text'}:kind==='partial-thinking'?{reasoning_content:'some thinking'}:{tool_calls:[{index:0,id:'partial-read',type:'function',function:{name:'read_file',arguments:'{"path":"'}}]};
  const chunks=['data: '+JSON.stringify({choices:[{delta}]})+'\n\n','data: '+JSON.stringify({error:{message:'API_404 model_not_found'}})+'\n\n'];
  return new Response(new ReadableStream({start(stream){for(const chunk of chunks)stream.enqueue(new TextEncoder().encode(chunk));stream.close();}}),{headers:{'content-type':'text/event-stream'}});
 }
 const status=kind==='missing'?404:kind.startsWith('rate')?429:kind==='credentials'?401:kind==='quota'?402:kind==='server'?503:400;
 const headers=kind==='rate-short'?{'retry-after':'0'}:kind==='rate-long'?{'retry-after':'11'}:{};
 return new Response(kind==='missing'?'model_not_found':kind==='quota'?'balance exhausted':'explicit failure fixture',{status,headers});
}
globalThis.fetch=async(url,init)=>{
 const body=JSON.parse(init.body);requests.push({url:String(url),body,authorization:new Headers(init.headers).get('authorization')});
 if(mode==='after-read'&&body.model===cheap.model&&!body.messages.some(m=>m.role==='tool'))return sse({tool_calls:[{index:0,id:'read-once',type:'function',function:{name:'read_file',arguments:'{"path":"source.txt"}'}}]});
 if(mode==='both-fail')return failure('missing');
 if(body.model===cheap.model){failed=true;return failure(mode==='after-read'?'missing':mode);}
 return sse({content:'原模型基于保留工具结果完成当前请求'});
};
const input=()=>({fallback:primary,allowedTools:['read_file'],needs:{tools:true,vision:false,estimatedTokens:1000}});
const options=patch=>({providerId:'qwen',model:primary.model,apiKey:'primary-same-provider-key',workspacePath:root,mode:'fullauto',allowedTools:['read_file'],maxIterations:3,maxContextTokens:200000,autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false,onModelRoute:e=>events.push(e),...patch});
const direct=patch=>streamChatDetailed(cheap.providerId,cheap.model,[{role:'user',content:'read'}],()=>{},controller.signal,definitions,'same-provider-fixture-key',()=>{},undefined,{economyUpgrade:route,requireDeclaredCapabilities:true,...patch});
test('升级开关严格默认关闭，旧配置和非true值不会授权',()=>{
 setup();for(const value of [undefined,false,1,'true']){persistentStorage.setItem('codeghost.model-routing.v1',JSON.stringify({...base,readOnlyEconomyUpgradeEnabled:value}));assert.equal(config.getModelRoutingConfig().readOnlyEconomyUpgradeEnabled,false);const decision=selectReadOnlyModel(input());assert.equal(selectEconomyUpgrade(decision,primary),undefined);}
 config.saveModelRoutingConfig(base);assert.equal(config.getModelRoutingConfig().readOnlyEconomyUpgradeEnabled,true);
});
test('同站原选模型才可升级，跨站/同模型/关闭/未注册/手动/写任务拒绝',()=>{
 setup();const decision=selectReadOnlyModel(input());assert.deepEqual(selectEconomyUpgrade(decision,primary),route);
 for(const original of [cheap,{providerId:'deepseek',model:'fixture-cross'},{providerId:'qwen',model:'unknown'}])assert.equal(selectEconomyUpgrade(decision,original),undefined);
 for(const patch of [{readOnlyEconomyUpgradeEnabled:false},{readOnlyEconomyEnabled:false},{strategy:'architect-executor'}])assert.equal(selectEconomyUpgrade(decision,primary,{...base,...patch}),undefined);
 for(const patch of [{useSelectedModel:true},{allowedTools:['write_file']}])assert.equal(selectEconomyUpgrade(selectReadOnlyModel({...input(),...patch}),primary),undefined);
 assert.equal(matchesEconomyUpgrade({...route,to:{providerId:'deepseek',model:'fixture-cross'}},cheap),false);
});
test('仅未输出模型不存在或明确短期限流允许升级，其余账户/网络/普通请求/流错误拒绝',()=>{
 for(const failure of [{kind:'model-missing',code:404},{kind:'rate-limit',code:429,retryAfter:0},{kind:'rate-limit',code:429,retryAfter:10}])assert.equal(canUpgradeEconomyFailure(failure,false,10),true);
 for(const failure of [{kind:'network',code:503},{kind:'credentials',code:401},{kind:'quota',code:402},{kind:'request',code:400},{kind:'stream',code:0},{kind:'rate-limit',code:429},{kind:'rate-limit',code:429,retryAfter:11},{kind:'rate-limit',code:429,retryAfter:-1},{kind:'rate-limit',code:429,retryAfter:NaN}])assert.equal(canUpgradeEconomyFailure(failure,false,120),false);
 assert.equal(canUpgradeEconomyFailure({kind:'model-missing',code:404},true,10),false);
 assert.equal(canUpgradeEconomyFailure({kind:'rate-limit',code:429,retryAfter:2},false,1),false);
});
test('首请求模型不存在可同站升级一次，真实用量与历史记录含失败原因',async()=>{
 setup();const failovers=[];const result=await direct({onFailover:e=>failovers.push(e)});
 assert.deepEqual(requests.map(r=>r.body.model),[cheap.model,primary.model]);assert.equal(result.model,primary.model);assert.equal(result.switched,true);
 assert.ok(requests.every(r=>r.authorization==='Bearer same-provider-fixture-key'));assert.equal(keyReads.length,0);
 assert.equal(failovers[0].intent,'economy-upgrade');assert.equal(failovers[0].reason,'model-missing');assert.match(formatFailoverEvent(failovers[0],x=>x),/受控升级/);
 assert.equal(result.attempts.length,2);assert.ok(result.attempts.every(a=>a.requests===1));assert.match(listFailoverTraces()[0].summary,/受控升级/);
});
test('已有真实文件读取仅执行一次，升级只重试当前模型请求并保留完整工具历史',async()=>{
 setup();mode='after-read';const upgrades=[];const result=await runAgent('读取后总结',options({onFailover:e=>upgrades.push(e)}));
 assert.equal(reads,1);assert.equal(result.toolCalls,1);assert.equal(result.mutated,false);assert.equal(result.model,primary.model);
 assert.deepEqual(requests.map(r=>r.body.model),[cheap.model,cheap.model,primary.model]);
 assert.deepEqual(requests[1].body.messages,requests[2].body.messages);assert.deepEqual(requests[1].body.tools,requests[2].body.tools);
 assert.ok(requests[2].body.messages.some(m=>m.role==='tool'&&String(m.content).includes('actual file already read')));
 assert.equal(fs.readFileSync(path.join(root,'source.txt'),'utf8'),'actual file already read before upgrade');
 assert.equal(upgrades.length,1);assert.equal(events.at(-1).tier,'selected');assert.match(events.at(-1).reason,/未重做工具/);
 assert.ok(result.usageByRoute.some(r=>r.model===cheap.model)&&result.usageByRoute.some(r=>r.model===primary.model));
 console.log('EVIDENCE economy upgrade actual Node file/shared Agent:1 real read,3 SSE-fixture requests cheap-read/cheap404/primary-success,identical failed/retried history and tool set,one upgrade,no tool replay');
});
test('明确短期限流无本模型退避重试，原模型失败也不使用第三目标',async()=>{
 setup();mode='rate-short';const result=await direct();assert.equal(result.model,primary.model);assert.equal(requests.length,2);
 setup({failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['fixture-third'],deepseek:['fixture-cross']}});mode='both-fail';
 await assert.rejects(direct());assert.deepEqual(requests.map(r=>r.body.model),[cheap.model,primary.model]);assert.equal(reads,0);
});
test('网络/网关/凭据/额度/普通错误/长或未知限流不升级，即使旧failover已启用',async()=>{
 for(const value of ['network','server','credentials','quota','request','rate-long','rate-unknown']){
  setup({failoverEnabled:true,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['fixture-third'],deepseek:['fixture-cross']}});mode=value;
  await assert.rejects(direct());assert.deepEqual(requests.map(r=>r.body.model),[cheap.model],value);assert.equal(reads,0);
 }
});
test('文本/思考/工具调用片段后流失败不升级，未执行部分工具',async()=>{
 for(const value of ['partial-text','partial-thinking','partial-tool']){setup();mode=value;await assert.rejects(direct());assert.deepEqual(requests.map(r=>r.body.model),[cheap.model]);assert.equal(reads,0);}
});
test('取消不升级、观察器失败不改变升级执行，失败终态使用最后实际目标',async()=>{
 setup();mode='cancel';await assert.rejects(runAgent('读取',options({signal:controller.signal})));assert.equal(requests.length,1);assert.match(events.at(-1).error,/取消/);
 setup();const result=await direct({onFailover:()=>{throw new Error('observer fixture');}});assert.equal(result.model,primary.model);assert.equal(requests.length,2);
 setup();mode='both-fail';await assert.rejects(runAgent('读取',options()));assert.equal(events.at(-1).model,primary.model);assert.equal(events.at(-1).status,'failed');
});
test('升级仍受目标/请求数和费用预算，不以第二候选绕过',async()=>{
 for(const advanced of [{targetLimit:1},{requestLimit:1}]){setup({advanced});await assert.rejects(direct());assert.equal(requests.length,1);}
 setup();let before=0;const budget={beforeRequest:async()=>{if(++before>1)throw new TaskBudgetPaused();},observe:()=>{}};
 const notifications=[];await assert.rejects(direct({taskUsageBudget:budget,onFailover:e=>notifications.push(e)}),/成本/);assert.equal(requests.length,1);assert.equal(before,2);assert.equal(notifications.length,0);
});
test('原模型能力不足/停用/凭据取消与半开探活不产生未授权额外请求',async()=>{
 setup();config.saveProviderOverride('qwen',{modelCapabilities:{'fixture-cheap':caps,'fixture-primary':{tools:false,contextTokens:200000}}});await assert.rejects(direct());assert.equal(requests.length,1);
 setup();config.saveProviderOverride('qwen',{enabled:false});await assert.rejects(direct());assert.equal(requests.length,0);
 setup();persistentStorage.setItem('codeghost.endpoint-health.v1',JSON.stringify({qwen:{status:'half-open',rev:1}}));await assert.rejects(direct());assert.equal(requests.length,0);
});
test('升级关闭/跨站/手动不注入受控队列，保持原已保存策略',async()=>{
 setup({readOnlyEconomyUpgradeEnabled:false});await assert.rejects(runAgent('读取',options()));assert.ok(requests.every(r=>r.body.model===cheap.model));
 setup();mode='after-read';const result=await runAgent('手动原模型',options({useSelectedModel:true}));assert.equal(result.model,primary.model);assert.ok(requests.every(r=>r.body.model===primary.model));
});
