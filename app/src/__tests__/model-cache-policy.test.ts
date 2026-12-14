import assert from 'node:assert/strict';
import {test} from 'node:test';
import {modelCacheRouteBinding,parseModelCachePolicy,projectModelCacheRequest,resolveModelCacheProfile,restoreCachePolicyAudit,type CacheRoute,type ModelCachePolicy,type CacheProfileId,type CacheTtl} from '../api/modelCachePolicy';
const namespace='12345678-1234-4234-9234-123456789abc';
const now=Date.parse('2026-12-14T12:00:00Z');
const pricing={inputPerMillion:2,cacheWritePerMillion:4,multiplier:1};
const route:CacheRoute={providerId:'fixture',apiModel:'gpt-5.4',protocol:'responses',endpoint:'https://api.openai.com/v1/responses'};
const request={model:'gpt-5.4',instructions:'synthetic stable rules',input:[{role:'user',content:'one'}],tools:[{type:'function',name:'read_file'}]};
async function policyFor(target:CacheRoute=route,profile:CacheProfileId|'auto'='auto',ttl?:CacheTtl):Promise<ModelCachePolicy>{
  const selected=resolveModelCacheProfile(target,profile)!;
  return {enabled:true,profile,namespace,ttl,gatewayConfirmed:true,retentionApproved:true,writePricingApproved:true,
    routeBinding:await modelCacheRouteBinding(target,selected,ttl,pricing)};
}
test('缺省和关闭保持同一原请求，不注入新字段或伪造禁用服务缓存',async()=>{
  for(const policy of [undefined,{enabled:false}]){
    const result=await projectModelCacheRequest({route,request,policy,now});assert.equal(result.request,request);assert.equal(result.audit.state,'default');
  }
  assert.equal(parseModelCachePolicy({enabled:'true'}),undefined);
  assert.equal(parseModelCachePolicy({enabled:true,namespace:'sk-synthetic'}),undefined);
});
test('内置档案绑定实际域名、模型和协议，不凭供应商显示名推测',()=>{
  assert.equal(resolveModelCacheProfile(route)?.id,'openai-legacy');
  for(const endpoint of ['https://api.openai.com.evil.example/v1/responses','http://api.openai.com/v1/responses','https://api.openai.com/v1/images/generations','https://api.openai.com/v1/responses?api_key=synthetic'])assert.equal(resolveModelCacheProfile({...route,endpoint}),undefined);
  assert.equal(resolveModelCacheProfile({...route,apiModel:'future-unknown'}),undefined);
  assert.equal(resolveModelCacheProfile({...route,apiModel:'gpt-5.6'})?.id,'openai-modern');
  const claude={...route,endpoint:'https://api.anthropic.com/v1/messages',protocol:'anthropic' as const,apiModel:'claude-sonnet-4-6'};
  assert.equal(resolveModelCacheProfile(claude)?.minimumPrefixTokens,1024);
  assert.equal(resolveModelCacheProfile({...claude,apiModel:'claude-opus-4-6'})?.minimumPrefixTokens,4096);
});
test('旧OpenAI键由稳定层生成，后续问题和时间不导致每次换键',async()=>{
  const policy=await policyFor();
  const first=await projectModelCacheRequest({route,request,policy,pricing,now});
  const next=await projectModelCacheRequest({route,request:{...request,input:[...request.input,{role:'user',content:'new question'}]},policy,pricing,now:now+60000});
  assert.equal(first.audit.state,'applied');assert.match(String(first.request.prompt_cache_key),/^[a-f0-9]{64}$/);
  assert.equal(first.request.prompt_cache_key,next.request.prompt_cache_key);assert.equal(first.request.prompt_cache_options,undefined);
  assert.equal(request.input.length,1);assert.doesNotMatch(String(first.request.prompt_cache_key),/synthetic|12345678/);
});
test('撤工具、改系统规则更新键；改连接、模型或费率使旧确认失效',async()=>{
  const policy=await policyFor(),first=await projectModelCacheRequest({route,request,policy,pricing,now});
  for(const changed of [{...request,tools:[]},{...request,instructions:'new safety'}]){
    const result=await projectModelCacheRequest({route,request:changed,policy,pricing,now});assert.notEqual(result.request.prompt_cache_key,first.request.prompt_cache_key);
  }
  const result=await projectModelCacheRequest({route,request,policy,pricing:{...pricing,cacheWritePerMillion:5},now});assert.equal(result.audit.reason,'route-binding-changed');
});
test('新版OpenAI按协议限定TTL，未确认写入成本和保留期限时不启用',async()=>{
  const modern={...route,apiModel:'gpt-5.6'},policy=await policyFor(modern,'auto','12h');
  const result=await projectModelCacheRequest({route:modern,request:{...request,model:modern.apiModel},policy,pricing,now});
  assert.deepEqual(result.request.prompt_cache_options,{mode:'implicit',ttl:'12h'});
  const denied=await projectModelCacheRequest({route:modern,request:{...request,model:modern.apiModel},policy:{...policy,writePricingApproved:false},pricing,now});assert.equal(denied.audit.reason,'write-consent-or-pricing-required');
  const chat={...modern,protocol:'openai' as const,endpoint:'https://api.openai.com/v1/chat/completions'};
  const chatPolicy=await policyFor(chat,'auto','12h');assert.equal((await projectModelCacheRequest({route:chat,request,policy:chatPolicy,pricing,now})).audit.reason,'ttl-unsupported');
});

test('Responses显式断点只标记原系统指令，不把用户输入或工具正文设为持久前缀',async()=>{
  const target={...route,apiModel:'gpt-5.6'},policy=await policyFor(target,'openai-explicit','30m');
  const result=await projectModelCacheRequest({route:target,request:{...request,model:target.apiModel},policy,pricing,now});
  assert.equal(result.audit.state,'applied');assert.deepEqual(result.request.prompt_cache_options,{mode:'explicit',ttl:'30m'});
  assert.deepEqual(result.request.instructions,[{type:'message',role:'system',content:[{type:'input_text',text:request.instructions,prompt_cache_breakpoint:{mode:'explicit',ttl:'30m'}}]}]);
  assert.deepEqual(result.request.input,request.input);assert.equal(request.instructions,'synthetic stable rules');
  assert.ok(result.audit.parameters?.includes('instructions.0.content.0.prompt_cache_breakpoint'));
  const existing={...request,instructions:[{role:'system',content:[{type:'input_text',text:'caller',prompt_cache_breakpoint:{mode:'explicit'}}]}]};
  assert.equal((await projectModelCacheRequest({route:target,request:existing,policy,pricing,now})).audit.reason,'existing-controls');
  assert.equal((await projectModelCacheRequest({route:target,request:{...request,model:target.apiModel,instructions:''},policy,pricing,now})).audit.reason,'no-static-system');
});
test('Claude只标记稳定系统块，消息、thinking和工具回执不移动',async()=>{
  const target={...route,protocol:'anthropic' as const,endpoint:'https://api.anthropic.com/v1/messages',apiModel:'claude-sonnet-4-6'};
  const policy=await policyFor(target,'auto','5m');
  const input={model:target.apiModel,system:'synthetic system',messages:[{role:'assistant',content:[{type:'thinking',thinking:'synthetic',signature:'synthetic-signature'}]},{role:'user',content:[{type:'tool_result',tool_use_id:'call',content:'result'}]}]};
  const result=await projectModelCacheRequest({route:target,request:input,policy,pricing,now});
  assert.deepEqual(result.request.system,[{type:'text',text:'synthetic system',cache_control:{type:'ephemeral',ttl:'5m'}}]);
  assert.deepEqual(result.request.messages,input.messages);assert.equal(input.system,'synthetic system');
});
test('网关需逐档确认；Kimi只使用相应协议字段，百炼不继承原厂TTL',async()=>{
  const gateway={...route,endpoint:'https://gateway.example/v1/chat/completions',protocol:'openai' as const,apiModel:'tenant/kimi-k3'};
  const policy=await policyFor(gateway,'kimi-chat','5m');
  const result=await projectModelCacheRequest({route:gateway,request:{model:gateway.apiModel,messages:[{role:'system',content:'rules'}]},policy,pricing,now});
  assert.deepEqual(result.request.prompt_cache_options,{mode:'implicit',ttl:'5m'});assert.equal(result.request.cache_control,undefined);
  assert.equal((await projectModelCacheRequest({route:gateway,request,policy:{...policy,gatewayConfirmed:false},pricing,now})).audit.reason,'gateway-confirmation-required');
  const qwenGateway={...gateway,apiModel:'tenant/qwen-plus'};
  const qwen=await policyFor(qwenGateway,'qwen-system');
  const q=await projectModelCacheRequest({route:qwenGateway,request:{model:qwenGateway.apiModel,messages:[{role:'system',content:'rules'}]},policy:qwen,pricing,now});
  assert.deepEqual((q.request.messages as Array<{content:unknown}>)[0].content,[{type:'text',text:'rules',cache_control:{type:'ephemeral'}}]);
});
test('已有控制不覆盖，工具Schema中同名属性不会被误当控制字段',async()=>{
  const policy=await policyFor();
  const existing={...request,prompt_cache_key:'caller-owned'};
  assert.equal((await projectModelCacheRequest({route,request:existing,policy,pricing,now})).audit.reason,'existing-controls');
  const schema={...request,tools:[{type:'function',parameters:{properties:{cache_control:{type:'string'}}}}]};
  assert.equal((await projectModelCacheRequest({route,request:schema,policy,pricing,now})).audit.state,'applied');
});
test('过期资料、异常时钟、非法单价和路由变化均保留原请求',async()=>{
  const policy=await policyFor();
  assert.equal((await projectModelCacheRequest({route,request,policy,pricing,now:now+100*86400000})).audit.reason,'profile-expired');
  assert.equal((await projectModelCacheRequest({route,request,policy,pricing,now:NaN})).audit.reason,'clock-unavailable');
  const changed={...route,endpoint:'https://other.example/v1/responses'};
  assert.equal((await projectModelCacheRequest({route:changed,request,policy,pricing,now})).audit.reason,'profile-unknown');
});


test('缓存策略仅在复核时间起至第九十天前有效，回拨与到期均不修改请求', async () => {
  const policy = await policyFor();
  const start = Date.parse(resolveModelCacheProfile(route)!.checkedAt + 'T00:00:00Z');
  const end = start + 90 * 86400000;
  for (const time of [start, end - 1]) {
    assert.equal((await projectModelCacheRequest({ route, policy, request, pricing, now: time })).audit.state, 'applied');
  }
  for (const time of [start - 1, end, Number.POSITIVE_INFINITY]) {
    const result = await projectModelCacheRequest({ route, policy, request, pricing, now: time });
    assert.equal(result.request, request);
    assert.equal(result.audit.reason, time === end ? 'profile-expired' : 'clock-unavailable');
    assert.deepEqual(restoreCachePolicyAudit(result.audit), result.audit);
  }
});

test('历史回执不能把另一份缓存档案的版本冒充当前版本', async () => {
  const policy = await policyFor();
  const { audit } = await projectModelCacheRequest({ route, policy, request, pricing, now });
  const explicit = resolveModelCacheProfile({ ...route, apiModel: 'gpt-5.6' }, 'openai-explicit')!;
  assert.deepEqual(restoreCachePolicyAudit(audit), audit);
  assert.equal(restoreCachePolicyAudit({ ...audit, profileRevision: explicit.revision }), undefined);
});

test('合同只匹配精确服务地址、模型和协议，错配时不修改请求',async()=>{
  for(const endpoint of ['https://api.openai.com:8443/v1/responses','https://api.openai.com/x/v1/responses',
    'https://api.openai.com/v1/responses?','https://api.openai.com/x/../v1/responses']){
    assert.equal(resolveModelCacheProfile({...route,endpoint}),undefined);
    assert.equal(resolveModelCacheProfile({...route,endpoint},'openai-legacy'),undefined);
  }
  assert.equal(resolveModelCacheProfile({...route,apiModel:'gpt-5.4-2099-01-01'}),undefined);
  assert.equal(resolveModelCacheProfile({...route,apiModel:'gemini-future',protocol:'gemini',endpoint:'https://generativelanguage.googleapis.com/v1beta/models'}),undefined);
  assert.equal(resolveModelCacheProfile({...route,protocol:'openai',apiModel:'deepseek-reasoner',endpoint:'https://api.deepseek.com/chat/completions'})?.id,'automatic');
  assert.equal(resolveModelCacheProfile({...route,protocol:'openai',apiModel:'qwen-plus',endpoint:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'})?.id,'qwen-system');
  const wrong={...request,model:'gpt-5.6'};
  const result=await projectModelCacheRequest({route,request:wrong,policy:await policyFor(),pricing,now});
  assert.equal(result.request,wrong);
  assert.equal(result.audit.reason,'model-mismatch');
});
