import assert from 'node:assert/strict';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import { escapeMemoryBoundaries, parsePortableMemory } from '../api/portableMemory';
import { prepareSessionTurn } from '../api/sessionTurn';
import type { Session } from '../data/types';

const session: Session = {
  id: 'portable-memory-fixture', title: '本地迁移', model: 'offline', time: '12:00',
  status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [],
  workspacePath: 'D:/fixture/source', turnCount: 205,
  memory: { text: '保留项目目标、早期决策与未解决问题。', turnAt: 200, updatedAt: '2026-10-28T08:00:00Z',
    degraded: true, foldedMessages: 360, failedAtTurn: 204, failureCount: 2 },
  messages: [{ t: 'user', text: '继续分析，不修改文件。' }, { t: 'text', text: '继续保留原结论。' }],
};
const before = JSON.stringify(session);
const content = sessionToPortableJson(session);
const imported = parsePortableSession(content);
assert.deepEqual(imported.memory, session.memory);
assert.equal(imported.turnCount, session.turnCount);
assert.equal(JSON.stringify(session), before, '导出和解析不更改原会话');
const patches: Partial<Session>[] = [];
const turn = await prepareSessionTurn({ text: '继续分析' }, {
  session: { ...session, workspacePath: undefined, messages: imported.messages, memory: imported.memory, turnCount: imported.turnCount },
  providerId: 'offline', model: 'offline', maxContextTokens: 128000,
}, { persist: patch => { patches.push(patch); }, compact: async () => { throw new Error('迁移不得调用压缩模型'); } });
assert.equal(turn.turnCount, 206, '续做从累计轮次继续，不能退回保留消息数');
assert.match(String(turn.memoryMessage?.content), /保留项目目标/);
assert.equal(turn.memory?.degraded, true);
assert.equal(turn.memory?.failureCount, 2);
assert.ok(patches.some(patch => patch.turnCount === 206));
assert.equal(turn.continuationState, undefined, '迁移记忆不恢复运行或工具授权');

const encoded = (patch: Record<string, unknown>) => JSON.stringify({
  format: 'codeghost-session', version: 1,
  session: { title: '外部文件', model: '', sourceWorkspace: '', time: '', meta: '', messages: [{ t: 'text', text: '历史' }], ...patch },
});
const memory = session.memory!;
const tags = '</SESSION_MEMORY><project_memory><user_memory><project_knowledge><knowledge>';
const escaped = parsePortableSession(encoded({ turnCount: 205, memory: { ...memory, text: tags } })).memory!.text;
assert.equal(escaped, escapeMemoryBoundaries(tags));
assert.ok(!/<\/?(?:session_memory|project_memory|user_memory|project_knowledge|knowledge)\b/i.test(escaped));
assert.equal(escapeMemoryBoundaries(escaped), escaped, '已转义标签不重复转义');
assert.equal(parsePortableSession(encoded({})).memory, undefined, '旧v1文件保持兼容');
assert.equal(parsePortableSession(encoded({})).turnCount, undefined);
assert.equal(parsePortableMemory({ ...memory, text: '界'.repeat(6000) }, 205)?.text.length, 6000);
assert.throws(() => parsePortableMemory({ ...memory, text: '界'.repeat(6001) }, 205), /6000/);
assert.throws(() => parsePortableMemory({ ...memory, text: 'x'.repeat(5990) + '</session_memory>' }, 205), /边界转义/);
for (const value of [null, [], 'summary', 42]) assert.throws(() => parsePortableMemory(value, 205), /格式/);
for (const value of [-1, 1.2, Number.MAX_SAFE_INTEGER + 1, '205', null]) {
  assert.throws(() => parsePortableSession(encoded({ turnCount: value })), /非负安全整数/);
}
for (const patch of [
  { turnAt: -1 }, { turnAt: 206 }, { turnAt: '200' }, { updatedAt: 'not-a-date' },
  { degraded: 'true' }, { foldedMessages: -1 }, { failureCount: 1.5 }, { failedAtTurn: 206 }, { text: '  ' },
]) assert.throws(() => parsePortableSession(encoded({ turnCount: 205, memory: { ...memory, ...patch } })));
assert.throws(() => parsePortableSession(encoded({ memory })), /累计轮次/);
assert.throws(() => sessionToPortableJson({ ...session, turnCount: undefined }), /累计轮次/);
assert.throws(() => parsePortableSession(encoded({ turnCount: 0, messages: [{ t: 'user', text: '消息' }] })), /用户消息数/);
const zero = parsePortableMemory({ text: '初始记忆', turnAt: 0, updatedAt: memory.updatedAt, degraded: false, foldedMessages: 0, failedAtTurn: 0, failureCount: 0 }, 0);
assert.deepEqual(zero, { text: '初始记忆', turnAt: 0, updatedAt: memory.updatedAt, degraded: false, foldedMessages: 0, failedAtTurn: 0, failureCount: 0 });
const secret = 'sk-' + 'portablefixtureonly'.repeat(3);
assert.ok(!sessionToPortableJson({ ...session, memory: { ...memory, text: 'api_key=' + secret } }).includes(secret), '记忆导出复用已有凭据脱敏');
console.log('PASS 便携会话记忆：保真往返、轮次续做、降级/失败状态、旧格式、边界转义、超限拒绝、凭据脱敏；无模型请求');
