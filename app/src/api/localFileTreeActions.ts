import type { LocalDirectory } from './localFileBrowser';

export function fileAncestorPaths(path: string): string[] {
  const parts = path.split(/[\\/]/); parts.pop();
  return parts.map((_, index) => parts.slice(0, index + 1).join(path.includes('\\') ? '\\' : '/'));
}

/** 刷新只读取可见展开分支。子目录暂时不可读时保留上一次列表，不清空其他分支。 */
export async function refreshLocalDirectories(root: LocalDirectory, cache: Record<string, LocalDirectory>,
  expanded: ReadonlySet<string>, read: (path: string) => Promise<LocalDirectory>, cancelled: () => boolean) {
  const next: Record<string, LocalDirectory> = Object.create(null);
  const open = new Set(expanded);
  const queue = [{ before: root, after: await read('') }];
  let skipped = 0, reads = 0, entries = 0;
  for (const { before, after } of queue) {
    if (cancelled()) return;
    entries += after.entries.length;
    const children = new Set(after.entries.filter(entry => entry.directory).map(entry => entry.path));
    for (const entry of before.entries) {
      if (!entry.directory || children.has(entry.path)) continue;
      for (const path of open) {
        if (path === entry.path || fileAncestorPaths(path).includes(entry.path)) open.delete(path);
      }
    }
    for (const path of children) {
      if (cancelled()) return;
      if (!open.has(path) || Object.hasOwn(next, path)) continue;
      const old = Object.hasOwn(cache, path) ? cache[path] : undefined;
      let current: LocalDirectory | undefined;
      if (reads < 100 && entries < 10_000) {
        reads++;
        try { current = await read(path); } catch { /* 保留旧列表并显示未刷新的数量 */ }
      }
      if (!current) {
        skipped++;
        if (!old) { open.delete(path); continue; }
        current = old;
      }
      next[path] = current;
      queue.push({ before: old ?? current, after: current });
    }
  }
  // 已折叠目录内的子节点不参与刷新，重新展开时仍需可用。
  for (const path of open) {
    if (!next[path] && Object.hasOwn(cache, path)) next[path] = cache[path];
  }
  return { root: queue[0].after, cache: next, expanded: open, skipped };
}

/** 显式展开使用有界队列；缓存复用、不跟随链接，换目录或收起时停止后续请求。 */
export async function expandLocalDirectories(root: LocalDirectory, cache: Record<string, LocalDirectory>,
  read: (path: string) => Promise<LocalDirectory>, cancelled: () => boolean, limit = 100) {
  const loaded = { ...cache }, expanded = new Set<string>(), seen = new Set<string>();
  const queue = root.entries.filter(entry => entry.directory).map(entry => entry.path);
  let scanned = root.entries.length, omitted = root.omitted;
  while (queue.length && seen.size < limit && scanned < 10_000) {
    if (cancelled()) return undefined;
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const directory = loaded[path] ?? await read(path);
    if (cancelled()) return undefined;
    loaded[path] = directory; expanded.add(path); scanned += directory.entries.length; omitted ||= directory.omitted;
    queue.push(...directory.entries.filter(entry => entry.directory).map(entry => entry.path));
  }
  return { cache: loaded, expanded, limited: omitted || queue.length > 0 };
}
