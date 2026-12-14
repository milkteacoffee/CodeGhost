import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
import { isolateLocalBudgetAdmission } from '../src/__tests__/local-budget-fixture.ts';
isolateLocalBudgetAdmission();

const disk = new Map();
const local = new Map();
let requests = [];
let invoked = [];
let reply;
const invoke = createPersistentKvFixture(async (command) => {
  invoked.push(command);
  if (command === 'get_api_key') return 'fixture-only-key';
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'history_request') return { items: [], snapshot: 'native-budget-fixture', nextOffset: null };
  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  if (command === 'git_list_files') return { success: true, data: [] };
  if (command === 'git_status') return { success: true, data: { branch: 'main', files: [], is_clean: true } };
  if (command === 'read_file') return 'explicit fixture file';
  return null;
}, disk);
globalThis.localStorage = {
  getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, String(value)),
  removeItem: key => local.delete(key), clear: () => local.clear(), key: index => [...local.keys()][index] ?? null,
  get length() { return local.size; },
};
globalThis.window = { __CODEGHOST_TEST__: true, __CODEGHOST_HEADLESS__: true,
  __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, localStorage,
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {},
};
globalThis.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__;
const { runNativeHeadless, initializeNativeCore, flushNativeCore } = await import('../src/api/nativeHeadless.ts');
const { persistentStorage } = await import('../src/api/persistentKv.ts');
const config = await import('../src/api/providerConfig.ts');
const { USAGE_BUDGET_KEY } = await import('../src/api/usageBudget.ts');
const { USAGE_LEDGER_KEY } = await import('../src/api/usageLedger.ts');
const { createHeadlessSession } = await import('../src/api/headlessSession.ts');
const { sessionTurnFixture } = await import('../src/__tests__/sessionTurnFixture.ts');
const request = { prompt: '检查项目', workspace: '/workspace/fixture', outputFormat: 'json', allowWrite: false, maxRounds: 4 };
const run = options => runNativeHeadless(JSON.stringify(request), options);
const toolReply = name => ({ tool_calls: [{ index: 0, id: 'fixture-tool', type: 'function',
  function: { name, arguments: JSON.stringify(name === 'git_status' ? { repo_path: '.' } : { path: 'not-authorized.txt', content: 'forbidden' }) } }] });
const save = async (key, value) => { persistentStorage.setItem(key, JSON.stringify(value)); await flushNativeCore(); };
const compactSession = async () => {
  const session = { ...createHeadlessSession(request), id: 'budget-compact',
    messages: Array.from({ length: 9 }, () => ({ t: 'user', text: '显式合成历史记录' })) };
  await save('codeghost.sessions', { work: [session] });
  return session;
};
const compact = (session, options) => runNativeHeadless(JSON.stringify({ ...request, prompt: '/compact' }),
  { slashCommands: true, sessionId: session.id, ...options });
await initializeNativeCore();

beforeEach(async () => {
  requests = []; invoked = [];
  reply = () => ({ content: '合成任务结束；没有实际运行项目验证。' });
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'qwen', model: 'fixture' }));
  persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ projectRulesEnabled: false,
    hooksEnabled: false, skillsEnabled: false, autoVerifyAfterEdits: false }));
  persistentStorage.setItem('codeghost.sessions', JSON.stringify({ work: [] }));
  persistentStorage.setItem(USAGE_BUDGET_KEY, JSON.stringify({ task: 0 }));
  persistentStorage.setItem(USAGE_LEDGER_KEY, JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 }));
  config.saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://fixture.invalid/v1', protocol: 'openai',
    models: ['fixture'], pricing: { fixture: { inputPerMillion: 1000, outputPerMillion: 1000 } } });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
    cheapModel: { providerId: 'qwen', model: 'fixture' } });
  config.resetProviderFailure('qwen');
  await flushNativeCore();
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    assert.ok(requests.length <= 4, '合成请求数量必须有界');
    const delta = reply(body);
    const payload = { choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 1 } };
    return new Response('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  };
});

test('原生零额度有交互回调时允许一次真实请求层发送', async () => {
  const approvals = [];
  const result = await run({ onApprovalRequest: async approval => { approvals.push(approval); return 'approve'; } });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(requests.length, 1);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].tool.name, 'task_budget_continue');
  assert.equal(approvals[0].highRisk, true);
});

for (const decision of ['reject', 'approve-all']) {
  test('原生预算确认 ' + decision + ' 不授予请求许可', async () => {
    let prompts = 0;
    const result = await run({ onApprovalRequest: async () => { prompts++; return decision; } });
    assert.equal(result.success, false);
    assert.match(result.text, /单任务成本已达上限/);
    assert.equal(prompts, 1);
    assert.equal(requests.length, 0);
  });
}

test('无人值守零额度保持默认拒绝，不自动续额', async () => {
  const result = await run();
  assert.equal(result.success, false);
  assert.match(result.text, /单任务成本已达上限/);
  assert.equal(requests.length, 0);
});

test('零额度两次请求逐次确认，第二次拒绝不重放已完成工具', async () => {
  let prompts = 0;
  reply = () => toolReply('git_status');
  const result = await run({ onApprovalRequest: async () => ++prompts === 1 ? 'approve' : 'reject' });
  assert.equal(result.success, false);
  assert.equal(prompts, 2);
  assert.equal(requests.length, 1);
  assert.equal(invoked.filter(command => command === 'git_status').length, 1);
  assert.ok(result.payload.session.messages.some(message => message.t === 'tools'));
});

test('正额度到限后原地续额，已完成工具只执行一次', async () => {
  await save(USAGE_BUDGET_KEY, { task: 1 });
  let prompts = 0;
  reply = () => requests.length === 1 ? toolReply('git_status') : { content: '检查完成' };
  const result = await run({ onApprovalRequest: async approval => {
    prompts++; assert.equal(requests.length, 1); assert.match(approval.summary, /追加/); return 'approve';
  } });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(prompts, 1);
  assert.equal(requests.length, 2);
  assert.equal(invoked.filter(command => command === 'git_status').length, 1);
});

test('批准预算不能把只读CLI变成文件写入授权', async () => {
  let budgetPrompts = 0;
  reply = () => requests.length === 1 ? toolReply('write_file') : { content: '没有写入权限' };
  await run({ onApprovalRequest: async approval => {
    assert.equal(approval.tool.name, 'task_budget_continue'); budgetPrompts++; return 'approve';
  } });
  assert.equal(budgetPrompts, 2);
  assert.equal(requests.length, 2);
  assert.equal(invoked.filter(command => ['write_file', 'exec_command'].includes(command)).length, 0);
  assert.equal(requests[0].tools.some(tool => tool.function.name === 'write_file'), false);
});

for (const scope of ['daily', 'monthly']) {
  test('原生续额不能绕过 ' + scope + ' 零预算', async () => {
    await save(USAGE_BUDGET_KEY, { task: 0, [scope]: 0 });
    const result = await run({ onApprovalRequest: async () => 'approve' });
    assert.equal(result.success, false);
    assert.match(result.text, /预算已达上限/);
    assert.equal(requests.length, 0);
  });
}

test('准备阶段记忆与主任务共享额度及原生确认，不重新获得初始额度', async () => {
  await save(USAGE_BUDGET_KEY, { task: 1 });
  const session = sessionTurnFixture();
  session.messages = session.messages.map(message => message.t === 'tools' ? message :
    { ...message, text: message.text + ' fixture content'.repeat(220) });
  await save('codeghost.sessions', { work: [session] });
  let prompts = 0;
  const result = await run({ sessionId: session.id, onApprovalRequest: async () => { prompts++; return 'reject'; } });
  assert.equal(result.success, false);
  assert.match(result.text, /单任务成本已达上限/);
  assert.equal(prompts, 1);
  assert.equal(requests.length, 1);
});

test('预算确认时取消，迟到允许不发请求并保留原始会话', async () => {
  const controller = new AbortController();
  let prompts = 0;
  const result = await run({ signal: controller.signal, onApprovalRequest: async () => {
    prompts++; controller.abort(new Error('显式取消预算确认')); return 'approve';
  } });
  assert.equal(result.exitCode, 5);
  assert.equal(prompts, 1);
  assert.equal(requests.length, 0);
});

test('原生compact零额度允许后沿用CAS压缩并只计费一次', async () => {
  const session = await compactSession();
  let prompts = 0;
  const result = await compact(session, { onApprovalRequest: async () => { prompts++; return 'approve'; } });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(prompts, 1);
  assert.equal(requests.length, 1);
  assert.deepEqual(result.payload.session.messages, session.messages);
  assert.equal(result.payload.session.memory.coveredMessages, session.messages.length, '默认compact以交接记忆开启新窗口，原始消息仍完整保留');
  assert.equal(result.payload.session.memory.windowReset, true);
  assert.equal(result.payload.session.memory.throughMessageId, result.payload.session.messages.at(-1).id);
  const ledger = JSON.parse(disk.get(USAGE_LEDGER_KEY));
  assert.equal(ledger.entries.reduce((total, entry) => total + entry.requests, 0), 1);
  assert.equal(ledger.entries[0].purpose, 'compaction');
});

test('原生compact拒绝或无人值守时零网络且原始存储不变', async () => {
  const session = await compactSession();
  const before = disk.get('codeghost.sessions');
  let prompts = 0;
  const rejected = await compact(session, { onApprovalRequest: async () => { prompts++; return 'reject'; } });
  assert.equal(rejected.success, false);
  assert.equal(prompts, 1);
  assert.equal(disk.get('codeghost.sessions'), before);
  const unattended = await compact(session, {});
  assert.equal(unattended.success, false);
  assert.equal(requests.length, 0);
  assert.equal(disk.get('codeghost.sessions'), before);
});

test('未定价请求明确披露，不把未知费用显示成免费', async () => {
  config.saveProviderOverride('qwen', { pricing: {} });
  await flushNativeCore();
  let prompts = 0;
  reply = () => requests.length === 1 ? toolReply('git_status') : { content: '未定价夹具结束' };
  const result = await run({ onApprovalRequest: async approval => {
    prompts++;
    if (prompts === 2) assert.match(approval.summary, /1 次请求未定价/);
    return 'approve';
  } });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(prompts, 2);
  assert.equal(requests.length, 2);
});


test('原生compact审批后存储冲突不覆盖新消息、不重放付费请求', async () => {
  const session = await compactSession();
  const changed = JSON.stringify({ work: [{ ...session, messages: [...session.messages, { t: 'user', text: '其他进程的新消息' }] }] });
  const result = await compact(session, { onApprovalRequest: async () => {
    disk.set('codeghost.sessions', changed); return 'approve';
  } });
  assert.equal(result.exitCode, 6);
  assert.match(result.text, /摘要未覆盖新内容/);
  assert.equal(requests.length, 1);
  assert.equal(disk.get('codeghost.sessions'), changed);
});

test('人工确认期间另一实例收紧日预算，允许任务续额也不能发送', async () => {
  let prompts = 0;
  const result = await run({ onApprovalRequest: async () => {
    prompts++; await save(USAGE_BUDGET_KEY, { task: 0, daily: 0 }); return 'approve';
  } });
  assert.equal(prompts, 1);
  assert.equal(result.success, false);
  assert.match(result.text, /日预算已达上限/);
  assert.equal(requests.length, 0);
});


test('零额度第三次确认仍显示逐请求，不能把增长后的limit当成正额度', async () => {
  let prompts = 0;
  reply = () => requests.length < 3 ? toolReply('git_status') : { content: '三次请求结束' };
  const result = await run({ onApprovalRequest: async approval => {
    prompts++; assert.match(approval.summary, /每次模型请求需要单独确认/); return 'approve';
  } });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(prompts, 3);
  assert.equal(requests.length, 3);
});

test('原生审批异常停止本次执行，不自动批准或重试', async () => {
  let prompts = 0;
  const result = await run({ onApprovalRequest: async () => { prompts++; throw new Error('显式原生审批异常'); } });
  assert.equal(result.success, false);
  assert.match(result.text, /显式原生审批异常/);
  assert.equal(prompts, 1);
  assert.equal(requests.length, 0);
});

test('原生compact确认时取消不发送请求，不覆盖原历史', async () => {
  const session = await compactSession();
  const before = disk.get('codeghost.sessions');
  const controller = new AbortController();
  let prompts = 0;
  const result = await compact(session, { signal: controller.signal, onApprovalRequest: async () => {
    prompts++; controller.abort(new Error('取消压缩预算确认')); return 'approve';
  } });
  assert.equal(result.exitCode, 5);
  assert.equal(prompts, 1);
  assert.equal(requests.length, 0);
  assert.equal(disk.get('codeghost.sessions'), before);
});
