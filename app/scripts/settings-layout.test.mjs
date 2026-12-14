import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import './select-scroll.test.mjs';
import { SETTINGS_ADVANCED_KEY, getSettingsAdvanced, setSettingsAdvanced, visibleSettingsTab, settingsContentTab } from '../src/api/settingsViewPrefs.ts';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
};
const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const basic = ['models', 'general', 'appearance', 'skills', 'developer', 'usage', 'agent', 'diagnostics', 'feedback', 'about', 'search'];
const advanced = ['language', 'generation', 'shortcuts'];

test('宽屏设置居中且保留桌面标题栏，来源选择沿用有界控件', () => {
  const settings = source('src/components/settings-shell.css');
  assert.match(settings, /\.settings-workspace \{ position: fixed; inset: 34px 0 0/);
  assert.match(settings, /grid-template-columns: 240px minmax\(0, 1fr\)/);
  assert.match(settings, /@media \(max-width: 1150px\)/);
  const desktop = source('src/styles/desktop-panels.css');
  assert.match(desktop, /@media \(min-width: 1050px\) and \(min-height: 700px\)[\s\S]*margin: auto/);
  const frame = source('src/components/SettingsWorkspaceFrame.tsx');
  assert.match(frame, /className="settings-scrim"/);
  assert.match(frame, /aria-label="返回工作区"[^>]*onClick=\{onBack\}/);
  const transfer = source('src/components/MemoryTransferSettings.tsx');
  assert.doesNotMatch(transfer, /<select[\s>]/);
  assert.match(transfer, /<BoundedSelect aria-label="查看来源项目"/);
  const knowledge = source('src/components/KnowledgeSettings.tsx');
  assert.doesNotMatch(knowledge, /<select[\s>]/);
  assert.match(knowledge, /<BoundedSelect aria-label="知识分类"/);
  assert.match(source('src/components/knowledge-settings.css'), /:is\(input, \.bounded-select, textarea\)/);
});

test('浏览器夹具侧栏断点与真实主界面一致，避免侧栏遮挡被误判为业务控件故障', () => {
  assert.match(source('src/App.tsx'), /matchMedia\('\(max-width: 900px\)'\)/);
  const fixture = source('src/__tests__/ui-boundaries.browser.tsx');
  assert.equal(fixture.match(/sidebarCollapsed: innerWidth <= 900/g)?.length, 2);
});

test('新用户与未知旧值默认收纳，只有显式true显示高级设置', () => {
  for (const value of [null, '', 'false', '1', 'TRUE', '{}', 'null']) {
    storage.clear();
    if (value !== null) storage.set(SETTINGS_ADVANCED_KEY, value);
    assert.equal(getSettingsAdvanced(), false, String(value));
  }
  storage.set(SETTINGS_ADVANCED_KEY, 'true');
  assert.equal(getSettingsAdvanced(), true);
});

test('反复展开收起只写展示键，旧Agent/模型/路由配置逐字节保留', () => {
  storage.clear();
  const existing = {
    'codeghost.agent-settings.v1': '{"skillsEnabled":true,"executionRoundBudget":80,"mcpServers":[{"id":"old","enabled":true}]}',
    'codeghost.provider-config.v1': '{"oneapi-old":{"protocol":"anthropic","baseUrl":"https://gateway.example/v1","groupName":"旧组"}}',
    'codeghost.model-routing.v1': '{"failoverEnabled":true,"readOnlyEconomyEnabled":true}',
    'codeghost.locale-enhancement.v1': '{"profile":"strict"}',
  };
  Object.entries(existing).forEach(([key, value]) => storage.set(key, value));
  for (const enabled of [true, false, true, false]) {
    setSettingsAdvanced(enabled);
    assert.equal(getSettingsAdvanced(), enabled);
    assert.equal(storage.get(SETTINGS_ADVANCED_KEY), String(enabled));
    for (const [key, value] of Object.entries(existing)) assert.equal(storage.get(key), value);
  }
  assert.equal(storage.size, Object.keys(existing).length + 1);
});

test('关闭高级页时回到通用，基础页保留，开启后所有页可达', () => {
  assert.equal(visibleSettingsTab('mcp', false), 'skills');
  assert.equal(visibleSettingsTab('mcp', true), 'skills');
  for (const tab of basic) assert.equal(visibleSettingsTab(tab, false), tab);
  for (const tab of advanced) assert.equal(visibleSettingsTab(tab, false), 'general');
  for (const tab of [...basic, ...advanced]) assert.equal(visibleSettingsTab(tab, true), tab);
});

test('设置开关沿用原生持久化底座，不修改业务配置', () => {
  const prefs = source('src/api/settingsViewPrefs.ts');
  assert.match(prefs, /import \{ persistentStorage \} from '.\/persistentKv'/);
  assert.doesNotMatch(prefs, /localStorage|saveAgentSettings|saveProviderOverride|saveModelRoutingConfig/);
  const settings = source('src/components/Modals.tsx');
  assert.match(settings, /setSettingsAdvanced\(next\)/);
  assert.match(settings, /setShowAdvancedTabs\(next\)/);
  assert.match(settings, /showAdvancedTabs && <LocaleEnhancementSettings/);
  assert.match(settings, /className="set-row memory-budget-row"/);
  assert.match(settings, /await setAgentMemoryLimit\(next\)/);
  assert.match(settings, /<ModalModels advanced=\{showAdvancedTabs\}/);
  assert.match(settings, /<SettingsWorkspaceFrame selected=\{settingsTab\} onSelect=\{selectSettingsTab\}/);
  assert.match(settings, /modelLeaveGuard\.current\(\)/);
  const navigation = source('src/components/SettingsNavigation.tsx');
  assert.doesNotMatch(navigation, /aria-label="高级功能"/);
  assert.match(navigation, /aria-label="搜索设置"/);
  assert.match(navigation, /onClick=\{onBack\}/);
  assert.doesNotMatch(navigation, /saveAgentSettings|saveProviderOverride|saveModelRoutingConfig/);
});

test('回归入口与默认收起的手动模型配置保留', () => {
  const models = source('src/components/ModalModels.tsx');
  assert.match(models, /\[manualModelOpen, setManualModelOpen\] = useState\(false\)/);
  assert.match(models, /aria-haspopup="dialog" onClick=\{\(\) => setManualModelOpen\(true\)\}.*添加模型/);
  assert.match(models, /manualModelOpen && <AddModelDialog .*onClose=\{\(\) => setManualModelOpen\(false\)\}/);
  const { scripts } = JSON.parse(source('package.json'));
  assert.equal(scripts['test:settings-layout'], 'node --import tsx --test scripts/settings-layout.test.mjs');
  assert.equal(scripts['pretest:smoke'].split('npm run test:settings-layout').length - 1, 1);
});

const parse = path => ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function findNode(root, predicate, label) {
  const matches = [];
  function visit(node) {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  assert.equal(matches.length, 1, `${label} 必须唯一`);
  return matches[0];
}
const namedFunction = (tree, name) => findNode(tree,
  node => ts.isFunctionDeclaration(node) && node.name?.text === name, name);
const namedVariable = (tree, name) => findNode(tree,
  node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name, name);
const failureHandler = name => {
  const tree = parse(`src/components/${name}.tsx`);
  return namedVariable(namedFunction(tree, name), 'handleFailureAction').initializer.getText(tree);
};
const paste = parse('src/components/PasteConfigPanel.tsx');
const notice = findNode(namedFunction(paste, 'PasteConfigPanel'),
  node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(paste) === 'ConfigFailureNotice', '粘贴配置失败卡');
const pasteAction = notice.attributes.properties.find(node => ts.isJsxAttribute(node) && node.name.text === 'onAction');
assert.ok(pasteAction && ts.isJsxExpression(pasteAction.initializer) && ts.isArrowFunction(pasteAction.initializer.expression));

// 仅执行生产动作、真实 SET reducer、设置页状态 hook 和首个挂载 effect；不导入组件及其外部依赖。
const store = parse('src/store/store.tsx');
const settings = parse('src/components/Modals.tsx');
const settingsBody = namedFunction(settings, 'ModalSettings').body.statements;
const tabState = settingsBody.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
  ts.isArrayBindingPattern(declaration.name) && declaration.name.elements[0]?.name?.getText(settings) === 'settingsTab'));
const consumeInitialTab = settingsBody.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
  && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'useEffect');
assert.ok(tabState && consumeInitialTab, '必须执行设置页初始化及单次初始页的挂载消费');
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
const settingsCode = compile(`
  const settingsContentTab = ${settingsContentTab.toString()};
  const PREF_KEYS = ${namedVariable(store, 'PREF_KEYS').initializer.getText(store)};
  const reduceState = ${namedFunction(store, 'reducer').getText(store).replace(/^export\s+/, '')};
  const settingsInitialPage = () => {
    ${tabState.getText(settings)}
    const modelLeaveGuard = { current: undefined };
    const useCallback = callback => callback;
    const navigationRevision = { current: 0 };
    const setSkillsFilter = () => { throw new Error('预算入口不应切换技能筛选'); };
    const selectSettingsTab = ${namedVariable(namedFunction(settings, 'ModalSettings'), 'selectSettingsTab').initializer.getText(settings)};
    ${consumeInitialTab.getText(settings)}
    return settingsTab;
  };
  globalThis.reduceState = reduceState;
  globalThis.settingsInitialPage = settingsInitialPage;
`);

function budgetFixture(handler, modalModels) {
  const actions = [];
  const sideEffects = [];
  const forbidden = name => () => { sideEffects.push(name); assert.fail(`预算入口不应执行 ${name}`); };
  const message = { id: 'synthetic-failure', t: 'error', text: '合成预算错误' };
  const s = { id: 'synthetic-session', messages: [message] };
  const box = {
    state: { mode: 'work', modalSettings: false, modalModels }, s,
    failure: { kind: 'budget', action: 'budget' }, failureSource: 'connection', busy: false,
    isArchived: false, sessionSending: false,
    checkpointOperation: { current: false }, workspaceSelectionPending: { current: false }, preparingSend: { current: null },
    visibleSessionRef: { current: { id: s.id, mode: 'work' } },
    currentDraft: { current: '' }, attachments: [], references: [], editingMessage: null, queueRef: { current: [] },
    result: { codingModel: 'synthetic-model' }, pendingModel: undefined,
    ...Object.fromEntries([
      'retryFailureSource', 'interceptCredential', 'setEditingMessage', 'setDraft', 'discoverModels', 'testConnection',
      'testDevelopment', 'connect', 'changeModel', 'setResult', 'setChangingModel', 'setChangingEconomy', 'setFailure',
      'setChoices', 'setSelection', 'setChooseProvider', 'requestAnimationFrame', 'fetch', 'XMLHttpRequest', 'WebSocket',
      'verifyPasteConfig', 'verifyPasteCodingModel', 'applyPasteConfig', 'saveGlobalUsageBudget', 'writePrefs',
    ].map(name => [name, forbidden(name)])),
  };
  for (const name of ['keyRef', 'baseUrlRef', 'customModelRef', 'modelInput', 'input', 'textareaRef']) {
    box[name] = { current: { focus: forbidden(`${name}.focus`), scrollIntoView: forbidden(`${name}.scrollIntoView`) } };
  }
  box.dispatch = action => {
    actions.push(structuredClone(action));
    box.state = box.reduceState(box.state, action);
  };
  runInNewContext(settingsCode + compile(`globalThis.onBudgetAction = ${handler};`), box);
  return { box, actions, sideEffects, message };
}

function settingsVisit(box) {
  let mounted = false;
  let tab;
  const effects = [];
  box.useState = initial => {
    if (!mounted) tab = typeof initial === 'function' ? initial() : initial;
    return [tab, next => { tab = typeof next === 'function' ? next(tab) : next; }];
  };
  box.useEffect = effect => { if (!mounted) effects.push(effect); };
  return {
    render: () => { const page = box.settingsInitialPage(); mounted = true; return page; },
    flushEffects: () => effects.splice(0).forEach(effect => effect()),
  };
}

for (const [name, handler] of [
  ['Chat', failureHandler('Chat')],
  ['ModalModels', failureHandler('ModalModels')],
  ['PasteConfigPanel', pasteAction.initializer.expression.getText(paste)],
]) test(`${name} 预算动作打开用量且不重试或保存，单次入口消费后普通设置仍为通用`, () => {
  const f = budgetFixture(handler, name !== 'Chat');
  f.box.onBudgetAction(f.message, 0, 'budget');
  assert.equal(f.box.state.modalSettings, true);
  assert.equal(f.box.state.modalModels, false, '模型中心入口关闭原弹窗，Chat 保持原逻辑');

  const shortcut = settingsVisit(f.box);
  assert.equal(shortcut.render(), 'usage', '预算动作必须实际打开用量，旧 payload 会打开 general');
  assert.deepEqual(f.actions, [{ type: 'SET', payload: {
    modalSettings: true, ...(name === 'Chat' ? {} : { modalModels: false }), settingsInitialTab: 'usage',
  } }]);
  shortcut.flushEffects();
  assert.deepEqual(f.actions[1], { type: 'SET', payload: { settingsInitialTab: undefined } });
  assert.equal(f.box.state.settingsInitialTab, undefined, '初始页仅消费一次');
  assert.equal(shortcut.render(), 'usage', '消费后重渲染保留本次用量页');

  f.box.dispatch({ type: 'SET', payload: { modalSettings: false } });
  f.box.dispatch({ type: 'SET', payload: { modalSettings: true } });
  const ordinary = settingsVisit(f.box);
  assert.equal(ordinary.render(), 'general', '重新挂载的普通设置不得继承用量页');
  ordinary.flushEffects();
  assert.equal(ordinary.render(), 'general');
  assert.deepEqual(f.sideEffects, [], '不触发重试、请求、配置保存或输入重置');
});
