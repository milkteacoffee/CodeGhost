// 任务 L：打包既有 TypeScript 编排器，不复制或重写 Agent 循环。
import { rolldown } from 'rolldown';
import { assertBuiltinSkillsCurrent } from './builtin-skills.mjs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { isBuiltin } from 'node:module';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
assertBuiltinSkillsCurrent();
const output = resolve(root, '../.dgb-local/headless-core.js');
const bundle = await rolldown({
  input: resolve(root, 'src/api/headless.ts'), platform: 'browser',
  plugins: [{ name: 'reject-node-core', resolveId(source) {
    if (source.startsWith('node:') || isBuiltin(source)) throw new Error(`共享核心禁止 Node 内置依赖：${source}`);
  }}],
});
try {
  const result = await bundle.write({ file: output, format: 'iife', name: 'CodeGhostCore', codeSplitting: false, sourcemap: true });
  if (result.output.some(item => item.type === 'chunk' && item.imports.length)) throw new Error('共享核心仍有外部导入');
  console.log(JSON.stringify({ output, chunks: result.output.filter(item => item.type === 'chunk').length }));
} finally { await bundle.close(); }
