import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheCounters, createCacheObservationTracker, restoreCacheObservation, summarizeCacheSamples } from '../api/cacheTelemetry';
import { readTokenUsage, createTokenUsageTracker } from '../api/tokenUsage';
function sample(raw: unknown, protocol: 'openai'|'responses'|'anthropic' = 'openai') {
  const tracker = createCacheObservationTracker(protocol); tracker.read(raw); return tracker.snapshot();
}
test('Responses的30m与12h写入分区属于总输入子集，不再次加到总写入',()=>{
  const raw={input_tokens:100,output_tokens:7,input_tokens_details:{cached_tokens:70,cache_write_tokens:20,
    cache_write_tokens_details:{ttl_30m_tokens:15,ttl_12h_tokens:5}}};
  const report=sample(raw,'responses');
  assert.equal(report.inputTokens,100);assert.equal(report.readTokens,70);assert.equal(report.cacheTelemetry,'reported');
  assert.deepEqual(report.writes,[{tokens:15,billingClass:'30m'},{tokens:5,billingClass:'12h'}]);
  const usage=readTokenUsage('responses',raw,{inputTokens:0,outputTokens:0});
  assert.deepEqual(usage,{inputTokens:100,outputTokens:7,cacheReadTokens:70,cacheWriteTokens:20});
});
test('零命中与没有计量分开，输出估算不抹去已知输入', () => {
  assert.equal(sample({ prompt_tokens: 100 }).cacheTelemetry, 'not-reported');
  const zero = sample({ prompt_tokens: 100, cached_tokens: 0 });
  assert.equal(zero.cacheTelemetry, 'reported'); assert.equal(zero.readTokens, 0); assert.equal(zero.inputTokens, 100);
  assert.equal(sample({ cached_tokens: 0 }).inputTelemetry, 'not-reported');
});
test('标准、DeepSeek、根级计数及Responses使用准确来源，不相加别名', () => {
  for (const raw of [{ prompt_tokens_details: { cached_tokens: 80 } }, { prompt_cache_hit_tokens: 80 }, { cached_tokens: 80 }]) {
    assert.equal(sample({ prompt_tokens: 100, ...raw }).readTokens, 80);
  }
  assert.equal(sample({ input_tokens: 100, input_tokens_details: { cached_tokens: 80 } }, 'responses').readTokens, 80);
  assert.equal(sample({ prompt_tokens: 100, cached_tokens: 80, prompt_cache_hit_tokens: 80 }).readTokens, 80);
  assert.equal(sample({ prompt_tokens: 100, cached_tokens: 80, prompt_cache_hit_tokens: 70 }).cacheTelemetry, 'invalid');
});
test('百炼嵌套写入与Anthropic总输入及TTL分区不重复计数', () => {
  const bailian = sample({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 70, cache_creation_input_tokens: 20 } });
  assert.deepEqual(bailian.writes, [{ tokens: 20, billingClass: 'unspecified' }]); assert.equal(bailian.inputTokens, 100);
  const anthropic = sample({ input_tokens: 10, cache_read_input_tokens: 70, cache_creation_input_tokens: 20,
    cache_creation: { ephemeral_5m_input_tokens: 15, ephemeral_1h_input_tokens: 5 } }, 'anthropic');
  assert.equal(anthropic.inputTokens, 100); assert.equal(anthropic.cacheTelemetry, 'reported');
  assert.deepEqual(anthropic.writes, [{ tokens: 15, billingClass: '5m' }, { tokens: 5, billingClass: '1h' }]);
});
test('流式计量累计覆盖，输出帧不重置输入，重复帧不翻倍', () => {
  const tracker = createCacheObservationTracker('anthropic');
  tracker.read({ input_tokens: 20, cache_read_input_tokens: 80 });
  tracker.read({ output_tokens: 3 }); tracker.read({ output_tokens: 4 }); tracker.read({ output_tokens: 4 });
  assert.equal(tracker.snapshot().inputTokens, 100); assert.equal(tracker.snapshot().readTokens, 80);
  assert.equal(tracker.snapshot().rawCounters.output_tokens, 4);
});
test('坏计数、超过分母、分区不一致及溢出明确无效，不成为零', () => {
  for (const value of [-1, 1.5, '80', Number.MAX_SAFE_INTEGER + 1, false]) {
    assert.equal(sample({ prompt_tokens: 100, cached_tokens: value }).cacheTelemetry, 'invalid');
  }
  assert.equal(sample({ prompt_tokens: 100, cached_tokens: 101 }).cacheTelemetry, 'invalid');
  assert.equal(sample({ input_tokens: Number.MAX_SAFE_INTEGER, cache_read_input_tokens: 1 }, 'anthropic').cacheTelemetry, 'invalid');
  assert.equal(sample({ input_tokens: 10, cache_creation_input_tokens: 20,
    cache_creation: { ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 5 } }, 'anthropic').cacheTelemetry, 'invalid');
});
test('原始白名单不采集正文或密钥，历史伪造读数重新推导', () => {
  const counters = cacheCounters({ prompt_tokens: 100, password: 'synthetic-secret', prompt_tokens_details: { cached_tokens: 90, text: 'private' } });
  assert.deepEqual(Object.keys(counters.counters).sort(), ['prompt_tokens', 'prompt_tokens_details.cached_tokens']);
  const original = sample({ prompt_tokens: 100, cached_tokens: 90 });
  assert.equal(restoreCacheObservation({ ...original, readTokens: 100 })?.readTokens, 90);
  assert.equal(restoreCacheObservation({ ...original, rawCounters: { password: 1 } }), undefined);
});
test('覆盖率与Token加权读取率分开，重复回执去重、冲突拒绝', () => {
  const a = { requestId: 'a', cache: sample({ prompt_tokens: 100, cached_tokens: 90 }) };
  const b = { requestId: 'b', cache: sample({ prompt_tokens: 900, cached_tokens: 90 }) };
  const summary = summarizeCacheSamples([a, a, b, { requestId: 'missing' }]);
  assert.equal(summary.requests, 3); assert.equal(summary.rate, 0.18); assert.equal(summary.coverage, 2 / 3);
  assert.equal(summary.unknownRequests, 1);
  assert.throws(() => summarizeCacheSamples([a, { ...a, cache: b.cache }]), /DUPLICATE_CONFLICT/);
  assert.equal(summarizeCacheSamples([]).rate, undefined);
});
test('生产用量归一新增嵌套写入和根级读取，旧输入费用分母不变', () => {
  const empty={inputTokens:0,outputTokens:0};
  const nested=readTokenUsage('openai',{prompt_tokens:100,completion_tokens:7,cached_tokens:70,
    prompt_tokens_details:{cache_creation_input_tokens:20}},empty);
  assert.deepEqual(nested,{inputTokens:100,outputTokens:7,cacheReadTokens:70,cacheWriteTokens:20});
  const ttl=readTokenUsage('anthropic',{input_tokens:10,cache_read_input_tokens:70,
    cache_creation:{ephemeral_5m_input_tokens:15,ephemeral_1h_input_tokens:5}},empty);
  assert.deepEqual(ttl,{inputTokens:100,outputTokens:0,cacheReadTokens:70,cacheWriteTokens:20});
});
test('生产跟踪器对累计帧只计一次，取消前的缓存观测可独立保存', () => {
  const tracker=createTokenUsageTracker('anthropic');
  tracker.read({input_tokens:10,cache_read_input_tokens:90});tracker.read({output_tokens:2});tracker.read({output_tokens:2});
  assert.equal(tracker.snapshot()?.inputTokens,100);assert.equal(tracker.snapshot()?.outputTokens,2);
  assert.equal(tracker.cacheSnapshot().readTokens,90);
  assert.throws(()=>tracker.read({cache_read_input_tokens:-1}),/INVALID_USAGE/);
  assert.equal(tracker.cacheSnapshot().cacheTelemetry,'invalid');
  assert.equal(tracker.snapshot()?.inputTokens,100);
});
