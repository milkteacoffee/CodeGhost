import type { ReactNode } from 'react';
import type { Message } from '../data/types';
import { AttachmentCard } from './AttachmentCard';

export function UserMessage({ index, editing, time, attachments, actions, children }: {
  index: number; editing: boolean; time?: string; attachments?: Message['attachments'];
  actions: ReactNode; children: ReactNode;
}) {
  return <div role="group" aria-label="用户消息" data-chat-task-index={index} data-chat-message-index={index} tabIndex={-1}
    className={`msg-user flex w-full min-w-0 flex-col items-end gap-1.5${editing ? ' is-editing' : ''}`}>
    <div className={editing ? 'bubble w-full min-w-0' : 'bubble min-w-0 max-w-[min(80%,600px)] rounded-(--r-lg) rounded-br-(--r-xs) bg-zinc-200/70 text-zinc-900 dark:bg-[#2c2c2e] dark:text-zinc-100'}>
      {!editing && !!attachments?.length && <ul className="message-attachments flex list-none flex-wrap gap-1.5">
        {attachments.map((item, position) => {
          return <li key={`${item.name}-${position}`}><AttachmentCard attachment={item} /></li>;
        })}
      </ul>}
      {children}
    </div>
    {!editing && (time || actions) && <div className="user-message-footer flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1 empty:hidden">
      {actions}
      {time && <time className="text-xs text-muted tabular-nums">{time}</time>}
    </div>}
  </div>;
}
