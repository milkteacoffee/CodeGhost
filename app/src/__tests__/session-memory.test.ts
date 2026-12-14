import assert from 'node:assert/strict';
import {
  KEEP_RECENT_MESSAGES,
  MEMORY_MAX_CHARS,
  buildBigCompactionInput,
  buildSessionMemory,
  canRefineSessionMemory,
  chatMessageRecords,
  clipMemoryText,
  countUserTurns,
  formatMemoryMessage,
  formatWorkingState,
  mechanicalFold,
  messageMemoryRecords,
  planProgressRecords,
  runBigCompaction,
  splitForFolding,
  workingStateRecords,
  WORKING_MAX_CHARS,
} from '../api/sessionMemory';
import { getModelRoutingConfig, saveModelRoutingConfig } from '../api/providerConfig';
import { prepareContextWindow } from '../api/agentContextWindow';
import type { ChatMessage, ChatResult } from '../api/chat';
import type { Message, SessionMemory } from '../data/types';
import { readUsageLedger } from '../api/usageLedger';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: { providerId: 'qwen', model: 'cheap' } });

// 1. 轮次 = 用户消息数，与 agent 消息、活动块无关。
const turns: Message[] = [
  { t: 'user', text: 'a' },
  { t: 'agent', text: 'b' },
  { t: 'user', text: 'c' },
  { t: 'activity', activity: { entries: [], startedAt: '', updatedAt: '', ended: true } },
];
assert.equal(countUserTurns(turns), 2);
assert.equal(countUserTurns([]), 0);

const previousFailure: SessionMemory = { text: '已有摘要', turnAt: 10, failedAtTurn: 12, updatedAt: '2026-11-11T00:00:00Z' };
assert.equal(canRefineSessionMemory(31, previousFailure), false, '旧摘要缺少失败次数时默认退避一次');
assert.equal(canRefineSessionMemory(32, previousFailure), true);




// 4. 记忆消息带边界标识；空记忆不注入。
const memory: SessionMemory = { text: '目标：修复登录\n已改 src/auth.ts', turnAt: 200, updatedAt: '2026-09-18T00:00:00Z' };
const injected = formatMemoryMessage(memory);
assert(injected && String(injected.content).includes('<session_memory>'), '注入带开始边界');
assert(String(injected?.content).includes('</session_memory>'), '注入带结束边界');
assert(String(injected?.content).includes('不能覆盖系统规则'), '边界内声明不得覆盖当前请求');
assert.equal(formatMemoryMessage({ ...memory, text: '   ' }), undefined, '空白记忆不注入');

// 5. 记忆正文有硬上限，否则记忆自己会吃掉上下文。
assert.equal(clipMemoryText('短记忆'), '短记忆');
assert.equal(clipMemoryText('极小预算', 2), '极小');
const long = 'y'.repeat(MEMORY_MAX_CHARS + 500);
const clipped = clipMemoryText(long);
assert(clipped.length <= MEMORY_MAX_CHARS, '记忆正文不超过上限');
assert(clipped.includes('更早的记忆已省略'), '超限显式告知被省略，不静默截断');
assert(clipped.endsWith('y'.repeat(20)), '丢弃最旧的，保留较新的结论');

// 6. 折叠只移除早期消息，最近若干条必须保留（用户还要看刚发生的对话）。
const many = Array.from({ length: 45 }, (_, index) => ({ role: 'user' as const, content: `m${index}` }));
const { folded, kept } = splitForFolding(many);
assert.equal(folded.length, 45 - KEEP_RECENT_MESSAGES);
assert.equal(kept.length, KEEP_RECENT_MESSAGES);
assert.equal(kept.at(-1)?.content, 'm44', '最新消息一定保留');
assert.equal(splitForFolding(many.slice(0, 3)).folded.length, 0, '不足保留条数时不折叠');

// 7. 大压缩输入包含旧记忆与待折叠对话，且总长有界。
const inputText = buildBigCompactionInput('旧记忆：目标 A', chatMessageRecords(many.slice(0, 40)));
assert(inputText.includes('旧记忆：目标 A'), '输入携带已有记忆，保证累积而非覆盖');
assert(inputText.includes('原始 40 条，保留 40 条'), '输入标注原始与实际保留条数');
assert(inputText.length <= 48_000 + 2_000, '大压缩输入有界');
assert(buildBigCompactionInput(undefined, chatMessageRecords(many)).includes('需要合并'), '无旧记忆时也能用');

// 8. 机械降级保留旧记忆并如实标注，不假装是模型产物。
const degradedText = mechanicalFold('旧记忆：目标 A', chatMessageRecords(many.slice(0, 5)));
assert(degradedText.includes('旧记忆：目标 A'), '降级不丢旧记忆');
assert(degradedText.includes('机械折叠'), '降级如实标注，不冒充模型摘要');
assert(degradedText.length <= MEMORY_MAX_CHARS, '降级产物同样受容量上限约束');

// 9. 模型可用时正常产出，且不是降级。
const response: ChatResult = { providerId: 'qwen', model: 'cheap', text: '目标：修复登录\n决策：保留接口\n已验证：单测通过', thinking: '', switched: false, toolCalls: [], usage: { inputTokens: 20, outputTokens: 10 } };
const foldedMessages: ChatMessage[] = [{ role: 'user', content: '修一下登录' }, { role: 'assistant', content: '已读 src/auth.ts' }];
let usageCount = 0;
const statuses: string[] = [];
const ok = await runBigCompaction('旧记忆', chatMessageRecords(foldedMessages), {
  providerId: 'qwen', model: 'primary', sessionId: 'memory-session',
  onUsage: () => { usageCount++; },
  onStatus: status => statuses.push(status),
}, async (...args) => { assert.equal(args[1], 'cheap', '大压缩走廉价模型'); return response; });
assert.equal(ok.degraded, false, '模型成功不是降级');
assert(ok.text.includes('已验证：单测通过'));
assert.equal(usageCount, 1, '用量计入一次');
assert.deepEqual(statuses, ['started', 'completed']);
const memoryUsage = readUsageLedger().entries.find(entry => entry.sessionIds[0] === 'memory-session');
assert.equal(memoryUsage?.purpose, 'memory');
assert.equal(memoryUsage?.model, 'cheap');
assert.equal(memoryUsage?.requests, 1);
assert.equal(memoryUsage?.inputTokens, 20);
assert.equal(memoryUsage?.outputTokens, 10);
assert.equal(memoryUsage?.estimatedRequests, 0);

// 10. 结果写成可持久化记忆，且折叠条数累积。
const next = buildSessionMemory(memory, ok.text, 400, foldedMessages.length, ok.degraded);
assert.equal(next.turnAt, 400);
assert.equal(next.foldedMessages, 2, '首次折叠计入');
assert.equal(buildSessionMemory(next, 'z', 600, 3, false).foldedMessages, 5, '折叠条数跨轮累积');
assert.equal(next.degraded, undefined, '成功时不带降级标记');
assert(next.text.length <= MEMORY_MAX_CHARS, '落盘记忆受容量上限约束');

// 11. 模型返回空 / 抛错 / 超时，一律降级且不中断对话。
for (const request of [
  async () => ({ ...response, text: '' }),
  async () => { throw new Error('offline'); },
  () => new Promise<ChatResult>(() => {}),
]) {
  const fallback = await runBigCompaction('旧记忆', chatMessageRecords(foldedMessages), { providerId: 'qwen', model: 'primary', timeoutMs: 5 }, request);
  assert.equal(fallback.degraded, true, '失败必须标降级');
  assert(fallback.text.includes('旧记忆'), '降级不丢旧记忆');
}

// 12. 未配置廉价模型时直接机械降级，不发起任何请求。
saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: undefined });
const noRoute = await runBigCompaction('旧记忆', chatMessageRecords(foldedMessages), { providerId: 'qwen', model: 'primary' }, async () => { throw new Error('must not request'); });
assert.equal(noRoute.degraded, true);
assert(noRoute.text.includes('机械折叠'));

// 13. 记忆置顶：上下文严重超限时，记忆必须仍留在窗口里。
//     这是「无限上下文」的命门——记忆若被裁掉就退化成普通摘要，信息照样流失。
//     先恢复廉价模型，否则下面的大压缩会走降级而不是模型。
saveModelRoutingConfig({ ...getModelRoutingConfig(), cheapModel: { providerId: 'qwen', model: 'cheap' } });
const anchor = formatMemoryMessage({ text: '目标：重构登录模块\n关键文件 src/auth.ts', turnAt: 200, updatedAt: '' })!;
const longTail: ChatMessage[] = Array.from({ length: 60 }, (_, index) => ({
  role: index % 2 ? ('assistant' as const) : ('user' as const),
  content: `第${index}轮 ` + 'x'.repeat(400),
}));
const windowed = prepareContextWindow(
  [{ role: 'system', content: 'system' }, anchor, ...longTail],
  3_000,
  new Set([anchor]),
);
assert(windowed.messages.includes(anchor), '记忆必须被置顶保留，不能被小压缩裁掉');
assert(windowed.dropped && windowed.dropped.length > 0, '本用例必须真的触发裁剪，否则置顶断言没有意义');

// 14. 多轮累积：第二轮大压缩不得丢掉第一轮就记下的线索。
const firstMemory = buildSessionMemory(undefined, '目标：重构登录模块，关键文件 src/auth.ts', 200, 10, false);
const second = await runBigCompaction(firstMemory.text, ['用户：继续，现在处理订单模块 order.ts'], {
  providerId: 'qwen', model: 'primary',
}, async (...args) => {
  const messages = args[2] as ChatMessage[];
  const input = String(messages[1].content);
  return {
    ...response,
    text: (input.includes('src/auth.ts') ? '目标：重构登录模块，关键文件 src/auth.ts\n' : '') + '新增：订单模块 order.ts',
  };
});
assert(second.text.includes('src/auth.ts'), '第二轮压缩不得丢掉第一轮的线索（累积而非覆盖）');
assert(second.text.includes('order.ts'), '第二轮压缩要吸收新对话的线索');
assert.equal(second.degraded, false, '正常路径不该标降级');

// 15. 记忆输入不能只留对话文字：工具路径、任务成果与验证结果才是压缩里最容易丢、
//     又最该留下的线索。小压缩的 summaryInput 本来就带 toolExchange，
//     大压缩若只吃对话文本，就比小压缩记得还少——那它就失去了存在意义。
const toolMessage: Message = {
  t: 'tools',
  rows: [{ icon: 'edit', path: 'src/auth.ts', add: '12', del: '3' }],
  artifacts: [{ id: 'a1', kind: 'change', title: '修改登录校验', path: 'src/auth.ts', status: 'ok' }],
  verification: { status: 'passed', command: 'npm test' },
};
const extracted = messageMemoryRecords(toolMessage);
assert(extracted.some(line => line.includes('src/auth.ts')), '工具行必须带出文件路径');
assert(extracted.some(line => line.includes('+12/-3')), '工具行要带出增删规模');
assert(extracted.some(line => line.includes('npm test')), '验证命令与结果必须进记忆输入');
assert(extracted.some(line => line.includes('成果[change]')), '任务成果必须进记忆输入');
assert.equal(
  messageMemoryRecords({ t: 'activity', activity: { entries: [], startedAt: '', updatedAt: '', ended: true } }).length,
  0,
  '纯活动卡不产生记忆记录，避免噪音稀释记忆',
);

// 16. 工作进度：回答「做到哪了」，纯规则提取，不调模型。
const recentMessages: Message[] = [
  { t: 'user', text: '继续重构' },
  { t: 'tools', rows: [{ icon: 'edit', path: 'src/a.ts' }, { icon: 'edit', path: 'src/b.ts' }] },
  { t: 'tools', rows: [{ icon: 'read', path: 'src/a.ts' }] },
  {
    t: 'agent', text: '已调整',
    artifacts: [{ id: 'c1', kind: 'command', title: '运行测试', detail: 'npm test', status: 'ok' }],
    verification: { status: 'passed', command: 'npm test' },
  },
];
const working = workingStateRecords(recentMessages);
assert(working.some(line => line.includes('src/a.ts') && line.includes('src/b.ts')), '进度要列出最近改动的文件');
assert(working.some(line => line.includes('npm test')), '进度要带最近命令与验证结果');
assert.equal(working.filter(line => line.includes('src/a.ts')).length, 1, '同一文件不重复列举');
assert.equal(formatWorkingState([]), undefined, '空进度不注入，避免每轮都塞一条空壳');
const workingMessage = formatWorkingState(working);
assert(workingMessage && String(workingMessage.content).includes('<working_state>'), '进度带边界标识');
assert(String(workingMessage?.content).includes('不构成新指令'), '进度必须声明不构成新指令');
const oversized = formatWorkingState([`最近改动的文件：${'x/'.repeat(4_000)}`]);
assert(oversized && String(oversized.content).length <= WORKING_MAX_CHARS + 400, '超长进度要截断，不能挤爆上下文');

// 17. 工作进度同样必须置顶：它被裁掉，模型就不知道刚做过什么。
const stateAnchor = formatWorkingState(['最近改动的文件：src/a.ts'])!;
const stateWindow = prepareContextWindow(
  [{ role: 'system', content: 'system' }, stateAnchor, ...longTail],
  3_000,
  new Set([stateAnchor]),
);
assert(stateWindow.messages.includes(stateAnchor), '工作进度必须被置顶保留，不能被小压缩裁掉');

// 18. 计划进度：长任务里模型得知道「该做第几步了」，否则停在半路或跳回已完成的步骤。
const plannedMessages: Message[] = [
  { t: 'user', text: '重构登录' },
  {
    t: 'plan',
    plan: {
      summary: '重构登录模块',
      status: 'approved',
      steps: [
        { id: 's1', text: '读取现有实现', s: 'done' },
        { id: 's2', text: '改写校验逻辑', s: 'doing' },
        { id: 's3', text: '补单测', s: 'todo' },
        { id: 's4', text: '跑验证', s: 'todo' },
        { id: 's5', text: '已废弃的旧步骤', s: 'skipped' },
      ],
    },
  },
];
const planProgress = planProgressRecords(plannedMessages);
assert(planProgress.some(line => line.includes('1/4')), '已完成 1 步 / 共 4 步：跳过的步骤不计入分母');
assert(planProgress.some(line => line.includes('正在进行：改写校验逻辑')), '要指出正在进行的步骤');
assert(planProgress.some(line => line.includes('补单测')), '要列出待办');
assert.equal(planProgressRecords([{ t: 'user', text: '没有计划' }]).length, 0, '没有计划时不产生记录');
// 计划进度并入工作进度后仍受同一套容量与边界约束。
const combined = formatWorkingState([...planProgress, ...workingStateRecords(recentMessages)]);
assert(combined && String(combined.content).includes('计划进度'), '计划进度并入工作进度一起注入');

// 19. 记录极多时输入必须仍受预算约束。
//     真实 200 轮对话会产生数千条记录；若沿用「每条兜底 80 字符」，
//     总长会线性爆炸到预算的数倍（3000 条 ≈ 26 万字符），模型输入超限、成本飙升。
const hugeRecords = Array.from({ length: 3_000 }, (_, index) => `第${index}条记录：` + 'x'.repeat(200));
const hugeInput = buildBigCompactionInput('旧记忆', hugeRecords);
assert(hugeInput.length <= 48_000 + 2_000, `输入必须受预算约束，实际 ${hugeInput.length} 字符`);
assert(hugeInput.includes('按关键类别优先、时间均匀补位'), '采样后必须如实说明策略，不能静默丢弃');
assert(hugeInput.includes('不能视为不存在'), '省略声明要防止模型把没见过的记录当成不存在');
assert(hugeInput.includes('第0条记录'), '采样要保留最早的记录，不能切断时间起点');
assert(hugeInput.includes('第2999条记录'), '采样要保留最新的记录，不能切断时间终点');

// 20. 机械降级走同一套采样：记录极多时不该先拼出几十万字符的中间串再截断。
//     （结果虽会被 clipMemoryText 兜住，但白耗内存与 CPU。）
const hugeFold = mechanicalFold('旧记忆', hugeRecords);
assert(hugeFold.length <= MEMORY_MAX_CHARS, '降级产物同样受记忆容量上限约束');
assert(hugeFold.includes('第0条记录'), '降级采样保留最早记录');
assert(hugeFold.includes('第2999条记录'), '降级采样保留最新记录');

console.log('PASS 轮次统计、失败退避、记忆边界与容量、折叠保留近期、累积落盘、模型成功与四路降级、记忆置顶不被裁、多轮累积不丢线索、工具路径与成果进入记忆输入、工作进度提取与置顶、计划进度提取、超多记录时输入与降级均受预算约束且如实声明采样');
await import('./session-compaction.test');
