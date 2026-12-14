import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeToolDefinitions,nativeToolFootprint,stableToolDefinitions,type ToolWireProtocol} from '../api/modelToolWire';
import {estimateTextTokens} from '../api/textTokenEstimate';
const tool={name:'read_fixture',description:'合成只读工具',inputSchema:{type:'object',properties:{z:{type:'string'},a:{enum:['z','a']}}}};
test('三个协议使用原生字段，不混用Chat包装、Responses或Messages目录',()=>{
  assert.deepEqual(nativeToolDefinitions([tool],'openai'),[{type:'function',function:{name:tool.name,description:tool.description,parameters:stableToolDefinitions([tool])[0].inputSchema}}]);
  assert.equal(nativeToolDefinitions([tool],'responses')[0].name,tool.name);assert.equal(nativeToolDefinitions([tool],'responses')[0].function,undefined);
  assert.ok(nativeToolDefinitions([tool],'anthropic')[0].input_schema);assert.equal(nativeToolDefinitions([tool],'anthropic')[0].parameters,undefined);
});
test('授权集合保持、Schema键稳定且不修改调用方或数组次序',()=>{
  const before=structuredClone(tool),other={...tool,name:'a_fixture'};
  assert.deepEqual(nativeToolDefinitions([tool,other],'openai'),nativeToolDefinitions([other,tool],'openai'));
  assert.deepEqual(tool,before);assert.deepEqual((stableToolDefinitions([tool])[0].inputSchema as typeof tool.inputSchema).properties.a.enum,['z','a']);
  assert.equal(nativeToolDefinitions([tool],'responses').length,1);assert.throws(()=>nativeToolDefinitions([tool,tool],'openai'),/MODEL_DUPLICATE_TOOL_NAME/);
});
test('UTF8字节精确匹配实际目录，原生包装与数组开销进入保守估算',()=>{
  for(const protocol of ['openai','responses','anthropic'] as ToolWireProtocol[]){
    const wire=JSON.stringify(nativeToolDefinitions([tool,{...tool,name:'mcp_fixture'}],protocol)),footprint=nativeToolFootprint([tool,{...tool,name:'mcp_fixture'}],protocol);
    assert.equal(footprint.bytes,new TextEncoder().encode(wire).byteLength);assert.ok(footprint.estimatedTokens>=estimateTextTokens(wire));assert.ok(footprint.framingTokens>0);
  }
});
test('空目录保持零，不为省体积截断描述或静默丢工具',()=>{
  assert.deepEqual(nativeToolFootprint([],'responses'),{entries:[],framingTokens:0,bytes:0,estimatedTokens:0});
  const description='synthetic'.repeat(10000);assert.equal(nativeToolDefinitions([{...tool,description}],'responses')[0].description,description);
  assert.throws(()=>nativeToolDefinitions([tool],'unknown' as ToolWireProtocol),/MODEL_TOOL_PROTOCOL_UNSUPPORTED/);
});
