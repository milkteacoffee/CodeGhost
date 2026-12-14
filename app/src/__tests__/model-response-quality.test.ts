import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelContentAnomaly, modelQualityCooldown, modelTransportAnomaly, observeModelQuality } from '../api/modelResponseQuality';
import { deepReasoningHint, reasoningCapability } from '../api/modelReasoning';
import { modelCapabilityPresentation } from '../api/modelCapabilityPresentation';

test('只有重复正文被判为异常，引用、代码、工具调用仍属有效内容', () => {
  const sentence = '这是测试用的长句，用来模拟一段反复出现且没有推进当前任务的正文，这里特意加入足够数量的中文字符，并以标准的中文句号结束。';
  assert.equal(modelContentAnomaly(sentence + sentence, 0), 'repetition');
  assert.equal(modelContentAnomaly('> ' + sentence + '\n> ' + sentence, 0), 'progress');
  assert.equal(modelContentAnomaly('```txt\n' + sentence + '\n' + sentence + '\n```', 0), 'progress');
  assert.equal(modelContentAnomaly(sentence + sentence, 1), 'progress');
  assert.equal(modelTransportAnomaly(new Error('STREAM_INVALID_TOOL_CALL: invalid JSON')), 'schema');
  assert.equal(modelTransportAnomaly(new Error('AbortError')), undefined);
});

test('按连接累计，成功清零，熔断到期可再次尝试', () => {
  assert.equal(observeModelQuality('route-a', 'empty', 1), undefined);
  assert.equal(observeModelQuality('route-b', 'empty', 2), undefined);
  assert.equal(observeModelQuality('route-a', 'progress', 3), undefined);
  assert.equal(observeModelQuality('route-a', 'empty', 4), undefined);
  assert.equal(observeModelQuality('route-a', 'empty', 5), 'empty');
  assert.equal(modelQualityCooldown('route-a', 60_004), 'empty');
  assert.equal(modelQualityCooldown('route-a', 60_005), undefined);
  assert.equal(observeModelQuality('timeout-route', 'timeout', 1), undefined);
  assert.equal(observeModelQuality('timeout-route', 'timeout', 2), undefined);
  assert.equal(observeModelQuality('timeout-route', 'timeout', 3), 'timeout');
});

test('快捷、思考和视觉是独立能力，发送提醒检查推理档位', () => {
  const model = 'gemini-2.5-flash';
  const value = modelCapabilityPresentation(model, { vision: true });
  assert.deepEqual([value.flash, value.reasoning, value.vision], [true, true, true]);
  assert.equal(modelCapabilityPresentation(model, { flash: false }).flash, false);
  const capability = reasoningCapability(model, 'openai');
  assert.match(deepReasoningHint('请深度思考后继续', capability, '低') ?? '', /未启用/);
  assert.equal(deepReasoningHint('请深度思考后继续', capability, '高'), undefined);
  assert.equal(deepReasoningHint('普通任务', capability), undefined);
});
