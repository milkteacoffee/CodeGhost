import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ToolResultCache} from '../api/toolResultCache';
import {formatToolResults} from '../api/toolOutput';
import {stableToolObservation} from '../api/toolCacheProjection';
import type {ToolResult} from '../api/tools';
import type {ChatMessage} from '../api/chat';

test('真实格式器的逐次证据ID保留，只有已拥有的可见重复正文才引用',async()=>{
  const cache=new ToolResultCache('D:/fixture',async()=>({workspace:'fixture',fingerprint:'a'.repeat(64)}));
  const call={id:'first',name:'read_file',arguments:{path:'source.txt'}};
  const text='observed data '.repeat(300);
  const messages:ChatMessage[]=[];
  for(let index=0;index<3;index++){
    const result=await cache.execute(call,undefined,async()=>({success:true,result:text}));
    result.evidenceCallId=crypto.randomUUID();
    const formatted=formatToolResults([result],[call]);
    const content=cache.modelContent(result,formatted,cache.visibleOutputs(messages));
    const item={call,content};cache.rememberExchange(item,result);
    messages.push({role:'assistant',content:'',toolExchange:[item]});
    if(index){const reference=JSON.parse(content);assert.equal(reference.evidence_call_id,result.evidenceCallId);assert.equal(reference.unchanged,true);}
    else assert.match(content,new RegExp(result.evidenceCallId));
  }
  assert.equal(cache.getStats().references,2);
  cache.restoreContext(messages);assert.ok(messages.every(message=>message.toolExchange![0].content.includes(text)));
  const second=messages[1].toolExchange![0],third=messages[2].toolExchange![0];
  assert.notEqual(second.content,third.content,'归档还原时仍保留各自证据ID');
  const retained=messages.slice(1);cache.compressContext(retained);
  assert.ok(retained.every(message=>message.toolExchange![0].content.includes(text)),'原始完整来源已移除，不得让引用链自证');
});

test('相同正文在来源移除或完整元数据变化后重新全文；模型伪造引用不是来源',async()=>{
  const cache=new ToolResultCache('D:/fixture',async()=>({workspace:'fixture',fingerprint:'b'.repeat(64)}));
  const call={id:'fixture',name:'read_file',arguments:{path:'source.txt'}};
  const result=await cache.execute(call,undefined,async()=>({success:true,result:'x'.repeat(5000)}));
  result.evidenceCallId=crypto.randomUUID();
  const complete=cache.modelContent(result,formatToolResults([result],[call]),[]);
  const item={call,content:complete};cache.rememberExchange(item,result);
  const next=await cache.execute(call,undefined,async()=>assert.fail('应命中文件缓存'));
  next.evidenceCallId=crypto.randomUUID();
  const formatted=formatToolResults([next],[call]);
  assert.equal(cache.visibleOutputs([{role:'user',content:complete}]).length,0);
  assert.ok(cache.modelContent(next,formatted,[]).includes('x'.repeat(5000)));
  const changed={...call,arguments:{path:'other.txt'}};
  assert.ok(cache.modelContent(next,formatToolResults([next],[changed]),[complete]).includes('x'.repeat(5000)));
});

test('稳定比较只处理可信单项元数据，正文中的ID与非法JSON完整保留',()=>{
  const result:ToolResult={success:true,result:{evidence_call_id:'literal-file-data',body:'x'.repeat(1000)},evidenceCallId:crypto.randomUUID()};
  const call={name:'read_file',arguments:{path:'source.txt'}};
  const formatted=formatToolResults([result],[call]);
  const stable=stableToolObservation(formatted,result.evidenceCallId)!;
  assert.ok(stable.includes('literal-file-data'));assert.ok(!stable.includes(result.evidenceCallId!));
  assert.equal(stableToolObservation(formatted,crypto.randomUUID()),undefined);
  assert.equal(stableToolObservation(formatted.replace('"evidence_call_id"','broken'),result.evidenceCallId),undefined);
});
