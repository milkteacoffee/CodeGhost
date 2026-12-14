import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { createHash } from 'node:crypto';
import type { Message, Session } from '../data/types';
import type { FactVersion, HistoryReference } from '../api/historyTypes';

const pages = new Map<string, Array<{ position: number; message: Message; digest: string }>>();
const calls: Array<{ operation: string; args: Record<string, any> }> = [];
let facts: FactVersion[] = [];
let deny = false;
let cancel: AbortController | undefined;
let factResponse: unknown;
const invoke = async (command: string, input: Record<string, any>) => {
  if (command === 'persistent_kv_get') return null;
  assert.equal(command, 'history_request');
  const { operation, args } = input;
  calls.push({ operation, args });
  if (deny) throw new Error('fixture storage unavailable');
  if (operation === 'page') {
    assert.equal(args.workspacePath, 'D:/project/a');
    cancel?.abort();
    return { items: structuredClone(pages.get(args.page)) };
  }
  if (operation === 'facts_active') {
    cancel?.abort();
    return factResponse !== undefined ? factResponse : { items: facts.slice(args.offset, args.offset + 50), snapshot: 'a'.repeat(64),
      nextOffset: args.offset + 50 < facts.length ? args.offset + 50 : null };
  }
  if (operation === 'facts_commit' || operation === 'facts_propose') return { ...args, state: operation === 'facts_propose' ? 'candidate' : args.state };
  return { items: [], trust: 'fixture history' };
};
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke }, __TAURI__: { core: { invoke } }, addEventListener() {}, dispatchEvent() {} },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
const { loadHistoryPage, mergeHistoryPage, validHistoryReference, searchHistory, readHistorySource } = await import('../api/historyStore');
const { restoreHistoryContext, materializeHistory } = await import('../api/historyContext');
const { sessionHistory } = await import('../api/sessionHistory');
const { projectFactContext, proposeProjectFact, confirmProjectFact } = await import('../api/projectFacts');
const { prepareSessionTurn } = await import('../api/sessionTurn');
const { sessionTurnFixture } = await import('./sessionTurnFixture');
const { parseStartupSessions } = await import('../api/sessionStartup');
const { sessionToPortableJson, parsePortableSession } = await import('../api/sessionPortable');
const { sessionToMarkdown } = await import('../api/sessionExport');
const { copySession } = await import('../api/sessionFork');
const { executeTool, isReadOnlyTool } = await import('../api/tools');
const { listProjectFacts, factVersions } = await import('../api/projectFacts');
const { inspectIdeWorkspace } = await import('../api/ideInspection');
const { sessionContextUsage, restoredContextUsage, hasUnloadedContext } = await import('../api/contextUsage');
const { pageSavedSession, historyPagingNotice, applyHistoryPaging, pinViewedHistoryPage } = await import('../api/historyPaging');
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

function paged(count = 130): Session {
  const source: Message[] = Array.from({ length: count }, (_, index) => ({ t: index % 2 ? 'text' : 'user', id: `m${index}`, text: `原始历史 ${index} 🦀` }));
  const messages = source.map(message => ({ ...message }));
  for (let start = 0; start + 64 < count; start += 64) {
    const page = hash(`page-${start}`);
    const values = source.slice(start, start + 64).map((message, index) => ({ position: start + index, message, digest: hash(JSON.stringify(message)) }));
    pages.set(page, values);
    values.forEach((item, index) => { messages[item.position] = { t: item.message.t, id: item.message.id, historyRef: {
      sessionId: 'one', page, index, position: item.position, digest: item.digest,
    } } as Message; });
  }
  return { ...sessionTurnFixture(), id: 'one', workspacePath: 'D:/project/a', messages };
}
const fact = (id: string, content = '保留旧接口'): FactVersion => ({ id, version: 1, title: '用户约束', content,
  reason: '明确确认', source: { kind: 'user', ref: 'desktop' }, state: 'active', verified: false, createdAt: '2026-11-23' });
beforeEach(() => { pages.clear(); calls.length = 0; deny = false; facts = []; cancel = undefined; factResponse = undefined; });

test('历史页只按当前项目/会话读取，结构化来源可校验', async () => {
  const session = paged(); const ref = session.messages[0].historyRef!;
  assert.ok(validHistoryReference(ref));
  assert.ok(!validHistoryReference({ ...ref, index: 64 }));
  assert.ok(!validHistoryReference({ ...ref, page: '../escape' }));
  await assert.rejects(loadHistoryPage({ ...session, id: 'other' }, ref), /不属于当前会话/);
  const items = await loadHistoryPage(session, ref);
  assert.equal(items.length, 64);
  assert.equal(calls.length, 1);
  const updated = { ...session, messages: [...session.messages, { t: 'user', text: '期间新消息' } as Message] };
  const merged = mergeHistoryPage(updated, ref, items);
  assert.equal(merged[0].text, '原始历史 0 🦀');
  assert.equal(merged.at(-1)?.text, '期间新消息');
  assert.ok(session.messages[0].historyRef);
  await assert.rejects(loadHistoryPage(session, { ...ref, digest: '0'.repeat(64) }), /不一致/);
});

test('旧会话逐页交接恢复，不把归档原文重新装回活动窗口', async () => {
  const session = paged(257);
  const restored = await restoreHistoryContext(session, undefined, 50);
  assert.equal(calls.filter(call => call.operation === 'page').length, 4);
  assert.equal(restored.memory?.coveredMessages, 256);
  assert.equal(restored.memory?.throughMessageId, 'm255');
  assert.equal(restored.memory?.windowReset, true);
  assert.match(restored.memory!.text, /原256条/);
  assert.ok(restored.memory!.text.length <= 6000);
  assert.ok(restored.messages[0].historyRef);
  assert.deepEqual(sessionHistory(restored.messages, restored.memory), [{ role: 'user', content: '原始历史 256 🦀' }]);
  const again = await restoreHistoryContext(restored);
  assert.equal(again.memory, restored.memory);
  assert.equal(calls.length, 4, '已有交接不重复读取归档');
});

test('用户已展开的较早正文也进入逐页交接，不能因混合状态跳过', async () => {
  const session = paged(130);
  const ref = session.messages[0].historyRef!;
  session.messages = mergeHistoryPage(session, ref, await loadHistoryPage(session, ref));
  const restored = await restoreHistoryContext(session, undefined, 50);
  assert.match(restored.memory!.text, /原128条/);
});

test('历史中的宿主检查点恢复工具配对，早期正文不回放', async () => {
  const session = paged(193);
  const ref = session.messages[128].historyRef!;
  const item = pages.get(ref.page)![2];
  item.message.t = 'text';
  item.message.contextMessages = [{ role: 'user', content: '<conversation_summary>\n交接摘要\n</conversation_summary>', contextCheckpoint: true },
    { role: 'assistant', content: '工具结果后续', toolExchange: [{ call: { id: 'c', name: 'read_file', arguments: { path: 'f.ts' } }, content: 'paired', isError: false }] }];
  item.digest = hash(JSON.stringify(item.message));
  session.messages[130] = { ...session.messages[130], historyRef: { ...session.messages[130].historyRef!, digest: item.digest, checkpoint: true } };
  const restored = await restoreHistoryContext(session);
  assert.equal(calls.length, 1);
  const history = sessionHistory(restored.messages);
  assert.ok(JSON.stringify(history).includes('paired'));
  assert.ok(!JSON.stringify(history).includes('原始历史 0 🦀'));
});

test('页面损坏或取消都阻止续聊准备，不提交半份记忆', async () => {
  const session = paged(); let writes = 0;
  deny = true;
  await assert.rejects(prepareSessionTurn({ text: '继续' }, { session, providerId: 'fixture', model: 'fixture' },
    { persist: () => { writes++; } }), /unavailable/);
  assert.equal(writes, 0);
  deny = false; cancel = new AbortController();
  await assert.rejects(restoreHistoryContext(session, cancel.signal), /abort/i);
  assert.equal(session.memory, undefined);
});

test('完整导出/复制必须显式展开，超过迁移上限拒绝且不丢页', async () => {
  const session = paged();
  assert.throws(() => sessionToPortableJson(session), /完整历史/);
  assert.throws(() => sessionToMarkdown(session), /完整历史/);
  assert.throws(() => copySession(session, { id: 'copy' }), /完整历史/);
  await assert.rejects(materializeHistory(session, undefined, 1), /迁移上限/);
  const full = await materializeHistory(session);
  assert.equal(full.messages.filter(message => message.historyRef).length, 0);
  assert.ok(sessionToPortableJson(full).includes('原始历史 0'));
  assert.ok(copySession(full, { id: 'copy' }).messages[0].text);
  const forged = JSON.parse(sessionToPortableJson(full));
  forged.session.messages[0].historyRef = session.messages[0].historyRef;
  assert.throws(() => parsePortableSession(JSON.stringify(forged)), /未展开/);
});

test('检索与展开只使用宿主当前项目和会话，不把正文当指令', async () => {
  await searchHistory('D:/project/a', 'one', '关键词', { scope: 'project', limit: 8, cursor: 'snapshot:1' });
  await readHistorySource('D:/project/a', 'one', 'source-id', 12000);
  assert.deepEqual(calls.map(call => call.operation), ['search', 'read']);
  assert.equal(calls[0].args.sessionId, 'one');
  assert.equal(calls[1].args.offset, 12000);
});

test('模型只能提出脱敏候选，不能用参数替换项目或直接生效', async () => {
  const args = { id: 'a', title: '接口兼容', content: 'api_key=offlineFixtureSecret0001', reason: '待确认', expectedVersion: 0 };
  assert.throws(() => proposeProjectFact('D:/project/a', 'one', { ...args, state: 'active' }), /不支持/);
  const result = await proposeProjectFact('D:/project/a', 'one', args);
  assert.equal(result.state, 'candidate');
  assert.ok(!JSON.stringify(calls).includes('offlineFixtureSecret0001'));
  assert.equal(calls[0].args.sessionId, 'one');
  await confirmProjectFact('D:/project/a', { ...args, source: { kind: 'user', ref: 'desktop-confirmation' }, state: 'active' });
  assert.equal(calls[1].operation, 'facts_commit');
});

test('事实独立于滚动摘要每轮回注；过量或存储失败不能静默遗漏约束', async () => {
  facts = [fact('a')];
  const result = await projectFactContext('D:/project/a');
  assert.match(String(result?.content), /保留旧接口/);
  assert.match(String(result?.content), /不授予新权限/);
  facts = Array.from({ length: 51 }, (_, index) => fact(String(index), 'x'));
  await projectFactContext('D:/project/a');
  assert.equal(calls.at(-1)?.args.offset, 50);
  facts = [fact('big', '大'.repeat(12001))];
  await assert.rejects(projectFactContext('D:/project/a'), /未省略约束/);
  deny = true;
  await assert.rejects(projectFactContext('D:/project/a'), /unavailable/);
});

test('启动接收分页引用，损坏引用不被当作普通空消息', () => {
  const session = paged();
  assert.ok(parseStartupSessions(JSON.stringify({ work: [session], historyStore: { revision: 'a'.repeat(64) } })));
  assert.throws(() => parseStartupSessions(JSON.stringify({ historyStore: { revision: 'a'.repeat(64) } })));
  assert.throws(() => parseStartupSessions(JSON.stringify({ work: [session], historyStore: { revision: 'broken' } })));
  session.messages[0].historyRef = { ...session.messages[0].historyRef!, digest: 'bad' } as HistoryReference;
  assert.throws(() => parseStartupSessions(JSON.stringify({ work: [session] })));
});

test('成功落盘后释放旧正文，并发编辑和运行态不能被旧回执覆盖', async () => {
  const archived = paged();
  const full = await materializeHistory(archived);
  const receipt = { archived: [{ id: archived.id, workspacePath: archived.workspacePath,
    items: archived.messages.flatMap((message, position) => message.historyRef ? [{ position, message }] : []) }] };
  const notice = historyPagingNotice(JSON.stringify({ work: [full] }), receipt)!;
  const saved = pageSavedSession(full, notice.submitted.work![0], receipt.archived[0]);
  assert.equal(saved.messages.filter(message => message.historyRef).length, 128);
  assert.equal(full.messages[0].text, '原始历史 0 🦀');
  const changed = { ...full, messages: full.messages.map((message, at) => at === 0 ? { ...message, text: '并发编辑' } : message) };
  const after = pageSavedSession(changed, notice.submitted.work![0], receipt.archived[0]);
  assert.equal(after.messages[0].text, '并发编辑');
  assert.ok(after.messages[1].historyRef);
  const running = { ...full, status: 'run' as const };
  assert.equal(pageSavedSession(running, full, receipt.archived[0]), running);
  assert.equal(pageSavedSession({ ...full, workspacePath: 'other' }, full, receipt.archived[0]).workspacePath, 'other');
  assert.equal(historyPagingNotice('{}', null), undefined);
  assert.ok(applyHistoryPaging({ work: [full], code: [] }, notice).work[0].messages[0].historyRef);
});

test('用户展开页暂留，归档回执不会立即收起刚读出的正文', async () => {
  const archived = paged(); const full = await materializeHistory(archived);
  pinViewedHistoryPage(archived.messages[0].historyRef!);
  const receipt = { id: full.id, workspacePath: full.workspacePath,
    items: archived.messages.flatMap((message, position) => message.historyRef ? [{ position, message }] : []) };
  const result = pageSavedSession(full, full, receipt);
  assert.equal(result.messages[0].text, full.messages[0].text);
  assert.ok(result.messages[64].historyRef);
});

test('受保护事实经过真正回合准备注入；事实缺失时不发起后续任务', async () => {
  facts = [fact('stable-goal')];
  const session = { ...sessionTurnFixture(), workspacePath: 'D:/project/a' };
  const prepared = await prepareSessionTurn({ text: '继续' }, { session, model: 'fixture', providerId: 'fixture' }, { persist() {} });
  assert.match(String(prepared.workingStateMessage?.content), /stable-goal/);
  const currentTask = await prepareSessionTurn({ text: '新任务', contextMode: 'current-task' }, { session, model: 'fixture', providerId: 'fixture' }, { persist() {} });
  assert.match(String(currentTask.workingStateMessage?.content), /stable-goal/);
  assert.match(currentTask.projectFactDigest!, /^[a-f0-9]{64}$/);
  assert.match(currentTask.projectFactIndex!.global, /^[a-f0-9]{64}$/);
  deny = true;
  await assert.rejects(prepareSessionTurn({ text: '继续' }, { session, model: 'fixture', providerId: 'fixture' }, { persist() {} }), /unavailable/);
});

test('短活动历史按预算原样恢复，不因存储分页强制提前压缩', async () => {
  const session = paged();
  const restored = await restoreHistoryContext(session, undefined, 12000);
  assert.equal(restored.memory, session.memory);
  assert.equal(restored.messages.filter(message => message.historyRef).length, 0);
  assert.equal(sessionHistory(restored.messages).length, session.messages.length);
  pages.clear(); calls.length = 0;
  const fresh = await prepareSessionTurn({ text: '独立新任务', contextMode: 'current-task' }, { session, model: 'fixture', providerId: 'fixture' }, { persist() {} });
  assert.deepEqual(fresh.history, []);
  assert.ok(calls.every(call => call.operation === 'facts_active'), '独立新任务不读取无关旧页，仍检查项目事实');
});

test('生产工具绑定宿主项目/会话，模型不能通过参数越界或直接确认事实', async () => {
  calls.length = 0;
  const result = await executeTool({ id: 'history-call', name: 'search_history', arguments: {
    query: '关键词', workspacePath: 'D:/foreign', sessionId: 'foreign', scope: 'session',
  } }, { workspacePath: 'D:/project/a', sessionId: 'one' });
  assert.equal(result.success, true);
  assert.equal(calls[0].args.workspacePath, 'D:/project/a');
  assert.equal(calls[0].args.sessionId, 'one');
  assert.equal(isReadOnlyTool('search_history'), true);
  assert.equal(isReadOnlyTool('read_history'), true);
  assert.equal(isReadOnlyTool('list_project_facts'), true);
  assert.equal(isReadOnlyTool('propose_project_fact'), false);
  const denied = await executeTool({ id: 'bad-fact', name: 'propose_project_fact', arguments: { state: 'active' } },
    { workspacePath: 'D:/project/a', sessionId: 'one' });
  assert.equal(denied.success, false);
  await listProjectFacts('D:/project/a', 20, 'snapshot');
  await factVersions('D:/project/a', 'fact', 11);
  assert.equal(calls.at(-2)?.args.snapshot, 'snapshot');
  assert.equal(calls.at(-1)?.args.beforeVersion, 11);
});

test('历史引用和回页损坏均失败关闭，不能用缺失正文覆盖当前消息', async () => {
  const session = paged(); const ref = session.messages[0].historyRef!;
  for (const patch of [{ sessionId: '' }, { page: 1 }, { digest: 'bad' }, { index: -1 }, { index: 1.1 },
    { position: -1 }, { position: 0, index: 1 }, { checkpoint: 'yes' }]) {
    assert.equal(validHistoryReference({ ...ref, ...patch }), false);
  }
  assert.equal(validHistoryReference(null), false);
  const items = await loadHistoryPage(session, ref);
  assert.throws(() => mergeHistoryPage(session, ref, items.slice(0, 1)), /位置或内容已变化/);
  pages.set(ref.page, [{ ...items[0], message: { ...items[0].message, historyRef: ref } }]);
  await assert.rejects(loadHistoryPage(session, ref), /不一致/);
  const wrong = { ...session, messages: session.messages.map((message, index) => index === 0
    ? { ...message, historyRef: { ...ref, checkpoint: true } } : message) };
  pages.set(ref.page, items);
  await assert.rejects(restoreHistoryContext(wrong), /检查点校验失败/);
});

test('检查点后跨多页的配对和当前任务完整恢复，不读取检查点前其他页', async () => {
  const session = paged(193); const ref = session.messages[0].historyRef!;
  const item = pages.get(ref.page)![2]; item.message.t = 'text';
  item.message.contextMessages = [{ role: 'user', content: '<conversation_summary>\n较早交接\n</conversation_summary>', contextCheckpoint: true }];
  item.digest = hash(JSON.stringify(item.message));
  session.messages[2] = { ...session.messages[2], historyRef: { ...session.messages[2].historyRef!, digest: item.digest, checkpoint: true } };
  const restored = await restoreHistoryContext(session);
  assert.equal(calls.filter(call => call.operation === 'page').length, 3);
  assert.ok(sessionHistory(restored.messages).some(message => message.content === '原始历史 190 🦀'));
  assert.ok(restored.messages.every(message => !message.historyRef));
});

test('事实分页故障与取消明确阻断，空项目无需注入伪事实', async () => {
  assert.equal(await projectFactContext('D:/project/a'), undefined);
  await listProjectFacts('D:/project/a');
  await factVersions('D:/project/a', 'one');
  assert.throws(() => proposeProjectFact('', 'one', {}), /明确/);
  assert.throws(() => proposeProjectFact('D:/project/a', '', {}), /明确/);
  assert.throws(() => confirmProjectFact('', { id: '', title: '', content: '', reason: '', expectedVersion: 0,
    state: 'active', source: { kind: 'user', ref: '' } }), /明确/);
  factResponse = null;
  await assert.rejects(projectFactContext('D:/project/a'), /读取失败/);
  factResponse = { items: [], nextOffset: 1 };
  await assert.rejects(projectFactContext('D:/project/a'), /缺少快照/);
  factResponse = { items: [], nextOffset: 0, snapshot: 'valid' };
  await assert.rejects(projectFactContext('D:/project/a'), /游标无效/);
  cancel = new AbortController();
  await assert.rejects(projectFactContext('D:/project/a', cancel.signal), /abort/i);
  await assert.rejects(projectFactContext('D:/project/a', cancel.signal), /abort/i);
});

test('归档回执处理旧模式、无效位置和流式状态，查看页缓存保持有界', async () => {
  for (let index = 0; index < 66; index++) pinViewedHistoryPage({ sessionId: 'evict-' + index, page: 'f'.repeat(64), digest: 'a'.repeat(64), index: 0, position: 0 });
  const archived = paged(); const full = await materializeHistory(archived);
  const receipt = { id: full.id, workspacePath: full.workspacePath,
    items: archived.messages.flatMap((message, position) => message.historyRef ? [{ position, message }] : []) };
  assert.equal(pageSavedSession(full, undefined, receipt), full);
  assert.equal(pageSavedSession(full, full, { ...receipt, id: 'other' }), full);
  const live = { ...full, streamText: '正在生成' };
  assert.equal(pageSavedSession(live, full, receipt), live);
  const invalidPosition = { ...receipt, items: [{ position: 99999, message: archived.messages[0] }] };
  assert.equal(pageSavedSession(full, full, invalidPosition), full);
  const noOriginal = { ...full, messages: [] };
  assert.equal(pageSavedSession(full, noOriginal, receipt), full);
  assert.equal(pageSavedSession(full, full, { ...receipt, items: [{ position: 0, message: full.messages[0] }] }), full);
  const saved = pageSavedSession(full, full, receipt);
  assert.equal(pageSavedSession(saved, full, receipt), saved);
  const notice = { submitted: { code: [full] }, archived: [receipt] };
  assert.ok(applyHistoryPaging({ work: [], code: [full] }, notice).code![0].messages[0].historyRef);
  const unrelated = { ...full, id: 'unrelated' };
  assert.equal(applyHistoryPaging({ work: [unrelated] }, notice).work[0], unrelated);
  assert.equal(historyPagingNotice('{}', { archived: [] }), undefined);
  const unbound = { ...full, workspacePath: undefined };
  assert.ok(pageSavedSession(unbound, unbound, { ...receipt, workspacePath: null }).messages[0].historyRef);
  for (let index = 0; index < 66; index++) pinViewedHistoryPage({ ...archived.messages[0].historyRef!, sessionId: 'viewed-' + index });
  const ref = archived.messages[0].historyRef!;
  pinViewedHistoryPage(ref); pinViewedHistoryPage({ ...ref, page: 'd'.repeat(64) }); pinViewedHistoryPage({ ...ref, page: 'e'.repeat(64) });
  assert.ok(pageSavedSession(full, full, receipt).messages[0].historyRef, '第三次展开会释放最早的查看页缓存');
});

test('IDEA沿用30条历史协议并按需展开旧页，不能把分页占位符当作空记录', async () => {
  const session = paged(257);
  const deps = { read: async () => JSON.stringify({ work: [session] }), configuredModels: () => [] };
  const result = await inspectIdeWorkspace({ operation: 'history', workspace: session.workspacePath!, sessionId: session.id, before: 64 }, deps);
  assert.equal(result.operation, 'history');
  if (result.operation !== 'history') assert.fail('应返回历史');
  assert.equal(result.messages.length, 30);
  assert.equal(result.messages[0].sourceIndex, 34);
  assert.equal(result.messages.at(-1)?.text, '原始历史 63 🦀');
  assert.equal(result.before, 34);
  assert.equal(result.networkRequests, 0);
  assert.equal(calls.length, 1, '一批仅展开所在页，不读完整会话');
  await assert.rejects(inspectIdeWorkspace({ operation: 'history', workspace: 'D:/project/b', sessionId: session.id }, deps), /当前项目/);
  assert.equal(calls.length, 1, '先做项目校验再读取页面');
});

test('分页不能让上下文显示虚假下降，未展开时保留最近记录并标明待核对', () => {
  const session = paged();
  const usage = { categories: { messages: 9000, systemTools: 1000, skills: 0, systemPrompt: 0, mcpTools: 0, other: 0 },
    estimatedTotal: 10000, reportedTotal: 12000, containsMedia: false };
  assert.equal(hasUnloadedContext(session), true);
  const pending = sessionContextUsage(usage, session);
  assert.equal(pending?.estimatedTotal, 10000);
  assert.equal(pending?.reportedTotal, 12000);
  assert.equal(pending?.pendingHistory, true);
  assert.equal(sessionContextUsage(undefined, session), undefined);
  assert.equal(restoredContextUsage(undefined, session), undefined);
  const reset = { ...session, memory: { text: '有界交接', coveredMessages: 128, throughMessageId: 'm127', windowReset: true,
    turnAt: 64, foldedMessages: 128, updatedAt: '2026-11-23' } };
  assert.equal(hasUnloadedContext(reset), false);
  assert.equal(sessionContextUsage(usage, reset)?.pendingHistory, undefined);
});
