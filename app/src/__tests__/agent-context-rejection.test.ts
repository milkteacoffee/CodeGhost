import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import type { ChatMessage } from '../api/chat';
import type { ContextUsage } from '../api/contextUsage';

const storage = new Map<string, string>();
let reads = 0;
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: createPersistentKvFixture(async command => {
  if (command === 'get_api_key') return 'fixture-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'read_file') { reads++; return { success: true, data: '合成文件结果' }; }
  return null;
}) } } } });
Object.assign(window, { __TAURI_INTERNALS__: { invoke: window.__TAURI__!.core!.invoke } });
const { runAgent } = await import('../api/agent');
const { saveModelRoutingConfig, saveProviderOverride } = await import('../api/providerConfig');
const { measureContextUsage } = await import('../api/contextUsage');
const { TaskBudgetPaused } = await import('../api/taskUsageBudget');
saveProviderOverride('oneapi', { nativeOutput: false, enabled: true, protocol: 'openai', baseUrl: 'https://context-rejection.invalid/v1', models: ['gpt-6.1-sol'],
  modelCapabilities: { 'gpt-6.1-sol': { reasoning: 'openai-xhigh-required' } } });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['oneapi'], modelOrder: {} });
const target = { providerId: 'oneapi', model: 'gpt-6.1-sol' };
const options = { ...target, apiKey: 'fixture-key', useSelectedModel: true, mode: 'fullauto' as const,
  reasoningLevel: '超高' as const, maxContextTokens: 1000000, maxIterations: 1, allowedTools: ['read_file'],
  localeEnhancement: { profile: 'off' as const, autoByProvider: true, glossaryOverrides: {}, stacks: [] } };
const history = (): ChatMessage[] => Array.from({ length: 24 }, (_, index) => [
  { role: 'user' as const, content: '合成任务' + index },
  { role: 'assistant' as const, content: '合成进展', toolExchange: [{
    call: { id: 'old-read-' + index, name: 'read_file', arguments: { path: 'fixture.ts' } },
    content: 'CONTEXT_EVIDENCE_' + 'x'.repeat(130000), isError: false,
  }] },
]).flat();
const reject = () => new Response(JSON.stringify({ error: { message: 'Your input exceeds the context window of this model.' } }),
  { status: 400, headers: { 'content-type': 'application/json' } });
const reply = (delta = { content: '合成资料说明已完成；未运行项目验证。' } as Record<string, unknown>) => new Response('data: '
  + JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 500000, completion_tokens: 20 } }) + '\n\ndata: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });

test('实际Agent收到上下文400后先缩小历史，同模型同思考同回复预算只恢复一次', async () => {
  const originalFetch = globalThis.fetch;
  const bodies: Array<Record<string, any>> = [];
  const snapshots: ContextUsage[] = [];
  const compactions: number[] = [];
  const original = history();
  const before = JSON.stringify(original);
  globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return bodies.length === 1 ? reject() : reply(); };
  try {
    // 先保持历史低于70%自动阈值，才能验证上游拒绝后首次换窗的缩减比例。
    const result = await runAgent('依据已有资料说明，不读写任何文件', { ...options, maxContextTokens: 2000000, history: original,
      sessionId: 'agent-rejection-recover', onContextUsage: usage => snapshots.push(usage),
      onContextCompacted: event => compactions.push(event.droppedMessages) });
    assert.match(result.text, /合成资料说明已完成/);
    assert.equal(bodies.length, 2);
    assert.equal(JSON.stringify(original), before);
    assert.ok(JSON.stringify(bodies[1]).length < JSON.stringify(bodies[0]).length * 0.1, '交接换窗后不再保留八成旧工具正文');
    for (const body of bodies) {
      assert.equal(body.model, target.model);
      assert.equal(body.max_completion_tokens, 65536);
      assert.equal(body.reasoning_effort, 'xhigh');
      assert.equal(body.tools.length, 1);
    }
    assert.ok(compactions.some(count => count > 0));
    assert.ok(snapshots.some(usage => usage.rejection));
    assert.equal(snapshots.at(-1)?.rejection, undefined);
    assert.ok((snapshots.at(-1)?.recoveryInputBudget ?? 0) > 0);
    assert.equal(snapshots.at(-1)?.reportedTotal, 500000);
    const { sessionHistory } = await import('../api/sessionHistory');
    const { isContextCheckpoint } = await import('../api/sessionContextReplay');
    assert.ok(result.contextMessages?.some(isContextCheckpoint));
    const saved = original.map(message => message.role === 'user'
      ? { t: 'user' as const, text: String(message.content) }
      : { t: 'text' as const, text: String(message.content), contextMessages: [message] });
    const nextHistory = sessionHistory([...saved, { t: 'user', text: '依据已有资料说明，不读写任何文件' },
      { t: 'text', text: result.text, contextMessages: result.contextMessages }]);
    await runAgent('继续核对现有结论', { ...options, history: nextHistory, sessionId: 'agent-rejection-recover' });
    assert.equal(bodies.length, 3);
    assert.ok(JSON.stringify(bodies[2]).length < JSON.stringify(bodies[0]).length * 0.1, '下一轮仍沿用交接窗口');
  } finally { globalThis.fetch = originalFetch; }
});

test('整理后上游仍拒绝时停止，不能发生第三次请求或循环压缩', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return reject(); };
  try {
    await assert.rejects(runAgent('依据已有资料说明', { ...options, history: history(), sessionId: 'agent-rejection-stop' }), /400|context window/);
    assert.equal(requests, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('运行内强制窗口真实提交后才记录身份，回执与后续请求审计使用相同记录', async () => {
  const originalFetch = globalThis.fetch;
  const epochs: import('../api/contextEpoch').ContextEpoch[] = [];
  const observed: import('../api/requestObservation').RequestObservation[] = [];
  let requests = 0;
  globalThis.fetch = async () => { requests++; return requests === 1 ? reject() : reply(); };
  try {
    await runAgent('依据已有资料说明，不读写任何文件', { ...options, maxContextTokens: 2000000, history: history(),
      sessionId: 'agent-epoch-rejection', workspacePath: 'D:/epoch-fixture',
      onContextEpoch: epoch => { if (epoch) epochs.push(epoch); }, onRequestReceipt: event => observed.push(event) });
    assert.equal(requests, 2);
    assert.equal(epochs.length, 1);
    assert.equal(epochs[0].reason, 'forced-window');
    assert.ok(epochs[0].droppedMessages > 0);
    assert.equal(observed[0].audit?.contextEpoch, undefined);
    assert.equal(observed[1].audit?.contextEpoch?.id, epochs[0].id);
  } finally { globalThis.fetch = originalFetch; }
});

test('成功但供应商不回传用量时也解除拒绝状态，仍保留恢复目标且不伪造真实输入', async () => {
  const originalFetch = globalThis.fetch;
  const snapshots: ContextUsage[] = [];
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return requests === 1 ? reject() : new Response('data: '
      + JSON.stringify({ choices: [{ delta: { content: '合成任务已完成；未运行项目验证。' }, finish_reason: 'stop' }] })
      + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    await runAgent('合成任务', { ...options, history: history(), sessionId: 'agent-rejection-no-usage',
      onContextUsage: usage => snapshots.push(usage) });
    assert.equal(requests, 2);
    assert.equal(snapshots.at(-1)?.rejection, undefined);
    assert.equal(snapshots.at(-1)?.reportedTotal, undefined);
    assert.ok((snapshots.at(-1)?.recoveryInputBudget ?? 0) > 0);
    const { calibratedContextRejection, contextTarget } = await import('../api/contextCalibration');
    assert.equal(calibratedContextRejection('agent-rejection-no-usage', contextTarget(target.providerId, target.model)), undefined);
  } finally { globalThis.fetch = originalFetch; }
});

test('只有不可裁剪的当前输入时本地终止，不把原请求再发一遍', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return reject(); };
  try {
    await assert.rejects(runAgent('CURRENT_TASK_' + 'x'.repeat(3100000),
      { ...options, sessionId: 'agent-rejection-pinned' }), /CONTEXT_RECOVERY_BLOCKED/);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('恢复不重复执行已完成的文件工具', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  reads = 0;
  globalThis.fetch = async () => {
    requests++;
    return requests === 1 ? reply({ tool_calls: [{ index: 0, id: 'fresh-read', type: 'function',
      function: { name: 'read_file', arguments: JSON.stringify({ path: 'fixture.ts' }) } }] })
      : requests === 2 ? reject() : reply();
  };
  try {
    const result = await runAgent('读取fixture.ts后简要说明，不修改文件', { ...options, history: history(),
      workspacePath: 'D:/synthetic-context-fixture', maxIterations: 2, sessionId: 'agent-rejection-tool' });
    assert.match(result.text, /合成资料说明/);
    assert.equal(requests, 3);
    assert.equal(reads, 1);
    assert.equal(result.contextMessages?.filter(message => message.toolExchange?.some(item => item.call.id === 'fresh-read')).length, 1,
      '本轮已执行工具原文随结果保存一次，不因换窗丢失或重放');
  } finally { globalThis.fetch = originalFetch; }
});

test('普通参数400与用户取消不会触发上下文压缩恢复', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; return new Response('unsupported parameter', { status: 400 }); };
  try {
    await assert.rejects(runAgent('合成任务', { ...options, history: history(), sessionId: 'agent-parameter-stop' }), /400/);
    assert.equal(requests, 1);
    const controller = new AbortController();
    requests = 0;
    globalThis.fetch = async () => { requests++; return reject(); };
    await assert.rejects(runAgent('合成任务', { ...options, history: history(), sessionId: 'agent-rejection-cancel',
      signal: controller.signal, onContextUsage: usage => { if (usage.rejection) controller.abort(); } }), /abort/i);
    assert.equal(requests, 1);
    assert.ok(measureContextUsage(history(), []).estimatedTotal > 700000);
  } finally { globalThis.fetch = originalFetch; }
});

test('恢复请求重新经过成本准入，预算拒绝后不得第二次联网', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  let admissions = 0;
  let released = 0;
  globalThis.fetch = async () => { requests++; return reject(); };
  try {
    await assert.rejects(runAgent('合成任务', { ...options, history: history(), sessionId: 'agent-rejection-budget',
      taskUsageBudget: { beforeRequest: async () => undefined, observe: () => undefined,
        beginRequest: async () => {
          admissions++;
          if (admissions > 1) throw new TaskBudgetPaused();
          return () => { released++; };
        } } }), TaskBudgetPaused);
    assert.equal(admissions, 2);
    assert.equal(requests, 1);
    assert.equal(released, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('已经输出内容后出现上下文错误不得自动重放任务', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '已有部分输出' } }] })
      + '\n\ndata: ' + JSON.stringify({ error: { message: 'API_400: maximum context length exceeded' } }) + '\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    await assert.rejects(runAgent('合成任务', { ...options, history: history(), sessionId: 'agent-rejection-partial' }),
      /STREAM_PROVIDER_ERROR|context length/);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = originalFetch; }
});
