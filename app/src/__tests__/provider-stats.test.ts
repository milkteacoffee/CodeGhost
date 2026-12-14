import './ssr-css-loader';
import assert from 'node:assert/strict';
import * as React from 'react';
const { createElement } = React;
import { renderToStaticMarkup } from 'react-dom/server';
import { createPersistentKvFixture } from './persistent-kv-fixture';

const storage = new Map<string, string>();
const exported: unknown[] = [];
const nativeReport = { schemaVersion: 1, generatedAt: 1, checks: [], appVersion: 'fixture', runtimeVersion: 'fixture',
  platform: 'fixture', architecture: 'fixture', proxyConfigured: false };
const invoke = createPersistentKvFixture(async (command: string, args?: unknown) => {
  if (command === 'get_api_key') return 'fixture-key';
  if (command === 'run_support_diagnostics') return nativeReport;
  if (command === 'export_support_diagnostics') exported.push(args);
  return null;
});
const events: string[] = [];
Object.assign(globalThis, { React, localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
}, window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke },
  dispatchEvent: (event: Event) => { events.push(event.type); return true; } } });
const stats = await import('../api/providerStats');
const { persistentStorage } = await import('../api/persistentKv');
const config = await import('../api/providerConfig');
const health = await import('../api/providerHealth');
const traces = await import('../api/providerFailover');
const { streamChatDetailed } = await import('../api/chat');
const { runSupportDiagnostics, exportSupportDiagnostics } = await import('../api/support');
const { ProviderHealthOverview } = await import('../components/ProviderHealthOverview');
const { PROVIDERS } = await import('../data/providers');
const noon = new Date(2026, 8, 19, 12).getTime();
const older = (days: number) => { const date = new Date(noon); date.setDate(date.getDate() - days); return date.getTime(); };
const clearStats = () => persistentStorage.setItem(stats.ENDPOINT_STATS_KEY, '[]');
assert.equal(stats.endpointStatsDay(noon), '2026-09-19');
assert.deepEqual(stats.listEndpointStats(), []);
stats.recordEndpointStat('private-provider', 'private-model', { ok: true, durationMs: 100 }, noon);
stats.recordEndpointStat('private-provider', 'private-model', { ok: false, durationMs: 300 }, noon);
const daily = stats.listEndpointStats('private-provider', noon);
assert.equal(daily.length, 1);
assert.deepEqual(daily[0], { providerId: 'private-provider', model: 'private-model', day: '2026-09-19',
  requests: 2, failures: 1, switchedAway: 0, switchedTo: 0, latencySum: 400, latencySamples: 2 });
assert.equal(stats.summarizeEndpointStats(daily, noon).averageLatencyMs, 200);
assert.equal(stats.summarizeEndpointStats(daily, noon).failureRate, 0.5);
stats.recordEndpointStat('other', 'next', { ok: true, previous: { providerId: 'private-provider', model: 'private-model' } }, noon);
assert.equal(stats.listEndpointStats('private-provider', noon)[0].switchedAway, 1);
assert.equal(stats.listEndpointStats('other', noon)[0].switchedTo, 1);
stats.recordEndpointStat('other', 'next', { ok: false, durationMs: -1, previous: { providerId: 'other', model: 'next' } }, noon);
assert.equal(stats.listEndpointStats('other', noon)[0].switchedTo, 1);
assert.equal(stats.listEndpointStats('other', noon)[0].latencySamples, 0);
assert.equal(stats.summarizeEndpointStats(stats.listEndpointStats('other', noon), noon).averageLatencyMs, undefined);
assert.equal(stats.summarizeEndpointStats([], noon).failureRate, undefined);
stats.recordEndpointStat('', 'invalid', { ok: true }, noon);
stats.recordEndpointStat('invalid', 'x'.repeat(257), { ok: true }, noon);
assert.equal(stats.listEndpointStats(undefined, noon).length, 2);
assert.ok(events.includes('codeghost:provider-stats'));

for (const input of ['broken-json', '{}', 'null', '[null,1,[]]', JSON.stringify([{ ...daily[0], day: '2026-02-30' }]),
  JSON.stringify([{ ...daily[0], failures: 3 }]), JSON.stringify([{ ...daily[0], latencySamples: 3 }]),
  JSON.stringify([{ ...daily[0], requests: -1 }]), JSON.stringify([{ ...daily[0], requests: 1.5 }]),
  JSON.stringify([{ ...daily[0], requests: Number.MAX_SAFE_INTEGER + 1 }])]) {
  persistentStorage.setItem(stats.ENDPOINT_STATS_KEY, input);
  assert.deepEqual(stats.listEndpointStats(undefined, noon), []);
}
clearStats();
persistentStorage.setItem(stats.ENDPOINT_STATS_KEY, JSON.stringify([20, 14, 13, 7, 6, 0, -1].map(age => ({
  ...daily[0], providerId: 'retention', model: String(age), day: stats.endpointStatsDay(older(age)), requests: 1, failures: 0, latencySamples: 1,
}))));
assert.deepEqual(stats.listEndpointStats('retention', noon).map(row => row.model), ['0', '6', '7', '13']);
assert.equal(stats.summarizeEndpointStats(stats.listEndpointStats('retention', noon), noon).requests, 2);
stats.recordEndpointStat('retention', 'today', { ok: true }, noon);
assert.equal(JSON.parse(persistentStorage.getItem(stats.ENDPOINT_STATS_KEY)!).length, 5);
const many = Array.from({ length: stats.MAX_ENDPOINT_BUCKETS + 4 }, (_, index) => ({ ...daily[0],
  providerId: `private-provider-${index}`, model: `private-model-${index}`, day: stats.endpointStatsDay(), extraSecret: 'must-not-export' }));
persistentStorage.setItem(stats.ENDPOINT_STATS_KEY, JSON.stringify(many));
assert.equal(stats.listEndpointStats().length, stats.MAX_ENDPOINT_BUCKETS);
const report = stats.buildEndpointStatsReport();
assert.equal(report.buckets.length, stats.MAX_DIAGNOSTIC_BUCKETS);
assert.equal(report.omittedBuckets, stats.MAX_ENDPOINT_BUCKETS - stats.MAX_DIAGNOSTIC_BUCKETS);
assert.equal(report.retentionDays, 14);
assert.ok(!/private-provider|private-model|extraSecret|must-not-export/.test(JSON.stringify(report)));
assert.equal(report.buckets[0].provider, 1);
const support = await runSupportDiagnostics(undefined, 'fixture');
assert.equal(support.schemaVersion, 2);
assert.deepEqual(support.endpointStats, report);
await exportSupportDiagnostics('fixture.json', support);
assert.equal(exported.length, 1);
assert.ok(!/private-provider|private-model|extraSecret/.test(JSON.stringify(exported)));
const originalSet = persistentStorage.setItem;
persistentStorage.setItem = () => { throw Error('synthetic storage unavailable'); };
assert.doesNotThrow(() => stats.recordEndpointStat('fixture', 'fixture', { ok: true }));
persistentStorage.setItem = originalSet;

const reset = () => {
  clearStats();
  persistentStorage.setItem('codeghost.endpoint-health.v1', '{}');
  config.saveProviderOverride('deepseek', { enabled: true, models: ['primary', 'denied', 'available'], failureCount: 0,
    balance: undefined, modelCapabilities: { denied: { tools: false } } });
  config.saveProviderOverride('qwen', { enabled: true, models: ['cross'], failureCount: 0, balance: undefined });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true,
    providerOrder: ['deepseek', 'qwen'], modelOrder: { deepseek: ['primary', 'denied', 'available'], qwen: ['cross'] } });
  traces.clearFailoverTraces();
};
const tools = [{ name: 'fixture', description: 'synthetic', inputSchema: { type: 'object' as const, properties: {} } }];
const ok = () => new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
const run = (options = {}, signal?: AbortSignal) => streamChatDetailed('deepseek', 'primary', [{ role: 'user', content: 'synthetic' }],
  () => undefined, signal, tools, 'fixture-key', undefined, undefined, { maxAttempts: 1, ...options });
reset();
let requests = 0;
globalThis.fetch = async (_url, init) => {
  requests += 1;
  return JSON.parse(String(init?.body)).model === 'primary' ? new Response('model not found', { status: 404 }) : ok();
};
const result = await run();
assert.equal(requests, 2);
assert.deepEqual(result.attempts?.map(attempt => attempt.requests), [1, 0, 1]);
assert.ok(result.attempts?.every(attempt => attempt.requests === 0 || Number.isFinite(attempt.durationMs)));
assert.equal(result.attempts?.[1].durationMs, undefined);
assert.equal(stats.listEndpointStats().length, 2);
assert.equal(stats.listEndpointStats('deepseek').find(row => row.model === 'primary')!.failures, 1);
assert.equal(stats.listEndpointStats('deepseek').find(row => row.model === 'primary')!.latencySum, result.attempts?.[0].durationMs);
assert.equal(stats.listEndpointStats('deepseek').find(row => row.model === 'available')!.latencySum, result.attempts?.[2].durationMs);
assert.equal(stats.listEndpointStats('deepseek').find(row => row.model === 'primary')!.switchedAway, 1);
assert.equal(stats.listEndpointStats('deepseek').find(row => row.model === 'available')!.switchedTo, 1);
assert.equal(config.getProviderHealth('deepseek').consecutiveFailures, 0);
assert.equal(config.getModelHealth('deepseek', 'primary').consecutiveFailures, 1);
assert.match(traces.listFailoverTraces()[0].summary, /\d+ ms/);
reset();
globalThis.fetch = async url => String(url).includes('deepseek') ? new Response('bad key', { status: 401 }) : ok();
await run();
assert.equal(stats.listEndpointStats('deepseek')[0].failures, 1);
assert.equal(stats.listEndpointStats('qwen')[0].switchedTo, 1);
assert.equal(config.getProviderHealth('deepseek').consecutiveFailures, 1);
reset();
globalThis.fetch = async () => new Response('invalid payload', { status: 400 });
await assert.rejects(run, /API_400/);
assert.equal(stats.listEndpointStats('deepseek')[0].failures, 1);
assert.equal(config.getProviderHealth('deepseek').consecutiveFailures, 0);
reset();
requests = 0;
globalThis.fetch = async () => { requests += 1; return requests === 1 ? new Response('unavailable', { status: 503 }) : ok(); };
const retried = await run({ maxAttempts: 2 });
assert.equal(retried.attempts?.[0].requests, 2);
const retryStats = stats.listEndpointStats('deepseek')[0];
assert.equal(retryStats.requests, 2);
assert.equal(retryStats.failures, 1);
assert.equal(retryStats.switchedTo, 0);
assert.ok(retried.attempts![0].durationMs! >= retryStats.latencySum, '目标总耗时包含全部请求与退避');
reset();
const cancelled = new AbortController();
globalThis.fetch = async () => { cancelled.abort(); throw new DOMException('cancelled', 'AbortError'); };
await assert.rejects(() => run({}, cancelled.signal), error => error instanceof Error && error.name === 'AbortError');
assert.deepEqual(stats.listEndpointStats(), []);
reset();
globalThis.fetch = async () => ok();
await run({ probe: true, singleProvider: true });
assert.equal(stats.listEndpointStats('deepseek')[0].requests, 1);
reset();
globalThis.fetch = async (_url, init) => JSON.parse(String(init?.body)).model === 'primary'
  ? new Response('model not found', { status: 404 }) : new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
await assert.rejects(run, /STREAM_/);
assert.equal(stats.listEndpointStats().reduce((sum, row) => sum + row.failures, 0), 2);
assert.equal(traces.listFailoverTraces()[0].switched, false);
assert.ok(traces.listFailoverTraces()[0].attempts.every(attempt => !attempt.requests || Number.isFinite(attempt.durationMs)));
const sample = traces.listFailoverTraces()[0];
for (let index = 0; index < 60; index += 1) traces.recordFailoverTrace({ ...sample, at: String(index) });
assert.equal(traces.listFailoverTraces().length, 50);
assert.equal(traces.listFailoverTraces()[0].at, '59');

reset();
stats.recordEndpointStat('deepseek', 'primary', { ok: false, durationMs: 20 });
stats.recordEndpointStat('deepseek', 'primary', { ok: true, durationMs: 80 });
config.recordModelSuccess('deepseek', 'primary', 80);
config.saveProviderOverride('deepseek', { balance: 10 });
const markup = renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: PROVIDERS, configured: { deepseek: true } }));
assert.match(markup, /全部接入点健康总览/);
assert.match(markup, /50\.0%/);
assert.match(markup, /80 ms/);
assert.match(markup, /未观测/);
assert.match(markup, /切出 0 \/ 切入 0/);
assert.match(markup, /不是首字耗时/);
health.failEndpoint('deepseek', { kind: 'quota', code: 402 });
assert.match(renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: PROVIDERS, configured: {} })), /冷却中/);
persistentStorage.setItem('codeghost.endpoint-health.v1', JSON.stringify({ deepseek: {
  ...health.freshHealth(), status: 'open', openUntil: Date.now() - 1,
} }));
assert.match(renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: PROVIDERS, configured: {} })), /待探活/);
stats.recordEndpointStat('historical', '', { ok: false });
assert.match(renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: PROVIDERS, configured: {} })), /historical/);
config.saveProviderOverride('qwen', { enabled: false });
stats.recordEndpointStat('qwen', 'recorded-only', { ok: true });
assert.match(renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: PROVIDERS, configured: {} })), /通义千问/);
assert.match(renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: [], configured: {} })), /未指定模型/);
clearStats();
assert.match(renderToStaticMarkup(createElement(ProviderHealthOverview, { providers: [], configured: {} })), /暂无已配置或有统计的接入点/);
await stats.flushEndpointStats();
let releaseWrite: (() => void) | undefined;
let blockWrite = true;
Object.assign(window.__TAURI__!.core!, { invoke: async (command: string, args?: { key?: string }) => {
  if (blockWrite && command === 'persistent_kv_compare_exchange' && args?.key === stats.ENDPOINT_STATS_KEY) {
    blockWrite = false;
    await new Promise<void>(resolve => { releaseWrite = resolve; });
  }
  return invoke(command, args);
} });
stats.recordEndpointStat('flush', 'slow', { ok: true });
const flushStarted = performance.now();
await stats.flushEndpointStats();
assert.ok(performance.now() - flushStarted >= stats.STATS_FLUSH_TIMEOUT_MS - 10);
assert.ok(releaseWrite, '慢原生写入确实已启动');
releaseWrite();
await stats.flushEndpointStats();
Object.assign(window.__TAURI__!.core!, { invoke });
console.log('PASS D3 日桶/保留上限/重试计数/取消与跳过/故障作用域/切换耗时/50条历史/总览与脱敏导出');
