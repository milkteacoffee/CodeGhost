import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {installGlobals} from './headless-run.mjs';
const root=fs.mkdtempSync(path.join(tmpdir(),'codeghost-stream-abort-'));installGlobals(root,true);window.__CODEGHOST_TEST__=true;
const {createPersistentKvFixture}=await import('../src/__tests__/persistent-kv-fixture.ts');
const config=await import('../src/api/providerConfig.ts');
const {consumeSse,streamChatDetailed}=await import('../src/api/chat.ts');
const {classifyProviderFailure}=await import('../src/api/providerHealth.ts');
const {listFailoverTraces,clearFailoverTraces}=await import('../src/api/providerFailover.ts');
const original=window.__TAURI_INTERNALS__.invoke;
const invoke=createPersistentKvFixture(async(c,a)=>c==='get_api_key'?'explicit-stream-fixture-key':original(c,a),new Map());
window.__TAURI_INTERNALS__.invoke=invoke;window.__TAURI__.core.invoke=invoke;
const tools=[{name:'read_file',description:'Read',inputSchema:{type:'object',properties:{path:{type:'string'}}}}];
const off={profile:'off',autoByProvider:true,glossaryOverrides:{},stacks:[]};
const abort=()=>Object.assign(new Error('explicit transport aborted'),{name:'AbortError'});
let transportError=abort;
function broken(chunks,controller){let index=0;return new Response(new ReadableStream({pull(stream){
 if(index<chunks.length){stream.enqueue(new TextEncoder().encode(chunks[index++]));return;}
 if(controller)controller.abort();stream.error(transportError());
}}),{headers:{'content-type':'text/event-stream'}});}
const event=value=>'data: '+JSON.stringify(value)+'\n\n';
const partials={
 openai:{thinking:event({choices:[{delta:{reasoning_content:'thought already received'}}]}),tool:event({choices:[{delta:{tool_calls:[{index:0,id:'partial-tool',type:'function',function:{name:'read_file',arguments:'{"path":"'}}]}}]})},
 anthropic:{thinking:event({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'thought already received'}}),tool:event({type:'content_block_start',index:0,content_block:{type:'tool_use',id:'partial-tool',name:'read_file',input:{}}})},
 responses:{thinking:event({type:'response.reasoning_summary_text.delta',delta:'thought already received'}),tool:event({type:'response.output_item.added',output_index:0,item:{type:'function_call',id:'partial-tool',call_id:'partial-tool',name:'read_file'}})}
};
function success(protocol){const body=protocol==='anthropic'?event({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'fixture success'}})+event({type:'message_stop'}):protocol==='responses'?event({type:'response.output_text.delta',delta:'fixture success'})+event({type:'response.completed',response:{status:'completed'}}):event({choices:[{delta:{content:'fixture success'}}]})+'data: [DONE]\n\n';return new Response(body,{headers:{'content-type':'text/event-stream'}});}
let requests=[],activeProtocol='openai',chunks=[],controller;
function setup(protocol='openai',enabled=true){activeProtocol=protocol;requests=[];controller=undefined;transportError=abort;clearFailoverTraces();
 config.saveProviderOverride('qwen',{enabled:true,protocol,baseUrl:'https://stream-fixture.invalid/v1',models:['first','second'],modelCapabilities:{first:{tools:true,contextTokens:200000},second:{tools:true,contextTokens:200000}}});
 config.saveProviderOverride('deepseek',{enabled:true,protocol:'openai',baseUrl:'https://second-fixture.invalid/v1',models:['last'],modelCapabilities:{last:{tools:true,contextTokens:200000}}});
 config.saveModelRoutingConfig({strategy:'standard',failoverEnabled:enabled,providerOrder:['qwen','deepseek'],modelOrder:{qwen:['first','second'],deepseek:['last']},advanced:{attemptsPerProvider:1}});
 config.resetProviderFailure('qwen');config.resetProviderFailure('deepseek');
}
globalThis.fetch=async(url,init)=>{requests.push({url:String(url),body:JSON.parse(init.body)});return requests.length===1?broken(chunks,controller):success('openai');};
const direct=(patch={},signal)=>streamChatDetailed('qwen','first',[{role:'user',content:'read fixture'}],()=>{},signal,tools,'explicit-stream-fixture-key',undefined,undefined,{localeEnhancement:off,maxAttempts:1,...patch});
test('完整SSE思考数据后传输AbortError必须判流中断，无思考观察器也不重放',async()=>{
 setup();chunks=[partials.openai.thinking];let caught;try{await direct();}catch(e){caught=e;}
 console.log(`EVIDENCE stream-abort thinking:noObserver,requests=${requests.length},models=${requests.map(r=>r.body.model).join('/')},rejected=${Boolean(caught)}`);
 assert.ok(caught,'must reject partial thinking');assert.match(caught.message,/STREAM_/);assert.equal(classifyProviderFailure(caught,false).kind,'stream');assert.equal(requests.length,1);
});
for(const protocol of ['openai','anthropic','responses']){
 test(`${protocol}思考与工具片段无观察器，传输AbortError不换模型不重复请求`,async()=>{
  for(const kind of ['thinking','tool']){setup(protocol);chunks=[partials[protocol][kind]];await assert.rejects(direct(),/STREAM_/);assert.equal(requests.length,1);assert.equal(requests[0].body.model,'first');}
 });
}
test('未完整JSON分片、只有data行或心跳字节时也保守保留已读流事实',async()=>{
 for(const fragment of ['data: {"choices":[', 'data: {"choices":[]}\n', ': heartbeat\n\n']){
  setup();chunks=[fragment];await assert.rejects(direct(),/STREAM_/);assert.equal(requests.length,1);
 }
});
test('读取任何字节前的传输AbortError仍走已有授权网络恢复',async()=>{
 setup();chunks=[];const result=await direct();assert.equal(result.text,'fixture success');assert.equal(requests.length,2);assert.equal(result.providerId,'deepseek');
 const trace=listFailoverTraces()[0];assert.ok(trace.attempts.some(a=>a.kind==='network'));assert.equal(trace.switched,true);
});
test('调用方真实取消保留AbortError不记供应商故障，即使已读取思考或工具',async()=>{
 for(const fragment of [partials.openai.thinking,partials.openai.tool]){setup();chunks=[fragment];controller=new AbortController();await assert.rejects(direct({},controller.signal),e=>e.name==='AbortError');assert.equal(requests.length,1);assert.equal(config.getFailureCount('qwen'),0);}
});
test('经济同站升级和probe同样拒绝已有字节的AbortError，不新增请求',async()=>{
 for(const patch of [{requireDeclaredCapabilities:true,economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}}},{probe:true}]){
  setup();chunks=[partials.openai.thinking];await assert.rejects(direct(patch),/STREAM_/);assert.equal(requests.length,1);
 }
});
test('普通无输出断流与用户信号在consumeSse层可区分，保留错误详情',async()=>{
 await assert.rejects(consumeSse(broken([]),()=>{}),e=>e.name==='AbortError');
 await assert.rejects(consumeSse(broken(['data: {}\n\n']),()=>{}),e=>e.name!=='AbortError'&&e.message.includes('explicit transport aborted'));
 const c=new AbortController();await assert.rejects(consumeSse(broken(['data: {}\n\n'],c),()=>{},c.signal),e=>e.name==='AbortError');
});
for(const protocol of ['openai','anthropic','responses'])test(`${protocol}无字节TypeError可走已授权恢复，收到字节后相同错误禁止重放`,async()=>{
 setup(protocol);chunks=[];transportError=()=>new TypeError('fetch failed socket reset');let result,caught;try{result=await direct();}catch(e){caught=e;}
 console.log(`EVIDENCE zero-byte ${protocol}:requests=${requests.length},rejected=${Boolean(caught)},model=${result?.model??''}`);
 assert.equal(caught,undefined);assert.equal(requests.length,2);assert.equal(result.providerId,'deepseek');assert.equal(listFailoverTraces()[0].attempts[0].kind,'network');
 setup(protocol);chunks=[partials[protocol].thinking];transportError=()=>new TypeError('fetch failed socket reset');await assert.rejects(direct(),/STREAM_INTERRUPTED/);assert.equal(requests.length,1);
});
test('无字节其他传输错误不按伪API消息触发经济升级，probe及未授权队列不增加目标',async()=>{
 for(const error of [new Error('connection reset'),new Error('API_404: model_not_found'),new Error('API_429: quota exhausted'),new Error('TLS certificate failed')]){
  setup();chunks=[];transportError=()=>error;await assert.rejects(direct({requireDeclaredCapabilities:true,economyUpgrade:{from:{providerId:'qwen',model:'first'},to:{providerId:'qwen',model:'second'}}}),e=>{assert.match(e.message,/TRANSPORT_/);assert.equal(classifyProviderFailure(e).code,0);return true;});assert.equal(requests.length,1);
 }
 for(const enabled of [false,true]){setup('openai',enabled);chunks=[];transportError=()=>new TypeError('fetch failed');await assert.rejects(direct({probe:enabled}),/TRANSPORT_/);assert.equal(requests.length,1);}
});
test('无字节正常EOF和明确流错误仍禁止恢复，任意调用方取消原因不记健康',async()=>{
 for(const error of [new Error('STREAM_IDLE_TIMEOUT'),new Error('STREAM_INVALID_EVENT')]){setup();chunks=[];transportError=()=>error;await assert.rejects(direct(),e=>e.message===error.message);assert.equal(requests.length,1);}
 setup();globalThis.fetch=async(url,init)=>{requests.push({body:JSON.parse(init.body)});return new Response('');};try{await assert.rejects(direct(),/STREAM_EMPTY_RESPONSE/);assert.equal(requests.length,1);}finally{globalThis.fetch=async(url,init)=>{requests.push({url:String(url),body:JSON.parse(init.body)});return requests.length===1?broken(chunks,controller):success('openai');};}
 for(const reason of [new Error('explicit caller reason'),'explicit string stop']){setup();chunks=[];const c=new AbortController();globalThis.fetch=async(url,init)=>{requests.push({body:JSON.parse(init.body)});return new Response(new ReadableStream({pull(){c.abort(reason);return new Promise(()=>{});}}));};try{await assert.rejects(direct({},c.signal),e=>e===reason);assert.equal(requests.length,1);assert.equal(config.getFailureCount('qwen'),0);}finally{globalThis.fetch=async(url,init)=>{requests.push({url:String(url),body:JSON.parse(init.body)});return requests.length===1?broken(chunks,controller):success('openai');};}}
});
test('完整正常流及分片多字节解码仍只处理一次，终止后不读后续错误',async()=>{
 setup();const content=event({choices:[{delta:{content:'中文正常'}}]})+'data: [DONE]\n\n';let count=0;const seen=[];
 await consumeSse(broken([content.slice(0,12),content.slice(12)]),e=>{count++;seen.push(e);});assert.equal(count,1);assert.equal(seen[0].choices[0].delta.content,'中文正常');
});

test('失败断流保留供应商已回传用量，不把已知费用丢进零用量', async () => {
  setup('openai', false);
  chunks = [event({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 7 } })];
  const receipts = [];
  await assert.rejects(direct({ onRequestCompleted: value => receipts.push(value) }), /STREAM_/);
  assert.equal(requests.length, 1);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].outcome, 'failure');
  assert.equal(receipts[0].retryAttempt, 0);
  assert.deepEqual(receipts[0].usage, { inputTokens: 90, outputTokens: 7 });
});
test('取消先记录已知用量，后续清理回调不能重复计费', async () => {
  setup('openai', false);
  const cancel = new AbortController();
  const receipts = [];
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async () => new Response(new ReadableStream({ start(stream) {
    stream.enqueue(new TextEncoder().encode(event({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 4 } })
      + event({ choices: [{ delta: { content: 'cancel after the usage event has been parsed' } }] })));
  } }), { headers: { 'content-type': 'text/event-stream' } });
  try {
    await assert.rejects(streamChatDetailed('qwen', 'first', [{ role: 'user', content: 'fixture' }], () => cancel.abort(),
      cancel.signal, [], 'explicit-stream-fixture-key', undefined, undefined,
      { localeEnhancement: off, maxAttempts: 1, onRequestCompleted: value => receipts.push(value) }), error => error.name === 'AbortError');
  } finally { globalThis.fetch = fetchBefore; }
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].outcome, 'cancelled');
  assert.deepEqual(receipts[0].usage, { inputTokens: 80, outputTokens: 4 });
});
test('故障切换的实际追加请求保留重试序号，首次请求不冒充重试', async () => {
  setup(); chunks = [];
  const receipts = [];
  const result = await direct({ onRequestCompleted: value => receipts.push(value) });
  assert.deepEqual(receipts.map(value => value.retryAttempt), [0, 1]);
  assert.equal(result.retryAttempt, 1);
});
