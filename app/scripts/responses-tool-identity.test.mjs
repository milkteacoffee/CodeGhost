import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(),'responses-identity-')),true);window.__CODEGHOST_TEST__=true;
const config=await import('../src/api/providerConfig.ts');
const {streamChatDetailed}=await import('../src/api/chat.ts');
const event=o=>'data: '+JSON.stringify(o)+'\n\n';
// Responses 里同一个工具调用会被四种身份指代：item.id/item_id、call_id、output_index 与终态 output 数组位置。
// 下面每个用例只用其中一部分身份，修复后都必须归并成同一次调用，不能重复交付。
const added=(item={},frame={})=>({type:'response.output_item.added',...frame,item:{type:'function_call',name:'read_file',...item}});
const delta=(patch={})=>({type:'response.function_call_arguments.delta',delta:'{"path":"a.ts"}',...patch});
const done=(patch={})=>({type:'response.function_call_arguments.done',arguments:'{"path":"a.ts"}',...patch});
const completed=output=>({type:'response.completed',response:{status:'completed',output}});
const fn=(o={})=>({type:'function_call',name:'read_file',arguments:'{"path":"a.ts"}',...o});
const message=()=>({type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]});
const EXPECT=[{id:'call_1',name:'read_file',arguments:{path:'a.ts'}}];
let frames,requests,cancels;
function setup(events){requests=0;cancels=0;frames=events.map(event);config.saveProviderOverride('qwen',{enabled:true,protocol:'responses',baseUrl:'https://responses-identity-fixture.invalid/v1',models:['first'],modelCapabilities:{first:{tools:true,contextTokens:200000}}});config.resetProviderFailure('qwen');config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:false,providerOrder:['qwen'],modelOrder:{qwen:['first']},advanced:{attemptsPerProvider:1}});}
globalThis.fetch=async()=>{requests++;let i=0;return new Response(new ReadableStream({pull(s){if(i<frames.length)s.enqueue(new TextEncoder().encode(frames[i++]));else s.close();},cancel(){cancels++;}},{highWaterMark:0}));};
const call=()=>streamChatDetailed('qwen','first',[{role:'user',content:'fixture'}],()=>{},undefined,[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}],'explicit-identity-fixture-key',undefined,undefined,{maxAttempts:1,requireDeclaredCapabilities:true,localeEnhancement:{profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]}});
async function expectOne(name,events){
  setup(events);
  const r=await call();
  console.log('EVIDENCE identity',name,JSON.stringify(r.toolCalls));
  assert.deepEqual(r.toolCalls,EXPECT,`${name} 应只交付一次工具调用`);
  assert.equal(requests,1);
}
async function expectConflict(name,events){
  setup(events);
  let caught;
  try{await call();}catch(error){caught=error;}
  console.log('EVIDENCE identity',name,'requests='+requests,'cancels='+cancels,'error='+caught?.message);
  assert.ok(caught,`${name} 应拒绝冲突身份`);
  assert.match(caught.message,/STREAM_INVALID_TOOL_CALL/);
  assert.equal(requests,1);
  assert.equal(cancels,1);
}
// 正例：不同身份别名指向同一次调用时只交付一条。
test('完整id回归：item.id、item_id、call_id、output_index 全链路一致',async()=>{
  await expectOne('完整id回归',[
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    delta({item_id:'fc_1',output_index:0}),
    done({item_id:'fc_1',output_index:0}),
    completed([fn({id:'fc_1',call_id:'call_1'})]),
  ]);
});
test('流式id终态仅call_id：item.id 与 call_id 归并',async()=>{
  await expectOne('流式id终态仅call_id',[
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    delta({item_id:'fc_1'}),
    completed([fn({call_id:'call_1'})]),
  ]);
});
test('流式仅index终态补id：output_index 与 item.id 归并',async()=>{
  await expectOne('流式仅index终态补id',[
    added({call_id:'call_1'},{output_index:0}),
    delta({output_index:0}),
    completed([fn({id:'fc_1',call_id:'call_1'})]),
  ]);
});
test('added仅call_id接终态：call_id 作为别名延续',async()=>{
  await expectOne('added仅call_id接终态',[
    added({call_id:'call_1'},{output_index:0}),
    delta({item_id:'call_1'}),
    completed([fn({id:'fc_1',call_id:'call_1'})]),
  ]);
});
test('delta仅index再done补item id：index 与 item_id 归并',async()=>{
  await expectOne('delta仅index再done补item id',[
    added({call_id:'call_1'},{output_index:0}),
    delta({output_index:0,delta:'{"path":'}),
    done({item_id:'fc_1',output_index:0}),
    completed([fn({id:'fc_1',call_id:'call_1'})]),
  ]);
});
test('message占output[0]工具在1：终态数组位置与output_index对齐',async()=>{
  await expectOne('message占output[0]工具在1',[
    added({call_id:'call_1'},{output_index:1}),
    delta({output_index:1}),
    completed([message(),fn({id:'fc_1'})]),
  ]);
});
test('terminal-only：仅终态output也交付一次',async()=>{
  await expectOne('terminal-only',[
    completed([fn({id:'fc_1',call_id:'call_1'})]),
  ]);
});
test('两个独立同名同参调用保留两条：不得把不同身份归并成一条',async()=>{
  setup([
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    added({id:'fc_2',call_id:'call_2'},{output_index:1}),
    delta({item_id:'fc_1'}),
    delta({item_id:'fc_2'}),
    completed([fn({id:'fc_1',call_id:'call_1'}),fn({id:'fc_2',call_id:'call_2'})]),
  ]);
  const r=await call();
  console.log('EVIDENCE identity 两个独立同名同参调用保留两条',JSON.stringify(r.toolCalls));
  assert.deepEqual(r.toolCalls,[
    {id:'call_1',name:'read_file',arguments:{path:'a.ts'}},
    {id:'call_2',name:'read_file',arguments:{path:'a.ts'}},
  ]);
  assert.equal(requests,1);
});
test('arguments先到且无call_id时保留item_id用于工具回传',async()=>{
  setup([done({item_id:'fc_1'}),completed([fn({id:'fc_1'})])]);
  const r=await call();
  assert.deepEqual(r.toolCalls,[{id:'fc_1',name:'read_file',arguments:{path:'a.ts'}}]);
  assert.equal(requests,1);
});
test('item id与另一工具call id同值仍保留两个独立调用',async()=>{
  setup([
    added({call_id:'shared',arguments:'{"path":"a.ts"}'},{output_index:0}),
    added({id:'shared',call_id:'call_2',arguments:'{"path":"a.ts"}'}),
    completed([fn({call_id:'shared'}),fn({id:'shared',call_id:'call_2'})]),
  ]);
  const r=await call();
  assert.deepEqual(r.toolCalls,[
    {id:'shared',name:'read_file',arguments:{path:'a.ts'}},
    {id:'call_2',name:'read_file',arguments:{path:'a.ts'}},
  ]);
  assert.equal(requests,1);
});
// 负例：身份自相矛盾必须拒绝，且不重试、不继续读取。
test('同index不同item id与call id冲突被拒绝',async()=>{
  await expectConflict('同index不同item id',[
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    added({id:'fc_2',call_id:'call_2'},{output_index:0}),
    completed([]),
  ]);
});
test('同index不同call id冲突被拒绝',async()=>{
  await expectConflict('同index不同call id',[
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    added({id:'fc_1',call_id:'call_2'},{output_index:0}),
    completed([]),
  ]);
});
test('同call id不同item id冲突被拒绝',async()=>{
  await expectConflict('同call id不同item id',[
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    added({id:'fc_2',call_id:'call_1'},{output_index:1}),
    completed([]),
  ]);
});
test('一帧连接两个已存在调用被拒绝',async()=>{
  await expectConflict('一帧连接两个已存在调用',[
    added({id:'fc_1',call_id:'call_1'},{output_index:0}),
    added({id:'fc_2',call_id:'call_2'},{output_index:1}),
    delta({item_id:'fc_1',output_index:1}),
    completed([]),
  ]);
});
test('缺全部身份亦拒绝',async()=>{
  await expectConflict('缺全部身份(added)',[added({}),completed([])]);
  await expectConflict('缺全部身份(delta)',[delta({}),completed([])]);
});
test('别名标识超过4096仍按预算拒绝',async()=>{
  for(const [name,events] of [
    ['别名item id超限',[added({id:'x'.repeat(4097),call_id:'call_1'},{output_index:0}),completed([])]],
    ['别名call id超限',[added({id:'fc_1',call_id:'y'.repeat(4097)},{output_index:0}),completed([])]],
    ['别名item_id超限',[added({id:'fc_1',call_id:'call_1'},{output_index:0}),delta({item_id:'z'.repeat(4097)})]],
  ]){
    setup(events);
    let caught;
    try{await call();}catch(error){caught=error;}
    console.log('EVIDENCE identity',name,'requests='+requests,'cancels='+cancels,'error='+caught?.message);
    assert.ok(caught,`${name} 应拒绝超限标识`);
    assert.match(caught.message,/STREAM_TOOL_CALL_TOO_LARGE/);
    assert.equal(requests,1);
    assert.equal(cancels,1);
  }
});
