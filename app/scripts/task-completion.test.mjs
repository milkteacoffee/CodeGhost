import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../src/__tests__/ssr-css-loader.ts';
import { createRequire, registerHooks } from 'node:module';
registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import React, { createElement } from 'react';
globalThis.React = React;
import { canUndoTask, isLatestTaskResult, taskPreviewUrl, taskPreview, checkTaskPreview, primaryTaskArtifact, scriptRunHint, taskWorkspacesOverlap, verificationContinuationReason, taskFollowupReason, taskFollowupPrompt, taskVerification, taskNeedsDelivery, VERIFICATION_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT, PREVIEW_CONTINUE_PROMPT, DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT, SUMMARY_CONTINUE_PROMPT, taskScriptArtifact, taskPreviewAvailability } from '../src/api/taskCompletion.ts';
import { deliverySummary } from '../src/api/taskDelivery.ts';
import { continuationReference } from '../src/api/messageQuote.ts';
import { collectTaskArtifacts } from '../src/api/artifacts.ts';
import { taskInterruption, taskInterruptionText, taskOutcome, projectTaskCompletion } from '../src/api/taskOutcome.ts';
import { serializeSessionStorage } from '../src/api/sessionPersistence.ts';
import { createContinuationTracker } from '../src/api/continuationState.ts';
import { prepareSessionTurn } from '../src/api/sessionTurn.ts';
import { startProcess, liveProcessHandle, getProcessStatus } from '../src/api/processes.ts';

let assertions = 0;
const eq = (actual, expected, message) => { assertions++; assert.deepEqual(actual, expected, message); };
eq(taskWorkspacesOverlap('C:\\work\\app', 'c:/work/app'), true);
eq(taskWorkspacesOverlap('C:/work', 'C:/work/app'), true);
eq(taskWorkspacesOverlap('C:/work/app', 'C:/work'), true);
eq(taskWorkspacesOverlap('C:/work/app', 'C:/work/app2'), false);
eq(taskWorkspacesOverlap('', 'C:/work'), false);
const user = { t: 'user', text: '做网页' };
const result = { t: 'text', runId: 'session:1', text: '完成' };
eq(isLatestTaskResult([user, result], 1), true);
eq(isLatestTaskResult([user, { ...result, runId: undefined }], 1), false);
eq(isLatestTaskResult([user, result], -1), false);
for (const next of ['user', 'text', 'agent', 'error', 'plan']) {
  eq(isLatestTaskResult([user, result, { t: next }], 1), false);
}
eq(isLatestTaskResult([user, result, { t: 'activity' }], 1), true);
const allowed = { latest: true, archived: false, busy: false, messageRunId: 'session:1', checkpointTaskRunId: 'session:1', hasPaths: true };
eq(canUndoTask(allowed), true);
for (const patch of [{ latest: false }, { archived: true }, { busy: true }, { hasPaths: false }, { messageRunId: undefined }, { checkpointTaskRunId: undefined }, { checkpointTaskRunId: 'session:2' }]) {
  eq(canUndoTask({ ...allowed, ...patch }), false);
}
const lifecycleSnapshot = { id: 'preview-completion', pid: 81, running: true, exit_code: null, stdout: '', stderr: '', pty: false, rows: null, cols: null };
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
globalThis.window = { __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async (command, args) => {
  if (command === 'history_request') {
    assert.equal(args.operation, 'facts_active');
    assert.equal(args.args.workspacePath, 'D:/project');
    return { items: [], snapshot: 'task-completion-fixture', nextOffset: null };
  }
  if (command === 'start_process' || command === 'process_status') return { ...lifecycleSnapshot };
  throw new Error(`Unexpected fixture native call: ${command}`);
}) } };
const taskNativeFixture = window.__TAURI_INTERNALS__.invoke;
await startProcess('fixture', [], undefined, false, undefined, undefined, 'D:/project');
const activity = (...entries) => ({ t: 'activity', activity: { workspacePath: 'D:/project', entries } });
const entry = url => ({ status: 'completed', previewUrl: url, processHandle: liveProcessHandle(lifecycleSnapshot.id) });
const previewResult = { ...result, taskWorkspacePath: 'D:/project' };
eq(taskPreviewUrl([user, activity(entry('http://0.0.0.0:5173')), previewResult], 2), 'http://127.0.0.1:5173/');
eq(taskPreviewUrl([user, activity(entry('http://localhost:5173/a'), entry('http://localhost:8080/b')), previewResult], 2), 'http://localhost:8080/b');
for (const url of ['https://example.com', 'http://192.168.1.2:5173', 'file:///c:/x.html', 'http://user:password@localhost:5173']) {
  eq(taskPreviewUrl([user, activity(entry(url)), previewResult], 2), undefined);
}
eq(taskPreviewUrl([user, activity({ ...entry('http://localhost:5173'), status: 'failed' }), result], 2), undefined);
eq(taskPreviewUrl([user, activity(entry('http://localhost:5173')), result, user, { ...result, runId: 'session:2' }], 4), undefined);
eq(taskPreviewUrl([{ ...result, text: 'http://localhost:5173' }], 0), undefined);
const artifact = (path, preview = 'text', status = 'ok', detail = '写入') => ({ id: path, kind: 'change', path, title: path, status, preview, detail });
const html = artifact('index.html', 'html');
const script = artifact('run.py');
eq(primaryTaskArtifact([artifact('README.md', 'markdown'), script, html]), html);
eq(primaryTaskArtifact([artifact('README.md', 'markdown'), script]), script);
const java = artifact('src/Sorts.java', 'text');
eq(primaryTaskArtifact([artifact('README.md', 'markdown'), java]), java, 'Java 源码优先作为可打开产物');
eq(primaryTaskArtifact([artifact('bad.html', 'html', 'failed'), artifact('gone.html', 'html', 'ok', '删除'), artifact('dir.html', 'html', 'ok', '新建目录')]), undefined);
eq(primaryTaskArtifact([artifact('pending.html', 'html', 'pending')]), undefined);
eq(primaryTaskArtifact([artifact('binary.exe', 'none')]), undefined);
eq(scriptRunHint('run.cmd')?.includes('双击'), true);
eq(scriptRunHint('run.py')?.includes('Python'), true);
eq(scriptRunHint('run.mjs')?.includes('Node.js'), true);
eq(scriptRunHint('run.ps1')?.includes('现有任务流程'), true);
eq(scriptRunHint('run.sh')?.includes('现有任务流程'), true);
eq(scriptRunHint('index.html'), undefined);
eq(taskScriptArtifact([script]), script);
for (const path of ['run.py', 'run.PYW', 'run.js', 'run.MJS', 'run.cjs']) {
  eq(taskScriptArtifact([artifact(path)])?.path, path);
}
for (const items of [[], [html, script], [artifact('run.py', 'text', 'failed')], [artifact('run.py', 'text', 'pending')],
  [{ ...script, kind: 'deletion' }], [{ ...script, kind: 'directory' }], [artifact('run.py', 'text', 'ok', '删除文件')],
  [artifact('run.ts')], [artifact('run.sh')]]) eq(taskScriptArtifact(items), undefined);
const failedResult = { ...result, taskWorkspacePath: 'D:/project', verification: { status: 'failed', command: 'npm test', exitCode: 0, diagnosticPreview: ['输出不完整，不能判定通过'] } };
const continuation = { messages: [user, failedResult], index: 1, workspacePath: 'd:\\project', archived: false, busy: false,
  draft: '', attachments: 0, references: 0, editing: false, configuring: false, queued: false };
eq(verificationContinuationReason(continuation), undefined, '退出码为0不能覆盖失败结论');
for (const patch of [{ archived: true }, { busy: true }, { draft: '保留我的草稿' }, { attachments: 1 }, { references: 1 },
  { editing: true }, { configuring: true }, { queued: true }, { workspacePath: '' }, { workspacePath: 'D:/project/child' },
  { messages: [user, { ...failedResult, taskWorkspacePath: undefined }] }, { messages: [user, { ...failedResult, runId: undefined }] },
  { messages: [user, { ...failedResult, verification: { status: 'passed' } }] },
  { messages: [user, { ...failedResult, verification: { status: 'not-run' } }] }, { messages: [user, failedResult, user] }]) {
  eq(Boolean(verificationContinuationReason({ ...continuation, ...patch })), true, '不能从无效结果或当前草稿准备继续处理');
}

const chat = fs.readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Chat.tsx', chat, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function declaration(name) {
  let found;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node.getText(ast);
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = `const ${name} = ${node.initializer.getText(ast)};`;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(found, `${name} 必须来自真实 Chat 组件`);
  return found;
}
const htmlResult = { ...result, taskWorkspacePath: 'D:/project', artifacts: [html] };
const uncheckedResult = { ...result, taskWorkspacePath: 'D:/project', artifacts: [script], delivery: { required: true, changedPaths: ['run.py'] } };
const revisionResult = { ...uncheckedResult, verification: { status: 'passed', command: 'node verify.mjs', codeVersion: { fingerprint: 'a'.repeat(64), files: 1, scope: 'non-ignored-workspace', capturedAt: 1 } },
  delivery: { ...uncheckedResult.delivery, revision: { changedPaths: [] } } };
eq(taskNeedsDelivery(revisionResult), true, '已有文件不能替代新增修改的交付');
eq(deliverySummary(revisionResult.delivery, revisionResult.verification), '1 项原文件变更 · 本次修改尚未交付');
const revisionState = { version: 1, sessionId: 'revision', taskId: 'same-task', workspace: 'D:/project', edits: [], commands: [],
  delivery: revisionResult.delivery, verification: revisionResult.verification };
const revisionStorage = JSON.parse(serializeSessionStorage({ work: [{ id: 'revision', workspacePath: 'D:/project', messages: [revisionResult], continuationState: revisionState }], code: [] }));
eq(revisionStorage.work[0].continuationState.delivery, revisionResult.delivery, '会话持久化保留本次新增修改交付要求');
eq(revisionStorage.work[0].messages[0].delivery, revisionResult.delivery, '最终消息持久化保留原文件与本次修改边界');
const revisionTurn = await prepareSessionTurn({ text: VERIFICATION_CHECK_PROMPT }, {
  session: { ...revisionStorage.work[0], turnCount: 1 }, providerId: 'fixture', model: 'fixture',
}, { persist: () => {} });
eq(revisionTurn.continuationState?.delivery, revisionResult.delivery, '从保存会话准备检查不会丢本次修改债务');
assert.match(revisionTurn.workingStateMessage.content, /"revision":\{"changedPaths":\[\]\}/); assertions++;
const pendingResult = { ...uncheckedResult, verification: { status: 'not-run', command: 'npm test' } };
const missingResult = { ...result, taskWorkspacePath: 'D:/project', delivery: { required: true, changedPaths: [] } };
const interruptedResult = { ...uncheckedResult, taskInterruption: 'command-failed', verification: { status: 'passed', command: 'node verify.mjs' } };
eq(taskInterruption({ rejectedCalls: 0, summaryFailure: 'fixture summary unavailable', budgetExhausted: true }), 'summary-failed', '最终说明未生成应提供真实原因及显式续做入口');
for (const [flag, expected] of [['budgetExhausted', 'execution-limit'], ['stalled', 'stalled'], ['commandIncomplete', undefined], ['editIncomplete', 'edit-failed'], ['planIncomplete', 'steps-incomplete']]) {
  eq(taskInterruption({ rejectedCalls: 0, [flag]: true, verification: { status: 'passed' } }), expected, '独立检查不掩盖真实中断，普通指令失败仅保留警告');
  eq(Boolean(taskInterruptionText(expected)), expected !== undefined);
}
for (const patch of [{}, { planApproved: true, budgetExhausted: true }, { planningFailed: true, stalled: true },
  { planRejected: true, commandIncomplete: true }, { rejectedCalls: 1, commandIncomplete: true },
  { verification: { status: 'failed' }, commandIncomplete: true }]) {
  eq(taskInterruption({ rejectedCalls: 0, ...patch }), undefined, '计划、拒绝和检查失败保留原恢复入口');
  if (Object.keys(patch).length) eq(taskInterruption({ rejectedCalls: 0, planIncomplete: true, ...patch }), undefined, '子任务未完成不能替代获批计划、拒绝或检查失败入口');
}
for (const patch of [{}, { planApproved: true }, { planIncomplete: true }, { commandIncomplete: true }, { editIncomplete: true },
  { verification: { status: 'failed' } }]) {
  eq(taskInterruption({ rejectedCalls: 0, summaryFailure: 'fixture', ...patch }), 'summary-failed', '最终说明失败与原执行义务并存');
}
for (const patch of [{ planningFailed: true }, { planRejected: true }, { rejectedCalls: 1 }]) {
  eq(taskInterruption({ rejectedCalls: 0, summaryFailure: 'fixture', ...patch }), undefined, '说明失败不能绕过规划失败或拒绝');
}
assert.match(taskInterruptionText('summary-failed'), /最终说明未生成.*已有执行记录、文件和检查结果仍保留/); assertions++;
eq(taskFollowupPrompt('task-resume', 'summary-failed'), SUMMARY_CONTINUE_PROMPT);
assert.match(SUMMARY_CONTINUE_PROMPT, /只补充说明，不为此调用工具、重复执行任务或修改文件/); assertions++;
assert.match(SUMMARY_CONTINUE_PROMPT, /不把说明当作文件交付或验证通过，原失败仍需真实恢复/); assertions++;
for (const verification of [undefined, { status: 'passed' }, { status: 'not-run' }]) {
  eq(taskInterruption({ rejectedCalls: 0, planIncomplete: true, verification }), 'steps-incomplete');
}
for (const [flag, expected] of [['budgetExhausted', 'execution-limit'], ['stalled', 'stalled'], ['commandIncomplete', undefined], ['editIncomplete', 'edit-failed']]) {
  eq(taskInterruption({ rejectedCalls: 0, planIncomplete: true, [flag]: true }), expected ?? 'steps-incomplete', '真实中断优先；指令警告不能抵销未完成步骤');
}
const commandWarning = { rejectedCalls: 0, commandIncomplete: true };
eq(taskOutcome(commandWarning).incomplete, false, '普通指令警告不冒充整个任务验证失败');
eq(projectTaskCompletion(commandWarning, 1).badge, ['warning', '执行结束 · 指令警告'], '未验证不能显示已完成或验证通过');
eq(projectTaskCompletion({ ...commandWarning, verification: { status: 'passed' } }, 1).badge,
  ['warning', '已完成 · 指令警告'], '只有独立通过证据才可显示已完成');
for (const patch of [{ budgetExhausted: true }, { stalled: true }, { editIncomplete: true }, { planIncomplete: true },
  { commandExecutionPending: true }, { rejectedCalls: 1 }, { planningFailed: true }, { planRejected: true },
  { verification: { status: 'failed' } }, { verification: { status: 'not-run' } },
  { delivery: { required: true, changedPaths: [] }, verification: { status: 'passed' } },
  { delivery: { required: true, changedPaths: ['run.py'] } }]) {
  eq(taskOutcome({ ...commandWarning, ...patch }).incomplete, true, '指令警告不绕过预算、交付、拒绝或真实验证失败');
  eq(projectTaskCompletion({ ...commandWarning, ...patch }, 1).status === 'done', false);
}
eq(taskInterruption({ rejectedCalls: 0, planApproved: true, planIncomplete: true }), undefined, '获批计划继续使用原计划恢复入口');
eq(taskInterruption({ rejectedCalls: 0, stalled: true, budgetExhausted: true }), 'stalled', '连续失败先于执行上限');
eq(taskInterruptionText('unknown interruption'), undefined, '未知历史字段不能生成恢复动作');
for (const verification of [undefined, { status: 'passed' }, { status: 'failed' }, { status: 'not-run' }]) {
  const message = { ...missingResult, verification };
  eq(taskNeedsDelivery(message), true, '检查状态不能替代文件交付');
  eq(taskFollowupReason({ ...continuation, messages: [user, message] }, 'delivery'), undefined);
}
for (const message of [result, uncheckedResult, { ...missingResult, delivery: { required: false, changedPaths: [] } }]) {
  eq(taskNeedsDelivery(message), false, '纯回复与已有文件交付不显示补交动作');
  eq(Boolean(taskFollowupReason({ ...continuation, messages: [user, message] }, 'delivery')), true);
}
for (const message of [uncheckedResult, pendingResult]) {
  eq(taskVerification(message)?.status, 'not-run', '未执行或已失效的检查都提示待检查');
  eq(taskFollowupReason({ ...continuation, messages: [user, message] }, 'verification-check'), undefined);
}
for (const message of [result, { ...uncheckedResult, delivery: { required: true, changedPaths: [] } },
  { ...uncheckedResult, delivery: { required: false, changedPaths: ['run.py'] } }]) {
  eq(taskVerification(message), undefined, '纯回复、无文件交付和非项目任务不凭空增加检查提示');
  eq(Boolean(taskFollowupReason({ ...continuation, messages: [user, message] }, 'verification-check')), true);
}
for (const status of ['failed', 'passed', 'not-run']) {
  const verification = { status, command: 'node verify.mjs', exitCode: 0 };
  eq(taskVerification({ ...uncheckedResult, verification }), verification, '保留原始检查记录，不从退出码猜测状态');
}
function handlerFixture(kind = 'verification', message = kind === 'task-resume' ? interruptedResult : kind === 'delivery' ? missingResult : kind === 'verification' ? failedResult : kind === 'verification-check' || kind === 'script-run' ? uncheckedResult : htmlResult) {
  const session = { id: 'one', workspacePath: 'D:/project', status: 'done', messages: [user, message] };
  const state = { mode: 'work' };
  const calls = { drafts: [], requests: 0, focus: 0, scroll: 0 };
  const box = { s: session, state, workspacePath: 'D:/project', isArchived: false, sessionSending: false,
    sendPreparing: false, workspaceSelecting: false, checkpointBusy: false, attachments: [], references: [],
    editingMessage: null, pastedConfig: null, currentRunKey: 'work:one',
    visibleSessionRef: { current: { id: 'one', mode: 'work' } }, latestState: { current: { ...state, session } },
    currentDraft: { current: '' }, queueRef: { current: [] }, runsRef: { current: new Map() },
    checkpointOperation: { current: false }, workspaceSelectionPending: { current: false }, preparingSend: { current: null },
    curSession: live => live.session, workspacePathKey: path => path.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase(),
    taskFollowupReason, taskFollowupPrompt, continuationReference,
    setReferences: value => { box.references = value; },
    setDraft: value => calls.drafts.push(value),
    textareaRef: { current: { focus: () => calls.focus++, scrollIntoView: () => calls.scroll++ } },
    send: () => { calls.requests++; }, fetch: () => { calls.requests++; }, dispatch: () => { calls.requests++; },
  };
  const code = ts.transpileModule(['followupReason', 'prepareTaskFollowup'].map(declaration).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
  }).outputText;
  vm.runInNewContext(code + '\nglobalThis.prepare = prepareTaskFollowup;', box);
  return { box, session, calls, message, click: () => box.prepare(message, 1, kind) };
}
for (const kind of ['verification', 'verification-check', 'web-preview', 'script-run', 'delivery', 'task-resume']) {
  const prepared = handlerFixture(kind);
  const tracker = createContinuationTracker(prepared.session.id, prepared.session.workspacePath, undefined, true);
  const path = kind === 'web-preview' ? 'index.html' : kind === 'script-run' ? 'run.py' : 'sort.mjs';
  if (kind !== 'delivery') tracker.observe({ name: 'write_file', arguments: { path } }, { success: true, changed: true, fileChange: { path, existedBefore: false } }, false, true);
  if (kind !== 'verification-check') tracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'], verification: kind !== 'task-resume' } },
    { success: false, result: { success: false, exit_code: 1 }, error: 'fixture check failed' }, kind !== 'task-resume');
  if (kind === 'script-run') tracker.observe({ name: 'exec_command', arguments: { cmd: 'python', args: ['run.py'] } },
    { success: false, result: { success: false, exit_code: 1 }, error: 'fixture run failed' }, false);
  const saved = tracker.snapshot();
  prepared.session.continuationState = saved;
  prepared.click();
  const expectedPrompt = kind === 'script-run' ? SCRIPT_CONTINUE_PROMPT : kind === 'task-resume' ? TASK_CONTINUE_PROMPT : kind === 'delivery' ? DELIVERY_CONTINUE_PROMPT : kind === 'verification' ? VERIFICATION_CONTINUE_PROMPT : kind === 'verification-check' ? VERIFICATION_CHECK_PROMPT : PREVIEW_CONTINUE_PROMPT;
  eq(prepared.calls.drafts, [expectedPrompt]);
  eq(prepared.calls.requests, 0, '按钮只准备要求，不调用模型、执行桥或修改会话');
  eq(prepared.calls.focus, 1);
  prepared.click();
  eq(prepared.calls.drafts.length, 1, '同步草稿守卫阻止重复点击');
  const patches = [];
  const turn = await prepareSessionTurn({ text: prepared.calls.drafts[0] },
    { session: prepared.session, providerId: 'fixture', model: 'fixture' },
    { persist: patch => patches.push(patch), compact: () => assert.fail('短会话续做不应调用模型整理') });
  eq(turn.continuationState?.delivery, saved.delivery, '真实按钮草稿送入回合入口后保留原文件交付证据');
  eq(turn.continuationState?.verification, saved.verification, '真实按钮草稿不能丢失原失败检查');
  eq(turn.continuationState?.taskId, saved.taskId, '保留原任务身份');
  if (kind === 'task-resume' || kind === 'script-run') {
    eq(turn.continuationState?.commands, saved.commands, '真实续做按钮保留原命令失败证据');
    eq(turn.continuationState.commands.length > 0, true);
  }
  eq(patches.find(patch => Object.hasOwn(patch, 'continuationState'))?.continuationState, saved, '回合持久化不能清空续做状态，规则捕获可先独立持久化');
  turn.continuationState.delivery.changedPaths.push('turn-only.mjs');
  eq(saved.delivery.changedPaths, kind === 'delivery' ? [] : [path], '回合证据是独立快照');
  const freshPatches = [];
  const fresh = await prepareSessionTurn({ text: '新任务：解释二分查找' },
    { session: prepared.session, providerId: 'fixture', model: 'fixture' },
    { persist: patch => freshPatches.push(patch) });
  eq(fresh.continuationState, undefined, '新任务不继承旧交付证据');
  eq(freshPatches.find(patch => Object.hasOwn(patch, 'continuationState'))?.continuationState, null, '新任务仍清除旧续做状态');
}
for (const kind of ['verification', 'verification-check', 'web-preview', 'script-run', 'delivery', 'task-resume']) for (const change of [
  f => { f.box.visibleSessionRef.current.id = 'two'; },
  f => { f.box.latestState.current.mode = 'other'; },
  f => { f.box.latestState.current.session = { ...f.session, id: 'two' }; },
  f => { f.box.latestState.current.session = { ...f.session, archivedAt: 'fixture' }; },
  f => { f.box.latestState.current.session = { ...f.session, status: 'run' }; },
  f => { f.box.latestState.current.session = { ...f.session, workspacePath: 'D:/different' }; },
  f => { f.box.latestState.current.session = { ...f.session, messages: [user, { ...f.message }] }; },
  f => { f.box.runsRef.current.set('work:one', {}); },
  f => { f.box.checkpointOperation.current = true; },
  f => { f.box.workspaceSelectionPending.current = true; },
  f => { f.box.preparingSend.current = Symbol(); },
  f => { f.box.currentDraft.current = '保留我的草稿'; },
  f => { f.box.attachments.push({ name: 'fixture.txt' }); },
  f => { f.box.references.push({ text: '原引用' }); },
  f => { f.box.editingMessage = {}; },
  f => { f.box.currentDraft.current = 'sk-fixture-never-send-credential'; },
  f => { f.box.queueRef.current.push({ context: { s: f.session, state: f.box.state } }); },
  f => { f.session.messages.push(user); },
]) {
  const f = handlerFixture(kind); change(f); f.click();
  eq(f.calls.drafts, [], '过期点击或受保护的输入不得覆盖草稿');
  eq(f.calls.requests, 0);
}

const scriptReady = { ...continuation, messages: [user, uncheckedResult] };
eq(taskFollowupReason(scriptReady, 'script-run'), undefined);
for (const message of [result, htmlResult, { ...uncheckedResult, artifacts: [] },
  { ...uncheckedResult, artifacts: [{ ...script, status: 'failed' }] }, { ...uncheckedResult, artifacts: [{ ...script, status: 'pending' }] },
  { ...uncheckedResult, artifacts: [{ ...script, kind: 'deletion' }] }, { ...uncheckedResult, artifacts: [{ ...script, path: 'run.sh' }] },
  { ...uncheckedResult, runId: undefined }, { ...uncheckedResult, taskWorkspacePath: undefined }]) {
  const f = handlerFixture('script-run', message);
  f.click();
  eq(f.calls.drafts, [], '只有有效的脚本成果和运行身份可准备运行');
  eq(f.calls.requests, 0);
}
const staleScript = handlerFixture('script-run', { ...uncheckedResult, artifacts: [{ ...script }] });
staleScript.message.artifacts[0].status = 'failed';
staleScript.click();
eq(staleScript.calls.drafts, [], '点击时重新核对脚本文件状态');
const runningScript = handlerFixture('script-run');
runningScript.session.messages.splice(1, 0, activity(entry('http://localhost:5173/')));
runningScript.box.prepare(runningScript.message, 2, 'script-run');
eq(runningScript.calls.drafts, [], '已有本机运行地址不再准备重复运行');
assert.match(SCRIPT_CONTINUE_PROMPT, /^请继续处理上一轮/); assertions++;
assert.match(SCRIPT_CONTINUE_PROMPT, /环境、依赖、输入和副作用/); assertions++;
assert.match(SCRIPT_CONTINUE_PROMPT, /项目内使用测试副本或预演，不直接操作个人文件/); assertions++;
assert.match(SCRIPT_CONTINUE_PROMPT, /不擅自安装依赖或绕过限制/); assertions++;

const webReady = { ...continuation, messages: [user, htmlResult] };
eq(taskFollowupReason(webReady, 'web-preview'), undefined);
const noDuplicatePreview = handlerFixture('web-preview');
noDuplicatePreview.session.messages.splice(1, 0, activity(entry('http://localhost:5173/')));
noDuplicatePreview.box.prepare(noDuplicatePreview.message, 2, 'web-preview');
eq(noDuplicatePreview.calls.drafts, [], '当前已有可核验的本机地址时不再准备重复启动');
eq(noDuplicatePreview.calls.requests, 0);
const completedPreviewMessages = [user, { t: 'activity', activity: { workspacePath: 'D:/project', ended: true,
  entries: [{ ...entry('http://localhost:5173/'), processHandle: liveProcessHandle(lifecycleSnapshot.id) }] } }, htmlResult];
completedPreviewMessages[2] = { ...htmlResult, verification: failedResult.verification, delivery: { required: true, changedPaths: ['index.html'] } };
const originalPreviewMessages = structuredClone(completedPreviewMessages);
const previewIdentity = { handle: liveProcessHandle(lifecycleSnapshot.id), workspace: 'D:/project' };
eq(taskPreview(completedPreviewMessages, 2), { url: 'http://localhost:5173/', process: previewIdentity });
eq(await checkTaskPreview(previewIdentity), 'running');
for (const response of [{ ...lifecycleSnapshot, pid: 82, running: false }, { ...lifecycleSnapshot, id: 'wrong', running: false }, { ...lifecycleSnapshot, running: undefined }]) {
  window.__TAURI_INTERNALS__.invoke = async () => response;
  eq(await checkTaskPreview(previewIdentity), 'unknown', '身份错配或状态缺失不能当作已退出');
  eq(taskPreviewUrl(completedPreviewMessages, 2), 'http://localhost:5173/');
}
window.__TAURI_INTERNALS__.invoke = async () => { throw Error('unavailable'); };
eq(await checkTaskPreview(previewIdentity), 'unknown');
eq(taskPreviewUrl(completedPreviewMessages, 2), 'http://localhost:5173/');
window.__TAURI_INTERNALS__.invoke = async () => ({ ...lifecycleSnapshot });
lifecycleSnapshot.running = false;
lifecycleSnapshot.exit_code = 0;
await getProcessStatus(lifecycleSnapshot.id);
eq(taskPreviewUrl(completedPreviewMessages, 2), undefined, '任务完成后明确退出的进程不能继续提供旧预览地址');
eq(taskPreview(completedPreviewMessages, 2), { stopped: true });
eq(taskFollowupReason({ ...webReady, messages: completedPreviewMessages, index: 2 }, 'web-preview'), undefined, '进程退出后可准备运行原网页');
eq(taskPreviewUrl([user, activity(entry('http://localhost:8080/')), ...completedPreviewMessages.slice(1)], 3), undefined, '已退出的最新预览不能回退到更早地址');
const scriptPreviewMessages = [...completedPreviewMessages.slice(0, 2), uncheckedResult];
eq(taskFollowupReason({ ...scriptReady, messages: scriptPreviewMessages, index: 2 }, 'web-preview'), undefined, '开发服务器入口为脚本且已有退出证据时也能准备恢复网页');
const resumedPreview = handlerFixture('web-preview', completedPreviewMessages[2]);
resumedPreview.session.messages = completedPreviewMessages;
resumedPreview.box.prepare(completedPreviewMessages[2], 2, 'web-preview');
eq(resumedPreview.calls.drafts, [PREVIEW_CONTINUE_PROMPT]);
eq(resumedPreview.calls.requests, 0);
for (const change of [f => { f.box.currentDraft.current = '保留已有草稿'; }, f => { f.session.workspacePath = 'D:/other'; }, f => { f.box.runsRef.current.set('work:one', {}); }]) {
  const blocked = handlerFixture('web-preview', completedPreviewMessages[2]);
  blocked.session.messages = completedPreviewMessages;
  change(blocked);
  blocked.box.prepare(completedPreviewMessages[2], 2, 'web-preview');
  eq(blocked.calls.drafts, [], '已退出的恢复入口仍执行实时输入与任务保护');
}
eq(taskPreview(completedPreviewMessages.map(message => message.activity ? { ...message, activity: { ...message.activity, workspacePath: 'D:/other' } } : message), 2)?.stopped, undefined, '活动项目错配不能借用退出证据');
eq(taskPreview([user, activity({ ...entry('http://localhost:5173/'), processHandle: 'history-only' }), htmlResult], 2)?.stopped, undefined, '历史未知句柄不能推断退出');
eq(completedPreviewMessages, originalPreviewMessages, '退出只影响当前入口，不改写文件、检查和历史活动证据');
for (const message of [
  { ...htmlResult, artifacts: [] }, { ...htmlResult, artifacts: [script] },
  { ...htmlResult, artifacts: [{ ...html, status: 'failed' }] }, { ...htmlResult, artifacts: [{ ...html, kind: 'deletion' }] },
  { ...htmlResult, runId: undefined }, { ...htmlResult, taskWorkspacePath: undefined },
]) eq(Boolean(taskFollowupReason({ ...webReady, messages: [user, message] }, 'web-preview')), true);
for (const patch of [{ workspacePath: '' }, { workspacePath: 'D:/project/child' }, { archived: true }, { busy: true },
  { draft: '已有要求' }, { attachments: 1 }, { references: 1 }, { editing: true }, { configuring: true }, { queued: true }]) {
  eq(Boolean(taskFollowupReason({ ...webReady, ...patch }, 'web-preview')), true);
}
eq(taskFollowupReason({ ...webReady, messages: [user, activity(entry('http://192.168.1.5:5173/')), htmlResult], index: 2 }, 'web-preview'), undefined, '仅有非本机地址不算可运行入口');
for (const message of [failedResult, { ...uncheckedResult, verification: { status: 'passed' } },
  { ...uncheckedResult, runId: undefined }, { ...uncheckedResult, taskWorkspacePath: undefined }]) {
  const f = handlerFixture('verification-check', message);
  f.click();
  eq(f.calls.drafts, [], '失败、已通过或缺少运行身份的结果不能走准备检查');
  eq(f.calls.requests, 0);
}
const pending = handlerFixture('verification-check', pendingResult);
pending.click();
eq(pending.calls.drafts, [VERIFICATION_CHECK_PROMPT], '已有not-run检查也使用检查草稿');
const stalePending = handlerFixture('verification-check', { ...uncheckedResult });
stalePending.session.messages[1].verification = { status: 'passed' };
stalePending.click();
eq(stalePending.calls.drafts, [], '点击时重新核对检查状态');

for (const message of [result, uncheckedResult, { ...missingResult, delivery: { required: false, changedPaths: [] } },
  { ...missingResult, runId: undefined }, { ...missingResult, taskWorkspacePath: undefined }]) {
  const f = handlerFixture('delivery', message);
  f.click();
  eq(f.calls.drafts, [], '只有身份完整且尚未交付的项目结果能准备补交');
  eq(f.calls.requests, 0);
}
const staleMissing = handlerFixture('delivery', { ...missingResult, delivery: { required: true, changedPaths: [] } });
staleMissing.message.delivery.changedPaths.push('sort.mjs');
staleMissing.click();
eq(staleMissing.calls.drafts, [], '点击时重新核对文件交付记录');
window.__TAURI_INTERNALS__.invoke = taskNativeFixture;
const legacyMissing = handlerFixture('delivery', { ...missingResult, verification: failedResult.verification });
legacyMissing.click();
const legacyTurn = await prepareSessionTurn({ text: legacyMissing.calls.drafts[0] },
  { session: legacyMissing.session, providerId: 'fixture', model: 'fixture' }, { persist: () => {} });
eq(legacyTurn.continuationState?.delivery, missingResult.delivery, '旧会话仍保留待交付要求');
eq(legacyTurn.continuationState?.verification, failedResult.verification, '补交入口不能清除旧会话检查失败');

for (const taskInterruption of ['execution-limit', 'stalled', 'command-failed', 'edit-failed', 'steps-incomplete']) {
  const f = handlerFixture('task-resume', { ...interruptedResult, taskInterruption });
  f.click();
  eq(f.calls.drafts, [TASK_CONTINUE_PROMPT]);
  eq(f.calls.requests, 0);
}
const summaryTracker = createContinuationTracker('one', 'D:/project', undefined, true);
summaryTracker.observe({ name: 'write_file', arguments: { path: 'run.py' } },
  { success: true, changed: true, fileChange: { path: 'run.py', existedBefore: false } }, false, true);
summaryTracker.observe({ name: 'replace_text', arguments: { path: 'run.py' } }, { success: false, error: 'fixture edit failure' }, false);
summaryTracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['run.py'] } },
  { success: false, error: 'fixture command failure', result: { success: false, exit_code: 1 } }, false);
summaryTracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'], verification: true } },
  { success: false, error: 'fixture check failure', result: { success: false, exit_code: 1 } }, true);
const summaryRun = summaryTracker.finish({ rejectedCalls: 0, summaryFailure: 'API_400', verification: { status: 'failed' } });
const summaryInterruption = taskInterruption({ ...summaryRun, planApproved: true });
eq(summaryInterruption, 'summary-failed', '已批准计划的真实总结失败也保存恢复事实');
const summaryMessage = { ...interruptedResult, taskInterruption: summaryInterruption,
  delivery: summaryRun.delivery, verification: summaryRun.verification, artifacts: [script] };
const savedSummarySession = JSON.parse(serializeSessionStorage({ work: [{ id: 'one', workspacePath: 'D:/project',
  messages: [user, summaryMessage], continuationState: summaryRun.continuationState }], code: [] })).work[0];
eq(savedSummarySession.messages[1].taskInterruption, 'summary-failed', '会话保存有限的总结失败标记');
const summaryFollowup = handlerFixture('task-resume', savedSummarySession.messages[1]);
summaryFollowup.session.continuationState = savedSummarySession.continuationState;
const summarySessionBefore = JSON.stringify(summaryFollowup.session);
summaryFollowup.click();
eq(summaryFollowup.calls.drafts, [SUMMARY_CONTINUE_PROMPT]);
eq(summaryFollowup.calls.requests, 0, '补充说明入口只准备草稿，不发请求或运行工具');
eq(JSON.stringify(summaryFollowup.session), summarySessionBefore, '准备补充说明不清除原执行债务');
const summaryTurn = await prepareSessionTurn({ text: SUMMARY_CONTINUE_PROMPT },
  { session: summaryFollowup.session, providerId: 'fixture', model: 'fixture' }, { persist: () => {} });
eq(summaryTurn.continuationState?.taskId, summaryRun.continuationState.taskId);
eq(summaryTurn.continuationState?.delivery, summaryRun.continuationState?.delivery, '补充说明保留已交付文件记录');
eq(summaryTurn.continuationState?.verification?.status, 'failed', '补充说明保留检查失败状态');
eq(summaryTurn.continuationState?.verification?.checks?.[0]?.command, 'node verify.mjs', '检查身份与失败命令仍保留');
eq(summaryTurn.continuationState?.verification?.checks?.[0]?.diagnosticPreview, ['fixture check failure']);
eq(summaryTurn.continuationState?.edits, summaryRun.continuationState.edits, '补充说明保留编辑失败');
eq(summaryTurn.continuationState?.commands, summaryRun.continuationState.commands, '补充说明保留命令失败');
const afterSummaryOnly = createContinuationTracker('one', 'D:/project', summaryTurn.continuationState, true, SUMMARY_CONTINUE_PROMPT)
  .finish({ rejectedCalls: 0 });
eq(taskInterruptionText(afterSummaryOnly.summaryFailure), undefined);
eq(taskOutcome(afterSummaryOnly).incomplete, true, '说明补充不能抵销仍未解决的文件、命令和检查失败');
eq(afterSummaryOnly.editIncomplete, true);
eq(afterSummaryOnly.commandIncomplete, true);
eq(afterSummaryOnly.verification?.status, 'failed');
eq(afterSummaryOnly.continuationState?.delivery?.changedPaths, ['run.py']);
for (const message of [result, uncheckedResult, missingResult, { ...interruptedResult, taskInterruption: 'unknown' },
  { ...interruptedResult, runId: undefined }, { ...interruptedResult, taskWorkspacePath: undefined }]) {
  const f = handlerFixture('task-resume', message);
  f.click();
  eq(f.calls.drafts, [], '没有中断事实或运行身份时不能借用恢复动作');
}
const staleInterruption = handlerFixture('task-resume', { ...interruptedResult });
staleInterruption.message.taskInterruption = undefined;
staleInterruption.click();
eq(staleInterruption.calls.drafts, [], '点击时重新核对执行中断事实');
const stored = JSON.parse(serializeSessionStorage({ work: [{ id: 'one', messages: [interruptedResult] }] }));
eq(stored.work[0].messages[0].taskInterruption, 'command-failed', '中断事实随本地消息持久保存');
let resultMessage;
function findResultMessage(node) {
  if (ts.isObjectLiteralExpression(node) && node.properties.some(property => ts.isPropertyAssignment(property)
    && property.name.getText(ast) === 'text' && property.initializer.getText(ast) === 'result.text')) resultMessage = node;
  if (!resultMessage) ts.forEachChild(node, findResultMessage);
}
findResultMessage(ast);
assert.ok(resultMessage, '必须定位真实Chat结果消息'); assertions++;
const interruptionProperty = resultMessage.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(ast) === 'taskInterruption');
assert.ok(interruptionProperty, '真实Chat必须保存中断投影，不能只测手工消息'); assertions++;
eq(vm.runInNewContext(interruptionProperty.initializer.getText(ast), { result: { rejectedCalls: 0, commandIncomplete: true }, taskInterruption }), undefined, '真实Chat不将普通指令警告存为任务中断');
eq(vm.runInNewContext(interruptionProperty.initializer.getText(ast), {
  result: { rejectedCalls: 0, planApproved: true, summaryFailure: 'API_400' }, taskInterruption,
}), 'summary-failed', '真实Chat消息投影覆盖已批准计划的总结失败');
const subtaskTracker = createContinuationTracker('one', 'D:/project', undefined, true);
const unfinishedTask = { id: 'repair', title: '修复脚本', instruction: '修复run.py', paths: ['run.py'], workspacePath: 'D:/project', status: 'failed' };
subtaskTracker.subAgent(unfinishedTask);
subtaskTracker.observe({ name: 'write_file', arguments: { path: 'run.py' } }, { success: true, changed: true }, false, true);
subtaskTracker.observe({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'], verification: true } },
  { success: true, result: { success: true, exit_code: 0 } }, true);
const subtaskResult = subtaskTracker.finish({ rejectedCalls: 0, mutated: true });
eq(subtaskResult.planIncomplete, true, '真实续做跟踪器汇出未完成子任务');
const subtaskInterruption = vm.runInNewContext(interruptionProperty.initializer.getText(ast), { result: subtaskResult, taskInterruption });
eq(subtaskInterruption, 'steps-incomplete', '真实Chat结果投影覆盖非计划子任务未完成');
const subtaskMessage = { ...interruptedResult, taskInterruption: subtaskInterruption, delivery: subtaskResult.delivery, verification: subtaskResult.verification };
const savedSubtaskSession = JSON.parse(serializeSessionStorage({ work: [{ id: 'one', workspacePath: 'D:/project',
  messages: [user, subtaskMessage], continuationState: subtaskResult.continuationState }], code: [] })).work[0];
eq(savedSubtaskSession.messages[1].taskInterruption, 'steps-incomplete', '保存会话保留子任务未完成投影');
const subtaskFollowup = handlerFixture('task-resume', savedSubtaskSession.messages[1]);
subtaskFollowup.session.continuationState = savedSubtaskSession.continuationState;
const savedSubtaskState = JSON.stringify(subtaskFollowup.session);
subtaskFollowup.click();
eq(subtaskFollowup.calls.drafts, [TASK_CONTINUE_PROMPT]);
eq(subtaskFollowup.calls.requests, 0, '子任务恢复准备不能自动发送或执行');
eq(JSON.stringify(subtaskFollowup.session), savedSubtaskState, '准备草稿不清除未解决子任务');
const subtaskTurn = await prepareSessionTurn({ text: subtaskFollowup.calls.drafts[0] },
  { session: subtaskFollowup.session, providerId: 'fixture', model: 'fixture' }, { persist: () => {} });
eq(subtaskTurn.continuationState?.subAgents, savedSubtaskSession.continuationState.subAgents, '明确续做保留原子任务身份与失败');
eq(subtaskTurn.continuationState?.taskId, savedSubtaskSession.continuationState.taskId);
eq(subtaskTurn.continuationState?.delivery, savedSubtaskSession.continuationState.delivery);
eq(subtaskTurn.continuationState?.verification, savedSubtaskSession.continuationState.verification);
eq(createContinuationTracker('one', 'D:/project', subtaskTurn.continuationState).finish({ rejectedCalls: 0 }).planIncomplete, true,
  '零工具续做不能关闭旧子任务失败');
const artifactState = createContinuationTracker('one', 'D:/project', undefined, true);
artifactState.observe({ name: 'write_file', arguments: { path: 'run.py' } }, { success: true, changed: true }, false, true);
const projectionBox = { collectTaskArtifacts, latestActivity: undefined,
  result: { delivery: uncheckedResult.delivery, verification: { status: 'passed', command: 'check run.py' } },
  preparedTurn: { continuationState: artifactState.snapshot() }, s: { messages: [user, uncheckedResult] },
  runSessionId: 'one', executionWorkspacePath: 'D:/project' };
const projectionCode = ts.transpileModule(declaration('artifacts'), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None } }).outputText;
const projectArtifacts = patch => vm.runInNewContext(projectionCode + '\nartifacts;', { ...projectionBox, ...patch });
const savedArtifacts = projectArtifacts({});
eq(savedArtifacts.find(item => item.kind === 'change')?.path, 'run.py', '真实Chat最终归集接入原任务成果');
eq(savedArtifacts.find(item => item.kind === 'change')?.detail, '沿用原任务成果 · 本轮未重新写入');
eq(savedArtifacts.find(item => item.kind === 'verification')?.status, 'ok');
for (const patch of [{ preparedTurn: { continuationState: undefined } }, { runSessionId: 'other' }, { executionWorkspacePath: 'D:/other' },
  { result: { ...projectionBox.result, delivery: { required: true, changedPaths: [] } } },
  { result: { ...projectionBox.result, continuationState: { edits: [['batch', { tool: 'batch_replace', path: 'run.py', blocked: false }]] } } }]) {
  eq(projectArtifacts(patch).some(item => item.kind === 'change'), false, '真实Chat归集不能跨任务或捞回已撤销路径');
}

const require = createRequire(import.meta.url);
const componentRequire = createRequire(new URL('../src/components/VerificationEvidence.tsx', import.meta.url));
const evidenceVersion = { fingerprint: 'a'.repeat(64), files: 1, scope: 'non-ignored-workspace', capturedAt: 1 };
let evidenceExpanded = false;
const { CollapsibleDetails } = componentRequire('./CollapsibleDetails');
const componentBox = { exports: {}, require: id => id === './Tooltip' ? { Tooltip: props => props.children }
  : id === './useWorkspaceCodeVersion' ? { useWorkspaceCodeVersion: () => ({ version: evidenceVersion }) }
  : id === './CollapsibleDetails' ? { CollapsibleDetails: props => createElement(CollapsibleDetails, { ...props, open: evidenceExpanded }) }
  : componentRequire(id) };
const componentCode = ts.transpileModule(fs.readFileSync(new URL('../src/components/VerificationEvidence.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
}).outputText;
vm.runInNewContext(componentCode + '\nglobalThis.renderEvidence = VerificationEvidence;', componentBox);
const evidence = (status, continuationReason) => renderToStaticMarkup(componentBox.renderEvidence({
  verification: { ...failedResult.verification, status, codeVersion: evidenceVersion }, continuationReason, onPrepare: () => undefined,
}));
const failureHtml = evidence('failed');
assert.match(failureHtml, /检查结果未完整返回/); assertions++;
assert.doesNotMatch(failureHtml, /verification-evidence passed|项目检查未通过/); assertions++;
assert.match(failureHtml, /<button[^>]*>准备继续处理<\/button>/); assertions++;
assert.doesNotMatch(failureHtml, /<details[^>]*\bopen/); assertions++;
evidenceExpanded = true;
assert.match(evidence('failed'), /输出不完整，不能判定通过/); assertions++;
evidenceExpanded = false;
assert.match(evidence('failed', '请先清空草稿'), /<button[^>]*disabled=""/); assertions++;
for (const status of ['passed', 'not-run']) {
  assert.doesNotMatch(evidence(status), /准备继续处理|项目检查没通过/); assertions++;
  assert.match(evidence(status), new RegExp(status === 'passed' ? '验证通过' : '尚未验证')); assertions++;
}
const pendingHtml = evidence('not-run');
assert.match(pendingHtml, /当前文件待验证/); assertions++;
assert.match(pendingHtml, /<button[^>]*>准备检查<\/button>/); assertions++;
eq(pendingHtml.indexOf('准备检查') < pendingHtml.indexOf('<details'), true, '待检查动作必须常显');
assert.doesNotMatch(pendingHtml, /<details[^>]*\bopen/); assertions++;
assert.match(evidence('not-run', '请先切回这轮任务的项目文件夹。'), /<button[^>]*disabled=""/); assertions++;
assert.doesNotMatch(evidence('passed'), /准备检查|当前文件待验证/); assertions++;
const staleEvidence = renderToStaticMarkup(componentBox.renderEvidence({
  verification: { status: 'passed', codeVersion: { ...evidenceVersion, fingerprint: 'b'.repeat(64) } },
  onPrepare: () => undefined,
}));
assert.match(staleEvidence, /历史检查已过期，当前文件待验证/); assertions++;
assert.doesNotMatch(staleEvidence, /verification-evidence passed/); assertions++;
const actualFailedEvidence = renderToStaticMarkup(componentBox.renderEvidence({
  verification: { status: 'failed', exitCode: 1, command: 'npm test' }, onPrepare: () => undefined,
}));
assert.match(actualFailedEvidence, /项目检查未通过/); assertions++;
assert.doesNotMatch(actualFailedEvidence, /verification-evidence passed|检查结果未完整返回/); assertions++;

await import('../src/__tests__/ssr-css-loader.ts');
const { TaskResultDetails } = await import('../src/components/TaskResultDetails.tsx');
const renderedArtifacts = [];
const renderedFollowups = [];
const renderBox = { exports: {}, require, taskVerification, taskNeedsDelivery, deliverySummary,
  TaskResultDetails: props => createElement('div', null,
    createElement(TaskResultDetails, props), props.children(props.message.artifacts ?? [], true)),
  visibleResponse: text => text, ResponseMarkdown: ({ text }) => createElement('p', null, text),
  AssistantConclusion: props => createElement('div', null, props.children),
  TaskArtifacts: props => { renderedArtifacts.push(props); return createElement('section', {
    'data-has-verification': props.hasVerificationEvidence, 'data-delivery-missing': props.completion?.deliveryMissing,
    'data-interruption': props.completion?.interruption,
  }, props.children); },
  VerificationEvidence: componentBox.renderEvidence, state: { mode: 'work' }, s: { id: 'one', messages: [] },
  taskPreview: () => undefined, followupReason: (_index, kind) => kind === 'delivery' ? '合成补交禁用原因' : kind === 'task-resume' ? '合成续做禁用原因' : kind === 'script-run' ? '合成脚本禁用原因' : undefined,
  prepareTaskFollowup: (...args) => renderedFollowups.push(args),
  continueReason: () => undefined,
  isArchived: false, sessionSending: false, checkpointBusy: false, canUndoTask: () => false,
  isLatestTaskResult: () => true, activeCheckpoint: undefined, renderMetrics: () => null, messageActions: () => null,
};
const renderCode = ts.transpileModule(declaration('renderMessage'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
}).outputText;
vm.runInNewContext(renderCode + '\nglobalThis.render = renderMessage;', renderBox);
const renderResult = message => renderToStaticMarkup(renderBox.render(message, 1));
for (const message of [uncheckedResult, pendingResult]) {
  const markup = renderResult(message);
  assert.match(markup, /role="status">尚未验证/); assertions++;
  assert.match(markup, /<button[^>]*>准备检查<\/button>/); assertions++;
  assert.match(markup, new RegExp(`data-has-verification="${Boolean(message.verification)}"`)); assertions++;
}
assert.doesNotMatch(renderResult(result), /准备检查|当前文件还没有检查通过/); assertions++;
for (const t of ['text', 'agent']) {
  const markup = renderResult({ ...revisionResult, t });
  assert.match(markup, /本次修改尚未交付/); assertions++;
  assert.match(markup, /原文件验证通过，本次修改尚未交付/); assertions++;
  assert.match(markup, /data-delivery-missing="true"/); assertions++;
  eq(renderedArtifacts.at(-1).artifacts, [script], '新修改未交付仍保留原成果入口');
}
for (const t of ['text', 'agent']) {
  for (const verification of [undefined, failedResult.verification, { status: 'passed' }]) {
    const message = { ...missingResult, t, verification };
    const markup = renderResult(message);
    assert.match(markup, /data-delivery-missing="true"/); assertions++;
    if (verification?.status === 'failed') { assert.match(markup, /验证未通过（详见执行详情）/); assertions++; }
    const props = renderedArtifacts.at(-1);
    eq(props.completion.deliveryReason, '合成补交禁用原因', '真实Chat传递实时补交原因');
    props.completion.onPrepareDelivery();
    eq(renderedFollowups.at(-1), [message, 1, 'delivery'], '真实Chat接线补交回调及消息身份');
  }
}
for (const message of [result, uncheckedResult]) {
  assert.match(renderResult(message), /data-delivery-missing="false"/); assertions++;
}
renderResult({ ...missingResult, runId: undefined, artifacts: [script] });
eq(renderedArtifacts.at(-1).completion, undefined, '无运行身份的旧记录不提供补交操作');
for (const t of ['text', 'agent']) for (const taskInterruption of ['command-failed', 'steps-incomplete', 'summary-failed']) {
  const message = { ...interruptedResult, t, taskInterruption };
  assert.match(renderResult(message), new RegExp(`data-interruption="${taskInterruption}"`)); assertions++;
  const props = renderedArtifacts.at(-1);
  eq(props.completion.resumeReason, '合成续做禁用原因');
  props.completion.onPrepareResume();
  eq(renderedFollowups.at(-1), [message, 1, 'task-resume'], '真实Chat两类结果接线原任务续做');
}
for (const t of ['text', 'agent']) {
  const message = { ...uncheckedResult, t };
  renderResult(message);
  const props = renderedArtifacts.at(-1);
  eq(props.completion.scriptReason, '合成脚本禁用原因', '真实Chat传递运行脚本实时禁用原因');
  props.completion.onPrepareScript();
  eq(renderedFollowups.at(-1), [message, 1, 'script-run'], '两类最终回复的运行脚本回调保留消息身份');
}
for (const t of ['text', 'agent']) {
  renderBox.taskPreview = () => ({ stopped: true });
  const message = { ...htmlResult, t, verification: failedResult.verification };
  renderResult(message);
  const props = renderedArtifacts.at(-1);
  eq(props.completion.previewStopped, true, '真实Chat向成果卡传递退出提示');
  eq(props.completion.previewUrl, undefined);
  props.completion.onPreparePreview();
  eq(renderedFollowups.at(-1), [message, 1, 'web-preview']);
  renderBox.taskPreview = () => ({ url: 'http://localhost:5173/', process: previewIdentity });
  renderResult(message);
  eq(renderedArtifacts.at(-1).completion.previewProcess, previewIdentity, '打开前检查绑定原预览进程身份');
  renderBox.taskPreview = () => ({ unavailable: true });
  renderResult(message);
  eq(renderedArtifacts.at(-1).completion.previewUnavailable, true, '无法核验的预览常显说明，并回退查看原文件');
  eq(renderedArtifacts.at(-1).completion.previewUrl, undefined);
  eq(renderedArtifacts.at(-1).artifacts, [html]);
}
assert.match(chat, /useSyncExternalStore\(subscribeLiveProcesses, liveProcessRevision, liveProcessRevision\)/); assertions++;
const artifactsSource = fs.readFileSync(new URL('../src/components/TaskArtifacts.tsx', import.meta.url), 'utf8');
const artifactsAst = ts.createSourceFile('TaskArtifacts.tsx', artifactsSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let openDeclaration;
let previewDeclaration;
function findOpen(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(artifactsAst) === 'openResult') openDeclaration = `const openResult = ${node.initializer.getText(artifactsAst)};`;
  if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer?.getText(artifactsAst).startsWith('taskPreviewAvailability(')) previewDeclaration = `const ${node.getText(artifactsAst)};`;
  ts.forEachChild(node, findOpen);
}
findOpen(artifactsAst);
assert.ok(openDeclaration);
assert.ok(previewDeclaration);
const openCode = ts.transpileModule(`${previewDeclaration}\n${openDeclaration}`, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None } }).outputText;
const openingSnapshot = { ...lifecycleSnapshot, id: 'preview-opening', pid: 91, running: true, exit_code: null };
let statusReads = 0;
window.__TAURI_INTERNALS__.invoke = async name => {
  if (name === 'prepare_process_action') return '1'.repeat(64);
  if (name === 'discard_process_action') return;
  return { ...openingSnapshot };
};
await startProcess('fixture', [], undefined, false, undefined, undefined, 'D:/project');
const openingProcess = { handle: liveProcessHandle(openingSnapshot.id), workspace: 'D:/project' };
function openingFixture(patch = {}, primary) {
  const calls = { opened: [], notices: [], busy: [], previews: [] };
  const box = { completion: { disabled: false, previewUrl: 'http://localhost:5173/', previewProcess: openingProcess, ...patch }, workspacePath: 'D:/project',
    openingRef: { current: false }, fileOpeningRef: { current: false }, serial: { current: 0 }, primary,
    setOpenNotice: value => calls.notices.push(value), setOpenBusy: value => calls.busy.push(value), setRuntimeNotice() {}, setInstallError() {},
    checkTaskPreview, taskPreviewAvailability, scriptRunHint, togglePreview: artifact => calls.previews.push(artifact), getLoginBrowser: () => 'default', URL,
    webFile: Boolean(primary?.path?.match(/\.html?$/i)),
    webBrowser: { launch: async () => calls.opened.push({ name: primary ? 'open_artifact_web' : 'open_local_preview_url', args: primary ? { path: primary.path } : { url: 'http://localhost:5173/' } }) },
    invoke: async (name, args) => calls.opened.push({ name, args }),
  };
  vm.runInNewContext(openCode + '\nglobalThis.open = openResult;', box);
  return { box, calls, open: () => box.open() };
}
window.__TAURI_INTERNALS__.invoke = async command => {
  if (command === 'persistent_kv_set') return;
  if (command === 'process_status') statusReads++;
  return { ...openingSnapshot };
};
const opened = openingFixture();
await opened.open();
eq(statusReads, 1, '打开前只读一次当前进程，不自动轮询或调用模型');
eq(opened.calls.opened.length, 1);
eq(opened.calls.opened[0].name, 'open_local_preview_url');
eq(opened.calls.opened[0].args.url, 'http://localhost:5173/');
eq(opened.calls.busy, [true, false]);
for (const patch of [{ disabled: true }, { previewProcess: undefined }, { previewProcess: { ...openingProcess, workspace: 'D:/other' } },
  { previewProcess: { ...openingProcess, handle: 'historical-only' } }]) {
  const blocked = openingFixture(patch, html);
  const readsBefore = statusReads;
  await blocked.open();
  eq(blocked.calls.opened, patch.disabled ? [] : [{ name: 'open_artifact_web', args: { path: html.path } }]);
  eq(statusReads, readsBefore, '禁用或项目/句柄缺失时不读取进程，也不打开地址');
  eq(blocked.calls.previews, [], '无法核验的地址只回退当前HTML成果的浏览器确认链路，不打开旧地址');
}
for (const nativeResponse of [{ ...openingSnapshot, pid: 92 }, { ...openingSnapshot, id: 'wrong' }, { ...openingSnapshot, running: undefined }, new Error('unavailable')]) {
  window.__TAURI_INTERNALS__.invoke = async () => { if (nativeResponse instanceof Error) throw nativeResponse; return nativeResponse; };
  const unconfirmed = openingFixture();
  await unconfirmed.open();
  eq(unconfirmed.calls.opened, []);
  eq(unconfirmed.calls.notices.some(text => text.includes('暂时无法确认网页预览是否仍在运行')), true);
}
let releaseOpening;
window.__TAURI_INTERNALS__.invoke = async () => new Promise(resolve => { releaseOpening = resolve; });
const lateOpen = openingFixture();
const waitingOpen = lateOpen.open();
lateOpen.box.serial.current++;
releaseOpening({ ...openingSnapshot });
await waitingOpen;
eq(lateOpen.calls.opened, [], '异步检查期间切换成果或禁用后不打开旧地址');
openingSnapshot.running = false;
window.__TAURI_INTERNALS__.invoke = async () => ({ ...openingSnapshot });
const exitedOpen = openingFixture();
await exitedOpen.open();
eq(exitedOpen.calls.opened, [], '确认退出后不会再打开旧预览地址');
eq(exitedOpen.calls.notices.some(text => text.includes('网页预览已停止')), true);
eq(exitedOpen.calls.busy, [true, false]);
console.log(`PASS: 完成卡、预览退出/脚本运行/执行中断/补交/待检查/失败引导与输入保护 ${assertions} 条断言`);
