import type { SessionMemory } from '../data/types';
import { formatTokenCount } from '../lib/displayUnits';

export function SessionMemoryNotice({ memory }: { memory?: SessionMemory }) {
  if (!memory) { return null; }
  const status = !memory.text && memory.failedAtTurn !== undefined
    ? '整理未完成，原始历史已保留。'
    : memory.degraded
      ? '当前使用本地摘录，模型未完成整理。'
      : '模型整理已返回，仍可能遗漏或误述细节，不等于验证通过。';
  return <>
    <p>{memory.text && `最近整理发生在第 ${memory.turnAt} 轮；累计整理 ${memory.foldedMessages ?? 0} 条消息。`}{status}</p>
    {memory.text && <p>{memory.coveredMessages
      ? memory.windowReset ? '已用交接记忆开启新窗口，较早原文不再自动回放；本地聊天记录完整保留，精确细节需按需核对。'
        : '本次整理只缩短发送给模型的上下文，不删除聊天记录。需要精确细节时，可引用原消息。'
      : '这是旧版保存的摘要；如果旧版已移除原文，新版无法从摘要还原。'}</p>}
    {memory.beforeTokens !== undefined && memory.inputBudget !== undefined && <p>
      触发时预计输入 {formatTokenCount(memory.beforeTokens)} Token，可用输入预算 {formatTokenCount(memory.inputBudget)} Token（已预留回复空间）。
    </p>}
  </>;
}
