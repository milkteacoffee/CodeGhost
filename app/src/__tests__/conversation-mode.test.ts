import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
const commands: string[] = [];
const invoke = createPersistentKvFixture(async (name: string) => {
  if (name === 'model_trace_policy') return { mode: 'off' };
  commands.push(name); throw new Error('对话不得读取本机：' + name);
});
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const { runAgent } = await import('../api/agent');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../api/providerConfig');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
saveProviderOverride('qwen', { enabled: true, models: ['fixture-chat'], modelCapabilities: { 'fixture-chat': { tools: true, vision: true } } });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} });
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: true, hooks: [{ id: 'fixture-hook', name: 'fixture-hook',
  event: 'task_start', enabled: true, command: 'must-not-run', timeoutSeconds: 1, failurePolicy: 'block' }] });

test('纯对话不需要目录、不签发授权、不加载项目或Hook，沿用模型与计费', async () => {
  const requests: any[] = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)); requests.push(body);
    return new Response('data: {"choices":[{"delta":{"content":"只讨论方案"}}],"usage":{"prompt_tokens":12,"completion_tokens":5}}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await runAgent('请解释并讨论修改方案', { providerId: 'qwen', model: 'fixture-chat', apiKey: 'fixture-key',
    interactionMode: 'chat', workspacePath: 'D:/must-not-read', projectRootPath: 'D:/must-not-read', mode: 'fullauto',
    computerAllowed: true, computerTarget: 'must-not-observe', sessionId: 'chat-fixture', maxIterations: 2 });
  assert.equal(result.text, '只讨论方案'); assert.equal(result.toolCalls, 0); assert.equal(result.mutated, false);
  assert.equal(result.requestCosts?.requests, 1); assert.equal(result.continuationState, undefined);
  assert.equal(requests.length, 1); assert.equal(requests[0].model, 'fixture-chat');
  assert.ok(!requests[0].tools?.length); assert.deepEqual(commands, []);
});

test('对话中模型伪造写入或电脑调用仍被工具边界拒绝', async () => {
  let count = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)); assert.ok(!body.tools?.length); count++;
    const delta = count === 1 ? { tool_calls: [{ index: 0, id: 'forged', type: 'function',
      function: { name: 'write_file', arguments: '{"path":"outside.txt","content":"bad"}' } }] } : { content: '需要用户切换执行入口' };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await runAgent('修改文件', { providerId: 'qwen', model: 'fixture-chat', apiKey: 'fixture-key',
    interactionMode: 'chat', maxIterations: 2, mode: 'fullauto' });
  assert.equal(result.mutated, false); assert.equal(result.successfulToolCalls, 0); assert.deepEqual(commands, []);
});
