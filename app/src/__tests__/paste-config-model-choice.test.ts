import assert from 'node:assert/strict';

const secret = 'sk-' + 'fixtureCatalog'.repeat(3);
const storage = new Map<string, string>();
const credentials = new Map<string, string>();
let catalogs = 0;
let probes = 0;
let writes = 0;
let responseMode = 'valid';
let catalogMode = 'unknown';
let onCatalog: (() => void) | undefined;
let onProbe: (() => void) | undefined;
const requestedModels: string[] = [];
const invoke = async (command: string, args: Record<string, unknown> = {}): Promise<unknown> => {
  if (command === 'discover_model_catalog') {
    catalogs++;
    assert.equal(args.baseUrl, 'https://relay.example.net/v1');
    assert.ok(args.apiKey === secret, 'catalog uses only the supplied fixture credential');
    onCatalog?.();
    if (catalogMode === 'known') return [{ id: 'fixture-coder', capabilities: { tools: true } }];
    return [{ id: 'fixture-alpha', capabilities: {} }, { id: 'fixture-beta' }];
  }
  if (command === 'get_api_key') return credentials.get(String(args.providerId)) ?? '';
  if (command === 'set_api_key') { writes++; credentials.set(String(args.providerId), String(args.apiKey)); return; }
  if (command === 'delete_api_key') { credentials.delete(String(args.providerId)); return; }
  throw new Error('Unexpected native operation');
};
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  window: { __CODEGHOST_TEST__: true, __TAURI_INTERNALS__: { invoke } },
  fetch: async () => { probes++; throw new Error('Unexpected model request before explicit choice'); },
});
const disk = (await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { resolvePasteConfig } = await import('../api/pasteConfig/resolve');
const { verifyPasteConfig, verifiedPasteProof, verifyPasteModelChoice, PasteModelChoiceRequired } = await import('../api/pasteConfig/verify');
const { applyPasteConfig } = await import('../api/pasteConfig/apply');
const { getProviderOverride } = await import('../api/providerConfig');
const input = resolvePasteConfig(JSON.stringify({ apiKey: secret, baseURL: 'https://relay.example.net/v1', protocol: 'openai' })).configs[0];
assert.ok(input);
const getChoice = async (signal?: AbortSignal) => verifyPasteConfig(input, signal).then(() => {
  throw new Error('Catalog-only configuration must wait for a model choice');
}, (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'PasteModelChoiceRequired', 'a readable catalog must offer a model choice instead of reporting no catalog');
  assert.ok(error instanceof PasteModelChoiceRequired);
  return error;
});
const choice = await getChoice();
assert.deepEqual(choice.models, ['fixture-alpha', 'fixture-beta']);
assert.equal(catalogs, 1);
assert.equal(probes, 0);
assert.equal(writes, 0);
assert.ok(!JSON.stringify(choice).includes(secret), 'pending choice does not expose credentials');
assert.throws(() => verifiedPasteProof(choice as never), /重新测试/);
await assert.rejects(() => applyPasteConfig(choice as never), /重新测试/);
assert.equal(writes, 0, 'catalog access alone cannot save');
const cancelled = new AbortController(); cancelled.abort();
const beforeInvalid = catalogs + probes;
for (const invalid of [new PasteModelChoiceRequired(choice.models), JSON.parse(JSON.stringify(choice))]) {
  await assert.rejects(() => verifyPasteModelChoice(invalid, 'fixture-alpha'), /补充/);
}
await assert.rejects(() => verifyPasteModelChoice(choice, 'unlisted-model'), /补充/);
await assert.rejects(() => verifyPasteModelChoice(choice, 'fixture-beta', cancelled.signal));
await assert.rejects(() => verifyPasteConfig(input, cancelled.signal));
assert.equal(catalogs + probes, beforeInvalid, 'unproven, unlisted or cancelled choices never request');
const changedChoice = await getChoice();
Object.defineProperty(changedChoice, 'models', { value: ['injected-model'] });
await assert.rejects(() => verifyPasteModelChoice(changedChoice, 'injected-model'), /补充/);
assert.equal(probes, 0, 'edited choices cannot authorize a test');

globalThis.fetch = async (url, init) => {
  probes++;
  const body = JSON.parse(String(init?.body));
  requestedModels.push(body.model);
  assert.equal(String(url), 'https://relay.example.net/v1/chat/completions');
  assert.equal(init?.redirect, 'error');
  assert.ok(new Headers(init?.headers).get('Authorization') === `Bearer ${secret}`);
  assert.ok(!String(init?.body).includes(secret));
  onProbe?.();
  if (responseMode === 'http') return new Response('rejected fixture credential', { status: 401 });
  const nonce = String(body.messages[0].content).match(/nonce "([^"]+)"/)?.[1];
  assert.ok(nonce);
  const event = responseMode === 'text'
    ? { choices: [{ delta: { content: 'I can write code' }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 30 } }
    : { choices: [{ delta: { tool_calls: [{ index: 0, id: 'choice-probe', type: 'function', function: {
      name: 'codeghost_development_probe', arguments: JSON.stringify({ nonce: responseMode === 'nonce' ? 'wrong' : nonce, code: 'export const answer = 42;' }),
    } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 30 } };
  return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
};
const beforeTestCatalogs = catalogs;
for (responseMode of ['text', 'nonce', 'http']) {
  const before: number = probes;
  await assert.rejects(() => verifyPasteModelChoice(choice, 'fixture-beta'), /未通过|密钥/);
  assert.equal(probes, before + 1, 'each explicit attempt tests only the selected model once');
  assert.equal(requestedModels.at(-1), 'fixture-beta');
  assert.equal(catalogs, beforeTestCatalogs, 'failed model selection keeps the same directory');
  assert.equal(writes, 0, 'failed tests never save');
}
responseMode = 'valid';
const duringTest = new AbortController();
onProbe = () => duringTest.abort();
await assert.rejects(() => verifyPasteModelChoice(choice, 'fixture-beta', duringTest.signal));
onProbe = undefined;
assert.equal(writes, 0);
const original = JSON.stringify(choice);
const result = await verifyPasteModelChoice(choice, 'fixture-beta');
assert.equal(result.codingModel, 'fixture-beta');
assert.equal(result.untestedCandidates, 1);
assert.deepEqual(result.models, ['fixture-beta', 'fixture-alpha']);
assert.equal(result.usage.inputTokens + result.usage.outputTokens, 110);
assert.equal(result.economyModel, undefined);
assert.equal(verifiedPasteProof(result).config.protocol, 'openai');
assert.equal(verifiedPasteProof(result).config.modelHint, 'fixture-beta');
assert.equal(catalogs, beforeTestCatalogs, 'selected test reuses its in-memory directory');
assert.equal(writes, 0, 'successful test still waits for save');
assert.equal(JSON.stringify(choice), original, 'test preserves pending selection');
responseMode = 'text';
await assert.rejects(() => verifyPasteModelChoice(choice, 'fixture-alpha'), /未通过/);
responseMode = 'valid';
const afterFailedAlternative = await verifyPasteModelChoice(choice, 'fixture-beta');
assert.equal(afterFailedAlternative.untestedCandidates, 0, 'a failed completed test is not reported as untested');
assert.equal(afterFailedAlternative.codingModel, 'fixture-beta');
assert.ok(!JSON.stringify(result).includes(secret));
await assert.rejects(() => applyPasteConfig(structuredClone(result)), /重新测试/);
const saved = await applyPasteConfig(result);
assert.equal(saved.model, 'fixture-beta');
assert.ok(credentials.get(saved.providerId) === secret);
assert.equal(writes, 1);
assert.equal(getProviderOverride(saved.providerId).baseUrl, 'https://relay.example.net/v1');
assert.equal(getProviderOverride(saved.providerId).enabled, true);
assert.ok(!JSON.stringify([...storage, ...disk]).includes(secret), 'ordinary storage excludes credentials');
assert.ok([...disk.keys(), ...storage.keys()].some(key => key.includes('usage-ledger')), 'failed and successful test usage is recorded');

const duringCatalog = new AbortController(); onCatalog = () => duringCatalog.abort();
await assert.rejects(() => verifyPasteConfig(input, duringCatalog.signal), error => !(error instanceof PasteModelChoiceRequired));
onCatalog = undefined;
catalogMode = 'known';
const beforeKnown = probes;
assert.equal((await verifyPasteConfig(input)).codingModel, 'fixture-coder', 'existing recommended model behavior is preserved');
assert.equal(probes, beforeKnown + 1);
assert.equal(writes, 1);
console.log('PASS paste model choice: readable catalog, zero automatic probes, bound selection, one-model tests, failure/cancel recovery, explicit save and secret-free storage');
