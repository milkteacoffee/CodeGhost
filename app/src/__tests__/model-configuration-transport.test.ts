import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PowerLevel } from '../data/types';
import type { ModelProtocol } from '../api/providerConfig';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async () => null) } } });
const config = await import('../api/providerConfig');
const { streamChatDetailed } = await import('../api/chat');
const { runAgent } = await import('../api/agent');
const { accountTurnUsage } = await import('../api/turnAccounting');
const { readUsageLedger, appendUsage, parseUsageLedger } = await import('../api/usageLedger');
const { TaskUsageBudget } = await import('../api/taskUsageBudget');
const prices = { inputPerMillion: 2, outputPerMillion: 6, cacheReadPerMillion: 0.2, cacheWritePerMillion: 3, multiplier: 1.5, currency: 'CNY' };
let body: Record<string, unknown> = {};
let wire: unknown[] = [];
globalThis.fetch = async (_url, init) => {
  body = JSON.parse(String(init?.body));
  return new Response(wire.map(frame => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
};

function configure(protocol: ModelProtocol, model: string) {
  config.saveProviderOverride('oneapi', { baseUrl: 'https://relay.example/v1', protocol, enabled: true, models: [model],
    balance: 100, pricing: { [model]: prices },
    modelCapabilities: protocol === 'anthropic' ? { [model]: { thinkingBudgetTokens: 2048 } } : {} });
  if (protocol === 'openai') wire = [
    { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] },
    { usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000, prompt_tokens_details: { cached_tokens: 300_000 }, cache_creation_input_tokens: 200_000 } }, '[DONE]',
  ];
  if (protocol === 'anthropic') wire = [
    { type: 'message_start', message: { usage: { input_tokens: 500_000, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 200_000 } } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 100_000 } },
    { type: 'message_stop' },
  ];
  if (protocol === 'responses') wire = [
    { type: 'response.output_text.delta', delta: 'OK' },
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 1_000_000, output_tokens: 100_000, input_tokens_details: { cached_tokens: 300_000 } } } },
  ];
}

async function request(model: string, protocol: ModelProtocol, level?: PowerLevel) {
  configure(protocol, model);
  const budget = new TaskUsageBudget(100);
  const result = await streamChatDetailed('oneapi', model, [{ role: 'user', content: 'fixture' }], () => undefined, undefined, [], 'synthetic-key', undefined, level, {
    singleProvider: true, maxAttempts: 1, taskUsageBudget: budget, localeEnhancement: { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} },
  });
  assert.equal(result.usage.inputTokens, 1_000_000);
  assert.equal(result.usage.cacheReadTokens, 300_000);
  assert.ok(Math.abs((budget.snapshot()?.spent ?? 0) - (protocol === 'responses' ? 3.09 : 3.39)) < 1e-9);
  return result;
}

test('实际 Chat Completions 请求按中转模型序列化开关与有效档位', async () => {
  const deepseek = await request('deepseek-v4.1-flash', 'openai', '最高');
  assert.equal(deepseek.usage.cacheWriteTokens, 200_000);
  assert.deepEqual(body.thinking, { type: 'enabled' });
  assert.equal(body.reasoning_effort, 'max');
  await request('qwen3.7-plus', 'openai', '极限');
  assert.equal(body.enable_thinking, true);
  assert.equal(body.reasoning_effort, undefined);
  await request('qwen3.7-plus', 'openai');
  assert.equal(body.enable_thinking, false);
  await request('unknown-model', 'openai', '极限');
  for (const key of ['thinking', 'enable_thinking', 'reasoning_effort']) assert.equal(body[key], undefined);
});

test('实际 Anthropic 与 Responses 请求包含各自思考参数且缓存归一正确', async () => {
  await request('claude-sonnet-4-5', 'anthropic', '高');
  assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal(body.max_tokens, 16384);
  assert.equal(body.reasoning_effort, undefined);
  await request('gpt-5', 'responses', '高');
  assert.deepEqual(body.reasoning, { effort: 'high' });
  assert.equal(body.reasoning_effort, undefined);
});

test('Agent 成功回合保留缓存用量，账本与最终余额仅扣一次相同金额', async () => {
  configure('openai', 'deepseek-v4.1-flash');
  const result = await runAgent('fixture', { providerId: 'oneapi', model: 'deepseek-v4.1-flash', apiKey: 'synthetic-key', mode: 'fullauto',
    maxIterations: 1, allowedTools: [], reasoningLevel: '极限' });
  assert.equal(result.usage.cacheReadTokens, 300_000);
  assert.equal(result.usage.cacheWriteTokens, 200_000);
  assert.equal(result.usageByRoute.length, 1);
  assert.equal(result.usageByRoute[0].cacheReadTokens, 300_000);
  assert.equal(body.reasoning_effort, 'high');
  const row = readUsageLedger().entries.find(entry => entry.model === 'deepseek-v4.1-flash');
  assert.ok(row && Math.abs(row.cost - 3.39) < 1e-9);
  assert.equal(config.getProviderOverride('oneapi').balance, 100);
  assert.ok(Math.abs(accountTurnUsage(result).totalCost - 3.39) < 1e-9);
  assert.ok(Math.abs((config.getProviderOverride('oneapi').balance ?? 0) - 96.61) < 1e-9);
});

test('DeepSeek 思考工具轮回传 reasoning_content，同路由聚合缓存不丢失', async () => {
  configure('openai', 'deepseek-v4.1-flash');
  let requests = 0;
  globalThis.fetch = async (_url, init) => {
    requests++;
    const request = JSON.parse(String(init?.body));
    if (requests === 2) {
      const exchange = request.messages.find((message: Record<string, unknown>) => message.tool_calls);
      assert.equal(exchange.reasoning_content, '先验证已授权工具。');
      assert.ok(request.messages.some((message: Record<string, unknown>) => message.tool_call_id === 'fixture-call'));
    }
    const frames: unknown[] = requests === 1 ? [
      { choices: [{ delta: { reasoning_content: '先验证已授权工具。' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'fixture-call', type: 'function', function: { name: 'delete_file', arguments: '{"path":"never-written.txt"}' } }] }, finish_reason: 'tool_calls' }] },
    ] : [{ choices: [{ delta: { content: '未执行未授权工具。' }, finish_reason: 'stop' }] }];
    frames.push({ usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } } });
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n');
  };
  const result = await runAgent('fixture tool exchange', { providerId: 'oneapi', model: 'deepseek-v4.1-flash', apiKey: 'synthetic-key',
    mode: 'fullauto', maxIterations: 2, allowedTools: ['read_file'], reasoningLevel: '高' });
  assert.equal(requests, 2);
  assert.equal(result.usage.cacheReadTokens, 80);
  assert.equal(result.usageByRoute[0].cacheReadTokens, 80);
});

test('Claude 思考工具轮原样回传签名块，签名不进入可见思考摘要', async () => {
  configure('anthropic', 'claude-sonnet-4-5');
  let requests = 0;
  globalThis.fetch = async (_url, init) => {
    requests++;
    const request = JSON.parse(String(init?.body));
    if (requests === 2) {
      const assistant = request.messages.find((message: Record<string, unknown>) => message.role === 'assistant');
      assert.deepEqual(assistant.content[0], { type: 'thinking', thinking: '先核对权限。', signature: 'synthetic-signature' });
      assert.equal(assistant.content[1].type, 'tool_use');
    }
    const frames: unknown[] = [{ type: 'message_start', message: { usage: { input_tokens: 60, cache_read_input_tokens: 40 } } }];
    if (requests === 1) frames.push(
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先核对权限。' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'synthetic-signature' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'fixture-call', name: 'delete_file', input: { path: 'never-written.txt' } } },
      { type: 'content_block_stop', index: 1 },
    );
    else frames.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '未执行未授权工具。' } });
    frames.push({ type: 'message_delta', delta: { stop_reason: requests === 1 ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 10 } }, { type: 'message_stop' });
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''));
  };
  const result = await runAgent('fixture tool exchange', { providerId: 'oneapi', model: 'claude-sonnet-4-5', apiKey: 'synthetic-key',
    mode: 'fullauto', maxIterations: 2, allowedTools: ['read_file'], reasoningLevel: '高' });
  assert.equal(requests, 2);
  assert.equal(result.usage.cacheReadTokens, 80);
  assert.doesNotMatch(result.thinking, /synthetic-signature/);
});


test('真实生产SSE解析将根级、嵌套与TTL缓存观测绑定请求并可持久恢复', async () => {
  const cases=[
    {name:'root',protocol:'openai' as const,usage:{prompt_tokens:100,completion_tokens:7,cached_tokens:70},write:undefined},
    {name:'nested',protocol:'openai' as const,usage:{prompt_tokens:100,completion_tokens:7,
      prompt_tokens_details:{cached_tokens:70,cache_creation_input_tokens:20}},write:20},
    {name:'ttl',protocol:'anthropic' as const,usage:{input_tokens:10,cache_read_input_tokens:70,
      cache_creation:{ephemeral_5m_input_tokens:15,ephemeral_1h_input_tokens:5}},write:20},
  ];
  for(const row of cases){
    configure(row.protocol,'cache-fixture-'+row.name);
    wire=row.protocol==='anthropic'?[
      {type:'message_start',message:{usage:row.usage}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'OK'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:7}},
      {type:'message_stop'},
    ]:[{choices:[{delta:{content:'OK'},finish_reason:'stop'}]},{usage:row.usage},'[DONE]'];
    globalThis.fetch=async(_url,init)=>{
      body=JSON.parse(String(init?.body));
      return new Response(wire.map(frame=>'data: '+(typeof frame==='string'?frame:JSON.stringify(frame))+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
    };
    const events:import('../api/requestObservation').RequestObservation[]=[];
    const budget=new TaskUsageBudget(100);
    const result=await streamChatDetailed('oneapi','cache-fixture-'+row.name,[{role:'user',content:'synthetic fixture'}],()=>undefined,
      undefined,[],'synthetic-key',undefined,undefined,{singleProvider:true,maxAttempts:1,taskUsageBudget:budget,
        onRequestCompleted:event=>events.push(event),localeEnhancement:{profile:'off',autoByProvider:true,stacks:[],glossaryOverrides:{}}});
    assert.equal(result.usage.inputTokens,100);assert.equal(result.usage.cacheReadTokens,70);
    assert.equal(result.usage.cacheWriteTokens,row.write);assert.equal(events.length,1);
    assert.equal(result.audit?.cache?.inputTokens,100);assert.equal(result.audit?.cache?.readTokens,70);
    assert.equal(result.audit?.taskId,budget.reservationContext().id);
    assert.equal(result.audit?.cachePrefix?.state,'recorded');
    assert.equal(result.audit?.cachePrefix?.source,'final-wire');
    assert.equal(result.audit?.cachePrefix?.comparisonScope,'request');
    assert.deepEqual(result.audit?.cache,events[0].audit?.cache);
    const ledger=appendUsage({entries:[],expiredRequests:0,omittedRequests:0},events[0],'chat','synthetic-cache',prices);
    const restored=parseUsageLedger(JSON.stringify(ledger));
    assert.deepEqual(restored.budgetReceipts?.[0].audit?.cache,result.audit?.cache);
    assert.deepEqual(restored.budgetReceipts?.[0].audit?.cachePrefix,result.audit?.cachePrefix);
    assert.equal(appendUsage(restored,events[0],'chat','synthetic-cache',prices).entries[0].requests,1);
    for(const field of ['cache_control','prompt_cache_key','prompt_cache_options'])assert.equal(body[field],undefined);
  }
});

test('用户取消时保留已收到的请求级缓存计量，回调只报告一次',async()=>{
  configure('openai','cache-cancel-fixture');
  const controller=new AbortController(),encoder=new TextEncoder();
  globalThis.fetch=async()=>new Response(new ReadableStream<Uint8Array>({start(stream){
    stream.enqueue(encoder.encode('data: '+JSON.stringify({usage:{prompt_tokens:100,completion_tokens:0,cached_tokens:70}})+'\n\n'));
    stream.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{content:'partial'}}]})+'\n\n'));
  }}),{headers:{'content-type':'text/event-stream'}});
  const events:import('../api/requestObservation').RequestObservation[]=[];
  await assert.rejects(()=>streamChatDetailed('oneapi','cache-cancel-fixture',[{role:'user',content:'synthetic fixture'}],
    text=>{if(text)controller.abort();},controller.signal,[],'synthetic-key',undefined,undefined,
    {singleProvider:true,maxAttempts:1,onRequestCompleted:event=>events.push(event),
      localeEnhancement:{profile:'off',autoByProvider:true,stacks:[],glossaryOverrides:{}}}),{name:'AbortError'});
  assert.equal(events.length,1);assert.equal(events[0].outcome,'cancelled');
  assert.equal(events[0].audit?.cache?.readTokens,70);assert.equal(events[0].audit?.cache?.inputTokens,100);
});

test('重复工具目录在预算预约与出站前拒绝，不误判网络故障重试',async()=>{
  configure('openai','duplicate-tool-fixture');let requests=0;
  globalThis.fetch=async()=>{requests++;throw new Error('不应出站');};
  const tool={name:'duplicate',description:'合成重复工具',inputSchema:{type:'object',properties:{}}};
  await assert.rejects(()=>streamChatDetailed('oneapi','duplicate-tool-fixture',[{role:'user',content:'synthetic'}],()=>undefined,
    undefined,[tool,tool],'synthetic-key',undefined,undefined,{singleProvider:true,maxAttempts:3}),/MODEL_DUPLICATE_TOOL_NAME/);
  assert.equal(requests,0);
});
