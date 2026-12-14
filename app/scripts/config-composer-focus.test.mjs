import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { register } from 'tsx/esm/api';
register();
const { containsPastedCredential } = await import('../src/api/pasteConfig/chatGuard.ts');

const source = readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let interception;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'interceptCredential') interception = node.initializer;
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(interception, '必须执行真实Chat凭据拦截函数');
function fixture(editing = false) {
  const original = '做一个可以打开的小网页';
  const calls = { drafts: [], notices: [], deleted: [] };
  const forbidden = () => assert.fail('认证信息拦截不得发送、识别配置、写凭据或持久化');
  const box = { containsPastedCredential, toast: text => calls.notices.push(text),
    currentDraft: { current: original }, editingMessage: editing ? { draft: original } : null,
    draftKey: 'work:fixture', sessionDrafts: { current: { delete: key => calls.deleted.push(key) } },
    setDraft: value => calls.drafts.push(value), send: forbidden, fetch: forbidden, dispatch: forbidden,
    setAttachments: forbidden, setReferences: forbidden, setPastedConfig: forbidden,
    localStorage: new Proxy({}, { get: forbidden, set: forbidden }), invoke: forbidden };
  vm.runInNewContext(ts.transpileModule(`globalThis.intercept = ${interception.getText(ast)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
  }).outputText, box);
  return { box, calls, original };
}
// 9fb2034 removed automatic connection/config parsing. The current contract is
// to reject credentials before sending and direct users to manual settings.
for (const secret of ['sk-fixture-not-a-real-credential', 'Authorization: Bearer fixture-token-not-real-123']) {
  test('主动粘贴认证信息阻止发送并保留原任务输入，不打开自动配置面板 ' + secret.split(':')[0], () => {
    const f = fixture();
    assert.equal(f.box.intercept(secret), true);
    assert.equal(f.box.currentDraft.current, f.original);
    assert.deepEqual(f.calls.drafts, []);
    assert.deepEqual(f.calls.deleted, []);
    assert.equal(f.calls.notices.length, 1);
    assert.match(f.calls.notices[0], /已阻止发送.*设置.*模型.*手动填写.*不会识别或保存/);
    assert.ok(!f.calls.notices[0].includes(secret), '提示不得回显凭据');
  });
}
test('普通文本不误拦截、不清草稿且没有副作用', () => {
  const f = fixture();
  assert.equal(f.box.intercept(f.original, true), false);
  assert.equal(f.box.currentDraft.current, f.original);
  assert.deepEqual(f.calls, { drafts: [], notices: [], deleted: [] });
});
test('提交前检测到草稿凭据只清当前草稿，保留编辑中的原任务', () => {
  for (const editing of [false, true]) {
    const f = fixture(editing);
    assert.equal(f.box.intercept('sk-fixture-not-a-real-credential', true), true);
    assert.deepEqual(f.calls.drafts, ['']);
    assert.deepEqual(f.calls.deleted, ['work:fixture']);
    assert.equal(f.box.currentDraft.current, editing ? f.original : '');
  }
});
test('真实Chat在粘贴、发送和引用入口拦截，不挂载旧配置面板', () => {
  assert.doesNotMatch(source, /PasteConfigPanel|paste-config-intercept|className="empty-setup"/);
  assert.match(source, /if \(containsPastedCredential\(pasted\)\) \{ event\.preventDefault\(\); interceptCredential\(pasted\); return; \}/);
  assert.match(source, /if \(!retry && credentialText && interceptCredential\(credentialText,/);
  assert.match(source, /setReferences\(items => items\.filter\(item => !containsPastedCredential\(item\.text\)\)\)/);
});
