import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelBrand, modelBrandFallback, modelBrandIconSize } from '../components/modelBrand';

test('按真实模型系列识别品牌，兼容版本、命名空间与新模型后缀', () => {
  const cases = {
    'gpt-4o': 'openai', 'gpt-6.1-sol': 'openai', 'codex-auto-review': 'openai',
    'o3': 'openai', 'o4-mini': 'openai', 'openai/gpt-oss-120b': 'openai',
    'openai:gpt-5': 'openai', 'CHATGPT-4O-LATEST': 'openai',
    'claude-3-opus': 'claude', 'anthropic.claude-sonnet-4': 'claude',
    'openrouter/anthropic/claude-opus-4': 'claude',
    'deepseek-chat': 'deepseek', ' DeepSeek-V4.1-Flash ': 'deepseek',
    'glm-4': 'zai', 'glm4-plus': 'zai', 'z-ai/glm-5.4': 'zai', 'chatglm3-6b': 'zai',
    'gemini-2.5-pro': 'gemini', 'google/gemini-3-pro': 'gemini',
    'qwen3.5-plus': 'qwen', 'qwen/qwq-32b': 'qwen', 'alibaba:qwen-max': 'qwen',
    'kimi-k2': 'kimi', 'moonshot-v1-8k': 'kimi', 'minimax-m2': 'minimax', 'abab6.5-chat': 'minimax',
    'grok-4': 'grok', 'meta-llama/llama-3.3-70b': 'meta', 'meta-llama3.1': 'meta',
    'mistral-large-latest': 'mistral', 'codestral-2501': 'mistral', 'mixtral-8x7b': 'mistral',
    'devstral-small': 'mistral', 'ministral-8b': 'mistral',
  };
  for (const [model, expected] of Object.entries(cases)) assert.equal(modelBrand(model), expected, model);
});

test('未知模型不凭协议或模糊包含猜厂商，空值也有稳定回退', () => {
  for (const model of ['', ' ', '/', 'custom-reasoner', 'my-gpt-helper', 'ocean-3', 'notclaude',
    'deepseekish', 'qwenish', 'glmish', 'custom/gptish', 'openai/custom-model', 'gpt-4o/']) {
    assert.equal(modelBrand(model), undefined, model);
  }
  assert.equal(modelBrandFallback('custom-reasoner'), 'C');
  assert.equal(modelBrandFallback('team/my-model'), 'M');
  assert.equal(modelBrandFallback('项目/自定义模型'), '自');
  assert.equal(modelBrandFallback('🤖-local'), '🤖');
  for (const value of ['', ' ', '/', 'team/ ']) assert.equal(modelBrandFallback(value), '?');
});

test('正常尺寸原样保留，非法尺寸和极值不撑坏列表', () => {
  for (const size of [12, 16, 20, 24, 48]) assert.equal(modelBrandIconSize(size), size);
  for (const size of [NaN, Infinity, -Infinity]) assert.equal(modelBrandIconSize(size), 20);
  assert.equal(modelBrandIconSize(0), 12);
  assert.equal(modelBrandIconSize(-100), 12);
  assert.equal(modelBrandIconSize(999999), 48);
});
