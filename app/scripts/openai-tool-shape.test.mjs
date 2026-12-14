import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(), 'tool-shape-')), true);
window.__CODEGHOST_TEST__ = true;
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed } = await import('../src/api/chat.ts');
const { createPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
const original = window.__TAURI_INTERNALS__.invoke;
const invoke = createPersistentKvFixture(async (c, a) => c === 'get_api_key' ? 'explicit-tool-shape-key' : original(c, a), new Map());
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
const event = o => 'data: ' + JSON.stringify(o) + '\n\n';
const valid = { index: 0, id: 'read-0', function: { name: 'read_file', arguments: '{"path":"source.txt"}' } };
let requests, pulls, cancels, frames;
function setup() {
  requests = pulls = cancels = 0;
  config.saveProviderOverride('qwen', { enabled: true, protocol: 'openai', models: ['first', 'second'], modelCapabilities: { first: { tools: true, contextTokens: 200000 }, second: { tools: true, contextTokens: 200000 } } });
  config.saveProviderOverride('deepseek', { enabled: true, models: ['last'], modelCapabilities: { last: { tools: true, contextTokens: 200000 } } });
  config.resetProviderFailure('qwen'); config.resetProviderFailure('deepseek');
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen', 'deepseek'], modelOrder: { qwen: ['first'], deepseek: ['last'] }, advanced: { attemptsPerProvider: 1 } });
}
globalThis.fetch = async () => {
  requests++; let i = 0;
  return new Response(new ReadableStream({ pull(s) { pulls++; if (i < frames.length) s.enqueue(new TextEncoder().encode(frames[i++])); else s.close(); }, cancel() { cancels++; } }, { highWaterMark: 0 }));
};
const call = upgrade => streamChatDetailed('qwen', 'first', [{ role: 'user', content: 'fixture' }], () => {}, undefined, [{ name: 'read_file', description: 'fixture', inputSchema: { type: 'object' } }], 'explicit-tool-shape-key', undefined, undefined, { maxAttempts: 3, requireDeclaredCapabilities: true, ...(upgrade ? { economyUpgrade: { from: { providerId: 'qwen', model: 'first' }, to: { providerId: 'qwen', model: 'second' } } } : {}), localeEnhancement: { profile: 'off', autoByProvider: true, glossaryOverrides: {}, stacks: [] } });
for (const [label, value] of [['object', {}], ['number', 42], ['boolean', true], ['string', 'bad'], ['null-entry', [null]], ['number-entry', [42]], ['string-entry', ['bad']], ['boolean-entry', [true]], ['array-entry', [[]]], ['valid-then-null', [valid, null]]]) {
  for (const upgrade of [false, true]) test(`invalid tool_calls ${label}, upgrade=${upgrade} stops without replay`, async () => {
    setup(); frames = [event({ choices: [{ delta: { tool_calls: value } }] }), event({ choices: [{ delta: { content: 'must not be read' } }] }), 'data: [DONE]\n\n'];
    let caught; try { await call(upgrade); } catch (e) { caught = e; }
    console.log(`EVIDENCE tool-shape ${label} upgrade=${upgrade}: error=${caught?.message},requests=${requests},pulls=${pulls},cancels=${cancels}`);
    assert.match(caught?.message ?? '', /STREAM_INVALID_TOOL_CALL/);
    assert.equal(requests, 1); assert.equal(pulls, 1); assert.equal(cancels, 1);
  });
}
for (const delta of [{}, { tool_calls: null }, { tool_calls: [] }]) test(`absent/null/empty tool list preserves text ${JSON.stringify(delta)}`, async () => {
  setup(); frames = [event({ choices: [{ delta: { content: 'normal answer', ...delta } }] }), 'data: [DONE]\n\n'];
  const result = await call(true); assert.equal(result.text, 'normal answer'); assert.deepEqual(result.toolCalls, []); assert.equal(requests, 1);
});
test('valid fragmented tool call retains exact arguments', async () => {
  setup(); frames = [event({ choices: [{ delta: { tool_calls: [{ ...valid, function: { name: 'read_file', arguments: '{"path":' } }] } }] }), event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"source.txt"}' } }] } }] }), 'data: [DONE]\n\n'];
  const result = await call(true); assert.equal(result.toolCalls.length, 1); assert.deepEqual(result.toolCalls[0].arguments, { path: 'source.txt' }); assert.equal(requests, 1);
});
