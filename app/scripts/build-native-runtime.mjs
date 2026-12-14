import { rolldown } from 'rolldown';
import ts from 'typescript';
import { assertBuiltinSkillsCurrent } from './builtin-skills.mjs';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
assertBuiltinSkillsCurrent();
if (!process.argv[2]) throw new Error('必须提供 Cargo OUT_DIR');
const output = resolve(process.argv[2]);
for (const [entry, file, name] of [
  ['scripts/native-runtime-host.mjs', 'native-host.js', 'CodeGhostHost'],
  ['src/api/nativeHeadless.ts', 'native-core.js', 'CodeGhostCore'],
]) {
  const bundle = await rolldown({ input: resolve(app, entry), platform: 'browser',
    plugins: [{ name: 'no-node-runtime', resolveId(source) {
      if (source.startsWith('node:') || isBuiltin(source)) throw new Error(`原生运行时禁止 Node 模块：${source}`);
    }}, { name: 'embedded-json', load(id) {
      // 显式嵌入目录数据，避免打包器留下未初始化的 JSON 默认导出。
      if (id.endsWith('.json')) return { code: 'export default ' + JSON.stringify(JSON.parse(readFileSync(id, 'utf8'))), moduleType: 'js' };
    }}],
  });
  try {
    const banner = file === 'native-host.js' ? ['web-streams-polyfill', 'event-target-shim', '@ungap/structured-clone', 'core-js-pure'].map(pkg => `/*! ${pkg}\n${readFileSync(resolve(app, 'node_modules', pkg, 'LICENSE'), 'utf8')}\n*/`).join('\n') : undefined;
    const built = await bundle.write({ file: resolve(output, file), format: 'iife', name, codeSplitting: false, minify: true, sourcemap: false, banner });
    const chunks = built.output.filter(item => item.type === 'chunk');
    // Rolldown 的内联动态模块元数据可能保留对自身的边；再检查实际 JS AST，不能留下 import()。
    let dynamicImport = false;
    for (const chunk of chunks) {
      const ast = ts.createSourceFile(chunk.fileName, chunk.code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      const visit = node => { if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) dynamicImport = true; ts.forEachChild(node, visit); };
      visit(ast);
    }
    if (chunks.length !== 1 || dynamicImport || chunks.some(chunk => chunk.imports.length || chunk.dynamicImports.some(name => name !== chunk.fileName))) throw new Error('运行时必须完整内嵌为单个 JS 文件');
  } finally { await bundle.close(); }
}
