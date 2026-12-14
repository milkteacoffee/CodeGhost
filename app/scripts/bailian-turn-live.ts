import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { installGlobals } from './headless-run.mjs';
import type { Session } from '../src/data/types';

const output = resolve(process.env.CODEGHOST_EVIDENCE_DIR ?? '../.dgb-local/bailian-turn-live');
const baseUrl = process.env.CODEGHOST_BAILIAN_BASE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const model = process.env.CODEGHOST_BAILIAN_MODEL ?? 'qwen3.7-plus';
const endpoint = new URL(baseUrl);
assert.equal(endpoint.protocol, 'https:');
assert.ok(endpoint.hostname === 'dashscope.aliyuncs.com' || endpoint.hostname.endsWith('.maas.aliyuncs.com')
  || endpoint.hostname === 'coding.dashscope.aliyuncs.com');
assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
mkdirSync(output, { recursive: true });
const workspace = join(output, 'synthetic-workspace');
mkdirSync(workspace, { recursive: true });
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
assert.ok(apiKey.length > 10, '密钥仅通过标准输入提供');
installGlobals(workspace, false);
const { executeHeadless } = await import('../src/api/headless');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig');
const { getAgentSettings, saveAgentSettings } = await import('../src/api/agentSettings');
saveProviderOverride('qwen', { baseUrl, models: [model], enabled: true });
saveModelRoutingConfig({ failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
  strategy: 'standard', cheapModel: { providerId: 'qwen', model } });
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, skillsEnabled: false, projectRulesEnabled: false,
  webSearchEnabled: false, autoVerifyAfterEdits: false });
const session: Session = {
  id: 'bailian-turn-live', title: '合成回合编排验证', model, time: '', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], files: [], workspacePath: workspace, turnCount: 200,
  messages: Array.from({ length: 600 }, (_, index) => ({
    t: index % 3 === 0 ? 'user' : index % 3 === 1 ? 'text' : 'tools',
    text: `第${index}条仅为合成记录，没有开发或验收行为。`,
  })),
};
session.messages[0].text = '合成项目代号 ORIGIN_TURN_ANCHOR；仅验证记忆机制，不代表完成开发。';
session.messages[579].text = '待办 FINAL_TURN_ANCHOR：CSV转义仍未实现也未验证。';
session.messages[599] = { t: 'tools', rows: [{ icon: 'edit', path: 'synthetic.csv', text: '合成工具线索' }],
  verification: { status: 'failed', command: 'synthetic-check' } };
const report: Record<string, unknown> = {
  date: new Date().toISOString(), model, endpoint: baseUrl, status: 'partial',
  boundary: '真实百炼和headless执行器；201轮触发使用合成历史，不是真实200轮长期对话；不读取或发送仓库代码。',
};
const notices: unknown[] = [];
let writes = 0;
const sessionPath = join(output, 'headless-session.json');
try {
  const result = await executeHeadless({
    prompt: '不要调用任何工具。只根据会话记忆和工作进度回复四项：合成项目代号、待办标记、最近文件和验证状态。两个以_ANCHOR结尾的英文标记必须原样抄写，不要翻译或改成描述；找不到就明确说缺失。不要宣称开发或验收成功。',
    workspace, allowWrite: false, outputFormat: 'json', model, maxRounds: 2,
  }, {
    session, maxContextTokens: 200_000, signal: AbortSignal.timeout(90_000),
    resolveModel: () => ({ providerId: 'qwen', model, apiKey }),
    persistSession: value => {
      const serialized = JSON.stringify(value, null, 2);
      assert.ok(!serialized.includes(apiKey));
      writeFileSync(sessionPath, serialized);
      writes += 1;
    },
    onEvent: event => { if (event.type === 'notice') { notices.push(event); } },
  });
  assert.equal(result.success, true, result.text);
  const stored = JSON.parse(readFileSync(sessionPath, 'utf8')) as Session;
  report.result = { text: result.text, usage: result.payload.usage, routes: result.payload.routes };
  report.memory = stored.memory;
  report.writes = writes;
  assert.equal(stored.turnCount, 201);
  assert.equal(stored.memory?.turnAt, 201);
  assert.equal(stored.memory?.degraded, undefined);
  assert.equal(stored.messages.length, 22);
  assert.match(stored.memory!.text, /ORIGIN_TURN_ANCHOR/);
  assert.match(stored.memory!.text, /FINAL_TURN_ANCHOR/);
  assert.match(result.text, /ORIGIN_TURN_ANCHOR/);
  assert.match(result.text, /FINAL_TURN_ANCHOR/);
  assert.match(result.text, /synthetic\.csv/);
  assert.match(result.text, /failed|失败|未通过/i);
  report.status = 'implemented';
  report.turnStatus = 'implemented';
  report.modelFailover = await verifyModelFailover();
  report.groundingBoundary = '仅验证这四项合成锚点，不证明一般摘要事实性或长期召回率。';
} catch (error) {
  report.error = String(error instanceof Error ? error.message : error).split(apiKey).join('[REDACTED]');
  report.status = 'partial';
  process.exitCode = 1;
} finally {
  report.notices = notices;
  const serialized = JSON.stringify(report, null, 2);
  assert.ok(!serialized.includes(apiKey));
  writeFileSync(join(output, 'bailian-turn.json'), serialized);
  console.log(serialized);
}

async function verifyModelFailover(): Promise<Record<string, unknown>> {
  const missing = 'codeghost-missing-model-acceptance';
  const sentinel = 'oneapi-codeghost-live-sentinel';
  saveProviderOverride('qwen', { baseUrl, models: [missing, model], flagshipModel: model, enabled: true });
  saveProviderOverride(sentinel, { baseUrl, models: [model], enabled: true });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: true,
    providerOrder: ['qwen', sentinel], modelOrder: { qwen: [missing, model], [sentinel]: [model] } });
  const { streamChatDetailed } = await import('../src/api/chat');
  const result = await streamChatDetailed('qwen', missing,
    [{ role: 'user', content: '只回复 CODEGHOST_MODEL_FAILOVER_OK' }], () => undefined,
    AbortSignal.timeout(45_000), [], apiKey, undefined, undefined, { maxAttempts: 1, maxOutputTokens: 64 });
  assert.equal(result.providerId, 'qwen');
  assert.equal(result.model, model);
  assert.match(result.text, /CODEGHOST_MODEL_FAILOVER_OK/);
  assert.equal(result.attempts?.[0].kind, 'model-missing');
  assert.deepEqual(result.attempts?.map(attempt => attempt.providerId), ['qwen', 'qwen']);
  return { status: 'implemented', text: result.text, attempts: result.attempts, usage: result.usage,
    boundary: '真实百炼缺失模型到同站可用模型；不代表双真实供应商故障转移通过' };
}
