import type { Message, SessionMemory } from '../data/types';
import type { ChatMessage } from './chat';
import { isContextCheckpoint, validContextMessages } from './sessionContextReplay';
import { actionPromptText } from './actionPrompt';

/** 运行中换窗的交接摘要与后续工具一起落盘，下一轮不重新装回旧历史。 */
export function contextCheckpointIndex(messages: readonly Message[]): number {
  return messages.findLastIndex(message => ['text', 'agent', 'done'].includes(message.t)
    && validContextMessages(message.contextMessages) && message.contextMessages.some(isContextCheckpoint));
}

export function replayStart(messages: readonly Message[], memory?: SessionMemory): number {
  const count = memory?.coveredMessages;
  if (typeof memory?.text !== 'string' || !memory.text.trim() || count === undefined || !Number.isSafeInteger(count)
    || count <= 0 || count > messages.length || count === messages.length && !memory.windowReset) return 0;
  return memory.throughMessageId && memory.throughMessageId !== messages[count - 1].id ? 0 : count;
}

export function sessionReplayMemory(messages: readonly Message[], memory?: SessionMemory): SessionMemory | undefined {
  if (contextCheckpointIndex(messages) >= replayStart(messages, memory)) return;
  return memory?.coveredMessages === undefined || replayStart(messages, memory) > 0 ? memory : undefined;
}

export function sessionHistory(messages: readonly Message[], memory?: SessionMemory): ChatMessage[] {
  const start = replayStart(messages, memory);
  const checkpoint = contextCheckpointIndex(messages);
  if (checkpoint >= start) {
    const task = messages.slice(start, checkpoint).findLast(message => message.t === 'user');
    return [...(task ? messageHistory(task) : []), ...messages.slice(checkpoint).flatMap(messageHistory)];
  }
  return (start ? messages.slice(start) : messages).flatMap(messageHistory);
}

export function messageHistory(message: Message): ChatMessage[] {
  if (message.actionPrompt) return [{ role: 'assistant', content: actionPromptText(message.actionPrompt) }];
  if (['text', 'agent', 'done'].includes(message.t) && validContextMessages(message.contextMessages)) {
    const checkpoint = message.contextMessages.findLastIndex(isContextCheckpoint);
    return checkpoint >= 0 ? message.contextMessages.slice(checkpoint) : message.contextMessages;
  }
  if (!message.text?.trim()) return [];
  if (message.t === 'user') return [{ role: 'user', content: message.text }];
  if (message.t === 'text' || message.t === 'agent' || message.t === 'done') return [{ role: 'assistant', content: message.text }];
  return [];
}
