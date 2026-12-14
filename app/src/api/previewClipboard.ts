// 高亮HTML解析会规范化换行；按已挂载源码节点保留原文，不从DOM反推内容。
const originalSources = new WeakMap<HTMLElement, string>();
export function bindPreviewClipboardSource(element: HTMLElement | null, text: string): void {
  if (element) originalSources.set(element, text);
}

/** 只复制当前显示的已读取源码；行号、隐藏标签、分页工具和相邻聊天不能混入。 */
export function previewClipboardContent(root: HTMLElement): { text: string; notice: string } {
  const visible = (element: Element) => !element.closest('[hidden]');
  const source = Array.from(root.querySelectorAll<HTMLElement>('.cg-code-source')).find(visible);
  if (source) {
    return { text: originalSources.get(source) ?? source.textContent ?? '', notice: '已复制当前页代码' };
  }
  const diff = Array.from(root.querySelectorAll<HTMLElement>('.task-diff-code')).find(visible);
  if (diff) {
    return { text: Array.from(diff.querySelectorAll('.task-diff-row:not(.hunk) code'))
      .map(code => code.textContent ?? '').join('\n'),
      notice: '已复制当前差异中的代码' };
  }
  throw new Error('请切换到源码或差异后复制代码');
}
