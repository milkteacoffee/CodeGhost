import ts from 'typescript';
import { createHash } from 'node:crypto';

export function interactionHelpCoverage() {
  const inventory = new Map();
  const totals = new Map();
  const sources = new Map();
  function register(kind, file, source, node) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const id = kind + ':' + file + ':' + node.getStart(source) + '-' + node.end;
    inventory.set(id, { kind, file, line });
    return id;
  }
  const plugin = { name: 'interaction-help-source-coverage', enforce: 'pre', transform(text, filename) {
    const file = filename.replaceAll('\\', '/');
    if (!['/LanguageSupportSettings.tsx', '/UsageReservationsPanel.tsx'].some(suffix => file.endsWith(suffix))) return;
    sources.set(file, createHash('sha256').update(text).digest('hex'));
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const probe = (method, id, value) => ts.factory.createCallExpression(ts.factory.createPropertyAccessExpression(
      ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('globalThis'), '__helpCoverage'), method), undefined,
    [ts.factory.createStringLiteral(id), ...(value ? [value] : [])]);
    const transformed = ts.transform(source, [context => {
      const visit = (node, inside = false) => {
        const scoped = inside || ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'Tooltip';
        const next = ts.visitEachChild(node, child => visit(child, scoped), context);
        if (!scoped) return next;
        if (ts.isConditionalExpression(next)) return ts.factory.updateConditionalExpression(next,
          probe('branch', register('branch', file, source, node), next.condition), next.questionToken, next.whenTrue, next.colonToken, next.whenFalse);
        if (ts.isBinaryExpression(next) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(next.operatorToken.kind)) {
          return ts.factory.updateBinaryExpression(next, probe('branch', register('branch', file, source, node), next.left), next.operatorToken, next.right);
        }
        if (ts.isArrowFunction(next)) {
          const hit = probe('hit', register('function', file, source, node));
          const body = ts.isBlock(next.body) ? ts.factory.updateBlock(next.body, [ts.factory.createExpressionStatement(hit), ...next.body.statements])
            : ts.factory.createBlock([ts.factory.createExpressionStatement(hit), ts.factory.createReturnStatement(next.body)], true);
          return ts.factory.updateArrowFunction(next, next.modifiers, next.typeParameters, next.parameters, next.type, next.equalsGreaterThanToken, body);
        }
        if (ts.isJsxAttribute(next) && next.name.getText(source) === 'label' && next.initializer) {
          const original = ts.isJsxExpression(next.initializer) ? next.initializer.expression : ts.factory.createStringLiteral(next.initializer.text);
          return ts.factory.updateJsxAttribute(next, next.name, ts.factory.createJsxExpression(undefined,
            probe('value', register('statement', file, source, node), original)));
        }
        return next;
      };
      return node => visit(node);
    }]);
    const code = ts.createPrinter().printFile(transformed.transformed[0]);
    transformed.dispose();
    return { code, map: null };
  } };
  function metricsFor(entries) {
      const metrics = {};
      for (const kind of ['statement', 'function', 'branch', 'line']) {
        const outcomes = new Map();
        for (const [id, entry] of entries) {
          if (kind === 'line') {
            const key = entry.file + ':' + entry.line;
            outcomes.set(key, Boolean(outcomes.get(key) || (totals.get(id) || 0) > 0 || (totals.get(id + ':true') || 0) > 0 || (totals.get(id + ':false') || 0) > 0));
          } else if (entry.kind === kind) {
            if (kind === 'branch') for (const result of ['true', 'false']) outcomes.set(id + ':' + result, (totals.get(id + ':' + result) || 0) > 0);
            else outcomes.set(id, (totals.get(id) || 0) > 0);
          }
        }
        const covered = [...outcomes.values()].filter(Boolean).length;
        metrics[kind] = { covered, total: outcomes.size, percent: outcomes.size ? 100 * covered / outcomes.size : 100,
          missing: [...outcomes].filter(([, hit]) => !hit).map(([id]) => id) };
      }
      return metrics;
  }
  return { plugin, collect(counts) { for (const [id, count] of Object.entries(counts)) totals.set(id, (totals.get(id) || 0) + count); },
    report() {
      return { scope: '两组件全部Tooltip JSX子树：label表达式、实际事件函数、条件表达式与短路布尔分支；不是完整模块或全仓覆盖率',
        metrics: metricsFor(inventory), modules: Object.fromEntries([...sources].map(([file, sha256]) => [file, { sha256,
          metrics: metricsFor([...inventory].filter(([, entry]) => entry.file === file)) }])),
        inventory: [...inventory].map(([id, entry]) => ({ id, ...entry })), counts: Object.fromEntries(totals) };
    } };
}
