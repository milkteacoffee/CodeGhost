import { streamChatDetailed, streamUnsavedConfigurationProbe, type UnsavedProbeConfig, type ChatResult } from './chat';
import { accountRequestUsage } from './usageAccounting';
import type { ToolDefinition } from './toolSchemas';

const tool: ToolDefinition = {
  name: 'codeghost_development_probe',
  description: 'Return the requested code and nonce. This diagnostic tool does not write files or execute commands.',
  inputSchema: {
    type: 'object',
    properties: { nonce: { type: 'string' }, code: { type: 'string' } },
    required: ['nonce', 'code'], additionalProperties: false,
  },
};

/** Checks native tool arguments, not prose claims. Never executes returned code or touches a project. */
export function assertDevelopmentProbe(result: ChatResult, nonce: string): void {
  const call = result.toolCalls[0];
  if (result.toolCalls.length !== 1 || !call?.id?.trim() || call.name !== tool.name
    || call.arguments.nonce !== nonce || call.arguments.code !== 'export const answer = 42;'
    || Object.keys(call.arguments).some(key => key !== 'nonce' && key !== 'code')) {
    throw new Error('DEVELOPMENT_PROBE_FAILED: 本次未通过编程工具测试，请换一个模型或检查接入配置；聊天连接正常不代表能改文件。');
  }
}

/** Same diagnostic for a configuration that has not been saved yet. No project tools are executed. */
export async function testUnsavedDevelopmentCapability(config: UnsavedProbeConfig, model: string, signal?: AbortSignal,
  onUsage?: (usage: ChatResult['usage']) => void) {
  const nonce = globalThis.crypto.randomUUID();
  const result = await streamUnsavedConfigurationProbe(config, model, [{ role: 'user', content:
    `Call codeghost_development_probe exactly once with nonce ${JSON.stringify(nonce)} and code exactly "export const answer = 42;". Do not respond with prose. This is a diagnostic; no files or commands will be executed.` }], [tool], signal);
  signal?.throwIfAborted();
  onUsage?.(result.usage);
  assertDevelopmentProbe(result, nonce);
  return { usage: result.usage, evidence: result.evidence };
}

/** User initiated, single provider, one attempt; usage is recorded as probe cost. */
export async function testDevelopmentCapability(providerId: string, model: string, signal?: AbortSignal) {
  const nonce = globalThis.crypto.randomUUID();
  const result = await streamChatDetailed(providerId, model, [{ role: 'user', content:
    `Call codeghost_development_probe exactly once with nonce ${JSON.stringify(nonce)} and code exactly "export const answer = 42;". Do not respond with prose. This is a diagnostic; no files or commands will be executed.` }],
  () => undefined, signal, [tool], undefined, undefined, undefined,
  { singleProvider: true, maxAttempts: 1, maxOutputTokens: 512, probe: true,
    onRequestCompleted: event => accountRequestUsage(event, 'probe') });
  signal?.throwIfAborted();
  assertDevelopmentProbe(result, nonce);
  return { usage: result.usage, hint: '已通过原生工具参数测试；实际文件写入与命令验证仍由开发任务验收。' };
}
