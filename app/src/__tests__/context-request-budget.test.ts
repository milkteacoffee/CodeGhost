import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateTextTokens } from '../api/textTokenEstimate';
import { contextUsageTotal, measureContextUsage, sessionContextUsage, validContextUsage, withReportedContextUsage } from '../api/contextUsage';
import { calibratedContextRatio, contextCalibrationRatio, rememberContextCalibration, type ContextTarget } from '../api/contextCalibration';
import { assertRequestContextFits, contextMessageWindowLimit, measureRequestContext } from '../api/contextRequestBudget';
import { estimateConversationTokens, prepareContextWindow } from '../api/agentContextWindow';
import { streamChatDetailed, type ChatMessage } from '../api/chat';
import { saveModelRoutingConfig, saveProviderOverride } from '../api/providerConfig';
import type { ToolDefinition } from '../api/toolSchemas';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });
const target: ContextTarget = { providerId: 'oneapi', model: 'fixture-context', protocol: 'openai', endpoint: 'https://fixture.invalid/v1' };
const tool: ToolDefinition = { name: 'read_file', description: '读取本地项目文件', inputSchema: { type: 'object' } };

test('中文、混合文字和工具正文使用同一计量，ASCII 保留原口径', () => {
  assert.equal(estimateTextTokens(''), 0);
  assert.equal(estimateTextTokens('a'.repeat(400)), 100);
  assert.equal(estimateTextTokens('中文'.repeat(200)), 400);
  assert.equal(estimateTextTokens('中文abcd'), 3);
  assert.equal(estimateTextTokens('😀'), 2);
  const messages: ChatMessage[] = [{ role: 'system', content: '系统规则' }, { role: 'user', content: '开始任务' },
    { role: 'assistant', content: '', toolExchange: [{ call: { id: 'c1', name: 'read_file', arguments: { path: '项目.md' } },
      content: '源码内容'.repeat(2000), isError: false }] }];
  assert.equal(estimateConversationTokens(messages), measureContextUsage(messages, []).estimatedTotal);
  assert.ok(estimateConversationTokens(messages) > 8000);
});

test('645.93K 本地估算按 884168 供应商输入校准，跨轮、输出和压缩后保持有效', () => {
  const messages: ChatMessage[] = [{ role: 'user', content: 'x'.repeat((645930 - 4) * 4) }];
  const measured = measureContextUsage(messages, [], target);
  assert.equal(measured.estimatedTotal, 645930);
  const usage = withReportedContextUsage(measured, 884168);
  assert.ok(contextCalibrationRatio(usage) > 1.36);
  const session = { messages: [{ t: 'user' as const, text: messages[0].content as string }] };
  const retained = sessionContextUsage(JSON.parse(JSON.stringify(usage)), session)!;
  assert.ok(contextUsageTotal(retained) >= 884168 && contextUsageTotal(retained) <= 884169);
  session.messages.push({ t: 'user', text: '新增内容'.repeat(1000) });
  assert.ok(contextUsageTotal(sessionContextUsage(usage, session)!) > 884168);
  const compressed = sessionContextUsage(usage, { messages: [{ t: 'user', text: '压缩后摘要' }] })!;
  assert.ok(contextUsageTotal(compressed) < 100);
  const live = sessionContextUsage({ ...usage, observedAt: 100 }, session,
    { active: true, startedAt: new Date(100).toISOString(), streamText: '本轮回复' })!;
  assert.ok(contextUsageTotal(live) > 884168);
  assert.equal(usage.reportedTotal, 884168);
});

test('用量校准隔离会话、端点、协议、模型，估算及缓存读数不伪造真实输入', () => {
  const measured = measureContextUsage([{ role: 'user', content: 'abcd'.repeat(100) }], [], target);
  const usage = withReportedContextUsage(measured, measured.estimatedTotal * 2);
  rememberContextCalibration('calibrated-session', usage);
  assert.equal(calibratedContextRatio('calibrated-session', target), 2);
  assert.equal(calibratedContextRatio(undefined, target), 1);
  assert.equal(calibratedContextRatio('other-session', target), 1);
  for (const changed of [{ ...target, endpoint: 'https://other.invalid' }, { ...target, model: 'other' },
    { ...target, protocol: 'responses' as const }, { ...target, providerId: 'other' }]) {
    assert.equal(calibratedContextRatio('calibrated-session', changed), 1);
  }
  assert.equal(withReportedContextUsage(measured, 999999, true), measured);
  assert.equal(contextCalibrationRatio({ ...measured, calibration: NaN }), 1);
  assert.equal(contextCalibrationRatio(undefined), 1);
  assert.equal(contextCalibrationRatio(withReportedContextUsage(measured, 1)), 1);
  const request = measureRequestContext([{ role: 'user', content: 'abcd'.repeat(100) }], [], target, 'calibrated-session');
  assert.equal(contextUsageTotal(request), measured.estimatedTotal * 2);
  assert.equal(validContextUsage({ ...measured, target: null } as unknown as typeof measured), false);
  assert.equal(validContextUsage({ ...measured, calibration: Infinity }), false);
  rememberContextCalibration(undefined, usage);
  rememberContextCalibration('no-target', measureContextUsage([], []));
  for (let index = 0; index < 129; index++) rememberContextCalibration('eviction-' + index, usage);
  assert.equal(calibratedContextRatio('eviction-0', target), 1);
  assert.equal(calibratedContextRatio('eviction-128', target), 2);
});

test('Responses 原生回放按实际输出正文和调用参数计量，不用可见摘要代替请求', () => {
  const nativeTarget = { ...target, protocol: 'responses' as const };
  const message: ChatMessage = { role: 'assistant', content: '界面短摘要', toolExchange: [{
    call: { id: 'native-call', name: 'read_file', arguments: {} }, content: '读取结果', isError: false,
  }], reasoningReplay: { ...nativeTarget, output: [
    { type: 'reasoning', summary: [{ type: 'summary_text', text: '中文思考'.repeat(100) }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '实际原生正文'.repeat(1000) }] },
    { type: 'function_call', call_id: 'native-call', name: 'read_file', arguments: JSON.stringify({ path: '实际参数'.repeat(100) }) },
  ] } };
  const measured = measureContextUsage([message], [], nativeTarget);
  assert.ok(measured.categories.messages > 6000);
  assert.ok(measured.categories.systemTools > 400);
  assert.ok(measured.categories.other > 400);
  assert.equal(estimateConversationTokens([message]), measured.estimatedTotal);
  const other = measureContextUsage([message], [], { ...nativeTarget, model: 'other' });
  assert.ok(other.estimatedTotal < 100);
});

test('工具定义和回复预留都占窗口，裁剪与完整请求预检使用相同校准', () => {
  const messages: ChatMessage[] = [{ role: 'system', content: '系统规则' },
    ...Array.from({ length: 30 }, (_, i): ChatMessage => ({ role: i % 2 ? 'assistant' : 'user', content: '中文上下文'.repeat(100) }))];
  const tools = [{ ...tool, description: '工具模式'.repeat(200) }];
  const extra = measureContextUsage([], tools, target).estimatedTotal;
  const limit = contextMessageWindowLimit(10000, 2000, extra, 2);
  const windowed = prepareContextWindow(messages, limit, new Set(), { responseTokenReserve: 2000 });
  assert.ok(windowed.compaction);
  const usage = { ...measureContextUsage(windowed.messages, tools, target), calibration: 2 };
  assert.doesNotThrow(() => assertRequestContextFits(usage, 10000, 2000));
  assert.doesNotThrow(() => assertRequestContextFits(usage, contextUsageTotal(usage) + 2000, 2000));
  assert.throws(() => assertRequestContextFits(usage, contextUsageTotal(usage) + 1999, 2000), /CONTEXT_INPUT_BUDGET/);
  assert.doesNotThrow(() => assertRequestContextFits(usage, undefined, 2000));
  assert.doesNotThrow(() => assertRequestContextFits(usage, NaN, 2000));
});

test('真实发送入口先检查完整请求，超限不发送、不预约回调、不重试换模型', async () => {
  saveProviderOverride('oneapi', { enabled: true, baseUrl: target.endpoint, protocol: 'openai', models: [target.model] });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['oneapi'], modelOrder: {} });
  const originalFetch = globalThis.fetch;
  let sent = 0;
  let requested = 0;
  let snapshot: import('../api/contextUsage').ContextUsage | undefined;
  globalThis.fetch = async () => { sent++; throw new Error('不得发送'); };
  const messages: ChatMessage[] = [{ role: 'user', content: '实际中文输入'.repeat(2000) }];
  try {
    await assert.rejects(streamChatDetailed('oneapi', target.model, messages, () => undefined, undefined, [tool],
      'fixture-key', undefined, undefined, { maxContextTokens: 10000, maxOutputTokens: 1000,
        onRequest: () => { requested++; }, onContextUsage: usage => { snapshot = usage; } }), /CONTEXT_INPUT_BUDGET.*未发送/);
    assert.equal(sent, 0);
    assert.equal(requested, 0);
    assert.ok(snapshot!.estimatedTotal > 10000);
    assert.equal(messages[0].content, '实际中文输入'.repeat(2000));
  } finally { globalThis.fetch = originalFetch; }
});

test('供应商真实输入及缓存量回传后校准下一次预检，不把命中缓存从窗口扣除', async () => {
  saveProviderOverride('oneapi', { enabled: true, baseUrl: target.endpoint, protocol: 'openai', models: [target.model] });
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['oneapi'], modelOrder: {} });
  const originalFetch = globalThis.fetch;
  let sent = 0;
  let observed: import('../api/contextUsage').ContextUsage | undefined;
  globalThis.fetch = async () => {
    sent++;
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 884168, completion_tokens: 139, prompt_tokens_details: { cached_tokens: 877450 } } })
      + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const messages: ChatMessage[] = [{ role: 'user', content: 'x'.repeat((645930 - 4) * 4) }];
  const options = { logSessionId: 'actual-response-calibration', maxContextTokens: 1000000, maxOutputTokens: 65536,
    localeEnhancement: { profile: 'off' as const, autoByProvider: true, glossaryOverrides: {}, stacks: [] },
    onContextUsage: (usage: import('../api/contextUsage').ContextUsage) => { observed = usage; } };
  try {
    const result = await streamChatDetailed('oneapi', target.model, messages, () => undefined, undefined, [],
      'fixture-key', undefined, undefined, options);
    assert.equal(result.usage.inputTokens, 884168);
    assert.equal(result.usage.cacheReadTokens, 877450);
    assert.equal(observed!.reportedTotal, 884168);
    assert.ok(contextCalibrationRatio(observed) > 1.36);
    await assert.rejects(streamChatDetailed('oneapi', target.model, messages, () => undefined, undefined, [],
      'fixture-key', undefined, undefined, { ...options, maxContextTokens: 900000 }), /CONTEXT_INPUT_BUDGET/);
    assert.equal(sent, 1);
    assert.ok(contextUsageTotal(observed!) >= 884168);
  } finally { globalThis.fetch = originalFetch; }
});
