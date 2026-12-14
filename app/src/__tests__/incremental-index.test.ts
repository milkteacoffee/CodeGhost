import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const native = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/indexer.rs'), 'utf8');
const chat = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Chat.tsx'), 'utf8');
const projectTools = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProjectTools.tsx'), 'utf8');
const api = fs.readFileSync(path.resolve(process.cwd(), 'src/api/indexer.ts'), 'utf8');
const sources = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/workspace_sources.rs'), 'utf8');
const contentTests = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/index_content_identity_tests.rs'), 'utf8');

assert(sources.includes('source.stamp.modified_ns == modified_ns(&metadata)') && sources.includes('source.stamp.size == metadata.len()')
  && sources.includes('fingerprint.as_ref() == Some(&source.stamp.content_sha256)'), '未变化源码只在时间、大小与当前正文指纹全部一致时复用缓存');
assert(contentTests.includes('forced_sync_detects_same_size_same_mtime_symbol_and_call_changes')
  && contentTests.includes('restart_cannot_reuse_an_old_snapshot_after_same_metadata_edit'), '同大小同mtime的外部修改与重启不复用旧源码');
assert(native.includes('fs::remove_file(root.join("two.rs"))') && native.includes('assert_eq!(deleted.changed_files, 1)'), '删除文件会使索引失效');
assert(native.includes('incremental_index_only_reparses_changed_sources'), '原生增量索引有行为测试');
assert(api.includes("invoke<IndexStatus>('refresh_workspace_index'") && api.includes('workspacePath'), '前端按任务工作区查询真实索引状态');
// 67fadea 将输入区索引入口合并到顶部 ProjectTools；不恢复有意移除的常驻状态条。
assert(chat.includes('refreshWorkspaceIndex(workspacePath)') && chat.includes('[state.workspaceRevision, workspacePath]'), '工作区变化仍触发真实增量索引刷新');
const hasCurrentIndexEntry = (source: string) => source.includes('setIndex(await refreshWorkspaceIndex(workspacePath))')
  && source.includes('aria-label="刷新代码索引" disabled={indexing} onClick={() => void refresh()}')
  && source.includes('${index.files} 个源码文件 · ${index.symbols} 个符号');
assert(hasCurrentIndexEntry(projectTools), '现行项目工具入口可手动刷新并展示真实文件、符号计数');
assert.equal(hasCurrentIndexEntry(projectTools.replace('setIndex(await refreshWorkspaceIndex(workspacePath))', 'setIndex(null)')), false, '负控制：不能以静态计数替代真实索引结果');
assert.equal(hasCurrentIndexEntry(projectTools.replace('onClick={() => void refresh()}', 'onClick={() => {}}')), false, '负控制：刷新按钮不能是空操作');
const calls: Array<{ command: string; args: unknown }> = [];
const status = { workspace_path: 'D:/index-fixture', files: 23, symbols: 71, changed_files: 2, last_updated_ms: 10 };
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => { calls.push({ command, args }); return status; } } } });
const { refreshWorkspaceIndex } = await import('../api/indexer');
assert.deepEqual(await refreshWorkspaceIndex('D:/index-fixture'), status, '真实API返回增量状态，不能伪造全部重建或固定计数');
assert.deepEqual(calls, [{ command: 'refresh_workspace_index', args: { workspacePath: 'D:/index-fixture' } }], '刷新不能丢失当前项目身份');
console.log('incremental index smoke: passed');
