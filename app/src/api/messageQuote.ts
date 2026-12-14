import type { Message, Session } from '../data/types';

export type MessageReference = NonNullable<Message['references']>[number];
export function messageReference(session: Session, index: number): MessageReference | undefined {
  const message = session.messages[index];
  if (!message?.id || message.historyRef || !message.text?.trim()) return;
  return { sessionId: session.id, messageId: message.id, runId: message.runId, block: 'text', text: message.text,
    role: message.t === 'user' ? 'user' : 'assistant' };
}
export function referenceIndex(session: Session, reference: MessageReference): number {
  if (reference.sessionId !== session.id) return -1;
  return session.messages.findIndex(message => message.id === reference.messageId
    && (!reference.runId || message.runId === reference.runId));
}
export function quoteSummary(text: string) { return text.replace(/<\/?[\w:|]+[^>]*>/g, '').replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180); }

/** 续做只显示来源摘要；原文已在会话中，不重复注入上下文。 */
export function continuationReference(session: Session, index: number): MessageReference | undefined {
  const reference = messageReference(session, index);
  return reference ? { ...reference, text: quoteSummary(reference.text), context: 'history' } : undefined;
}
