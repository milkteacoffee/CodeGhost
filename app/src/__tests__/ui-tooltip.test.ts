// 图标动作必须有显式气泡或全局字段帮助，文字按钮保留自身可读标题。
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

interface Check { name: string; pass: boolean; detail?: string }
const checks: Check[] = [];
const check = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, detail });

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    // 浏览器夹具含故意无 Tooltip 的负控制；这里只检查产品入口。
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(target);
    return entry.name.endsWith('.tsx') ? [target] : [];
  });
}

function tagName(node: ts.Node, source: ts.SourceFile): string {
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText(source);
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText(source);
  return '';
}

function buttonsWithoutTooltip(): string[] {
  const missing: string[] = [];
  for (const file of sourceFiles(path.resolve('src'))) {
    const text = fs.readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && tagName(node, source) === 'button') {
        let parent: ts.Node | undefined = node.parent;
        let wrapped = false;
        while (parent) {
          if ((ts.isJsxElement(parent) || ts.isJsxSelfClosingElement(parent)) && ['Tooltip', 'ActionTooltip'].includes(tagName(parent, source))) {
            wrapped = true;
            break;
          }
          parent = parent.parent;
        }
        // 统一字段帮助保留真实可访问名称，不用额外包装改写它。
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const fieldHelp = file.endsWith('BoundedSelect.tsx') && opening.attributes.properties.some(attribute =>
          ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'role'
          && attribute.initializer && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === 'combobox');
        const delegated = opening.attributes.properties.some(attribute => ts.isJsxAttribute(attribute)
          && ['aria-label', 'title', 'data-help'].includes(attribute.name.getText(source)));
        const children = ts.isJsxElement(node) ? node.children : [];
        const iconOnly = children.some(child => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child))
          && children.every(child => ts.isJsxText(child) ? !child.text.trim()
            : (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) && !['span', 'strong', 'small'].includes(tagName(child, source)));
        if (iconOnly && !wrapped && !fieldHelp && !delegated) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          missing.push(`${path.relative(process.cwd(), file)}:${line}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return missing;
}

const missing = buttonsWithoutTooltip();
check('所有纯图标动作均有显式提示或带名称的全局帮助入口', missing.length === 0, missing.join(', '));
const pluginSource = fs.readFileSync(path.resolve('src/ideWorkbench/Workbench.tsx'), 'utf8');
check('桌面和插件均挂载统一字段帮助', pluginSource.includes('<FunctionHelp />')
  && fs.readFileSync(path.resolve('src/main.tsx'), 'utf8').includes('<FunctionHelp />'));
const fieldHelpSource = fs.readFileSync(path.resolve('src/components/FunctionHelp.tsx'), 'utf8');
check('选择器复用真实字段说明并排除选项正文', fieldHelpSource.includes('[role="combobox"]')
  && fieldHelpSource.includes('[role="listbox"]') && fieldHelpSource.includes('control.labels')
  && fieldHelpSource.includes('control.matches(\'[role="combobox"]\')'));

const tooltipSource = fs.readFileSync(path.resolve('src/components/Tooltip.tsx'), 'utf8');
check('禁用按钮通过可聚焦代理展示说明', tooltipSource.includes('tooltip-disabled-trigger') && tooltipSource.includes('disabledChild'));
check('启用状态改变时清理旧节点提示', tooltipSource.includes('useEffect(() => { hide(); }, [disabledChild, hide])'));
check('点击和键盘关闭仅对启用按钮保留原回调', tooltipSource.includes('disabledChild ? undefined : childProps.onClick')
  && tooltipSource.includes('disabledChild ? undefined : childProps.onKeyDown')
  && tooltipSource.includes("event.key === 'Escape'"));
check('全局指针监听成对清理', tooltipSource.includes("document.addEventListener('pointerdown', hide, true)")
  && tooltipSource.includes("document.removeEventListener('pointerdown', hide, true)"));

const modelPanelSource = fs.readFileSync(path.resolve('src/components/ModelPanel.tsx'), 'utf8');
check('模型快捷面板只读取已连接且配置完整的供应商', modelPanelSource.includes('listConfiguredProviders') && modelPanelSource.includes('isProviderConnectionComplete'));
check('没有连接模型时给出直接指引', modelPanelSource.includes('还没有连接模型') && modelPanelSource.includes('连接后即可选择模型并开始使用'));
check('连接模型按钮保留打开模型设置的行为', modelPanelSource.includes('<Tooltip label="连接模型" description="在设置中手动填写密钥、选择模型并配置协议。"')
  && modelPanelSource.includes('aria-label="连接模型"')
  && modelPanelSource.includes('payload: { modelPanelOpen: false, modalModels: true }'));
check('凭据读取错误先显示白话并折叠原始详情', modelPanelSource.includes('暂时无法读取已保存的连接，请重新连接模型。')
  && modelPanelSource.includes('<details><summary>查看详情</summary><small>{credentialError}</small></details>'));

const chatSource = fs.readFileSync(path.resolve('src/components/Chat.tsx'), 'utf8');
check('输入工具栏不再显示开发工具文字', !chatSource.includes('toolbar-label">开发工具'));

const failed = checks.filter((item) => !item.pass);
for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
if (failed.length) process.exit(1);
