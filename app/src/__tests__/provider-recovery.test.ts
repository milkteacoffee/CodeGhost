import assert from 'node:assert/strict';
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
  window: { __CODEGHOST_TEST__: true, __TAURI__: { core: { invoke: async (cmd: string) => cmd === 'get_api_key' ? 'fixture' : null } } } });
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const config = await import('../api/providerConfig');
const { streamChatDetailed, testProviderConnection } = await import('../api/chat');
const { persistentStorage } = await import('../api/persistentKv');
for (const providerId of ['deepseek', 'qwen']) config.saveProviderOverride(providerId, { enabled: true, models: ['test'], flagshipModel: 'test' });
const { listEndpointStats, ENDPOINT_STATS_KEY } = await import('../api/providerStats');
const observations: import('../api/requestObservation').RequestObservation[] = [];
const healthy = () => { persistentStorage.setItem('codeghost.endpoint-health.v1', '{}'); config.saveProviderOverride('deepseek', { failureCount: 0, balance: undefined }); config.saveProviderOverride('qwen', { failureCount: 0 }); };
config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true, providerOrder: ['deepseek', 'qwen'], modelOrder: {} });
const ok = () => new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
const run = () => streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'test' }], () => undefined, undefined, [], 'fixture', undefined, undefined,
  { onRequestCompleted: event => observations.push(event) });
for (const status of [401, 403, 402, 400, 404, 429, 503, 408]) {
  healthy(); const requested: string[] = [];
  observations.length = 0;
  persistentStorage.setItem(ENDPOINT_STATS_KEY, '[]');
  globalThis.fetch = async url => {
    requested.push(String(url));
    return String(url).includes('deepseek') ? new Response('error', { status, headers: { 'retry-after': status === 429 ? '11' : '0' } }) : ok();
  };
  if ([400, 404].includes(status)) await assert.rejects(run, new RegExp(`API_${status}`));
  else assert.equal((await run()).providerId, 'qwen');
  assert.equal(requested.filter(url => url.includes('deepseek')).length, [503, 408].includes(status) ? 3 : 1);
  if ([400, 404].includes(status)) assert.equal(requested.length, 1);
  assert.equal(observations.length, requested.length, '每次实际请求只报告一次');
  assert.equal(listEndpointStats().reduce((sum, row) => sum + row.requests, 0), observations.length);
  assert.equal(listEndpointStats().reduce((sum, row) => sum + row.failures, 0),
    observations.filter(event => event.outcome === 'failure').length);
  if (![400, 404].includes(status)) assert.equal(observations.at(-1)?.providerId, 'qwen', '按实际切换目标报告');
  assert.ok(observations.filter(event => event.outcome === 'failure').every(event => event.usage === undefined));
}
healthy(); let calls = 0;
globalThis.fetch = async () => { calls++; return new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'); };
await assert.rejects(run, /STREAM_/); assert.equal(calls, 1);
healthy(); calls = 0;
globalThis.fetch = async (_url, init) => { calls++; const body = JSON.parse(String(init?.body)); assert.equal(body.max_tokens, 1); return new Response('data: {"choices":[{"delta":{"content":"O"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'); };
observations.length = 0;
await testProviderConnection('deepseek', 'test', undefined, undefined, event => observations.push(event)); assert.equal(calls, 1);
assert.equal(observations.length, 1);
assert.equal(observations[0].probe, true);
assert.equal(observations[0].outcome, 'success');
assert.equal(config.getProviderHealth('deepseek').status, 'closed');
console.log('PASS real request path: six failure classes, Retry-After, request counts, no stream replay and one-token probe');

const { formatFailoverEvent } = await import('../api/providerFailover');
const { createActivityStore } = await import('../api/agentActivity');
const { restoreActivity } = await import('../api/activityPersistence');
const events: import('../api/providerFailover').ProviderFailoverEvent[] = [];
healthy();
globalThis.fetch = async url => String(url).includes('deepseek')
  ? new Response('error', { status: 401 }) : ok();
const switched = await streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'test' }],
  () => undefined, undefined, [], 'fixture', undefined, undefined, { onFailover: event => { events.push(event); } });
assert.equal(switched.providerId, 'qwen');
assert.equal(events.length, 1);
assert.equal(events[0].from.providerId, 'deepseek');
assert.equal(events[0].to.providerId, 'qwen');
assert.equal(events[0].reason, 'credentials');
const label = formatFailoverEvent(events[0], id => id);
assert.match(label, /正在从 deepseek\/test 切换到 qwen\/.*原因：凭据失效/);
const activity = createActivityStore();
const handle = activity.begin('failover-test', 'D:/repo');
handle.failover(label);
handle.publish({ phase: 'thinking', detail: '收到回复，继续执行' });
handle.failover(label + '（第二次）');
handle.publish({ phase: 'thinking', detail: '继续执行' });
handle.finish('done', '已完成');
assert.equal(activity.get('failover-test')?.entries.filter(entry => entry.label.startsWith('正在从')).length, 2);
assert.equal(restoreActivity(activity.get('failover-test'))?.entries.filter(entry => entry.label.startsWith('正在从')).length, 2);

healthy();
assert.equal((await streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'test' }],
  () => undefined, undefined, [], 'fixture', undefined, undefined,
  { onFailover: () => { throw new Error('界面失败'); } })).providerId, 'qwen');
healthy();
events.length = 0;
globalThis.fetch = async () => ok();
await streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'test' }],
  () => undefined, undefined, [], 'fixture', undefined, undefined, { onFailover: event => { events.push(event); } });
assert.equal(events.length, 0, '首选成功不产生切换事件');
console.log('PASS 切换事件、中文原因、回调异常隔离、连续切换时间线与重启保留');

// ── 传输层自己抛的 AbortError 不是用户取消 ────────────────────────
// 桌面端原生 HTTP 客户端、代理或对端在连接被切断时也会抛 AbortError。
// 旧实现把它当成用户停止直接抛出，整轮任务显示「已中断」，已经读到的文件与后续写入全部丢失。
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

healthy();
let abortAttempts = 0;
globalThis.fetch = async url => {
  if (!String(url).includes('deepseek')) return ok();
  abortAttempts += 1;
  if (abortAttempts === 1) throw abortError();
  return ok();
};
const recovered = await run();
assert.equal(recovered.providerId, 'deepseek', '未取消的 AbortError 不被当成用户停止，仍能恢复');
assert.equal(abortAttempts, 2, '同一目标内有限重试，不跨供应商浪费预算');
console.log('PASS 未 abort signal 的 AbortError 会恢复：同目标重试后成功，任务不再显示已中断');

healthy();
let abortFailures = 0;
globalThis.fetch = async () => { abortFailures += 1; throw abortError(); };
const exhausted = await run().then(() => { throw new Error('全部中断不应成功'); }, (error: Error) => error);
assert.equal(exhausted.name, 'Error', '传输中断不再以 AbortError 冒泡，避免被上层当成用户取消');
assert.match(exhausted.message, /^TRANSPORT_NETWORK:/, `中断原因必须可诊断：${exhausted.message}`);
assert.ok(abortFailures > 1, '诊断型传输错误仍然走有限重试/降级');
console.log('PASS 非用户 AbortError 转为可诊断的 TRANSPORT_NETWORK，而不是冒充用户停止');

healthy();
let partialRequests = 0;
globalThis.fetch = async () => {
  partialRequests += 1;
  let step = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (step++ === 0) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
        return;
      }
      controller.error(abortError());
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const partial = await run().then(() => { throw new Error('被中断的流不应成功'); }, (error: Error) => error);
assert.match(partial.message, /^STREAM_INTERRUPTED:/, '已收到响应字节的传输中断应保留流故障，不冒充无响应网络失败');
assert.match(partial.message, /不会自动重放/, '已输出内容的中断必须说明不会重放');
assert.equal(partialRequests, 1, '已经流式输出后禁止重放请求');
console.log('PASS 已流输出不重放：中断转诊断错误，且只发一次请求');

healthy();
let cancelledRequests = 0;
const cancelled = new AbortController();
observations.length = 0;
persistentStorage.setItem(ENDPOINT_STATS_KEY, '[]');
globalThis.fetch = async () => {
  cancelledRequests += 1;
  cancelled.abort();
  throw abortError();
};
await assert.rejects(
  () => streamChatDetailed('deepseek', 'test', [{ role: 'user', content: 'test' }], () => undefined, cancelled.signal, [], 'fixture', undefined, undefined,
    { onRequestCompleted: event => observations.push(event) }),
  { name: 'AbortError' },
);
assert.equal(cancelledRequests, 1, '真实取消不重试也不降级');
// 用户取消不属于供应商故障，健康统计维持原契约；用量观察明确保留取消。
assert.equal(observations.length, 1);
assert.equal(observations[0].outcome, 'cancelled');
assert.equal(listEndpointStats().reduce((sum, row) => sum + row.requests, 0), 0);
console.log('PASS 真实取消不重试：调用方 signal 中止仍以 AbortError 终止');

healthy();
observations.length = 0;
persistentStorage.setItem(ENDPOINT_STATS_KEY, '[]');
persistentStorage.setItem('codeghost.endpoint-health.v1', JSON.stringify({ deepseek: { status: 'half-open' } }));
let nestedRequests = 0;
globalThis.fetch = async () => { nestedRequests++; return ok(); };
const nested = await run();
assert.equal(nested.providerId, 'deepseek');
assert.equal(nestedRequests, 2, '恢复探活一次加实际开发请求一次');
assert.equal(observations.length, 2, '嵌套探活不得按父 attempts 再记一次');
assert.deepEqual(observations.map(event => event.probe), [true, false]);
assert.equal(listEndpointStats().reduce((sum, row) => sum + row.requests, 0), 2);
console.log('PASS 请求明细对账：重试、实际切换目标、独立/嵌套探活和取消差异');
