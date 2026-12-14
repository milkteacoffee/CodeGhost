import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveProviderOverride } from '../api/providerConfig';
import { getReasoningCapability, reasoningOptions } from '../api/modelReasoning';
import { modelRequestLogFields, resolveModelRequestBudget, validModelTokenLimit } from '../api/modelRequestBudget';
import type { PowerLevel } from '../data/types';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });

const target = { providerId: 'oneapi', model: 'deepseek-v4.1-flash' };
const configure = (patch = {}) => saveProviderOverride(target.providerId, {
  protocol: 'openai', modelCapabilities: {}, catalogCapabilities: {}, ...patch,
});

test('普通和未知模型跟随保守默认，不制造思考能力', () => {
  configure();
  for (const model of ['unknown-model', 'qwen3-coder-plus']) {
    assert.deepEqual(resolveModelRequestBudget({ target: { ...target, model }, reasoningLevel: '最高' }),
      { maxOutputTokens: 4096, source: 'default' });
  }
  assert.deepEqual(resolveModelRequestBudget({ target }), { maxOutputTokens: 4096, source: 'default' });
});

test('原生档位决定输出预算，不能关闭的模型不被当成关闭思考', () => {
  configure();
  const levels: Array<[PowerLevel, number]> = [['低', 8192], ['高', 32768], ['最高', 65536]];
  for (const [reasoningLevel, maxOutputTokens] of levels) {
    assert.deepEqual(resolveModelRequestBudget({ target, reasoningLevel }), { maxOutputTokens, source: 'adaptive' });
  }
  for (const model of ['o3', 'kimi-k2-thinking']) {
    assert.equal(resolveModelRequestBudget({ target: { ...target, model } }).maxOutputTokens, 16384);
  }
  assert.equal(resolveModelRequestBudget({ target: { ...target, model: 'gpt-5.2-codex' },
    reasoningLevel: '超高' }).maxOutputTokens, 65536);
});

test('显式请求和模型上限优先，目录被手动声明覆盖', () => {
  configure({ catalogCapabilities: { [target.model]: { maxOutputTokens: 24576 } },
    modelCapabilities: { [target.model]: { maxOutputTokens: 12288 } } });
  assert.deepEqual(resolveModelRequestBudget({ target, reasoningLevel: '最高' }),
    { maxOutputTokens: 12288, source: 'model' });
  assert.deepEqual(resolveModelRequestBudget({ target, maxOutputTokens: 512 }),
    { maxOutputTokens: 512, source: 'request' });
  assert.deepEqual(resolveModelRequestBudget({ target, maxOutputTokens: 1 }),
    { maxOutputTokens: 1, source: 'request' });
  assert.throws(() => resolveModelRequestBudget({ target, maxOutputTokens: 12289 }), /显式上限/);
  configure({ catalogCapabilities: { [target.model]: { maxOutputTokens: 24576 } } });
  assert.equal(resolveModelRequestBudget({ target }).maxOutputTokens, 24576);
});

test('非法预算不能静默回退或绕过费用预约', () => {
  for (const amount of [0, -1, 1.5, NaN, Infinity, 1000001]) {
    configure();
    assert.throws(() => resolveModelRequestBudget({ target, maxOutputTokens: amount }), /MODEL_OUTPUT_BUDGET/);
    configure({ modelCapabilities: { [target.model]: { maxOutputTokens: amount } } });
    assert.throws(() => resolveModelRequestBudget({ target }), /MODEL_OUTPUT_BUDGET/);
    assert.equal(validModelTokenLimit(amount), false);
  }
  assert.equal(validModelTokenLimit(undefined), false);
  assert.equal(validModelTokenLimit('1024'), false);
  assert.equal(validModelTokenLimit(1), true);
  assert.equal(validModelTokenLimit(1000000), true);
  assert.equal(validModelTokenLimit(1023, 1024), false);
});

test('上下文为输出预留同一预算，显式冲突必须报告', () => {
  configure();
  assert.equal(resolveModelRequestBudget({ target, reasoningLevel: '最高', maxContextTokens: 16000 })
    .maxOutputTokens, 4000);
  assert.equal(resolveModelRequestBudget({ target, maxContextTokens: 3 }).maxOutputTokens, 1);
  assert.equal(resolveModelRequestBudget({ target, maxContextTokens: NaN }).maxOutputTokens, 4096);
  assert.throws(() => resolveModelRequestBudget({ target, maxContextTokens: 4096, maxOutputTokens: 4096 }), /占满/);
  configure({ modelCapabilities: { [target.model]: { maxOutputTokens: 8192 } } });
  assert.throws(() => resolveModelRequestBudget({ target, maxContextTokens: 4096 }), /占满/);
});

test('Claude预算自动扩展，显式思考预算仍小于输出上限', () => {
  const claude = { ...target, model: 'claude-sonnet-4-5' };
  configure({ protocol: 'anthropic' });
  assert.equal(resolveModelRequestBudget({ target: claude, reasoningLevel: '高' }).maxOutputTokens, 16384);
  assert.deepEqual(reasoningOptions(getReasoningCapability(claude), 'anthropic', '高', 16384),
    { thinking: { type: 'enabled', budget_tokens: 8192 } });
  assert.deepEqual(reasoningOptions(getReasoningCapability(claude), 'anthropic', '高', 131072),
    { thinking: { type: 'enabled', budget_tokens: 32768 } });
  configure({ protocol: 'anthropic', modelCapabilities: {
    [claude.model]: { thinkingBudgetTokens: 12000, maxOutputTokens: 16384 },
  } });
  const custom = reasoningOptions(getReasoningCapability(claude), 'anthropic', '高', 16384);
  const limited = reasoningOptions(getReasoningCapability(claude), 'anthropic', '高', 1500);
  assert.equal((custom.thinking as { budget_tokens: number }).budget_tokens, 12000);
  assert.equal((limited.thinking as { budget_tokens: number }).budget_tokens, 1499);
  assert.throws(() => resolveModelRequestBudget({ target: claude, reasoningLevel: '高', maxOutputTokens: 1024 }),
    /至少需要1025/);
  assert.throws(() => resolveModelRequestBudget({ target: claude, reasoningLevel: '高', maxContextTokens: 4096 }),
    /占满|至少需要1025/);
  assert.throws(() => resolveModelRequestBudget({ target: claude, reasoningLevel: '高', maxOutputTokens: 1 }),
    /至少需要1025/);
  assert.equal(resolveModelRequestBudget({ target: claude, reasoningLevel: '高', maxOutputTokens: 1, probe: true })
    .maxOutputTokens, 1);
  assert.equal(resolveModelRequestBudget({ target: claude, maxOutputTokens: 512 }).maxOutputTokens, 512);
});

test('无效思考预算不能静默忽略', () => {
  for (const thinkingBudgetTokens of [0, 1023, NaN, Infinity, 1.5, 1000001]) {
    configure({ modelCapabilities: { [target.model]: { thinkingBudgetTokens } } });
    assert.throws(() => resolveModelRequestBudget({ target }), /思考预算无效/);
  }
});

test('原生参数诊断只返回标量，不返回模型正文或思考密文', () => {
  configure();
  assert.deepEqual(modelRequestLogFields({ target, reasoningLevel: '最高', maxOutputTokens: 65536 }),
    { maxOutputTokens: 65536, thinkingBudgetTokens: undefined, reasoningEffort: 'max', reasoningEnabled: true });
  assert.equal(modelRequestLogFields({ target, maxOutputTokens: 4096 }).reasoningEnabled, false);
  configure({ protocol: 'responses' });
  assert.equal(modelRequestLogFields({ target, reasoningLevel: '高', maxOutputTokens: 32768 }).reasoningEffort, 'high');
  configure({ protocol: 'anthropic' });
  const opus = { ...target, model: 'claude-opus-4-6' };
  assert.equal(modelRequestLogFields({ target: opus, reasoningLevel: '最高', maxOutputTokens: 65536 }).reasoningEffort,
    'max');
  for (const [model, enabled] of [['qwen3.7-plus', true], ['kimi-k2-thinking', true], ['unknown-model', undefined]] as const) {
    configure();
    assert.equal(modelRequestLogFields({ target: { ...target, model }, reasoningLevel: '高',
      maxOutputTokens: 16384 }).reasoningEnabled, enabled);
  }
});
