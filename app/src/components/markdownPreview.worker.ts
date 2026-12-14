import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { remarkSemanticText } from '../api/markdownSemantics';

// 只传语法树。链接、图片和原始 HTML 仍由主线程的 ResponseMarkdown 统一处理。
self.onmessage = ({ data }: MessageEvent<string>) => {
  const parser = unified().use(remarkParse).use(remarkGfm).use(remarkSemanticText);
  const tree = parser.runSync(parser.parse(data));
  let count = 0;
  function bounded(node: unknown, depth: number): boolean {
    const children = (node as { children?: unknown[] }).children;
    return ++count <= 12000 && depth <= 100 && (!children ||
      children.every(child => bounded(child, depth + 1)));
  }
  self.postMessage(bounded(tree, 0) ? tree : null);
};
