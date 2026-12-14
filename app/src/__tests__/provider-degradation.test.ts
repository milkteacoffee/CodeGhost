// 供应商自动切换：两层降级、故障作用域、降级预算与降级记录
//
// 与 provider-failover.test.ts 的分工：
//   那边锁定「什么情况下必须切站、什么情况下不许切」的既有边界；
//   这边验证本轮新增的「同站逐模型降级」与相关预算/记录，不重复覆盖旧断言。
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __CODEGHOST_TEST__: true,
  __TAURI__: {
    core: {
      invoke: async (command: string, args: { providerId?: string }) => command === 'get_api_key' && args.providerId ? `key-${args.providerId}` : null,
    },
  },
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const failover = await import('../api/providerFailover');
const health = await import('../api/providerHealth');
const config = await import('../api/providerConfig');
const chat = await import('../api/chat');

// ── 一、纯策略：故障作用域 ────────────────────────────────────────
assert.equal(failover.failureScope({ kind: 'credentials', code: 401 }), 'provider', '密钥挂在账号上，换模型同样失败');
assert.equal(failover.failureScope({ kind: 'quota', code: 402 }), 'provider', '余额耗尽与模型无关');
assert.equal(failover.failureScope({ kind: 'network', code: 503 }), 'provider', '网关故障影响该站全部模型');
assert.equal(failover.failureScope({ kind: 'rate-limit', code: 429 }), 'model', '无 Retry-After 的限流先按模型级降级');
assert.equal(failover.failureScope({ kind: 'rate-limit', code: 429, retryAfter: 5 }), 'model', '短 Retry-After 仍按模型级');
assert.equal(failover.failureScope({ kind: 'rate-limit', code: 429, retryAfter: 60 }), 'provider', '长 Retry-After 是账号级节流，不再逐模型试探');
assert.equal(failover.failureScope({ kind: 'stream', code: 0 }), 'model');

// ── 二、纯策略：队列展开 ─────────────────────────────────────────
config.saveProviderOverride('deepseek', { enabled: true, models: ['cheap-a', 'cheap-b', 'cheap-c'], flagshipModel: 'cheap-a' });
config.saveProviderOverride('qwen', { enabled: true, models: ['backup-first', 'backup-second'], flagshipModel: 'backup-first' });
config.saveModelRoutingConfig({
  failoverEnabled: false,
  providerOrder: ['deepseek', 'qwen'],
  modelOrder: { deepseek: ['cheap-a', 'cheap-b', 'cheap-c'], qwen: ['backup-first', 'backup-second'] },
  strategy: 'standard',
});
assert.deepEqual(config.buildFailoverCandidates('deepseek', 'cheap-a'), [{ providerId: 'deepseek', model: 'cheap-a' }], '未授权时只有用户当前模型');

config.saveModelRoutingConfig({
  failoverEnabled: true,
  providerOrder: ['deepseek', 'qwen'],
  modelOrder: { deepseek: ['cheap-a', 'cheap-b', 'cheap-c'], qwen: ['backup-first', 'backup-second'] },
  strategy: 'standard',
});
assert.deepEqual(config.buildFailoverCandidates('deepseek', 'cheap-a'), [
  { providerId: 'deepseek', model: 'cheap-a' },
  { providerId: 'deepseek', model: 'cheap-b' },
  { providerId: 'deepseek', model: 'cheap-c' },
  { providerId: 'qwen', model: 'backup-first' },
  { providerId: 'qwen', model: 'backup-second' },
], '同站先按模型优先级降级，再轮到下一站');
assert.equal(config.buildFailoverCandidates('deepseek', 'cheap-a').length, failover.FAILOVER_TARGET_LIMIT, '目标数受上限约束');

// 用户手填的模型不在队列里也必须排第一，不能被队列吞掉。
assert.deepEqual(config.buildFailoverCandidates('deepseek', 'hand-typed')[0], { providerId: 'deepseek', model: 'hand-typed' });

// ── 三、纯策略：按模型健康重排 ───────────────────────────────────
const cooling = new Set(['deepseek::cheap-b']);
const reordered = failover.orderByModelHealth(
  config.buildFailoverCandidates('deepseek', 'cheap-a'),
  target => cooling.has(`${target.providerId}::${target.model}`),
);
assert.deepEqual(reordered.map(item => `${item.providerId}/${item.model}`), [
  'deepseek/cheap-a', 'deepseek/cheap-c', 'deepseek/cheap-b', 'qwen/backup-first', 'qwen/backup-second',
], '冷却模型只在本站内后移，跨站顺序不变');
assert.equal(reordered[0].model, 'cheap-a', '用户显式选择的模型永远第一个被尝试，不会被静默换掉');
assert.deepEqual(failover.orderByModelHealth([{ providerId: 'deepseek', model: 'cheap-a' }], () => true).length, 1, '重排不删除任何目标');

// ── 四、纯策略：降级记录文案 ─────────────────────────────────────
const trace = failover.formatFailoverTrace([
  { providerId: 'deepseek', model: 'cheap-a', outcome: 'failed', kind: 'rate-limit', code: 429, requests: 3 },
  { providerId: 'deepseek', model: 'cheap-b', outcome: 'skipped', skipReason: 'provider-locked', requests: 0 },
  { providerId: 'qwen', model: 'backup-first', outcome: 'success', requests: 1 },
], id => (id === 'deepseek' ? 'DeepSeek' : '通义'));
assert.equal(trace, 'DeepSeek/cheap-a 失败 3 次（限流 429） → DeepSeek/cheap-b 跳过（同一供应商已判定整体不可用） → 通义/backup-first 成功');

// ── 五、端到端：同站逐模型降级（模型级故障） ──────────────────────
// 桩必须按「模型」而不是按「域名」返回失败，否则测的就不是同站降级而是整站不可用。
const requested: string[] = [];
type Mode = 'ok' | 'short-throttle' | 'long-throttle' | 'quota' | 'unauthorized' | 'all-throttled';
let mode: Mode = 'ok';
(globalThis as any).fetch = async (input: string, init?: { body?: string }) => {
  requested.push(input);
  const model = String(init?.body ?? '').match(/"model":"([^"]+)"/)?.[1] ?? '';
  const failing = mode === 'all-throttled' || mode === 'unauthorized' || model === 'cheap-a';
  if (mode !== 'ok' && failing) {
    const status = mode === 'unauthorized' ? 401 : mode === 'quota' ? 402 : 429;
    return new Response(JSON.stringify({ error: { message: 'too many requests' } }), { status, headers: { 'retry-after': mode === 'long-throttle' ? '60' : '0' } });
  }
  return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const reset = () => {
  config.resetProviderFailure('deepseek');
  config.resetProviderFailure('qwen');
  config.saveProviderOverride('deepseek', { balance: undefined, failureCount: 0 });
  config.saveProviderOverride('qwen', { balance: undefined, failureCount: 0 });
  failover.clearFailoverTraces();
  requested.length = 0;
};

reset();
mode = 'short-throttle';
const degraded = await chat.streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture', undefined, undefined, { maxAttempts: 1 });
assert.equal(degraded.providerId, 'deepseek', '模型级限流不得直接换站');
assert.equal(degraded.model, 'cheap-b', '同一供应商内按模型优先级继续降级');
assert.equal(degraded.switched, true, '换了模型也算发生过切换，必须如实标记');
assert.equal(requested.filter(url => url.includes('api.deepseek.com')).length, 2, '只多花一次请求就换到了可用模型');
assert.equal(requested.some(url => url.includes('dashscope')), false, '未使用候补供应商');
assert.equal(config.getProviderHealth('deepseek').status, 'closed', '模型级故障不得把整个供应商打进冷却');
assert.equal(config.isProviderRouteUnavailable('deepseek'), null);
assert.equal(config.isModelRouteUnavailable('deepseek', 'cheap-a'), true, '失败模型自身进入冷却');
assert.equal(config.getFailureCount('deepseek'), 0, '模型级故障不计入供应商连续失败数');
assert.deepEqual(degraded.attempts?.map(item => [item.model, item.outcome, item.skipReason]), [
  ['cheap-a', 'failed', undefined],
  ['cheap-b', 'success', undefined],
]);

// ── 六、端到端：长 Retry-After 的限流按供应商级处理 ───────────────
reset();
mode = 'long-throttle';
const throttled = await chat.streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture', undefined, undefined, { maxAttempts: 1 });
assert.equal(throttled.providerId, 'qwen', '账号级节流直接换站');
assert.equal(requested.filter(url => url.includes('api.deepseek.com')).length, 1, '不为同一账号级节流逐个模型试探');
assert.equal(throttled.attempts?.find(item => item.model === 'cheap-b')?.skipReason, 'provider-locked');

// ── 七、端到端：额度耗尽同样锁定整站 ─────────────────────────────
reset();
mode = 'quota';
const exhausted = await chat.streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture', undefined, undefined, { maxAttempts: 1 });
assert.equal(exhausted.providerId, 'qwen');
assert.equal(requested.filter(url => url.includes('api.deepseek.com')).length, 1);
assert.equal(config.getProviderOverride('deepseek').balance, 0, '额度耗尽写入本地余额，后续调用直接跳过');
requested.length = 0;
await chat.streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture', undefined, undefined, { maxAttempts: 1 });
assert.equal(requested.filter(url => url.includes('api.deepseek.com')).length, 0, '余额为零的供应商不再被请求');

// ── 八、端到端：降级预算用尽即停 ─────────────────────────────────
reset();
mode = 'all-throttled';
let budgetError: any;
try {
  await chat.streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture');
} catch (error) { budgetError = error; }
assert(budgetError instanceof Error, '预算耗尽必须失败，不能伪造成功');
assert.equal(budgetError.failoverBudgetExhausted, true, '必须标明是预算耗尽而不是普通失败');
assert.equal(requested.length, failover.FAILOVER_REQUEST_LIMIT, `上游请求数被硬限制在 ${failover.FAILOVER_REQUEST_LIMIT} 次`);
assert.match(String(budgetError.failoverTrace), /失败 3 次（限流 429）/);

// ── 九、端到端：降级记录可回看，且不破坏原有 401 解释 ────────────
reset();
mode = 'unauthorized';
let authError: any;
try {
  await chat.streamChatDetailed('deepseek', 'cheap-a', [{ role: 'user', content: 'x' }], () => undefined, undefined, [], 'fixture', undefined, undefined, { maxAttempts: 1 });
} catch (error) { authError = error; }
const rendered = chat.formatProviderFailureMessage(authError, 'DeepSeek');
assert.match(rendered, /HTTP 401/, '原始 401 解释必须保留');
assert.match(rendered, /降级记录：.*\/cheap-a 失败 1 次（凭据失效 401）/, '降级记录追加在诊断之后');
assert.match(rendered, /跳过（同一供应商已判定整体不可用）/, '被跳过的目标也要写清原因');
const history = failover.listFailoverTraces();
assert.equal(history.length, 1, '只记录真正发生降级选择的调用');
assert.equal(history[0].switched, false, '全部失败时不得标记为已切换');
assert.equal(history[0].requestedProviderId, 'deepseek');
assert.match(history[0].summary, /→/);
failover.clearFailoverTraces();
assert.deepEqual(failover.listFailoverTraces(), [], '记录可清空');

// ── 十、健康状态键位互不串味 ─────────────────────────────────────
health.succeedEndpoint('qwen::backup-first');
config.resetModelFailure('qwen', 'backup-first');
assert.equal(config.getModelHealth('qwen', 'backup-first').status, 'closed');
config.resetProviderFailure('qwen');
assert.equal(config.getModelHealth('qwen', 'backup-first').status, 'closed');
assert.equal(config.getProviderHealth('qwen').status, 'closed');

console.log('供应商自动切换：两层降级、故障作用域、模型级冷却、降级预算与降级记录通过');
