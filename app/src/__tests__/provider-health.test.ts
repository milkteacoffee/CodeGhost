import assert from 'node:assert/strict';
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
const health = await import('../api/providerHealth');
const failure = { kind: 'network' as const, code: 503 };
for (let i = 0; i < 3; i++) health.failEndpoint('test', failure, undefined, 1000);
assert.equal(health.getEndpointHealth('test', 1001).status, 'open');
assert.equal(health.getEndpointHealth('test', 31000).status, 'half-open');
assert.equal(health.failEndpoint('test', failure, undefined, 31000).cooldownMs, 60000);
let now = 91000;
for (let i = 0; i < 10; i++) { const failed = health.failEndpoint('test', failure, undefined, now); assert(failed.cooldownMs <= 900000); now = failed.openUntil!; }
assert.equal(health.getEndpointHealth('test', now).status, 'half-open');
assert.equal(health.succeedEndpoint('test', 120).status, 'closed');
assert.equal(health.getEndpointHealth('test').cooldownMs, 30000);
health.succeedEndpoint('test', 200); health.succeedEndpoint('test', 80);
assert.equal(health.getEndpointHealth('test').latencyP50, 120);
assert.equal(health.nextDelay(5, 100), 60000);
assert.equal(health.nextDelay(5, 0), 0);
assert.equal(health.nextDelay(0, undefined, () => 0), 500);
assert.equal(health.nextDelay(1, undefined, () => 1), 3000);
assert.equal(health.nextDelay(20, undefined, () => 1), 30000);
assert.equal(health.parseRetryAfter('3'), 3);
assert.equal(health.parseRetryAfter('Thu, 01 Jan 1970 00:00:05 GMT', 1000), 4);
assert.equal(health.parseRetryAfter('bad'), undefined);
for (const [message, expected] of [['API_401', 'failover'], ['API_403', 'failover'], ['API_400', 'throw'], ['API_404 model missing', 'throw'], ['API_402', 'failover'], ['API_429 insufficient_quota', 'failover'], ['STREAM_INTERRUPTED', 'throw'], ['TRANSPORT_NETWORK', 'retry'], ['API_503', 'retry'], ['API_408', 'retry']]) {
  assert.equal(health.recoveryDecision(health.classifyProviderFailure(new Error(message)), 0), expected);
}
assert.equal(health.recoveryDecision(health.classifyProviderFailure(new Error('API_503'), true), 0), 'throw');
assert.equal(health.recoveryDecision(failure, 2), 'failover');
assert.equal(health.recoveryDecision({ kind: 'rate-limit', code: 429, retryAfter: 11 }, 0), 'failover');
let probes = 0;
await new Promise(resolve => setTimeout(resolve, 30));
assert.equal(probes, 0, 'No background probing');
await Promise.all([health.probeOnce('probe', async () => { probes++; }), health.probeOnce('probe', async () => { probes++; })]);
assert.equal(probes, 1);
await assert.rejects(() => health.waitForRetry(60000, AbortSignal.timeout(5)), /abort|timeout/i);
console.log('PASS breaker expiry/recovery/backoff/latency, Retry-After, six recovery paths, bounded probes and abort');
