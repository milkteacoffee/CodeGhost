import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
let reads = 0;
const invoke = createPersistentKvFixture(async command => {
  if (command === 'get_api_key') return 'synthetic-only-key';
  if (command === 'read_file') { reads++; return { success: true, data: '已读取的独立合成文件' }; }
  if (command === 'path_exists') return { success: true, data: false };
  return null;
});
const localStorage = { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
Object.assign(globalThis, { localStorage, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } },
  __TAURI_INTERNALS__: { invoke }, dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} } });
const { runAgent } = await import('../api/agent');
const { projectTaskCompletion } = await import('../api/taskOutcome');
const { saveAgentSettings, getAgentSettings } = await import('../api/agentSettings');
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false,
  autoVerifyAfterEdits: false });
const options = { providerId: 'qwen', model: 'fixture', apiKey: 'synthetic-only-key', mode: 'fullauto' as const,
  allowedTools: ['read_file'], workspacePath: 'D:/fixture/empty-reply', maxIterations: 5 };

for (const restored of [true, false]) {
  test('工具后只有思考没有正文：' + (restored ? '有限恢复且工具不重放' : '达到上限明确未完成'), async () => {
    const requests: Array<{ messages: unknown[] }> = []; reads = 0;
    globalThis.fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      const number = requests.length;
      assert.ok(number <= 4, '空回复恢复不得无限请求');
      const delta = number === 1 ? { tool_calls: [{ index: 0, id: 'read-original', type: 'function',
        function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' } }] }
        : restored && number === 3 ? { content: '已根据读取结果完成分析。' } : { reasoning_content: `合成阶段${number}，无可展示正文。` };
      return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: number === 1 ? 'tool_calls' : 'stop' }] })
        + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    const result = await runAgent('读取并分析文件', options);
    assert.equal(reads, 1, '已执行的读取不能重放');
    assert.match(JSON.stringify(requests[2]), /empty_reply_recovery/);
    assert.equal(result.summaryFailure === undefined, restored);
    assert.equal(projectTaskCompletion(result, result.toolCalls).status, restored ? 'done' : 'err');
    if (restored) assert.match(result.text, /完成分析/);
    else assert.match(result.text, /尚未完成/);
  });
}

test('最后一轮工具后的无工具总结仍为空时明确失败，不能标记成功', async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    const delta = requests === 1 ? { tool_calls: [{ index: 0, id: 'final-read', type: 'function',
      function: { name: 'read_file', arguments: '{"path":"fixture.txt"}' } }] } : { reasoning_content: '只有合成思考。' };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: requests === 1 ? 'tool_calls' : 'stop' }] })
      + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await runAgent('读取并报告结果', { ...options, maxIterations: 1 });
  assert.equal(requests, 2);
  assert.match(result.summaryFailure ?? '', /最终说明/);
  assert.equal(projectTaskCompletion(result, result.toolCalls).status, 'err');
});
