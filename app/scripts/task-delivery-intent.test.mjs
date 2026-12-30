import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeliveryTracker, needsWorkspaceDelivery, requiresWorkspaceDelivery, updateDeliveryRequirement, workspaceDeliveryIntent } from '../src/api/taskDelivery.ts';
import { VERIFICATION_CONTINUE_PROMPT, PREVIEW_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT,
  DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SUMMARY_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT } from '../src/api/taskFollowupPrompts.ts';
import { projectTaskCompletion } from '../src/api/taskOutcome.ts';
import { taskNeedsDelivery } from '../src/api/taskCompletion.ts';

const developmentRequests = [
  '调研生成报告的方案，然后实现导出功能', '先调研一下，再帮我写个脚本', '研究文档，保存到 README.md',
  'Research options and create a file', '调研一下,修复排序函数',
  '先调研一下，然后在项目里添加登录页面', '调研后把按钮改大一点',
  '帮我做个待办网页', '做一个个人主页', '请做一款小游戏', '做套文件整理工具', '帮我做网页',
  '帮我写段排序代码', '写一段排序算法', '写个排序函数', '写份产品设计文档',
  '把按钮改大一点', '请把字体改小一点', '帮我把首页背景改成白色',
  '解释排序原理，然后帮我写段排序代码', '先分析页面，再帮我做个待办网页',
  '帮我做个分析工具', '帮我做一份产品设计', '把按钮改大一点，并说明有什么影响',
  '帮我做个比较工具', '做份总结文档',
];
for (const request of developmentRequests) {
  test(`明确制作请求需要文件交付：${request}`, () => {
    assert.equal(workspaceDeliveryIntent(request), true);
    const delivery = { required: requiresWorkspaceDelivery(request), changedPaths: [] };
    assert.equal(projectTaskCompletion({ rejectedCalls: 0, delivery }, 0).badge[1], '尚未交付');
    assert.equal(taskNeedsDelivery({ delivery }), true);
    assert.equal(updateDeliveryRequirement(false, request), true);
  });
}

for (const request of [
  '你去调研一下，我需要在本机生成年度报告，看看有哪些工具', '请调研代码优化工具',
  '继续调研一下如何生成文档', 'Research how to build reports',
  '解释一下怎么做个网页', '怎么把按钮改大一点', '帮我分析一下把字体改小的影响',
  '做个网页的步骤是什么？', '把按钮改大有什么影响？', '写段排序代码会怎么运行？',
  '只给我代码，不要保存文件', '帮我做个网页示例', '帮我写段排序代码，但不要写入文件',
  '只提供一个网页方案', '做个比较，说明两种排序算法的区别', '做个解释，说明为什么会出错',
  '做个总结，告诉我本轮完成了什么', '请做个评估', '做个分析',
  '做个比喻说明递归', '做个简单总结', '做个比较看看区别',
  '做个比喻说明排序算法', '帮我做个比较看看两个算法的区别', '做个简单分析说明这个项目',
  '> 帮我做个待办网页\n请解释这条需求', '```text\n帮我写段排序代码\n```\n这句话是什么意思',
  '如果把按钮改大，布局会变吗？',
]) {
  test(`说明、示例和提问不要求文件交付：${request}`, () => {
    assert.equal(requiresWorkspaceDelivery(request), false);
  });
}

test('补充说明不取消原交付要求，明确只回复时仍可解除', () => {
  assert.equal(updateDeliveryRequirement(true, '为什么把按钮改大一点？'), true);
  assert.equal(updateDeliveryRequirement(true, '改为只给我代码，不要保存'), false);
  assert.equal(updateDeliveryRequirement(false, '现在帮我做个待办网页'), true);
  assert.equal(updateDeliveryRequirement(true, SUMMARY_CONTINUE_PROMPT), true);
  assert.equal(updateDeliveryRequirement(false, SUMMARY_CONTINUE_PROMPT), false);
  assert.equal(updateDeliveryRequirement(true, '不要修改依赖文件'), true);
  assert.equal(updateDeliveryRequirement(true, 'Do not forget the tests.'), true);
  assert.equal(workspaceDeliveryIntent('不要修改依赖文件'), undefined);
});

const readOnlyRequests = [
  '检索并读取本项目架构知识，只做总结，不修改文件。',
  '请检查当前文件，不改动任何文件，只输出说明。',
  '实现这个算法，但不写文件，直接在聊天里给代码。',
  '请检索知识库，只做总结。',
  'Inspect the project and summarize, do not modify any files.',
];
const mixedRequests = [
  '不要修改依赖，只修复 src/main.ts。',
  '不要修改依赖文件，只修复 src/main.ts。',
  '只给出诊断结论，再修复排序函数。',
  '先只输出说明，然后创建排序模块。',
  '修复排序函数，然后只给出结论。',
  '检索项目，不修改依赖文件，然后保存修复后的排序函数。',
  'Do not modify dependency files, then fix src/main.ts.',
  '不修改任何文件，然后修复 src/main.ts。',
  '不同模块分别创建测试文件。',
  '只做总结文档，保存到 README.md。',
];
for (const [requests, required] of [[readOnlyRequests, false], [mixedRequests, true]]) {
  for (const request of requests) test('只读限制与混合请求作用域：' + request, () => {
    assert.equal(workspaceDeliveryIntent(request), required);
    assert.equal(updateDeliveryRequirement(false, request), required);
    assert.equal(updateDeliveryRequirement(true, request), required);
    const tracker = createDeliveryTracker({ required: true, changedPaths: ['sort.mjs'], revision: { changedPaths: [] } }, request);
    assert.deepEqual(tracker.snapshot(required).revision, required ? { changedPaths: [] } : undefined);
  });
}

const priorDelivery = { required: true, changedPaths: ['sort.mjs'], createdPaths: ['sort.mjs'] };
for (const request of [VERIFICATION_CONTINUE_PROMPT, PREVIEW_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT,
  DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SUMMARY_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT, '继续修复上述问题', '继续原任务', '为什么选择这个算法？']) {
  test(`复用原成果，不要求重复写入：${request}`, () => {
    const tracker = createDeliveryTracker(priorDelivery, request);
    assert.deepEqual(tracker.snapshot(true), priorDelivery);
    assert.equal(needsWorkspaceDelivery(tracker.snapshot(true)), false);
  });
}

test('新修改独立记账，跨轮不丢失，原文件不被清空', () => {
  const tracker = createDeliveryTracker(priorDelivery, '把排序函数改成降序');
  const saved = tracker.snapshot(true);
  assert.deepEqual(saved.changedPaths, ['sort.mjs']);
  assert.equal(needsWorkspaceDelivery(saved), true);
  const next = createDeliveryTracker(JSON.parse(JSON.stringify(saved)), VERIFICATION_CHECK_PROMPT);
  next.observe({ name: 'read_file', arguments: { path: 'sort.mjs' } }, { success: true });
  next.observe({ name: 'exec_command', arguments: { cmd: 'node' } }, { success: true, result: { exit_code: 0, workspace_changes: { complete: true, total: 0, paths: [] } } });
  assert.equal(needsWorkspaceDelivery(next.snapshot(true)), true, '读取与检查旧文件不能替代修改');
  next.observe({ name: 'replace_text', arguments: { path: 'sort.mjs' } }, { success: true, changed: true, result: 'Replaced 1 occurrence(s)' });
  assert.equal(needsWorkspaceDelivery(next.snapshot(true)), false);
  const again = createDeliveryTracker(next.snapshot(true), '再把排序函数改成升序');
  assert.equal(needsWorkspaceDelivery(again.snapshot(true)), true, '下一项新修改不能借用已完成修改');
  again.requireChanges('只给我代码，不要保存文件');
  assert.equal(again.snapshot(false).revision, undefined);
});

test('无效或撤销的修改不能清除本次交付要求', () => {
  const tracker = createDeliveryTracker(priorDelivery, '添加一个页面');
  for (const [name, result] of [
    ['write_file', { success: false }],
    ['write_file', { success: true, changed: false }],
    ['write_binary_file', { success: true, changed: false }],
    ['replace_text', { success: true, changed: false, result: 'Replaced 1 occurrence(s)' }],
    ['write_file', { success: true }],
    ['write_file', { success: true, result: { cancelled: true } }],
    ['replace_text', { success: true, result: 'Replaced 0 occurrence(s)' }],
    ['exec_command', { success: true, result: { exit_code: 1, workspace_changes: { complete: true, total: 1, paths: ['new.html'] } } }],
  ]) tracker.observe({ name, arguments: { path: 'new.html' } }, result);
  assert.equal(needsWorkspaceDelivery(tracker.snapshot(true)), true);
  tracker.observe({ name: 'write_file', arguments: { path: 'new.html' } }, { success: true, changed: true, fileChange: { path: 'new.html', existedBefore: false } });
  assert.equal(needsWorkspaceDelivery(tracker.snapshot(true)), false);
  const next = createDeliveryTracker(JSON.parse(JSON.stringify(tracker.snapshot(true))));
  next.observe({ name: 'delete_file', arguments: { path: 'new.html' } }, { success: true });
  assert.equal(needsWorkspaceDelivery(next.snapshot(true)), true, '新建后删除不能借用旧成果');
  next.observe({ name: 'write_file', arguments: { path: 'sort.mjs' } }, { success: true, changed: true, fileChange: { path: 'sort.mjs', existedBefore: true } });
  next.observe({ name: 'git_discard_file', arguments: { path: 'sort.mjs' } }, { success: true });
  assert.equal(needsWorkspaceDelivery(next.snapshot(true)), true, '撤销本次修改不能解除交付门');
});

for (const [name, report] of [
  ['batch_replace', { status: 'committed', changed: ['sort.mjs'] }],
  ['exec_command', { exit_code: 0, workspace_changes: { complete: true, total: 1, paths: ['sort.mjs'] } }],
  ['dispatch_subagents', { tasks: [{ status: 'completed', delivery: { changedPaths: ['sort.mjs'] } }] }],
  ['generate_image', { succeeded: [{ path: 'result.png' }] }],
]) test(`本次实际交付沿用既有工具证据：${name}`, () => {
  const tracker = createDeliveryTracker(priorDelivery, '修改成果');
  tracker.observe({ name, arguments: {} }, { success: true, result: report });
  assert.equal(needsWorkspaceDelivery(tracker.snapshot(true)), false);
});

test('真实Agent对日常制作请求的纯文字回复保持尚未交付，判定不追加模型或文件请求', async () => {
  const disk = new Map(); const nativeCalls = []; const hooks = []; const expectedCalls = [];
  Object.assign(globalThis, { localStorage: {
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, value),
    removeItem: key => disk.delete(key),
  } });
  const { createPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
  const invoke = createPersistentKvFixture(async (command, args) => {
    // 任务起止会核对工作区。提供稳定的合成版本，避免误入“版本不可用”的复验分支。
    if (command === 'workspace_code_version' && args.workspacePath === 'D:/fixture/intent')
      return { fingerprint: 'a'.repeat(64), files: 1, scope: 'non-ignored-workspace', capturedAt: 1 };
    nativeCalls.push({ command, args });
    if (command === 'path_exists' && args.path === '.codeghost/permissions.json' && args.workspacePath === 'D:/fixture/intent')
      return { success: true, data: false };
    throw new Error(`Fixture forbids native operation: ${command}`);
  });
  Object.assign(globalThis, { window: { __CODEGHOST_TEST__: true, dispatchEvent: () => true,
    __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } } });
  const { saveModelRoutingConfig } = await import('../src/api/providerConfig.ts');
  saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: ['deepseek'], modelOrder: {} });
  const { getAgentSettings, saveAgentSettings } = await import('../src/api/agentSettings.ts');
  const settings = getAgentSettings();
  saveAgentSettings({ ...settings, projectRulesEnabled: false, hooksEnabled: true,
    hooks: ['task_complete', 'task_error'].map(event => ({ id: event, name: event, event, kind: 'prompt',
      promptText: '记录任务状态', enabled: true, command: '', httpMethod: 'POST', httpHeaders: '',
      mcpServerId: '', mcpToolName: '', mcpArguments: '', agentProfileId: '', timeoutSeconds: 2, failurePolicy: 'continue' })) });
  const { runAgent } = await import('../src/api/agent.ts');
  try {
    for (const [request, required] of [
      ['帮我做个待办网页', true], ['帮我写段排序代码', true], ['把按钮改大一点', true],
      ['解释一下怎么做个网页', false], ['只给我代码，不要保存文件', false],
      ['你去调研一下，我需要在本机生成年度报告，看看有哪些工具', false], ['调研一下，然后在项目里添加登录页面', true],
      ...readOnlyRequests.map(request => [request, false]), ...mixedRequests.map(request => [request, true]),
    ]) {
      let requests = 0; hooks.length = 0;
      const workspacePath = 'D:/fixture/intent';
      const firstTask = !expectedCalls.length;
      expectedCalls.push({ command: 'path_exists', args: { path: '.codeghost/permissions.json', workspacePath, executionMode: undefined } });
      if (firstTask) expectedCalls.push({ command: 'discover_local_components', args: { workspacePath } });
      expectedCalls.push({ command: 'model_trace_policy', args: {} });
      globalThis.fetch = async () => {
        assert.equal(++requests, 1, '交付判断不应额外请求模型');
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '已经完成。' } }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } });
      };
      const result = await runAgent(request, { providerId: 'deepseek', model: 'DeepSeek V3.2', apiKey: 'offline-fixture',
        mode: 'fullauto', workspacePath: 'D:/fixture/intent', maxIterations: 1, autoVerifyAfterEdits: false,
        onHook: hook => hooks.push(hook.event) });
      assert.equal(result.delivery.required, required, request);
      assert.deepEqual(result.delivery.changedPaths, []);
      assert.equal(projectTaskCompletion(result, result.toolCalls).badge[1], required ? '尚未交付' : '已回复', request);
      assert.deepEqual(hooks, [required ? 'task_error' : 'task_complete'], request);
      assert.equal(requests, 1); assert.equal(result.toolCalls, 0);
      if (required) assert.match(result.text, /^尚未交付/);
    }
    assert.deepEqual(nativeCalls, expectedCalls,
      '每轮只核对合成权限和追踪策略，首次查询本机组件，没有凭据、文件内容读取或实际文件操作');
  } finally { saveAgentSettings(settings); }
});
