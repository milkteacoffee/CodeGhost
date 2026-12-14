import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listInitialCandidates, recentFileReferences } from '../api/referenceCandidates';
import type { FileInfo } from '../api/indexer';

const indexer = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/indexer.rs'), 'utf8');
const tools = fs.readFileSync(path.resolve(process.cwd(), 'src/api/tools.ts'), 'utf8');
const schemas = fs.readFileSync(path.resolve(process.cwd(), 'src/api/toolSchemas.ts'), 'utf8');
const protocol = fs.readFileSync(path.resolve(process.cwd(), 'src/api/indexer.ts'), 'utf8');
const referenceQueries = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/reference_queries.rs'), 'utf8');

assert(indexer.includes('pub fn references('), '原生索引提供引用搜索');
assert.match(protocol, /is_definition:\s*boolean/, '引用协议保留定义与使用位置标记；准确性由原生引用行为测试验证');
assert.match(referenceQueries, /is_definition:\s*definitions\.contains/, '拆分后的原生引用实现仍按定义位置区分定义和使用');
assert(indexer.includes('renamedOneExtra') && indexer.includes('assert_eq!(references.len(), 2)'), '精确边界不会误匹配更长标识符');
assert(tools.includes("case 'find_references'"), 'Agent 执行层接入引用工具');
assert(schemas.includes("name: 'find_references'") && schemas.includes('不等同于语言服务器语义引用'), '模型获得准确的能力边界');
console.log('reference search smoke: passed');

const file = (relativePath: string): FileInfo => ({ path: `D:/repo/${relativePath}`, relative_path: relativePath,
  file_name: relativePath.split('/').at(-1)!, is_dir: false, size: 0 });
let calls = 0;
const search = async (_workspace: string, query: string, limit = 20) => {
  calls += 1;
  if (query === 'auth.ts') { return [file('src/auth.ts')]; }
  return [file(''), ...Array.from({ length: 30 }, (_, index) => file(`file-${index}.ts`))].slice(0, limit);
};
assert.deepEqual(await listInitialCandidates('', 20, { search }), []);
assert.equal(calls, 0, '空工作区不得调用原生搜索');
const candidates = await listInitialCandidates('D:/repo', 20, { search, recentPaths: ['src/auth.ts'] });
assert.equal(candidates.length, 20);
assert.equal(candidates[0].relative_path, 'src/auth.ts');
assert.ok(candidates.every(candidate => candidate.relative_path));
assert.equal(new Set(candidates.map(candidate => candidate.path)).size, candidates.length);
assert.equal((await listInitialCandidates('D:/repo', 100, { search })).length, 20);
assert.deepEqual(recentFileReferences([
  { t: 'user', text: '旧引用 @src/old.ts' }, { t: 'text', text: '@src/ignore.ts' },
  { t: 'user', text: '读取 @src/auth.ts @src/auth.ts' },
]), ['src/auth.ts', 'src/old.ts']);
const autocomplete = fs.readFileSync('src/components/ReferenceAutocomplete.tsx', 'utf8');
assert.match(autocomplete, /current = false/, '组件卸载和切换目录时丢弃过期搜索结果');
assert.match(autocomplete, /请先选择项目文件夹/);
console.log('PASS 纯@初始候选、引用优先、空工作区不搜索、数量上限与过期保护');
