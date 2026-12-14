import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCachePrefixRecorder, restoreCachePrefix, stableToolDefinitions } from '../api/cachePrefix';
import type { ToolDefinition } from '../api/toolSchemas';

const scope={providerId:'synthetic-provider',model:'synthetic-model',protocol:'openai',sessionId:'synthetic-session'};
const endpoint='https://synthetic.example/v1/chat/completions';
const body=(content='one',extra:Record<string,unknown>={})=>JSON.stringify({model:'synthetic-model',messages:[{role:'system',content:'synthetic instructions'},{role:'user',content}],...extra});
test('授权工具集合和Schema键顺序确定，撤权不冻结旧定义且原值不变',()=>{
  const a:ToolDefinition={name:'a',description:'合成A',inputSchema:{type:'object',properties:{z:{type:'string'},a:{type:'number'}}}};
  const b:ToolDefinition={name:'b',description:'合成B',inputSchema:{type:'object',properties:{}}};
  const before=JSON.stringify([b,a]);
  const reversed={...a,inputSchema:{properties:{a:{type:'number'},z:{type:'string'}},type:'object'}};
  assert.equal(JSON.stringify(stableToolDefinitions([b,a])),JSON.stringify(stableToolDefinitions([reversed,b])));
  assert.equal(JSON.stringify([b,a]),before);assert.deepEqual(stableToolDefinitions([b]).map(item=>item.name),['b']);
  assert.throws(()=>stableToolDefinitions([a,a]),/DUPLICATE_TOOL_NAME/);
});
test('完整出站准备区分追加、输入改动、系统规则、工具与模式，历史内容不改写',async()=>{
  const recorder=createCachePrefixRecorder();
  async function observe(text:string){const context={...scope};await recorder.observe(context,endpoint,text);return recorder.read(context)!;}
  const first=await observe(body());assert.equal(first.change,'first-request');assert.equal(first.inputItems,2);
  assert.equal((await observe(body())).change,'unchanged');
  const appended=JSON.parse(body());appended.messages.push({role:'assistant',content:'two'});
  const append=await observe(JSON.stringify(appended));assert.equal(append.change,'append');assert.equal(append.commonInputItems,2);
  assert.equal(append.recipeDigest,first.recipeDigest);
  assert.equal((await observe(body())).change,'shortened');
  assert.equal((await observe(body('changed'))).change,'input');
  const instructions=JSON.parse(body('changed'));instructions.messages[0].content='updated safety';
  assert.equal((await observe(JSON.stringify(instructions))).change,'instructions');
  const tools={...instructions,tools:[{name:'a'}]};assert.equal((await observe(JSON.stringify(tools))).change,'tools');
  assert.equal((await observe(JSON.stringify({...tools,thinking:{type:'enabled'}}))).change,'options');
});
test('连接、模型、协议及会话隔离；只保留摘要，不落明文或URL凭据',async()=>{
  const recorder=createCachePrefixRecorder(),context={...scope};
  await recorder.observe(context,'https://user:synthetic-password@synthetic.example/v1/chat/completions?api_key=synthetic-secret',body('private-source'));
  const saved=recorder.read(context)!;assert.equal(saved.state,'recorded');
  assert.doesNotMatch(JSON.stringify(saved),/synthetic|private-source|api_key|password|https:/);
  for(const changed of [{...scope,model:'other'},{...scope,protocol:'responses'},{...scope,sessionId:'other'}]){
    await recorder.observe(changed,endpoint,body());assert.equal(recorder.read(changed)?.change,'first-request');
  }
  const same={...scope};await recorder.observe(same,endpoint,body('private-source'));
  assert.equal(recorder.read(same)?.change,'unchanged');
  assert.deepEqual(restoreCachePrefix(saved),saved);assert.equal(restoreCachePrefix({...saved,routeDigest:'private'}),undefined);
});
test('同一请求的传输回退只观测一次，越界与未知形状明确不记录',async()=>{
  const recorder=createCachePrefixRecorder(),context={...scope};
  await recorder.observe(context,endpoint,body());const before=recorder.read(context);
  await recorder.observe(context,endpoint,body('changed'));assert.deepEqual(recorder.read(context),before);
  for(const [text,reason] of [['x'.repeat(8*1024*1024+1),'body-too-large'],[JSON.stringify({messages:Array(513).fill({role:'user',content:'x'})}),'too-many-inputs']]){
    const current={...scope};await recorder.observe(current,endpoint,text);assert.equal(recorder.read(current)?.reason,reason);
  }
  const unknown={...scope,protocol:'external-cli'};await recorder.observe(unknown,endpoint,body());assert.equal(recorder.read(unknown)?.reason,'unsupported');
});
test('缺少会话归属的请求不与其他匿名任务比较历史',async()=>{
  const recorder=createCachePrefixRecorder();
  const first={providerId:scope.providerId,model:scope.model,protocol:scope.protocol};
  const second={...first};
  await recorder.observe(first,endpoint,body());await recorder.observe(second,endpoint,body());
  assert.equal(recorder.read(first)?.comparisonScope,'request');assert.equal(recorder.read(second)?.change,'first-request');
  assert.notEqual(recorder.read(first)?.routeDigest,recorder.read(second)?.routeDigest);
});
test('摘要失败或超时只影响诊断，迟到结果不能覆盖失败回执',async()=>{
  const failing=createCachePrefixRecorder(async()=>{throw new Error('synthetic-secret');}),context={...scope};
  await failing.observe(context,endpoint,body());assert.equal(failing.read(context)?.reason,'hash-unavailable');
  const slow=createCachePrefixRecorder(async()=>{await new Promise(resolve=>setTimeout(resolve,25));return 'a'.repeat(64);},2),pending={...scope};
  await slow.observe(pending,endpoint,body());assert.equal(slow.read(pending)?.reason,'timeout');
  await new Promise(resolve=>setTimeout(resolve,65));assert.equal(slow.read(pending)?.reason,'timeout');
});
