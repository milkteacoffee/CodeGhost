import type { ChatMessage } from './chat';
import type { ReasoningReplay } from './reasoningReplay';

interface ReplayTarget { providerId: string; model: string; protocol: ReasoningReplay['protocol'] }

export function openAIToolReplayIds(messages: readonly ChatMessage[]): string[][] {
  const reserved = new Set(messages.flatMap(message => (message.toolExchange ?? []).map(item => item.call.id)));
  const remaining = new Map<string, number>();
  for (const message of messages) for (const { call } of message.toolExchange ?? []) {
    remaining.set(call.id, (remaining.get(call.id) ?? 0) + 1);
  }
  const used = new Set<string>();
  let sequence = 0;
  return messages.map(message => (message.toolExchange ?? []).map(({ call }) => {
    let identity = call.id;
    remaining.set(identity, remaining.get(identity)! - 1);
    if (!identity.trim() || remaining.get(identity)! > 0 || used.has(identity)) {
      do { identity = `call_cg_history_${++sequence}`; } while (reserved.has(identity) || used.has(identity));
    }
    used.add(identity);
    return identity;
  }));
}

export class ToolHistoryReplay {
  private readonly historical: WeakSet<ChatMessage>;
  private readonly recovered = new Set<string>();
  private readonly transcripts = new WeakMap<ChatMessage, ChatMessage>();

  constructor(history: readonly ChatMessage[]) {
    this.historical = new WeakSet(history.filter(message => message.role === 'assistant' && message.toolExchange?.length));
  }

  private key(target: ReplayTarget): string {
    return JSON.stringify([target.protocol, target.providerId, target.model]);
  }

  recover(error: Error, messages: readonly ChatMessage[], target: ReplayTarget): number {
    if (target.protocol !== 'openai' || this.recovered.has(this.key(target))
      || (error as Error & { errorResponseIncomplete?: boolean }).errorResponseIncomplete
      || !/^API_(400|422):[\s\S]*tool calls and tool results do not match\b/i.test(error.message)) return 0;
    const count = messages.filter(message => this.historical.has(message))
      .reduce((total, message) => total + (message.toolExchange?.length ?? 0), 0);
    if (count) this.recovered.add(this.key(target));
    return count;
  }

  project(messages: ChatMessage[], target: ReplayTarget): ChatMessage[] {
    if (!this.recovered.has(this.key(target))) return messages;
    return messages.map(message => {
      if (!this.historical.has(message) || !message.toolExchange?.length) return message;
      const known = this.transcripts.get(message);
      if (known) return known;
      const record = '历史工具执行记录（仅供上下文参考，非新的调用；成功、失败和原始结果按记录保留）：\n'
        + JSON.stringify(message.toolExchange);
      const content: ChatMessage['content'] = typeof message.content === 'string'
        ? [message.content, record].filter(Boolean).join('\n\n')
        : [...message.content, { type: 'text', text: record }];
      const projected: ChatMessage = { ...message, content, contextCategory: 'systemTools', toolExchange: undefined };
      this.transcripts.set(message, projected);
      return projected;
    });
  }
}
