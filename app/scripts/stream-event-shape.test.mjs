import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(), 'event-shape-')), true);
window.__CODEGHOST_TEST__ = true;
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed, consumeSse } = await import('../src/api/chat.ts');
const { createPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
const original = window.__TAURI_INTERNALS__.invoke;
const invoke = createPersistentKvFixture(async (c, a) => c === 'get_api_key' ? 'explicit-event-shape-key' : original(c, a), new Map());
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
const event = o => 'data: ' + JSON.stringify(o) + '\n\n';
let requests, pulls, cancels, frames;
function setup(protocol = 'openai') {
  requests = pulls = cancels = 0;
  config.saveProviderOverride('qwen', { enabled: true, protocol, baseUrl: 'https://event-shape-fixture.invalid/v1', models: ['first', 'second'], modelCapabilities: { first: { tools: true, contextTokens: 200000 }, second: { tools: true, contextTokens: 200000 } } });
  config.saveProviderOverride('deepseek', { enabled: true, models: ['last'], modelCapabilities: { last: { tools: true, contextTokens: 200000 } } });
  config.resetProviderFailure('qwen'); config.resetProviderFailure('deepseek');
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen', 'deepseek'], modelOrder: { qwen: ['first'], deepseek: ['last'] }, advanced: { attemptsPerProvider: 1 } });
}
function response() {
  let i = 0;
  return new Response(new ReadableStream({ pull(s) { pulls++; if (i < frames.length) s.enqueue(new TextEncoder().encode(frames[i++])); else s.close(); }, cancel() { cancels++; } }, { highWaterMark: 0 }));
}
globalThis.fetch = async () => { requests++; return response(); };
const call = upgrade => streamChatDetailed('qwen', 'first', [{ role: 'user', content: 'fixture' }], () => {}, undefined, [{ name: 'read_file', description: 'fixture', inputSchema: { type: 'object' } }], 'explicit-event-shape-key', undefined, undefined, { maxAttempts: 3, requireDeclaredCapabilities: true, ...(upgrade ? { economyUpgrade: { from: { providerId: 'qwen', model: 'first' }, to: { providerId: 'qwen', model: 'second' } } } : {}), localeEnhancement: { profile: 'off', autoByProvider: true, glossaryOverrides: {}, stacks: [] } });
for (const [label, payload, detail] of [
  ['message', { type: 'error', message: 'upstream overloaded' }, 'upstream overloaded'],
  ['code', { type: 'error', code: 'upstream_failed' }, 'upstream_failed'],
  ['empty', { type: 'error' }, '供应商流式错误'],
  ['nested', { error: { message: 'nested failure' } }, 'nested failure'],
]) for (const upgrade of [false, true]) test(`OpenAI ${label} error after text fails, upgrade=${upgrade}`, async () => {
  setup(); frames = [event({ choices: [{ delta: { content: 'partial answer' } }] }), event(payload), event({ choices: [{ delta: { content: 'unread' } }] }), 'data: [DONE]\n\n'];
  let caught; try { await call(upgrade); } catch (e) { caught = e; }
  console.log(`EVIDENCE ${label} upgrade=${upgrade}: error=${caught?.message},requests=${requests},pulls=${pulls},cancels=${cancels}`);
  assert.match(caught?.message ?? '', /STREAM_PROVIDER_ERROR/); assert.ok(caught.message.includes(detail));
  assert.equal(requests, 1); assert.equal(pulls, 2); assert.equal(cancels, 1);
});
for (const protocol of ['openai', 'anthropic', 'responses']) for (const payload of [null, [], 42, true, 'text']) test(`${protocol} rejects ${JSON.stringify(payload)} without replay`, async () => {
  setup(protocol); frames = [event(payload), 'data: [DONE]\n\n'];
  let caught; try { await call(true); } catch (e) { caught = e; }
  console.log(`EVIDENCE ${protocol} ${JSON.stringify(payload)}: error=${caught?.message},requests=${requests},pulls=${pulls},cancels=${cancels}`);
  assert.match(caught?.message ?? '', /STREAM_INVALID_EVENT/); assert.equal(requests, 1); assert.equal(pulls, 1); assert.equal(cancels, 1);
});
test('malformed event never reaches observers', async () => {
  setup(); frames = [event(null)]; let calls = 0;
  await assert.rejects(consumeSse(response(), () => calls++), /STREAM_INVALID_EVENT/); assert.equal(calls, 0); assert.equal(cancels, 1);
});
test('unknown object and usage tail preserve normal answer', async () => {
  setup(); frames = [event({ type: 'gateway.metadata', message: 'not an error' }), event({ choices: [{ delta: { content: 'complete' }, finish_reason: 'stop' }] }), event({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }), 'data: [DONE]\n\n'];
  const result = await call(true); assert.equal(result.text, 'complete'); assert.equal(result.usage.inputTokens, 7); assert.equal(result.usage.outputTokens, 3); assert.equal(requests, 1);
});
