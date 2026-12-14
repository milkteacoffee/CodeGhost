import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRunResult } from '../api/agentTypes';
import type { SubAgentTask } from '../api/subAgents';
import { restrictSubAgentOptions } from '../api/subAgentDispatch';
import { resolveModelRequestBudget } from '../api/modelRequestBudget';
import { getModelRoutingConfig, saveModelRoutingConfig, saveProviderOverride } from '../api/providerConfig';
import { subAgentFailureSummary } from '../api/subAgentFailure';
import { subAgentCompletionError } from '../api/subAgentOutcomes';
import { subAgentDelegationGuidance } from '../api/subAgentPlanning';
import { createActivityStore } from '../api/agentActivity';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
const target = { providerId: 'oneapi', model: 'fixture-large-output' };
const result: AgentRunResult = { ...target, text: 'synthetic evidence', thinking: '', usage: { inputTokens: 1, outputTokens: 1 },
  usageByRoute: [], contextTokens: 1, switched: false, toolCalls: 1, successfulToolCalls: 1, rejectedCalls: 0, mutated: false };

test('子任务保留父窗口与显式输出预算，不用32K窗口伪装费用控制', () => {
  saveProviderOverride(target.providerId, { protocol: 'openai', modelCapabilities: {
    [target.model]: { tools: true, contextTokens: 1_000_000, maxOutputTokens: 65_536 },
  } });
  const parent = { ...target, maxContextTokens: 1_000_000, reasoningLevel: '超高' as const,
    workspacePath: 'D:/synthetic', maxIterations: 6, history: [{ role: 'user' as const, content: 'parent history' }] };
  const child = restrictSubAgentOptions(parent);
  assert.equal(child.maxContextTokens, parent.maxContextTokens);
  assert.equal(child.reasoningLevel, parent.reasoningLevel);
  assert.equal(child.maxIterations, parent.maxIterations);
  assert.equal(child.history, undefined);
  assert.equal(child.readOnlySubAgent, true);
  assert.deepEqual(resolveModelRequestBudget({ target, maxContextTokens: child.maxContextTokens }),
    { maxOutputTokens: 65_536, source: 'model' });
  assert.throws(() => resolveModelRequestBudget({ target, maxContextTokens: 32_000 }), /MODEL_OUTPUT_BUDGET/);
  assert.equal(restrictSubAgentOptions(target).maxContextTokens, undefined);
});

test('子任务的命令失败阻断依赖，普通历史警告不被升级为未完成', () => {
  assert.match(subAgentCompletionError({ ...result, commandIncomplete: true }) ?? '', /命令执行失败/);
  assert.equal(subAgentCompletionError({ ...result, commandWarnings: 1 }), undefined);
  assert.equal(subAgentCompletionError(result), undefined);
});

test('实现任务沿用父执行模型，主模型锁定不阻断已配置的经济子模型', () => {
  const previous = getModelRoutingConfig();
  saveModelRoutingConfig({ ...previous, cheapModel: { providerId: 'oneapi', model: 'fixture-economy' } });
  try {
    assert.equal(restrictSubAgentOptions(target, true).model, target.model);
    assert.equal(restrictSubAgentOptions(target).model, 'fixture-economy');
    assert.equal(restrictSubAgentOptions({ ...target, useSelectedModel: true }).model, 'fixture-economy');
  } finally { saveModelRoutingConfig(previous); }
});

test('失败分类覆盖模型、权限、预算、验证和工具证据，不保留原始错误', () => {
  for (const error of ['API_401: private payload', 'PROVIDER_CAPABILITY: private payload', 'API_429: private payload',
    'API_402: private payload', 'MODEL_OUTPUT_BUDGET: private payload', 'HTTP 403: private payload',
    'network fetch failed private payload', 'TLS certificate private payload', 'timeout private payload',
    'STREAM_IDLE_TIMEOUT private payload', 'TASK_USAGE_BUDGET private payload', 'PERSISTENT_KV_UNSAVED: private payload',
    'API_500: private payload', 'API_400: context length exceeded private payload', 'unclassified private payload']) {
    assert.ok(subAgentFailureSummary({ error }));
    assert.ok(!subAgentFailureSummary({ error }).includes('private payload'));
  }
  const variants: Array<[Partial<AgentRunResult>, RegExp]> = [
    [{ budgetExhausted: true }, /轮次/], [{ rejectedCalls: 1 }, /授权/],
    [{ verification: { status: 'failed' } }, /验证未通过/],
    [{ verification: { status: 'not-run' } }, /尚未验证/],
    [{ commandIncomplete: true }, /命令执行失败/], [{ editIncomplete: true }, /编辑失败/],
    [{ summaryFailure: 'private payload' }, /最终说明/], [{ stalled: true }, /连续调用失败/],
    [{ successfulToolCalls: 0 }, /工具执行证据/],
  ];
  for (const [patch, expected] of variants) assert.match(subAgentFailureSummary({ result: { ...result, ...patch } }), expected);
  assert.match(subAgentFailureSummary({ stopFailure: { kind: 'git_stop_unconfirmed', operation: 'fixture', cleanup_timeout_ms: 100,
    process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false, kill_error: '' } }), /停止尚未确认/);
});

test('活动卡片存储具体分类，终态不被迟到的运行中事件覆盖', () => {
  const store = createActivityStore();
  const run = store.begin('synthetic', 'D:/synthetic');
  const task: SubAgentTask = { id: 'inspect', title: '定位缺口', instruction: 'private instruction', workspacePath: 'D:/synthetic',
    status: 'failed', error: 'PROVIDER_CAPABILITY: private payload' };
  run.subAgentUpdated('batch', task);
  run.subAgentUpdated('batch', { ...task, status: 'running' });
  const record = store.get('synthetic')!.entries.find(entry => entry.kind === 'subagent')!;
  assert.equal(record.status, 'failed'); assert.match(record.summary ?? '', /模型配置/);
  assert.ok(!JSON.stringify(record).includes('private'));
});

test('并行分工只附加到获准主执行器，简单任务不被强制拆分', () => {
  assert.equal(subAgentDelegationGuidance({ isSubAgent: true }), '');
  assert.equal(subAgentDelegationGuidance({ mode: 'plan' }), '');
  assert.equal(subAgentDelegationGuidance({ allowedTools: ['read_file'] }), '');
  for (const options of [{}, { allowedTools: [] }, { allowedTools: ['dispatch_subagents'] }]) {
    const guidance = subAgentDelegationGuidance(options);
    for (const term of ['2–3', 'paths', 'depends_on', '集成验证', '简单修改直接完成', '预算']) assert.ok(guidance.includes(term));
  }
});
