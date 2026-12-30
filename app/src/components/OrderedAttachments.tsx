import { useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';
import type { AttachmentData } from '../api/attachments';
import { moveAttachment, type AttachmentSlot } from '../api/messageResources';
import { AttachmentCard } from './AttachmentCard';
import './ordered-attachments.css';

type Props = { disabled?: boolean; onReference: (label: string) => void } & (
  { items: AttachmentData[]; onChange: (items: AttachmentData[]) => void; editor?: false }
  | { items: AttachmentSlot[]; onChange: (items: AttachmentSlot[]) => void; editor: true; replace: (index: number) => void }
);

/** 主框与历史编辑共用。拖动只传列表内下标，跨编辑器拖放不发送附件或路径。 */
export function OrderedAttachments(props: Props) {
  const dragged = useRef<{ index: number; list: Props['items'] } | undefined>(undefined);
  const pointer = useRef<number | undefined>(undefined);
  const [over, setOver] = useState(-1);
  const [status, setStatus] = useState('');
  const [keyFor] = useState(() => {
    const keys = new WeakMap<object, number>();
    let sequence = 0;
    return (item: object) => {
      if (!keys.has(item)) keys.set(item, ++sequence);
      return keys.get(item);
    };
  });
  const clear = () => { dragged.current = undefined; pointer.current = undefined; setOver(-1); };
  const active = () => !props.disabled && dragged.current?.list === props.items;
  const move = (from: number, to: number) => {
    clear();
    if (props.disabled || from === to || to < 0 || to >= props.items.length) return;
    if (props.editor) props.onChange(moveAttachment(props.items, from, to));
    else props.onChange(moveAttachment(props.items, from, to));
    setStatus(`附件已移到第 ${to + 1} 位`);
  };
  if (!props.items.length) return null;
  return <>{props.items.map((item, index) => {
    const attachment = 'data' in item ? item.data : 'missing' in item ? undefined : item;
    const sortable = !props.disabled && props.items.length > 1;
    const remove = () => {
      if (props.editor) props.onChange(props.items.filter((_, i) => i !== index));
      else props.onChange(props.items.filter((_, i) => i !== index));
    };
    // WebView2 在启用原生文件拖放时会拦截 HTML drop，手柄另走指针捕获。
    const pointerTarget = (x: number, y: number, scope: HTMLElement) => {
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('.attachment-sort-item');
      return hit && hit.parentElement === scope.parentElement ? Number(hit.dataset.index) : -1;
    };
    return <div key={keyFor(item)} className="attachment-sort-item" data-index={index}
      data-over={over === index || undefined} draggable={sortable}
      onDragStart={event => {
        if (!sortable || pointer.current !== undefined) { event.preventDefault(); return; }
        dragged.current = { index, list: props.items };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-codeghost-order', String(index));
      }}
      onDragOver={event => {
        if (!active()) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setOver(index);
      }}
      onDrop={event => {
        if (!active()) return;
        event.preventDefault(); event.stopPropagation(); move(dragged.current!.index, index);
      }}
      onDragEnd={clear}>
      {props.items.length > 1 && <button type="button" disabled={!sortable} className="attachment-sort-handle"
        title="拖动排序，也可按左右方向键" aria-keyshortcuts="ArrowLeft ArrowRight"
        aria-label={`调整附件 ${attachment?.name ?? '待补充文件'} 顺序，当前第 ${index + 1} 位`}
        onPointerDown={event => {
          if (event.button !== 0 || !sortable) return;
          event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
          dragged.current = { index, list: props.items }; pointer.current = event.pointerId;
        }}
        onPointerMove={event => {
          if (event.pointerId === pointer.current && active()) setOver(pointerTarget(event.clientX, event.clientY, event.currentTarget.parentElement!));
        }}
        onPointerUp={event => {
          if (event.pointerId !== pointer.current) return;
          if (active()) move(index, pointerTarget(event.clientX, event.clientY, event.currentTarget.parentElement!));
          else clear();
        }}
        onPointerCancel={clear} onLostPointerCapture={clear}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault(); event.stopPropagation(); move(index, index + (event.key === 'ArrowLeft' ? -1 : 1));
        }}><GripVertical size={13} aria-hidden="true" />{index + 1}</button>}
      {attachment?.kind === 'image' && attachment.imageLabel && <button type="button" disabled={props.disabled}
        className="attachment-image-label" title="在光标处插入图片引用"
        onClick={() => props.onReference('图 ' + attachment.imageLabel)}>图 {attachment.imageLabel}</button>}
      {attachment ? <AttachmentCard attachment={attachment} onRemove={remove} disabled={props.disabled}
        removeLabel={props.editor ? '移除编辑附件' : '移除附件'} />
        : props.editor && 'missing' in item && <span className="chip">
          <button type="button" disabled={props.disabled} onClick={() => props.replace(index)}>补充 {item.missing.name}</button>
          <button type="button" className="x" disabled={props.disabled} aria-label={`移除原附件 ${item.missing.name}`} onClick={remove}>×</button>
        </span>}
    </div>;
  })}<span className="sr-only" role="status">{status}</span></>;
}
