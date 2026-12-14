import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as React from 'react';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { appendLocalFileReference, splitFileReferences } from '../api/localFileBrowser';
import './ssr-css-loader';

Object.assign(globalThis, { React });

const { TaskStatusBar } = await import('../ideWorkbench/TaskStatusBar');
const { fileStatistics } = await import('../ideWorkbench/taskStatistics');
const { PanelState, WIP } = await import('../ideWorkbench/PanelState');

// 执行真实 Composer 的 hooks 前缀和异步 handler；不把 VM 回归冒充真实 IDE 宿主验收。
const composerSource = readFileSync(new URL('../ideWorkbench/Composer.tsx', import.meta.url), 'utf8');
const composerAst = ts.createSourceFile('Composer.tsx', composerSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const composer = composerAst.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'Composer');
assert.ok(composer?.body);
const boundary = composer.body.statements.find(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(item => ts.isArrayBindingPattern(item.name)
    && item.name.elements.some(element => ts.isBindingElement(element) && element.name.getText(composerAst) === 'dragging')));
assert.ok(boundary);
const composerPrefix = composerSource.slice(composer.body.getStart(composerAst) + 1, boundary.getStart(composerAst));
const referenceCode = ts.transpileModule(`globalThis.renderReferences = (props) => { ${composerPrefix}
  return { changeReference, referencePending, referenceEpoch, mounted }; };`, {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
}).outputText;
function referenceFixture() {
  let cursor = 0, initialized = false;
  const hooks: unknown[] = [], cleanups: Array<() => void> = [], layoutEffects: Array<() => void> = [];
  const calls: Array<{ type: string; payload: unknown }> = [], errors: string[] = [], drafts: string[] = [], states: boolean[] = [];
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
  const gate = new Promise((a, b) => { resolve = a; reject = b; });
  const props = { snapshot: { workspace: 'D:/task', sessionId: 'one', conversations: [{ id: 'conversation-one', selected: true }], running: false, querying: false },
    draft: '原草稿', sending: false, selecting: false, onDraft: (value: string) => drafts.push(value), onError: (value: string) => errors.push(value) };
  const box = { Error, appendLocalFileReference,
    useRef: (value: unknown) => { const index = cursor++; if (!initialized) hooks[index] = { current: value }; return hooks[index]; },
    useState: () => [false, (value: boolean) => states.push(value)],
    useEffect: (callback: () => () => void) => { if (!initialized) cleanups.push(callback()); },
    useLayoutEffect: (callback: () => void) => { layoutEffects.push(callback); },
    request: (type: string, payload: unknown) => { calls.push({ type, payload }); return gate; },
    renderReferences: undefined as unknown as (value: typeof props) => { changeReference: (path?: string) => Promise<void>; referencePending: { current: boolean }; referenceEpoch: { current: { key: string; value: number } }; mounted: { current: boolean } },
  };
  vm.runInNewContext(referenceCode, box);
  const render = (commit = true) => {
    cursor = 0; layoutEffects.length = 0;
    const result = box.renderReferences({ ...props, snapshot: { ...props.snapshot } });
    initialized = true;
    if (commit) layoutEffects.forEach(effect => effect());
    return result;
  };
  let current = render();
  return { props, calls, errors, drafts, states, resolve, reject, current: () => current,
    render: () => { current = render(); return current; }, abandonRender: () => { render(false); },
    unmount: () => cleanups.forEach(cleanup => cleanup()) };
}

test('IDE 参考选择使用原生请求且保留最新草稿，取消和重复点击不追加引用', async () => {
  for (const cancelled of [false, true]) {
    const f = referenceFixture(); const pending = f.current().changeReference();
    await f.current().changeReference(); await f.current().changeReference('D:/reference');
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0].type, 'chooseReferenceRoot');
    assert.equal(Object.keys(f.calls[0].payload as object).length, 0, '网页不能提交任意授权路径');
    f.props.draft = '等待期间的新草稿'; f.render();
    f.resolve(cancelled ? { cancelled: true } : { path: 'D:/reference' }); await pending;
    assert.equal(f.drafts.length, cancelled ? 0 : 1);
    if (!cancelled) { assert.equal(splitFileReferences(f.drafts[0]).text, '等待期间的新草稿'); assert.deepEqual(splitFileReferences(f.drafts[0]).paths, ['D:/reference']); }
    assert.deepEqual(f.states, [true, false]); assert.equal(f.current().referencePending.current, false);
    assert.deepEqual(f.errors, []);
  }
});
test('IDE 未提交的渲染不替换参考操作的草稿和会话身份', async () => {
  const f = referenceFixture(); const pending = f.current().changeReference();
  f.props.snapshot.sessionId = 'abandoned-session'; f.props.draft = '未提交草稿'; f.abandonRender();
  f.resolve({ path: 'D:/reference' }); await pending;
  assert.equal(f.drafts.length, 1);
  assert.equal(splitFileReferences(f.drafts[0]).text, '原草稿');
  assert.deepEqual(f.errors, []);
});
test('IDE 参考撤销只发撤销请求，不改草稿或切换项目', async () => {
  const f = referenceFixture(); const pending = f.current().changeReference('D:/reference');
  assert.equal(f.calls[0].type, 'revokeReferenceRoot');
  assert.equal((f.calls[0].payload as { path: string }).path, 'D:/reference');
  f.resolve({}); await pending;
  assert.deepEqual(f.drafts, []); assert.equal(f.props.snapshot.workspace, 'D:/task');
});
test('IDE 参考操作在宿主执行、查询、模型选择、准备发送及卸载时拒绝', async () => {
  for (const condition of ['running', 'querying', 'sending', 'selecting', 'unmounted']) {
    const f = referenceFixture();
    if (condition === 'running') f.props.snapshot.running = true;
    if (condition === 'querying') f.props.snapshot.querying = true;
    if (condition === 'sending') f.props.sending = true;
    if (condition === 'selecting') f.props.selecting = true;
    if (condition === 'unmounted') f.unmount();
    f.render(); await f.current().changeReference(); await f.current().changeReference('D:/reference');
    assert.equal(f.calls.length, 0, condition); assert.deepEqual(f.states, [], condition);
  }
});
test('IDE 项目、会话、选中对话身份变更及切走再切回均丢弃迟到成功和错误', async () => {
  for (const identity of ['workspace', 'session', 'conversation', 'roundtrip']) {
    for (const failed of [false, true]) {
      const f = referenceFixture(); const pending = f.current().changeReference();
      if (identity === 'workspace') f.props.snapshot.workspace = 'D:/other';
      if (identity === 'session' || identity === 'roundtrip') f.props.snapshot.sessionId = 'two';
      if (identity === 'conversation') f.props.snapshot.conversations = [{ id: 'conversation-two', selected: true }];
      f.render();
      if (identity === 'roundtrip') { f.props.snapshot.sessionId = 'one'; f.render(); }
      if (failed) f.reject(new Error('OLD_REFERENCE_FAILURE')); else f.resolve({ path: 'D:/reference' });
      await pending;
      assert.deepEqual(f.drafts, [], identity); assert.deepEqual(f.errors, [], identity);
      assert.equal(f.current().referencePending.current, false);
    }
  }
});
test('IDE 卸载后成功或失败不更新状态，当前错误使用最新回调并释放锁', async () => {
  for (const failed of [false, true]) {
    const f = referenceFixture(); const pending = f.current().changeReference(); f.unmount();
    if (failed) f.reject(new Error('UNMOUNTED_FAILURE')); else f.resolve({ path: 'D:/reference' });
    await pending;
    assert.deepEqual(f.states, [true]); assert.deepEqual(f.errors, []); assert.deepEqual(f.drafts, []);
    assert.equal(f.current().referencePending.current, false);
  }
  const f = referenceFixture(); const pending = f.current().changeReference();
  const latest: string[] = []; f.props.onError = value => latest.push(value); f.render();
  f.reject(new Error('CURRENT_REFERENCE_FAILURE')); await pending;
  assert.deepEqual(latest, ['CURRENT_REFERENCE_FAILURE']); assert.deepEqual(f.errors, []);
  assert.deepEqual(f.states, [true, false]); assert.equal(f.current().referencePending.current, false);
});
test('IDE Enter 发送处理器在参考选择期间同步拦截，并保留换行与输入法语义', () => {
  let handler: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText(composerAst) === 'onKeyDown'
      && (ts.isJsxOpeningElement(node.parent.parent) || ts.isJsxSelfClosingElement(node.parent.parent))
      && node.parent.parent.tagName.getText(composerAst) === 'ComposerEditor'
      && ts.isJsxExpression(node.initializer!) && node.initializer.expression) handler = node.initializer.expression;
    ts.forEachChild(node, visit);
  }
  visit(composerAst); assert.ok(handler);
  const compiled = ts.transpileModule(`globalThis.keydown = ${handler.getText(composerAst)};`, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
  for (const [disabled, pending, key, shift, composing, keyCode, sent] of [
    [false, false, 'Enter', false, false, 13, 1], [false, true, 'Enter', false, false, 13, 0],
    [true, false, 'Enter', false, false, 13, 0], [false, false, 'Enter', true, false, 13, 0],
    [false, false, 'Enter', false, true, 13, 0], [false, false, 'a', false, false, 65, 0],
    [false, false, 'Enter', false, false, 229, 0],
  ] as const) {
    let sends = 0, prevented = 0;
    const box = { disabled, referencePending: { current: pending }, props: { onSend: () => sends++ }, keydown: undefined as unknown as (event: unknown) => void };
    vm.runInNewContext(compiled, box);
    box.keydown({ key, shiftKey: shift, nativeEvent: { isComposing: composing, keyCode }, preventDefault: () => prevented++ });
    assert.equal(sends, sent); assert.equal(prevented, key === 'Enter' && !shift && !composing && keyCode !== 229 ? 1 : 0);
  }
});

test('文件统计只接受真实通知中的安全非负整数与精确标记', () => {
  const event = { type: 'notice', kind: 'file-stats', files: 3, additions: 120, deletions: 45, exact: true };
  assert.deepEqual(fileStatistics(event), { files: 3, additions: 120, deletions: 45, exact: true });
  assert.deepEqual(fileStatistics({ ...event, files: 0, additions: 0, deletions: 0, exact: false }),
    { files: 0, additions: 0, deletions: 0, exact: false });
  for (const invalid of [undefined, -1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    for (const field of ['files', 'additions', 'deletions']) assert.equal(fileStatistics({ ...event, [field]: invalid }), undefined);
  }
  assert.equal(fileStatistics({ ...event, type: 'text' }), undefined);
  assert.equal(fileStatistics({ ...event, kind: 'context' }), undefined);
  assert.equal(fileStatistics({ ...event, exact: undefined }), undefined);
});

test('任务统计不伪造进程或文件数，执行回执和计划归入当前轮', () => {
  const common = { running: false, onReview: () => undefined };
  assert.match(renderToStaticMarkup(<TaskStatusBar {...common} />), /就绪/);
  assert.match(renderToStaticMarkup(<TaskStatusBar {...common} running />), /执行中/);
  assert.match(renderToStaticMarkup(<TaskStatusBar {...common} english />), /Ready/);
  assert.match(renderToStaticMarkup(<TaskStatusBar {...common} running english />), /Running/);
  const turn = { id: 0, text: '', reply: '', thinking: '', attachments: [], tools: [
    { id: 'read', name: 'read_file', preview: '', summary: '' },
    { id: 'cmd', name: 'exec_command', preview: '', summary: '' },
  ] };
  const progress = { summary: '', status: 'approved', steps: [{ text: '测试', s: 'done' }, { text: '构建', s: 'doing' }] };
  const active = renderToStaticMarkup(<TaskStatusBar {...common} running turn={turn} progress={progress} />);
  assert.match(active, /1 执行中/); assert.match(active, /1\/2/); assert.doesNotMatch(active, /个文件/);
  assert.match(renderToStaticMarkup(<TaskStatusBar {...common} turn={turn} />), /1 次命令/);
  const files = { files: 3, additions: 120, deletions: 45, exact: false };
  const output = renderToStaticMarkup(<TaskStatusBar {...common} files={files} />);
  assert.match(output, /查看本轮变更/); assert.match(output, /≈/); assert.match(output, /120/); assert.match(output, /45/);
  assert.doesNotMatch(renderToStaticMarkup(<TaskStatusBar {...common} files={{ ...files, exact: true }} />), /≈/);
});

test('管理面板等待、失败、空和未适配状态均有可读反馈', () => {
  assert.match(renderToStaticMarkup(<PanelState title="暂无记录" />), /role="status"/);
  assert.match(renderToStaticMarkup(<PanelState kind="loading" title="读取中" />), /ide-spinner/);
  const failure = renderToStaticMarkup(<PanelState kind="error" title="读取失败" description="程序未连接" onRetry={() => undefined} />);
  assert.match(failure, /role="alert"/); assert.match(failure, /程序未连接/); assert.match(failure, /重试读取/);
  assert.match(renderToStaticMarkup(<WIP />), /功能开发中，敬请期待/);
});
