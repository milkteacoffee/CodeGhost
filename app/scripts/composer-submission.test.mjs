import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import { prepareSessionTurn } from '../src/api/sessionTurn.ts';
import { formatPreparationFailure, presentFailure, retryFailureSource } from '../src/api/failurePresentation.ts';
import { ast, deferred, attachment, reference, fixture, awaitEntered } from './composer-submission-fixture.mjs';
import { restoreMessageAttachment } from '../src/api/messageResources.ts';
import { appendFileSnippet } from '../src/api/fileSnippetReference.ts';
import { splitFileSnippetDraft } from '../src/api/fileSnippetDraft.ts';

test('胶囊引用在发送时保留完整选区快照，失败仍保留原草稿', async () => {
  const draft = appendFileSnippet('只修改选中代码', { binding: 'fixture', path: 'D:/fixture/a.php',
    text: '$value = true;', side: 'current', startLine: 82, endLine: 86, revision: 'a'.repeat(64) });
  assert.equal(splitFileSnippetDraft(draft).text, '只修改选中代码');
  const f = fixture({ draft }); f.release(); await f.box.send();
  assert.equal(f.users()[0].payload.message.text, draft.trim());
  assert.equal(f.input().draft, '');
  const rejected = fixture({ draft, apiKey: '' }); await rejected.box.send();
  assert.equal(rejected.users().length, 0); assert.equal(rejected.input().draft, draft);
});

test('异步边界守卫保留成功与拒绝，提前结束和超时均明确失败', async () => {
  await awaitEntered(Promise.resolve(), new Promise(() => {}), '已进入的边界');
  await assert.rejects(awaitEntered(new Promise(() => {}), Promise.resolve(), '目标边界'), /发送提前结束，未进入目标边界/);
  const rejected = new Error('合成发送拒绝');
  await assert.rejects(awaitEntered(new Promise(() => {}), Promise.reject(rejected)), error => error === rejected);
  await assert.rejects(awaitEntered(new Promise(() => {}), new Promise(() => {}), '超时边界', 10), /发送未在10毫秒内进入超时边界/);
});

test('后台下载和下载完成不影响发送，只有开始重启安装才阻止新任务', async () => {
  for (const status of ['idle', 'downloading', 'ready']) {
    const f = fixture(); f.box.updateStatus = status; f.release();
    await f.box.send(); assert.equal(f.users().length, 1, status);
  }
  const f = fixture(); f.box.updateStatus = 'installing';
  await f.box.send();
  assert.equal(f.users().length, 0); assert.equal(f.preparationCalls(), 0); assert.equal(f.workspaceCalls(), 0);
  assert.equal(f.input().draft, '原任务');
  assert.match(f.log.find(item => item.type === 'TOAST').message, /正在重启更新/);
});

test('发送读取全局安全设置，设置不可读时保留输入且不启动任务准备', async () => {
  const f = fixture();
  let reads = 0;
  f.box.getExecutionPreferences = () => { reads++; return { accessScope: 'project', computerEnabled: false }; };
  const pending = f.box.send(); await awaitEntered(f.entered, pending);
  f.release(); await pending;
  assert.equal(reads, 1); assert.equal(f.users().length, 1);
  assert.equal(f.log.filter(item => item.type === 'COMPUTER_SELECTION').length, 0);
  const rejected = fixture();
  rejected.box.getExecutionPreferences = () => { throw new Error('fixture preferences unavailable'); };
  await rejected.box.send();
  assert.equal(rejected.users().length, 0); assert.equal(rejected.preparationCalls(), 0);
  assert.equal(rejected.workspaceCalls(), 0); assert.equal(rejected.input().draft, '原任务');
  assert.match(rejected.log.find(item => item.type === 'TOAST').message, /无法读取安全与权限设置/);
});

test('发送准备期间补写的文字、附件和引用保留，已提交快照不混入后补内容', async () => {
  const f = fixture();
  const pending = f.box.send(); await awaitEntered(f.entered, pending);
  const addedAttachment = attachment('后补附件.txt'); const addedReference = reference('后补引用');
  f.edit({ draft: '下一条尚未发送的需求', attachments: [f.sentAttachment, addedAttachment], references: [f.sentReference, addedReference] });
  f.release(); await pending;
  assert.equal(f.input().draft, '下一条尚未发送的需求');
  assert.equal(f.log.filter(item => item.type === 'CHECKPOINTS').length, 1);
  assert.equal(f.log.filter(item => item.type === 'UPDATE_MODE_SESSION' && 'lastVerification' in item.payload.patch).length, 1, '成功准备后沿用原验证重置');
  assert.deepEqual(f.input().attachments, [addedAttachment]); assert.deepEqual(f.input().references, [addedReference]);
  assert.equal(f.users().length, 1); assert.equal(f.users()[0].payload.message.text, '原任务');
  const savedAttachment = f.users()[0].payload.message.attachments[0];
  assert.equal(savedAttachment.name, '原附件.txt');
  assert.ok(savedAttachment.resourceId, '消息提交引用真实保留的原资源');
  for (const field of ['content', 'path', 'mime']) assert.equal(field in savedAttachment, false, `历史不嵌入原附件字段：${field}`);
  assert.deepEqual(await restoreMessageAttachment(savedAttachment), f.sentAttachment, '真实保存的提交快照可按资源引用恢复');
  assert.deepEqual(f.users()[0].payload.message.references, [f.sentReference]);
  assert.equal(f.box.preparing, false);
});

test('原附件保留失败不读取引用、网页或准备上下文，保留输入并释放发送生命周期', async () => {
  const f = fixture(); const calls = [];
  f.box.retainMessageAttachments = async (items, signal) => {
    assert.equal(items[0], f.sentAttachment, '保留函数收到原输入快照');
    assert.equal(signal, f.controllers[0].signal, '资源保存复用本轮取消信号');
    calls.push('retain');
    throw vm.runInNewContext('new Error("合成消息资源保存失败")', f.box);
  };
  f.box.parseAllReferences = async () => { calls.push('references'); return []; };
  f.box.collectExplicitWebContexts = async () => { calls.push('web'); return { contexts: [], errors: [] }; };
  await assert.doesNotReject(f.box.send());
  assert.deepEqual(calls, ['retain']);
  assert.equal(f.preparationCalls(), 0); assert.equal(f.users().length, 0);
  assert.equal(f.input().draft, '原任务'); assert.equal(f.input().attachments[0], f.sentAttachment);
  assert.equal(f.input().references[0], f.sentReference);
  assert.equal(f.box.preparing, false); assert.equal(f.box.preparingSend.current, null);
  assert.equal(f.box.preparingTurn.current, null); assert.equal(f.box.backgroundWork.getSnapshot().work.length, 0);
  assert.equal(f.log.filter(item => item.type === 'CHECKPOINTS').length, 0);
  assert.equal(f.log.filter(item => item.type === 'UPDATE_MODE_SESSION' && 'lastVerification' in item.payload.patch).length, 0);
  const errors = f.log.filter(item => item.type === 'APPEND_SESSION_MESSAGE' && item.payload.message.t === 'error');
  assert.equal(errors.length, 1); assert.match(errors[0].payload.message.text, /合成消息资源保存失败/);
});

test('发送含未知 JSON token 的草稿时在消息提交和上下文准备前拦截', async () => {
  const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
  const credentialText = JSON.stringify({ config: { token: unknownToken } });
  const f = fixture({ draft: credentialText });
  await f.box.send();
  assert.deepEqual(f.interceptedCredentials, [credentialText]);
  assert.equal(f.preparationCalls(), 0, '拦截发生在上下文准备之前');
  assert.equal(f.users().length, 0, '凭据文本不会成为用户消息');
  assert.equal(f.log.length, 0, '拦截不创建会话、状态更新或任务消息');
  assert.equal(f.workspaceCalls(), 0, '拦截不准备项目文件夹');
  assert.equal(f.apiKeyReads(), 0, '拦截不读取模型凭据');
  assert.equal(f.input().draft, credentialText, '原输入留在独立配置面板可继续处理');
  assert.ok(!JSON.stringify(f.log).includes(unknownToken), '提交日志不包含合成 token');
});

test('发送前检查嵌套 JSON 引用，拦截凭据引用但保留其他引用', async () => {
  const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
  const credentialText = JSON.stringify({ config: { token: unknownToken } });
  const unsafeReference = reference(credentialText);
  const safeReference = reference('仅供本次任务的安全引用');
  const f = fixture({ draft: '安全的原任务' });
  f.edit({ references: [unsafeReference, safeReference] });
  f.box.references = [unsafeReference, safeReference];
  await f.box.send();
  assert.deepEqual(f.interceptedCredentials, [credentialText]);
  assert.equal(f.preparationCalls(), 0, '引用守卫在上下文准备之前拦截');
  assert.equal(f.users().length, 0, '包含凭据引用的任务不会提交');
  assert.equal(f.log.length, 0, '引用拦截不创建任务记录');
  assert.deepEqual(f.input().references, [safeReference], '只从输入移除含凭据的引用');
  assert.equal(f.input().draft, '安全的原任务', '安全任务草稿保持原样');
  assert.ok(!JSON.stringify(f.log).includes(unknownToken), '提交日志不包含合成 token');
});

test('未连接模型时阻止快速开始，且不创建项目文件夹', async () => {
  const f = fixture({ newSession: true });
  f.box.state.model = '';
  f.box.sendContext.state.model = '';
  await assert.doesNotReject(f.box.send(undefined, undefined, '做一个完整网页项目'));
  assert.equal(f.workspaceCalls(), 0);
  assert.equal(f.log.some(item => item.type === 'CREATE_SESSION'), false);
  assert.equal(f.users().length, 0);
  assert.equal(f.log.at(-1).message, '请先连接一个模型，再使用这些示例');
});

test('快速开始遇到未配置密钥时，在建项目目录前打开模型设置', async () => {
  const f = fixture({ newSession: true, apiKey: '', workspacePath: '', workspaceSource: 'none' });
  await assert.doesNotReject(f.box.send(undefined, undefined, '做一个完整网页项目'));
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.workspaceCalls(), 0);
  assert.equal(f.log.some(item => item.type === 'CREATE_SESSION'), false);
  assert.equal(f.log.some(item => item.type === 'APPEND_SESSION_MESSAGE'), false);
  const modelSettings = f.log.find(item => item.type === 'SET' && item.payload.modalModels === true);
  assert.equal(modelSettings.payload.mmProvider, 'fixture');
});

test('未知斜杠和文件路径正常发送，停用命令也不拦截普通内容', async () => {
  const cases = [
    { draft: '/missing' }, { draft: '/' }, { draft: '/fix<bad>' },
    { draft: '/usr/local/project/src/main.ts' },
    { draft: '/forma-frontend-design-studio 从github获取这个项目' },
    { draft: 'https://example.com/project/src' }, { draft: 'C:/Projects/demo' },
    { draft: '/fix 修复登录', commandsEnabled: false },
  ];
  for (const scenario of cases) {
    const scenarioFixture = fixture({ newSession: true, workspacePath: '', workspaceSource: 'none', ...scenario });
    const pending = scenarioFixture.box.send();
    await awaitEntered(scenarioFixture.entered, pending);
    assert.equal(scenarioFixture.workspaceCalls(), 1);
    scenarioFixture.release();
    await pending;
    assert.equal(scenarioFixture.users().length, 1, scenario.draft);
    assert.equal(scenarioFixture.users()[0].payload.message.text, scenario.draft);
    assert.equal(scenarioFixture.log.some(item => item.type === 'TOAST' && item.message.includes('斜杠命令')), false);
  }
});

test('有效内置命令通过前置校验并沿用自动建目录流程', async () => {
  const f = fixture({ newSession: true, draft: '/fix 登录失败', workspacePath: '', workspaceSource: 'none' });
  const pending = f.box.send();
  await awaitEntered(f.entered, pending);
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.workspaceCalls(), 1);
  f.release();
  await pending;
  assert.equal(f.users().length, 1);
  assert.equal(f.users()[0].payload.message.text, '/fix 登录失败');
  assert.equal(f.log.some(item => item.type === 'TOAST' && item.message.includes('斜杠命令')), false);
});

test('全新未选模型时允许输入，在首次发送才提示配置并完整保留草稿', async () => {
  const first = fixture({ newSession: true, apiKey: '', workspacePath: '', workspaceSource: 'none' });
  first.box.state.model = '';
  first.box.sendContext.state.model = '';
  await assert.doesNotReject(first.box.send());
  assert.equal(first.apiKeyReads(), 1);
  assert.equal(first.workspaceCalls(), 0);
  assert.equal(first.preparationCalls(), 0);
  assert.equal(first.users().length, 0);
  assert.equal(first.log.some(item => item.type === 'CREATE_SESSION'), false);
  assert.ok(first.log.some(item => item.type === 'SET' && item.payload.modalModels === true));
  assert.ok(first.log.some(item => item.message?.includes('还没有配置可用模型')));
  assert.equal(first.input().draft, '原任务');
  assert.deepEqual(first.input().attachments, [first.sentAttachment]);
  assert.deepEqual(first.input().references, [first.sentReference]);
  assert.equal(first.box.preparing, false);
});

test('普通首次发送缺少密钥时，在建项目目录前打开模型设置并保留输入', async () => {
  const f = fixture({ newSession: true, apiKey: '', workspacePath: '', workspaceSource: 'none' });
  await assert.doesNotReject(f.box.send());
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.workspaceCalls(), 0);
  assert.equal(f.log.some(item => item.type === 'CREATE_SESSION'), false);
  assert.equal(f.log.some(item => item.type === 'APPEND_SESSION_MESSAGE'), false);
  assert.equal(f.users().length, 0);
  const modelSettings = f.log.find(item => item.type === 'SET' && item.payload.modalModels === true);
  assert.equal(modelSettings.payload.mmProvider, 'fixture');
  assert.equal(f.input().draft, '原任务');
  assert.deepEqual(f.input().attachments, [f.sentAttachment]);
  assert.deepEqual(f.input().references, [f.sentReference]);
});

test('首次发送遇到系统凭据服务失败时不误报未配置、不创建项目或清空草稿', async () => {
  const first = fixture({ newSession: true, workspacePath: '', workspaceSource: 'none' });
  const unavailable = vm.runInNewContext('new Error("隔离凭据服务不可用")', first.box);
  first.box.getApiKey = async () => { throw unavailable; };
  await assert.doesNotReject(first.box.send());
  assert.equal(first.workspaceCalls(), 0);
  assert.equal(first.preparationCalls(), 0);
  assert.equal(first.users().length, 0);
  assert.equal(first.log.some(item => item.type === 'CREATE_SESSION'), false);
  assert.equal(first.log.some(item => item.type === 'SET' && item.payload.modalModels === true), false);
  assert.ok(first.log.some(item => item.message === '隔离凭据服务不可用'));
  assert.equal(first.input().draft, '原任务');
  assert.deepEqual(first.input().attachments, [first.sentAttachment]);
  assert.deepEqual(first.input().references, [first.sentReference]);
  assert.equal(first.box.preparing, false);
});

test('普通首次发送沿用已授权备用连接并复用建目录前读取的密钥', async () => {
  const f = fixture({ newSession: true, apiKey: '', workspacePath: '', workspaceSource: 'none', hasAuthorizedFallback: true });
  const pending = f.box.send();
  await awaitEntered(f.entered, pending);
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.workspaceCalls(), 1);
  f.release();
  await pending;
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.users().length, 1);
});

test('快速开始复用目录准备前读取的密钥，不重复查询凭据库', async () => {
  const f = fixture({ newSession: true, workspacePath: '', workspaceSource: 'none' });
  const pending = f.box.send(undefined, undefined, '做一个待办清单网页，可以添加、完成和删除事项，刷新后保留清单。把文件放在当前项目文件夹并验证功能。', '做一个待办清单');
  await awaitEntered(f.entered, pending);
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.workspaceCalls(), 1);
  assert.equal(f.workspaceName(), '做一个待办清单');
  assert.equal(f.users().length, 0, '用户消息要等上下文准备结束后才提交');
  f.release();
  await pending;
  assert.equal(f.users().length, 1);
  assert.equal(f.apiKeyReads(), 1);
  assert.equal(f.workspaceCalls(), 1);
});

test('输入未变化时正常清空；提交准备失败时不消费草稿', async () => {
  const f = fixture(); const pending = f.box.send(); await awaitEntered(f.entered, pending); f.release(); await pending;
  assert.equal(f.input().draft, ''); assert.equal(f.input().attachments.length, 0); assert.equal(f.input().references.length, 0);
  const failure = fixture(); failure.box.prepareSessionTurn = async () => { throw new Error('fixture preparation failed'); };
  await assert.doesNotReject(failure.box.send(), '准备失败必须在发送处理器内收口');
  assert.equal(failure.input().draft, '原任务'); assert.equal(failure.input().attachments.length, 1);
  assert.equal(failure.users().length, 0); assert.equal(failure.box.preparing, false);
  const finished = failure.log.filter(item => item.type === 'UPDATE_MODE_SESSION').at(-1);
  assert.equal(finished.payload.patch.status, 'err', '不能留下没有运行实例的执行中状态');
  assert.equal(failure.log.filter(item => item.type === 'APPEND_SESSION_MESSAGE' && item.payload.message.t === 'error').length, 1);
});

test('真实上下文准备遇到损坏历史时结束准备状态，保留原记录与草稿', async () => {
  const f = fixture(); const original = { t: 'text', text: '原结果', artifacts: {} };
  f.box.s.messages = [original]; f.box.s.memory = { text: '保留的记忆', turnAt: 0, updatedAt: '', foldedMessages: 0 };
  const before = JSON.stringify(f.box.s);
  f.box.prepareSessionTurn = prepareSessionTurn;
  await assert.doesNotReject(f.box.send());
  assert.equal(f.users().length, 0); assert.equal(f.box.runsRef.current.size, 0);
  assert.equal(f.box.preparingSend.current, null); assert.equal(f.input().draft, '原任务');
  assert.equal(JSON.stringify(f.box.s), before, '损坏记录仍保留，不擅自删历史或重置记忆');
  const ended = f.log.filter(item => item.type === 'UPDATE_MODE_SESSION').at(-1);
  assert.equal(ended.payload.patch.status, 'err'); assert.equal(ended.payload.patch.badge[1], '准备失败');
  assert.ok(f.log.filter(item => item.type === 'UPDATE_MODE_SESSION').every(item => !('lastVerification' in item.payload.patch)), '准备失败不清除原验证');
  assert.equal(f.log.filter(item => item.type === 'CHECKPOINTS').length, 0, '准备失败不丢弃原回滚点');
  const error = f.log.find(item => item.type === 'APPEND_SESSION_MESSAGE' && item.payload.message.t === 'error');
  assert.match(error.payload.message.text, /^任务准备失败，尚未开始执行。/);
  assert.equal(error.payload.id, 'one'); assert.equal(error.payload.message.taskWorkspacePath, 'D:/fixture');
  assert.equal(f.box.queueRef.current.length, 0);
});

test('首次发送准备失败不创建运行实例；用户修正后可明确重发', async () => {
  const f = fixture({ newSession: true });
  f.box.prepareSessionTurn = async () => { throw new Error('first preparation failed'); };
  await assert.doesNotReject(f.box.send());
  const created = f.log.find(item => item.type === 'CREATE_SESSION').payload;
  const updates = f.log.filter(item => item.type === 'UPDATE_MODE_SESSION');
  assert.equal(updates.at(-1).payload.id, created.id); assert.equal(updates.at(-1).payload.patch.status, 'err');
  assert.equal(f.controllers[0].signal.aborted, true); assert.equal(f.box.preparingSend.current, null);
  assert.equal(f.users().length, 0); assert.equal(f.input().draft, '原任务');
  assert.equal(f.input().attachments[0], f.sentAttachment); assert.equal(f.input().references[0], f.sentReference);
  assert.equal(f.box.runsRef.current.size, 0); assert.equal(f.log.filter(item => item.type === 'CREATE_SESSION').length, 1);
  f.box.s = { ...created, status: 'err', messages: [], lastVerification: { status: 'failed' } };
  f.box.sendContext.s = f.box.s; f.box.state.sessionId = created.id; f.box.state.sessions.work = [f.box.s];
  f.box.draftKey = `work:${created.id}`;
  f.box.sessionEpoch.current = { key: f.box.draftKey, value: 2 }; f.box.visibleSessionRef.current.id = created.id;
  f.box.prepareSessionTurn = prepareSessionTurn;
  await f.box.send();
  assert.equal(f.log.filter(item => item.type === 'CREATE_SESSION').length, 1, '明确重发复用原会话');
  assert.equal(f.users().length, 1); assert.equal(f.users()[0].payload.id, created.id);
  assert.equal(f.log.filter(item => item.type === 'CHECKPOINTS').length, 1, '成功准备后才清理旧回滚点');
  assert.equal(f.input().draft, '');
  assert.equal(f.budgets.length, 2, '修正后重新准备创建独立预算，不复用失败准备的预算对象');
  assert.notEqual(f.budgets[0], f.budgets[1]);
  assert.equal(typeof f.budgets[1].bindContinuation, 'function', '真实准备流程使用完整预算合同');
  assert.equal(f.log.filter(item => item.type === 'APPEND_SESSION_MESSAGE' && item.payload.message.t === 'error').length, 1, '重发不应因夹具缺接口再次失败');
});

test('准备失败在切会话后只标记原会话，保留后补输入与编辑来源', async () => {
  for (const switched of [false, true]) {
    const f = fixture({ editing: { id: 'old', sessionId: 'one', draft: '编辑前草稿' } });
    const waiting = deferred(); const entered = deferred();
    f.box.prepareSessionTurn = async () => { entered.resolve(); await waiting.promise; throw new Error('late preparation failure'); };
    const pending = f.box.send(); await awaitEntered(entered.promise, pending, '自定义上下文准备');
    const edit = { id: 'new', sessionId: switched ? 'two' : 'one', draft: '新编辑前草稿' };
    const added = attachment('后补.txt'); const quoted = reference('后补');
    if (switched) { f.box.sessionEpoch.current = { key: 'work:two', value: 2 }; f.box.visibleSessionRef.current.id = 'two'; }
    f.edit({ draft: '失败前补写', attachments: [added], references: [quoted], editing: edit });
    waiting.resolve(); await assert.doesNotReject(pending);
    assert.equal(f.input().draft, '失败前补写'); assert.equal(f.input().attachments[0], added);
    assert.equal(f.input().references[0], quoted); assert.equal(f.input().editing, edit);
    const ended = f.log.filter(item => item.type === 'UPDATE_MODE_SESSION').at(-1);
    assert.equal(ended.payload.id, 'one'); assert.equal(ended.payload.patch.attention, switched);
    assert.equal(ended.payload.patch.status, 'err'); assert.equal(f.controllers[0].signal.aborted, true);
    assert.equal(f.users().length, 0); assert.equal(f.box.preparingSend.current, null);
  }
});

test('准备失败的后台待处理消息仍保留原记录，不自动重发或清当前输入', async () => {
  const f = fixture();
  const queued = { id: 'queued-failure', text: '待处理任务', attachments: [f.sentAttachment], references: [f.sentReference], time: '11:59', context: f.box.sendContext, paused: false };
  f.box.queueRef.current = [queued];
  f.box.prepareSessionTurn = async () => { throw new Error('queued preparation failed'); };
  await assert.doesNotReject(f.box.send(undefined, queued));
  assert.equal(f.box.queueRef.current.length, 1); assert.equal(f.box.queueRef.current[0], queued);
  assert.equal(f.users().length, 0); assert.equal(f.input().draft, '原任务');
  assert.equal(f.input().attachments[0], f.sentAttachment); assert.equal(f.input().references[0], f.sentReference);
  assert.equal(f.box.preparingSend.current, null); assert.equal(f.box.runsRef.current.size, 0);
  assert.equal(f.controllers[0].signal.aborted, true);
});

for (const action of ['withdraw', 'pause']) {
  for (const outcome of ['success', 'failure']) {
    test(`待处理消息准备期间${action === 'withdraw' ? '撤回' : '暂停'}，迟到的${outcome === 'success' ? '成功' : '失败'}不提交或执行`, async () => {
      const f = fixture({ editing: { id: 'editing', sessionId: 'one', draft: '编辑前草稿' } });
      Object.assign(f.box.s, { status: 'err', badge: ['err', '检查失败'], meta: '保留检查失败', model: '原模型',
        startedAt: 'original-start', completedAt: 'original-end', attention: true, turnCount: 4,
        continuationState: { required: true }, lastVerification: { status: 'failed' } });
      const original = structuredClone(f.box.s);
      const queued = { id: 'cancel-during-preparation', text: '待处理任务', attachments: [f.sentAttachment],
        references: [f.sentReference], time: '11:59', context: f.box.sendContext, paused: false };
      f.box.queueRef.current = [queued];
      const prepare = f.box.prepareSessionTurn;
      f.box.prepareSessionTurn = async (...args) => {
        args[2].persist({ turnCount: 5, continuationState: null, memory: { text: '已完成的本地整理' } });
        const result = await prepare(...args);
        if (outcome === 'failure') throw new Error('withdrawn preparation failed');
        return result;
      };
      const pending = f.box.send(undefined, queued); await awaitEntered(f.entered, pending);
      f.box.queueRef.current = action === 'withdraw' ? [] : [{ ...queued, paused: true }];
      f.release(); await assert.doesNotReject(pending);
      assert.equal(f.users().length, 0, '撤回或暂停后不能提交 user 消息');
      assert.equal(f.log.filter(item => item.type === 'CHECKPOINTS').length, 0, '不清理原回滚点');
      assert.equal(f.log.filter(item => item.type === 'APPEND_SESSION_MESSAGE').length, 0, '取消不伪装准备失败');
      assert.equal(f.log.filter(item => item.type === 'UPDATE_MODE_SESSION' && 'lastVerification' in item.payload.patch).length, 0);
      const restored = f.log.filter(item => item.type === 'UPDATE_MODE_SESSION').at(-1).payload;
      assert.equal(restored.mode, 'work'); assert.equal(restored.id, 'one');
      for (const key of ['status', 'badge', 'meta', 'model', 'startedAt', 'completedAt', 'attention', 'turnCount', 'continuationState']) {
        assert.deepEqual(restored.patch[key], original[key], key);
      }
      assert.equal('memory' in restored.patch, false, '已完成的机械整理不回退');
      assert.equal('messages' in restored.patch, false, '不覆盖整理后的历史');
      assert.equal(f.controllers[0].signal.aborted, true, '结束待启动的后台整理');
      assert.equal(f.box.runsRef.current.size, 0); assert.equal(f.box.preparingSend.current, null);
      assert.equal(f.input().draft, '原任务'); assert.equal(f.input().attachments[0], f.sentAttachment);
      assert.equal(f.input().references[0], f.sentReference); assert.equal(f.input().editing.id, 'editing');
      assert.equal(f.box.queueRef.current.length, action === 'withdraw' ? 0 : 1);
      if (action === 'pause') assert.equal(f.box.queueRef.current[0].paused, true);
    });
  }
}

test('旧会话没有持久轮次时，撤回准备后按原用户消息恢复且保留原验证', async () => {
  const f = fixture();
  f.box.s.messages = [{ t: 'user', text: '第一轮' }, { t: 'text', text: '回复' }, { t: 'user', text: '第二轮' }];
  const queued = { id: 'legacy-cancel', text: '不应计入第三轮', attachments: [], references: [],
    time: '11:59', context: f.box.sendContext, paused: false };
  f.box.queueRef.current = [queued];
  const pending = f.box.send(undefined, queued); await awaitEntered(f.entered, pending);
  f.box.queueRef.current = [];
  f.release(); await pending;
  const restored = f.log.filter(item => item.type === 'UPDATE_MODE_SESSION').at(-1).payload.patch;
  assert.equal(restored.turnCount, 2); assert.equal(restored.continuationState, undefined);
  assert.equal('lastVerification' in restored, false); assert.equal(f.box.s.turnCount, undefined);
  assert.equal(f.users().length, 0);
});

test('待处理消息准备期间切换会话，未撤回的消息仍只提交原会话', async () => {
  const f = fixture();
  const queued = { id: 'background-prepare', text: '原会话的待处理任务', attachments: [], references: [],
    time: '11:59', context: f.box.sendContext, paused: false };
  f.box.queueRef.current = [queued];
  const pending = f.box.send(undefined, queued); await awaitEntered(f.entered, pending);
  f.box.sessionEpoch.current = { key: 'work:two', value: 2 };
  f.box.visibleSessionRef.current.id = 'two';
  f.box.queueRef.current = [{ ...queued, starting: true }];
  f.edit({ draft: '另一会话的新草稿' });
  f.release(); await pending;
  assert.equal(f.users().length, 1); assert.equal(f.users()[0].payload.id, 'one');
  assert.equal(f.users()[0].payload.message.text, queued.text);
  assert.equal(f.input().draft, '另一会话的新草稿'); assert.equal(f.box.queueRef.current.length, 0);
});

test('准备失败入口只聚焦现有输入，旧记录、切会话及忙碌时不操作', () => {
  let handler;
  function find(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'handleFailureAction') handler = node.initializer;
    ts.forEachChild(node, find);
  }
  find(ast); assert.ok(handler);
  const actionCode = ts.transpileModule(`const act = ${handler.getText(ast)}; globalThis.act = act;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
  }).outputText;
  for (const condition of ['ready', 'later-message', 'replaced-message', 'other-session', 'archived', 'running', 'preparing', 'old-handler']) {
    const message = { t: 'error', text: formatPreparationFailure('fixture preparation failed') };
    const session = { id: 'one', messages: [message] };
    let focused = 0; let scrolled = 0;
    const box = {
      isArchived: false, sessionSending: false, checkpointOperation: { current: false }, workspaceSelectionPending: { current: false },
      preparingSend: { current: null }, visibleSessionRef: { current: { id: 'one', mode: 'work' } },
      s: session, state: { mode: 'work' }, latestState: { current: { mode: 'work', session } },
      curSession: live => live.session, presentFailure,
      textareaRef: { current: { focus: () => focused++, scrollIntoView: () => scrolled++ } },
      dispatch: () => assert.fail('聚焦不能修改会话或发送'), setDraft: () => assert.fail('聚焦不能替换草稿'),
    };
    if (condition === 'later-message') session.messages.push({ t: 'user', text: '新一轮' });
    if (condition === 'replaced-message') box.latestState.current.session = { ...session, messages: [{ ...message }] };
    if (condition === 'other-session') box.latestState.current.session = { ...session, id: 'two' };
    if (condition === 'archived') box.latestState.current.session = { ...session, archivedAt: 'fixture' };
    if (condition === 'running') box.latestState.current.session = { ...session, status: 'run' };
    if (condition === 'preparing') box.preparingSend.current = Symbol();
    if (condition === 'old-handler') box.visibleSessionRef.current.id = 'two';
    vm.runInNewContext(actionCode, box); box.act(message, 0, 'input');
    assert.equal(focused, condition === 'ready' ? 1 : 0, condition); assert.equal(scrolled, focused);
  }
});

test('准备期间切到另一会话，迟到的提交不能清空目标输入', async () => {
  const f = fixture(); const pending = f.box.send(); await awaitEntered(f.entered, pending);
  f.box.sessionEpoch.current = { key: 'work:two', value: 2 };
  f.box.visibleSessionRef.current = { mode: 'work', id: 'two' };
  f.box.sessionDrafts.current.set('work:one', '原任务');
  f.edit({ draft: '另一会话的草稿', attachments: [attachment('另一附件.txt')], references: [reference('另一引用')] });
  f.release(); await pending;
  assert.equal(f.input().draft, '另一会话的草稿'); assert.equal(f.input().attachments[0].name, '另一附件.txt');
  assert.equal(f.input().references[0].text, '另一引用');
  assert.equal(f.box.sessionDrafts.current.has('work:one'), false, '已发送原文不从缓存复活');
  assert.equal(f.users()[0].payload.id, 'one');
});

test('切走再回来仍保留新草稿，同一消息重新引用或同路径重加附件也保留', async () => {
  const f = fixture(); const pending = f.box.send(); await awaitEntered(f.entered, pending);
  f.box.sessionEpoch.current.value += 2;
  const readded = attachment('原附件.txt'); const requoted = reference('原引用');
  f.edit({ draft: '回来后新写的内容', attachments: [readded], references: [requoted] });
  f.box.sessionDrafts.current.set('work:one', '回来后新写的内容');
  f.release(); await pending;
  assert.equal(f.input().draft, '回来后新写的内容'); assert.deepEqual(f.input().attachments, [readded]);
  assert.deepEqual(f.input().references, [requoted]); assert.equal(f.box.sessionDrafts.current.get('work:one'), '回来后新写的内容');
});

test('准备期间换成新的消息编辑，不清空新编辑内容', async () => {
  const oldEdit = { id: 'old', sessionId: 'one', draft: '' };
  const f = fixture({ editing: oldEdit }); const pending = f.box.send(); await awaitEntered(f.entered, pending);
  const nextEdit = { id: 'new', sessionId: 'one', draft: '编辑前草稿' };
  f.edit({ draft: '新的编辑内容', editing: nextEdit }); f.release(); await pending;
  assert.equal(f.input().draft, '新的编辑内容'); assert.equal(f.input().editing, nextEdit);
  assert.equal(f.users()[0].payload.message.editedFromMessageId, 'old');
});

test('首次发送在界面切换前后完成准备，都只消费原提交内容', async () => {
  for (const transition of [false, true]) {
    const f = fixture({ newSession: true }); const pending = f.box.send(); await awaitEntered(f.entered, pending);
    const created = f.log.find(item => item.type === 'CREATE_SESSION');
    if (transition) {
      f.box.sessionEpoch.current = { key: `work:${created.payload.id}`, value: 2 };
      f.box.visibleSessionRef.current.id = created.payload.id;
      f.box.startingSessionDraft.current = null;
    }
    const added = attachment('新附件.txt'); const quoted = reference('新引用');
    f.edit({ draft: '新会话的下一条需求', attachments: [f.sentAttachment, added], references: [f.sentReference, quoted] });
    f.release(); await pending;
    assert.equal(f.input().draft, '新会话的下一条需求'); assert.deepEqual(f.input().attachments, [added]);
    assert.deepEqual(f.input().references, [quoted]); assert.equal(f.users()[0].payload.id, created.payload.id);
  }
  const f = fixture({ newSession: true }); const pending = f.box.send(); await awaitEntered(f.entered, pending); f.release(); await pending;
  assert.equal(f.input().draft, '', '无后补输入的首条任务正常清空');
});

test('首次发送准备期间切走并回来不消费新的会话输入', async () => {
  const f = fixture({ newSession: true }); const pending = f.box.send(); await awaitEntered(f.entered, pending);
  const created = f.log.find(item => item.type === 'CREATE_SESSION');
  f.box.sessionEpoch.current = { key: `work:${created.payload.id}`, value: 4 };
  f.box.visibleSessionRef.current.id = created.payload.id;
  f.box.startingSessionDraft.current = null;
  f.edit({ draft: '重新进入后的草稿', attachments: [attachment('重加.txt')], references: [reference('重引')] });
  f.release(); await pending;
  assert.equal(f.input().draft, '重新进入后的草稿'); assert.equal(f.input().attachments.length, 1);
  assert.equal(f.input().references.length, 1);
});

test('后台队列自动开始不消费当前输入，重复发送仍只提交一次', async () => {
  const f = fixture(); const queued = { id: 'queued', text: '待处理任务', attachments: [], references: [], time: '11:59', context: f.box.sendContext, paused: false };
  f.box.queueRef.current = [queued]; const pending = f.box.send(undefined, queued); await awaitEntered(f.entered, pending);
  f.release(); await pending; assert.equal(f.input().draft, '原任务'); assert.equal(f.input().attachments.length, 1);
  assert.equal(f.box.queueRef.current.length, 0); assert.equal(f.users()[0].payload.message.text, '待处理任务');
  const direct = fixture(); const first = direct.box.send(); await awaitEntered(direct.entered, first); await direct.box.send(); direct.release(); await first;
  assert.equal(direct.users().length, 1);
});

test('手动整理期间不发送、不消费草稿；正常发送才记入项目输入历史', async () => {
  const busy = fixture(); busy.box.manualCompactionPending.current = true;
  await busy.box.send();
  assert.equal(busy.users().length, 0); assert.equal(busy.input().draft, '原任务');
  assert.equal(busy.preparationCalls(), 0); assert.equal(busy.log.some(item => item.type === 'PROMPT_HISTORY'), false);
  const ready = fixture(); ready.release(); await ready.box.send();
  assert.equal(ready.users().length, 1);
  const history = ready.log.findIndex(item => item.type === 'PROMPT_HISTORY');
  const accepted = ready.log.findIndex(item => item.type === 'APPEND_SESSION_MESSAGE');
  assert.ok(history > accepted && accepted >= 0);
  assert.equal(ready.log[history].text, '原任务'); assert.equal(ready.log[history].workspace, 'D:/fixture');
});
