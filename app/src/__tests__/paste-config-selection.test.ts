import assert from 'node:assert/strict';
import { resolvePasteConfig, selectPasteProvider } from '../api/pasteConfig/resolve';

const keys = ['sk-choiceFixture11111111111111', 'sk-choiceFixture22222222222222'];
const urls = ['https://first.example/v1', 'https://second.example/v1'];
const text = JSON.stringify(keys.map((apiKey, i) => ({ apiKey, baseURL: urls[i], model: `choice-${i}`, protocol: i ? 'responses' : 'openai' })));
let calls = 0;
const previous = globalThis.fetch;
globalThis.fetch = (() => { calls++; throw Error('Selection must stay local'); }) as typeof fetch;
try {
  assert.equal(resolvePasteConfig(text).status, 'needs-choice');
  const chosen = resolvePasteConfig(text, { key: 1, url: 1, model: 1, protocol: 1 });
  assert.equal(chosen.status, 'ready', 'explicit choices resolve the ambiguity');
  assert.equal(chosen.configs.length, 1);
  assert.equal(chosen.configs[0].apiKey, keys[1]);
  assert.equal(chosen.configs[0].baseUrl, urls[1]);
  assert.equal(chosen.configs[0].modelHint, 'choice-1');
  assert.equal(chosen.configs[0].protocol, 'responses');
  assert.equal(resolvePasteConfig(text, { key: 1 }).status, 'needs-choice', 'unfinished choice never authorizes network');
  for (const bad of [-1, 2, 0.5, NaN, Infinity]) {
    assert.equal(resolvePasteConfig(text, { key: bad, url: 1, model: 1, protocol: 1 }).status, 'invalid', 'invalid selection rejected');
  }
  assert.equal(resolvePasteConfig(JSON.stringify({ apiKey: keys[0], baseURL: urls[0] })).status, 'ready', 'ordinary input unchanged');
  const unsafe = JSON.stringify([{ apiKey: keys[0], baseURL: 'http://external.example/v1' }, { apiKey: keys[1], baseURL: urls[1] }]);
  assert.equal(resolvePasteConfig(unsafe, { key: 0, url: 0 }).status, 'invalid', 'selected unsafe address refused');
  assert.equal(resolvePasteConfig(keys.join('\n'), { key: 1 }).status, 'needs-provider', 'key selection does not guess a provider');
  const conflicting = JSON.stringify({ OPENAI_API_KEY: keys[0], DEEPSEEK_API_KEY: keys[0], model: 'choice-coder' });
  const conflict = resolvePasteConfig(conflicting);
  assert.equal(conflict.status, 'needs-provider', 'provider conflict must open the available provider picker');
  assert.equal(conflict.configs.length, 0, 'unresolved provider never authorizes a connection');
  assert.equal(conflict.candidates.keys.length, 1, 'duplicate keys cannot offer a way to resolve provider ambiguity');
  assert.equal(resolvePasteConfig(conflicting, { key: 0 }).status, 'needs-provider', 'selecting the same key cannot resolve conflicting provider hints');
  assert.equal(resolvePasteConfig(JSON.stringify({ OPENAI_API_KEY: keys[0], url: 'https://platform.deepseek.com/api_keys' })).status,
    'needs-provider', 'a console address is only a hint and still needs a provider choice');
  assert.equal(resolvePasteConfig(JSON.stringify({ OPENAI_API_KEY: keys[0], DEEPSEEK_API_KEY: keys[0], baseURL: 'https://api.deepseek.com' })).status,
    'ready', 'a supplied API address remains authoritative');
  assert.equal(resolvePasteConfig('ANTHROPIC_API_KEY=sk-sp-fixture0123456789').status,
    'needs-provider', 'prefix conflict must also offer a provider choice');
  const confirmed = selectPasteProvider(conflicting, {}, 'deepseek');
  assert.ok(confirmed, 'explicit provider confirmation offers a usable local configuration');
  const recovered = resolvePasteConfig(confirmed);
  assert.equal(recovered.status, 'ready');
  assert.equal(recovered.configs[0].providerId, 'deepseek');
  assert.equal(recovered.configs[0].baseUrl, 'https://api.deepseek.com');
  assert.equal(recovered.configs[0].apiKey, keys[0]);
  assert.equal(recovered.configs[0].modelHint, 'choice-coder');
  const multiple = JSON.stringify([{ OPENAI_API_KEY: keys[0], model: 'choice-a' }, { DEEPSEEK_API_KEY: keys[1], model: 'choice-b' }]);
  assert.equal(selectPasteProvider(multiple, {}, 'deepseek'), undefined, 'provider choice cannot skip unresolved keys or models');
  assert.equal(resolvePasteConfig(multiple, { key: 1 }).status, 'needs-choice', 'models still require a choice');
  const picked = selectPasteProvider(multiple, { key: 1, model: 1 }, 'deepseek');
  assert.ok(picked);
  const pickedConfig = resolvePasteConfig(picked).configs[0];
  assert.equal(pickedConfig.apiKey, keys[1]);
  assert.equal(pickedConfig.modelHint, 'choice-b', 'provider confirmation preserves explicit model choice');
  for (const providerId of ['missing-provider', 'oneapi', 'openrouter']) {
    assert.equal(selectPasteProvider(conflicting, {}, providerId), undefined, 'only offered official providers can be confirmed');
  }
  assert.equal(selectPasteProvider(text, { key: 999 }, 'deepseek'), undefined, 'stale choices cannot be confirmed');
  assert.equal(selectPasteProvider(JSON.stringify({ apiKey: keys[0], baseURL: urls[0] }), {}, 'deepseek'), undefined,
    'provider choice cannot overwrite an already resolved address');
  const planText = 'ANTHROPIC_API_KEY=sk-sp-fixture0123456789';
  const selectedPlan = selectPasteProvider(planText, {}, 'qwen');
  assert.ok(selectedPlan);
  assert.equal(resolvePasteConfig(selectedPlan).configs[0].baseUrl, 'https://coding.dashscope.aliyuncs.com/v1',
    'confirming the matching provider preserves the supported plan address');
  assert.equal(resolvePasteConfig(selectedPlan).configs[0].providerId, 'qwen', 'the plan retains its provider identity');
  const selectedWorkspace = selectPasteProvider('ANTHROPIC_API_KEY=sk-ws-fixture0123456789', {}, 'qwen');
  assert.ok(selectedWorkspace);
  assert.equal(resolvePasteConfig(selectedWorkspace).status, 'needs-address', 'workspace keys still require their project address');
  const explicitPath = JSON.stringify({ apiKey: keys[0], baseURL: urls[0] + '/responses', protocol: 'openai', extra: { protocol: 'responses' } });
  assert.equal(resolvePasteConfig(explicitPath, { protocol: 0 }).status, 'invalid', 'selected protocol must agree with explicit path');
  assert.equal(resolvePasteConfig(explicitPath, { protocol: 1 }).status, 'ready');
  assert.equal(resolvePasteConfig('x'.repeat(128 * 1024 + 1), { key: 0 }).status, 'invalid', 'limits cannot be bypassed by selection');
  assert.ok(!chosen.message.includes(keys[1]));
  assert.deepEqual(chosen.candidates.keys, keys, 'original choices remain available without serialization');
  assert.equal(calls, 0);
  console.log('PASS paste selection: explicit target, unfinished/invalid choices, safety, protocol, ordinary input, no network');
} finally { globalThis.fetch = previous; }
