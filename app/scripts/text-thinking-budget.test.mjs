import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';
installGlobals(fs.mkdtempSync(path.join(tmpdir(), 'text-budget-')), true);
window.__CODEGHOST_TEST__ = true;
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed } = await import('../src/api/chat.ts');
const { createPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
const original = window.__TAURI_INTERNALS__.invoke;
const invoke = createPersistentKvFixture(async (c, a) => c === 'get_api_key' ? 'explicit-text-budget-key' : original(c, a), new Map());
window.__TAURI_INTERNALS__.invoke = invoke;
window.__TAURI__.core.invoke = invoke;
const cap = 4_194_304;
const chunk = 'x'.repeat(262_144);
const event = o => 'data: ' + JSON.stringify(o) + '\n\n';
let requests, pulls, cancels, frames, textLengths, thinkingLengths;
function setup(protocol) {
  requests = pulls = cancels = 0; textLengths = []; thinkingLengths = [];
  config.saveProviderOverride('qwen', { enabled: true, protocol, baseUrl: 'https://text-budget-fixture.invalid/v1', models: ['first', 'second'], modelCapabilities: { first: { tools: true, contextTokens: 200000 }, second: { tools: true, contextTokens: 200000 } } });
  config.saveProviderOverride('deepseek', { enabled: true, models: ['last'] });
  config.resetProviderFailure('qwen'); config.resetProviderFailure('deepseek');
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['qwen', 'deepseek'], modelOrder: { qwen: ['first'], deepseek: ['last'] }, advanced: { attemptsPerProvider: 1 } });
}
globalThis.fetch = async () => {
  requests++; let i = 0;
  return new Response(new ReadableStream({ pull(s) { pulls++; if (i < frames.length) s.enqueue(new TextEncoder().encode(frames[i++])); else s.close(); }, cancel() { cancels++; } }, { highWaterMark: 0 }));
};
const call = (patch = {}, observeThinking = true) => streamChatDetailed('qwen', 'first', [{ role: 'user', content: 'fixture' }], s => textLengths.push(s.length), undefined, [], 'explicit-text-budget-key', observeThinking ? s => thinkingLengths.push(s.length) : undefined, undefined, { maxAttempts: 1, localeEnhancement: { profile: 'off', autoByProvider: true, glossaryOverrides: {}, stacks: [] }, ...patch });
function delta(p, kind, s) {
  return event(p === 'openai' ? { choices: [{ delta: { [kind === 'text' ? 'content' : 'reasoning_content']: s } }] }
    : p === 'anthropic' ? { type: 'content_block_delta', index: 0, delta: { type: kind === 'text' ? 'text_delta' : 'thinking_delta', [kind === 'text' ? 'text' : 'thinking']: s } }
      : { type: kind === 'text' ? 'response.output_text.delta' : 'response.reasoning_summary_text.delta', delta: s });
}
const done = p => p === 'openai' ? 'data: [DONE]\n\n' : event(p === 'anthropic' ? { type: 'message_stop' } : { type: 'response.completed', response: { status: 'completed' } });
for (const p of ['openai', 'anthropic', 'responses']) {
  for (const kind of ['text', 'thinking']) {
    test(`${p} ${kind} 超限立即取消且不重放或经济升级`, async () => {
      setup(p); frames = Array.from({ length: 16 }, () => delta(p, kind, chunk)).concat(delta(p, kind, 'x'), done(p));
      let caught;
      try { await call({ requireDeclaredCapabilities: true, economyUpgrade: { from: { providerId: 'qwen', model: 'first' }, to: { providerId: 'qwen', model: 'second' } } }); } catch (e) { caught = e; }
      console.log(`EVIDENCE text-budget ${p}/${kind}:requests=${requests},pulls=${pulls},cancels=${cancels},last=${(kind === 'text' ? textLengths : thinkingLengths).at(-1)},error=${caught?.message}`);
      assert.ok(caught); assert.match(caught.message, /STREAM_TEXT_TOO_LARGE/);
      assert.equal(requests, 1); assert.equal(pulls, 17); assert.equal(cancels, 1);
      assert.deepEqual(kind === 'text' ? textLengths : thinkingLengths, Array.from({ length: 16 }, (_, i) => (i + 1) * chunk.length));
    });
  }
  test(`${p} 正文和思考各自精确4Mi允许且按UTF16单位计量`, async () => {
    setup(p); frames = [];
    for (let i = 0; i < 16; i++) { frames.push(delta(p, 'text', '😀'.repeat(131072)), delta(p, 'thinking', chunk)); }
    frames.push(done(p)); const result = await call();
    assert.equal(result.text.length, cap); assert.equal(result.thinking.length, cap); assert.equal(requests, 1);
  });
  test(`${p} 没有思考观察者仍限制累计思考`, async () => {
    setup(p); frames = Array.from({ length: 16 }, () => delta(p, 'thinking', chunk)).concat(delta(p, 'thinking', 'x'), done(p));
    await assert.rejects(call({ requireDeclaredCapabilities: true, economyUpgrade: { from: { providerId: 'qwen', model: 'first' }, to: { providerId: 'qwen', model: 'second' } } }, false), /STREAM_TEXT_TOO_LARGE/); assert.equal(requests, 1); assert.equal(cancels, 1); assert.deepEqual(thinkingLengths, []);
  });
}
for (const p of ['openai', 'anthropic']) {
  test(`${p} 正文数组及对象先提取文本再计量`, async () => {
    setup(p); frames = Array.from({ length: 16 }, () => delta(p, 'text', [{ text: chunk }])).concat(delta(p, 'text', { text: 'x' }), done(p));
    await assert.rejects(call(), /STREAM_TEXT_TOO_LARGE/); assert.equal(requests, 1); assert.equal(cancels, 1); assert.equal(textLengths.at(-1), cap);
    setup(p); frames = [delta(p, 'text', [{ text: 'a' }, { text: 'b' }]), delta(p, 'text', { text: 'c' }), done(p)];
    assert.equal((await call()).text, 'abc');
  });
}
test('Anthropic初始thinking块计入同一累计预算', async () => {
  setup('anthropic'); frames = [event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: chunk } }), ...Array.from({ length: 15 }, () => delta('anthropic', 'thinking', chunk)), event({ type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: 'x' } }), done('anthropic')];
  await assert.rejects(call(), /STREAM_TEXT_TOO_LARGE/); assert.equal(requests, 1); assert.equal(cancels, 1); assert.equal(thinkingLengths.at(-1), cap);
});
test('Responses reasoning_text增量与summary共用思考预算', async () => {
  setup('responses'); frames = Array.from({ length: 16 }, () => delta('responses', 'thinking', chunk)).concat(event({ type: 'response.reasoning_text.delta', delta: 'x' }), done('responses'));
  await assert.rejects(call(), /STREAM_TEXT_TOO_LARGE/); assert.equal(requests, 1); assert.equal(cancels, 1); assert.equal(thinkingLengths.at(-1), cap);
});
