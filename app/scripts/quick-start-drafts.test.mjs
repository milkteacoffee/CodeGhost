import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { QUICK_STARTS, PROJECT_QUICK_STARTS, canFillQuickStart } from '../src/api/quickStarts.ts';
import { PRODUCT_SLOGAN, PRODUCT_PROMISE } from '../src/data/product.ts';
import { containsPastedCredential } from '../src/api/pasteConfig/chatGuard.ts';

const ready = { draft: '', attachments: 0, references: 0, archived: false, busy: false, editing: false };
const source = readFileSync(new URL('../src/components/Chat.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('Chat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handler;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'fillQuickStart') handler = node.initializer;
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(handler);
const code = ts.transpileModule('globalThis.fill = ' + handler.getText(ast), {
  compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.None },
}).outputText;

function fixture(overrides = {}) {
  const writes = [];
  const box = { canFillQuickStart, selectedGeneration: undefined, currentDraft: { current: '' }, draftAttachments: [],
    references: [], isArchived: false, sessionSending: false, preparingSend: { current: null }, workspaceSelecting: false,
    runsRef: { current: new Map() }, MAX_PARALLEL_RUNS: 3, editingMessage: null,
    setDraft: value => writes.push(['draft', value]), setShowCommandAutocomplete: value => writes.push(['command', value]),
    setShowAutocomplete: value => writes.push(['reference', value]), textareaRef: { current: { focus: () => writes.push(['focus']) } },
    ...overrides };
  vm.createContext(box); vm.runInContext(code, box);
  return { box, writes };
}

test('未配置模型也可准备需求，草稿、附件、引用、归档、忙碌与编辑受保护', () => {
  assert.equal(canFillQuickStart(ready), true);
  assert.equal(canFillQuickStart({ ...ready, draft: ' \n\t' }), true);
  for (const blocked of [{ draft: '用户原需求' }, { attachments: 1 }, { references: 1 }, { archived: true }, { busy: true }, { editing: true }]) {
    assert.equal(canFillQuickStart({ ...ready, ...blocked }), false, JSON.stringify(blocked));
  }
});

test('普通与项目示例完整无凭据，项目例子不擅自改写、安装或提交', () => {
  assert.equal(PROJECT_QUICK_STARTS.length, 3);
  const items = [...QUICK_STARTS, ...PROJECT_QUICK_STARTS];
  assert.equal(new Set(items.map(item => item.label)).size, items.length);
  for (const item of items) {
    assert.ok(item.prompt.length > 40);
    assert.equal(containsPastedCredential(item.prompt), false);
    assert.doesNotMatch(item.desc, /点一下开始/);
  }
  assert.match(PROJECT_QUICK_STARTS[0].prompt, /不修改项目/);
  assert.match(PROJECT_QUICK_STARTS[1].prompt, /不提交 Git/);
  assert.match(PROJECT_QUICK_STARTS[2].prompt, /不自动安装依赖/);
});

test('实际填入处理器只更新草稿与焦点，连续点击不覆盖首次选择', () => {
  const result = fixture();
  result.box.fill(QUICK_STARTS[0]);
  assert.equal(result.box.currentDraft.current, QUICK_STARTS[0].prompt);
  assert.deepEqual(result.writes, [['draft', QUICK_STARTS[0].prompt], ['command', false], ['reference', false], ['focus']]);
  result.box.fill(QUICK_STARTS[1]);
  assert.equal(result.writes.length, 4);
  assert.doesNotMatch(handler.getText(ast), /\bsend\(|runAgent|dispatch|invoke|fetch|prepareProjectWorkspace|setTimeout/);
});

test('实际处理器拒绝所有不适用状态，输入框未挂载时仍可安全填入', () => {
  for (const overrides of [{ selectedGeneration: {} }, { currentDraft: { current: '不能覆盖' } }, { draftAttachments: [{}] },
    { references: [{}] }, { isArchived: true }, { sessionSending: true }, { preparingSend: { current: {} } },
    { workspaceSelecting: true }, { runsRef: { current: new Map([[1, {}], [2, {}], [3, {}]]) } }, { editingMessage: {} }]) {
    const result = fixture(overrides); result.box.fill(QUICK_STARTS[0]); assert.deepEqual(result.writes, []);
  }
  const result = fixture({ textareaRef: { current: null } }); result.box.fill(PROJECT_QUICK_STARTS[0]);
  assert.equal(result.box.currentDraft.current, PROJECT_QUICK_STARTS[0].prompt);
  assert.equal(result.writes.length, 3);
});

test('README、开发约束与客户端定位统一，示例入口都使用草稿处理器', () => {
  for (const name of ['../../README.md', '../../AGENTS.md']) {
    const text = readFileSync(new URL(name, import.meta.url), 'utf8'); assert.ok(text.includes(PRODUCT_SLOGAN));
    assert.match(text, /可验证的结果/); assert.match(text, /费用、时间和操作/);
  }
  assert.match(PRODUCT_PROMISE, /可验证的结果/);
  assert.equal((source.match(/onSelect={fillQuickStart}/g) || []).length, 2);
  const component = readFileSync(new URL('../src/components/QuickStartSuggestions.tsx', import.meta.url), 'utf8');
  assert.match(component, /仅填入草稿，不自动执行/); assert.match(component, /disabled={disabled}/);
  assert.doesNotMatch(component, /runAgent|fetch|invoke|\bsend\(/);
});
