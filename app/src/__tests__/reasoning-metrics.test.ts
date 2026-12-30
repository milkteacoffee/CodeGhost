import { nativeToolDelta } from './native-tool-fixture';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DELIVERY_NOT_PRODUCED } from '../api/taskDelivery';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = {
  __CODEGHOST_TEST__: true,
  __TAURI__: { core: { invoke: async (command: string) => command === 'get_api_key' ? 'test-key' : null } },
};

function sse(frames: unknown[]): Response {
  const body = frames.map(frame => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

let requestCount = 0;
(globalThis as any).fetch = async () => {
  requestCount += 1;
  if (requestCount === 1) {
    return sse([
      { choices: [{ delta: { reasoning_content: '先检查工具权限。' } }] },
      { choices: [{ delta: nativeToolDelta('```tool\n{"name":"delete_file","arguments":{"path":"blocked.txt"}}\n```') }] },
      '[DONE]',
    ]);
  }
  return sse([
    { choices: [{ delta: { reasoning_content: '汇总已有结果。' } }] },
    { choices: [{ delta: nativeToolDelta('未执行未授权的删除操作，工作区没有因此发生改动。') }] },
    '[DONE]',
  ]);
};

const streamedThinking: string[] = [];
const currentThinking: string[] = [];
(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { runAgent } = await import('../api/agent');
const { reasoningRequestOptions } = await import('../api/chat');
const result = await runAgent('删除文件', {
  providerId: 'deepseek',
  model: 'DeepSeek V3.2',
  apiKey: 'test-key',
  mode: 'fullauto',
  maxIterations: 1,
  allowedTools: ['read_file'],
  onThinking: value => streamedThinking.push(value),
  onCurrentThinking: value => currentThinking.push(value),
});

assert.equal(requestCount, 2, '工具轮达到上限后追加一次禁用工具的总结请求');
assert.equal(result.budgetExhausted, true, '总结请求不能将已耗尽的工具预算变成任务完成');
assert.equal(result.text, `本轮执行预算已用完，任务尚未确认完成。请检查工具记录和变更后继续任务。\n\n${DELIVERY_NOT_PRODUCED}\n\n未执行未授权的删除操作，工作区没有因此发生改动。`);
assert.equal(result.delivery.required, true, '删除请求仍要求文件交付');
assert.deepEqual(result.delivery.changedPaths, [], '被拒绝的删除不能记录为文件变更');
assert.equal(result.mutated, false, '工具白名单拒绝删除后不得标记工作区已修改');
assert(result.thinking.includes('先检查工具权限。') && result.thinking.includes('汇总已有结果。'), '跨模型轮次累计思考过程');
assert.equal(streamedThinking.at(-1), result.thinking, '最终思考回调与返回值一致');
assert.deepEqual(currentThinking, ['先检查工具权限。', '汇总已有结果。'], '桌面只接收当前请求的摘要，不回放之前工具轮的内容');
assert(result.usage.inputTokens > 0 && result.usage.outputTokens > 0, '供应商未报告 usage 时使用本地估算补齐');
assert.deepEqual(reasoningRequestOptions('qwen', 'qwen3.7-plus', '高'), { enable_thinking: true }, '百炼 Qwen 开启原生思考');
assert.deepEqual(reasoningRequestOptions('qwen', 'qwen3.7-plus'), { enable_thinking: false }, '关闭思考时显式关闭百炼 Qwen 原生思考');
assert.deepEqual(reasoningRequestOptions('qwen', 'glm-5', '高'), {}, '百炼中的非 Qwen 模型不接收不兼容参数');

const chat = fs.readFileSync('src/components/Chat.tsx', 'utf8');
const developmentActivity = fs.readFileSync('src/components/DevelopmentActivity.tsx', 'utf8');
const metrics = fs.readFileSync('src/components/ResponseMetrics.tsx', 'utf8');
const { responseMetricItems } = await import('../lib/responseMetrics');
const hasReplyMetrics = (source: string) => source.includes("import { ResponseMetrics } from './ResponseMetrics'")
  && source.includes('<ResponseMetrics message={msg} />');
assert(hasReplyMetrics(chat) && metrics.includes('response-metrics') && metrics.includes('responseMetricItems(message)'), '回复卡接入双端共享的用量与耗时组件');
assert.equal(hasReplyMetrics(chat.replace('<ResponseMetrics message={msg} />', 'null')), false, '负控制：组件未渲染不能只凭导入通过');
const metricItems = responseMetricItems({ usage: { inputTokens: 1_250, outputTokens: 2_500_000 }, durationMs: 2_000 });
assert.deepEqual(metricItems.slice(0, 3).map(({ label, value }) => [label, value]), [['输入', '1.25K'], ['输出', '2.5M'], ['执行阶段耗时', '2 秒']], '回复卡按量级展示输入、输出数字及 K/M 与耗时');
assert.deepEqual(responseMetricItems({}), [], '未知用量与耗时不伪造为零');
const reasoning = fs.readFileSync('src/components/ReasoningMarkdown.tsx', 'utf8');
const hasReasoningPresentation = (source: string) => source.includes('<ReasoningDetails text={displayThinking}')
  && reasoning.includes("open ? '收起思考摘要' : '展开思考摘要'") && reasoning.includes('<ReasoningMarkdown text={display} live={live} />');
assert(chat.includes('SET_SESSION_STREAM_THINKING') && chat.includes('thinking: result.thinking')
  && hasReasoningPresentation(developmentActivity), '深度思考流式展示并随回复持久化');
assert.equal(hasReasoningPresentation(developmentActivity.replace('<ReasoningDetails text={displayThinking}', '<RemovedReasoning text={displayThinking}')), false, '负控制：不能只保留思考状态却移除展示入口');
assert(chat.includes('agentProfiles.length > 0') && !chat.includes('<option value="">默认 Agent</option>'), '没有自定义 Agent 时隐藏无意义的默认下拉框');

console.log('思考过程、用量与非空回复回归测试通过');
