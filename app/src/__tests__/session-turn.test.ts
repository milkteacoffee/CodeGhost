import assert from 'node:assert/strict';
import type { Message, Session } from '../data/types';
import { prepareSessionTurn, sessionHistory } from '../api/sessionTurn';
import { sessionTurnFixture } from './sessionTurnFixture';

const messages: Message[] = [
  { t: 'user', text: '第一轮' },
  { t: 'text', text: '已回复' },
  { t: 'agent', text: '执行说明' },
  { t: 'done', text: '完成回复' },
  { t: 'error', text: '错误不冒充助手' },
  { t: 'user', text: '   ' },
  { t: 'text' },
];
const session: Session = {
  id: 'turn-fixture', title: '合成会话', model: 'fixture', time: '', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], messages, files: [],
};
const context = { session, providerId: 'qwen', model: 'fixture' };
const patches: Partial<Session>[] = [];
const deps = { persist: (patch: Partial<Session>) => { patches.push(patch); } };
const result = await prepareSessionTurn({ text: '下一轮' }, context, deps);
assert.equal(result.turnCount, 3);
assert.equal(patches[0].ruleCapture?.through, messages.length);
assert.ok(patches[0].ruleCapture?.anchor);
assert.deepEqual(patches[0].skillCandidates, []);
assert.deepEqual(patches.slice(1), [{ turnCount: 3, continuationState: null, recordedUsage: { input: 0, output: 0, estimated: false } }]);
assert.deepEqual(result.history, sessionHistory(messages));
assert.equal(result.history.length, 4);
assert.equal(session.turnCount, undefined, '协调器不得直接修改宿主会话');

patches.length = 0;
const retried = await prepareSessionTurn({ text: '重试', retry: true },
  { ...context, session: { ...session, turnCount: 201 } }, deps);
assert.equal(retried.turnCount, 201);
assert.equal(patches[0].ruleCapture?.through, messages.length);
assert.deepEqual(patches.slice(1), [{ continuationState: null, recordedUsage: { input: 0, output: 0, estimated: false } }], '重试保存续做和原用量但不增加轮次或用量');
const empty = await prepareSessionTurn({ text: '开始' },
  { ...context, session: { ...session, messages: [] } }, deps);
assert.equal(empty.turnCount, 1);
assert.deepEqual(empty.history, []);
await assert.rejects(prepareSessionTurn({ text: '取消' },
  { ...context, signal: AbortSignal.abort() }, deps), { name: 'AbortError' });
await assert.rejects(prepareSessionTurn({ text: '写盘失败' }, context,
  { persist: async () => { throw new Error('fixture persistence failure'); } }), /persistence failure/);
console.log('PASS 统一回合入口：历史、轮次、重试、取消和持久化失败');

const large = { ...context, session: sessionTurnFixture(), maxContextTokens: 4_000 };
const notices: string[] = [];
const compact = async () => ({ text: '模型整理后的合成记忆', degraded: false });
const folded = await prepareSessionTurn({ text: '继续' }, large,
  { ...deps, compact, notify: message => { notices.push(message); } });
assert.equal(folded.turnCount, 201);
assert.equal(folded.memory?.turnAt, 201);
assert.equal(folded.memory?.text, '模型整理后的合成记忆');
assert.equal(folded.memory?.foldedMessages, 600, '新窗口覆盖全部旧消息，原文仍留在本地');
assert.equal(folded.memory?.windowReset, true);
assert.equal(folded.memory?.coveredMessages, folded.memory?.foldedMessages);
assert.equal(folded.folded?.reason, 'input-budget');
assert.equal(folded.folded?.degraded, false);
assert.equal(folded.messages, large.session.messages);
assert.ok(folded.history.length < sessionHistory(folded.messages).length);
assert.deepEqual(folded.history, [], '不再把大段近期工具输出重新塞入新窗口');
assert.ok(folded.memoryMessage?.content);
assert.match(String(folded.workingStateMessage?.content), /src\/fixture.ts/);
assert.match(String(folded.workingStateMessage?.content), /failed/);
assert.ok(notices.some(message => message.includes('原始消息仍可查看')));

const degraded = await prepareSessionTurn({ text: '继续' }, large,
  { ...deps, compact: async () => { throw new Error('模型故障'); } });
assert.equal(degraded.memory?.degraded, true);
assert.equal(degraded.memory?.failedAtTurn, 201);
assert.equal(degraded.memory?.failureCount, 1);
assert.match(degraded.memory!.text, /FIXTURE_0/);
assert.match(degraded.memory!.text, new RegExp('FIXTURE_' + (degraded.memory!.coveredMessages! - 2)));

const noCompaction = await prepareSessionTurn({ text: '重试', retry: true }, large, {
  persist: patch => {
    if (patch.ruleCapture) {
      assert.equal(patch.ruleCapture.through, 600); assert.deepEqual(patch.skillCandidates, []);
    } else {
      assert.deepEqual(Object.keys(patch), ['continuationState', 'recordedUsage'], '重试保存续做和既有用量快照');
    }
  }, compact: async () => assert.fail('重试不得调用模型'),
});
assert.equal(noCompaction.messages.length, 600);
const bySize = await prepareSessionTurn({ text: '继续' },
  { ...large, maxContextTokens: 8_000, session: { ...large.session, turnCount: 30,
    messages: large.session.messages.map(message => ({ ...message, text: '大历史'.repeat(200) })) } },
  { ...deps, compact });
assert.equal(bySize.folded?.reason, 'input-budget');

let completeBackground!: (result: { text: string; degraded: boolean }) => void;
let backgroundSaved!: () => void;
const backgroundDone = new Promise<void>(resolve => { backgroundSaved = resolve; });
let expectedText = '';
const immediate = await prepareSessionTurn({ text: '继续' }, large, {
  ...deps, compact: () => new Promise(resolve => { completeBackground = resolve; }),
  persistLater: (patch, guard) => {
    assert.equal(guard.turnAt, 201);
    assert.equal(guard.expected.text, expectedText);
    assert.equal(patch.memory?.text, '后台整理完成');
    backgroundSaved();
  },
});
expectedText = immediate.memory!.text;
assert.equal(immediate.memory?.degraded, true, 'GUI 不等待模型');
completeBackground({ text: '后台整理完成', degraded: false });
await backgroundDone;
assert.equal(immediate.memory?.text, expectedText, '后台不能修改已返回的回合快照');

const canceled = new AbortController();
await assert.rejects(prepareSessionTurn({ text: '继续' }, { ...large, signal: canceled.signal }, {
  ...deps, compact: async () => { canceled.abort(); return { text: '迟到结果', degraded: false }; },
}), { name: 'AbortError' });

const broken = sessionTurnFixture();
Object.defineProperty(broken.messages[0], 'rows', { get: () => { throw new Error('记录损坏'); } });
const failedFold = await prepareSessionTurn({ text: '继续' }, { ...large, session: broken }, {
  ...deps, compact: async () => assert.fail('机械提取失败不应调用模型'),
  notify: () => { throw new Error('观察者错误'); },
});
assert.equal(failedFold.messages.length, 600);
assert.equal(failedFold.memory?.failedAtTurn, 201);
assert.equal(failedFold.folded, undefined);

const asyncNotices: string[] = [];
await prepareSessionTurn({ text: '继续' }, large, {
  ...deps, compact, persistLater: async () => { throw new Error('后台写盘失败'); },
  notify: message => { asyncNotices.push(message); },
});
await new Promise(resolve => setTimeout(resolve, 0));
assert.ok(asyncNotices.some(message => message.includes('后台记忆保存失败')));
await assert.rejects(prepareSessionTurn({ text: '继续' }, large, {
  compact, persist: patch => { if (patch.memory?.text && !patch.memory.degraded) { throw new Error('整理写盘失败'); } },
}), /整理写盘失败/);
let openGate!: () => void;
let gateCalls = 0;
let gateSaved!: () => void;
const gate = new Promise<void>(resolve => { openGate = resolve; });
const gateDone = new Promise<void>(resolve => { gateSaved = resolve; });
await prepareSessionTurn({ text: '等待审批通道' }, large, {
  ...deps, beforeRefinement: () => gate,
  compact: async () => { gateCalls++; return { text: '通道就绪后的整理', degraded: false }; },
  persistLater: () => { gateSaved(); },
});
assert.equal(gateCalls, 0, '桌面审批通道未准备好时不得启动后台请求');
openGate();
await gateDone;
assert.equal(gateCalls, 1, '通道建立后只启动一次整理');
console.log('PASS 统一回合压缩：同步/后台、首尾保留、规模触发、降级、取消、保存失败与审批就绪门禁');
