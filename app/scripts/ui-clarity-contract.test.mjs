import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const root = new URL('../src/components/', import.meta.url);
const source = name => fs.readFileSync(new URL(name, root), 'utf8');

test('全局纯图标按钮必须具备用途名称或显式Tooltip', () => {
  const issues = [];
  let buttons = 0, iconButtons = 0;
  const walkDirectory = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) { walkDirectory(filename); continue; }
      if (!filename.endsWith('.tsx')) continue;
      const ast = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = node => {
        if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'button') {
          buttons++;
          const hasIcon = node.children.some(child => ts.isJsxSelfClosingElement(child) && child.tagName.getText(ast) === 'I');
          const hasText = node.children.some(child => ts.isJsxText(child) && child.text.trim() || ts.isJsxExpression(child) && child.expression);
          if (hasIcon && !hasText) {
            iconButtons++;
            let labelled = node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && ['aria-label', 'aria-labelledby', 'title'].includes(attribute.name.getText(ast)));
            for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
              if (ts.isJsxElement(parent) && parent.openingElement.tagName.getText(ast) === 'Tooltip') labelled = true;
            }
            if (!labelled) issues.push(filename + ':' + (ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1));
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
  };
  walkDirectory(fileURLToPath(root));
  assert.ok(buttons > 500 && iconButtons > 90);
  assert.deepEqual(issues, []);
});

test('图标用途使用全局轻提示，主输入与编辑正文不显示冗长填写气泡', () => {
  const help = source('FunctionHelp.tsx');
  assert.ok(help.includes('button[aria-label]'));
  assert.ok(help.includes('#chatInput, .inline-message-editor textarea'));
  assert.ok(help.includes('EXPLICIT_TOOLTIP'));
});

test('顶栏左右独立容器与中心品牌不依赖侧栏和旧弹性占位', () => {
  const bar = source('TopBar.tsx');
  for (const name of ['topbar-start', 'topbar-center', 'topbar-end']) assert.ok(bar.includes(name));
  assert.ok(!bar.includes('topbar-brand-spacer'));
  const styles = fs.readFileSync(new URL('../src/styles/workbench-visual.css', import.meta.url), 'utf8');
  assert.ok(styles.includes('grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)'));
});
