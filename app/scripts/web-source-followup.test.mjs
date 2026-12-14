import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { collectTaskArtifacts } from '../src/api/artifacts.ts';
import { continuationReference } from '../src/api/messageQuote.ts';
import { primaryTaskArtifact, taskFollowupReason, taskFollowupPrompt, taskScriptArtifact, taskPreview, PREVIEW_CONTINUE_PROMPT } from '../src/api/taskCompletion.ts';
import { startProcess, liveProcessHandle } from '../src/api/processes.ts';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';

let nativeCalls = 0;
let requests = 0;
globalThis.React = React;
globalThis.window = { __TAURI_INTERNALS__: { invoke: createPersistentKvFixture(async () => { nativeCalls++; throw new Error('Fixture forbids native calls'); }) } };
globalThis.fetch = async () => { requests++; throw new Error('Fixture forbids network requests'); };
const cssHook = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { TaskArtifacts } = await import('../src/components/TaskArtifacts.tsx');
cssHook.deregister();
const source = readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function declaration(name) {
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = `const ${name} = ${node.initializer.getText(ast)};`;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(found, `${name} must come from the real Chat component`);
  return found;
}
const handlerCode = ts.transpileModule(['followupReason', 'prepareTaskFollowup'].map(declaration).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
}).outputText;
const completedFiles = paths => collectTaskArtifacts({ activity: { entries: paths.map((file, id) => ({
  id, kind: 'tool', tool: 'write_file', file, label: '写入', phase: 'coding', status: 'completed', startedAt: 1,
})) } });
const messageFor = paths => ({ t: 'text', runId: 'fixture:1', taskWorkspacePath: 'D:/project',
  artifacts: completedFiles(paths), delivery: { required: true, changedPaths: paths }, verification: { status: 'failed', command: 'npm test' } });
const inputFor = message => ({ messages: [{ t: 'user', text: '改一下网页按钮' }, message], index: 1,
  workspacePath: 'D:/project', archived: false, busy: false, draft: '', attachments: 0, references: 0, editing: false, configuring: false, queued: false });
function handlerFixture(message) {
  const session = { id: 'one', workspacePath: 'D:/project', status: 'done', messages: inputFor(message).messages };
  const state = { mode: 'work' };
  const calls = { drafts: [], focus: 0, scroll: 0, sideEffects: 0 };
  const forbidden = () => { calls.sideEffects++; throw new Error('Preparing a draft must not execute work'); };
  const box = { s: session, state, workspacePath: 'D:/project', isArchived: false, sessionSending: false,
    sendPreparing: false, workspaceSelecting: false, checkpointBusy: false, attachments: [], references: [],
    editingMessage: null, pastedConfig: null, currentRunKey: 'work:one',
    visibleSessionRef: { current: { id: 'one', mode: 'work' } }, latestState: { current: { ...state, session } },
    currentDraft: { current: '' }, queueRef: { current: [] }, runsRef: { current: new Map() },
    checkpointOperation: { current: false }, workspaceSelectionPending: { current: false }, preparingSend: { current: null },
    curSession: live => live.session, workspacePathKey: path => path.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase(),
    taskFollowupReason, taskFollowupPrompt, continuationReference,
    setReferences: value => { box.references = value; }, setDraft: value => calls.drafts.push(value),
    textareaRef: { current: { focus: () => calls.focus++, scrollIntoView: () => calls.scroll++ } },
    send: forbidden, fetch: forbidden, dispatch: forbidden,
  };
  vm.runInNewContext(handlerCode + '\nglobalThis.prepare = prepareTaskFollowup;', box);
  return { box, session, calls, click: () => box.prepare(message, 1, 'web-preview') };
}
const completion = { disabled: false, undoDisabled: true, undoReason: 'fixture', onUndo() {}, onContinue() {}, onPreparePreview() {}, onPrepareScript() {} };
const render = (artifacts, patch = {}) => renderToStaticMarkup(React.createElement(TaskArtifacts, {
  artifacts, workspacePath: 'D:/project', completion: { ...completion, ...patch },
}));

for (const path of ['src/App.tsx', 'src/App.JSX', 'src/Counter.vue', 'src/App.svelte']) {
  test(`${path}: completed file evidence exposes the web followup`, () => {
    const message = messageFor(['vite.config.js', path]);
    assert.equal(message.artifacts.find(item => item.path === path)?.preview, 'text');
    assert.equal(taskFollowupReason(inputFor(message), 'web-preview'), undefined);
    assert.equal(primaryTaskArtifact(message.artifacts)?.path, path, 'page source takes priority over configuration scripts');
    assert.equal(taskScriptArtifact(message.artifacts), undefined);
  });
  test(`${path}: real result card explains source preview and shows an actionable button`, () => {
    const markup = render(messageFor(['vite.config.js', path]).artifacts);
    assert.match(markup, /<button[^>]*>检查 Node\.js<\/button>/);
    assert.match(markup, /只检查本机 Node\.js；不运行或安装/);
    assert.match(markup, /<button[^>]*>准备运行网页<\/button>/);
    assert.doesNotMatch(markup, /<button[^>]*disabled=""[^>]*>准备运行网页<\/button>/);
    assert.ok(markup.indexOf('准备运行网页') < markup.indexOf('<details'), 'the next step stays visible');
    assert.match(markup, /页面源文件/);
    assert.match(markup, /预览只显示代码/);
    assert.doesNotMatch(markup, /预览只能查看静态布局|脚本运行提示/);
    assert.match(markup, /文件：src\//);
    assert.equal(nativeCalls, 0);
    assert.equal(requests, 0);
  });
  test(`${path}: real Chat handler only prepares one draft and retains task evidence`, () => {
    const message = messageFor([path]);
    const before = structuredClone(message);
    const fixture = handlerFixture(message);
    fixture.click();
    fixture.click();
    assert.deepEqual(fixture.calls.drafts, [PREVIEW_CONTINUE_PROMPT]);
    assert.equal(fixture.calls.focus, 1);
    assert.equal(fixture.calls.scroll, 1);
    assert.equal(fixture.calls.sideEffects, 0);
    assert.deepEqual(message, before);
    assert.equal(nativeCalls, 0);
    assert.equal(requests, 0);
  });
}

test('page sources keep all current input and task guards', () => {
  const message = messageFor(['src/App.tsx']);
  for (const patch of [{ archived: true }, { busy: true }, { queued: true }, { draft: '保留草稿' },
    { attachments: 1 }, { references: 1 }, { editing: true }, { configuring: true }, { workspacePath: 'D:/other' },
    { messages: [...inputFor(message).messages, { t: 'user', text: '另一项任务' }] }]) {
    assert.ok(taskFollowupReason({ ...inputFor(message), ...patch }, 'web-preview'), JSON.stringify(patch));
  }
  for (const change of [fixture => { fixture.box.currentDraft.current = '保留草稿'; },
    fixture => { fixture.box.attachments.push({ name: 'fixture.txt' }); },
    fixture => { fixture.box.references.push({ text: '保留引用' }); },
    fixture => { fixture.session.workspacePath = 'D:/other'; },
    fixture => { fixture.box.visibleSessionRef.current.id = 'other'; },
    fixture => { fixture.box.preparingSend.current = Symbol(); }]) {
    const fixture = handlerFixture(message);
    change(fixture);
    fixture.click();
    assert.deepEqual(fixture.calls.drafts, []);
    assert.equal(fixture.calls.sideEffects, 0);
  }
});

test('failed, pending, deleted and directory evidence cannot supply page followups', () => {
  const artifact = messageFor(['src/App.tsx']).artifacts[0];
  for (const patch of [{ status: 'failed' }, { status: 'pending' }, { kind: 'deletion' }, { kind: 'directory' },
    { kind: 'attempt' }, { detail: '删除文件' }, { detail: '创建目录' }, { path: undefined }]) {
    const artifacts = [{ ...artifact, ...patch }];
    const message = { ...messageFor([]), artifacts };
    assert.ok(taskFollowupReason(inputFor(message), 'web-preview'));
    assert.doesNotMatch(render(artifacts), /准备运行网页|网页运行提示/);
  }
});

test('ordinary source and script files do not imply a webpage', () => {
  for (const path of ['sort.ts', 'sort.js', 'run.py', 'styles.css', 'README.md', 'src/App.tsx.bak']) {
    const message = messageFor([path]);
    assert.ok(taskFollowupReason(inputFor(message), 'web-preview'), path);
    assert.doesNotMatch(render(message.artifacts), /准备运行网页|网页运行提示/);
  }
  assert.equal(taskScriptArtifact(messageFor(['sort.js']).artifacts)?.path, 'sort.js');
});

test('HTML priority and static preview explanation stay intact', () => {
  const artifacts = messageFor(['src/App.tsx', 'index.html']).artifacts;
  assert.equal(primaryTaskArtifact(artifacts)?.path, 'index.html');
  assert.match(render(artifacts), /预览只能查看静态布局/);
  assert.doesNotMatch(render(artifacts), /页面源文件|检查 Node\.js/);
});

test('existing verifiable local preview prevents duplicate preparation', async () => {
  const originalInvoke = window.__TAURI_INTERNALS__.invoke;
  try {
    window.__TAURI_INTERNALS__.invoke = createPersistentKvFixture(async command => {
      assert.equal(command, 'start_process');
      return { id: 'source-preview', pid: 161, running: true, exit_code: null, stdout: '', stderr: '', pty: false, rows: null, cols: null };
    });
    await startProcess('fixture', [], undefined, false, undefined, undefined, 'D:/project');
    const process = { handle: liveProcessHandle('source-preview'), workspace: 'D:/project' };
    const message = messageFor(['src/App.tsx']);
    const input = { ...inputFor(message), index: 2, messages: [{ t: 'user' }, { t: 'activity', activity: { workspacePath: 'D:/project', entries: [
      { status: 'completed', previewUrl: 'http://127.0.0.1:5173/', processHandle: process.handle },
    ] } }, message] };
    assert.match(taskFollowupReason(input, 'web-preview'), /已有本机预览地址/);
    assert.doesNotMatch(render(message.artifacts, { previewUrl: 'http://127.0.0.1:5173/', previewProcess: process }), /准备运行网页|网页运行提示/);
  } finally { window.__TAURI_INTERNALS__.invoke = originalInvoke; }
});

for (const [label, patch] of [
  ['missing handle', {}],
  ['historical handle', { processHandle: 'historical-preview' }],
  ['different workspace', { processHandle: 'historical-preview', workspacePath: 'D:/other' }],
  ['missing workspace', { processHandle: 'historical-preview', workspacePath: undefined }],
]) {
  test(`unavailable preview (${label}) preserves file access and permits guarded preparation`, () => {
    const message = messageFor(['index.html']);
    const activity = { workspacePath: 'D:/project', ...patch, entries: [
      { status: 'completed', previewUrl: 'http://127.0.0.1:5173/', processHandle: patch.processHandle },
    ] };
    const messages = [{ t: 'user' }, { t: 'activity', activity }, message];
    const before = structuredClone(messages);
    const preview = taskPreview(messages, 2);
    assert.equal(preview?.url, undefined, 'unusable addresses must not take over the primary result');
    assert.equal(preview?.unavailable, true);
    assert.notEqual(preview?.stopped, true, 'an unknown process does not prove the server stopped');
    assert.equal(taskFollowupReason({ ...inputFor(message), messages, index: 2 }, 'web-preview'), undefined);
    for (const completion of [
      { previewUrl: preview?.url, previewUnavailable: preview?.unavailable, previewProcess: preview?.process },
      { previewUrl: 'http://127.0.0.1:5173/', previewProcess: patch.processHandle
        ? { handle: patch.processHandle, workspace: activity.workspacePath } : undefined },
    ]) {
      const markup = render(message.artifacts, completion);
      assert.match(markup, /<button[^>]*>准备运行网页<\/button>/);
      assert.doesNotMatch(markup, /<button[^>]*disabled=""[^>]*>打开成果<\/button>/);
      assert.match(markup, /无法确认原网页预览是否仍在运行/);
      assert.doesNotMatch(markup, /网页预览已停止/);
      assert.match(markup, /文件：index.html/);
    }
    const fixture = handlerFixture(message);
    fixture.session.messages = messages;
    fixture.box.prepare(message, 2, 'web-preview');
    fixture.box.prepare(message, 2, 'web-preview');
    assert.deepEqual(fixture.calls.drafts, [PREVIEW_CONTINUE_PROMPT]);
    assert.equal(fixture.calls.sideEffects, 0);
    assert.deepEqual(messages, before, 'file, failed check and activity evidence stay intact');
    assert.equal(nativeCalls, 0);
    assert.equal(requests, 0);
  });
}

test('blocked source followups remain visible with the actual reason', () => {
  const artifacts = messageFor(['src/App.tsx']).artifacts;
  const markup = render(artifacts, { previewReason: '请先发送或清空输入框中的内容、附件和引用。' });
  assert.match(markup, /<button[^>]*disabled=""[^>]*>准备运行网页<\/button>/);
  assert.match(markup, /请先发送或清空输入框中的内容、附件和引用。/);
  assert.equal(nativeCalls, 0);
  assert.equal(requests, 0);
});
