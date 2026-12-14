import assert from 'node:assert/strict';
import {test} from 'node:test';
import {measureContextUsage,sessionContextUsage,validContextUsage} from '../api/contextUsage';
import {nativeToolDefinitions,nativeToolFootprint,type ToolWireProtocol} from '../api/modelToolWire';
const tools=[{name:'read_fixture',description:'合成文件读取',inputSchema:{type:'object',properties:{path:{type:'string'}}}},
  {name:'mcp_fixture',description:'合成MCP读取',inputSchema:{type:'object',properties:{query:{type:'string'}}}}];
test('原生包装、数组分隔与UTF8字节进入实际目标预算，分类不重复计算',()=>{
  for(const protocol of ['openai','responses','anthropic'] as ToolWireProtocol[]){
    const target={providerId:'fixture',model:'synthetic',protocol},usage=measureContextUsage([],tools,target),footprint=nativeToolFootprint(tools,protocol);
    assert.equal(usage.estimatedTotal,footprint.estimatedTokens);assert.equal(usage.categories.other,footprint.framingTokens);
    assert.equal(usage.nativeTools?.bytes,new TextEncoder().encode(JSON.stringify(nativeToolDefinitions(tools,protocol))).byteLength);
    assert.equal(usage.nativeTools?.protocol,protocol);assert.equal(usage.nativeTools?.count,2);
    assert.equal(usage.toolBreakdown?.definitions,footprint.entries.reduce((sum,row)=>sum+row.tokens,0));
    assert.equal(usage.estimatedTotal,Object.values(usage.categories).reduce((sum,n)=>sum+n,0));assert.ok(validContextUsage(usage));
  }
});
test('缺少实际目标不猜协议，撤权后目录及预算同步缩小',()=>{
  const unknown=measureContextUsage([],tools);assert.equal(unknown.nativeTools,undefined);
  const target={providerId:'fixture',model:'synthetic',protocol:'openai' as const};
  const original=measureContextUsage([],tools,target),restricted=measureContextUsage([],[tools[0]],target),empty=measureContextUsage([],[],target);
  assert.ok(restricted.estimatedTotal<original.estimatedTotal);assert.ok(restricted.nativeTools!.bytes<original.nativeTools!.bytes);
  assert.equal(empty.estimatedTotal,0);assert.equal(empty.nativeTools,undefined);
});
test('已知协议开销随会话恢复，未保留的历史不伪造原生目录',()=>{
  const usage=measureContextUsage([],tools,{providerId:'fixture',model:'synthetic',protocol:'responses'});
  const retained=sessionContextUsage(usage,{messages:[{t:'user',text:'合成任务'}]})!;
  assert.deepEqual(retained.nativeTools,usage.nativeTools);assert.ok(validContextUsage(retained));
  assert.equal(sessionContextUsage(undefined,{messages:[{t:'user',text:'合成任务'}]})?.nativeTools,undefined);
});
test('恢复拒绝无效字节、不同协议和超过总上下文的原生估算',()=>{
  const usage=measureContextUsage([],tools,{providerId:'fixture',model:'synthetic',protocol:'responses'});
  for(const patch of [{bytes:-1},{count:1.5},{protocol:'anthropic'},{estimatedTokens:usage.estimatedTotal+1},{bytes:0}])assert.equal(validContextUsage({...usage,nativeTools:{...usage.nativeTools!,...patch} as typeof usage.nativeTools}),false);
});
