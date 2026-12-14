import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createCommandBridge } from './node-command-bridge.mjs';
import { inspectCode } from './native-code-bridge.mjs';

const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR ?? '../.dgb-local/code-intelligence-native');
await mkdir(evidence, { recursive: true });
const root = await mkdtemp(join(evidence, 'fixture-'));
await mkdir(join(root, 'src', 'auth'), { recursive: true });
await mkdir(join(root, 'generated'), { recursive: true });
await writeFile(join(root, '.gitignore'), 'generated/\n');
await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'synthetic-navigation', main: 'src/auth/login.ts', dependencies: { 'synthetic-dependency': '1.0.0' } }));
for (let index = 0; index < 220; index++) {
  await writeFile(join(root, 'src', `feature${index}.ts`), `export function feature${index}(value: number) { return value + ${index}; }\n`);
}
await writeFile(join(root, 'src/auth/login.ts'), '// 用户登录校验\nexport function validateLogin(token: string) { return token.length > 10; }\nexport function openSession(token: string) { return validateLogin(token); }\nconst example = "validateLogin"; // validateLogin\n');
await writeFile(join(root, 'generated/hidden.ts'), 'export function hiddenSecret() {}');
const bridge = createCommandBridge({ workspace: root, allowWrite: false });
const result = {};
result.overview = await bridge.invoke('code_intelligence', { request: { operation: 'project_overview' } });
assert.equal(typeof result.overview, 'string');
assert.ok(result.overview.length <= 3000);
result.search = await bridge.invoke('code_intelligence', { workspacePath: 'Z:/not-authorized', request: { operation: 'search_code', query: '用户登录校验在哪' } });
assert.ok(result.search.index.files >= 220);
assert.ok(result.search.items.slice(0, 5).some(item => item.relative_path === 'src/auth/login.ts'));
result.references = await bridge.invoke('code_intelligence', { request: { operation: 'find_references', symbol: 'validateLogin' } });
assert.equal(result.references.total, 2);
assert.equal(result.references.items[0].confidence, 'syntactic');
assert.equal(result.references.items[0].is_definition, true);
result.calls = await bridge.invoke('code_intelligence', { request: { operation: 'call_hierarchy', symbol: 'validateLogin', direction: 'incoming' } });
assert.equal(result.calls.edges[0].caller, 'openSession');
assert.deepEqual(await bridge.invoke('search_symbols', { query: 'hiddenSecret' }), []);
assert.equal((await bridge.invoke('find_symbol_references', { symbol: 'validateLogin' })).length, 2);
assert.equal((await bridge.invoke('refresh_workspace_index')).changed_files, 0);
await assert.rejects(inspectCode(root, { operation: 'search_code', query: 'test', path_prefix: '../' }), /工作区/);
await assert.rejects(inspectCode(root, { operation: 'project_overview', workspace: 'Z:/outside' }), /无效/);
await assert.rejects(inspectCode(root, { operation: 'exec_command' }), /无效/);
assert.throws(() => inspectCode(root, { operation: 'project_overview' }, 'relative.exe'), /绝对路径/);
const report = { at: new Date().toISOString(), status: 'passed', nativeExecutable: process.env.CODEGHOST_NATIVE_EXE,
  fixture: root, boundary: '真实无UI原生命令及Node桥，合成220+文件；未验证桌面交互、真实Provider或性能预算', result };
await writeFile(join(evidence, 'native-navigation.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: 'passed', files: result.search.index.files, fixture: root }));
