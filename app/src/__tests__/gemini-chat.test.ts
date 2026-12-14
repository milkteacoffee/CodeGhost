import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ChatMessage} from '../api/chat';
import type {ToolDefinition} from '../api/toolSchemas';
const storage=new Map<string,string>();
(globalThis as any).localStorage={getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)};
(globalThis as any).window={__CODEGHOST_TEST__:true};
const {streamChatDetailed,streamUnsavedConfigurationProbe}=await import('../api/chat');
const {saveProviderOverride}=await import('../api/providerConfig');
const {readUsageLedger}=await import('../api/usageLedger');
const {accountRequestUsage}=await import('../api/usageAccounting');
const model='gemini-2.5-flash',providerId='gemini',apiKey='synthetic-gemini-key',baseUrl='https://generativelanguage.googleapis.com/v1beta';
saveProviderOverride(providerId,{baseUrl,protocol:'gemini',enabled:true});
const requests:Array<{url:string;body:any;headers:Headers}>=[];let events:unknown[]=[],hang=false;
globalThis.fetch=async(input,init)=>{
  requests.push({url:String(input),body:JSON.parse(String(init?.body)),headers:new Headers(init?.headers)});
  const source=events.map(value=>'data: '+JSON.stringify(value)+'\n\n').join('');
  return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(source));if(!hang)controller.close();}}),{headers:{'content-type':'text/event-stream'}});
};
const localeEnhancement={profile:'off' as const,autoByProvider:true,stacks:[],glossaryOverrides:{}};
const run=(messages:ChatMessage[],tools:ToolDefinition[]=[],signal?:AbortSignal,onDelta:(text:string)=>void=()=>{})=>
  streamChatDetailed(providerId,model,messages,onDelta,signal,tools,apiKey,undefined,undefined,
    {singleProvider:true,maxAttempts:1,skipHealthProbe:true,localeEnhancement,logSessionId:'gemini-integration',
      onRequestCompleted:event=>accountRequestUsage(event,'chat','gemini-integration')});
const frame=(parts:unknown[],finishReason?:string)=>({responseId:'native-response',modelVersion:model,candidates:[{index:0,content:{role:'model',parts},...(finishReason?{finishReason}:{})}]});
const tool:ToolDefinition={name:'read_file',description:'read only',inputSchema:{type:'object',properties:{path:{type:'string'}}}};

test('完整文本请求使用原生路径／认证／流式合同，缓存回执进入原有审计',async()=>{
  requests.length=0;events=[frame([{text:'你好'}]),frame([{text:'，世界'}],'STOP'),
    {usageMetadata:{promptTokenCount:100,candidatesTokenCount:12,thoughtsTokenCount:5,cachedContentTokenCount:90,totalTokenCount:117}}];
  const result=await run([{role:'system',content:'native instructions'},{role:'user',content:'hello'}]);
  assert.equal(requests.length,1);assert.equal(requests[0].url,baseUrl+'/models/'+model+':streamGenerateContent?alt=sse');
  assert.equal(requests[0].headers.get('x-goog-api-key'),apiKey);assert.equal(requests[0].headers.has('authorization'),false);
  assert.deepEqual(requests[0].body.systemInstruction,{parts:[{text:'native instructions'}]});assert.equal(requests[0].body.messages,undefined);
  assert.equal(requests[0].body.generationConfig.maxOutputTokens,undefined);assert.equal(result.text,'你好，世界');
  assert.deepEqual(result.usage,{inputTokens:100,outputTokens:17,cacheReadTokens:90});
  assert.equal(result.audit?.cache?.readTokens,90);assert.equal(result.audit?.reportedModel,model);
  assert.equal(result.audit?.providerReceiptId,'native-response');assert.equal(result.audit?.rawTokens?.thoughts_token_count,5);
  assert.equal(result.audit?.cachePrefix?.state,'recorded');
  assert(!JSON.stringify(result.audit).includes('native instructions'));assert(!JSON.stringify(result.audit).includes(apiKey));
});

test('实际两轮请求保留函数part签名与错误结果，不转换为正文执行',async()=>{
  requests.length=0;events=[frame([{functionCall:{id:'call-1',name:tool.name,args:{path:'test.ts'}},thoughtSignature:'opaque-call-signature'}],'STOP'),
    {usageMetadata:{promptTokenCount:100,candidatesTokenCount:10,cachedContentTokenCount:0}}];
  const first=await run([{role:'user',content:'read'}],[tool]);
  assert.equal(first.toolCalls.length,1);assert.equal(requests[0].body.tools[0].functionDeclarations[0].name,tool.name);
  const messages:ChatMessage[]=[{role:'user',content:'read'},{role:'assistant',content:first.text,reasoningReplay:first.reasoningReplay,
    toolExchange:[{call:first.toolCalls[0],content:'file unavailable',isError:true}]}];
  events=[frame([{text:'文件不可用'}],'STOP'),{usageMetadata:{promptTokenCount:110,candidatesTokenCount:7}}];
  const second=await run(messages,[tool]);assert.equal(second.text,'文件不可用');
  assert.equal(requests.length,2);assert.equal(requests[1].body.contents[1].parts[0].thoughtSignature,'opaque-call-signature');
  assert.deepEqual(requests[1].body.contents[2].parts[0],{functionResponse:{name:tool.name,id:'call-1',response:{error:'file unavailable'}}});
  const before=requests.length;messages[1].toolExchange![0].call.arguments.path='changed.ts';
  await assert.rejects(run(messages,[tool]),/GEMINI_TOOL_HISTORY_UNAVAILABLE/);assert.equal(requests.length,before);
});

test('截断与取消保留已收用量，不能返回完整结果或自动追加请求',async()=>{
  requests.length=0;events=[{...frame([{text:'partial'}],'MAX_TOKENS'),usageMetadata:{promptTokenCount:130,candidatesTokenCount:6,cachedContentTokenCount:100}}];
  await assert.rejects(run([{role:'user',content:'truncate'}]),/STREAM_OUTPUT_INCOMPLETE/);assert.equal(requests.length,1);
  const saved=JSON.stringify(readUsageLedger());assert(saved.includes('cachedContentTokenCount'));assert(saved.includes('130'));
  const stop=new AbortController();requests.length=0;hang=true;events=[{...frame([{text:'cancel partial'}]),usageMetadata:{promptTokenCount:140,candidatesTokenCount:8,cachedContentTokenCount:110}}];
  try{await assert.rejects(run([{role:'user',content:'cancel'}],[],stop.signal,()=>stop.abort(new DOMException('fixture stop','AbortError'))));}
  finally{hang=false;}
  assert.equal(requests.length,1);assert(JSON.stringify(readUsageLedger()).includes('140'));
});

test('未保存配置探测复用原生解析器，不更换端点或走兼容协议',async()=>{
  requests.length=0;events=[frame([{text:'ok'}],'STOP'),{usageMetadata:{promptTokenCount:5,candidatesTokenCount:1}}];
  const result=await streamUnsavedConfigurationProbe({providerId,protocol:'gemini',baseUrl,apiKey},model,[{role:'user',content:'probe'}],[]);
  assert.equal(result.evidence?.events,2);
  assert.equal(result.evidence?.usage?.inputTokens,5);
  assert.equal(result.evidence?.protocol,'gemini');
  assert.equal(result.text,'ok');assert.equal(requests.length,1);assert(requests[0].url.includes(':streamGenerateContent?alt=sse'));
});
