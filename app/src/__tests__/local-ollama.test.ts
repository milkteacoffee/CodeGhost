import assert from 'node:assert/strict';
import test from 'node:test';
import { createOllamaClient, normalizeOllamaPullId, OLLAMA_PRESETS } from '../api/localOllama';
import { isLocalOllamaModel, ollamaOrigin, OLLAMA_PROVIDER } from '../api/ollamaEndpoint';
import { recommendOllamaModel } from '../api/ollamaRecommendation';
import type { LocalModelEnvironment } from '../api/systemResources';
import { buildFailoverCandidates, getEffectiveEndpoint, getModelRoutingConfig, getPricing, hasModelAccess, saveProviderOverride } from '../api/providerConfig';

test('Ollama accepts a custom loopback port and refuses remote, credentialed or cloud targets', () => {
  assert.equal(ollamaOrigin(' http://localhost:4242/v1/ '), 'http://localhost:4242');
  assert.equal(ollamaOrigin('http://[::1]:11434'), 'http://[::1]:11434');
  for (const url of ['https://localhost', 'http://localhost.example.com', 'http://localhost@other.org',
    'http://user@127.0.0.1:11434', 'http://127.0.0.1/api/pull', 'http://127.0.0.1/?token=private']) {
    assert.equal(ollamaOrigin(url), '');
  }
  for (const id of ['qwen2.5-coder:7b', 'local/gguf:latest']) assert.equal(isLocalOllamaModel(id), true);
  for (const id of ['gpt-oss:120b-cloud', '../invalid', 'hf.co/a/model?query=x']) assert.equal(isLocalOllamaModel(id), false);
});

test('a detected 7B model can load without downloading or sending a prompt', async () => {
  const requests: Array<{ path: string; body: unknown }> = [];
  const client = createOllamaClient('http://127.0.0.1:11434', async (url, options) => {
    const path = new URL(url).pathname;
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).has('authorization'), false);
    requests.push({ path, body: typeof options.body === 'string' ? JSON.parse(options.body) : null });
    if (path === '/api/tags') return Response.json({ models: [
      { name: 'qwen2.5-coder:7b', size: 4750000000, details: { parameter_size: '7.6B' } },
      { name: 'hosted:latest', size: 42, remote_host: 'https://example.invalid' },
    ] });
    if (path === '/api/show') return Response.json({ details: { parameter_size: '7.6B' } });
    if (path === '/api/generate') return Response.json({ done: true });
    assert.fail('unexpected network path ' + path);
  });
  const models = await client.list();
  assert.deepEqual(models, [{ id: 'qwen2.5-coder:7b', parameters: '7.6B', size: 4750000000 }]);
  await client.load(models[0].id);
  assert.deepEqual(requests.map(request => request.path), ['/api/tags', '/api/show', '/api/generate']);
  assert.deepEqual(requests.at(-1)?.body, { model: 'qwen2.5-coder:7b', stream: false, keep_alive: '5m' });
});

test('Ollama downloads accept tagged models and namespace names from the model library', () => {
  assert.equal(normalizeOllamaPullId(' qwen2.5-coder:7b '), 'qwen2.5-coder:7b');
  assert.equal(normalizeOllamaPullId('qwen3.5:9b'), 'qwen3.5:9b');
  assert.equal(normalizeOllamaPullId('author/model'), 'author/model:latest');
  assert.equal(normalizeOllamaPullId('qwen3'), 'qwen3:latest');
  for (const value of ['', 'qwen3:', 'https://ollama.com/library/gemma2', 'gpt-oss:120b-cloud', 'other.test/library/model', '../model']) {
    assert.equal(normalizeOllamaPullId(value), '', value);
  }
  assert.ok(OLLAMA_PRESETS.some(model => model.id === 'qwen2.5-coder:7b'));
  assert.ok(OLLAMA_PRESETS.some(model => model.id === 'qwen3.5:9b'));
});

test('streamed downloads report progress and require explicit success', async () => {
  const encoder = new TextEncoder();
  const first = '{"status":"downloading","digest":"sha256:0123456789abcdef","total":200,"completed":50}';
  const stream = (last: string) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(first.slice(0, 30)));
      controller.enqueue(encoder.encode(first.slice(30) + '\n' + last));
      controller.close();
    },
  }));
  const fractions: number[] = [];
  const client = createOllamaClient('http://localhost:11434', async (url, options, transportOptions) => {
    assert.equal(url, 'http://localhost:11434/api/pull');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(String(options.body)), { model: 'author/model:latest', stream: true });
    assert.equal(transportOptions?.timeoutMs, 7_200_000);
    return stream('{"status":"success"}\n');
  });
  await client.pull('author/model', progress => { if (progress.fraction !== undefined) fractions.push(progress.fraction); });
  assert.deepEqual(fractions, [0.25]);
  await assert.rejects(createOllamaClient('http://localhost', async () => stream(''))
    .pull('qwen2.5:1.5b', () => {}), /尚未确认完成/);
  await assert.rejects(client.pull('gemma2:9b-cloud', () => {}), /模型库/);
  await assert.rejects(createOllamaClient('http://localhost', async () => stream('{"error":"pull model manifest: file does not exist"}\n'))
    .pull('example:9b', () => {}), /核对名称和标签/);
});

test('keyless local route is bound to its own endpoint and absent from cloud failover', () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } });
  saveProviderOverride(OLLAMA_PROVIDER, { enabled: true, baseUrl: 'http://127.0.0.1:11435/v1', models: ['qwen2.5-coder:7b'] });
  assert.equal(hasModelAccess(OLLAMA_PROVIDER, ''), true);
  assert.equal(hasModelAccess('openai', ''), false);
  assert.equal(getEffectiveEndpoint(OLLAMA_PROVIDER), 'http://127.0.0.1:11435/v1/chat/completions');
  assert.deepEqual(getPricing(OLLAMA_PROVIDER, 'qwen2.5-coder:7b'), { currency: 'CNY', inputPerMillion: 0, outputPerMillion: 0 });
  const routing = { ...getModelRoutingConfig(), failoverEnabled: true, providerOrder: ['openai', OLLAMA_PROVIDER] };
  assert.deepEqual(buildFailoverCandidates(OLLAMA_PROVIDER, 'qwen2.5-coder:7b', routing),
    [{ providerId: OLLAMA_PROVIDER, model: 'qwen2.5-coder:7b' }]);
  assert.ok(buildFailoverCandidates('openai', 'fixture', routing).every(target => target.providerId !== OLLAMA_PROVIDER));
  saveProviderOverride(OLLAMA_PROVIDER, { baseUrl: 'https://example.invalid/v1' });
  assert.equal(getEffectiveEndpoint(OLLAMA_PROVIDER), '');
  assert.equal(hasModelAccess(OLLAMA_PROVIDER, ''), false);
});

const gib = 1024 ** 3;
const device = (memoryGiB: number, patch: Partial<LocalModelEnvironment> = {}): LocalModelEnvironment => ({
  availableMemoryBytes: memoryGiB * gib, logicalProcessors: 8, dedicatedVideoMemoryBytes: null,
  unifiedMemory: false, modelDiskAvailableBytes: 100e9, ...patch,
});
const neverInspect = async () => assert.fail('no installed model should be inspected');

test('hardware-based suggestions combine available RAM, compute class and download space', async () => {
  const cases = [
    [device(3), 'qwen2.5:1.5b'],
    [device(7.99), 'qwen2.5:3b'],
    [device(8.6), 'qwen2.5-coder:7b'],
    [device(12, { dedicatedVideoMemoryBytes: 8 * gib }), 'qwen3.5:9b'],
    [device(12, { unifiedMemory: true }), 'qwen3.5:9b'],
    [device(12, { logicalProcessors: 4 }), 'qwen2.5:3b'],
    [device(8.6, { modelDiskAvailableBytes: 3e9 }), 'qwen2.5:3b'],
    [device(12, { unifiedMemory: true, modelDiskAvailableBytes: 6e9 }), 'qwen2.5-coder:7b'],
  ] as const;
  for (const [environment, id] of cases) {
    const suggestion = await recommendOllamaModel(environment, [], neverInspect);
    assert.equal(suggestion.kind, 'download');
    assert.equal(suggestion.preset.id, id);
  }
});

test('unknown measurements stay unknown and scarce resources do not generate a download recommendation', async () => {
  assert.deepEqual(await recommendOllamaModel(null, [], neverInspect), { kind: 'unavailable', reason: 'memory-unknown' });
  assert.deepEqual(await recommendOllamaModel(device(2.99, { dedicatedVideoMemoryBytes: 24 * gib }), [], neverInspect),
    { kind: 'unavailable', reason: 'memory-low' });
  assert.deepEqual(await recommendOllamaModel(device(9, { modelDiskAvailableBytes: 1e9 }), [], neverInspect),
    { kind: 'unavailable', reason: 'disk-low' });
  const suggestion = await recommendOllamaModel(device(9, { modelDiskAvailableBytes: null }), [], neverInspect);
  assert.equal(suggestion.kind, 'download');
  assert.equal(suggestion.diskEstimated, false);
});

test('a suitable installed model takes priority even when disk space is low, and embeddings are skipped', async () => {
  const installed = [
    { id: 'installed-embedding:latest', size: 4e9, parameters: '7.9B' },
    { id: 'imported-coder:7b', size: 4.7e9, parameters: '7.6B' },
    { id: 'too-large:7b', size: 16e9, parameters: '7.6B' },
    { id: 'qwen2.5:3b', size: 1.9e9, parameters: '3B' },
    { id: 'small-extra:latest', size: 1e9, parameters: '1.5B' },
  ];
  const inspected: string[] = [];
  const suggestion = await recommendOllamaModel(device(8.6, { modelDiskAvailableBytes: 400e6 }), installed, async id => {
    inspected.push(id);
    return id !== installed[0].id;
  });
  assert.deepEqual(inspected, [installed[0].id, installed[1].id, installed[3].id]);
  assert.equal(suggestion.kind, 'installed');
  assert.equal(suggestion.model.id, installed[1].id);
  const unverified = await recommendOllamaModel(device(8.6), [installed[1]], async () => undefined);
  assert.equal(unverified.kind, 'download');
  const legacyPreset = await recommendOllamaModel(device(8.6), [installed[3]], async () => undefined);
  assert.equal(legacyPreset.kind, 'installed');
});
