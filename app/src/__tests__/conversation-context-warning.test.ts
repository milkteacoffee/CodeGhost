import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureTurnContext, validContextMessages } from '../api/sessionContextReplay';
import { sessionHistory } from '../api/sessionHistory';
import { measureContextUsage, sessionContextUsage, withReportedContextUsage } from '../api/contextUsage';
import { messageMemoryRecords } from '../api/sessionMemory';
import { prepareContextWindow, estimateConversationTokens } from '../api/agentContextWindow';
import { prepareSessionTurn } from '../api/sessionTurn';
import { projectTaskCompletion } from '../api/taskOutcome';
import { taskResultPresentation } from '../api/taskResultPresentation';
import { parseStartupSessions } from '../api/sessionStartup';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { isVerificationCommand } from '../api/agentCommandPolicy';
import { recoverInterruptedSession } from '../api/sessionRecovery';
import { prepareSessionCompaction } from '../api/sessionCompaction';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import type { ChatMessage } from '../api/chat';
import type { Message, Session } from '../data/types';

const exchange = (text: string): ChatMessage => ({ role: 'assistant', content: '已读取文件', toolExchange: [{
  call: { id: 'fixture-read', name: 'read_file', arguments: { path: 'src/example.ts' } }, content: text, isError: false,
}] });
const fixture = (messages: Message[]): Session => ({ id: 'context-fixture', title: '合成会话', time: '', model: 'fixture',
  status: 'done', badge: ['done', '已完成'], meta: '', chips: [], files: [], messages });

test('跨轮回放只保存本轮助手和工具，不重复上一轮或注入系统指令', () => {
  const original: ChatMessage[] = [{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: '问题' }];
  const tool = exchange('FILE_ANCHOR');
  const input = [...original, tool, { role: 'system' as const, content: '不可回放' }];
  const replay = captureTurnContext(input, new Set(original), '最终回复');
  assert.ok(validContextMessages(replay)); assert.equal(replay.length, 2);
  assert.equal(replay[0].toolExchange?.[0].content, 'FILE_ANCHOR');
  assert.equal(replay.filter(message => message.content === '最终回复').length, 1);
  tool.toolExchange![0].content = 'changed';
  assert.equal(replay[0].toolExchange?.[0].content, 'FILE_ANCHOR');
  assert.equal(captureTurnContext(original, new Set(original), ''), undefined);
  assert.equal(captureTurnContext([{ role: 'assistant', content: '唯一回复' }], new Set(), '唯一回复')?.length, 1);
  const native: ChatMessage = { role: 'assistant', content: '最终回复', reasoningReplay: { providerId: 'fixture', model: 'fixture', protocol: 'openai', content: 'native-state' } };
  assert.deepEqual(captureTurnContext([], new Set(), '最终回复', native)?.[0].reasoningReplay, native.reasoningReplay);
  assert.equal(captureTurnContext([], new Set(), '最终回复', exchange('tool'))?.[0].reasoningReplay, undefined);
  for (const value of [null, [], [{ role: 'system', content: 'bad' }], [{ role: 'user', content: 'bad' }],
    [{ role: 'assistant', content: 1 }], [{ role: 'assistant', content: '', toolExchange: [{}] }]]) assert.equal(validContextMessages(value), false);
  assert.ok(validContextMessages([{ role: 'user', content: 'legacy tool result', contextCategory: 'systemTools' }]));
});

test('新一轮及重开继续携带历史工具，不按最后一次请求或计费总和覆盖', () => {
  const first: Message[] = [{ t: 'user', text: '读取项目' }, { t: 'text', text: '完成', contextMessages: [exchange('FILE_ANCHOR'.repeat(100)), { role: 'assistant', content: '完成' }] }];
  const overhead = measureContextUsage([{ role: 'system', content: '系统规则'.repeat(100) }], [{ name: 'read_file', description: '读取', inputSchema: { type: 'object' } }]);
  const firstUsage = sessionContextUsage(withReportedContextUsage(overhead, 999999), fixture(first))!;
  const messages: Message[] = [...first, { t: 'user', text: '继续检查' }, { t: 'text', text: '第二轮回复'.repeat(20) }];
  const nextUsage = sessionContextUsage(withReportedContextUsage(overhead, 5), fixture(messages))!;
  assert.ok(nextUsage.estimatedTotal > firstUsage.estimatedTotal);
  assert.equal(nextUsage.reportedTotal, undefined);
  assert.ok(nextUsage.categories.systemTools > overhead.categories.systemTools);
  assert.equal(nextUsage.categories.systemPrompt, overhead.categories.systemPrompt);
  assert.match(JSON.stringify(sessionHistory(messages)), /FILE_ANCHOR/);
  const restored = parseStartupSessions(serializeSessionStorage({ work: [fixture(messages)] }))!.work[0];
  assert.deepEqual(sessionContextUsage(overhead, restored), nextUsage);
  assert.equal(sessionHistory(restored.messages).filter(message => message.content === '完成').length, 1);
  assert.equal(sessionContextUsage(undefined, fixture([])), undefined);
  assert.equal(sessionContextUsage(overhead, fixture([])), overhead);
  assert.equal(sessionContextUsage(undefined, fixture(messages))?.source, 'saved-history');
  assert.equal(sessionContextUsage({ ...overhead, overhead: { ...overhead.categories, other: -1 } }, fixture(messages))?.source, 'saved-history');
  assert.match(messageMemoryRecords(first[1]).join(''), /FILE_ANCHOR/);
  assert.throws(() => parseStartupSessions(JSON.stringify({ work: [{ ...fixture(messages), messages: [{ t: 'text', contextMessages: [{ role: 'system', content: 'bad' }] }] }] })));
});

test('可用输入预算不足时，自动整理可恢复且只缩小模型历史', async () => {

  const messages: Message[] = [1, 2, 3].flatMap(index => [{ t: 'user' as const, text: '历史问题' + index },
    { t: 'text' as const, text: '回复' + index, contextMessages: index === 3 ? undefined : [exchange('LARGE_FILE_ANCHOR'.repeat(4000)), { role: 'assistant', content: '回复' + index }] }]);
  const session = { ...fixture(messages), turnCount: 3 };
  const patches: Partial<Session>[] = [];
  const notices: string[] = [];
  const prepared = await prepareSessionTurn({ text: '继续' }, { session, providerId: 'fixture', model: 'fixture', maxContextTokens: 10000 }, {
    persist: patch => { patches.push(patch); }, notify: text => { notices.push(text); },
    compact: async (_previous, records) => { assert.match(records.join(''), /LARGE_FILE_ANCHOR/); return { text: '保留文件锚点及目标', degraded: false }; },
  });
  assert.equal(prepared.folded?.count, messages.length); assert.equal(prepared.folded?.degraded, false);
  assert.equal(prepared.messages, messages);
  assert.ok((prepared.memory?.beforeTokens ?? 0) > 10000);
  assert.equal(prepared.history.length, 0);
  assert.equal(prepared.memory?.windowReset, true);
  assert.equal(prepared.turnCount, 4); assert.ok(notices.some(text => text.includes('原始消息仍可查看')));
  assert.ok(sessionContextUsage(undefined, { messages: prepared.messages, memory: prepared.memory })!.estimatedTotal < 10000);
  assert.equal(patches.at(-1)?.memory?.beforeTokens, prepared.memory?.beforeTokens);
  assert.match(prepared.memoryMessage?.content as string, /保留文件锚点/);
});

test('37轮约225K/1M及长轮次都不提前整理，也不沿用过期的请求开销', async () => {
  const messages: Message[] = Array.from({ length: 37 }, (_, index) => [
    { t: 'user' as const, text: '任务' + index },
    { t: 'text' as const, text: 'PERSIST_ANCHOR_' + index + 'a'.repeat(24_370) },
  ]).flat();
  const usage = { ...measureContextUsage([{ role: 'system', content: 'x'.repeat(3_500_000) }], []), reportedTotal: 999_999 };
  for (const turnCount of [37, 201, 1000]) {
    const prepared = await prepareSessionTurn({ text: '继续上次任务' },
      { session: { ...fixture(messages), turnCount, contextUsage: usage }, providerId: 'fixture', model: 'fixture', maxContextTokens: 1_000_000 },
      { persist: patch => assert.equal(patch.messages, undefined), compact: async () => assert.fail('未触达输入预算') });
    assert.equal(prepared.memory, undefined);
    assert.equal(prepared.history.length, 74);
    assert.match(String(prepared.history[1].content), /^PERSIST_ANCHOR_0/);
    const tokens = estimateConversationTokens(prepared.history);
    assert.ok(tokens > 225_000 && tokens < 227_000, String(tokens));
  }
});

test('导入导出保留累计工具、压缩记录和指令警告，拒绝非法工具回放', () => {
  const session = { ...fixture([{ t: 'text', text: '完成', contextMessages: [exchange('PORTABLE_FILE_ANCHOR')], commandWarnings: 1 }]), turnCount: 3,
    memory: { text: '已压缩记忆', turnAt: 2, updatedAt: '2026-11-09T00:00:00Z', beforeTokens: 12000 } };
  const imported = parsePortableSession(sessionToPortableJson(session));
  assert.equal(imported.memory?.beforeTokens, 12000); assert.equal(imported.messages[0].commandWarnings, 1);
  assert.match(JSON.stringify(imported.messages[0].contextMessages), /PORTABLE_FILE_ANCHOR/);
  const invalid = JSON.parse(sessionToPortableJson(session));
  invalid.session.messages[0].contextMessages = [{ role: 'system', content: 'bad' }];
  assert.throws(() => parsePortableSession(JSON.stringify(invalid)), /上下文格式无效/);
});

test('完整原文与覆盖边界可迁移，失配不回放过期摘要', async () => {
  const messages: Message[] = [
    { id: 'old-user', t: 'user', text: '旧原文' }, { id: 'thinking', t: 'thinking', text: '仅UI思考' },
    { id: 'new-user', t: 'user', text: '最新原文' }, { id: 'new-reply', t: 'text', text: '最新回复' },
  ];
  const memory = { text: '有效摘要', turnAt: 2, updatedAt: '2026-11-11T00:00:00Z', coveredMessages: 2,
    throughMessageId: 'thinking', inputBudget: 7500, beforeTokens: 9000 };
  const session = { ...fixture(messages), turnCount: 2, memory };
  const portable = JSON.parse(sessionToPortableJson(session));
  const restored = parsePortableSession(JSON.stringify(portable));
  assert.equal(restored.memory?.coveredMessages, 1);
  assert.equal(restored.memory?.throughMessageId, 'old-user');
  assert.equal(restored.memory?.inputBudget, 7500);
  assert.equal(restored.messages[0].text, '旧原文');
  assert.deepEqual(sessionHistory(restored.messages, restored.memory), sessionHistory(messages.slice(2)));
  for (const coverage of [0, 4, 1.25]) {
    portable.session.memory.coveredMessages = coverage;
    assert.throws(() => parsePortableSession(JSON.stringify(portable)), /非负安全整数|覆盖位置/);
  }
  portable.session.memory.coveredMessages = 1;
  portable.session.memory.throughMessageId = 'unknown';
  assert.throws(() => parsePortableSession(JSON.stringify(portable)), /覆盖位置/);
  const stale = { ...session, memory: { ...memory, throughMessageId: 'stale' } };
  const prepared = await prepareSessionTurn({ text: '继续' }, { session: stale, providerId: 'fixture', model: 'fixture' }, { persist() {} });
  assert.deepEqual(prepared.history, sessionHistory(messages));
  assert.equal(prepared.memoryMessage, undefined);
  assert.equal(parsePortableSession(sessionToPortableJson(stale)).memory, undefined);
});

test('空输入与无可摘要记录时不写空摘要', () => {
  const system: ChatMessage = { role: 'system', content: '测试系统指令' };
  assert.deepEqual(prepareContextWindow([system], 10000).messages, [system]);
  const messages: Message[] = [{ t: 'user', text: '可摘要旧历史' }, { t: 'user', text: '保留最近历史' }];
  assert.equal(prepareSessionCompaction({ messages, turnCount: 10, historyTokens: 8000, inputBudget: 7500, pendingTokens: 20 }, () => []).status, 'unchanged');
});

test('单轮工具结果过大时只裁剪请求，不改问答和工具原文', () => {
  const messages: Message[] = [{ t: 'user', text: '读取项目后回答' },
    { t: 'text', text: '已完成读取', contextMessages: [exchange('RECENT_LARGE_FILE'.repeat(6000)),
      { role: 'assistant', content: '已完成读取' }] }];
  const input = { messages, turnCount: 2, historyTokens: 30000, inputBudget: 7500, pendingTokens: 10 };
  const compacted = prepareSessionCompaction(input);
  assert.equal(compacted.status, 'unchanged');
  assert.equal(compacted.messages, messages);
  const history = sessionHistory(messages);
  const prompt: ChatMessage = { role: 'user', content: '本轮继续' };
  const window = prepareContextWindow([...history, prompt], 10000);
  assert.equal(window.messages.at(-1), prompt);
  assert.ok(estimateConversationTokens(window.messages) <= 7500);
  assert.match(JSON.stringify(window.dropped), /RECENT_LARGE_FILE/);
  assert.match(JSON.stringify(messages[1].contextMessages), /RECENT_LARGE_FILE/);
  const largeText: Message[] = [{ t: 'user', text: '旧问题' }, { t: 'text', text: '超大旧答案'.repeat(15000) }];
  assert.equal(prepareSessionCompaction({ ...input, messages: largeText }).messages, largeText);
});

test('指令失败亮黄灯，验证事实保留为警告，编辑与模型错误仍标红', () => {
  assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'git', args: ['rev-parse', 'HEAD'], verification: true } }), false);
  assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'git', args: ['diff', '--stat'], verification: true } }), false);
  for (const flag of ['--check', '--exit-code']) assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'git', args: ['diff', flag], verification: true } }), true);
  assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'python-embed/python.exe', args: ['--version'], verification: true } }), false);
  assert.equal(isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'npm.cmd', args: ['run', 'test:unit'] } }), true);
  for (const patch of [{ stalled: true }, { budgetExhausted: true, commandIncomplete: true }, { commandExecutionPending: true }]) {
    const result = projectTaskCompletion({ rejectedCalls: 0, ...patch }, 3);
    assert.equal(result.status, 'pending'); assert.notEqual(result.badge[0], 'err');
  }
  const completed = projectTaskCompletion({ rejectedCalls: 0, commandWarnings: 2 }, 3);
  assert.equal(completed.status, 'done'); assert.deepEqual(completed.badge, ['warning', '执行结束 · 指令警告']);
  for (const patch of [{ editIncomplete: true }, { summaryFailure: 'provider error' }])
    assert.equal(projectTaskCompletion({ rejectedCalls: 0, commandWarnings: 3, ...patch }, 3).status, 'err');
  const warning = taskResultPresentation({ t: 'text', taskInterruption: 'command-failed', artifacts: [{ id: 'cmd', kind: 'command', title: 'git status', status: 'failed' }] });
  assert.equal(warning.severity, 'warning'); assert.match(warning.warning, /指令执行失败/); assert.equal(warning.followup, undefined);
  assert.equal(taskResultPresentation({ t: 'text', verification: { status: 'failed' } }).severity, 'warning');
  assert.equal(taskResultPresentation({ t: 'text', taskInterruption: 'edit-failed' }).severity, 'error');
  assert.equal(taskResultPresentation({ t: 'text', taskInterruption: 'summary-failed' }).severity, 'error');
  const recoveredWarning = taskResultPresentation({ t: 'text', commandWarnings: 1 });
  assert.match(recoveredWarning.warning, /执行结束.*存在指令执行失败/);
  assert.doesNotMatch(recoveredWarning.warning, /已完成/);
  assert.equal(recoveredWarning.hasDetails, true);
  assert.equal(recoveredWarning.severity, 'warning');
  const legacy = { ...fixture([{ t: 'text', taskInterruption: 'command-failed' }]), status: 'err' as const, badge: ['err', '命令失败'] as [string, string] };
  const migrated = recoverInterruptedSession(legacy);
  assert.equal(migrated.status, 'pending'); assert.equal(migrated.badge[0], 'warning');
  assert.equal(recoverInterruptedSession(migrated), migrated);
  assert.equal(recoverInterruptedSession({ ...legacy, lastVerification: { status: 'failed' } }).badge[0], 'warning');
  assert.equal(recoverInterruptedSession({ ...legacy, messages: [{ t: 'error', text: 'provider failed' }] }).status, 'err');
  assert.throws(() => parseStartupSessions(JSON.stringify({ work: [{ ...fixture([]), messages: [{ t: 'text', commandWarnings: -1 }] }] })));
});
