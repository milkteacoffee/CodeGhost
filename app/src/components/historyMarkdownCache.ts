import { createContext } from 'react';
import type { Root } from 'mdast';

export const MAX_HISTORY_MARKDOWN_CHARS = 16_384;

// 只在当前消息列表中复用 remark 处理后的树。链接、图片及 HTML 策略仍逐次执行。
export function createHistoryMarkdownCache() {
  const entries = new Map<string, { tree: Root; nodes: number }>();
  let chars = 0, nodes = 0;
  return {
    get(text: string) {
      const entry = entries.get(text);
      if (!entry) return;
      entries.delete(text);
      entries.set(text, entry);
      return entry.tree;
    },
    store(text: string, tree: Root) {
      if (entries.has(text) || text.length > MAX_HISTORY_MARKDOWN_CHARS) return;
      let count = 0;
      function bounded(node: Root | Root['children'][number], depth: number): boolean {
        return ++count <= 1024 && depth <= 64 &&
          (!('children' in node) || node.children.every(child => bounded(child, depth + 1)));
      }
      if (!bounded(tree, 0)) return;
      entries.set(text, { tree, nodes: count });
      chars += text.length;
      nodes += count;
      while (entries.size > 256 || chars > 256_000 || nodes > 16_384) {
        const [oldest, entry] = entries.entries().next().value!;
        chars -= oldest.length;
        nodes -= entry.nodes;
        entries.delete(oldest);
      }
    },
  };
}

export const HistoryMarkdownContext = createContext<ReturnType<typeof createHistoryMarkdownCache> | null>(null);
