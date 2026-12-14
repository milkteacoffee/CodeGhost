import assert from 'node:assert/strict';

const storage = new Map<string, string>();
const commands: string[] = [];
Object.assign(globalThis, {
  window: {
    __CODEGHOST_HEADLESS__: true,
    __CODEGHOST_TEST__: false,
    __TAURI_INTERNALS__: { invoke: async (command: string) => {
      commands.push(command);
      if (command === 'get_cwd') return { success: true, data: '/fixture' };
      if (command === 'path_exists') return { success: true, data: false };
      if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
      if (command === 'list_project_skills') return [];
      return null;
    } },
  },
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  },
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Windows NT 10.0' } });
const originalFetch = globalThis.fetch;
let requests = 0;
globalThis.fetch = async () => {
  requests += 1;
  return new Response('data: {"choices":[{"delta":{"content":"HEADLESS_FETCH_OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
};
try {
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
  const { streamChatDetailed } = await import('../api/chat');
  const result = await streamChatDetailed('qwen', 'qwen-plus', [{ role: 'user', content: 'fixture' }],
    () => undefined, undefined, [], 'fixture-key', undefined, undefined, { singleProvider: true, maxAttempts: 1 });
  assert.equal(result.text, 'HEADLESS_FETCH_OK');
  assert.equal(requests, 1);
  assert.ok(!commands.some(command => /curl|http|fetch/.test(command)), 'headless 不得调用桌面HTTP或curl命令');
  const { executionFailureExitCode } = await import('../api/executionFailure');
  let missingError: unknown;
  try {
    await streamChatDetailed('qwen', 'qwen-plus', [{ role: 'user', content: 'fixture' }],
      () => undefined, undefined, [], '', undefined, undefined, { singleProvider: true, maxAttempts: 1 });
  } catch (error) { missingError = error; }
  assert.equal(executionFailureExitCode(missingError), 3, '真实候选缺密钥出口必须分类为配置缺失');
  assert.equal(requests, 1, '无密钥不能外发请求');
  globalThis.fetch = async () => {
    requests++;
    return new Response(JSON.stringify({ error: { message: 'fixture rejected' } }), { status: 401 });
  };
  let providerError: unknown;
  try {
    await streamChatDetailed('qwen', 'qwen-plus', [{ role: 'user', content: 'fixture' }],
      () => undefined, undefined, [], 'fixture-key', undefined, undefined, { singleProvider: true, maxAttempts: 1 });
  } catch (error) { providerError = error; }
  assert.equal(executionFailureExitCode(providerError), 4, '真实 HTTP 失败出口必须保留供应商类型');
  assert.match((providerError as Error).message, /^API_401/);
  assert.equal(requests, 2);
  const { executeHeadless } = await import('../api/headless');
  // 使用真正的 runAgent，不注入模型执行器；仅 HTTP 与本地桌面桥由隔离夹具替代。
  storage.clear();
  const { resetProviderFailure } = await import('../api/providerConfig');
  resetProviderFailure('qwen');
  const throughAgent = await executeHeadless({ prompt: '只回答一句话', workspace: '/fixture',
    allowWrite: false, outputFormat: 'json', maxRounds: 1 }, {
    resolveModel: () => ({ providerId: 'qwen', model: 'qwen-plus', apiKey: 'fixture-key' }),
  });
  assert.equal(throughAgent.exitCode, 4, JSON.stringify(throughAgent.payload));
  assert.equal(throughAgent.success, false);
  assert.equal(requests, 3, '真实 Agent 必须到达 HTTP 夹具，而非仅命中旧冷却状态');
} finally {
  globalThis.fetch = originalFetch;
}
console.log('PASS headless 真实运行标记使用Node fetch，不依赖测试模式或桌面HTTP插件');
