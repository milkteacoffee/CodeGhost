import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentKvFixture } from './persistent-kv-fixture';
import { DEFAULT_PERSONALIZATION, personalizationIdentity } from '../api/personalization';
import { requestCompanionReply } from '../api/companionChat';
import { hydratePersistentKv, persistentStorage, flushPersistentKv } from '../api/persistentKv';

const local = new Map<string, string>();
const disk = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => local.set(key, value), removeItem: (key: string) => local.delete(key) } });
const invoke = createPersistentKvFixture(async (command, args) => {
  if (command === 'get_api_key') { return 'synthetic-key'; }
  if (command === 'list_configured_providers') { return (args!.providerIds as string[]).map(id => ({ id, has_key: id === 'deepseek' })); }
  throw new Error('Unexpected native call: ' + command);
}, disk);
Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke },
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} } });
await hydratePersistentKv();
const settings = { ...DEFAULT_PERSONALIZATION, companionModel: { providerId: 'deepseek', model: 'DeepSeek V3.2' } };
persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ personalization: settings }));
persistentStorage.setItem('codeghost.provider-config.v1', JSON.stringify({ providers: { deepseek: {
  enabled: true, protocol: 'openai', baseUrl: 'https://fixture.invalid/v1', models: [settings.companionModel.model],
} } }));
const requests: Array<Record<string, unknown>> = [];
let fail = false;
globalThis.fetch = async (_input, init) => {
  requests.push(JSON.parse(String(init?.body)));
  if (fail) { return new Response('{"error":{"message":"synthetic invalid input"}}', { status: 400 }); }
  return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '合成闲聊' } }] }) + '\n\n'
    + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })
    + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
};

test('真实共享请求层完成陪伴调用并入账，失败单次请求无工具无回退', async () => {
  const result = await requestCompanionReply({ prompt: '你好', history: [], expected: personalizationIdentity(settings) });
  assert.equal(result.text, '合成闲聊'); assert.equal(result.model, settings.companionModel.model);
  assert.equal(requests.length, 1); assert.equal((requests[0].tools as unknown[] | undefined)?.length ?? 0, 0);
  assert.match(JSON.stringify(requests[0]), /没有项目文件、工具/);
  assert.equal((requests[0].messages as Array<{ content: string }>).at(-1)?.content, '你好');
  await flushPersistentKv();
  const ledger = JSON.parse(disk.get('codeghost.usage-ledger.v1')!);
  assert.ok(ledger.entries.some((item: { purpose: string; requests: number }) => item.purpose === 'companion' && item.requests === 1));
  fail = true;
  await assert.rejects(requestCompanionReply({ prompt: '再次发送', history: [], expected: personalizationIdentity(settings) }));
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(disk.get('codeghost.prefs.v1')!).personalization.companionModel.model, settings.companionModel.model);
});
