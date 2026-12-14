import path from 'node:path';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const root = path.join(appRoot, 'src/components');
const output = path.resolve(process.env.CODEGHOST_COPY_AUDIT_OUTPUT || path.join(appRoot, '../.dgb-local/ui-density-20261111/copy-audit.json'));
const records = [];
const files = (await readdir(root, { recursive: true })).filter(file => file.endsWith('.tsx'));
for (const file of files) {
  const source = await readFile(path.join(root, file), 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = node => {
    if (ts.isJsxText(node)) {
      const text = node.text.replace(/\s+/g, ' ').trim();
      if (text.length >= 60) {
        const ancestors = [];
        let parent = node.parent;
        while (parent) {
          if (ts.isJsxElement(parent)) ancestors.push({ tag: parent.openingElement.tagName.getText(tree), attributes: parent.openingElement.attributes.getText(tree) });
          parent = parent.parent;
        }
        const explanation = ancestors.some(item => ['details', 'HelpDetails', 'Tooltip', 'TipText', 'SettingTip'].includes(item.tag));
        const warning = ancestors.some(item => /role="alert"|warning|danger|consent|confirm|permission/.test(item.attributes));
        records.push({ file: 'app/src/components/' + file.replaceAll('\\', '/'), line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, chars: text.length,
          classification: explanation ? 'explicit-disclosure' : warning ? 'risk-or-confirmation' : 'review-in-rendered-context', text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}
records.sort((left, right) => right.chars - left.chars);
const report = { generatedAt: new Date().toISOString(), filesScanned: files.length, threshold: 60,
  boundary: '静态JSX文案盘点；不解析运行时条件、接口错误或用户/模型正文，不等于所有内容当前可见或真实桌面验收',
  counts: Object.fromEntries(['explicit-disclosure', 'risk-or-confirmation', 'review-in-rendered-context'].map(classification => [classification, records.filter(item => item.classification === classification).length])), records };
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ filesScanned: report.filesScanned, counts: report.counts, output }, null, 2));
for (const item of records.filter(item => item.classification === 'review-in-rendered-context').slice(0, 12)) console.log(item.file + ':' + item.line + ' (' + item.chars + ') ' + item.text.slice(0, 90));
