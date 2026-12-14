import assert from 'node:assert/strict';
import type { ModelProtocol } from '../api/providerConfig';
const storage = new Map<string, string>();
const keys = new Map<string, string>();
const secret = 'sk-fixture0123456789verify';
let catalogMode = 'normal';
let responseMode = 'valid';
const failingModels = new Set<string>();
let keyFailure = false;
let onCatalog: (() => void) | undefined;
let onKeyWrite: (() => void) | undefined;
let onFetch: (() => void) | undefined;
let catalogCalls = 0;
let requests = 0;
let protocol: ModelProtocol = 'openai';
let expectedOrigin = 'https://relay.example.net';
const addresses: string[] = [];
const requestedModels: string[] = [];
const logs: string[] = [];
const oldError = console.error;
console.error = (...args) => { logs.push(args.join(' ')); };
const invoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (cmd === 'discover_model_catalog') {
    catalogCalls++;
    onCatalog?.();
    addresses.push(String(args?.baseUrl));
    assert.equal(new URL(String(args?.baseUrl)).origin, expectedOrigin);
    assert.equal(args?.apiKey, secret);
    assert.deepEqual(args?.headers, []);
    if (catalogMode === 'missing') throw new Error('directory unavailable');
    if (catalogMode === 'unauthorized') throw 'curl: (22) The requested URL returned error: 401';
    if (catalogMode === 'network') throw 'curl: (6) Could not resolve host: relay.example.net';
    if (catalogMode === 'qwen') return [
      { id: 'qwen3.7-plus', capabilities: { tools: true } },
      { id: 'qwen3-coder-next', capabilities: { tools: true } },
      { id: 'qwen3-coder-lite', capabilities: { tools: true } },
      { id: 'qwen3.6-plus', capabilities: { tools: true } },
      { id: 'qwen3.7-turbo', capabilities: {} },
      { id: 'qwen3.7-flash', capabilities: {} },
      { id: 'unmatched-tools', capabilities: { tools: true } }
    ];
    if (catalogMode === 'unknown-provider') return [
      { id: 'claude-sonnet-fixture', capabilities: {} },
      { id: 'tool-fallback-first', capabilities: { tools: true } },
      { id: 'tool-fallback-second', capabilities: { tools: true } },
    ];
    return [{ id: 'fixture-coder', capabilities: { tools: true } }, { id: 'fixture-mini', capabilities: { tools: true } }];
  }
  if (cmd === 'set_api_key') {
    if (keyFailure) throw new Error('credential service unavailable');
    keys.set(String(args?.providerId), String(args?.apiKey)); onKeyWrite?.(); return;
  }
  if (cmd === 'get_api_key') return keys.get(String(args?.providerId)) ?? '';
  if (cmd === 'delete_api_key') { keys.delete(String(args?.providerId)); return; }
  return null;
};
Object.assign(globalThis, { localStorage: { getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
const disk = (await import('./persistent-kv-fixture')).installPersistentKvFixture();
const config = await import('../api/providerConfig');
const { flushPersistentKv } = await import('../api/persistentKv');
const { resolvePasteConfig } = await import('../api/pasteConfig/resolve');
const pasteVerification = await import('../api/pasteConfig/verify');
const { verifyPasteConfig, verifiedPasteProof } = pasteVerification;
const { applyPasteConfig } = await import('../api/pasteConfig/apply');
const { testUnsavedDevelopmentCapability } = await import('../api/developmentProbe');
config.saveProviderOverride('deepseek', { baseUrl: 'https://old.example.net/v1', headers: { 'X-Old': 'do-not-forward' }, enabled: true, models: ['old-model'] });
await flushPersistentKv();
const oldConfig = config.getProviderOverride('deepseek');
const makeConfig = (p: ModelProtocol = protocol, model: string | null = 'fixture-coder', provider = 'deepseek') => {
  const baseURL = provider === 'qwen' ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    : provider === 'unknown-provider' ? 'https://unknown.example.net/v1' : 'https://relay.example.net/v1';
  const config = resolvePasteConfig(JSON.stringify({ apiKey: secret, baseURL, model: model ?? undefined, protocol: p })).configs[0];
  if (provider !== 'deepseek') return { ...config, providerId: provider, providerName: provider, isRelay: false };
  return config;
};
const sse = (...events: unknown[]) => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n');
globalThis.fetch = async (url, init) => {
  requests++; addresses.push(String(url));
  onFetch?.();
  assert.equal(new URL(String(url)).origin, expectedOrigin);
  assert.equal(init?.redirect, 'error');
  assert.ok(!JSON.stringify(init?.headers).includes('do-not-forward'));
  assert.ok(JSON.stringify(init?.headers).includes(secret));
  assert.ok(!String(init?.body).includes(secret));
  const body = JSON.parse(String(init?.body)); requestedModels.push(body.model);
  assert.ok(['fixture-coder', 'fixture-mini', 'fixture-user-model', 'qwen3.7-plus', 'qwen3.6-plus', 'qwen3-coder-next', 'qwen3-coder-lite', 'qwen3.7-turbo', 'qwen3.7-flash', 'unmatched-tools', 'claude-sonnet-fixture', 'tool-fallback-first', 'tool-fallback-second'].includes(body.model));
  const prompt = protocol === 'responses' ? JSON.stringify(body.input) : body.messages[0].content;
  const nonce = (protocol === 'responses' ? JSON.parse(prompt) : prompt);
  const text = typeof nonce === 'string' ? nonce : JSON.stringify(nonce).replace(/\\"/g, '"');
  const match = text.match(/nonce (?:\\)?"([^"\\]+)(?:\\)?"/);
  assert.ok(match, 'request includes the random probe nonce');
  if (responseMode === 'http') return new Response('refused ' + secret, { status: 401 });
  if (failingModels.has(body.model)) return sse({ choices: [{ delta: { content: 'I can write files' }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 30 } });
  if (responseMode === 'redirect') return new Response('', { status: 302, headers: { Location: 'https://other.example.net' } });
  if (responseMode === 'text') return sse({ choices: [{ delta: { content: 'I can write files' }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 30 } });
  const args = { nonce: responseMode === 'nonce' ? 'wrong' : match[1], code: 'export const answer = 42;' };
  if (protocol === 'anthropic') return sse({ type: 'message_start', message: { usage: { input_tokens: 80 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'probe-1', name: 'codeghost_development_probe', input: args } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } }, { type: 'message_stop' });
  if (protocol === 'responses') return sse({ type: 'response.output_item.done', item: { type: 'function_call', id: 'item-1', call_id: 'probe-1', name: 'codeghost_development_probe', arguments: JSON.stringify(args) } },
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 80, output_tokens: 30 } } });
  return sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'probe-1', type: 'function', function: { name: 'codeghost_development_probe', arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 30 } });
};
try {
  for (protocol of ['openai', 'anthropic', 'responses'] as const) {
    const result = await verifyPasteConfig(makeConfig());
    assert.equal(result.codingModel, 'fixture-coder');
    assert.equal(result.economyModel, 'fixture-mini');
    assert.deepEqual(result.usage, { inputTokens: 80, outputTokens: 30, estimated: undefined });
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.equal(verifiedPasteProof(result).config.protocol, protocol);
    await assert.rejects(() => applyPasteConfig(structuredClone(result)), /重新测试/);
    const before = result.codingModel; result.codingModel = 'swapped-model';
    await assert.rejects(() => applyPasteConfig(result), /重新测试/); result.codingModel = before;
    const target = await applyPasteConfig(result);
    assert.equal(keys.get(target.providerId), secret);
    assert.deepEqual(config.getModelRoutingConfig().cheapModel, { providerId: target.providerId, model: 'fixture-mini' });
    assert.equal(config.getModelRoutingConfig().readOnlyEconomyEnabled, true);
    assert.equal(config.getProviderOverride(target.providerId).baseUrl, 'https://relay.example.net/v1');
    assert.equal(config.getProviderOverride(target.providerId).enabled, true);
    assert.deepEqual(config.getProviderOverride(target.providerId).headers, {});
    assert.equal(config.getEffectiveEndpoint(target.providerId), config.buildModelEndpoint('https://relay.example.net/v1', protocol));
    assert.deepEqual(await applyPasteConfig(result), target, 'saving twice reuses the connection');
  }
  // A user-selected coding model is tested alone, on the proven connection/protocol.
  const switchModel = (pasteVerification as typeof pasteVerification & {
    verifyPasteCodingModel: (result: Awaited<ReturnType<typeof verifyPasteConfig>>, model: string, signal?: AbortSignal) => ReturnType<typeof verifyPasteConfig>;
  }).verifyPasteCodingModel;
  assert.equal(typeof switchModel, 'function', 'verified connection offers a precise coding-model change');
  for (protocol of ['openai', 'anthropic', 'responses'] as const) {
    const first = await verifyPasteConfig(makeConfig());
    const original = structuredClone(first);
    const beforeCatalog = catalogCalls; const beforeRequests = requests; const beforeKeyCount = keys.size;
    const swapped = await switchModel(first, 'fixture-mini');
    assert.equal(swapped.codingModel, 'fixture-mini');
    assert.equal(catalogCalls, beforeCatalog, 'changing model reuses the proven catalog');
    assert.equal(requests - beforeRequests, 1, 'only the selected model is probed');
    assert.equal(requestedModels.at(-1), 'fixture-mini', 'actual request uses the selected model');
    assert.equal(keys.size, beforeKeyCount, 'testing does not save');
    assert.deepEqual(first, original, 'previous verified result is preserved');
    assert.equal(verifiedPasteProof(swapped).config.protocol, protocol);
    assert.equal(verifiedPasteProof(swapped).config.baseUrl, 'https://relay.example.net/v1');
    assert.equal(verifiedPasteProof(swapped).config.modelHint, 'fixture-mini');
    assert.ok(!JSON.stringify(swapped).includes(secret));
    const saved = await applyPasteConfig(swapped);
    assert.equal(saved.model, 'fixture-mini', 'save selects exactly the newly tested model');
    const noRequest = requests;
    assert.equal(await switchModel(swapped, 'fixture-mini'), swapped, 'same model needs no new probe');
    await assert.rejects(() => switchModel(structuredClone(first), 'fixture-mini'), /重新测试/);
    await assert.rejects(() => switchModel(first, 'injected-model'), (error: unknown) => {
      assert.equal((error as { kind: string }).kind, 'config');
      assert.match((error as { detail: string }).detail, /模型列表/); return true;
    });
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(() => switchModel(first, 'fixture-mini', cancelled.signal));
    assert.equal(requests, noRequest, 'invalid/copy/pre-cancel requests do not send');
    for (responseMode of ['text', 'nonce', 'http']) {
      const start = requests; const cat = catalogCalls;
      await assert.rejects(() => switchModel(first, 'fixture-mini'), /未通过|密钥(?:被拒绝|无效)/);
      assert.equal(requests - start, 1, 'failed explicit model never silently retries another model');
      assert.equal(catalogCalls, cat);
      assert.deepEqual(first, original, 'failure retains the old valid proof');
      assert.equal(verifiedPasteProof(first).result.codingModel, 'fixture-coder');
    }
    responseMode = 'valid';
    const pendingAbort = new AbortController(); onFetch = () => pendingAbort.abort();
    await assert.rejects(() => switchModel(first, 'fixture-mini', pendingAbort.signal));
    onFetch = undefined;
    assert.deepEqual(first, original, 'cancellation retains previous result');
  }
  // Explicit daily-model choice creates a new proof without sending or saving anything.
  const chooseEconomy = (pasteVerification as typeof pasteVerification & {
    selectPasteEconomyModel: (previous: Awaited<ReturnType<typeof verifyPasteConfig>>, model?: string) => Awaited<ReturnType<typeof verifyPasteConfig>>;
  }).selectPasteEconomyModel;
  assert.equal(typeof chooseEconomy, 'function', 'verified connection offers a daily-model choice');
  for (protocol of ['openai', 'anthropic', 'responses'] as const) {
    const first = await verifyPasteConfig(makeConfig());
    const original = structuredClone(first), calls = requests + catalogCalls, keyCount = keys.size;
    const chosen = chooseEconomy(first, 'fixture-coder');
    assert.equal(chosen.economyModel, 'fixture-coder');
    assert.equal(chosen.codingModel, first.codingModel);
    assert.deepEqual(chosen.usage, first.usage);
    assert.deepEqual(first, original, 'choice preserves previous proof');
    assert.equal(chooseEconomy(first, first.economyModel), first);
    assert.throws(() => chooseEconomy(first, 'injected-model'), (error: unknown) => {
      assert.equal((error as { kind: string }).kind, 'config');
      assert.match((error as { detail: string }).detail, /模型列表/); return true;
    });
    assert.throws(() => chooseEconomy(structuredClone(first), 'fixture-coder'), /重新测试/);
    const tampered = chooseEconomy(first, 'fixture-coder'); tampered.economyModel = 'fixture-mini';
    assert.throws(() => verifiedPasteProof(tampered), /重新测试/);
    assert.equal(requests + catalogCalls, calls, 'daily choice makes zero network requests');
    assert.equal(keys.size, keyCount, 'daily choice does not save credentials');
    const target = await applyPasteConfig(chosen);
    assert.deepEqual(config.getModelRoutingConfig().cheapModel, { providerId: target.providerId, model: 'fixture-coder' });
    const routeBefore = disk.get('codeghost.model-routing.v1');
    const none = chooseEconomy(first);
    assert.equal(none.economyModel, undefined);
    verifiedPasteProof(none);
    await applyPasteConfig(none);
    assert.equal(disk.get('codeghost.model-routing.v1'), routeBefore, 'no new daily model preserves existing routing bytes');
    const switched = await switchModel(none, 'fixture-mini');
    assert.equal(switched.economyModel, undefined, 'coding retest preserves daily choice');
    verifiedPasteProof(first);
  }
  protocol = 'openai';
  // Route writes are atomic patches: keep unrelated fields and retry concurrent edits.
  const routingKey = 'codeghost.model-routing.v1';
  const oldRouting = { failoverEnabled: true, providerOrder: ['deepseek'], modelOrder: { deepseek: ['old-model'] },
    strategy: 'architect-executor', architect: { providerId: 'deepseek', model: 'old-model' },
    cheapModel: { providerId: 'deepseek', model: 'old-model' }, readOnlyEconomyEnabled: false };
  const wrappedInvoke = window.__TAURI_INTERNALS__!.invoke!;
  const setInvoke = (fn: typeof wrappedInvoke) => { window.__TAURI_INTERNALS__!.invoke = fn; window.__TAURI__!.core!.invoke = fn; };
  disk.set(routingKey, JSON.stringify(oldRouting));
  let conflict = true;
  setInvoke(async (cmd, args) => {
    if (cmd === 'persistent_kv_compare_exchange' && args?.key === routingKey && conflict) {
      conflict = false;
      disk.set(routingKey, JSON.stringify({ ...oldRouting, readOnlyEconomyUpgradeEnabled: true }));
    }
    return wrappedInvoke(cmd, args);
  });
  const economyResult = await verifyPasteConfig(makeConfig());
  const economyTarget = await applyPasteConfig(economyResult);
  assert.deepEqual(config.getModelRoutingConfig().cheapModel, { providerId: economyTarget.providerId, model: 'fixture-mini' });
  assert.equal(config.getModelRoutingConfig().readOnlyEconomyUpgradeEnabled, true);
  assert.equal(config.getModelRoutingConfig().strategy, 'architect-executor');
  assert.deepEqual(config.getModelRoutingConfig().architect, oldRouting.architect);
  setInvoke(wrappedInvoke);
  for (const mode of ['failure', 'cancel', 'cancel-user-off', 'cancel-other-target', 'cancel-removed-target', 'cancel-empty']) {
    const initialRouting = mode === 'cancel-removed-target'
      ? { ...oldRouting, cheapModel: { providerId: 'oneapi-removed', model: 'removed-mini' } }
      : mode === 'cancel-user-off' ? { ...oldRouting, readOnlyEconomyEnabled: true } : oldRouting;
    if (mode === 'cancel-empty') disk.delete(routingKey);
    else disk.set(routingKey, JSON.stringify(initialRouting));
    const result = await verifyPasteConfig(makeConfig());
    const before = config.listCustomRelayIds(); const keyCount = keys.size;
    const active = new AbortController(); let triggered = false;
    setInvoke(async (cmd, args) => {
      if (cmd === 'persistent_kv_compare_exchange' && args?.key === routingKey && !triggered) {
        triggered = true;
        if (mode === 'failure') throw Error('fixture route write failure');
        const saved = await wrappedInvoke(cmd, args);
        const current = JSON.parse(disk.get(routingKey)!);
        if (mode !== 'cancel-empty') current.providerOrder = ['parallel-update'];
        if (mode === 'cancel-user-off') current.readOnlyEconomyEnabled = false;
        if (mode === 'cancel-other-target') current.cheapModel = { providerId: 'deepseek', model: 'parallel-model' };
        disk.set(routingKey, JSON.stringify(current)); active.abort(); return saved;
      }
      return wrappedInvoke(cmd, args);
    });
    await assert.rejects(() => applyPasteConfig(result, active.signal));
    setInvoke(wrappedInvoke);
    assert.deepEqual(config.listCustomRelayIds(), before, `${mode}: no failed connection`);
    assert.equal(keys.size, keyCount, `${mode}: no failed credential`);
    const route = JSON.parse(disk.get(routingKey) ?? 'null');
    if (mode === 'failure') assert.deepEqual(route, oldRouting);
    else if (mode === 'cancel-empty') assert.equal(route, null, 'rollback removes initially absent routing key');
    else if (mode === 'cancel-removed-target') {
      assert.equal(route.cheapModel, undefined, 'never restore a removed connection');
      assert.equal(route.readOnlyEconomyEnabled, false);
      assert.deepEqual(route.providerOrder, ['parallel-update']);
    } else {
      assert.deepEqual(route.providerOrder, ['parallel-update'], 'rollback preserves concurrent unrelated update');
      assert.deepEqual(route.cheapModel, mode === 'cancel-other-target' ? { providerId: 'deepseek', model: 'parallel-model' } : oldRouting.cheapModel);
      if (mode === 'cancel-user-off') assert.equal(route.readOnlyEconomyEnabled, false);
    }
  }
  // If rollback storage fails, retain the committed connection rather than a dangling route.
  disk.set(routingKey, JSON.stringify(oldRouting));
  const recoveryResult = await verifyPasteConfig(makeConfig());
  const recoveryAbort = new AbortController(); let installed = false;
  setInvoke(async (cmd, args) => {
    if (cmd === 'persistent_kv_compare_exchange' && args?.key === routingKey) {
      if (installed) throw Error('fixture recovery failure');
      installed = true;
      const saved = await wrappedInvoke(cmd, args); recoveryAbort.abort(); return saved;
    }
    return wrappedInvoke(cmd, args);
  });
  await assert.rejects(() => applyPasteConfig(recoveryResult, recoveryAbort.signal), /连接已保存.*路由恢复未完成/);
  setInvoke(wrappedInvoke);
  const retained = JSON.parse(disk.get(routingKey)!).cheapModel.providerId;
  assert.equal(config.getProviderOverride(retained).enabled, true);
  assert.equal(keys.get(retained), secret, 'partial recovery retains a usable connection');
  // No directory candidate means existing economy configuration stays untouched.
  disk.set(routingKey, JSON.stringify(oldRouting)); catalogMode = 'missing';
  await applyPasteConfig(await verifyPasteConfig(makeConfig()));
  assert.deepEqual(JSON.parse(disk.get(routingKey)!), oldRouting);
  catalogMode = 'normal';
  for (responseMode of ['text', 'nonce', 'redirect', 'http']) {
    const before = keys.size;
    await assert.rejects(() => verifyPasteConfig(makeConfig()), /未通过|密钥(?:被拒绝|无效)/);
    assert.equal(keys.size, before, 'failed verification never writes credentials');
  }
  responseMode = 'valid'; catalogMode = 'missing';
  assert.equal((await verifyPasteConfig(makeConfig())).codingModel, 'fixture-coder', 'explicit model works without catalog');
  // A bare relay must use the first protocol with a usable catalog.
  const bare = resolvePasteConfig(JSON.stringify({ apiKey: secret, baseURL: 'https://relay.example.net/v1', model: 'fixture-coder' })).configs[0];
  assert.equal(bare.protocolConfirmed, false);
  catalogMode = 'normal';
  responseMode = 'text';
  const beforeCatalog = catalogCalls;
  await assert.rejects(() => verifyPasteConfig(bare), /未通过/);
  assert.equal(catalogCalls - beforeCatalog, 1, 'catalog success fixes the protocol despite chat-only models');
  responseMode = 'valid';
  const originalFetch = globalThis.fetch;
  catalogMode = 'missing';
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/chat/completions')) {
      requests++; addresses.push(String(url));
      assert.equal(init?.redirect, 'error');
      return new Response('unsupported protocol', { status: 404 });
    }
    protocol = 'anthropic';
    return originalFetch(url, init);
  };
  const fallbackResult = await verifyPasteConfig(bare);
  assert.equal(verifiedPasteProof(fallbackResult).config.protocol, 'anthropic', 'missing catalog allows same-address protocol fallback');
  globalThis.fetch = originalFetch;
  protocol = 'openai'; catalogMode = 'normal';
  expectedOrigin = 'https://dashscope.aliyuncs.com';
  catalogMode = 'qwen';
  const qwenBefore = requestedModels.length;
  const qwen = await verifyPasteConfig(makeConfig('openai', 'fixture-user-model', 'qwen'));
  assert.equal(qwen.codingModel, 'fixture-user-model', 'explicit model hint is tested before provider recommendations');
  assert.equal(qwen.economyModel, 'qwen3.7-flash', 'economy rules use this provider priority and live catalog');
  assert.deepEqual(requestedModels.slice(qwenBefore), ['fixture-user-model']);
  const qwenApply = await applyPasteConfig(qwen);
  assert.deepEqual(config.getModelRoutingConfig().cheapModel, { providerId: qwenApply.providerId, model: 'qwen3.7-flash' });

  const preferredBefore = requestedModels.length;
  failingModels.add('qwen3-coder-next');
  failingModels.add('qwen3-coder-lite');
  const preferred = await verifyPasteConfig(makeConfig('openai', null, 'qwen'));
  failingModels.clear();
  assert.equal(preferred.codingModel, 'qwen3.7-plus', 'failed coding preferences fall through to the next rule');
  assert.deepEqual(requestedModels.slice(preferredBefore), ['qwen3-coder-next', 'qwen3-coder-lite', 'qwen3.7-plus']);

  catalogMode = 'unknown-provider';
  expectedOrigin = 'https://unknown.example.net';
  const fallbackBefore = requestedModels.length;
  const unknown = await verifyPasteConfig(makeConfig('openai', null, 'unknown-provider'));
  assert.equal(unknown.codingModel, 'tool-fallback-first', 'unknown providers do not inherit Anthropic preferences and fall back to declared tools');
  assert.deepEqual(requestedModels.slice(fallbackBefore), ['tool-fallback-first']);
  assert.equal(unknown.economyModel, undefined, 'no matching economy rule leaves daily route unset');
  expectedOrigin = 'https://relay.example.net';
  catalogMode = 'normal';

  // Preserve real failure categories rather than advising every user to replace a key/model.
  const regressions: string[] = [];
  const expectFailure = async (name: string, kind: string, message: RegExp, input = makeConfig()) => {
    try {
      await assert.rejects(() => verifyPasteConfig(input), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as Error & { kind?: string }).kind, kind);
        assert.match(error.message, message);
        assert.ok(!error.message.includes(secret));
        return true;
      });
    } catch (error) { regressions.push(`${name}: ${String(error)}`); }
  };
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  await expectFailure('network', 'network', /网络/);
  globalThis.fetch = async () => new Response('rate limit', { status: 429 });
  await expectFailure('rate limit', 'rate-limit', /频繁/);
  globalThis.fetch = async () => new Response('Not Found', { status: 404 });
  await expectFailure('endpoint', 'endpoint', /地址/);
  globalThis.fetch = originalFetch;
  const withoutModel = { ...makeConfig(), modelHint: undefined };
  catalogMode = 'unauthorized';
  await expectFailure('catalog string 401', 'credentials', /密钥/, withoutModel);
  catalogMode = 'network';
  await expectFailure('catalog string network', 'network', /网络/, withoutModel);
  catalogMode = 'normal';
  assert.deepEqual(regressions, [], 'typed verification failures');
  const controller = new AbortController(); controller.abort();
  const beforeCalls = requests + catalogCalls;
  await assert.rejects(() => verifyPasteConfig(makeConfig(), controller.signal));
  assert.equal(requests + catalogCalls, beforeCalls, 'pre-cancelled verification does not request');
  const result = await verifyPasteConfig(makeConfig());
  await assert.rejects(() => applyPasteConfig(result, controller.signal));
  const beforeRelays = config.listCustomRelayIds();
  const beforeKeys = keys.size;
  keyFailure = true;
  await assert.rejects(() => applyPasteConfig(result), /未保存成功/);
  keyFailure = false;
  assert.deepEqual(config.listCustomRelayIds(), beforeRelays, 'failed save leaves no empty relay');
  for (const phase of ['catalog', 'fetch', 'key-write']) {
    const active = new AbortController();
    if (phase === 'catalog') onCatalog = () => active.abort();
    if (phase === 'fetch') onFetch = () => active.abort();
    if (phase === 'key-write') {
      onKeyWrite = () => active.abort();
      await assert.rejects(() => applyPasteConfig(result, active.signal));
    } else await assert.rejects(() => verifyPasteConfig(makeConfig(), active.signal));
    onCatalog = undefined; onFetch = undefined; onKeyWrite = undefined;
    assert.equal(keys.size, beforeKeys, `${phase}: no credential remains`);
    assert.deepEqual(config.listCustomRelayIds(), beforeRelays, `${phase}: no failed relay remains`);
  }
  assert.deepEqual(config.getProviderOverride('deepseek'), oldConfig, 'existing connection is unchanged');
  assert.ok(addresses.every(url => ['https://relay.example.net', 'https://dashscope.aliyuncs.com', 'https://unknown.example.net'].includes(new URL(url).origin)));
  await flushPersistentKv();
  assert.ok(!JSON.stringify([...storage, ...disk]).includes(secret), 'persistent config and usage never include the key');
  assert.ok(!logs.join('\n').includes(secret), 'logs exclude credentials');
  assert.ok([...storage.keys()].some(k => k.includes('usage-ledger')), 'probe usage is recorded');
  let failedUsage = 0; responseMode = 'text';
  await assert.rejects(() => testUnsavedDevelopmentCapability(makeConfig(), 'fixture-coder', undefined, usage => { failedUsage += usage.inputTokens; }), /DEVELOPMENT_PROBE_FAILED/);
  assert.equal(failedUsage, 80, 'chat-only rejection still reports consumed tokens');
  console.log('PASS paste verify/apply: three protocols, one origin, no redirects, no saved header inheritance, tool/prose/nonce rejection, proof binding, key readback, cancellation, failed save, old connection preservation, secret-free persistence and probe usage');
} finally { console.error = oldError; }
