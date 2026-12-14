/** 标签只保存用户打开的文件；关闭当前标签后优先选择右邻，其次左邻。 */
export function closePreviewTab(paths: readonly string[], active: string, closing: string) {
  const index = paths.indexOf(closing);
  const remaining = paths.filter(path => path !== closing);
  const next = closing === active ? remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? '' : active;
  return { paths: remaining, active: next };
}

/** 同名文件以完整相对路径区分，重新打开已打开文件不会创建重复标签。 */
export function openPreviewTab(paths: readonly string[], path: string): string[] {
  return paths.includes(path) ? [...paths] : [...paths, path];
}

export type PreviewTabCloseScope = 'others' | 'all' | 'left' | 'right';

/** 批量关闭后优先保留当前标签；当前标签被关闭时切到操作目标。 */
export function closePreviewTabs(
  paths: readonly string[],
  active: string,
  target: string,
  scope: PreviewTabCloseScope,
) {
  const targetIndex = paths.indexOf(target);
  if (targetIndex < 0) { return { paths: [...paths], active, closed: [] as string[] }; }

  const closed = paths.filter((path, index) => {
    if (scope === 'all') { return true; }
    if (scope === 'others') { return path !== target; }
    if (scope === 'left') { return index < targetIndex; }
    return index > targetIndex;
  });
  const closedPaths = new Set(closed);
  const remaining = paths.filter(path => !closedPaths.has(path));
  const nextActive = remaining.includes(active) ? active : remaining.includes(target) ? target : '';
  return { paths: remaining, active: nextActive, closed };
}
