import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

const disk = new Map();
const local = new Map();
let requests = [];
let normalizeOnWrite = false;
const baseInvoke = createPersistentKvFixture(async command => {
  if (command === 'path_exists') return { success: true, data: false };
  if (command === 'get_api_key') return 'fixture-only-key';
  if (command === 'read_project_instructions' || command === 'read_scoped_project_instructions') return [];
  if (command === 'git_list_files') return { success: true, data: [] };
  if (command === 'git_status') return { success: true, data: { branch: 'main', files: [], is_clean: true } };
  return null;
}, disk);
const invoke = async (command, args) => {
  const result = await baseInvoke(command, args);
  if (normalizeOnWrite && command === 'persistent_kv_compare_exchange' && args.key === 'codeghost.sessions' && result.swapped) {
    // 模拟真实Rust历史库：JSON键排序并补历史消息身份，成功回执是规范化后的实际存储。
    const order = value => Array.isArray(value) ? value.map(order) : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, order(value[key])])) : value;
    const saved = JSON.parse(result.currentValue);
    for (const session of saved.work) session.messages.forEach((message, index) => { message.id ??= 'history-fixture-' + index; });
    result.currentValue = JSON.stringify(order(saved)); disk.set(args.key, result.currentValue);
  }
  return result;
};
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
const { runNativeIde } = await import('../src/api/nativeHeadless.ts');
const { persistentStorage } = await import('../src/api/persistentKv.ts');
const { readNativeSession } = await import('../src/api/nativeSession.ts');
const { serializeSessionStorage } = await import('../src/api/sessionPersistence.ts');
const config = await import('../src/api/providerConfig.ts');
const { sessionTurnFixture } = await import('../src/__tests__/sessionTurnFixture.ts');
const slash = String.fromCharCode(92);
const extended = slash + slash + '?' + slash + ['D:', 'workspace', '项目'].join(slash);
const ordinary = 'D:/workspace/项目';
const request = { prompt: '检查历史', workspace: extended, outputFormat: 'json', allowWrite: false, maxRounds: 2 };
const run = (patch = {}, options = {}) => runNativeHeadless(JSON.stringify({ ...request, ...patch }),
  { sessionId: 'shared-session', ...options });
const save = async value => {
  persistentStorage.setItem('codeghost.sessions', serializeSessionStorage(value));
  await flushNativeCore();
};
const fixture = (patch = {}) => ({ ...sessionTurnFixture(), id: 'shared-session', workspacePath: ordinary,
  messages: [{ t: 'user', text: 'EXPLICIT_GUI_HISTORY_MARKER' }], ...patch });
await initializeNativeCore();

beforeEach(async () => {
  normalizeOnWrite = false;
  requests = [];
  persistentStorage.setItem('codeghost.prefs.v1', JSON.stringify({ providerId: 'qwen', model: 'fixture' }));
  persistentStorage.setItem('codeghost.agent-settings.v1', JSON.stringify({ projectRulesEnabled: false,
    hooksEnabled: false, skillsEnabled: false, autoVerifyAfterEdits: false }));
  persistentStorage.setItem('codeghost.usage-budget.v1', '{}');
  persistentStorage.setItem('codeghost.usage-ledger.v1', JSON.stringify({ entries: [], expiredRequests: 0, omittedRequests: 0 }));
  config.saveProviderOverride('qwen', { enabled: true, baseUrl: 'https://fixture.invalid/v1', protocol: 'openai', models: ['fixture'] });
  config.saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {},
    cheapModel: { providerId: 'qwen', model: 'fixture' } });
  config.resetProviderFailure('qwen');
  await save({ work: [fixture()] });
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    assert.ok(requests.length <= 2, '禁止意外重放请求');
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '显式合成结果，未验证真实项目。' },
      finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 1 } }) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } });
  };
});

test('GUI形状持久化会话由原生入口恢复，同ID历史和原路径保留', async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(requests.length, 1);
  assert.ok(JSON.stringify(requests[0]).includes('EXPLICIT_GUI_HISTORY_MARKER'));
  const saved = await readNativeSession('shared-session');
  assert.equal(saved.workspacePath, ordinary);
  assert.equal(saved.messages[0].text, 'EXPLICIT_GUI_HISTORY_MARKER');
  assert.ok(saved.messages.length > 1);
  assert.equal(JSON.parse(disk.get('codeghost.sessions')).work.length, 1);
});

test('原生存储扩展路径会话可用普通路径恢复', async () => {
  await save({ work: [fixture({ workspacePath: extended })] });
  const result = await run({ workspace: ordinary });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal((await readNativeSession('shared-session')).workspacePath, extended);
});

test('跨入口续做保留原任务和未解决证据，不自动标记完成', async () => {
  await save({ work: [fixture({ continuationState: { version: 1, sessionId: 'shared-session', taskId: 'original-task',
    workspace: extended, edits: [], commands: [], unresolved: ['EXPLICIT_UNRESOLVED_EVIDENCE'] } })] });
  const result = await run({ prompt: '继续' });
  assert.equal(result.exitCode, 1, result.text);
  assert.equal(requests.length, 1);
  const saved = await readNativeSession('shared-session');
  assert.equal(saved.continuationState.taskId, 'original-task');
  assert.ok(saved.continuationState.unresolved.includes('EXPLICIT_UNRESOLVED_EVIDENCE'));
});

test('/compact可读取普通路径历史，经同一CAS存回原会话', async () => {
  const messages = Array.from({ length: 9 }, (_, index) => ({ id: `native-history-${index}`, t: 'user', text: `合成消息 ${index}` }));
  await save({ work: [fixture({ messages })] });
  const result = await run({ prompt: '/compact' }, { slashCommands: true });
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(requests.length, 1);
  const saved = await readNativeSession('shared-session');
  assert.equal(saved.workspacePath, ordinary);
  assert.deepEqual(saved.messages, messages);
  assert.equal(saved.memory.coveredMessages, messages.length, '默认整理覆盖旧窗口全部历史，下一轮从交接继续');
  assert.equal(saved.memory.throughMessageId, messages.at(-1).id);
  assert.equal(saved.memory.windowReset, true, '原文留在本地，不再默认回放尾部旧消息');
  requests.length = 0;
  const noMore = await run({ prompt: '/compact' }, { slashCommands: true });
  assert.equal(noMore.exitCode, 0, noMore.text);
  assert.equal(requests.length, 0, '无可整理的早期历史时不发模型请求');
  assert.deepEqual(await readNativeSession('shared-session'), saved);
});

for (const [name, patch] of [['different-directory', { workspacePath: 'D:/workspace/other' }],
  ['archived', { archivedAt: 'archived' }], ['device', { workspacePath: slash + slash + '.' + slash + 'D:' + slash + 'repo' }]]) {
  test('身份拒绝不改存储、零模型请求：' + name, async () => {
    await save({ work: [fixture(patch)] });
    const before = disk.get('codeghost.sessions');
    const result = await run();
    assert.notEqual(result.exitCode, 0);
    assert.equal(requests.length, 0);
    assert.equal(disk.get('codeghost.sessions'), before);
  });
}

test('恢复历史不会扩大默认只读工具权限', async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.text);
  assert.equal(requests[0].tools.some(tool => tool.function.name === 'write_file'), false);
  assert.equal(requests[0].tools.some(tool => tool.function.name === 'exec_command'), false);
});

test('取消时不读取付费响应、不修改原会话', async () => {
  const before = disk.get('codeghost.sessions');
  const controller = new AbortController(); controller.abort();
  const result = await run({}, { signal: controller.signal });
  assert.equal(result.exitCode, 5);
  assert.equal(requests.length, 0);
  assert.equal(disk.get('codeghost.sessions'), before);
});

test('PC会话经IDE完整入口续聊，原历史进入模型并写回同ID；新对话独立', async () => {
  normalizeOnWrite = true;
  const events = [];
  const continued = await runNativeIde(JSON.stringify(request), { sessionId: 'shared-session',
    signal: new AbortController().signal, poll: () => null, emit: event => events.push(event), permissionMode: 'read-only' });
  assert.equal(continued.exitCode, 0, continued.text);
  assert.ok(JSON.stringify(requests[0]).includes('EXPLICIT_GUI_HISTORY_MARKER'));
  assert.equal(events.find(event => event.type === 'result')?.sessionId, 'shared-session');
  const after = await readNativeSession('shared-session');
  assert.equal(after.messages.filter(message => message.t === 'user').length, 2);
  assert.equal(after.status, 'done');
  const freshEvents = [];
  const fresh = await runNativeIde(JSON.stringify({ ...request, prompt: '独立新任务' }), {
    signal: new AbortController().signal, poll: () => null, emit: event => freshEvents.push(event), permissionMode: 'read-only' });
  assert.equal(fresh.exitCode, 0, fresh.text);
  assert.notEqual(freshEvents.find(event => event.type === 'result')?.sessionId, 'shared-session');
  assert.equal((await readNativeSession('shared-session')).messages.length, after.messages.length);
});

for (const mutation of ['rename', 'delete']) {
  test('执行中PC端' + mutation + '不得被插件写回覆盖或复活，模型请求不重放', async () => {
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const saved = JSON.parse(disk.get('codeghost.sessions'));
      if (mutation === 'delete') saved.work = [];
      else saved.work[0].title = '外部PC修改保留';
      disk.set('codeghost.sessions', JSON.stringify(saved));
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '合成回执' }, finish_reason: 'stop' }] })
        + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    const result = await run({}, { sanitizeProviderErrors: false });
    assert.notEqual(result.exitCode, 0);
    assert.equal(requests.length, 1);
    const saved = JSON.parse(disk.get('codeghost.sessions'));
    if (mutation === 'delete') assert.equal(saved.work.length, 0);
    else assert.equal(saved.work[0].title, '外部PC修改保留');
  });
}
