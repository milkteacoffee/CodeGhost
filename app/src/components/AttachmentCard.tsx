import * as HoverCard from '@radix-ui/react-hover-card';
import { useLayoutEffect, useRef, useState } from 'react';
import { FileText, Image, X } from 'lucide-react';
import { ActionButton } from './ActionTooltip';
import './attachment-card.css';
import { MessageClipboardMenu } from './MessageClipboardMenu';
import { copyMessageContent } from '../api/messageClipboard';
import { restoreMessageAttachment, type SavedAttachment } from '../api/messageResources';

export interface AttachmentPreview {
  name: string; size: number; kind: string; content?: string; mime?: string; notice?: string; preview?: string; path?: string;
  resourceId?: string; imageLabel?: string;
}

/** 只展示已由用户附加的内容。clipboard 地址是标识，不能作为文件路径读取。 */
export function AttachmentCard({ attachment, onRemove, removeLabel = '移除附件', disabled }: {
  attachment: AttachmentPreview; onRemove?: () => void; removeLabel?: string; disabled?: boolean;
}) {
  const [failedSource, setFailedSource] = useState<string>();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null), [notice, setNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const identity = useRef(attachment.resourceId);
  useLayoutEffect(() => { identity.current = attachment.resourceId; }, [attachment.resourceId]);
  const [loaded, setLoaded] = useState<{ resourceId: string; content: string; mime: string }>();
  const [loading, setLoading] = useState(false);
  const media = loaded && loaded.resourceId === attachment.resourceId ? { ...attachment, ...loaded } : attachment;
  const preview = attachment.preview && attachment.preview.length < 100_000
    && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(attachment.preview) ? attachment.preview : undefined;
  const source = media.kind === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(media.mime ?? '')
    && media.content && media.content.length < 14_000_000 && /^[A-Za-z0-9+/]*={0,2}$/.test(media.content)
    ? `data:${media.mime};base64,${media.content}` : preview;
  const Icon = attachment.kind === 'image' ? Image : FileText;
  const isImage = attachment.kind === 'image';
  const available = Boolean(source && failedSource !== source);
  const openPreview = async () => {
    if (!isImage || !attachment.resourceId) { if (available || !isImage) dialog.current?.showModal(); return; }
    const resourceId = attachment.resourceId, element = dialog.current; setLoading(true); setNotice('');
    try {
      const original = await restoreMessageAttachment(attachment as SavedAttachment);
      if (identity.current !== resourceId || !element || dialog.current !== element) return;
      setLoaded({ resourceId, content: original.content, mime: original.mime }); element.showModal();
    } catch { if (identity.current === resourceId && dialog.current === element) setNotice('原图暂时无法读取，请重试；现有预览保留'); }
    finally { if (dialog.current === element) setLoading(false); }
  };
  return <HoverCard.Root openDelay={180} closeDelay={160}>
    <div className={`attachment-card${isImage ? ' attachment-card-image' : ''}`} onContextMenu={event => {
      event.preventDefault(); event.stopPropagation(); setMenu({ x: event.clientX, y: event.clientY });
    }}>
      <HoverCard.Trigger asChild><button type="button" className="attachment-card-trigger" aria-label={`预览附件 ${attachment.name}`}
        disabled={loading} onClick={() => { void openPreview(); }}>
        {!onRemove && isImage && attachment.imageLabel && <span>图 {attachment.imageLabel}</span>}
        {available ? <img className="attachment-thumbnail" draggable={false} src={source} alt="图片预览" onError={() => setFailedSource(source)} /> : <Icon size={18} aria-hidden="true" />}
        {isImage ? !available && <span>{loading ? '正在读取原图…' : attachment.resourceId ? '点击加载原图' : '这张图片未保留预览'}</span> : <span><strong>{attachment.name}</strong></span>}
      </button></HoverCard.Trigger>
      {onRemove && <ActionButton className="attachment-remove" disabled={disabled} aria-label={`${removeLabel} ${attachment.name}`} onClick={onRemove}><X size={13} /></ActionButton>}
    </div>
    <HoverCard.Portal><HoverCard.Content className="attachment-preview" side="top" sideOffset={8} collisionPadding={12}>
      {source && failedSource !== source && <img src={source} alt={attachment.name} onError={() => setFailedSource(source)} />}
      {!isImage && <strong>{attachment.name}</strong>}
      {attachment.kind === 'text' && attachment.content && <pre>{attachment.content.slice(0, 1400)}</pre>}
      {attachment.notice && <p>{attachment.notice}</p>}
    </HoverCard.Content></HoverCard.Portal>
    <dialog ref={dialog} className="attachment-dialog" aria-label={isImage ? '图片预览' : '附件预览'}
      onClose={() => setLoaded(undefined)}
      onKeyDownCapture={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.currentTarget.close(); } }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <ActionButton aria-label="关闭预览" onClick={() => dialog.current?.close()}><X size={18} /></ActionButton>
      {available && <img src={source} alt="图片预览" />}
      {!isImage && <><strong>{attachment.name}</strong><pre>{attachment.content?.slice(0, 12000) || '此附件没有保留文本预览'}</pre></>}
    </dialog>
    <MessageClipboardMenu label="图片复制粘贴" position={menu} onClose={() => setMenu(null)} onCopy={() => {
      void copyMessageContent('', [attachment as SavedAttachment], async item => {
        if (item.resourceId) return restoreMessageAttachment(item);
        if (attachment.content && attachment.mime) return attachment as import('../api/attachments').AttachmentData;
        const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(source || '');
        if (!match) throw new Error('此记录未保留可复制的图片');
        setNotice('旧记录仅保留预览，本次复制的是预览图片');
        return { name: item.name, kind: 'image', path: 'clipboard://preview', mime: match[1], content: match[2], size: atob(match[2]).length };
      }).then(result => { if (result.previews) setNotice('旧记录仅保留预览，本次复制的是预览图片'); })
        .catch(error => setNotice(error instanceof Error ? error.message : '复制失败，请重试'));
    }} />{notice && <small role="status">{notice}</small>}
  </HoverCard.Root>;
}
