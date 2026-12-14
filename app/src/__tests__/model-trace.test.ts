import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceEndpoint, traceRequestBody, traceSecrets, TRACE_BODY_LIMIT } from '../api/modelTraceRedaction';
import { modelTraceFetch } from '../api/modelTraceTransport';
import { configureModelTrace, exportModelTrace, getModelTraceStatus, modelTraceHealth, recordModelTraceResult, subscribeModelTrace, type ModelTraceEvent } from '../api/modelTrace';
import { createPersistentKvFixture } from './persistent-kv-fixture';

let mode = 'off';
let failWrite = false;
let afterAppend: (() => void) | undefined;
let failPolicy = false;
let lastExport: Record<string, unknown> | undefined;
const events: ModelTraceEvent[] = [];
const storage = new Map<string,string>();
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'model_trace_policy') { if (failPolicy) throw new Error('fixture-policy'); return { mode, retentionDays: 30 }; }
  if (command === 'model_trace_status') return { mode, retentionDays: 30, fileCount: events.length };
  if (command === 'configure_model_trace') { mode = (args!.policy as { mode: string }).mode; return { mode, retentionDays: 30 }; }
  if (command === 'export_model_trace') { lastExport = args; return { events: events.length, bytes: 100 }; }
  if (command === 'append_model_trace') { if (failWrite) throw new Error('fixture-storage-failure'); events.push(structuredClone(args!.event as ModelTraceEvent)); afterAppend?.(); return; }
  if (command === 'get_api_key') return 'fixture-key';
  return null;
});
Object.assign(globalThis, { localStorage: { getItem: (key:string) => storage.get(key) ?? null, setItem:(key:string,value:string) => storage.set(key,value), removeItem:(key:string) => storage.delete(key) },
  window: Object.assign(new EventTarget(),{ __CODEGHOST_TEST__:true, __TAURI_INTERNALS__:{invoke} }) });

test('默认关闭不写事件、不读取响应、不改变请求或响应对象', async () => {
  mode='off'; events.length=0; const response=new Response('unchanged'); let sends=0;
  const result=await modelTraceFetch('https://fixture.invalid/v1/chat/completions',{method:'POST',body:'{}'},async()=>{ sends++; return response; });
  assert.equal(result,response); assert.equal(sends,1); assert.equal(events.length,0); assert.equal(await result.text(),'unchanged');
});
test('仅元数据不保存提示词，按真实读取记录传输与HTTP错误', async () => {
  mode='metadata'; events.length=0;
  const result=await modelTraceFetch('https://fixture.invalid/v1/chat/completions?api_key=private', {method:'POST',body:JSON.stringify({messages:[{role:'user',content:'BUSINESS_PRIVATE'}]})},
    async()=>new Response('failure body',{status:429,headers:{'x-request-id':'upstream-429'}}),{sessionId:'session-1',requestId:'reservation-1'});
  assert.equal(events.length,2); assert.equal(result.status,429); assert.equal(await result.text(),'failure body');
  assert.deepEqual(events.map(event=>event.phase),['request','headers','transport-end']);
  assert.equal(events[0].bodyState,'metadata-only'); assert.equal(events[1].upstreamRequestId,'upstream-429');
  assert.equal(events[2].outcome,'completed'); assert.equal(events[2].responseBytes,12);
  assert.doesNotMatch(JSON.stringify(events),/BUSINESS_PRIVATE|private|failure body/);
});
test('正文采集移除已知认证、原生思考、媒体并保留任务和工具参数', () => {
  const key='company-secret-fixture'; const secrets=traceSecrets('https://user:pass@fixture.invalid/v1?api_key=query-fixture',{Authorization:'Bearer '+key,'x-api-key':key});
  const result=traceRequestBody(JSON.stringify({model:'fixture',messages:[{role:'user',content:'任务 ' +key+' query-fixture'}, {role:'assistant',reasoning_content:'NATIVE_THINKING',tool_calls:[{function:{name:'read_file',arguments:'{"path":"demo.ts"}'}}]}],
    api_key:key,input:[{type:'reasoning',encrypted_content:'NATIVE_ENCRYPTED'}],image_url:{url:'data:image/png;base64,MEDIA'},max_tokens:100}),true,secrets);
  const serialized=JSON.stringify(result); assert.doesNotMatch(serialized,/company-secret|query-fixture|NATIVE_THINKING|NATIVE_ENCRYPTED|base64,MEDIA/);
  assert.match(serialized,/demo.ts|max_tokens|REDACTED/); assert.equal(result.bodyState,'redacted-json');
  assert.deepEqual(traceEndpoint('https://user:pass@fixture.invalid/v1/messages?key=secret'),{endpoint:'https://fixture.invalid',operation:'messages'});
});
test('超限与非JSON明确标记，不截断后冒充完整正文', () => {
  assert.equal(traceRequestBody('x'.repeat(TRACE_BODY_LIMIT+1),true,[]).bodyState,'omitted-size-limit');
  assert.equal(traceRequestBody(new FormData(),true,[]).bodyState,'omitted-non-json');
  assert.equal(traceRequestBody('not-json',true,[]).bodyState,'omitted-non-json');
});
test('流式不预读，取消向上传播且只记一次结束；网络错误不伪装成功', async () => {
  mode='content'; events.length=0; let pulls=0; let cancelled=0;
  const stream=new ReadableStream<Uint8Array>({pull(controller){pulls++;controller.enqueue(new TextEncoder().encode('fragment'));},cancel(){cancelled++;}},{highWaterMark:0});
  const response=await modelTraceFetch('https://fixture.invalid/v1/responses',{method:'POST',body:'{}'},async()=>new Response(stream));
  assert.equal(pulls,0); const reader=response.body!.getReader(); assert.equal(new TextDecoder().decode((await reader.read()).value),'fragment');
  await reader.cancel(); assert.equal(pulls,1); assert.equal(cancelled,1); assert.equal(events.filter(event=>event.phase==='transport-end').length,1); assert.equal(events.at(-1)!.outcome,'cancelled');
  await assert.rejects(modelTraceFetch('https://fixture.invalid/v1/responses',{method:'POST',body:'{}'},async()=>{throw new Error('NETWORK_FIXTURE');}),/NETWORK_FIXTURE/);
  assert.equal(events.at(-1)!.outcome,'error');
});
test('采集写入故障不重发模型请求，并暴露未保存计数', async () => {
  mode='content'; failWrite=true; let sends=0; const before=modelTraceHealth().droppedEvents;
  try { const response=await modelTraceFetch('https://fixture.invalid/v1/messages',{method:'POST',body:'{}'},async()=>{sends++;return new Response('ok');}); assert.equal(await response.text(),'ok'); } finally {failWrite=false;}
  assert.equal(sends,1); assert(modelTraceHealth().droppedEvents>before); assert.match(modelTraceHealth().error!,/未保存/);
});
test('同一会话多轮与重试各有独立Trace，用量结果按请求关联', async () => {
  mode='metadata'; events.length=0;
  for(const traceId of ['attempt-1','attempt-2']) { const context={traceId,sessionId:'session-1',requestId:traceId}; const response=await modelTraceFetch('https://fixture.invalid/v1/chat/completions',{method:'POST',body:'{}'},async()=>new Response('ok'),context); await response.text(); await recordModelTraceResult(context,{outcome:'success',usage:{inputTokens:100,outputTokens:20}}); }
  assert.equal(new Set(events.map(event=>event.traceId)).size,2); assert(events.every(event=>event.context.sessionId==='session-1'));
  assert.equal(events.filter(event=>event.phase==='result'&&event.inputTokens===100).length,2);
});
test('实际聊天请求记录协议投影、预算和真实用量，认证不入Trace', async () => {
  const {streamChatDetailed}=await import('../api/chat'); const {saveProviderOverride}=await import('../api/providerConfig');
  saveProviderOverride('oneapi',{baseUrl:'https://fixture.invalid/v1',models:['fixture-model'],capabilities:{reasoning:'none'}});
  mode='content'; events.length=0; const original=globalThis.fetch; let receivedBody='';
  globalThis.fetch=async(_input,init)=>{receivedBody=String(init?.body);return new Response('data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}],"usage":{"prompt_tokens":41,"completion_tokens":3}}\n\ndata: [DONE]\n\n',{headers:{'x-request-id':'provider-fixture-1'}});};
  try { const result=await streamChatDetailed('oneapi','fixture-model',[{role:'user',content:'BUSINESS_TRACE'}],()=>{},undefined,[],'fixture-key',undefined,undefined,{logSessionId:'session-business'}); assert.equal(result.text,'done'); } finally {globalThis.fetch=original;}
  const request=events.find(event=>event.phase==='request')!; assert.deepEqual(request.requestBody,JSON.parse(receivedBody));
  assert.equal(request.context.providerId,'oneapi'); assert.equal(request.context.sessionId,'session-business');
  const result=events.find(event=>event.phase==='result')!; assert.equal(result.traceId,request.traceId); assert.equal(result.inputTokens,41); assert.equal(result.outputTokens,3);
  assert.doesNotMatch(JSON.stringify(events),/fixture-key|Bearer|Authorization/);
});

test('结果复用脱敏上下文且最多一次，不把记账故障写成第二个模型结果', async () => {
  mode = 'metadata'; events.length = 0;
  const context = { traceId: 'safe-result', model: 'company-secret', sessionId: 'company-secret' };
  const response = await modelTraceFetch('https://fixture.invalid/v1/messages', {
    method: 'POST', headers: { Authorization: 'Bearer company-secret' }, body: '{}',
  }, async () => new Response('ok'), context);
  await response.text();
  await recordModelTraceResult(context, { outcome: 'success' });
  await recordModelTraceResult(context, { outcome: 'failure' });
  assert.equal(events.filter(event => event.phase === 'result').length, 1);
  assert.equal(events.at(-1)?.outcome, 'success');
  assert.doesNotMatch(JSON.stringify(events), /company-secret/);
});

test('采集写入期间取消不发上游请求，并补齐取消终态', async () => {
  mode = 'metadata'; events.length = 0;
  const controller = new AbortController(); let sends = 0;
  afterAppend = () => controller.abort();
  try {
    await assert.rejects(modelTraceFetch('https://fixture.invalid/v1/messages', {
      method: 'POST', signal: controller.signal, body: '{}',
    }, async () => { sends++; return new Response('must-not-send'); }), { name: 'AbortError' });
  } finally { afterAppend = undefined; }
  assert.equal(sends, 0);
  assert.deepEqual(events.map(event => event.phase), ['request', 'transport-end']);
  assert.equal(events.at(-1)?.outcome, 'cancelled');
});

test('元数据保留三种协议的推理配置但不包含隐藏状态或提示词', () => {
  const result = traceRequestBody(JSON.stringify({
    model: 'fixture', stream: true, max_output_tokens: 4000,
    reasoning: { effort: 'high', summary: 'auto', encrypted_content: 'native-private' },
    thinking: { type: 'enabled', budget_tokens: 2048 }, output_config: { effort: 'high' },
    messages: [{ role: 'user', content: 'business-private' }],
  }), false, []);
  assert.deepEqual(result.requestParameters, { model: 'fixture', stream: true, max_output_tokens: 4000,
    reasoning: { effort: 'high', summary: 'auto' }, thinking: { type: 'enabled', budget_tokens: 2048 },
    output_config: { effort: 'high' } });
  assert.doesNotMatch(JSON.stringify(result), /business-private|native-private/);
});

test('实际Anthropic与Responses聊天请求均关联真实协议和用量', async () => {
  const { streamChatDetailed } = await import('../api/chat');
  const { saveProviderOverride } = await import('../api/providerConfig');
  const original = globalThis.fetch;
  const payloads = {
    anthropic: [
      { type: 'message_start', message: { usage: { input_tokens: 31, output_tokens: 0 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
      { type: 'message_stop' },
    ],
    responses: [
      { type: 'response.output_text.delta', delta: 'done' },
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 31, output_tokens: 4 }, output: [] } },
    ],
  };
  try {
    for (const protocol of ['anthropic', 'responses'] as const) {
      mode = 'content'; events.length = 0;
      saveProviderOverride('oneapi', { baseUrl: 'https://fixture.invalid/v1', protocol,
        models: ['fixture-model'], capabilities: { reasoning: 'none' } });
      let receivedBody = '';
      globalThis.fetch = async (_input, init) => {
        receivedBody = String(init?.body);
        return new Response(payloads[protocol].map(item => 'data: ' + JSON.stringify(item) + String.fromCharCode(10, 10)).join(''),
          { headers: { 'request-id': 'fixture-upstream-' + protocol } });
      };
      const result = await streamChatDetailed('oneapi', 'fixture-model', [{ role: 'user', content: 'business-task' }],
        () => {}, undefined, [], 'fixture-key', undefined, undefined, { logSessionId: 'protocol-session' });
      assert.equal(result.text, 'done');
      const request = events.find(event => event.phase === 'request')!;
      assert.equal(request.context.protocol, protocol);
      assert.deepEqual(request.requestBody, JSON.parse(receivedBody));
      assert.equal(events.find(event => event.phase === 'result')?.inputTokens, 31);
      assert.equal(events.find(event => event.phase === 'result')?.outputTokens, 4);
      assert.doesNotMatch(JSON.stringify(events), /fixture-key|Authorization/);
    }
  } finally { globalThis.fetch = original; }
});

test('实际媒体请求采集脱敏请求但不保存生成响应，保持仅传输结果边界', async () => {
  const { generationRequest } = await import('../api/generation/transport');
  mode = 'content'; events.length = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('generated-private-response');
  try {
    const response = await generationRequest({ id: 'media-fixture', kind: 'image', label: 'fixture',
      baseUrl: 'https://fixture.invalid/v1', shape: 'openai-images', models: ['image-fixture'], enabled: true, verified: false },
    '/images/generations', { model: 'image-fixture', prompt: 'DRAW_TASK' }, 'media-secret', new AbortController().signal);
    assert.equal(await response.text(), 'generated-private-response');
  } finally { globalThis.fetch = original; }
  assert.equal(events[0].operation, 'images/generations');
  assert.equal(events[0].context.model, 'image-fixture');
  assert.match(JSON.stringify(events), /DRAW_TASK/);
  assert.doesNotMatch(JSON.stringify(events), /media-secret|generated-private-response/);
  assert.equal(events.filter(event => event.phase === 'result').length, 0);
});

test('设置、导出和订阅桥保留授权、版本与本窗口缺失计数', async () => {
  let notifications = 0;
  const unsubscribe = subscribeModelTrace(() => { notifications++; });
  const brokenListener = subscribeModelTrace(() => { throw new Error('listener-fixture'); });
  try {
    assert.equal((await configureModelTrace({ mode: 'metadata', retentionDays: 30 }, false)).mode, 'metadata');
    assert.equal((await getModelTraceStatus()).mode, 'metadata');
    await exportModelTrace('D:/synthetic/fixture.zip', 'v0.0.3.11');
    assert.equal(lastExport?.clientDroppedEvents, modelTraceHealth().droppedEvents);
    assert.equal(lastExport?.productVersion, 'v0.0.3.11');
    assert.ok(notifications >= 2);
  } finally { unsubscribe(); brokenListener(); }
});

test('未启用的GET、预先取消、空响应与正文读取错误保留真实传输行为', async () => {
  mode = 'metadata'; events.length = 0; let sends = 0;
  const send = async () => { sends++; return new Response(null, { status: 204 }); };
  const get = await modelTraceFetch('https://fixture.invalid/v1/models', {}, send);
  assert.equal(get.status, 204); assert.equal(events.length, 0);
  await assert.rejects(modelTraceFetch('https://fixture.invalid/v1/messages', {
    method: 'POST', signal: AbortSignal.abort(),
  }, send), { name: 'AbortError' });
  assert.equal(sends, 1);
  const empty = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST' }, send);
  assert.equal(empty.status, 204); assert.equal(events.at(-1)?.outcome, 'completed');
  const failed = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST' }, async () =>
    new Response(new ReadableStream({ start(controller) { controller.error(new Error('body-read-fixture')); } })));
  await assert.rejects(failed.text(), /body-read-fixture/);
  assert.equal(events.at(-1)?.outcome, 'error');
});

test('损坏或不可读策略明确警告但不擅自开启采集，不阻断模型', async () => {
  events.length = 0;
  for (const unavailable of [false, true]) {
    mode = 'invalid'; failPolicy = unavailable;
    try {
      const response = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST' }, async () => new Response('ok'));
      assert.equal(await response.text(), 'ok');
      assert.equal(events.length, 0);
      assert.match(modelTraceHealth().error!, /未保存/);
    } finally { failPolicy = false; mode = 'off'; }
  }
});

test('响应读取阶段中止保留取消分类，取消与挂起读取竞态只记录一个终态', async () => {
  mode = 'metadata'; events.length = 0;
  const controller = new AbortController();
  let producer: ReadableStreamDefaultController<Uint8Array>;
  const response = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST', signal: controller.signal },
    async () => new Response(new ReadableStream<Uint8Array>({ start(value) { producer = value; } })));
  controller.abort(); producer!.error(controller.signal.reason);
  await assert.rejects(response.text(), { name: 'AbortError' });
  assert.equal(events.at(-1)?.outcome, 'cancelled');
  const waiting = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST' },
    async () => new Response(new ReadableStream<Uint8Array>({}, { highWaterMark: 0 })));
  const reader = waiting.body!.getReader();
  const pending = reader.read();
  await reader.cancel();
  assert.equal((await pending).done, true);
  assert.equal(events.filter(event => event.traceId === events.at(-1)?.traceId && event.phase === 'transport-end').length, 1);
});

test('脱敏边界保留JSON原值，并明确区分空正文、非JSON和未知端点', () => {
  assert.deepEqual(traceSecrets('https://user:secret@fixture.invalid/v1/custom?token=query-key&project=public'),
    ['query-key', 'secret', 'user']);
  assert.deepEqual(traceSecrets('invalid-url'), []);
  assert.deepEqual(traceEndpoint('invalid-url'), { endpoint: 'unknown', operation: 'model-request' });
  assert.deepEqual(traceEndpoint('https://fixture.invalid/custom'), { endpoint: 'https://fixture.invalid', operation: 'model-request' });
  for (const value of ['null', '17', 'true', '[]']) {
    const result = traceRequestBody(value, true, []);
    assert.deepEqual(result.requestParameters, {});
    assert.deepEqual(result.requestBody, JSON.parse(value));
  }
  for (const body of [undefined, null]) {
    assert.equal(traceRequestBody(body, true, []).bodyState, 'empty');
    assert.equal(traceRequestBody(body, false, []).bodyState, 'metadata-only');
  }
  assert.equal(traceRequestBody(new URLSearchParams('field=value'), true, []).bodyState, 'omitted-non-json');
  assert.equal(traceRequestBody('invalid-json', false, []).bodyState, 'metadata-only');
  const nested = traceRequestBody(JSON.stringify({ model: {}, reasoning: [], thinking: 17,
    output_config: { effort: null }, nullable: null, enabled: false }), true, []);
  assert.deepEqual(nested.requestParameters, { output_config: {} });
  assert.deepEqual(nested.requestBody, { model: {}, reasoning: [], thinking: 17,
    output_config: { effort: null }, nullable: null, enabled: false });
  let deep: unknown = 'value';
  for (let depth = 0; depth < 42; depth++) deep = { nested: deep };
  assert.match(JSON.stringify(traceRequestBody(JSON.stringify(deep), true, [])), /OMITTED_DEPTH_LIMIT/);
});

test('流回调在完成或取消后重复到达也不重复写入终态', async () => {
  mode = 'metadata'; events.length = 0;
  const original = globalThis.ReadableStream;
  let source: UnderlyingDefaultSource<Uint8Array> | undefined;
  globalThis.ReadableStream = class extends original {
    constructor(value: UnderlyingDefaultSource<Uint8Array>, strategy?: QueuingStrategy<Uint8Array>) {
      super(value, strategy); source = value;
    }
  } as typeof ReadableStream;
  try {
    const response = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST' },
      async () => new Response('complete'));
    assert.equal(await response.text(), 'complete');
    await source!.pull!({} as ReadableStreamDefaultController<Uint8Array>);
    await source!.cancel!('already-complete');
    assert.equal(events.filter(event => event.phase === 'transport-end').length, 1);
  } finally { globalThis.ReadableStream = original; }
  events.length = 0;
  let rejectRead: ((reason: Error) => void) | undefined;
  const raw = new Response('not-read');
  Object.defineProperty(raw, 'body', { value: { getReader() { return {
    read() { return new Promise((_resolve, reject) => { rejectRead = reject; }); },
    cancel() { rejectRead?.(new Error('cancelled-read-fixture')); return Promise.resolve(); },
    releaseLock() {},
  }; } } });
  const response = await modelTraceFetch('https://fixture.invalid/v1/messages', { method: 'POST' }, async () => raw);
  const reader = response.body!.getReader();
  const pending = reader.read();
  await Promise.resolve();
  await reader.cancel();
  assert.equal((await pending).done, true);
  assert.equal(events.filter(event => event.phase === 'transport-end').length, 1);
  assert.equal(events.at(-1)?.outcome, 'cancelled');
});
