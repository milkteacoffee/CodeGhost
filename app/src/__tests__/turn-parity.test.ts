import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import type { Session } from '../data/types';
import type { AgentOptions, AgentRunResult } from '../api/agentTypes';
import { prepareSessionTurn } from '../api/sessionTurn';
import { executeHeadless } from '../api/headless';
import { sessionTurnFixture } from './sessionTurnFixture';
import { restoreContextEpoch } from '../api/contextEpoch';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });

mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 8, 19) });
const fixture = sessionTurnFixture();
const input = { text: '继续处理合成测试失败' };
const compact = async () => ({ text: '保留合成首尾目标；npm test 失败尚待修复', degraded: false });
const context = { session: fixture, providerId: 'qwen', model: 'fixture', maxContextTokens: 4_000 };
const guiPatches: Partial<Session>[] = [];
const headlessPatches: Partial<Session>[] = [];
const gui = await prepareSessionTurn(input, context,
  { compact, persist: patch => { guiPatches.push(patch); } });
const headless = await prepareSessionTurn(input, context,
  { compact, persist: patch => { headlessPatches.push(patch); } });
const logicalEpoch = <T extends { contextEpoch?: Session['contextEpoch'] }>(value:T) => ({...value,
  contextEpoch:value.contextEpoch?{...value.contextEpoch,id:'independent-commit-id'}:undefined});
assert.ok(restoreContextEpoch(gui.contextEpoch));assert.ok(restoreContextEpoch(headless.contextEpoch));
assert.notEqual(gui.contextEpoch?.id,headless.contextEpoch?.id,'独立执行的提交各有新身份');
assert.deepEqual(logicalEpoch(gui), logicalEpoch(headless));
assert.deepEqual(guiPatches.map(logicalEpoch), headlessPatches.map(logicalEpoch));

let agentOptions: AgentOptions | undefined;
const written: Session[] = [];
const result: AgentRunResult = {
  text: '合成结果', thinking: '', providerId: 'qwen', model: 'fixture', usageByRoute: [],
  usage: { inputTokens: 0, outputTokens: 0 }, contextTokens: 0, switched: false,
  toolCalls: 0, rejectedCalls: 0, mutated: false,
};
const request = { prompt: input.text, workspace: fixture.workspacePath!, outputFormat: 'json' as const, allowWrite: false };
const execution = await executeHeadless(request, {
  session: fixture, checkpoint: false, maxContextTokens: context.maxContextTokens, compact,
  resolveModel: () => ({ providerId: context.providerId, model: context.model }),
  persistSession: async session => { written.push(structuredClone(session)); },
  run: async (_prompt, options) => { agentOptions = options; return result; },
});
assert.equal(execution.success, true, JSON.stringify(execution.payload));
assert.deepEqual(agentOptions?.history, gui.history);
assert.deepEqual(agentOptions?.sessionMemory, gui.memory);
assert.deepEqual(agentOptions?.workingState, gui.workingStateMessage);
assert.equal(written.at(-1)?.memory?.turnAt, 201);
assert.equal(written.at(-1)?.turnCount, 201);
assert.equal(written.at(-1)?.messages.at(-2)?.text, input.text);
assert.equal(written.at(-1)?.messages.at(-1)?.text, result.text);
assert.equal(fixture.messages.length, 600, 'headless 不修改传入会话');
assert.deepEqual(written.at(-1)?.messages.slice(0, 600), fixture.messages, '原始历史在持久化中保留');
assert.deepEqual((execution.payload.session as Session).memory, gui.memory);
mock.timers.reset();

const cheapContext = { ...context, maxContextTokens: 200_000, session: { ...fixture, turnCount: 2 } };
await prepareSessionTurn(input, cheapContext, { persist: () => undefined });
const started = performance.now();
await prepareSessionTurn(input, cheapContext, { persist: () => undefined });
const elapsed = performance.now() - started;
assert.ok(elapsed < 10, `600条历史准备耗时 ${elapsed.toFixed(2)}ms，不得超过10ms`);
const chat = readFileSync('src/components/Chat.tsx', 'utf8');
assert.ok(!chat.includes("from '../api/sessionMemory'"));
assert.ok(!chat.includes('shouldRunBigCompaction'));
assert.ok(!chat.includes('runBigCompaction'));
assert.ok(!chat.includes('applyUsageCost'));
assert.ok(!chat.includes('buildFailoverCandidates'));
assert.ok(chat.includes('prepareSessionTurn'));
assert.ok(readFileSync('src/api/headless.ts', 'utf8').includes('prepareSessionTurn'));
console.log(`PASS GUI/headless 完整回合与真实执行器输入一致、201轮记忆落盘、600条准备 ${elapsed.toFixed(2)}ms`);
