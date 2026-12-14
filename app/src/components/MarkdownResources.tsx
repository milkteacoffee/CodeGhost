import type { ReactNode } from 'react';
import { MarkdownResourceContext } from '../lib/markdownResources';
/** 宿主显式注入有工作区校验的加载器，通用 Markdown 不直接读取本机路径。 */
export function MarkdownResources({ loadImage, children }: { loadImage?: (path: string) => Promise<string>; children: ReactNode }) {
  return <MarkdownResourceContext.Provider value={loadImage}>{children}</MarkdownResourceContext.Provider>;
}
