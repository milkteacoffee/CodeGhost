import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { I } from './Icons';
import { Tooltip } from './Tooltip';
import { ReviewFileIcon } from './ReviewFileIcon';
import { FilePreviewNavigation, type PreviewNavigation } from './FilePreviewNavigation';
import './review-file-window.css';

export function ReviewFileWindow({ path, baseline, navigation, onClose, children }: {
  path: string; baseline: string; navigation?: PreviewNavigation; onClose: () => void; children: ReactNode;
}) {
  const region = useRef<HTMLElement>(null);
  const [copyNotice, setCopyNotice] = useState('');
  useEffect(() => setCopyNotice(''), [path]);
  useEffect(() => {
    const previous = document.activeElement;
    region.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && previous.getClientRects().length) { previous.focus({ preventScroll: true }); }
    };
  }, []);
  const host = typeof document !== 'undefined' ? document.getElementById('review-file-dock') : null;
  if (!host) { return null; }
  return createPortal(<section className="review-file-window" id="file-review-window" ref={region}
    role="region" aria-label="文件审查窗口" tabIndex={-1} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as HTMLElement).closest('[role="dialog"]')) { event.preventDefault(); onClose(); }
    }}>
    <header className="review-window-head">
      <Tooltip label="返回变更文件列表"><button type="button" className="icon-btn review-window-back" aria-label="返回变更文件列表" onClick={onClose}><I name="i-chev-r" size={15} /></button></Tooltip>
      <ReviewFileIcon path={path} /><div className="review-window-title"><strong title={path}>{path.split(/[\\/]/).pop()}</strong><span title={path}>{path}</span></div>
      <span className="review-window-baseline">{baseline}</span>
      <Tooltip label="复制文件路径"><button type="button" className="icon-btn" aria-label="复制文件路径" onClick={() => {
        if (!navigator.clipboard) { setCopyNotice('剪贴板不可用，请选择文件路径后复制'); return; }
        void navigator.clipboard.writeText(path).then(() => setCopyNotice('文件路径已复制'), () => setCopyNotice('复制失败，请选择文件路径后复制'));
      }}><I name="i-copy" size={14} /></button></Tooltip>
      <Tooltip label="关闭文件审查"><button type="button" className="icon-btn" aria-label="关闭文件审查" onClick={onClose}><I name="i-x" size={15} /></button></Tooltip>
    </header>
    {copyNotice && <p className="review-copy-notice" role="status">{copyNotice}</p>}
    <FilePreviewNavigation path={path} navigation={navigation} onClose={onClose}><div className="review-window-body">{children}</div></FilePreviewNavigation>
  </section>, host);
}
