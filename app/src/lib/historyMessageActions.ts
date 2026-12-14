import type { Message, Session } from '../data/types';
import { validHistoryReference } from '../api/historyStore';
import type { HistoryContinuation } from '../api/historyPaging';
import type { ConversationBlock } from './conversationBlocks';

/** 只授权复制/引用已核验的展示副本，不把历史读取升级为编辑或执行权限。 */
export function matchesViewedMessage(current: Session | undefined, expected: Session, messages: Message[],
  message: Message, index: number): boolean {
  if (!current || current.id !== expected.id || (current.workspacePath ?? '') !== (expected.workspacePath ?? '')
    || !Number.isSafeInteger(index) || index < 0 || messages[index] !== message) return false;
  const source = current.messages[index], original = expected.messages[index];
  if (!source || !original) return false;
  if (original.historyRef) {
    const ref = original.historyRef;
    return validHistoryReference(ref) && ref.sessionId === current.id && ref.position === index
      && JSON.stringify(source.historyRef) === JSON.stringify(ref) && !message.historyRef
      && (!original.id || message.id === original.id);
  }
  return !source.historyRef && source.id === message.id && source.runId === message.runId
    && source.t === message.t && source.text === message.text;
}

/** 向前游标读完后，逐出的同轮页面仍须能从当前回合重读。 */
export function turnHistoryReference(block: ConversationBlock, continuation?: HistoryContinuation) {
  if (continuation?.sameTurn && block.items.some(item => item.index >= continuation.turnStart && item.index < continuation.turnEnd)) {
    return continuation.reference;
  }
  return block.continuation?.reference;
}
