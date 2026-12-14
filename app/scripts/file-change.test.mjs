import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommandBridge } from './node-command-bridge.mjs';
import { executeTool } from '../src/api/tools.ts';
import { createDeliveryTracker } from '../src/api/taskDelivery.ts';

const workspace = await mkdtemp(join(tmpdir(), 'codeghost-file-change-'));
const previousWindow = globalThis.window;
try {
  const bridge = createCommandBridge({ workspace, allowWrite: true });
  globalThis.window = { __TAURI_INTERNALS__: { invoke: bridge.invoke } };
  const text = 'export const label = "中文";\n';
  const write = { name: 'write_file', arguments: { path: 'source.ts', content: text } };
  const replace = { name: 'replace_text', arguments: { path: 'source.ts', old_text: '中文', new_text: '中文' } };
  const tracker = createDeliveryTracker({ required: true, changedPaths: ['source.ts'] }, '修改页面文字');
  const created = await executeTool(write, { workspacePath: workspace });
  assert.equal(created.success, true);
  assert.equal(created.changed, true);
  assert.deepEqual(created.fileChange, { path: 'source.ts', existedBefore: false });
  for (const call of [write, replace]) {
    const result = await executeTool(call, { workspacePath: workspace });
    assert.equal(result.success, true);
    assert.equal(result.changed, false);
    tracker.observe(call, result);
    assert.deepEqual(tracker.snapshot(true).revision, { changedPaths: [] });
  }
  const update = { ...replace, arguments: { ...replace.arguments, new_text: '更新' } };
  const updated = await executeTool(update, { workspacePath: workspace });
  assert.equal(updated.changed, true);
  assert.match(updated.result, /Replaced 1 occurrence\(s\)/);
  tracker.observe(update, updated);
  assert.deepEqual(tracker.snapshot(true).revision, { changedPaths: ['source.ts'] });
  assert.equal(await readFile(join(workspace, 'source.ts'), 'utf8'), text.replace('中文', '更新'));
  const empty = { name: 'write_file', arguments: { path: 'empty.txt', content: '' } };
  assert.equal((await executeTool(empty, { workspacePath: workspace })).changed, true);
  assert.equal((await executeTool(empty, { workspacePath: workspace })).changed, false);
  const largeText = 'x'.repeat(8192 * 2) + '尾';
  const largeWrite = { name: 'write_file', arguments: { path: 'large.txt', content: largeText } };
  assert.equal((await executeTool(largeWrite, { workspacePath: workspace })).changed, true);
  assert.equal((await executeTool(largeWrite, { workspacePath: workspace })).changed, false);
  assert.equal((await executeTool({ ...largeWrite, arguments: { ...largeWrite.arguments, content: largeText.replace('尾', '新') } }, { workspacePath: workspace })).changed, true);
  const readonly = createCommandBridge({ workspace, allowWrite: false });
  assert.equal((await readonly.invoke('write_file', { path: 'source.ts', content: 'denied' })).success, false);
  assert.equal((await executeTool({ ...write, arguments: { path: '../outside', content: 'denied' } }, { workspacePath: workspace })).success, false);
  assert.equal(await readFile(join(workspace, 'source.ts'), 'utf8'), text.replace('中文', '更新'));
  console.log('PASS Node命令桥与真实工具：新建/原样/精确替换/空文件变化事实、交付门和原权限边界（真实临时磁盘，无模型或网络）');
} finally {
  globalThis.window = previousWindow;
  await rm(workspace, { recursive: true, force: true });
}
