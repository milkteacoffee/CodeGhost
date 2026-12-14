// 多轮会话与上下文裁剪回归：旧消息不可挤掉最新任务，也不可把调用方 system 指令带进来。
import { buildContextWindow, estimateConversationTokens, prepareContextWindow } from '../api/agent';
import type { ChatMessage } from '../api/chat';
import { estimateMessageTokens, summarizeConversation } from '../api/agentContextWindow';
import { excerptRecord } from '../api/compactionSampling';

interface Check { name: string; pass: boolean; detail?: string; }
const checks: Check[] = [];

function check(name: string, pass: boolean, detail?: string) {
  checks.push({ name, pass, detail });
}

function message(role: ChatMessage['role'], content: string): ChatMessage {
  return { role, content };
}

function run() {
  const edgeEvidence = `PREFIX_EVIDENCE_${'x'.repeat(80)}_TAIL_EVIDENCE`;
  check('预算正好容纳省略标记时摘录仍有界', excerptRecord(edgeEvidence, '…[中间内容省略]…'.length).length <= '…[中间内容省略]…'.length);
  check('尾部预算为零时不会泄漏完整记录', excerptRecord(edgeEvidence, '…[中间内容省略]…'.length + 1).length === '…[中间内容省略]…'.length + 1);
  check('摘录预算大于标记时同时保留首尾', excerptRecord(edgeEvidence, 40).startsWith('PREFIX_') && excerptRecord(edgeEvidence, 40).endsWith('_TAIL_EVIDENCE'));
  const dropped = Array.from({ length: 100 }, (_, index) => message('user', `MARK${index + 1} 消息${index + 1}`));
  const sampled = summarizeConversation(dropped, 1200);
  check('机械摘要保留首条和末条', String(sampled.content).includes('MARK1 ') && String(sampled.content).includes('MARK100 '));
  check('采样明确声明总量与未知边界', /原始 100 条.*已均匀采样.*不能视为不存在/.test(String(sampled.content)));
  check('机械摘要包含角色开销后仍不超预算', estimateMessageTokens(sampled) <= 1200);
  check('少量消息不声明采样', !String(summarizeConversation(dropped.slice(0, 3), 1200).content).includes('已均匀采样'));
  for (const budget of [64, 128, 300, 1200]) {
    check(`摘要预算 ${budget} 严格有界`, estimateMessageTokens(summarizeConversation(dropped, budget)) <= budget);
  }
  const toolSummary = summarizeConversation([{ role: 'assistant', content: '完成读取', toolExchange: [{
    call: { id: 'read', name: 'read_file', arguments: { path: 'src/auth.ts' } }, content: 'TOKEN_TOOL_PATH', isError: false,
  }] }], 1200);
  check('摘要保留工具配对线索', String(toolSummary.content).includes('read_file: TOKEN_TOOL_PATH'));
  const messages: ChatMessage[] = [
    message('system', '遵守工作区和审批规则。'),
    message('user', '最早的任务。'.repeat(300)),
    message('assistant', '最早的答复。'.repeat(300)),
    message('user', '近期任务一'),
    message('assistant', '近期答复一'),
    message('user', '近期任务二'),
    message('user', '请基于上面的改动继续补测试。'),
  ];
  const prepared = prepareContextWindow(messages, 1_000);
  const windowed = prepared.messages;
  const roles = windowed.map((item) => item.role).join(',');
  const contents = windowed.map((item) => item.content).join('\n');

  check('系统提示始终保留', windowed[0]?.role === 'system');
  check('最新用户任务始终保留', windowed.at(-1)?.content === '请基于上面的改动继续补测试。');
  check('按时间从旧到新保留摘要与完整近期消息', roles === 'system,user,user,assistant,user,user', roles);
  check('超出窗口时会触发自动压缩事件', (prepared.compaction?.droppedMessages ?? 0) > 0);
  check('超出窗口时保留带边界的安全摘要', contents.includes('<conversation_summary>'));
  check('摘要不会原样塞回整段旧历史', !contents.includes('最早的任务。'.repeat(300)));

  const oversizedLatest = buildContextWindow([
    message('system', '规则'),
    message('user', 'x'.repeat(8_000)),
  ], 1_000);
  check('不会截断超长的最新用户输入', oversizedLatest.at(-1)?.content.length === 8_000);
  check('估算值包含角色开销', estimateConversationTokens(oversizedLatest) > 2_000);

  const exchanges: ChatMessage[] = [message('system', '规则'), message('user', '保持最早的原文证据'),
    ...Array.from({ length: 24 }, (_, index) => ({ role: 'assistant' as const, content: `读取第${index}项`,
      toolExchange: [{ call: { id: `source-${index}`, name: 'read_file', arguments: { path: `source${index}.txt` } },
        content: `SOURCE_${index}\n${'合成原始资料。'.repeat(200)}`, isError: false }] })), message('user', '继续核对')];
  const exchangeWindow = prepareContextWindow(exchanges, 3000, new Set([exchanges[1]]));
  check('移除孤立assistant时全部进入摘要源，不静默丢失工具交换', exchanges.every(entry =>
    exchangeWindow.messages.includes(entry) || exchangeWindow.dropped?.includes(entry)));
  check('裁剪后原消息仅归属保留或摘要源之一', !exchangeWindow.dropped?.some(entry => exchangeWindow.messages.includes(entry)));
  const failed = checks.filter((item) => !item.pass);
  for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  if (failed.length) process.exit(1);
}

run();
