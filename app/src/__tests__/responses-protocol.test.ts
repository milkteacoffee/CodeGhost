import assert from 'node:assert/strict';

// /v1/responses 是第三种协议，不是 Chat Completions 的别名。这个测试锁住两件容易退化的东西：
//   1. 地址构造：三个协议各走各的路径，谁都不能被当成另一个用；
//   2. 线上格式：input / instructions / function_call 这些字段名不能悄悄退回 chat 的写法。
const data = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) };
(globalThis as any).window = { __CODEGHOST_TEST__: true };
const config = await import('../api/providerConfig');
const { streamChatDetailed } = await import('../api/chat');
const base = 'https://api.openai.com/v1';

// ── 地址构造：responses 只拼 /responses ──────────────────────────────
assert.equal(config.buildModelEndpoint(`${base}`, 'responses'), `${base}/responses`, '基础地址应补 /responses');
assert.equal(config.buildModelEndpoint(`${base}/`, 'responses'), `${base}/responses`, '结尾斜杠应被归一');
// 幂等：把已经拼好的完整地址再喂一次，结果必须不变。
// 这里守住的是一个真实踩过的坑：归一化若写成剥掉 "/v1/responses"，
// 官方地址 https://api.openai.com/v1/responses 会被削成 https://api.openai.com/responses，丢掉版本段。
assert.equal(config.buildModelEndpoint(`${base}/responses`, 'responses'), `${base}/responses`, '完整地址应原样保留（幂等）');
assert.equal(config.normalizeModelBaseUrl(`${base}/responses`, 'responses'), base, '归一化只能剥 /responses，不能连 /v1 一起吃掉');

// 三个协议互不顶替：拿任何一个协议的地址去配另一个协议都必须被拒绝。
assert.equal(config.buildModelEndpoint(`${base}/chat/completions`, 'responses'), '', 'chat 地址不能配 responses');
assert.equal(config.buildModelEndpoint(`${base}/messages`, 'responses'), '', 'messages 地址不能配 responses');
assert.equal(config.buildModelEndpoint(`${base}/responses`, 'openai'), '', 'responses 地址不能配 openai（回归：原有守卫）');
assert.equal(config.buildModelEndpoint(`${base}/responses`, 'anthropic'), '', 'responses 地址不能配 anthropic');

// normalizeModelBaseUrl 要能把各协议的后缀剥掉，且不影响版本段。
assert.equal(config.normalizeModelBaseUrl(`${base}/responses`, 'responses'), base);
assert.equal(config.normalizeModelBaseUrl(`${base}/chat/completions`, 'openai'), base);

// ── 线上格式：请求体必须是 Responses 的形状 ──────────────────────────
let capturedUrl = '';
let capturedBody: Record<string, any> = {};
let capturedAuth = '';
(globalThis as any).fetch = async (url: string, init: RequestInit) => {
  capturedUrl = url;
  capturedBody = JSON.parse(String(init.body));
  capturedAuth = (init.headers as Record<string, string>).Authorization;
  // 事件类型与 Chat Completions 完全不同，这里按 Responses 的真实形状返回。
  const wire = [
    'data: {"type":"response.output_text.delta","delta":"你好"}',
    'data: {"type":"response.reasoning_summary_text.delta","delta":"先想一下"}',
    'data: {"type":"response.output_text.delta","delta":"，世界"}',
    'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":11,"output_tokens":7}}}',
  ].join('\n\n') + '\n\n';
  return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
};

config.saveProviderOverride('openai', { baseUrl: base, protocol: 'responses', enabled: true });
const API_KEY = 'sk-responses-fixture';
const result = await streamChatDetailed(
  'openai',
  'gpt-5',
  [{ role: 'system', content: '你是 CodeGhost' }, { role: 'user', content: '打个招呼' }],
  () => undefined,
  undefined,
  [],
  API_KEY,
  undefined,
  undefined,
  { singleProvider: true, localeEnhancement: { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} } },
);

assert.equal(capturedUrl, `${base}/responses`, '实际请求必须打到 /responses');
assert.equal(capturedAuth, `Bearer ${API_KEY}`, '沿用 Bearer 鉴权');

// 关键字段名：instructions 单独给，input 是扁平项列表，绝不能出现 chat 的 messages。
assert.equal(capturedBody.instructions, '你是 CodeGhost', 'system 必须走 instructions');
assert.equal(capturedBody.messages, undefined, 'Responses 请求体不得出现 messages');
assert.equal(Array.isArray(capturedBody.input), true, 'input 必须是数组');
assert.equal(capturedBody.input.length, 1, 'system 不应重复进入 input');
assert.equal(capturedBody.input[0].role, 'user');
assert.equal(capturedBody.input[0].content, '打个招呼');
assert.equal(capturedBody.stream, true);

// 流式正文与思维链都要能取到，用量从 response.completed 里解析。
assert.equal(result.text, '你好，世界', '正文增量应正确拼接');
assert.equal(result.thinking, '先想一下', '思维链摘要应正确拼接');
assert.equal(result.usage.inputTokens, 11, '用量输入 token 应来自 response.completed');
assert.equal(result.usage.outputTokens, 7, '用量输出 token 应来自 response.completed');

// ── 工具调用：按 item_id 归并，name 与 arguments 都要拿到 ──────────────
(globalThis as any).fetch = async () => new Response([
  'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1","call_id":"call_abc","name":"read_file"}}',
  'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"path\\""}',
  'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":":\\"a.ts\\"}"}',
  'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":3,"output_tokens":4}}}',
].join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });

const toolResult = await streamChatDetailed(
  'openai',
  'gpt-5',
  [{ role: 'user', content: '读文件' }],
  () => undefined,
  undefined,
  [{ name: 'read_file', description: '读取文件', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }],
  API_KEY,
  undefined,
  undefined,
  { singleProvider: true, localeEnhancement: { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} } },
);
assert.equal(toolResult.toolCalls.length, 1, '应解析出一个原生工具调用');
assert.equal(toolResult.toolCalls[0].name, 'read_file');
assert.equal(toolResult.toolCalls[0].id, 'call_abc', '应使用 call_id 而非内部 item id');
assert.deepEqual(toolResult.toolCalls[0].arguments, { path: 'a.ts' }, '分片参数应拼成完整 JSON');

// ── 供应商把错误塞进流里时，必须如实抛出而不是当成空回复 ──────────────
(globalThis as any).fetch = async () => new Response(
  'data: {"type":"error","error":{"message":"配额不足"}}\n\ndata: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } },
);
await assert.rejects(
  () => streamChatDetailed('openai', 'gpt-5', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], API_KEY, undefined, undefined, { singleProvider: true, localeEnhancement: { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} } }),
  /配额不足/,
  '流内错误应原样报出',
);

for (const type of ['response.failed', 'response.incomplete']) {
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return new Response(`data: ${JSON.stringify({ type, response: { status: type.split('.')[1], error: { message: 'failed fixture' }, incomplete_details: { reason: 'content_filter' } } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  await assert.rejects(() => streamChatDetailed('openai', 'gpt-5', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], API_KEY, undefined, undefined, { singleProvider: true, localeEnhancement: { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} } }), /STREAM_/);
  assert.equal(requests, 1, '不完整或失败流不自动重放');
}
console.log('PASS: Responses 协议、无 DONE 终止、失败及不完整流不重放');
