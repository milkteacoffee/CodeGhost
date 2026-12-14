import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { installGlobals } from './headless-run.mjs';
import type { ChatMessage } from '../src/api/chat';

const output = resolve(process.env.CODEGHOST_EVIDENCE_DIR ?? '../.dgb-local/code-intelligence-native');
const native = JSON.parse(readFileSync(join(output, 'native-navigation.json'), 'utf8'));
assert.equal(native.status, 'passed', '必须先通过真实原生合成工程验证');
assert.ok(process.env.CODEGHOST_NATIVE_EXE, '必须绑定原生可执行文件');
const baseUrl = process.env.CODEGHOST_BAILIAN_BASE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const model = process.env.CODEGHOST_BAILIAN_MODEL ?? 'qwen3.7-plus';
const endpoint = new URL(baseUrl);
assert.equal(endpoint.protocol, 'https:');
assert.ok(['dashscope.aliyuncs.com', 'coding.dashscope.aliyuncs.com'].includes(endpoint.hostname));
assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
const apiKey = await new Promise<string>((resolveKey, reject) => {
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  const input = createInterface({ input: process.stdin, terminal: false });
  const close = () => { input.close(); if (process.stdin.isTTY) process.stdin.setRawMode(false); };
  const timer = setTimeout(() => { close(); reject(new Error('等待密钥超时')); }, 300000);
  input.once('line', line => { clearTimeout(timer); close(); resolveKey(line.trim()); });
});
assert.ok(apiKey.length > 10);
installGlobals(native.fixture, false);
const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig');
const { saveAgentSettings, getAgentSettings } = await import('../src/api/agentSettings');
const { streamChatDetailed } = await import('../src/api/chat');
const { AGENT_TOOL_DEFINITIONS } = await import('../src/api/toolSchemas');
const { executeTool } = await import('../src/api/tools');
saveProviderOverride('qwen', { baseUrl, enabled: true, models: [model], flagshipModel: model });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: { qwen: [model] } });
saveAgentSettings({ ...getAgentSettings(), languageServers: [] });
const required = ['project_overview', 'search_code', 'find_references', 'call_hierarchy'];
const tools = AGENT_TOOL_DEFINITIONS.filter(tool => required.includes(tool.name) || tool.name === 'search_symbols');
const messages: ChatMessage[] = [{ role: 'user', content: '只使用提供的只读工具验收这个合成项目。必须先调用project_overview，然后search_code检索“用户登录校验在哪”，根据真实结果调用find_references和call_hierarchy查看该函数的引用和调用者。最后给出实现文件、函数名、调用者、引用条数，并如实解释syntactic不是语义作用域分析。不要创建或修改文件，不要声称已完成全产品验收。' }];
const rounds: unknown[] = [];
const executed = new Set<string>();
let finalText = '';
const report: Record<string, unknown> = { at: new Date().toISOString(), model, endpoint: baseUrl, status: 'partial', rounds,
  boundary: '真实百炼、生产工具合同/执行器及无UI原生命令；仅发送合成工程。不是桌面UI或任意代码库定位证明。' };
try {
  const signal = AbortSignal.timeout(120000);
  for (let roundIndex = 0; roundIndex < 7; roundIndex++) {
    const round = await streamChatDetailed('qwen', model, messages, () => undefined, signal, tools, apiKey,
      undefined, undefined, { maxAttempts: 1, maxOutputTokens: 1600 });
    const toolExchange = [];
    for (const call of round.toolCalls) {
      assert.ok(tools.some(tool => tool.name === call.name), '拒绝未授权工具');
      const result = await executeTool(call, { workspacePath: native.fixture, signal });
      assert.ok(result.success, result.error);
      executed.add(call.name);
      toolExchange.push({ call, content: JSON.stringify(result.result), isError: false });
    }
    rounds.push({ text: round.text, usage: round.usage, toolExchange });
    messages.push({ role: 'assistant', content: round.text, ...(toolExchange.length ? { toolExchange } : {}) });
    if (!toolExchange.length) { finalText = round.text; break; }
  }
  for (const name of required) assert.ok(executed.has(name), `模型未调用${name}`);
  for (const expected of ['src/auth/login.ts', 'validateLogin', 'openSession']) assert.ok(finalText.includes(expected), `缺少${expected}`);
  assert.match(finalText, /syntactic|语法/);
  report.status = 'passed';
  report.finalText = finalText;
} catch (error) {
  report.error = String(error).split(apiKey).join('[redacted]');
  process.exitCode = 1;
} finally {
  const serialized = JSON.stringify(report, null, 2);
  assert.ok(!serialized.includes(apiKey));
  writeFileSync(join(output, 'bailian-code-intelligence.json'), serialized);
  console.log(JSON.stringify({ status: report.status, tools: [...executed], error: report.error }));
}
