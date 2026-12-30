import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { selectSessionDirectory } from '../src/api/sessionProjectBinding.ts';
import * as taskCompletion from '../src/api/taskCompletion.ts';

let nativeCalls = 0;
let requests = 0;
globalThis.React = React;
globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => { nativeCalls++; throw new Error('Fixture forbids native calls'); } } };
globalThis.fetch = async () => { requests++; throw new Error('Fixture forbids network requests'); };
const cssHook = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { TaskArtifacts } = await import('../src/components/TaskArtifacts.tsx');
cssHook.deregister();
const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function declaration(name, optional = false) {
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = `const ${name} = ${node.initializer.getText(ast)};`;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  if (!optional) assert.ok(found, `${name} must come from the real Chat component`);
  return found ?? '';
}
const handlerCode = ts.transpileModule([
  declaration('selectRecentWorkspace'), declaration('continueReason', true), declaration('continueTask', true), declaration('renderMessage'),
].join('\n'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;

function fixture(type = 'text', taskWorkspacePath = 'D:/project-a') {
  const message = { id: 'result', t: type, text: '完成', runId: 'one:1', taskWorkspacePath,
    artifacts: [{ id: 'change:index.html', kind: 'change', path: 'index.html', title: 'index.html', status: 'ok', preview: 'html' }],
    verification: { status: 'failed', command: 'npm test', exitCode: 1 },
    delivery: { required: true, changedPaths: ['index.html'] } };
  const session = { id: 'one', status: 'done', workspacePath: 'D:/project-a', messages: [{ t: 'user', text: '做个网页' }, message] };
  const calls = { focus: 0, scroll: 0, native: [], drafts: [], toasts: [], dispatches: [], props: [] };
  let nextWorkspace = session.workspacePath;
  const workspacePathKey = path => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const box = { exports: {}, require, selectSessionDirectory, firstConversation: false, ...taskCompletion,
    s: session, state: { mode: 'work', recentWorkspacePaths: [] }, workspacePath: session.workspacePath,
    visibleSessionRef: { current: { id: 'one', mode: 'work' } }, latestState: { current: { mode: 'work', session } },
    curSession: live => live.session, workspacePathKey, currentRunKey: 'work:one',
    isArchived: false, sessionSending: false, checkpointBusy: false, sendPreparing: false, workspaceSelecting: false,
    workspaceSelectionPending: { current: false }, preparingSend: { current: null }, checkpointOperation: { current: false },
    workspaceResolutionRef: { current: 0 }, sessionEpoch: { current: { value: 0 } }, workspaceSourceRef: { current: 'session' },
    taskContinuationRef: { current: null }, setTaskContinuation: () => {},
    runsRef: { current: new Map() }, queueRef: { current: [] }, runKey: (mode, id) => `${mode}:${id}`, hasSession: true,
    activeCheckpoint: undefined, renderMetrics: () => null, messageActions: () => null, taskPreview: () => undefined,
    TaskResultDetails: props => props.children(props.message.artifacts ?? [], true),
    followupReason: () => undefined, deliverySummary: () => '已有文件，检查失败', visibleResponse: text => text,
    ResponseMarkdown: ({ text }) => React.createElement('p', null, text), VerificationEvidence: () => null,
    AssistantContent: ({ text }) => React.createElement('p', null, text),
    AssistantConclusion: props => React.createElement('div', null, props.children),
    TaskArtifacts: props => { calls.props.push(props); return null; },
    textareaRef: { current: { focus: () => calls.focus++, scrollIntoView: () => calls.scroll++ } },
    currentDraft: { current: '保留草稿：把按钮改大' }, attachments: [{ name: 'fixture.txt' }], references: [{ text: '保留引用' }],
    setDraft: value => calls.drafts.push(value),
    setWorkspaceRoot: async path => { calls.native.push(['workspace', path]); return { path, name: path.split('/').at(-1) }; },
    setWorkspaceSelecting: value => { box.workspaceSelecting = value; },
    setWorkspacePath: path => { nextWorkspace = path; }, setWorkspaceFailure() {}, setWorkspacePathError() {}, setWorkspaceMenuOpen() {},
    rememberWorkspacePath: (paths, path) => [...paths, path], notifyWorkspaceChanged() {}, setIndexing() {}, setIndexStatus() {},
    refreshWorkspaceIndex: async path => { calls.native.push(['index', path]); return {}; },
    toast: text => calls.toasts.push(text), showWorkspaceFailure: error => { throw error; },
    window: { dispatchEvent() {} }, Event: class {},
    dispatch: action => {
      calls.dispatches.push(action);
      if (action.type === 'START_NEW_SESSION') {
        box.latestState.current.session = action.payload.workspacePath === session.workspacePath
          ? session : { id: 'new', messages: [], workspacePath: action.payload.workspacePath };
      }
      if (action.type === 'UPDATE_SESSION') box.latestState.current.session = { ...box.latestState.current.session, ...action.payload.patch };
    },
  };
  vm.runInNewContext(handlerCode + '\nglobalThis.render = renderMessage; globalThis.changeWorkspace = selectRecentWorkspace;', box);
  const render = () => {
    renderToStaticMarkup(box.render(message, 1));
    return calls.props.at(-1);
  };
  const markup = props => renderToStaticMarkup(React.createElement(TaskArtifacts, props));
  // 原结果仍来自旧会话，切换项目只改变当前工作目录，不能把原结果塞进新会话。
  const rerender = () => { box.s = box.latestState.current.session.id === session.id ? box.latestState.current.session : { ...session, workspacePath: nextWorkspace }; box.workspacePath = nextWorkspace; return render(); };
  return { box, calls, message, render, markup, rerender, changeWorkspace: path => box.changeWorkspace(path) };
}

for (const type of ['text', 'agent']) {
  test(`${type}: switching the real session workspace blocks editing the previous project`, async () => {
    const f = fixture(type);
    const before = structuredClone(f.message);
    f.render();
    await f.changeWorkspace('D:/project-b');
    assert.equal(f.box.latestState.current.session.workspacePath, 'D:/project-b');
    const props = f.rerender();
    assert.equal(props.workspacePath, 'D:/project-a', 'old results keep their original file viewing workspace');
    assert.match(props.completion.continueReason ?? '', /切回这轮任务的项目文件夹/);
    assert.equal(props.completion.disabled, false, 'viewing old results remains available');
    const markup = f.markup(props);
    assert.match(markup, /<button[^>]*disabled=""[^>]*>接着改<\/button>/);
    assert.match(markup, /请先切回这轮任务的项目文件夹。/);
    assert.ok(markup.indexOf('请先切回这轮任务的项目文件夹。') < markup.indexOf('<details'), 'the reason stays visible');
    assert.doesNotMatch(markup, /<button[^>]*disabled=""[^>]*>打开成果<\/button>/);
    props.completion.onContinue();
    assert.equal(f.calls.focus, 0);
    assert.deepEqual(f.message, before);
    assert.deepEqual(f.calls.drafts, []);
  });

  test(`${type}: a captured click cannot continue after the live workspace changes`, async () => {
    const f = fixture(type);
    const props = f.render();
    await f.changeWorkspace('D:/project-b');
    props.completion.onContinue();
    assert.equal(f.calls.focus, 0, 'the handler must reread the live session before focusing');
    assert.equal(f.calls.scroll, 0);
    assert.deepEqual(f.calls.drafts, []);
  });
}

test('returning to the original project focuses existing input without side effects', async () => {
  const f = fixture();
  const original = structuredClone(f.message);
  const input = [f.box.currentDraft.current, f.box.attachments, f.box.references];
  await f.changeWorkspace('D:/project-b'); f.rerender();
  await f.changeWorkspace('D:/project-a');
  const props = f.rerender();
  const callsBefore = structuredClone({ native: f.calls.native, dispatches: f.calls.dispatches, toasts: f.calls.toasts });
  assert.equal(props.completion.continueReason, undefined);
  assert.doesNotMatch(f.markup(props), /<button[^>]*disabled=""[^>]*>接着改<\/button>/);
  props.completion.onContinue();
  assert.equal(f.calls.focus, 1);
  assert.equal(f.calls.scroll, 1);
  assert.deepEqual(f.calls.drafts, []);
  assert.deepEqual([f.box.currentDraft.current, f.box.attachments, f.box.references], input);
  assert.deepEqual(f.message, original);
  assert.deepEqual(structuredClone({ native: f.calls.native, dispatches: f.calls.dispatches, toasts: f.calls.toasts }), callsBefore);
  assert.equal(nativeCalls, 0);
  assert.equal(requests, 0);
});

test('the latest result guard prevents focusing input from an older task', () => {
  const f = fixture();
  const stale = f.render();
  f.box.latestState.current.session = { ...f.box.s, messages: [...f.box.s.messages, { t: 'user', text: '新任务' }] };
  stale.completion.onContinue();
  assert.equal(f.calls.focus, 0);
  const props = f.rerender();
  assert.match(props.completion.continueReason ?? '', /最新一轮/);
  assert.match(f.markup(props), /<button[^>]*disabled=""[^>]*>接着改<\/button>/);
});

test('stale clicks retain session identity, live operation, and result identity guards', () => {
  for (const change of [f => { f.box.visibleSessionRef.current.id = 'other'; },
    f => { f.box.latestState.current.mode = 'other'; },
    f => { f.box.latestState.current.session = { ...f.box.s, id: 'other' }; },
    f => { f.box.latestState.current.session = { ...f.box.s, archivedAt: 'fixture' }; },
    f => { f.box.latestState.current.session = { ...f.box.s, status: 'run' }; },
    f => { f.box.latestState.current.session = { ...f.box.s, messages: [f.box.s.messages[0], { ...f.message }] }; },
    f => { f.box.runsRef.current.set('work:one', {}); },
    f => { f.box.workspaceSelectionPending.current = true; },
    f => { f.box.preparingSend.current = Symbol(); },
    f => { f.box.checkpointOperation.current = true; }]) {
    const f = fixture();
    const props = f.render(); change(f); props.completion.onContinue();
    assert.equal(f.calls.focus, 0);
    assert.deepEqual(f.calls.drafts, []);
  }
});

test('missing or different project identities cannot imply a continuation target', () => {
  for (const path of ['', 'D:/project-b', 'D:/project-a/child', 'D:/project-a-other']) {
    const f = fixture('text', path);
    const props = f.render();
    assert.match(props.completion.continueReason ?? '', /切回这轮任务的项目文件夹/);
    props.completion.onContinue();
    assert.equal(f.calls.focus, 0);
  }
  const normalized = fixture('text', 'd:\\PROJECT-A\\');
  normalized.render().completion.onContinue();
  assert.equal(normalized.calls.focus, 1, 'workspace identity retains existing normalization');
});
