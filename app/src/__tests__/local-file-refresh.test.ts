import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshLocalDirectories } from '../api/localFileTreeActions';
import type { LocalDirectory } from '../api/localFileBrowser';

function dir(path: string, ...children: string[]): LocalDirectory {
  return { path, omitted: false, entries: children.map(child => ({ name: child, path: child, directory: true })) };
}

test('刷新仅读取已展开路径，移除消失的整支，保留同名前缀与新列表', async () => {
  const root = dir('', 'docs', 'archive');
  const cache = { docs: dir('docs', 'docs/a', 'docs/ab'), 'docs/a': dir('docs/a', 'docs/a/child') };
  const open = new Set(['docs', 'docs/a', 'docs/a/child', 'docs/ab']);
  const calls: string[] = [];
  const value = await refreshLocalDirectories(root, cache, open, async path => {
    calls.push(path);
    return !path ? root : path === 'docs' ? dir('docs', 'docs/ab', 'docs/new') : dir(path);
  }, () => false);
  assert.deepEqual(calls, ['', 'docs', 'docs/ab']);
  assert.deepEqual([...value!.expanded], ['docs', 'docs/ab']);
  assert.equal(value!.cache.docs.entries[1].path, 'docs/new');
  assert.equal(value!.cache['docs/a'], undefined);
  assert.equal(open.size, 4);
});

test('子目录读取失败保留历史内容，切换工作区后丢弃迟到结果', async () => {
  const root = dir('', '一', '二'), cache = { 一: dir('一', '一/旧') };
  const open = new Set(['一', '二']);
  const value = await refreshLocalDirectories(root, cache, open, async path => {
    if (path === '一') throw Error('unavailable');
    return path ? dir(path) : root;
  }, () => false);
  assert.equal(value!.skipped, 1);
  assert.equal(value!.cache.一, cache.一);
  let count = 0;
  assert.equal(await refreshLocalDirectories(root, cache, open, async () => {
    count++; return root;
  }, () => count > 0), undefined);
  assert.equal(count, 1);
});
