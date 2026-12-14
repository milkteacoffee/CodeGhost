import assert from 'node:assert/strict';
import type { Message } from '../data/types';
import type { CompactionRequest } from '../api/sessionCompact';

const {
  compactionInput,
  compactSavedSession,
  compactSessionMessages,
  DEFAULT_KEEP_RECENT,
  MIN_KEEP_RECENT,
  planSessionCompaction,
} = await import('../api/sessionCompact');
const { expandSlashCommand, listSlashCommands, ACTION_COMMANDS } = await import('../api/commands');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
const { parseUsageLedger } = await import('../api/usageLedger');
const { TaskUsageBudget } = await import('../api/taskUsageBudget');

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
(globalThis as any).window = { dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined };

const message = (t: Message['t'], text: string, index: number): Message => ({ t, text, id: `m${index}`, createdAt: new Date(index).toISOString() });

// ── 压缩规划：切分必须可预测 ──────────────────────────
const short = [message('user', '第一条', 1), message('agent', '第二条', 2)];
assert.equal(planSessionCompaction(short).worth, false, '消息数不足时不执行压缩');
assert.equal(planSessionCompaction(short).dropped.length, 0, '消息数不足时不丢弃任何内容');
assert.equal(planSessionCompaction([]).worth, false, '空会话不压缩');

const long = Array.from({ length: 10 }, (_, index) => message(index % 2 ? 'agent' : 'user', `第 ${index} 条`, index));
const plan = planSessionCompaction(long);
assert.equal(plan.worth, true, '足够长时值得压缩');
assert.equal(plan.keep.length, DEFAULT_KEEP_RECENT, '默认保留最近若干条原文');
assert.equal(plan.dropped.length, 10 - DEFAULT_KEEP_RECENT, '其余全部进入摘要');
assert.equal(plan.keep[plan.keep.length - 1].text, '第 9 条', '最近一条消息必须保留');

const custom = planSessionCompaction(long, 2);
assert.equal(custom.keep.length, 2, '可指定保留条数');
assert.ok(planSessionCompaction(long, 0).keep.length >= MIN_KEEP_RECENT, '保留条数不低于下限，避免压缩后立刻失去上下文');
assert.ok(planSessionCompaction(long, 999).keep.length <= long.length, '保留条数不会超过会话本身');

// ── 不可压缩的消息不进入摘要，但也不被静默删除 ────────
const withPlanCard = [
  message('user', '开始', 1),
  message('agent', '中间', 2),
  { ...message('text', '计划卡', 3), t: 'plan' as const },
  message('user', '最近一', 4),
  message('agent', '最近二', 5),
];
const planCardCase = planSessionCompaction(withPlanCard, 2);
assert.ok(!planCardCase.dropped.some(item => item.t === 'plan'), '计划卡不参与文本折叠');
assert.equal(planCardCase.keep.length, 2, '保留区仍按条数切分');

// ── 摘要输入：附带用户关注点 ──────────────────────────
const dropped = plan.dropped;
const withoutFocus = compactionInput(dropped);
assert(withoutFocus.includes('第 0 条'), '被丢弃的消息进入摘要输入');
assert(!withoutFocus.includes('第 9 条'), '保留区不重复进入摘要输入');
assert(compactionInput(dropped, '  重点保留迁移决定  ').includes('重点保留迁移决定'), '压缩关注点被带入摘要请求');
assert.equal(compactionInput([]), '', '没有可压缩内容时输入为空');

// ── 摘要为空时必须保留原会话 ──────────────────────────
const original = { id: 'manual', title: '手动整理', model: 'm', time: '', status: 'done' as const,
  badge: ['done', '完成'] as [string, string], meta: '', chips: [], files: [], messages: long };
const originalJson = JSON.stringify(original);
const manual = await compactSavedSession(original, { providerId: 'p', model: 'm', apiKey: 'k' },
  async () => ({ text: '阶段摘要' }));
assert.equal(manual.keptCount, 0, '手动整理默认也通过交接记忆开启新窗口');
assert.equal(manual.memory?.coveredMessages, long.length);
assert.equal(manual.memory?.throughMessageId, 'm9');
assert.equal(manual.memory?.windowReset, true);
assert.equal(manual.memory?.beforeTokens, undefined);
assert.equal(JSON.stringify(original), originalJson, '手动压缩不写入或缩短本地原文');
const noMore = await compactSavedSession({ ...original, memory: manual.memory }, { providerId: 'p', model: 'm', apiKey: 'k' },
  async () => assert.fail('没有更多可整理的旧消息，不发重复摘要请求'));
assert.deepEqual(noMore, { foldedCount: 0, keptCount: 0 });
const explicitTail = await compactSavedSession(original, { providerId: 'p', model: 'm', apiKey: 'k', keepRecent: 4 },
  async () => ({ text: '显式保留原文的旧接口仍可用' }));
assert.equal(explicitTail.keptCount, 4);

const emptyReply = async () => ({ text: '   ' });
await assert.rejects(
  () => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k' }, emptyReply),
  /没有返回摘要/,
  '摘要为空时拒绝替换会话，避免既丢历史又没摘要',
);

// ── 成功路径：摘要 + 最近原文 ─────────────────────────
let seenSystem = '';
let seenUser = '';
const okReply = async (_p: string, _m: string, chatMessages: Array<{ role: string; content: unknown }>) => {
  seenSystem = String(chatMessages[0]?.content ?? '');
  seenUser = String(chatMessages[1]?.content ?? '');
  return { text: '已完成登录重构，改动集中在 src/auth.ts。' };
};
const compacted = await compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', focus: '保留迁移决定' }, okReply);
assert.equal(compacted.droppedCount, 10 - DEFAULT_KEEP_RECENT, '报告被压缩的条数');
assert.equal(compacted.messages.length, 1 + DEFAULT_KEEP_RECENT, '压缩后为「摘要 + 最近原文」');
assert.equal(compacted.messages[0].t, 'text', '摘要作为一条普通文本消息留在会话里');
assert.ok(compacted.messages[0].text?.includes('已完成登录重构'), '摘要正文完整保留');
assert.ok(compacted.messages[0].text?.includes(String(10 - DEFAULT_KEEP_RECENT)), '摘要标明压缩了多少条');
assert.equal(compacted.messages[compacted.messages.length - 1].text, '第 9 条', '最近一条原文仍在');
assert.ok(seenSystem.includes('严禁发明事实'), '摘要提示词禁止编造结论');
assert.ok(seenSystem.includes('未验证'), '摘要提示词要求区分已验证与未验证');
assert.ok(seenUser.includes('保留迁移决定'), '关注点进入摘要请求');
assert.ok(seenUser.includes('第 0 条') && !seenUser.includes('第 9 条'), '只把被丢弃的部分送去摘要');

// ── 进度事件：手动 /compact 复用同一套压缩进度模型 ──────────
// 阶段顺序与自动压缩在 agent.ts 发出的 ContextCompaction 事件同构，
// 调用方据此驱动同一根进度条，不为手动命令另写一套界面。
const eventStatuses: string[] = [];
await compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', onEvent: e => eventStatuses.push(e.status ?? 'undefined') }, okReply);
assert.deepEqual(eventStatuses, ['measuring', 'started', 'completed'], '手动压缩按 判定→请求→完成 发三阶段事件');

let finalEvent: { status?: string; beforeTokens: number; afterTokens: number; droppedMessages: number } = { beforeTokens: 0, afterTokens: 0, droppedMessages: 0 };
await compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', onEvent: e => { finalEvent = e as typeof finalEvent; } }, okReply);
assert.ok(finalEvent.beforeTokens > finalEvent.afterTokens, '完成事件报告压缩前后 token 数，且压缩后更少');
assert.equal(finalEvent.droppedMessages, 10 - DEFAULT_KEEP_RECENT, '完成事件带丢弃条数，与规划一致');

const noEvents: string[] = [];
await compactSessionMessages(short, { providerId: 'p', model: 'm', apiKey: 'k', onEvent: e => noEvents.push(e.status ?? '') }, async () => ({ text: 'x' }));
assert.equal(noEvents.length, 0, '不值得压缩时不发任何进度事件（也不会发起请求）');

// ── 请求失败时不留下残缺历史 ──────────────────────────
await assert.rejects(
  () => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k' }, async () => { throw new Error('网络中断'); }),
  /网络中断/,
  '模型请求失败时向上抛错，由调用方保留原会话',
);

// ── 不值得压缩时直接原样返回 ──────────────────────────
let called = false;
const noop = planSessionCompaction(short);
assert.equal(noop.worth, false);
const untouched = await compactSessionMessages(short, { providerId: 'p', model: 'm', apiKey: 'k' }, async () => { called = true; return { text: 'x' }; });
assert.equal(called, false, '不值得压缩时不发起模型请求');
assert.equal(untouched.messages.length, short.length, '不值得压缩时原样返回会话');

// ── 命令注册与展开 ────────────────────────────────────
const settings = getAgentSettings();
const commands = listSlashCommands(settings);
const compact = commands.find(item => item.name === 'compact');
assert.ok(compact, '/compact 已注册为内置命令');
assert.equal(compact?.kind, 'action', '/compact 标记为动作命令');
assert.ok(ACTION_COMMANDS.has('compact'), '动作命令集合包含 compact');
assert.ok(!ACTION_COMMANDS.has('fix'), '普通提示命令不属于动作命令');

const expanded = expandSlashCommand('/compact 重点保留数据库迁移', settings);
assert.equal(expanded.command?.name, 'compact', '/compact 被正确识别');
assert.equal(expanded.args, '重点保留数据库迁移', '压缩关注点被解析出来');
assert.equal(expanded.expanded, '/compact 重点保留数据库迁移', '动作命令不展开成给模型的提示词');

const withArgs = expandSlashCommand('/fix 登录报错', settings);
assert.ok(withArgs.expanded.includes('登录报错'), '普通命令仍然展开参数');
assert.equal(withArgs.command?.kind, undefined, '普通命令没有动作标记');

// ── 停用命令开关仍然生效 ──────────────────────────────
saveAgentSettings({ ...settings, commandsEnabled: false });
assert.equal(listSlashCommands(getAgentSettings()).length, 0, '关闭命令开关后斜杠命令全部停用');
assert.ok(expandSlashCommand('/compact', getAgentSettings()).error, '停用时 /compact 也不再可用');
saveAgentSettings({ ...settings, commandsEnabled: true });

// ── 用量台账：成功只记一次，且按会话归集 ─────────────
const ledgerEntry = (purpose: string, sessionId?: string) => {
  const ledger = parseUsageLedger(storage.get('codeghost.usage-ledger.v1') ?? null);
  return ledger.entries.find(item => item.purpose === purpose && (sessionId === undefined || item.sessionIds[0] === sessionId));
};
const ledgerReply: CompactionRequest = async () => ({
  text: '摘要正文',
  providerId: 'p',
  model: 'm',
  usage: { inputTokens: 10, outputTokens: 5 },
});
storage.delete('codeghost.usage-ledger.v1');
await compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', sessionId: 'sess-success' }, ledgerReply);
let successEntry = ledgerEntry('compaction', 'sess-success');
assert.ok(successEntry, '成功后写入 compaction 用途台账');
assert.equal(successEntry!.requests, 1, '成功只记一次，不双记');
assert.equal(successEntry!.inputTokens, 10, '台账记录输入 token');
assert.equal(successEntry!.outputTokens, 5, '台账记录输出 token');
assert.equal(successEntry!.failures, 0, '成功不产生失败计数');
assert.equal(successEntry!.sessionIds[0], 'sess-success', '台账归集到对应会话');
// 第二次成功合并到同一桶，每次只增一条，不重复记账。
await compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', sessionId: 'sess-success' }, ledgerReply);
successEntry = ledgerEntry('compaction', 'sess-success');
assert.equal(successEntry!.requests, 2, '多次成功合并到同一桶，每次只增一条');

// ── 失败经回调记入台账 ───────────────────────────────
storage.delete('codeghost.usage-ledger.v1');
const failLedgerRequest: CompactionRequest = async (_p, _m, _msgs, _onDelta, _signal, _tools, _apiKey, _onThinking, _level, requestOptions) => {
  requestOptions?.onRequestCompleted?.({ providerId: 'p', model: 'm', probe: false, outcome: 'failure', durationMs: 0 });
  throw new Error('网络中断');
};
await assert.rejects(
  () => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', sessionId: 'sess-fail' }, failLedgerRequest),
  /网络中断/,
  '失败后向上抛错，由调用方保留原会话',
);
const failEntry = ledgerEntry('compaction', 'sess-fail');
assert.ok(failEntry, '失败写入 compaction 用途台账');
assert.equal(failEntry!.failures, 1, '失败计数 +1');
assert.equal(failEntry!.requests, 1, '失败的这次请求也计入请求总数');

// ── 零预算：请求层 beforeRequest 直接拒绝，压缩不发起 ──
const zeroBudget = new TaskUsageBudget(0);
const zeroBudgetRequest: CompactionRequest = async (_p, _m, _msgs, _onDelta, signal, _tools, _apiKey, _onThinking, _level, requestOptions) => {
  await requestOptions?.taskUsageBudget?.beforeRequest(signal);
  return { text: 'x' };
};
await assert.rejects(
  () => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', sessionId: 'sess-zero', taskUsageBudget: zeroBudget }, zeroBudgetRequest),
  /单任务成本已达上限/,
  '零预算时请求层拒绝，压缩未发起',
);
assert.equal(ledgerEntry('compaction', 'sess-zero'), undefined, '零预算未产生成功台账');

storage.delete('codeghost.usage-ledger.v1');
await assert.rejects(() => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', sessionId: 'empty-paid' },
  async () => ({ text: '', usage: { inputTokens: 20, outputTokens: 1 } })), /没有返回摘要/);
assert.equal(ledgerEntry('compaction', 'empty-paid')?.inputTokens, 20, '空摘要仍记录实际上游消耗');
storage.delete('codeghost.usage-ledger.v1');
await compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', sessionId: 'estimated' }, async () => ({ text: '估算摘要' }));
assert.ok(ledgerEntry('compaction', 'estimated')!.inputTokens > 0);
assert.equal(ledgerEntry('compaction', 'estimated')!.estimatedRequests, 1, '无usage明确计估算');
// ── 手动整理必须遵守界面承诺的期限，失败不替换会话 ─────
const beforeDeadline = JSON.stringify(long);
const deadlineEvents: string[] = [];
let requestSignal: AbortSignal | undefined;
let lateResolve: ((value: { text: string }) => void) | undefined;
let requestScope: any;
const timeoutOptions = { providerId: 'p', model: 'm', apiKey: 'k', timeoutMs: 25,
  onEvent: (e: { status?: string }) => deadlineEvents.push(e.status ?? '') };
const timed = compactSessionMessages(long, timeoutOptions, async (_p, _m, _msgs, _delta, signal, _tools, _key, _thinking, _power, scope) => {
  requestSignal = signal;
  requestScope = scope;
  return new Promise(resolve => { lateResolve = resolve; });
});
let observationTimer: ReturnType<typeof setTimeout>;
const timeoutOutcome = await Promise.race([
  timed.then(() => 'resolved', error => error.message as string),
  new Promise<string>(resolve => { observationTimer = setTimeout(() => resolve('STILL_PENDING'), 500); }),
]);
clearTimeout(observationTimer!);
assert.match(timeoutOutcome, /整理超时.*保留原始会话/, '即使传输层不响应取消，手动整理也必须在自己的期限内结束');
assert.equal(requestSignal?.aborted, true, '超时向真实请求发送取消信号');
assert.deepEqual(deadlineEvents, ['measuring', 'started', 'failed'], '失败结束进度，不冒充成功或本地整理');
assert.equal(requestScope?.singleProvider, true, '手动整理只使用所选接入点，不跨供应商切换');
assert.equal(requestScope?.maxOutputTokens, 2000, '摘要输出有独立上限');
assert.equal(requestScope?.remainingRetryMs(), 0, '重试等待不能超出摘要剩余期限');
lateResolve!({ text: '迟到的摘要' });
await new Promise(resolve => setTimeout(resolve, 0));
assert.deepEqual(deadlineEvents, ['measuring', 'started', 'failed'], '迟到成功不能追加完成事件');
assert.equal(JSON.stringify(long), beforeDeadline, '失败和迟到返回均保留全部原始消息');

const cancelled = new AbortController();
const cancelReason = new DOMException('用户停止整理', 'AbortError');
cancelled.abort(cancelReason);
let cancelledCalls = 0;
await assert.rejects(() => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', signal: cancelled.signal }, async () => {
  cancelledCalls++; return { text: '不应请求' };
}), error => error === cancelReason, '已停止时不能发请求');
assert.equal(cancelledCalls, 0);
const failingEvents: string[] = [];
await assert.rejects(() => compactSessionMessages(long, { providerId: 'p', model: 'm', apiKey: 'k', onEvent: e => failingEvents.push(e.status ?? '') }, async () => { throw new Error('HTTP 503'); }), /HTTP 503/);
assert.deepEqual(failingEvents, ['measuring', 'started', 'failed'], '网络失败也结束等待');
console.log('session-compact.test: 全部通过（含期限、取消、迟到响应和原文保护）');
