import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-candidate-locale-'));installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const config=await import('../src/api/providerConfig.ts');
const {projectLocaleMessages,buildLocaleEnhancement,DEFAULT_LOCALE_ENHANCEMENT_CONFIG}=await import('../src/api/localeEnhancement.ts');
const {describeRequestNeeds}=await import('../src/api/providerCapability.ts');
const {selectReadOnlyModel}=await import('../src/api/taskRouting.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const {runAgent}=await import('../src/api/agent.ts');
const {AGENT_TOOL_DEFINITIONS}=await import('../src/api/toolSchemas.ts');
const {saveAgentSettings,getAgentSettings}=await import('../src/api/agentSettings.ts');
const locale={...DEFAULT_LOCALE_ENHANCEMENT_CONFIG,profile:'strict',autoByProvider:false};
const off={...locale,profile:'off'};const auto={...locale,autoByProvider:true};
const target={providerId:'qwen',model:'fixture-cheap'},primary={providerId:'qwen',model:'fixture-primary'};
const definitions=AGENT_TOOL_DEFINITIONS.filter(t=>t.name==='read_file');
const messages=[{role:'system',content:'Original system'},{role:'user',content:'Original task'}];
const baseConfig={strategy:'standard',failoverEnabled:false,providerOrder:[],modelOrder:{},cheapModel:target,readOnlyEconomyEnabled:true};
let requests=[],keyReads=[],mode='success';
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(command,args)=>{
 if(command==='get_api_key'){keyReads.push(args.providerId);return 'explicit-locale-budget-key';}
 if(command==='read_project_instructions'||command==='read_scoped_project_instructions')return [];
 return original(command,args);
},new Map());window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
function setup(limit=200000){
 config.saveProviderOverride('qwen',{enabled:true,models:['fixture-primary','fixture-cheap'],modelCapabilities:{'fixture-primary':{tools:true,vision:true,contextTokens:200000},'fixture-cheap':{tools:true,vision:true,contextTokens:limit}}});
 config.saveProviderOverride('oneapi',{enabled:true,protocol:'openai',baseUrl:'https://fixture.invalid/v1',models:['qwen-cheap','gpt-primary'],modelCapabilities:{'qwen-cheap':{tools:true,contextTokens:200000},'gpt-primary':{tools:true,contextTokens:200000}}});
 config.saveProviderOverride('openai',{enabled:true,models:['gpt-budget'],modelCapabilities:{'gpt-budget':{tools:true,contextTokens:limit}}});
 config.saveModelRoutingConfig(baseConfig);for(const id of ['qwen','oneapi','openai'])config.resetProviderFailure(id);
 saveAgentSettings({...getAgentSettings(),hooksEnabled:false,skillsEnabled:false,projectRulesEnabled:false,fileReadCacheEnabled:false,readOnlyOutputReuseEnabled:false});
 requests=[];keyReads=[];mode='success';
}
globalThis.fetch=async(url,init)=>{
 const body=JSON.parse(init.body);requests.push({url:String(url),body});
 if(mode==='fail-first'&&requests.length===1)return new Response('model_not_found',{status:404});
 if(mode==='network-first'&&requests.length===1)return new Response('unavailable',{status:503});
 return new Response('data: '+JSON.stringify({choices:[{delta:{content:'explicit locale-budget fixture response'}}],usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
};
const projected=(t,msg=messages,lc=locale)=>projectLocaleMessages(t.providerId,t.model,msg,lc);
const cost=(msg,tools=definitions)=>describeRequestNeeds(msg,tools).estimatedTokens;
const direct=(patch={},msg=messages)=>streamChatDetailed(target.providerId,target.model,msg,()=>{},undefined,definitions,'explicit-locale-budget-key',undefined,undefined,
 {requireDeclaredCapabilities:true,localeEnhancement:locale,...patch});
test('候选投影只改首个系统消息副本，历史与数组内容不变，每次从原文生成不累积',()=>{
 const input=[...messages,{role:'system',content:'Second unchanged'}];const before=structuredClone(input);
 const one=projected(target,input),two=projected(target,input);
 assert.deepEqual(input,before);assert.deepEqual(one,two);assert.notEqual(one,input);assert.equal(one[1],input[1]);assert.equal(one[2],input[2]);
 assert.equal(one[0].content,'Original system\n\n'+buildLocaleEnhancement(locale).prompt);
});
test('无系统消息计入新增角色开销，结构化系统保留图片音频与所有原内容',()=>{
 const user=[messages[1]];const projectedUser=projected(target,user);
 assert.equal(projectedUser[0].role,'system');assert.equal(projectedUser[1],user[0]);assert.ok(cost(projectedUser)>cost(user)+Math.floor(buildLocaleEnhancement(locale).prompt.length/4));
 const parts=[{type:'text',text:'system parts'},{type:'image_url',image_url:{url:'https://fixture.invalid/image.png'}},{type:'input_audio',input_audio:{format:'wav',data:'AAAA'}}];
 const input=[{role:'system',content:parts},messages[1]];const before=structuredClone(input);const result=projected(target,input);
 assert.deepEqual(input,before);assert.deepEqual(result[0].content.slice(0,-1),parts);assert.equal(describeRequestNeeds(result,definitions).vision,true);assert.equal(describeRequestNeeds(result,definitions).audio,true);
});
test('关闭增强或自动判定国产模型不注入，各候选投影独立',()=>{
 assert.equal(projected(target,messages,off),messages);assert.equal(projected(target,messages,auto),messages);
 const overseas=projected({providerId:'openai',model:'gpt-budget'},messages,auto);assert.ok(cost(overseas)>cost(messages));
 assert.deepEqual(projected(target,messages,auto),messages);
});
test('经济选模按目标投影判定，原估算可放但增强后超窗则保留原模型',()=>{
 const full=projected(target);setup(cost(full)-1);let checked=[];
 const decision=selectReadOnlyModel({fallback:primary,allowedTools:['read_file'],needs:t=>{checked.push(t);return describeRequestNeeds(projected(t),definitions);}});
 assert.equal(decision.tier,'selected');assert.deepEqual(checked,[target]);assert.match(decision.reason,/上下文窗口/);
 setup(cost(full));assert.equal(selectReadOnlyModel({fallback:primary,allowedTools:['read_file'],needs:t=>describeRequestNeeds(projected(t),definitions)}).tier,'cheap');
});
test('请求层增强后精确界限：少一字符估算单位拒绝发送，等值发送且不重复注入',async()=>{
 const full=projected(target),estimate=cost(full);setup(estimate-1);await assert.rejects(direct(),/CAPABILITY/);assert.equal(requests.length,0);assert.equal(keyReads.length,0);
 setup(estimate);const original=structuredClone(messages);await direct();assert.equal(requests.length,1);assert.deepEqual(requests[0].body.messages,full);assert.deepEqual(messages,original);
 console.log(`EVIDENCE candidate-locale budget:raw=${cost(messages)},projected=${estimate},limit=${estimate-1} rejects0requests,limit=${estimate} sends1 exact projected body; char estimate not paid tokens`);
});
test('无系统和数组系统均按实际投影计量，附件能力标记不丢失',async()=>{
 for(const input of [[messages[1]],[{role:'system',content:[{type:'text',text:'parts'}]},messages[1]]]){
  const full=projected(target,input);setup(cost(full)-1);await assert.rejects(direct({},input),/CAPABILITY/);assert.equal(requests.length,0);
  setup(cost(full));await direct({},input);assert.deepEqual(requests[0].body.messages,full);
 }
});
test('probe不附增强，普通主选未启用严格能力门保持已有行为',async()=>{
 setup(cost(messages));await direct({probe:true});assert.deepEqual(requests[0].body.messages,messages);
 setup(cost(messages));await direct({requireDeclaredCapabilities:false});assert.deepEqual(requests[0].body.messages,projected(target));
 setup(cost(messages));await direct({localeEnhancement:off});assert.deepEqual(requests[0].body.messages,messages);
});
test('已授权跨站failover按每候选增强计量，窗口不够的海外目标不发送也不读Key',async()=>{
 const overseas={providerId:'openai',model:'gpt-budget'};setup(cost(projected(overseas,messages,auto))-1);
 config.saveModelRoutingConfig({...baseConfig,failoverEnabled:true,providerOrder:['qwen','openai'],modelOrder:{qwen:[target.model],openai:['gpt-budget']}});mode='network-first';
 await assert.rejects(direct({localeEnhancement:auto,maxAttempts:1}));assert.equal(requests.length,1);assert.ok(!keyReads.includes('openai'));assert.deepEqual(requests[0].body.messages,messages);
 setup(cost(projected(overseas,messages,auto)));config.saveModelRoutingConfig({...baseConfig,failoverEnabled:true,providerOrder:['qwen','openai'],modelOrder:{qwen:[target.model],openai:['gpt-budget']}});mode='network-first';
 const result=await direct({localeEnhancement:auto,maxAttempts:1});assert.equal(result.providerId,'openai');assert.equal(requests.length,2);assert.deepEqual(requests[1].body.messages,projected(overseas,messages,auto));
});
test('同站升级按原模型自己的增强投影再次检查，经济目标不增强也不沿用它的大小',async()=>{
 const cheap={providerId:'oneapi',model:'qwen-cheap'},original={providerId:'oneapi',model:'gpt-primary'};
 const full=projected(original,messages,auto),limit=cost(full);
 const call=()=>streamChatDetailed(cheap.providerId,cheap.model,messages,()=>{},undefined,definitions,'explicit-locale-budget-key',undefined,undefined,{requireDeclaredCapabilities:true,localeEnhancement:auto,economyUpgrade:{from:cheap,to:original}});
 setup();config.saveProviderOverride('oneapi',{modelCapabilities:{'qwen-cheap':{tools:true,contextTokens:200000},'gpt-primary':{tools:true,contextTokens:limit-1}}});mode='fail-first';await assert.rejects(call(),/CAPABILITY/);assert.equal(requests.length,1);assert.deepEqual(requests[0].body.messages,messages);
 setup();config.saveProviderOverride('oneapi',{modelCapabilities:{'qwen-cheap':{tools:true,contextTokens:200000},'gpt-primary':{tools:true,contextTokens:limit}}});mode='fail-first';await call();assert.equal(requests.length,2);assert.deepEqual(requests[1].body.messages,full);
});
test('实际Agent选模计入增强；能力不够只发原模型，足够仍只注入一次',async()=>{
 const options={providerId:'qwen',model:primary.model,apiKey:'explicit-locale-budget-key',workspacePath:root,mode:'fullauto',allowedTools:['read_file'],maxIterations:1,maxContextTokens:200000,autoVerifyAfterEdits:false,scopedProjectRulesEnabled:false};
 setup();await runAgent('locale budget journey',{...options,localeEnhancement:off});assert.equal(requests.length,1);assert.equal(requests[0].body.model,target.model);
 const raw=requests[0].body.messages;const full=projected(target,raw),estimate=cost(full);assert.ok(estimate>cost(raw));
 setup(estimate-1);const events=[];const result=await runAgent('locale budget journey',{...options,localeEnhancement:locale,onModelRoute:e=>events.push(e)});
 assert.equal(requests.length,1);assert.equal(result.model,primary.model);assert.equal(events[0].tier,'selected');assert.match(events[0].reason,/上下文/);assert.deepEqual(requests[0].body.messages,full);
 setup(estimate);const accepted=await runAgent('locale budget journey',{...options,localeEnhancement:locale});assert.equal(accepted.model,target.model);assert.equal(requests.length,1);assert.deepEqual(requests[0].body.messages,full);
 console.log(`EVIDENCE actual Agent candidate-locale:raw=${cost(raw)},enhanced=${estimate},under-limit selects original only,exact-limit selects economic only,1SSE fixture request each,immutable single projection`);
});
