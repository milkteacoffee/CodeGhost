import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureContextUsage, validContextUsage } from '../api/contextUsage';
import type { ChatMessage } from '../api/chat';
import type { ToolDefinition } from '../api/toolSchemas';

test('工具定义、输入、结果独立度量，分类合计不重复计数',()=>{
  const tools:ToolDefinition[]=[{name:'mcp_fixture',description:'合成只读工具',inputSchema:{type:'object',properties:{}}}];
  const messages:ChatMessage[]=[{role:'assistant',content:'',toolExchange:[{call:{id:'synthetic-call',name:'mcp_fixture',arguments:{query:'合成查询'}},content:'合成结果'.repeat(20),isError:false}]}];
  const usage=measureContextUsage(messages,tools),without=measureContextUsage(messages,[]);
  assert.ok(usage.toolBreakdown!.definitions>0);assert.ok(usage.toolBreakdown!.inputs>0);assert.ok(usage.toolBreakdown!.results>0);
  assert.equal(usage.estimatedTotal-without.estimatedTotal,usage.toolBreakdown!.definitions);
  assert.equal(usage.categories.mcpTools,Object.values(usage.toolBreakdown!).reduce((sum,count)=>sum+count,0));
  assert.equal(usage.toolBreakdown!.inputs,without.toolBreakdown!.inputs);
  assert.ok(validContextUsage(usage));
});
test('空定义不伪造工具用量，坏或超过上下文的明细不能恢复',()=>{
  const usage=measureContextUsage([],[]);
  assert.deepEqual(usage.toolBreakdown,{definitions:0,inputs:0,results:0});assert.ok(validContextUsage(usage));
  assert.equal(validContextUsage({...usage,toolBreakdown:{definitions:-1,inputs:0,results:0}}),false);
  assert.equal(validContextUsage({...usage,toolBreakdown:{definitions:1,inputs:0,results:0}}),false);
});
