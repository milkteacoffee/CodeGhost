import type { ReactNode } from 'react';
import './chat-file-dialog.css';

/** 对话与文件共享剩余空间，各自滚动；空预览不占宽度、不重新挂载对话。 */
export function FilePreviewLayout({ children }: { children: ReactNode }) {
  return <div className="cg-file-preview-shell"><div className="cg-file-preview-layout">
    <div className="cg-file-preview-primary">{children}</div>
    <div className="cg-file-preview-dock" data-file-preview-dock />
  </div></div>;
}
