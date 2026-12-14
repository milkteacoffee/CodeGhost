import type { ChatMessage } from './chat';
const MAX_CHECKPOINT_CHARS = 6000;

/** 只识别宿主结构标记和有界摘要，不从普通对话中的标签推断换窗。 */
export function isContextCheckpoint(value: unknown): value is ChatMessage & { content: string; contextCheckpoint: true } {
  const message = value as ChatMessage | undefined;
  return !!message && message.role === 'user' && message.contextCheckpoint === true
    && typeof message.content === 'string' && message.content.length <= MAX_CHECKPOINT_CHARS
    && message.content.startsWith('<conversation_summary>\n') && message.content.endsWith('\n</conversation_summary>')
    && !message.toolExchange?.length && !message.reasoningReplay;
}

export function validContextMessages(value: unknown): value is ChatMessage[] {
  return Array.isArray(value) && value.length > 0 && value.every(message => message && typeof message === 'object'
    && (message.role === 'assistant' || message.role === 'user' && message.contextCategory === 'systemTools' || isContextCheckpoint(message))
    && (message.contextCheckpoint === undefined || isContextCheckpoint(message))
    && typeof message.content === 'string'
    && (message.toolExchange === undefined || Array.isArray(message.toolExchange) && message.toolExchange.every((exchange: any) =>
      exchange && typeof exchange.content === 'string' && typeof exchange.isError === 'boolean'
      && exchange.call && typeof exchange.call.id === 'string' && typeof exchange.call.name === 'string'
      && exchange.call.arguments && typeof exchange.call.arguments === 'object')));
}

export function captureTurnContext(messages: readonly ChatMessage[], initial: ReadonlySet<ChatMessage>,
  text: string, lastAssistant?: ChatMessage, archived: readonly ChatMessage[] = []): ChatMessage[] | undefined {
  const retained = [...archived, ...messages.filter(message => !initial.has(message)
    && (message.role === 'assistant' || message.role === 'user' && message.contextCategory === 'systemTools' || isContextCheckpoint(message)))];
  if (text.trim() && retained.at(-1)?.content !== text) {
    retained.push({ role: 'assistant', content: text,
      reasoningReplay: lastAssistant?.toolExchange?.length ? undefined : lastAssistant?.reasoningReplay });
  }
  return retained.length ? structuredClone(retained) : undefined;
}
