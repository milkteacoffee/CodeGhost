import type { Message } from '../data/types';

export interface IndexedMessage { message: Message; index: number }

/** 消息内容分类：思考摘要、过程（工具/活动）、结论（文本回复） */
export type MessageContentKind = 'thinking' | 'process' | 'conclusion';

export interface ConversationBlock {
  kind: 'user' | 'assistant' | 'history';
  key: number;
  items: IndexedMessage[];
  /** 同轮未加载来源的单个入口，由展示层放在原 assistant 内，不另造回复。 */
  continuation?: { reference: NonNullable<Message['historyRef']>; turnStart: number; turnEnd: number; sameTurn: true };
}

/** 半开区间，保留原始消息位置；分页目录本身不构成新的执行轮次。 */
export interface ConversationTurnRange {
  start: number;
  end: number;
  complete: boolean;
}

/** 判断消息的内容分类，用于同轮内部区分展示 */
export function classifyMessageContent(message: Message): MessageContentKind {
  if (message.t === 'thinking') return 'thinking';
  if (['activity', 'tools', 'plan', 'steps'].includes(message.t)) return 'process';
  return 'conclusion';
}

function boundaryState() {
  let assistant = false, hasActivity = false, endedActivity = false, concluded = false;
  const reset = () => { assistant = false; hasActivity = false; endedActivity = false; concluded = false; };
  return {
    reset,
    next(message: Message, index: number, messages: Message[]) {
      const startsNextRun = messages[index + 1]?.t === 'activity' || (index === messages.length - 1 && endedActivity);
      const steering = message.t === 'user' && hasActivity && !concluded && !startsNextRun;
      const user = message.t === 'user' && !steering;
      const startsAssistant = !user && (!assistant || message.t === 'activity');
      const startsTurn = user || message.t === 'activity' && assistant;
      if (user || startsAssistant) reset();
      if (!user) {
        assistant = true;
        hasActivity ||= message.t === 'activity';
        if (message.t === 'activity') endedActivity = message.activity?.ended === true;
        concluded ||= ['text', 'done', 'error', 'agent'].includes(message.t);
      }
      return { user, startsAssistant, startsTurn };
    },
  };
}

/** 与展示共用 steering 边界；不按用户消息数猜轮次，不恢复模型上下文。 */
export function conversationTurnRanges(messages: Message[]): ConversationTurnRange[] {
  const ranges: ConversationTurnRange[] = [];
  const state = boundaryState();
  messages.forEach((message, index) => {
    const boundary = state.next(message, index, messages);
    let range = ranges.at(-1);
    if (!range || boundary.startsTurn) {
      range = { start: index, end: index + 1, complete: false };
      ranges.push(range);
    } else range.end = index + 1;
  });
  for (const range of ranges) {
    const items = messages.slice(range.start, range.end);
    range.complete = !items.some(message => message.historyRef || message.activity?.ended === false)
      && items.some(message => ['text', 'agent', 'done', 'error'].includes(message.t) || message.activity?.ended === true);
  }
  return ranges;
}

export function latestConversationTurnRange(messages: Message[]): ConversationTurnRange | undefined {
  return conversationTurnRanges(messages).at(-1);
}

/** 仅组织展示，不修改保存格式/消息索引；运行中补充要求留在原轮次的原位置。 */
export function conversationBlocks(messages: Message[]): ConversationBlock[] {
  const blocks: ConversationBlock[] = [];
  const state = boundaryState();
  const ranges = conversationTurnRanges(messages);
  const sameTurn = new Map<number, ConversationTurnRange>();
  for (const range of ranges) {
    if (!['user', 'activity'].includes(messages[range.start].t) || !messages.slice(range.start, range.end).some(message => !message.historyRef && message.t !== 'user')) continue;
    const first = messages[range.start].historyRef;
    for (let index = range.start; index < range.end; index++) {
      const ref = messages[index].historyRef;
      if (ref && ref.position === index && (!first || ref.sessionId === first.sessionId)) sameTurn.set(index, range);
    }
  }
  const continuations = new Map<number, NonNullable<ConversationBlock['continuation']>>();
  let current: ConversationBlock | undefined;
  messages.forEach((message, index) => {
    if (message.historyRef && sameTurn.has(index)) {
      const range = sameTurn.get(index)!;
      continuations.set(range.start, { reference: message.historyRef, turnStart: range.start, turnEnd: range.end, sameTurn: true });
      // 边界照常推进，但缺正文的目录不进入消息DOM，也不重置正在展示的assistant。
      const boundary = state.next(message, index, messages);
      if (boundary.user || message.t === 'activity') current = undefined;
      return;
    }
    if (message.historyRef) {
      const previous = blocks.at(-1);
      if (previous?.kind !== 'history'
        || previous.items[0].message.historyRef?.sessionId !== message.historyRef.sessionId) {
        blocks.push({ kind: 'history', key: index, items: [{ message, index }] });
      } else if (previous.items[0].message.historyRef?.page !== message.historyRef.page) {
        // 连续未加载目录只展示紧邻正文的最近一页；其他页仍可经目录定位。
        previous.items[0] = { message, index };
      }
      current = undefined;
      state.reset();
      return;
    }
    const boundary = state.next(message, index, messages);
    if (boundary.user) {
      blocks.push({ kind: 'user', key: index, items: [{ message, index }] });
      current = undefined;
      return;
    }
    if (boundary.startsAssistant || !current) {
      current = { kind: 'assistant', key: index, items: [] };
      blocks.push(current);
    }
    current.items.push({ message, index });
  });
  for (const continuation of continuations.values()) {
    const block = blocks.find(block => block.kind === 'assistant' && block.items.some(item => item.index >= continuation.turnStart && item.index < continuation.turnEnd));
    if (block) block.continuation = continuation;
  }
  return blocks;
}
