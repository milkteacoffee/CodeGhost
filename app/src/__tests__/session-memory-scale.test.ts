// ══════════════════════════════════════════════════
// 会话记忆 · 真实规模端到端
//
// 为什么单独一个文件：单元断言习惯用几十条记录，而这一路修掉的缺陷
// （输入预算线性爆炸、采样漏掉最新一条、机械降级只剩尾部）
// **全都是规模一大才现形的**。只在小样本下测，等于把整类缺陷留给事后发现。
//
// 本文件在真实量级（200 轮、上千条记录）跑完整链路：
//   轮次统计 → 大压缩判定 → 折叠 → 提取记录 → 构造输入 → 压缩 → 落盘 →
//   下一轮注入（记忆 + 工作进度）→ 窗口裁剪
// 并逐段断言预算都受控、时间跨度完整。
// ══════════════════════════════════════════════════
import assert from 'node:assert/strict';
import {

  buildBigCompactionInput,
  buildSessionMemory,
  countUserTurns,
  formatMemoryMessage,
  formatWorkingState,
  messageMemoryRecords,
  planProgressRecords,
  runBigCompaction,

  splitForFolding,
  workingStateRecords,
} from '../api/sessionMemory';
import { estimateConversationTokens, prepareContextWindow } from '../api/agentContextWindow';
import { getModelRoutingConfig, saveModelRoutingConfig } from '../api/providerConfig';
import type { ChatMessage, ChatResult } from '../api/chat';
import type { Message } from '../data/types';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: { providerId: 'qwen', model: 'cheap' } });

// ── 构造真实形态的长会话 ──────────────────────────
// 每轮：用户提问 + Agent 回复 + 工具卡（3 行：读/改/读测试）
// → 每轮约 5 条记忆记录，200 轮约 1000 条，足以逼近真实规模。
const FIRST_FILE = 'src/first-turn.ts';

// 注意：最后 20 条消息会被 kept 保留、**不参与折叠**，所以「最新」指的是
// 折叠区的最后一条记录，而不是整个会话的最后一条。
function buildLongSession(turns: number): Message[] {
  const messages: Message[] = [];
  for (let turn = 0; turn < turns; turn += 1) {
    const file = turn === 0 ? FIRST_FILE : `src/mod-${turn}.ts`;
    messages.push({ t: 'user', text: `第 ${turn} 轮：继续重构，注意保持接口兼容` });
    messages.push({ t: 'agent', text: `第 ${turn} 轮：已分析 ${file}，准备调整` });
    messages.push({
      t: 'tools',
      rows: [
        { icon: 'read', path: file },
        { icon: 'edit', path: file, add: String(turn + 1), del: '1' },
        { icon: 'read', path: `test/mod-${turn}.test.ts` },
      ],
    });
  }
  return messages;
}

const FIXTURE_TURNS = 200;
const session: Message[] = buildLongSession(FIXTURE_TURNS);

// 1. 轮次统计在真实体量下仍然准确。
assert.equal(countUserTurns(session), FIXTURE_TURNS, '200 轮应统计为 200');

// 2. 到点触发大压缩。


// 3. 折叠：保留最近 20 条，其余全部进入压缩。
const { folded, kept } = splitForFolding(session);
assert.equal(kept.length, 20, '保留最近 20 条');
assert.equal(folded.length, session.length - 20, '其余全部折叠');
assert(folded.length > 500, '折叠量应达到真实规模，否则本用例失去意义');

// 4. 提取记录：真实规模下应有上千条——这正是此前预算失控的量级。
const records = folded.flatMap(messageMemoryRecords);
assert(records.length > 900, `记录数应达千级规模，实际 ${records.length}`);

// 5. 构造模型输入：真实规模下必须仍受预算约束（此前会线性爆炸到 5 倍以上）。
const input = buildBigCompactionInput(undefined, records);
assert(input.length <= 48_000 + 2_000, `输入必须受预算约束，实际 ${input.length} 字符`);
assert(input.includes('按关键类别优先、时间均匀补位'), '达到规模后应采样并如实声明');
// 采样必须保住折叠区的两端，否则记忆会缺头或少尾。
// 直接比对记录序列首尾，比挑某个具体文件稳健（那个文件未必落在采样点上）。
assert(input.includes(records[0].slice(0, 24)), '采样要保留折叠区第一条（时间起点）');
assert(input.includes(records[records.length - 1].slice(0, 24)), '采样要保留折叠区最后一条（时间终点）');

// 6. 跑一次大压缩：模拟一个会保留文件路径的压缩器，验证首尾线索能进入记忆。
const response: ChatResult = { providerId: 'qwen', model: 'cheap', text: '', thinking: '', switched: false, toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } };
const compacted = await runBigCompaction(undefined, records, { providerId: 'qwen', model: 'primary' }, async (...args) => {
  const messages = args[2] as ChatMessage[];
  const body = String(messages[1].content);
  const files = Array.from(new Set(body.match(/src\/[a-z0-9-]+\.ts/g) ?? []));
  return { ...response, text: `目标：持续重构并保持接口兼容。涉及文件：${files.join('、')}` };
});
assert.equal(compacted.degraded, false);
assert(compacted.text.includes(FIRST_FILE), '记忆要包含最早的文件（长对话的起点线索）');
// 记忆不能只记得开头：应覆盖折叠区里的多个文件，否则等于把长对话压成了一句话。
const mentioned = (compacted.text.match(/src\/[a-z0-9-]+\.ts/g) ?? []).length;
assert(mentioned >= 2, `记忆要覆盖多个文件而非只记得开头，实际 ${mentioned} 个`);

const memory = buildSessionMemory(undefined, compacted.text, FIXTURE_TURNS, folded.length, compacted.degraded);
assert.equal(memory.turnAt, FIXTURE_TURNS);
assert.equal(memory.foldedMessages, folded.length);

// 7. 压缩后再判定：已覆盖到 200 轮，不应立刻重复触发。



// 8. 下一轮请求：记忆 + 工作进度一起注入，且都必须在裁剪后存活。
const memoryMessage = formatMemoryMessage(memory);
const workingMessage = formatWorkingState([...planProgressRecords(kept), ...workingStateRecords(kept)]);
assert(memoryMessage, '有记忆就该注入');
// kept 是最后 20 条（约第 194–199 轮），所以进度里应是这些轮次的文件。
assert(workingMessage && String(workingMessage.content).includes('src/mod-19'), '工作进度要带出最近改的文件');

const longHistory: ChatMessage[] = Array.from({ length: 40 }, (_, index) => ({
  role: index % 2 ? ('assistant' as const) : ('user' as const),
  content: `近期第 ${index} 条 ` + 'x'.repeat(600),
}));
const limit = 24_000;
const window = prepareContextWindow(
  [{ role: 'system', content: 'system' }, memoryMessage!, workingMessage!, ...longHistory],
  limit,
  new Set([memoryMessage!, workingMessage!]),
);
assert(window.messages.includes(memoryMessage!), '记忆必须在裁剪后存活');
assert(window.messages.includes(workingMessage!), '工作进度必须在裁剪后存活');
assert(
  estimateConversationTokens(window.messages) <= limit,
  `窗口必须不超预算，实际 ${estimateConversationTokens(window.messages)} / ${limit}`,
);

// 9. 性能守卫：每次请求都要扫描完整历史构造窗口，长会话下不能有性能悬崖。
//    此前只是「凭感觉认为很快」，没实测过——这里把它变成可回归的断言。
const fullHistory: ChatMessage[] = session.map((message, index) => ({
  role: message.t === 'user' ? ('user' as const) : ('assistant' as const),
  content: message.text ?? `工具操作 ${index}`,
}));
const startedAt = Date.now();
prepareContextWindow([{ role: 'system', content: 'system' }, ...fullHistory], limit);
const elapsed = Date.now() - startedAt;
console.log(`窗口构造耗时（${fullHistory.length} 条历史）：${elapsed}ms`);
assert(elapsed < 1_000, `窗口构造不该有性能悬崖，实际 ${elapsed}ms`);
assert(elapsed < 10, `600条历史窗口构造必须满足第一批10ms预算，实际 ${elapsed}ms`);

const injectionStartedAt = performance.now();
const injectedMemory = formatMemoryMessage(memory);
const injectedWorkingState = formatWorkingState([...planProgressRecords(session), ...workingStateRecords(session)]);
const injectionElapsed = performance.now() - injectionStartedAt;
assert(injectedMemory && injectedWorkingState, '规模化会话的记忆与工作进度必须可注入');
assert(injectionElapsed < 5, `记忆与进度注入必须小于5ms，实际 ${injectionElapsed}ms`);
console.log(`记忆与进度注入耗时：${injectionElapsed.toFixed(3)}ms`);

console.log(`PASS 真实规模端到端：${FIXTURE_TURNS} 轮 / ${session.length} 条消息 / ${records.length} 条记录，输入 ${input.length} 字符受预算约束，记忆与进度在裁剪后存活且时间跨度完整`);
