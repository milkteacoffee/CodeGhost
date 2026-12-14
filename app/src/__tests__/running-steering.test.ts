import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __TAURI__: { core: { invoke: async (command: string) => command === 'get_api_key' ? 'test-key' : null } },
  __TAURI_INTERNALS__: { invoke: async (command: string) => command === 'get_api_key' ? 'test-key' : null },
  __CODEGHOST_TEST__: true,
};

const queue: string[] = [];
const requestBodies: string[] = [];
let requestCount = 0;
(globalThis as any).fetch = async (_input: unknown, init?: { body?: string }) => {
  requestBodies.push(String(init?.body || ''));
  requestCount += 1;
  if (requestCount === 1) queue.push('不要修改配置文件，改为只给出诊断结论');
  const text = requestCount === 1 ? '我准备修改配置文件。' : '已按补充要求，仅给出诊断结论。';
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};

// Agent 的内部纠偏能力仍保留；输入框的连续发送行为由浏览器 FIFO 测试验收。
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { formatSteeringContent, formatSteeringMessages, runAgent, MAX_STEERING_MESSAGE_CHARS, MAX_STEERING_MESSAGES_PER_DRAIN } = await import('../api/agent');
const { requiresWorkspaceDelivery } = await import('../api/taskDelivery');
assert.equal(requiresWorkspaceDelivery('不要修改配置文件，改为只给出诊断结论'), false,
  '纠偏为只给诊断结论且明确不修改配置文件，不应新建文件交付义务');
assert.equal(requiresWorkspaceDelivery('只给出诊断结论'), false,
  '只要求诊断结论不应触发文件交付意图');
const formatted = formatSteeringMessages([' 第一条 ', '', '第二条']);
assert(formatted.includes('<user_steering>') && formatted.includes('1. 第一条') && formatted.includes('2. 第二条'));
assert(formatSteeringMessages(Array.from({ length: 20 }, (_, index) => `要求${index}`)).split('\n').filter(line => /^\d+\./.test(line)).length === MAX_STEERING_MESSAGES_PER_DRAIN);
assert(formatSteeringMessages(['x'.repeat(MAX_STEERING_MESSAGE_CHARS + 10)]).length < MAX_STEERING_MESSAGE_CHARS + 300);
const imageUrl = 'data:image/png;base64,iVBORw0KGgo=';
const multimodal = formatSteeringContent([
  { type: 'text', text: '<attachment name="日志.txt">错误日志</attachment>\n请结合截图定位' },
  { type: 'image_url', image_url: { url: imageUrl } },
]);
assert(Array.isArray(multimodal), '多模态纠偏保持结构化内容');
assert(multimodal.some(part => part.type === 'text' && part.text.includes('<user_steering>') && part.text.includes('错误日志')), '附件正文保留并带安全边界');
assert(multimodal.some(part => part.type === 'image_url' && part.image_url.url === imageUrl), '图片附件不会在纠偏格式化时丢失');

const result = await runAgent('检查项目配置', {
  providerId: 'deepseek',
  model: 'DeepSeek V3.2',
  mode: 'autoedit',
  maxIterations: 1,
  consumeSteeringMessages: () => queue.splice(0),
});

assert.equal(requestCount, 2, '模型返回最终文本期间收到纠偏时必须追加一轮，而不是提前结束');
assert(requestBodies[1]?.includes('<user_steering>') && requestBodies[1]?.includes('不要修改配置文件'), '下一次模型请求包含追加要求');
assert.equal(result.text, '已按补充要求，仅给出诊断结论。');
console.log('运行中纠偏测试通过');
