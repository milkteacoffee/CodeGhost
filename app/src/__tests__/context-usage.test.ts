import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureContextUsage, notifyContextUsage, sessionContextUsage, validContextUsage, withReportedContextUsage } from '../api/contextUsage';
import type { ChatMessage } from '../api/chat';
import type { ToolDefinition } from '../api/toolSchemas';
import { estimateTextTokens } from '../api/textTokenEstimate';

const tool: ToolDefinition = { name: 'read_file', description: '合成文件读取', inputSchema: { type: 'object', properties: {} } };
test('按实际消息、系统提示、工具定义与调用结果分类，不按总量捏造比例', () => {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'abcdefgh' }, { role: 'user', content: '123456789012' },
    { role: 'assistant', content: 'abcd', toolExchange: ['read_file', 'read_skill', 'read_skill_resource', 'mcp_call_tool'].map((name, index) => ({
      call: { id: String(index), name, arguments: { path: 'synthetic' } }, content: '工具结果'.repeat(10), isError: false,
    })) },
  ];
  const usage = measureContextUsage(messages, [tool, { ...tool, name: 'mcp_read_resource' }]);
  assert.equal(usage.categories.messages, 4); assert.equal(usage.categories.systemPrompt, 2);
  assert.equal(usage.categories.other, 28);
  assert.ok(usage.categories.systemTools > 0 && usage.categories.skills > 0 && usage.categories.mcpTools > 0);
  assert.equal(Object.values(usage.categories).reduce((sum, value) => sum + value, 0), usage.estimatedTotal);
  assert.ok(validContextUsage(usage)); assert.equal(usage.reportedTotal, undefined);
  assert.equal(usage.containsMedia, false);
  const changed = measureContextUsage([...messages, { role: 'user', contextCategory: 'systemTools', content: '1234' }], [tool]);
  assert.equal(changed.categories.messages, usage.categories.messages);
  assert.equal(changed.categories.skills, usage.categories.skills);
});
test('空集、媒体与分段内容不把base64当文本，缺失分类不假造', () => {
  assert.deepEqual(measureContextUsage([], []).categories, { messages: 0, systemTools: 0, skills: 0, systemPrompt: 0, mcpTools: 0, other: 0 });
  const result = measureContextUsage([{ role: 'user', content: [{ type: 'text', text: '1234' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } }] }], []);
  assert.equal(result.categories.messages, 1025); assert.equal(result.containsMedia, true);
  assert.equal(result.estimatedTotal, 1029);
});
test('供应商总量独立保存，未知、非法、估算总量不覆盖分类', () => {
  const usage = measureContextUsage([{ role: 'user', content: '1234' }], []);
  const reported = withReportedContextUsage(usage, 999);
  assert.equal(reported.reportedTotal, 999); assert.equal(reported.categories, usage.categories);
  assert.equal(withReportedContextUsage(usage, 0).reportedTotal, 0);
  for (const count of [undefined, NaN, -1, 1.2, Infinity]) assert.equal(withReportedContextUsage(usage, count), usage);
  assert.equal(withReportedContextUsage(usage, 999, true), usage);
  assert.equal(validContextUsage(undefined), false);
  assert.equal(validContextUsage({ ...usage, estimatedTotal: -1 }), false);
  assert.equal(validContextUsage({ ...usage, reportedTotal: -1 }), false);
  assert.equal(validContextUsage({ ...usage, categories: { ...usage.categories, skills: NaN } }), false);
});
test('统计观察者报错不会影响模型请求或引起付费重试', () => {
  const usage = measureContextUsage([], []);
  assert.doesNotThrow(() => notifyContextUsage(() => { throw new Error('合成UI保存失败'); }, usage));
  assert.doesNotThrow(() => notifyContextUsage(undefined, usage));
});
test('只统计实际目标协议可重放的思考内容，不含内部路由标记', () => {
  const messages: ChatMessage[] = [{ role: 'assistant', content: '', reasoningReplay: { providerId: 'fixture', model: 'model', protocol: 'openai', content: '12345678' } }];
  const matching = measureContextUsage(messages, [], { providerId: 'fixture', model: 'model', protocol: 'openai' });
  assert.ok(matching.categories.other > 4);
  assert.equal(measureContextUsage(messages, [], { providerId: 'other', model: 'model', protocol: 'openai' }).categories.other, 4);
  assert.equal(measureContextUsage(messages, [], { providerId: 'fixture', model: 'model', protocol: 'responses' }).categories.other, 4);
  assert.ok(measureContextUsage(messages, []).categories.other > 4);
});

test('运行中包含本轮最新工具上下文与流式输出，不用本轮输入账单覆盖累计', () => {
  const startedAt = Date.now();
  const session = { messages: [{ t: 'user' as const, text: '读取项目' }] };
  const usage = { ...measureContextUsage([{ role: 'user', content: '读取项目' },
    { role: 'assistant', content: '正在读取', toolExchange: [{ call: { id: 'live', name: 'read_file', arguments: {} }, content: 'PROJECT_ANCHOR'.repeat(2000), isError: false }] }], [tool]),
    observedAt: startedAt, reportedTotal: 1 };
  const runtime = { active: true, startedAt: new Date(startedAt).toISOString(), streamText: '继续分析项目' };
  const before = structuredClone(usage);
  const live = sessionContextUsage(usage, session, runtime)!;
  assert.equal(live.categories.systemTools, usage.categories.systemTools);
  assert.equal(live.categories.messages, usage.categories.messages + estimateTextTokens(runtime.streamText) + 4);
  assert.equal(live.estimatedTotal, Object.values(live.categories).reduce((sum, count) => sum + count, 0));
  assert.equal(live.reportedTotal, undefined);
  assert.deepEqual(usage, before);
  assert.equal(sessionContextUsage(usage, session, { ...runtime, streamText: '' })!.estimatedTotal, usage.estimatedTotal);
  assert.equal(sessionContextUsage(usage, session, { ...runtime, streamText: undefined })!.estimatedTotal, usage.estimatedTotal);
  const saved = sessionContextUsage(usage, session)!;
  for (const state of [{ ...runtime, active: false }, { ...runtime, startedAt: undefined }, { ...runtime, startedAt: 'invalid' },
    { ...runtime, startedAt: new Date(startedAt + 1).toISOString() }]) assert.deepEqual(sessionContextUsage(usage, session, state), saved);
  for (const observedAt of [undefined, NaN, Infinity, -1, 1.2])
    assert.deepEqual(sessionContextUsage({ ...usage, observedAt }, session, runtime), sessionContextUsage({ ...usage, observedAt }, session));
  assert.equal(sessionContextUsage(undefined, { messages: [] }, runtime), undefined);
  const invalid = { ...usage, estimatedTotal: -1 };
  assert.deepEqual(sessionContextUsage(invalid, session, runtime), sessionContextUsage(invalid, session));
});
