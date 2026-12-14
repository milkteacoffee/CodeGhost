import assert from 'node:assert/strict';
import {test} from 'node:test';
import {geminiMessageHistory,geminiStreamEndpoint,readGeminiPart} from '../api/geminiWire';
import {createGeminiResponse} from '../api/geminiResponse';
import {createTokenUsageTracker} from '../api/tokenUsage';
import {nativeToolDefinitions,nativeToolFootprint} from '../api/modelToolWire';
import {buildModelEndpoint} from '../api/providerConfig';
import {traceRequestBody} from '../api/modelTraceRedaction';
import {rawProviderTokens,restoreRequestAudit} from '../api/requestAudit';
import {requestGeminiCatalog} from '../api/geminiCatalog';
import type {ChatMessage} from '../api/chat';
import type {ToolDefinition} from '../api/toolSchemas';

const target={providerId:'gemini',model:'gemini-2.5-flash'};
const tool:ToolDefinition={name:'read_file',description:'read only',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}};
const event=(parts:unknown[],finishReason?:string)=>({candidates:[{index:0,content:{role:'model',parts},...(finishReason?{finishReason}:{})}]});

test('原生地址不混用兼容协议，不接收模型路径／查询注入',()=>{
  assert.equal(buildModelEndpoint('https://generativelanguage.googleapis.com/v1beta','gemini'),'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(buildModelEndpoint('https://generativelanguage.googleapis.com/v1beta/openai','gemini'),'');
  const base=buildModelEndpoint('https://generativelanguage.googleapis.com/v1beta','gemini');
  assert.equal(geminiStreamEndpoint(base,target.model),base+'/'+target.model+':streamGenerateContent?alt=sse');
  for(const model of ['../other','models/gemini-x','gemini-x?key=secret','gemini-x:generateContent'])assert.throws(()=>geminiStreamEndpoint(base,model));
});

test('工具目录保持JSON Schema与稳定顺序，实际包装字节进入上下文预算',()=>{
  const definitions=nativeToolDefinitions([tool],'gemini');
  assert.deepEqual(definitions,[{name:tool.name,description:tool.description,parametersJsonSchema:tool.inputSchema}]);
  const footprint=nativeToolFootprint([tool],'gemini');
  assert.equal(footprint.bytes,new TextEncoder().encode(JSON.stringify([{functionDeclarations:definitions}])).byteLength);
  assert(footprint.framingTokens>0);assert.equal(footprint.entries[0].name,tool.name);
});

test('原生part、思考签名与函数结果成对回传，宿主补ID不伪造成供应商ID',()=>{
  const parser=createGeminiResponse({...target,tools:1,onDelta:()=>{}});
  const original=[{text:'brief',thought:true,thoughtSignature:'opaque-signature'},
    {functionCall:{name:'read_file',args:{path:'test.ts'}},thoughtSignature:'call-signature'}];
  parser.observe(event(original,'STOP'));const result=parser.finish();const call=result.toolCalls[0];
  assert.match(call.id,/^[a-f0-9-]{36}$/);
  const messages:ChatMessage[]=[{role:'system',content:'instructions'},{role:'user',content:'request'},
    {role:'assistant',content:result.text,reasoningReplay:result.reasoningReplay,toolExchange:[{call,content:'file contents',isError:false}]}];
  const wire=geminiMessageHistory(messages,target);
  assert.deepEqual(wire.contents[1],{role:'model',parts:original});
  assert.deepEqual(wire.contents[2],{role:'user',parts:[{functionResponse:{name:'read_file',response:{output:'file contents'}}}]});
  assert.deepEqual(wire.systemInstruction,{parts:[{text:'instructions'}]});
  assert.throws(()=>geminiMessageHistory(messages,{...target,model:'gemini-other'}),/GEMINI_TOOL_HISTORY_UNAVAILABLE/);
  const changed=structuredClone(messages);changed[2].toolExchange![0].call.arguments.path='other.ts';
  assert.throws(()=>geminiMessageHistory(changed,target),/GEMINI_TOOL_HISTORY_UNAVAILABLE/);
  assert.deepEqual(result.reasoningReplay.geminiParts,original);
});

test('供应商调用ID保持准确，错误结果使用error，不执行正文伪调用',()=>{
  const parser=createGeminiResponse({...target,tools:1,onDelta:()=>{}});
  parser.observe(event([{functionCall:{id:'provider-call',name:'read_file',args:{}},thoughtSignature:'opaque'}],'STOP'));
  const result=parser.finish();assert.equal(result.toolCalls[0].id,'provider-call');
  const wire=geminiMessageHistory([{role:'assistant',content:'',reasoningReplay:result.reasoningReplay,
    toolExchange:[{call:result.toolCalls[0],content:'failed',isError:true}]}],target);
  assert.deepEqual(wire.contents[1].parts,[{functionResponse:{id:'provider-call',name:'read_file',response:{error:'failed'}}}]);
  const fake=createGeminiResponse({...target,tools:1,onDelta:()=>{}});fake.observe(event([{text:'```tool_call\n{"name":"exec_command"}\n```'}],'STOP'));
  assert.throws(()=>fake.finish(),/NON_NATIVE_TOOL_CALL/);
});

test('缺失结束、非STOP、多候选、工具分段、重复ID和未知输出均失败关闭',()=>{
  const parser=()=>createGeminiResponse({...target,tools:1,onDelta:()=>{}});
  const unfinished=parser();unfinished.observe(event([{text:'partial'}]));assert.throws(()=>unfinished.finish(),/STREAM_INCOMPLETE/);
  for(const reason of ['MAX_TOKENS','SAFETY','RECITATION','MALFORMED_FUNCTION_CALL','CONTINUATION'])assert.throws(()=>parser().observe(event([{text:'partial'}],reason)),/STREAM_OUTPUT_INCOMPLETE/);
  assert.throws(()=>parser().observe({candidates:[{},{}]}),/单候选/);
  for(const part of [{inlineData:{data:'x',mimeType:'image/png'}},{functionCall:{name:'f',partialArgs:[]}},{functionCall:{name:'f',args:[]}},
    {text:'x',functionCall:{name:'f'}},{text:5},{thoughtSignature:'x'.repeat(262145)}])assert.throws(()=>readGeminiPart(part));
  const duplicate=parser();duplicate.observe(event([{functionCall:{id:'same',name:'f'}}]));
  assert.throws(()=>duplicate.observe(event([{functionCall:{id:'same',name:'f'}}])),/重复/);
  const ended=parser();ended.observe(event([{text:'done'}],'STOP'));assert.throws(()=>ended.observe(event([{text:'late'}])),/STREAM_OUTPUT_AFTER_FINISH/);
});

test('累计用量不重加缓存，思考与服务工具输入单独合计且失败保留已收事实',()=>{
  const tracker=createTokenUsageTracker('gemini');
  tracker.read({promptTokenCount:100,candidatesTokenCount:10,cachedContentTokenCount:90,thoughtsTokenCount:20,toolUsePromptTokenCount:5});
  tracker.read({candidatesTokenCount:12});tracker.read({thoughtsTokenCount:21});tracker.finish();
  assert.deepEqual(tracker.snapshot(),{inputTokens:105,outputTokens:33,cacheReadTokens:90});
  assert.equal(tracker.cacheSnapshot().readTokens,90);
  assert.throws(()=>tracker.read({promptTokenCount:-1}),/STREAM_INVALID_USAGE/);
  const parser=createGeminiResponse({...target,tools:0,onDelta:()=>{}});
  assert.throws(()=>parser.observe({...event([{text:'partial'}],'MAX_TOKENS'),usageMetadata:{promptTokenCount:100,candidatesTokenCount:5,cachedContentTokenCount:80}}));
  assert.deepEqual(parser.usage.snapshot(),{inputTokens:100,outputTokens:5,cacheReadTokens:80});
  const raw=rawProviderTokens({promptTokenCount:100,thoughtsTokenCount:20,toolUsePromptTokenCount:5,cachedContentTokenCount:80});
  assert.deepEqual(raw,{prompt_token_count:100,thoughts_token_count:20,tool_use_prompt_token_count:5,cached_content_token_count:80});
  const audit=restoreRequestAudit({...target,selectedProviderId:target.providerId,selectedModel:target.model,routeReason:'selected',outcome:'success',retryAttempt:0,rawTokens:raw});
  assert.deepEqual(audit?.rawTokens,raw);
});

test('Trace内容模式仍排除原生思考与不透明签名，媒体不进入诊断',()=>{
  const trace=traceRequestBody(JSON.stringify({contents:[{role:'model',parts:[{text:'private-thought',thought:true,thoughtSignature:'private-signature'},
    {text:'public-text',thoughtSignature:'private-signature-2'},{inlineData:{mimeType:'image/png',data:'private-image'}}]}]}),true,[]);
  const serialized=JSON.stringify(trace);assert(!serialized.includes('private-'));assert(serialized.includes('public-text'));
});

test('原生目录使用同源分页与专用认证，仅返回支持generateContent的模型',async()=>{
  const urls:string[]=[],request={providerId:'gemini',directoryProviderId:'gemini',protocol:'gemini' as const,
    baseUrl:'https://generativelanguage.googleapis.com/v1beta',apiKey:'synthetic-key',headers:{}};
  const models=await requestGeminiCatalog(request,async(input,init)=>{
    urls.push(input);assert.equal(new Headers(init.headers).get('x-goog-api-key'),'synthetic-key');assert.equal(new Headers(init.headers).has('authorization'),false);
    return Response.json(urls.length===1?{models:[{name:'models/gemini-test',supportedGenerationMethods:['generateContent'],inputTokenLimit:32000,outputTokenLimit:4096},
      {name:'models/embed-test',supportedGenerationMethods:['embedContent']}],nextPageToken:'next/+=='}:{models:[]});
  });
  assert.equal(urls.length,2);assert.equal(new URL(urls[1]).searchParams.get('pageToken'),'next/+==');
  assert.deepEqual(models,[{id:'gemini-test',capabilities:{contextTokens:32000,maxOutputTokens:4096}}]);
  await assert.rejects(requestGeminiCatalog(request,async()=>Response.json({models:[],nextPageToken:'repeat'})),/分页/);
});
