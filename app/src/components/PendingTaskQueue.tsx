import { useState } from 'react';
import { ComposerEditor } from './ComposerFrame';
import type { PendingTask } from '../api/pendingTaskQueue';
import { MAX_PENDING_TASKS, samePendingModel, type PendingModelRoute } from '../api/pendingTaskQueue';
import './task-composer.css';

export interface QueueTaskView extends PendingTask { starting?: boolean; context?: { route?: PendingModelRoute } }
interface Props {
  items: QueueTaskView[];
  currentRoute?: PendingModelRoute;
  disabled: boolean;
  onRemove: (id: string, withdraw: boolean) => void;
  onEdit: (id: string, text: string) => boolean;
  onMove: (id: string, targetId: string) => void;
  onPause: (id: string, paused: boolean) => void;
}

export function PendingTaskQueue({ items, currentRoute, disabled, onRemove, onEdit, onMove, onPause }: Props) {
  const [editingId, setEditingId] = useState('');
  const [text, setText] = useState('');
  const [dragged, setDragged] = useState('');
  const [expanded, setExpanded] = useState(false);
  if (!items.length) { return null; }
  const shown = expanded ? items : items.slice(0, 5);
  return <section className="pending-task-queue" aria-label="待执行任务队列">
    <header><strong>待执行任务 <span>{items.length}/{MAX_PENDING_TASKS}</span></strong>
      <small>按顺序执行 · 拖动或上下移动排序</small>
      {items.length > 5 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : '展开全部'}
      </button>}
    </header>
    <ol className="pending-task-list">{shown.map((item, index) => {
      const locked = disabled || Boolean(item.starting);
      const bound = item.context?.route;
      const changed = currentRoute && bound && !samePendingModel(bound, currentRoute);
      const route = item.paused ? currentRoute : bound;
      const selection = route && [route.providerId, route.model].filter(Boolean).join(' / ');
      return <li key={item.id} data-task-id={item.id} data-paused={item.paused}
        onDragOver={event => { if (dragged && !locked) { event.preventDefault(); } }}
        onDrop={event => { event.preventDefault(); if (!locked) { onMove(dragged, item.id); } setDragged(''); }}>
        <div className="pending-task-main">
          <button type="button" className="pending-task-handle" draggable={!locked} disabled={locked}
            aria-label={'拖动排序任务 ' + (index + 1)} onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id);
              setDragged(item.id);
            }} onDragEnd={() => setDragged('')}>⠿</button>
          <span className="pending-task-index">{index + 1}</span>
          <div className="pending-task-copy"><p>{item.text || '分析附件'}</p>
            <small title={selection}>{item.starting ? '正在准备执行' : item.paused ? '已暂停' : '等待执行'}
              {item.wish && ` · 许愿 · ${item.wish.minutes} 分钟 / ${item.wish.tokens.toLocaleString()} Token`}
              {changed && (item.paused ? ' · 模型已变' : ' · 模型已变，执行前将暂停')}
              {selection && (item.paused ? ' · 继续将使用 ' : ' · ') + selection}
              {item.attachments.length > 0 && ' · ' + item.attachments.length + '个附件'}
              {item.references.length > 0 && ' · ' + item.references.length + '条引用'}</small>
          </div>
          <div className="pending-task-actions">
            <button type="button" disabled={locked || index === 0} aria-label={'上移任务 ' + (index + 1)}
              onClick={() => onMove(item.id, items[index - 1].id)}>↑</button>
            <button type="button" disabled={locked || index === items.length - 1}
              aria-label={'下移任务 ' + (index + 1)} onClick={() => onMove(item.id, items[index + 1].id)}>↓</button>
            <button type="button" disabled={locked} onClick={() => {
              onPause(item.id, true); setEditingId(item.id); setText(item.text);
            }}>编辑</button>
            <button type="button" disabled={locked} title={item.paused && selection ? '继续将使用 ' + selection : undefined} onClick={() => onPause(item.id, !item.paused)}>
              {item.paused ? '继续' : '暂停'}
            </button>
            <button type="button" disabled={locked} onClick={() => onRemove(item.id, true)}>撤回</button>
            <button type="button" disabled={locked} onClick={() => onRemove(item.id, false)}>删除</button>
          </div>
        </div>
        {editingId === item.id && <form className="pending-task-edit" onSubmit={event => {
          event.preventDefault(); if (onEdit(item.id, text)) { setEditingId(''); }
        }}>
          <ComposerEditor aria-label="编辑待执行任务" value={text} disabled={locked} localPaste pasteKey={item.id}
            editHistory={{ draft: text, restore: next => setText(next.draft) }}
            onChange={event => setText(event.target.value)} autoFocus />
          <small>保存后保持暂停，点击“继续”再参与排队；附件和引用保留。</small>
          <div><button type="button" onClick={() => setEditingId('')}>取消编辑</button>
            <button type="submit" disabled={locked || (!text.trim() && (Boolean(item.wish) || !item.attachments.length))}>保存修改</button></div>
        </form>}
      </li>;
    })}</ol>
  </section>;
}
