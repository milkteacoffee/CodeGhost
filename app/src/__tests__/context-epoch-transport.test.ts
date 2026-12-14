import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { createContextEpochTracker } from '../api/contextEpoch';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
}, window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async () => null) } } });
const { saveProviderOverride, saveModelRoutingConfig } = await import('../api/providerConfig');
const { streamChatDetailed } = await import('../api/chat');
const { restoreRequestAudit } = await import('../api/requestAudit');
const binding = { sessionId: 'epoch-transport', workspace: 'D:/epoch-transport' };
const epoch = createContextEpochTracker(binding).commit({ committed: true, reason: 'automatic-window',
  droppedMessages: 4, beforeTokens: 9000, afterTokens: 3000 })!;
const originalFetch = globalThis.fetch;

test('三个原生协议保持出站JSON一致，整理身份仅进入本地请求审计并可恢复', async () => {
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['oneapi'], modelOrder: {} });
  for (const protocol of ['openai', 'responses', 'anthropic'] as const) {
    saveProviderOverride('oneapi', { protocol, enabled: true, baseUrl: 'https://epoch-fixture.invalid/v1', models: ['synthetic'] });
    const bodies: string[] = [];
    globalThis.fetch = async (_url, init) => {
      bodies.push(String(init?.body));
      const frames = protocol === 'openai'
        ? [{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 1 } }, '[DONE]']
        : protocol === 'responses' ? [{ type: 'response.output_text.delta', delta: 'OK' },
          { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 100, output_tokens: 1 } } }]
        : [{ type: 'message_start', message: { usage: { input_tokens: 100 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' }];
      return new Response(frames.map(frame => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } });
    };
    try {
      const request = (stamp: typeof epoch | undefined) => streamChatDetailed('oneapi', 'synthetic', [{ role: 'user', content: 'fixture' }],
        () => undefined, undefined, [], 'synthetic-key', undefined, undefined, {
          singleProvider: true, maxAttempts: 1, logSessionId: binding.sessionId, contextEpoch: stamp,
          localeEnhancement: { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} },
        });
      const before = await request(undefined);
      const after = await request(epoch);
      assert.equal(bodies.length, 2);
      assert.equal(bodies[1], bodies[0], '本地整理身份不得改变供应商参数、历史或缓存键');
      assert.equal(before.audit?.contextEpoch, undefined);
      assert.deepEqual(after.audit?.contextEpoch, epoch);
      assert.deepEqual(restoreRequestAudit(JSON.parse(JSON.stringify(after.audit)))?.contextEpoch, epoch);
      assert.equal(after.audit?.cachePrefix?.contextEpoch?.id, epoch.id);
    } finally { globalThis.fetch = originalFetch; }
  }
});

test('前缀诊断失败时仍独立保留实际整理事实，不能为诊断失败重发请求', async () => {
  saveProviderOverride('oneapi', { protocol: 'openai', enabled: true, baseUrl: 'https://epoch-fixture.invalid/v1', models: ['synthetic'] });
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('TRANSPORT_NETWORK: synthetic'); };
  const observed: import('../api/requestObservation').RequestObservation[] = [];
  try {
    await assert.rejects(streamChatDetailed('oneapi', 'synthetic', [{ role: 'user', content: 'fixture' }], () => undefined,
      undefined, [], 'synthetic-key', undefined, undefined, { singleProvider: true, maxAttempts: 1,
        logSessionId: binding.sessionId, contextEpoch: epoch, onRequestCompleted: event => observed.push(event) }));
    assert.equal(calls, 1);
    assert.equal(observed.length, 1);
    assert.deepEqual(observed[0].audit?.contextEpoch, epoch);
    assert.equal(observed[0].outcome, 'failure');
  } finally { globalThis.fetch = originalFetch; }
});
