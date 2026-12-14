import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const output = resolve(process.env.CODEGHOST_EVIDENCE_DIR ?? '../.dgb-local/bailian-memory-live');
const baseUrl = process.env.CODEGHOST_BAILIAN_BASE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const model = process.env.CODEGHOST_BAILIAN_MODEL ?? 'qwen-plus';
const endpoint = new URL(baseUrl);
assert.equal(endpoint.protocol, 'https:');
assert.ok(endpoint.hostname === 'dashscope.aliyuncs.com' || endpoint.hostname.endsWith('.maas.aliyuncs.com')
  || endpoint.hostname === 'coding.dashscope.aliyuncs.com', '只允许显式指定的百炼官方端点');
assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
mkdirSync(output, { recursive: true });

const apiKey = await new Promise<string>((resolveKey, reject) => {
  const input = createInterface({ input: process.stdin, terminal: false });
  const timer = setTimeout(() => { input.close(); reject(new Error('等待密钥超时')); }, 60_000);
  input.once('line', line => { clearTimeout(timer); input.close(); resolveKey(line.trim()); });
});
assert.ok(apiKey.length > 10, '需要通过标准输入提供密钥，不写入文件');
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });
const { streamChatDetailed } = await import('../src/api/chat');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig');
const { runBigCompaction } = await import('../src/api/sessionMemory');
saveProviderOverride('qwen', { baseUrl, models: [model], enabled: true });
saveModelRoutingConfig({ failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
  strategy: 'standard', cheapModel: { providerId: 'qwen', model } });
const evidence: Record<string, unknown> = {
  date: new Date().toISOString(), endpoint: baseUrl, model, status: 'partial',
  boundary: '真实HTTPS与应用流式/记忆模块；仅合成测试记录，不是200轮真实会话或原生完整开发链',
};
const started = performance.now();
try {
  let chunks = 0;
  const result = await streamChatDetailed('qwen', model, [{ role: 'user', content: '仅回复 CODEGHOST_LIVE_OK' }],
    () => { chunks += 1; }, AbortSignal.timeout(45_000), [], apiKey, undefined, undefined,
    { singleProvider: true, maxAttempts: 1, maxOutputTokens: 64 });
  assert.match(result.text, /CODEGHOST_LIVE_OK/);
  evidence.stream = { text: result.text, chunks, usage: result.usage, attempts: result.attempts };
  evidence.transportStatus = 'implemented';
  const records = Array.from({ length: 100 }, (_, index) => `第${index + 1}条：仅用合成记录验收，不代表真实长期对话。`);
  records[0] = '最初目标：ORIGIN_ANCHOR 建立本地预算管理器，禁止上传用户数据。';
  records[99] = '最终未解决问题：FINAL_ANCHOR 导出CSV转义仍需测试；不得标记完成。';
  const memory = await runBigCompaction('项目代号 PROJECT_MEMORY_ANCHOR，保持离线优先。', records,
    { providerId: 'qwen', model, apiKey, timeoutMs: 30_000, onUsage: result => { evidence.memoryUsage = result.usage; } });
  evidence.memory = memory;
  assert.equal(memory.degraded, false);
  assert.match(memory.text, /ORIGIN_ANCHOR/);
  assert.match(memory.text, /FINAL_ANCHOR/);
  assert.match(memory.text, /PROJECT_MEMORY_ANCHOR/);
  evidence.anchorStatus = 'implemented';
  assert.doesNotMatch(memory.text, /Tkinter|budget_app|config\.yaml|records\.csv|csv\.writer|20240521|已创建|已初始化|已加载生效|验收已通过|验证已通过/,
    '模型不得编造输入中不存在的技术栈、路径或已验证实现');
  assert.doesNotMatch(memory.text, /完成了基于合成数据的初步逻辑验收流程/, '不得把合成记录当作已运行验收');
  evidence.knownClaimChecks = 'implemented';
  evidence.groundingStatus = 'not_run';
  evidence.reviewRequired = '锚点与已知错误词检查不等于事实性通过，仍需逐项核对原始输入。';
  evidence.status = 'partial';
} catch (error) {
  const safe = String(error instanceof Error ? error.message : error).split(apiKey).join('[REDACTED]');
  evidence.status = /API_401|API_403|API_429|TRANSPORT/.test(safe) ? 'blocked' : 'partial';
  evidence.error = safe;
  process.exitCode = 1;
} finally {
  evidence.elapsedMs = Math.round(performance.now() - started);
  const serialized = JSON.stringify(evidence, null, 2);
  assert.ok(!serialized.includes(apiKey), '证据不得包含密钥');
  writeFileSync(resolve(output, 'bailian-memory.json'), serialized);
  console.log(serialized);
  storage.clear();
}
