import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { installGlobals } from './headless-run.mjs';
import type { ToolDefinition } from '../src/api/toolSchemas';

const output = resolve(process.env.CODEGHOST_EVIDENCE_DIR ?? '../.dgb-local/bailian-capability-live');
const baseUrl = process.env.CODEGHOST_BAILIAN_BASE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const model = process.env.CODEGHOST_BAILIAN_MODEL ?? 'qwen3.7-plus';
const endpoint = new URL(baseUrl);
assert.equal(endpoint.protocol, 'https:');
assert.ok(endpoint.hostname === 'dashscope.aliyuncs.com' || endpoint.hostname.endsWith('.maas.aliyuncs.com')
  || endpoint.hostname === 'coding.dashscope.aliyuncs.com');
assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
mkdirSync(output, { recursive: true });
const apiKey = await new Promise<string>((resolveKey, reject) => {
  if (process.stdin.isTTY) { process.stdin.setRawMode(true); }
  const input = createInterface({ input: process.stdin, terminal: false });
  const close = () => {
    input.close();
    if (process.stdin.isTTY) { process.stdin.setRawMode(false); }
  };
  const timer = setTimeout(() => { close(); reject(new Error('等待密钥超时')); }, 60_000);
  input.once('line', line => { clearTimeout(timer); close(); resolveKey(line.trim()); });
});
assert.ok(apiKey.length > 10, '密钥只从标准输入读取');
installGlobals(output, false);
const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig');
const { streamChatDetailed } = await import('../src/api/chat');
const { describeRequestNeeds } = await import('../src/api/providerCapability');
const { listEndpointStats, buildEndpointStatsReport } = await import('../src/api/providerStats');
const { failoverTuning } = await import('../src/api/failoverTuning');
const completeTask = process.env.CODEGHOST_COMPLETE_D === '1';
const missing = 'codeghost-capability-missing';
const noTools = 'codeghost-capability-no-tools';
const smallContext = 'codeghost-capability-small-context';
const sentinel = 'oneapi-codeghost-capability-sentinel';
const models = [missing, noTools, smallContext, model];
const tools: ToolDefinition[] = [{
  name: 'synthetic_readonly_probe', description: '合成只读工具。本次不要调用工具。',
  inputSchema: { type: 'object', properties: {} },
}];
const messages = [{ role: 'user' as const, content: '本次是合成连通验收，不要调用工具，只回复 CODEGHOST_CAPABILITY_OK' }];
saveProviderOverride('qwen', { baseUrl, enabled: true, models, flagshipModel: model, modelCapabilities: {
  [missing]: { tools: false }, [noTools]: { tools: false }, [smallContext]: { contextTokens: 1 },
} });
saveProviderOverride(sentinel, { baseUrl, models: [model], enabled: true });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true,
  ...(completeTask ? { advanced: { attemptsPerProvider: 1, requestLimit: 2, totalDeadlineMs: 30000 } } : {}),
  providerOrder: ['qwen', sentinel], modelOrder: { qwen: models, [sentinel]: [model] } });
const report: Record<string, unknown> = { at: new Date().toISOString(), status: 'partial', model, endpoint: baseUrl,
  ...(completeTask ? { task: 'D1–D5', tuning: failoverTuning(), runtimeStorage: '本次CLI调用内的CAS；原生持久化另行验收' } : {}),
  runtime: resolve(import.meta.dirname, '..'), needs: describeRequestNeeds(messages, tools),
  boundary: '真实百炼请求与本地显式能力声明；跳过项为合成配置，不是供应商真实能力探测。图片及跨供应商只在隔离测试验证。',
};
try {
  const result = await streamChatDetailed('qwen', missing, messages, () => undefined,
    AbortSignal.timeout(45_000), tools, apiKey, undefined, undefined, { maxAttempts: 1, maxOutputTokens: 64 });
  assert.equal(result.providerId, 'qwen');
  assert.equal(result.model, model);
  assert.match(result.text, /CODEGHOST_CAPABILITY_OK/);
  assert.equal(result.attempts?.[0].kind, 'model-missing');
  assert.equal(result.attempts?.[0].code, 404);
  assert.deepEqual(result.attempts?.map(attempt => attempt.requests), [1, 0, 0, 1]);
  assert.deepEqual(result.attempts?.map(attempt => attempt.providerId), ['qwen', 'qwen', 'qwen', 'qwen']);
  assert.equal(result.attempts?.[1].skipReason, 'capability');
  assert.match(result.attempts?.[1].detail ?? '', /工具调用/);
  assert.equal(result.attempts?.[2].skipReason, 'capability');
  assert.match(result.attempts?.[2].detail ?? '', /上下文窗口/);
  report.fallback = { text: result.text, attempts: result.attempts, usage: result.usage };
  saveProviderOverride('qwen', { modelCapabilities: { [model]: { tools: false, contextTokens: 1 } } });
  const primary = await streamChatDetailed('qwen', model, messages, () => undefined,
    AbortSignal.timeout(45_000), tools, apiKey, undefined, undefined, { singleProvider: true, maxOutputTokens: 64 });
  assert.match(primary.text, /CODEGHOST_CAPABILITY_OK/);
  assert.deepEqual(primary.attempts?.map(attempt => attempt.requests), [1]);
  assert.equal(primary.attempts?.[0].outcome, 'success');
  report.primaryExemption = { text: primary.text, attempts: primary.attempts, usage: primary.usage };
  assert.ok(result.attempts?.every(attempt => attempt.requests === 0 || Number.isFinite(attempt.durationMs)));
  assert.ok(primary.attempts?.every(attempt => Number.isFinite(attempt.durationMs)));
  const stats = listEndpointStats('qwen');
  assert.equal(stats.reduce((sum, bucket) => sum + bucket.requests, 0), 3);
  assert.equal(stats.reduce((sum, bucket) => sum + bucket.failures, 0), 1);
  assert.equal(stats.find(bucket => bucket.model === missing)?.switchedAway, 1);
  assert.equal(stats.find(bucket => bucket.model === model)?.switchedTo, 1);
  assert.equal(stats.find(bucket => bucket.model === model)?.requests, 2);
  assert.ok(stats.every(bucket => bucket.latencySamples === bucket.requests && bucket.latencySum >= 0));
  assert.ok(!stats.some(bucket => [noTools, smallContext].includes(bucket.model)));
  const diagnostics = buildEndpointStatsReport();
  assert.equal(diagnostics.buckets.length, 2);
  assert.ok(!JSON.stringify(diagnostics).includes(model));
  report.observability = { stats, diagnostics, durationChecks: true };
  report.status = 'implemented';
} catch (error) {
  report.error = String(error instanceof Error ? error.message : error).split(apiKey).join('[REDACTED]');
  process.exitCode = 1;
} finally {
  const serialized = JSON.stringify(report, null, 2);
  assert.ok(!serialized.includes(apiKey));
  writeFileSync(join(output, 'bailian-capability.json'), serialized);
  console.log(serialized);
}
