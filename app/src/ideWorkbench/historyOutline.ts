import type { Message } from '../data/types';
import { chatTaskOutline } from '../lib/chatTaskOutline';
import type { Turn } from './protocol';

/** 目录只投影已加载消息；共用PC的状态与标题算法，不读取其他会话或发送任务。 */
export function ideHistoryOutline(turns: Turn[], running: boolean) {
  return turns.filter(turn => turn.text || turn.attachments.length).map((turn, index, items) => {
    const messages: Message[] = [{ t: 'user', text: turn.text || `附件：${turn.attachments[0].name}` }];
    if (turn.reply) messages.push({ t: 'text', text: turn.reply });
    const status = running && index === items.length - 1 ? 'run' : turn.phase === 'error' ? 'err' : 'done';
    const task = chatTaskOutline({ messages, status })[0];
    return { ...task, index: turn.id, ordinal: index + 1 };
  });
}
