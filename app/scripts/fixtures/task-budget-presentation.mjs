import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { taskBudgetApprovalRequest } from '../../src/api/taskBudgetApproval.ts';
import { abortable } from '../../src/api/requestDeadline.ts';

export function chatBudgetDecision({ controller, ready = Promise.resolve(), approve, factory = taskBudgetApprovalRequest }) {
  const text = readFileSync(new URL('../../src/components/Chat.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('Chat.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = [];
  const calls = [];
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'taskBudgetDecision') declarations.push(node);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createTaskUsageBudget') calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(declarations.length, 1, '桌面费用确认必须有唯一实际回调');
  assert.ok(calls.some(call => call.arguments[0]?.getText(ast) === 'taskBudgetDecision'), '生产预算必须使用被测回调');
  const code = ts.transpileModule('const taskBudgetDecision = ' + declarations[0].initializer.getText(ast)
    + ';globalThis.decide=taskBudgetDecision;', { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
  const box = vm.createContext({ controller, budgetApprovalReady: ready, approvalRequestImpl: approve,
    taskBudgetApprovalRequest: factory, abortable });
  vm.runInContext(code, box, { timeout: 1000 });
  return box.decide;
}

export function renderedBudgetModal(request) {
  const input = readFileSync(new URL('../../src/components/ModalApproval.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const imports = {
    react: { useEffect() {}, useRef: () => ({ current: null }), useState: value => [value, () => {}] },
    'react/jsx-runtime': jsxRuntime,
    '../api/companionInteraction': { companionInteractions: {} },
    './Icons': { I: () => null },
    './Tooltip': { Tooltip: ({ children }) => children },
    './useDialogFocus': { useDialogFocus: () => ({ current: null }) },
    '../api/sandboxState': { executionEnvironmentNote: () => '', useSandboxStatus: () => null },
  };
  const box = vm.createContext({ exports: {}, require: name => {
    assert.ok(Object.hasOwn(imports, name), '未声明界面依赖：' + name);
    return imports[name];
  } });
  vm.runInContext(code, box, { timeout: 1000 });
  const tree = box.exports.ModalApproval({ pending: { toolName: request.tool.name, summary: request.summary,
    detail: '', highRisk: request.highRisk }, onApprove() {}, onReject() {}, onApproveAll() {} });
  return renderToStaticMarkup(createElement(() => tree));
}
