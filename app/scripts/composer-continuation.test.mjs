import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { ast, awaitEntered, deferred, fixture } from './composer-submission-fixture.mjs';
import * as taskCompletion from '../src/api/taskCompletion.ts';
import { prepareSessionTurn } from '../src/api/sessionTurn.ts';
import { matchesComposerContinuation } from '../src/api/composerContinuation.ts';
import { createContinuationTracker, selectContinuation } from '../src/api/continuationState.ts';
import { projectTaskCompletion } from '../src/api/taskOutcome.ts';
import { collectTaskArtifacts } from '../src/api/artifacts.ts';

const base = { text: '已经完成。', thinking: '', providerId: 'deepseek', model: 'fixture',
  usage: { inputTokens: 0, outputTokens: 0 }, usageByRoute: [], contextTokens: 0,
  switched: false, toolCalls: 0, rejectedCalls: 0, mutated: false };
const declaration = name => {
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = `const ${name} = ${node.initializer.getText(ast)};`;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(found, `${name} must come from Chat`); return found;
};
const code = ts.transpileModule([declaration('continueReason'), declaration('continueTask'),
  'globalThis.chooseContinuation = continueTask;'].join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
}).outputText;

function continuationFixture() {
  const f = fixture();
  const { box } = f;
  const tracker = createContinuationTracker(box.s.id, box.workspacePath);
  tracker.observe({ name: 'write_file', arguments: { path: 'index.html' } },
    { success: true, changed: true, fileChange: { path: 'index.html', existedBefore: false } }, false, true);
  tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['check.cjs'] } },
    { success: false, result: { exit_code: 1 }, error: 'fixture check failed' }, true);
  tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['build.cjs'] } },
    { success: false, result: { exit_code: 1 }, error: 'fixture build failed' }, false);
  const result = tracker.finish({ ...base, delivery: { required: true, changedPaths: ['index.html'] } });
  const message = { id: 'result', t: 'text', text: result.text, runId: 'one:1', taskWorkspacePath: box.workspacePath,
    artifacts: [{ id: 'change:index.html', kind: 'change', status: 'ok', path: 'index.html', title: 'index.html', preview: 'html' }],
    delivery: result.delivery, verification: result.verification };
  Object.assign(box.s, { messages: [{ t: 'user', text: '做个网页' }, message], continuationState: result.continuationState,
    lastVerification: result.verification });
  let focus = 0;
  Object.assign(box, taskCompletion, { matchesComposerContinuation, currentRunKey: 'work:one', sendPreparing: false, workspaceSelecting: false,
    checkpointBusy: false, taskContinuationRef: { current: null },
    setTaskContinuation: value => { box.taskContinuation = value; },
    textareaRef: { current: { focus: () => focus++, scrollIntoView() {} } } });
  vm.runInNewContext(code, box);
  f.edit({ draft: '把按钮改大一点', attachments: [], references: [] });
  box.draft = f.input().draft; box.draftAttachments = []; box.references = [];
  const prepared = [];
  box.prepareSessionTurn = async (input, context, deps) => {
    const turn = await prepareSessionTurn(input, context, { ...deps,
      compact: async () => assert.fail('short fixture must not request model compaction') });
    prepared.push({ input: structuredClone(input), turn }); return turn;
  };
  return { ...f, message, result, prepared, focus: () => focus,
    choose: () => box.chooseContinuation(message, 1),
    setText: text => { f.edit({ draft: text }); box.draft = text; box.currentDraft.current = text; } };
}

test('real click and send preserve task identity, delivered files, failed checks and commands for natural edits', async () => {
  const f = continuationFixture();
  f.choose();
  assert.equal(f.focus(), 1);
  assert.equal(f.users().length, 0, 'choosing must not send');
  assert.equal(f.input().draft, '把按钮改大一点');
  await f.box.send();
  assert.equal(f.users().length, 1);
  assert.equal(f.users()[0].payload.message.references.at(-1).messageId, 'result', '续做显示来源引用');
  assert.equal(f.users()[0].payload.message.references.at(-1).context, 'history', '来源已有正文，不重复注入模型');
  const { turn } = f.prepared[0];
  assert.equal(turn.continuationState?.taskId, f.result.continuationState.taskId);
  assert.deepEqual(turn.continuationState?.delivery, f.result.delivery);
  assert.deepEqual(turn.continuationState?.verification, f.result.verification);
  assert.deepEqual(turn.continuationState?.commands, f.result.continuationState.commands);
  assert.equal(f.box.taskContinuationRef.current, null, 'only submitted input consumes the chosen target');
  const claimed = createContinuationTracker(f.box.s.id, f.box.workspacePath, turn.continuationState)
    .finish({ ...base, delivery: turn.continuationState.delivery });
  assert.equal(claimed.verification.status, 'failed', 'model prose cannot clear the previous failed check');
  assert.equal(projectTaskCompletion(claimed, 0).status, 'pending', '旧验证未恢复时不能显示完成');
  assert.match(projectTaskCompletion(claimed, 0).badge[1], /警告/, '错误以统一警告文案呈现');
  assert.equal(collectTaskArtifacts({ delivery: claimed.delivery, verification: claimed.verification,
    continuation: { state: turn.continuationState, messages: f.box.s.messages,
      sessionId: f.box.s.id, workspacePath: f.box.workspacePath } }).some(item => item.path === 'index.html'), true);
});

test('ordinary natural input without choosing a result remains a separate task', async () => {
  const f = continuationFixture();
  await f.box.send();
  assert.equal(f.prepared[0].turn.continuationState, undefined);
});

for (const text of ['新任务：写另一个函数', '继续开发一个新项目', 'new task: write another function']) {
  test(`an explicit new task overrides the selected result: ${text}`, async () => {
    const f = continuationFixture(); f.choose(); f.setText(text);
    await f.box.send();
    assert.equal(f.prepared[0].turn.continuationState, undefined);
    assert.equal(selectContinuation(f.box.s, text, true), undefined);
  });
}

test('selection is invalid after leaving and returning to a session or workspace, or replacing its result', async () => {
  for (const invalidate of [f => { f.box.sessionEpoch.current.value += 2; },
    f => { f.box.workspaceResolutionRef.current += 2; },
    f => { f.box.s.messages = [f.box.s.messages[0], { ...f.message }]; },
    f => { f.box.s.workspacePath = 'D:/other'; },
    f => { f.box.s.messages.push({ t: 'user', text: '新任务' }); },
    f => { f.box.s.messages.push({ t: 'error', text: '实际执行未完成' }); }]) {
    const f = continuationFixture(); f.choose(); invalidate(f);
    await f.box.send();
    assert.equal(f.prepared[0].turn.continuationState, undefined);
  }
});

test('a submitted continuation does not attach its target to input added during preparation', async () => {
  const f = continuationFixture(); f.choose();
  const original = f.box.prepareSessionTurn; const gate = deferred(); const entered = deferred();
  f.box.prepareSessionTurn = async (...args) => { entered.resolve(); await gate.promise; return original(...args); };
  const pending = f.box.send();
  await awaitEntered(entered.promise, pending, '续做上下文准备');
  const added = { name: 'added.txt', path: 'added.txt' }; const quoted = { text: '后补引用' };
  f.edit({ draft: '后补任务文字', attachments: [added], references: [quoted] });
  gate.resolve(); await pending;
  assert.equal(f.users()[0].payload.message.text, '把按钮改大一点');
  assert.equal(f.prepared[0].turn.continuationState?.taskId, f.result.continuationState.taskId);
  assert.equal(f.input().draft, '后补任务文字');
  assert.deepEqual(f.input().attachments, [added]);
  assert.deepEqual(f.input().references, [quoted]);
  assert.equal(f.box.taskContinuationRef.current, null);
});

test('canceling the selection preserves input and removes the explicit continuation on send', async () => {
  const f = continuationFixture(); f.choose();
  f.box.taskContinuationRef.current = null; f.box.setTaskContinuation(null);
  await f.box.send();
  assert.equal(f.users()[0].payload.message.text, '把按钮改大一点');
  assert.equal(f.prepared[0].turn.continuationState, undefined);
});

test('editing an old message, starting an example or sending queued input does not borrow the selected result', async () => {
  for (const kind of ['editing', 'example', 'queued']) {
    const f = continuationFixture(); f.choose();
    if (kind === 'editing') f.box.editingMessage = { id: 'old-input', sessionId: f.box.s.id, draft: '保存的草稿' };
    if (kind === 'queued') {
      const queued = { id: 'queued', text: '把按钮改大一点', attachments: [], references: [],
        time: '', context: f.box.sendContext, paused: false };
      f.box.queueRef.current = [queued];
      await f.box.send(undefined, queued);
    } else await f.box.send(undefined, undefined, kind === 'example' ? '做个新网页' : undefined);
    assert.equal(f.prepared[0].turn.continuationState, undefined, kind);
    assert.equal(f.users().length, 1, kind);
  }
});

test('a preparation failure retains the selection and evidence for an explicit resend', async () => {
  const f = continuationFixture(); f.choose(); const original = f.box.prepareSessionTurn;
  f.box.prepareSessionTurn = async () => { throw new Error('fixture preparation failed'); };
  await f.box.send();
  assert.equal(f.users().length, 0);
  assert.ok(f.box.taskContinuationRef.current);
  assert.equal(f.input().draft, '把按钮改大一点');
  const error = f.log.find(action => action.type === 'APPEND_SESSION_MESSAGE').payload.message;
  f.box.s.messages.push(error);
  f.box.prepareSessionTurn = original;
  await f.box.send();
  assert.equal(f.users().length, 1);
  assert.equal(f.prepared[0].turn.continuationState?.taskId, f.result.continuationState.taskId);
  assert.deepEqual(f.prepared[0].turn.continuationState?.verification, f.result.verification);
});

test('stopping unsubmitted preparation retains the selection for one explicit resend', async () => {
  const f = continuationFixture(); f.choose();
  const original = f.box.prepareSessionTurn; const gate = deferred(); const entered = deferred();
  f.box.prepareSessionTurn = async (...args) => { entered.resolve(); await gate.promise; return original(...args); };
  const pending = f.box.send();
  await awaitEntered(entered.promise, pending, '续做上下文准备');
  f.box.stop(); await pending;
  assert.equal(f.users().length, 0);
  assert.ok(f.box.taskContinuationRef.current, 'stopped preparation must not consume the selection');
  assert.equal(f.input().draft, '把按钮改大一点');
  gate.resolve(); await new Promise(resolve => setImmediate(resolve));
  f.box.prepareSessionTurn = original;
  await f.box.send();
  assert.equal(f.users().length, 1);
  assert.equal(f.prepared.at(-1).turn.continuationState?.taskId, f.result.continuationState.taskId);
  assert.equal(f.box.taskContinuationRef.current, null);
});
