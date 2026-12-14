import type { Message, Session } from '../data/types';

export type ChatTaskState = 'running' | 'waiting' | 'attention' | 'replied' | 'recorded' | 'unanswered' | 'archived';
export interface ChatTaskAnchor {
  index: number; ordinal: number; title: string; time: string; archived: boolean; state: ChatTaskState;
}
export const CHAT_TASK_LABELS: Record<ChatTaskState, string> = {
  running: '执行中', waiting: '待确认', attention: '需检查', replied: '已回复', recorded: '有执行记录', unanswered: '未回复', archived: '已分页存储',
};
const TITLE_LIMIT = 100;
export const CHAT_TASK_PAGE_SIZE = 60;

function taskTitle(message: Message): string {
  const text = (message.text || '').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, TITLE_LIMIT).join('') || (message.attachments?.length ? `附件：${message.attachments[0].name}` : '历史任务（点击读取原文）');
}

function messageState(message: Message, previous: ChatTaskState): ChatTaskState {
  if (message.t === 'error' || message.taskInterruption || message.partialResponse
    || message.verification?.status === 'failed') return 'attention';
  if (message.plan?.status === 'pending') return 'waiting';
  if (message.activity) {
    if (['waiting', 'attention'].includes(message.activity.phase) && !message.activity.ended) return 'waiting';
    if (!message.activity.ended) return 'running';
    if (message.activity.phase !== 'done' || message.activity.failedTools || message.activity.blockedTools) return 'attention';
    return 'recorded';
  }
  if (['agent', 'text', 'done'].includes(message.t)) return previous === 'attention' ? previous : 'replied';
  return previous;
}

/** 从轻量消息目录生成全部用户轮次；不读磁盘、不改变正文、不把已回复等同验收成功。 */
export function chatTaskOutline(session: Pick<Session, 'messages' | 'status'>): ChatTaskAnchor[] {
  const tasks: ChatTaskAnchor[] = [];
  for (const [index, message] of session.messages.entries()) {
    if (message.t === 'user') {
      tasks.push({ index, ordinal: tasks.length + 1, title: taskTitle(message), time: message.time || '',
        archived: Boolean(message.historyRef), state: message.historyRef ? 'archived' : 'unanswered' });
    } else if (tasks.length) {
      const task = tasks[tasks.length - 1];
      task.state = messageState(message, task.state);
    }
  }
  const last = tasks.at(-1);
  if (last && session.status === 'run') last.state = 'running';
  if (last && session.status === 'pending') last.state = 'waiting';
  if (last && session.status === 'err') last.state = 'attention';
  return tasks;
}

/** 当前阅读轮次取上方最近锚点；页面尚未展开时可指向对应历史页。 */
export function activeChatTask(positions: Array<{ index: number; top: number }>, readingTop: number): number {
  let active = positions[0]?.index ?? -1;
  for (const position of positions) {
    if (position.top > readingTop) break;
    active = position.index;
  }
  return active;
}

/** 以视口中线判定正在阅读的轮次；到底时归属最新任务，过滤无效分页锚点。 */
export function readingChatTask(positions: Array<{ index: number; top: number }>, viewport: {
  top: number; height: number; atEnd: boolean; lastIndex: number;
}): number {
  const visible = positions.filter(position => Number.isSafeInteger(position.index) && position.index >= 0
    && Number.isFinite(position.top)).sort((left, right) => left.top - right.top || left.index - right.index);
  if (!visible.length) return -1;
  if (viewport.atEnd) return viewport.lastIndex;
  return activeChatTask(visible, viewport.top + viewport.height / 2);
}

/** 有界导航列表保留全部任务可达；搜索只筛选目录标题，不冒称完整正文搜索。 */
export function visibleChatTasks(tasks: ChatTaskAnchor[], query: string, page: number) {
  const term = query.trim().toLocaleLowerCase();
  const matches = term ? tasks.filter(task => `${task.ordinal} ${task.title}`.toLocaleLowerCase().includes(term)) : tasks;
  const pages = Math.max(1, Math.ceil(matches.length / CHAT_TASK_PAGE_SIZE));
  const current = Math.min(Math.max(0, page), pages - 1);
  return { items: matches.slice(current * CHAT_TASK_PAGE_SIZE, (current + 1) * CHAT_TASK_PAGE_SIZE),
    total: matches.length, pages, page: current };
}
