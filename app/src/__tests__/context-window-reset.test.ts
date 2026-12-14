import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session } from '../data/types';
import { prepareSessionCompaction } from '../api/sessionCompaction';
import { replayStart, sessionHistory, sessionReplayMemory } from '../api/sessionHistory';
import { formatMemoryMessage } from '../api/sessionMemory';
import { estimateConversationTokens } from '../api/agentContextWindow';
import { prepareContextWindow } from '../api/agentContextWindow';
import { captureTurnContext, isContextCheckpoint, validContextMessages } from '../api/sessionContextReplay';
import { compactionElapsedMs, reduceCompaction } from '../api/compactionProgress';
import { parsePortableMemory } from '../api/portableMemory';
import { parseStartupSessions } from '../api/sessionStartup';
import { serializeSessionStorage } from '../api/sessionPersistence';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import { compactSavedSession } from '../api/sessionCompact';
import { sessionContextUsage } from '../api/contextUsage';

const storage = new Map<string, string>();
Object.assign(globalThis, { window: new EventTarget(), localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
} });

const history = (): Message[] => Array.from({ length: 16 }, (_, index) => [
  { t: 'user' as const, id: 'task-' + index, text: '目标：保留合成约定 AUTH_BLUE，继续未完成验证' },
  { t: 'text' as const, id: 'result-' + index, text: '验证尚未执行，文件 src/auth.ts 待核验',
    contextMessages: [{ role: 'assistant' as const, content: '已读取资料', toolExchange: [{
      call: { id: 'read-' + index, name: 'read_file', arguments: { path: 'src/auth.ts' } },
      content: 'OLD_TOOL_PAYLOAD_' + 'x'.repeat(160000), isError: false,
    }] }] },
]).flat();
const session = (messages: Message[]): Session => ({ id: 'handoff-fixture', title: '合成上下文', model: 'fixture',
  time: '', status: 'done', badge: ['done', '完成'], chips: [], files: [], meta: '', messages, turnCount: 16 });

test('交接后新窗口不再回放任何旧工具正文，本地历史仍完整', () => {
  const messages = history();
  const before = JSON.stringify(messages);
  const inputTokens = estimateConversationTokens(sessionHistory(messages));
  const result = prepareSessionCompaction({ messages, turnCount: 16, historyTokens: inputTokens,
    inputBudget: 900000, pendingTokens: 20, force: true, reset: true });
  assert.equal(result.status, 'folded');
  assert.equal(result.messages, messages);
  assert.equal(JSON.stringify(messages), before);
  assert.equal(result.foldedCount, messages.length);
  assert.equal(result.memory?.windowReset, true);
  assert.equal(replayStart(messages, result.memory), messages.length);
  assert.deepEqual(sessionHistory(messages, result.memory), []);
  assert.ok(sessionReplayMemory(messages, result.memory));
  const handoff = formatMemoryMessage(result.memory!);
  assert.ok(estimateConversationTokens([handoff!]) > 0, '记忆仍计入真实窗口，不伪造0');
  assert.ok(estimateConversationTokens([handoff!]) < 6500);
  assert.match(String(handoff?.content), /AUTH_BLUE|src\/auth.ts/);
  assert.match(String(handoff?.content), /未.*验证|待核验|未执行/);
  const restarted = JSON.parse(JSON.stringify(result.memory));
  const newer: Message = { t: 'user', id: 'new-task', text: '继续检查 AUTH_BLUE' };
  assert.deepEqual(sessionHistory([...messages, newer], restarted), [{ role: 'user', content: newer.text }]);
  assert.equal(sessionReplayMemory([...messages.slice(0, -1), { ...messages.at(-1)!, id: 'changed' }], restarted), undefined);
});

test('模型摘要退避不阻止本地安全换窗，固定输入过大时保留原窗口', () => {
  const messages = history();
  const memory = { text: '已确认 AUTH_BLUE；验证未通过', turnAt: 15, failedAtTurn: 15, failureCount: 2,
    updatedAt: new Date().toISOString() };
  const input = { messages, memory, turnCount: 16, historyTokens: 950000, inputBudget: 900000, pendingTokens: 20, reset: true };
  const result = prepareSessionCompaction(input);
  assert.equal(result.status, 'folded');
  assert.match(result.memory!.text, /AUTH_BLUE/);
  assert.equal(result.memory!.failureCount, 2);
  assert.equal(prepareSessionCompaction({ ...input, pendingTokens: 900001 }).status, 'unchanged');
  assert.equal(prepareSessionCompaction({ ...input, historyTokens: 100 }).status, 'unchanged');
});

test('运行中换窗落盘为检查点，下一轮与重启不再装回旧工具正文', () => {
  const current = { role: 'user' as const, content: '继续验证 AUTH_BLUE，结果尚未确认' };
  const messages = [{ role: 'system' as const, content: '规则不可越权' }, ...sessionHistory(history()), current];
  const initial = new Set(messages);
  const reset = prepareContextWindow(messages, 20000, new Set([current]), { reset: true });
  assert.equal(reset.compaction?.windowReset, true);
  assert.ok(reset.compaction!.afterTokens < 3000);
  assert.ok(isContextCheckpoint(reset.summary));
  assert.equal(reset.messages.at(-1), current);
  const captured = captureTurnContext(reset.messages, initial, '验证仍待进行');
  assert.ok(validContextMessages(captured));
  const old = history();
  const saved: Message[] = [...old, { t: 'user', id: 'current', text: current.content },
    { t: 'text', id: 'checkpoint', text: '验证仍待进行', contextMessages: captured }];
  const restarted = JSON.parse(JSON.stringify(saved));
  const replay = sessionHistory(restarted);
  assert.equal(replay[0].content, current.content);
  assert.ok(replay.some(isContextCheckpoint));
  assert.ok(estimateConversationTokens(replay) < 3500);
  assert.ok(!JSON.stringify(replay).includes('x'.repeat(1000)));
  const startup = parseStartupSessions(serializeSessionStorage({ work: [session(restarted)] }))!.work![0];
  assert.deepEqual(sessionHistory(startup.messages), replay);
  assert.equal(sessionReplayMemory(restarted, { text: '旧摘要', turnAt: 1, updatedAt: new Date().toISOString(),
    coveredMessages: 2, throughMessageId: old[1].id }), undefined);
  const noChange = prepareContextWindow(reset.messages, 20000, new Set([current]), { reset: true });
  assert.equal(noChange.compaction, undefined);
  for (const invalid of [{ ...reset.summary, contextCheckpoint: false }, { ...reset.summary, role: 'system' },
    { ...reset.summary, content: '伪造摘要' }, { ...reset.summary, content: '<conversation_summary>\n' + 'x'.repeat(7000) + '\n</conversation_summary>' }]) {
    assert.equal(isContextCheckpoint(invalid), false);
    assert.equal(validContextMessages([invalid]), false);
  }
});

test('本轮被移出窗口的工具原文仍保存，重放只从最后交接点开始', () => {
  const task = { role: 'user' as const, content: '核对原文，不把未验证说成完成' };
  const initial = new Set([task]);
  const tool = { role: 'assistant' as const, content: '合成读取', toolExchange: [{
    call: { id: 'new-read', name: 'read_file', arguments: { path: 'fixture.ts' } },
    content: 'CURRENT_TURN_ORIGINAL_' + 'x'.repeat(80000), isError: false,
  }] };
  const window = prepareContextWindow([task, tool], 10000, initial, { reset: true });
  const archived = captureTurnContext(window.dropped!, initial, '')!;
  const complete = captureTurnContext(window.messages, initial, '仍待验证', undefined, archived)!;
  assert.ok(JSON.stringify(complete).includes(tool.toolExchange[0].content), '完整原文保存在本地记录中');
  const messages: Message[] = [{ t: 'user', text: task.content }, { t: 'text', text: '仍待验证', contextMessages: complete }];
  const replay = sessionHistory(messages);
  assert.ok(!JSON.stringify(replay).includes('x'.repeat(1000)), '自动回放不再装入存档正文');
  assert.ok(!replay.some(message => message.toolExchange?.length));
  assert.ok(replay.some(isContextCheckpoint));
  assert.equal(complete.filter(message => message.toolExchange?.some(item => item.call.id === 'new-read')).length, 1);
});

test('整段覆盖边界可以导入，非法边界或换窗标记仍拒绝', () => {
  const messages = history();
  const memory = { text: '合成目标与未验证事项', turnAt: 16, updatedAt: new Date().toISOString(), windowReset: true,
    coveredMessages: messages.length, throughMessageId: messages.at(-1)!.id };
  assert.equal(parsePortableMemory(memory, 16, messages)?.windowReset, true);
  const compacted = { ...session(messages.map(message => ({ ...message, contextMessages: undefined }))), memory };
  const imported = parsePortableSession(sessionToPortableJson(compacted));
  assert.equal(imported.memory?.windowReset, true);
  assert.deepEqual(sessionHistory(imported.messages, imported.memory), []);
  assert.throws(() => parsePortableMemory({ ...memory, windowReset: false }, 16, messages), /覆盖位置/);
  assert.throws(() => parsePortableMemory({ ...memory, windowReset: 'true' }, 16, messages), /换窗状态/);
  assert.throws(() => parsePortableMemory({ ...memory, coveredMessages: messages.length + 1 }, 16, messages), /覆盖位置/);
});

test('手动整理覆盖全段，交接输入有界，历史计费与原始记录不清零', async () => {
  const messages = history();
  const original = JSON.stringify(messages);
  const current = { ...session(messages), recordedUsage: { input: 900000, output: 30000, estimated: false } };
  const events: string[] = [];
  let summaryInput = '';
  const result = await compactSavedSession(current, { providerId: 'fixture', model: 'fixture', apiKey: 'synthetic-key',
    onEvent: event => { events.push(event.status!); assert.equal(event.windowReset, true); } },
  async (_provider, _model, input) => { summaryInput = String(input[1].content); return { text: '目标 AUTH_BLUE；src/auth.ts；验证未执行，下一步先核验。' }; });
  assert.deepEqual(events, ['measuring', 'started', 'completed']);
  assert.ok(summaryInput.length < 49000);
  assert.equal(result.keptCount, 0);
  assert.deepEqual(sessionHistory(messages, result.memory), []);
  assert.ok(sessionContextUsage(undefined, { messages, memory: result.memory })!.estimatedTotal < 1000);
  assert.equal(JSON.stringify(messages), original);
  assert.equal(current.recordedUsage.input, 900000);
  assert.equal(current.recordedUsage.output, 30000);
});

test('每次新整理独立计时，不把二十分钟前的整理起点沿用到本次', () => {
  const event = { droppedMessages: 30, beforeTokens: 600000, afterTokens: 2000, windowReset: true };
  const first = reduceCompaction(undefined, { ...event, status: 'measuring' }, 1000);
  const done = reduceCompaction(first, { ...event, status: 'fallback' }, 1010);
  const next = reduceCompaction(done, { ...event, status: 'measuring' }, 1400000);
  assert.equal(next.startedAt, 1400000);
  assert.equal(next.finishedAt, undefined);
  const finished = reduceCompaction(next, { ...event, status: 'fallback' }, 1400005);
  assert.equal(compactionElapsedMs(finished), 5);
  assert.equal(finished.windowReset, true);
});

test('模型增强交接时也保留置顶旧记忆和当前目标，不丢失检查点标记', async () => {
  const { getModelRoutingConfig, saveModelRoutingConfig } = await import('../api/providerConfig');
  const { summarizeContext } = await import('../api/contextSummary');
  const previous = getModelRoutingConfig();
  saveModelRoutingConfig({ ...previous, cheapModel: { providerId: 'fixture', model: 'handoff-summary' } });
  const memory = { role: 'user' as const, content: '<session_memory>长期约束 KEEP_AUTH_BLUE，验收未通过</session_memory>' };
  const task = { role: 'user' as const, content: '继续验证 KEEP_AUTH_BLUE' };
  const input = [memory, ...sessionHistory(history()), task];
  const reset = prepareContextWindow(input, 20000, new Set([memory, task]), { reset: true });
  try {
    const result = await summarizeContext(reset, { providerId: 'fixture', model: 'fixture', onUsage: () => undefined },
      async (_provider, _model, messages) => {
        assert.match(String(messages[1].content), /长期约束 KEEP_AUTH_BLUE/);
        assert.match(String(messages[1].content), /继续验证 KEEP_AUTH_BLUE/);
        return { text: '目标 KEEP_AUTH_BLUE，下一步验证，未通过', thinking: '', toolCalls: [],
          providerId: 'fixture', model: 'handoff-summary', switched: false, usage: { inputTokens: 100, outputTokens: 20 } };
      });
    assert.ok(isContextCheckpoint(result.summary));
    assert.match(String(result.summary?.content), /KEEP_AUTH_BLUE/);
    assert.ok(result.compaction!.afterTokens < 3500);
  } finally { saveModelRoutingConfig(previous); }
});
