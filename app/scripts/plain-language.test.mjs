import test from 'node:test';
import './task-budget-visibility.test.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { EXECUTION_LABELS, WISH_OPTION } from '../src/api/executionLabels.ts';
import { checkDevelopmentReadiness, PLAN_MODE_HINT } from '../src/api/developmentReadiness.ts';
import { executionEnvironmentNote } from '../src/api/sandboxState.ts';

const root = new URL('../', import.meta.url);
const source = name => readFileSync(new URL(name, root), 'utf8');
const parse = name => ts.createSourceFile(name, source(name), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const modes = ['plan', 'autoedit', 'fullauto'];
const names = ['先出计划', '边问边审', '放手去做'];
const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
const { initialState, reducer } = await import('../src/store/store.tsx');

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}
function elements(tree) {
  return React.Children.toArray(tree).flatMap(node => React.isValidElement(node)
    ? [node, ...elements(node.props.children)] : []);
}
function text(tree) {
  return React.Children.toArray(tree).map(node => React.isValidElement(node)
    ? text(node.props.children) : String(node)).join('');
}

// 执行生产组件；只替换 React 生命周期与界面外部依赖，不复制按钮回调。
function panelFixture(status, original = source('src/components/ExecPanel.tsx')) {
  let state = { ...initialState };
  const actions = [];
  const Tooltip = () => null;
  const imports = {
    react: { useEffect() {}, useRef: () => ({ current: null }) },
    'react/jsx-runtime': jsxRuntime,
    '../store/store': { useAppState: () => state, useAppDispatch: () => action => {
      actions.push(action);
      state = reducer(state, action);
    } },
    './Icons': { I: () => null },
    './Tooltip': { Tooltip },
    // Layout is exercised by ui-boundaries-browser; this fixture verifies the
    // production execution callbacks against the real reducer and persistence.
    './useBoundedMenu': { useBoundedMenu() {} },
    '../api/executionLabels': { EXECUTION_LABELS },
    '../api/sandboxState': { executionEnvironmentNote, useSandboxStatus: () => status },
  };
  const context = createContext({ exports: {}, require: name => {
    assert.ok(Object.hasOwn(imports, name), `未声明组件依赖：${name}`);
    return imports[name];
  } });
  const compiled = ts.transpileModule(original, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } });
  runInContext(compiled.outputText, context);
  return { render: () => context.exports.ExecPanel(), actions, state: () => state, Tooltip };
}

function readinessNodes(value) {
  if (Array.isArray(value)) return value.flatMap(readinessNodes);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  return [value, ...readinessNodes(value.props.children)];
}
function readinessText(value) {
  if (Array.isArray(value)) return value.map(readinessText).join('');
  if (value && typeof value === 'object' && 'props' in value) return readinessText(value.props.children);
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function readinessFixture({ statePatch = {}, snapshot = null, profile, configuredProviders = ['fixture-provider'], tools } = {}) {
  let stateCursor = 0;
  const hookState = [];
  const effects = [];
  const providerId = 'fixture-provider';
  const state = { mode: 'work', sessionId: '', sessions: { work: [] }, workspacePath: '', exec: 'autoedit',
    modelSelectionExplicit: true, providerId, model: 'fixture-model', ...statePatch };
  const jsx = (type, props) => ({ type, props });
  const definitions = tools ?? [{ name: 'read_file' }, { name: 'write_file' }];
  const customAgents = profile ? [{ enabled: true, id: profile.id, name: profile.name, providerId: profile.providerId,
    model: profile.model, allowedTools: profile.allowedTools }] : [];
  const imports = {
    react: { useId: () => 'readiness-fixture', useState: initial => {
      const index = stateCursor++;
      if (!(index in hookState)) hookState[index] = initial;
      return [hookState[index], value => { hookState[index] = typeof value === 'function' ? value(hookState[index]) : value; }];
    } },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '../store/store': { useAppState: () => state },
    '../api/developmentReadiness': { checkDevelopmentReadiness },
    '../api/agentSettings': { getAgentSettings: () => ({ customAgents }) },
    '../api/providerConfig': {
      getConfiguredProviderIds: () => configuredProviders,
      getEffectiveProtocol: () => 'responses',
      getFlagshipModel: () => 'fixture-fallback',
    },
    '../data/providers': { providerById: id => ({ id }) },
    '../api/toolSchemas': { AGENT_TOOL_DEFINITIONS: definitions },
    '../api/tools': { isReadOnlyTool: name => name === 'read_file' },
    './Tooltip': { Tooltip: 'tooltip' },
    './Icons': { I: 'icon' },
    'lucide-react': { ListChecks: 'list-checks', ChevronRight: 'chevron-right' },
    '@radix-ui/react-accordion': { Root: 'accordion-root', Item: 'accordion-item', Header: 'accordion-header',
      Trigger: 'accordion-trigger', Content: 'accordion-content' },
    './settings-standard.css': {},
    '../api/developmentSnapshot': { getDevelopmentSnapshot: () => snapshot },
    './DiagnosticsSection': { DiagnosticsSection: ({ title, children, actions }) =>
      jsx('section', { 'aria-label': title, children: [jsx('h3', { children: title }), actions, children] }) },
  };
  const exported = {};
  const forbidden = () => { effects.push('forbidden'); throw new Error('检查不应执行外部或持久化操作'); };
  const context = createContext({ exports: exported, require: name => {
    assert.ok(Object.hasOwn(imports, name), `未声明检查组件依赖：${name}`);
    return imports[name];
  }, fetch: forbidden, invoke: forbidden, submitTask: forbidden,
  localStorage: new Proxy({}, { get: forbidden, set: forbidden }) });
  const compiled = ts.transpileModule(source('src/components/DevelopmentReadiness.tsx'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } });
  // Load the real disclosure so the collapsed/accessibility contract is not
  // replaced by a permissive fixture when its implementation changes.
  const disclosure = { exports: {}, require: context.require };
  runInContext(ts.transpileModule(source('src/components/SettingsDisclosure.tsx'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, createContext(disclosure));
  imports['./SettingsDisclosure'] = disclosure.exports;
  runInContext(compiled.outputText, context);
  const expand = value => {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== 'object' || !('props' in value)) return value;
    if (typeof value.type === 'function') return expand(value.type(value.props));
    return { ...value, props: { ...value.props, children: expand(value.props.children) } };
  };
  return {
    render: () => { stateCursor = 0; return expand(exported.DevelopmentReadiness()); },
    effects,
  };
}

test('三种权限与单次许愿的说明均不超过25字并说明真实边界', () => {
  assert.deepEqual(Object.keys(EXECUTION_LABELS), modes);
  assert.deepEqual(modes.map(mode => EXECUTION_LABELS[mode].name), names);
  for (const mode of modes) {
    const { name, desc } = EXECUTION_LABELS[mode];
    assert.ok(name && desc && Array.from(desc).length <= 25, `${mode}短说明超长`);
    assert.doesNotMatch(desc, /免审批|全部自动执行|无沙箱|随时.*回滚/);
  }
  assert.equal(WISH_OPTION.name, '许愿模式');
  assert.ok(Array.from(WISH_OPTION.desc).length <= 25);
  assert.match(WISH_OPTION.desc, /目标.*时间.*Token.*复验/);
  assert.match(EXECUTION_LABELS.plan.desc, /先只读调研.*同意方案后.*逐项审批改动/);
  assert.match(EXECUTION_LABELS.autoedit.desc, /自动读取.*改文件、跑命令或写入 Git 前问你/);
  assert.match(EXECUTION_LABELS.fullauto.desc, /模型选方案.*自动执行和验证.*你验收结果/);
  assert.match(PLAN_MODE_HINT, /先出计划.*同意方案后执行.*默认逐次确认改动/);
});

test('共用标签模块只有ExecMode类型依赖，Chat与面板没有各自维护的名称表', () => {
  const labels = parse('src/api/executionLabels.ts');
  const dependencies = labels.statements.filter(ts.isImportDeclaration);
  assert.equal(dependencies.length, 1);
  assert.equal(dependencies[0].importClause.isTypeOnly, true);
  assert.equal(dependencies[0].moduleSpecifier.text, '../data/types');
  for (const name of ['ExecutionModeMenu', 'ExecPanel']) {
    const content = source(`src/components/${name}.tsx`);
    assert.match(content, /import \{ EXECUTION_LABELS(?:, WISH_OPTION)? \} from '..\/api\/executionLabels'/);
    assert.doesNotMatch(content, /const EXEC_NAMES|const EXEC_DESCS|name: '计划模式'|name: '自动编辑'|name: '全自动'/);
  }
  const chat = source('src/components/Chat.tsx');
  assert.match(chat, /ComposerExecutionControl/);
  const controls = source('src/components/ComposerControls.tsx');
  assert.match(controls, /import \{ ExecutionModeMenu \} from '.\/ExecutionModeMenu'/);
  assert.match(controls, /<ExecutionModeMenu value=\{conversationOnly \? 'chat' : exec\} wish=\{wish\}/);
  assert.match(controls, /conversationOnly \? '纯对话 · 先选择执行方式/);
  assert.match(controls, /if \(value === 'wish'\).*onChoose\?\.\(!wish\); return;/);
  assert.match(controls, /exec: value as ExecMode/);
  assert.doesNotMatch(controls, /const EXEC_NAMES|const EXEC_DESCS|先给我看方案|边做边问我|放手去做/);
  const menu = source('src/components/ExecutionModeMenu.tsx');
  assert.match(menu, /\.map\(id => \(\{ id, \.\.\.EXECUTION_LABELS\[id\] \}\)\)/);
  assert.match(menu, /\{selected\?\.name \?\? value\}/);
  assert.match(menu, /hint=\{selected\?\.desc\}/);
  let agentMode;
  walk(parse('src/components/Chat.tsx'), node => {
    if (!ts.isCallExpression(node) || node.expression.getText() !== 'runAgent') return;
    const options = node.arguments.find(ts.isObjectLiteralExpression);
    agentMode = options?.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText() === 'mode')?.initializer.getText();
  });
  assert.match(chat, /const executionMode = state.exec;/);
  assert.equal(agentMode, 'executionMode', 'Chat向执行器透传协议值，不传展示名称');
});

test('生产ExecPanel展示共用名称和短说明，点击后原ExecMode进入真实store', () => {
  storage.clear();
  const fixture = panelFixture({ available: true, enabled: true });
  assert.equal(fixture.state().exec, 'autoedit', '默认执行方式保留autoedit');
  const tree = fixture.render();
  const buttons = elements(tree).filter(node => node.type === 'button');
  assert.equal(buttons.length, 3);
  for (const [index, button] of buttons.entries()) {
    assert.equal(button.props['aria-label'], `执行方式：${names[index]}`);
    assert.equal(text(button.props.children), names[index] + EXECUTION_LABELS[modes[index]].desc);
    button.props.onClick();
    assert.equal(fixture.state().exec, modes[index]);
    assert.equal(fixture.state().execPanelOpen, false);
    assert.equal(fixture.actions.at(-1).payload.exec, modes[index]);
    assert.equal(JSON.parse(storage.get('codeghost.prefs.v1')).exec, modes[index]);
  }
  const tooltips = elements(tree).filter(node => node.type === fixture.Tooltip);
  assert.deepEqual(tooltips.map(node => node.props.label), names);
  assert.deepEqual(tooltips.map(node => node.props.description), modes.map(mode => EXECUTION_LABELS[mode].desc));
});

test('受限与普通执行环境由实际状态决定，名称和选择动作不随沙箱状态改变', () => {
  for (const status of [{ available: true, enabled: true }, { available: true, enabled: false }, { available: false, enabled: false }]) {
    const fixture = panelFixture(status);
    const tree = fixture.render();
    const note = elements(tree).find(node => node.props.className === 'execution-environment');
    assert.equal(text(note.props.children), executionEnvironmentNote(status));
    assert.match(text(note.props.children), status.enabled ? /受限沙箱.*项目与专属临时目录可写/ : /无沙箱隔离/);
    const fullauto = elements(tree).find(node => node.props['aria-label'] === '执行方式：放手去做');
    fullauto.props.onClick();
    assert.equal(fixture.state().exec, 'fullauto');
    const activeNote = elements(fixture.render()).find(node => node.props.className === 'execution-environment');
    assert.match(text(activeNote.props.children), /本机命令按当前账号权限执行.*可访问项目外文件.*文件工具沿用设置范围.*不自动提权.*显式规则与预算仍有效/);
    assert.doesNotMatch(text(activeNote.props.children), /当前账号完整访问|不限所选目录/);
    assert.doesNotMatch(text(activeNote.props.children), /受限沙箱/);
  }
});

test('自检保留ExecMode与写入判定，放手去做仍说明确认和禁止规则', () => {
  for (const mode of modes) {
    const result = checkDevelopmentReadiness({ mode, workspacePath: 'D:/project', registeredTools: ['write_file'],
      effectiveTools: ['write_file'], isReadOnlyTool: () => false, providerConfigured: true, model: 'fixture' });
    assert.equal(result.execMode.mode, mode);
    assert.equal(result.execMode.writesAllowed, mode !== 'plan');
    assert.match(result.workspace.hint, /已选择项目文件夹/);
    if (mode === 'fullauto') assert.match(result.approval.policy, /放手去做.*按授权.*须确认.*禁止.*有效/);
  }
});

test('开始前检查以白话显示可信状态，技术报告默认收起且检查无副作用', () => {
  const fixture = readinessFixture();
  let tree = fixture.render();
  const section = readinessNodes(tree).find(node => node.type === 'section');
  assert.equal(section.props['aria-label'], '开始前检查');
  assert.match(readinessNodes(tree).find(node => node.type === 'tooltip').props.description, /本机检查，不请求模型/);
  const button = readinessNodes(tree).find(node => node.type === 'button');
  assert.equal(readinessText(button), '检查当前设置');
  button.props.onClick();
  tree = fixture.render();
  let status = readinessNodes(tree).find(node => node.props.role === 'status');
  let summary = readinessText(status);
  assert.match(summary, /尚未选择项目文件夹；开始任务时会检查如何准备/);
  assert.match(summary, /可以申请修改文件，权限和确认规则仍有效/);
  assert.match(summary, /已设置模型：fixture-model；连接和写代码能力尚未验证/);
  assert.match(summary, /待确认操作：0 项/);
  const details = readinessNodes(status).find(node => node.type === 'accordion-content');
  assert.ok(details);
  assert.equal(details.props.hidden, true, '技术报告初始收起');
  const disclosure = readinessNodes(status).find(node => node.type === 'accordion-root');
  assert.equal(disclosure.props.value, '', '折叠状态不能包含展开项');
  const trigger = readinessNodes(status).find(node => node.type === 'accordion-trigger');
  assert.equal(readinessText(trigger), '查看检查细节');
  assert.equal(trigger.props['aria-controls'], details.props.id);
  assert.equal(details.props['aria-labelledby'], trigger.props.id);
  assert.match(readinessText(details), /openai|responses/i);
  assert.match(readinessText(details), /已注册 2 · 当前配置允许 2 · 写入类 1/);
  assert.match(readinessText(details), /本会话尚无请求快照/);
  assert.deepEqual(fixture.effects, [], '只投影本地状态，不联网、读凭据、写配置或提交任务');

  const cases = [
    [{ statePatch: { exec: 'plan' } }, /当前先看计划；同意后才能执行/],
    [{ tools: [{ name: 'read_file' }] }, /当前只能查看，不能修改文件/],
    [{ tools: [] }, /当前没有可用操作，请检查设置/],
    [{ statePatch: { model: '' }, configuredProviders: [] }, /尚未设置可用模型/],
    [{ snapshot: { mode: 'autoedit', workspacePath: 'D:/fixture', agentId: '', pendingCount: 2,
      lastRequest: { model: 'previous-model', tools: ['read_file'], providerId: 'fixture-provider' } } }, /待确认操作：2 项/],
  ];
  for (const [options, expected] of cases) {
    const scenario = readinessFixture(options);
    const initial = scenario.render();
    readinessNodes(initial).find(node => node.type === 'button').props.onClick();
    const visible = readinessText(scenario.render());
    assert.match(visible, expected);
    assert.deepEqual(scenario.effects, []);
  }
  const recent = readinessFixture({ snapshot: { mode: 'autoedit', workspacePath: 'D:/fixture', agentId: '', pendingCount: 0,
    lastRequest: { model: 'prior-model', tools: ['read_file', 'write_file'], providerId: 'fixture-provider' } } });
  readinessNodes(recent.render()).find(node => node.type === 'button').props.onClick();
  const recentTree = recent.render();
  const recentDetails = readinessNodes(recentTree).find(node => node.type === 'accordion-content');
  assert.match(readinessText(recentDetails), /最近一次请求：prior-model，实际传入 2 个工具/);
});

test('固定入口不再展示旧术语，保留Git默认提交消息和命令搜索兼容词', () => {
  const components = ['Chat', 'ExecPanel', 'Sidebar', 'Review', 'ReferenceAutocomplete', 'Modals',
    'DevelopmentReadiness', 'PlanCard', 'ModalApproval', 'CommandPalette', 'RefactorRecovery'];
  for (const name of components) {
    walk(parse(`src/components/${name}.tsx`), node => {
      if (!ts.isStringLiteralLike(node) && !ts.isJsxText(node)) return;
      if (ts.isPropertyAssignment(node.parent) && node.parent.name.getText() === 'keywords') return;
      // 导入后写入会话的来源说明沿用旧契约，不属于本批固定入口。
      if (name === 'Sidebar') {
        for (let owner = node.parent; owner; owner = owner.parent) {
          if (ts.isVariableDeclaration(owner) && owner.name.getText() === 'importSession') return;
        }
      }
      const value = node.text;
      if (name === 'Review' && value === '维护：更新工作区内容') return;
      assert.doesNotMatch(value, /工作区|工作空间|计划模式|自动编辑|全自动|当前没有操作系统沙箱/, `${name}存在旧展示文案：${value}`);
    });
  }
  assert.match(source('src/components/Review.tsx'), /commitMessage\.trim\(\) \|\| '维护：更新工作区内容'/);
  const settings = source('src/components/Modals.tsx');
  assert.match(settings, /defaultWorkspacePath:\s*''/);
  assert.doesNotMatch(settings, /新会话将要求手动选择目录/);
  assert.match(source('src/components/TaskChanges.tsx'), /仅处理下列记录文件，不撤销命令等其他副作用。若内容已变化会拒绝覆盖/);
  assert.match(source('src/components/ModalApproval.tsx'), /须确认、禁止规则及费用确认仍有效/);
});

test('默认模型与额度提示使用25字内的大白话', () => {
  const controls = source('src/components/ComposerControls.tsx');
  assert.match(controls, /import \{ ComposerModelButton \} from '.\/ComposerButtons'/);
  assert.match(controls, /<ComposerModelButton model=\{selection\.model\} label=\{label\} aria-label=\{'模型：' \+ label\}/);
  assert.match(controls, /hint=\{selection\.model \? getProviderConnectionName\(selection\.providerId\) \+ ' · ' \+ label : '先连接模型，再选择要用的模型。'\}/);
  const modelButton = source('src/components/ComposerButtons.tsx');
  assert.match(modelButton, /<ActionButton \{\.\.\.props\}/);
  assert.match(modelButton, /<span className="maxw">\{label\}<\/span>/);
  assert.match(controls, /先连接模型，再选择要用的模型/);
  assert.match(controls, /getProviderConnectionName/);

  const chat = source('src/components/Chat.tsx');
  const modelHint = chat.match(/: '(未选择模型)'/);
  assert.ok(modelHint, '输入区模型入口必须保留未选择时的说明');
  assert.ok(Array.from(modelHint[1]).length <= 25);
  assert.doesNotMatch(modelHint[1], /API Key|Base URL|供应商|协议/);

  assert.match(chat, /<ContextMeter/);
  const meter = source('src/components/ContextMeter.tsx');
  assert.match(meter, /aria-label="上下文用量"/);
  assert.match(meter, /<ComposerContextGauge percent=\{view\.percent\} label=\{view\.label\}/);
  assert.match(source('src/components/ComposerContextGauge.tsx'), /role="progressbar"/);
  assert.match(meter, /\{open &&/);
  assert.match(source('src/components/ContextPopover.tsx'), /可能产生模型用量.*摘要可能省略细节.*原始聊天保留/);

  const modal = source('src/components/Modals.tsx').split('export function ModalCtx()')[1].split('export function Toast()')[0];
  assert.match(modal, /className="modal-title" id="context-settings-title">对话上限/);
  assert.match(modal, /aria-label="对话上限数值"/);
  assert.match(modal, /label="保存对话上限"/);
  assert.doesNotMatch(modal, /上下文|tokens?|Agent|压缩/);
  const hint = modal.match(/<p>([^<]+)<\/p>/);
  assert.ok(hint, '对话上限说明必须保留整理对话记忆的实际效果');
  assert.ok(Array.from(hint[1]).length <= 25, hint[1]);
  assert.match(hint[1], /整理较早对话记忆/);
  assert.doesNotMatch(hint[1], /上下文|token|压缩/i);
  const descriptions = [...modal.matchAll(/description="([^"]+)"/g)].map(match => match[1]);
  assert.ok(descriptions.length >= 4);
  for (const description of descriptions) assert.ok(Array.from(description).length <= 25, description);
  assert.doesNotMatch(descriptions.join(' '), /上下文|token|压缩/i);
});

test('首次连接模型的说明使用大白话并保留用量提示', () => {
  const panel = source('src/components/PasteConfigPanel.tsx');
  assert.ok(panel.includes('<p>第三方中转站请把连接地址和密钥一并粘贴。</p>'));
  assert.doesNotMatch(panel, /第三方中转站请把接口地址|少量编程工具测试/);
  const hint = panel.match(/description="(本机识别配置并测试能否帮你写代码，可能产生用量。)"/);
  assert.ok(hint, '连接动作须说明测试目的与可能产生的用量');
  assert.ok(Array.from(hint[1]).length <= 25);
  assert.match(panel, /setKeyHelp\(resolution\.keyHelp\)/);
  assert.match(panel, /href=\{keyHelp\.url\} target="_blank" rel="noopener noreferrer"/);
  assert.match(panel, /keyHelp\.providerName\} 密钥页面/);
  assert.match(panel, /setKeyHelp\(undefined\)/);
});


test('固定入口及既有浏览器脚本使用相同的精确可见名称', () => {
  const chat = source('src/components/Chat.tsx') + source('src/components/ComposerAddMenu.tsx');
  for (const label of ['选择本次会话的项目文件夹', '引用项目文件']) {
    assert.ok(chat.includes(`aria-label="${label}"`));
    assert.ok(source('scripts/active-ui-native.test.mjs').includes(label));
  }
  assert.ok(source('scripts/next-ui-browser.test.mjs').includes('选择本次会话的项目文件夹'));
  const command = 'Git 暂存与提交历史';
  assert.ok(source('src/components/CommandPalette.tsx').includes(`label: '${command}'`));
  assert.ok(source('scripts/clean-ui-browser.test.mjs').includes(command));
});

test('专项npm入口接入pretest:smoke恰好一次', () => {
  const { scripts } = JSON.parse(source('package.json'));
  assert.equal(scripts['test:plain-language'], 'node --import tsx --test scripts/plain-language.test.mjs');
  assert.equal(scripts['pretest:smoke'].split('npm run test:plain-language').length - 1, 1);
});
