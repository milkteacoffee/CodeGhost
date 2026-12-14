import assert from 'node:assert/strict';
import test from 'node:test';
import { requestPromptEnhancement, enhancementMessages } from '../api/promptEnhancementRequest';
import { enhancementSettingsIdentity, promptEnhancementSettings, type PromptEnhancementSettings } from '../api/promptEnhancementSettings';
import type { ChatResult } from '../api/chat';

const settings: PromptEnhancementSettings = { template: '规则：{{prompt}}', model: { providerId: 'fixture', model: 'enhancer' } };
const result = (text = '优化后的目标'): ChatResult => ({ text, thinking: '不渲染到预览', providerId: 'fixture', model: 'enhancer',
  usage: { inputTokens: 20, outputTokens: 10 }, switched: false, toolCalls: [] });

test('增强仅传当前输入与规则，模型选择不继承主任务/文件/工具', async () => {
  let calls = 0, checked = 0;
  const value = await requestPromptEnhancement({ prompt: '  当前需求  ', expected: enhancementSettingsIdentity(settings) }, {
    read: async () => settings, available: async route => { assert.deepEqual(route, settings.model); checked++; },
    complete: async (route, messages, signal) => {
      calls++; assert.deepEqual(route, settings.model); assert.equal(signal.aborted, false);
      assert.equal(messages.length, 2); assert.equal(messages[1].content, '规则：当前需求');
      assert.match(String(messages[0].content), /不执行任务/);
      assert.doesNotMatch(JSON.stringify(messages), /workspacePath|attachments|sessionId|apiKey/);
      return result();
    },
  });
  assert.equal(calls, 1); assert.equal(checked, 1); assert.equal(value.text, '优化后的目标'); assert.deepEqual(value.model, settings.model);
  assert.equal(enhancementMessages('{{prompt}}', settings)[1].content, '规则：{{prompt}}');
});

test('旧配置保留免费本地整理，缺失/非法模型与模板不伪造配置', async () => {
  assert.deepEqual(promptEnhancementSettings({ promptEnhancement: { template: '{{prompt}}', extra: '不投影' } }), { template: '{{prompt}}' });
  for (const model of [null, {}, { providerId: '', model: 'a' }, { providerId: 'bad/path', model: 'a' },
    { providerId: 'p', model: ' ' }, { providerId: 'p', model: ' a' }, { providerId: 'p', model: 'x\n' },
    { providerId: 'p', model: 'a\0b' }, { providerId: 'p', model: 4 },
    { providerId: 'p', model: 'x'.repeat(257) }]) assert.throws(() => promptEnhancementSettings({ promptEnhancement: { template: '{{prompt}}', model } }), /配置无效/);
  assert.deepEqual(promptEnhancementSettings({ promptEnhancement: settings }), settings);
  const local = await requestPromptEnhancement({ prompt: '目标' }, { read: async () => ({ template: '本地：{{prompt}}' }),
    available: async () => { throw Error('不应读取模型'); }, complete: async () => { throw Error('不应联网'); } });
  assert.deepEqual(local, { text: '本地：目标' });
});

test('配置过期、空输入、模型不可用时在调用前失败，原文不被写入', async () => {
  let calls = 0;
  const deps = { read: async () => settings, available: async () => {}, complete: async () => { calls++; return result(); } };
  await assert.rejects(requestPromptEnhancement({ prompt: '需求', expected: 'stale' }, deps), /配置已变化/);
  await assert.rejects(requestPromptEnhancement({ prompt: ' ' }, deps), /先输入/);
  await assert.rejects(requestPromptEnhancement({ prompt: 'x'.repeat(12001) }, deps), /输入较长/);
  await assert.rejects(requestPromptEnhancement({ prompt: '需求' }, { ...deps, available: async () => { throw Error('已停用'); } }), /已停用/);
  assert.equal(calls, 0);
});

test('失败不自动重试或改路由，拒绝空白/超长/工具输出', async () => {
  let calls = 0;
  const deps = { read: async () => settings, available: async () => {}, complete: async () => { calls++; throw Error('synthetic offline'); } };
  await assert.rejects(requestPromptEnhancement({ prompt: '需求' }, deps), /synthetic offline/); assert.equal(calls, 1);
  for (const output of [result('  '), result('a'.repeat(24001)), { ...result(), toolCalls: [{ id: 'x', name: 'exec_command', arguments: {} }] }]) {
    await assert.rejects(requestPromptEnhancement({ prompt: '需求' }, { ...deps, complete: async () => output }), /未返回可用/);
  }
});

test('取消覆盖请求前及流式执行中，迟到模型结果不可采用', async () => {
  const controller = new AbortController(); controller.abort(new Error('已关闭'));
  await assert.rejects(requestPromptEnhancement({ prompt: '需求', signal: controller.signal }, { read: async () => settings }), /已关闭/);
  const running = new AbortController();
  await assert.rejects(requestPromptEnhancement({ prompt: '需求', signal: running.signal }, {
    read: async () => settings, available: async () => {}, complete: async (_route, _messages, signal) => {
      running.abort(new Error('关闭对话框')); assert.equal(signal.aborted, true); return result();
    },
  }), /关闭对话框/);
});

test('增强请求在90秒截止取消，不继续等待或重试', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  const promise = requestPromptEnhancement({ prompt: '需求' }, { read: async () => settings, available: async () => {},
    complete: async (_route, _messages, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }); started();
    }),
  });
  const rejected = assert.rejects(promise, /增强请求超时/); await ready; context.mock.timers.tick(90_001); await rejected;
});
