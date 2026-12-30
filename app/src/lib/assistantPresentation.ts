import { splitThinkingContent, thinkingDisplayText } from './thinkingContent';

/** 只合并展示副本；相同或流式前缀摘要只保留较完整的一份，不改存储原文。 */
export function mergeAssistantThinking(values: readonly string[], live = false): string {
  const summaries: string[] = [];
  for (const raw of values) {
    const value = thinkingDisplayText(raw, live);
    if (!value || summaries.some(item => item.includes(value))) continue;
    const index = summaries.findIndex(item => value.includes(item));
    if (index < 0) summaries.push(value); else summaries[index] = value;
  }
  return summaries.join('\n\n');
}

/** 历史与导出仍保存累计摘要。只移除已经在时间线显示过的完整轮次，避免误删新段落的相同开头。 */
export function remainingAssistantThinking(values: readonly string[], entries: readonly { thinking?: string }[] = []) {
  let result = mergeAssistantThinking(values);
  for (const entry of entries) {
    if (!result) break;
    if (!entry.thinking) continue;
    const full = '\n\n' + result + '\n\n';
    const round = '\n\n' + entry.thinking + '\n\n';
    if (full.includes(round)) result = full.replace(round, '\n\n').trim();
  }
  return result;
}

/** 供应商字段和正文包装统一归入过程，代码块内的think示例仍属于正文。 */
export function assistantPresentation(text: string, thinking = '', live = false) {
  const content = splitThinkingContent(text, live);
  return { thinking: mergeAssistantThinking([thinking, ...content.segments.filter(item => item.kind === 'thinking').map(item => item.text)], live),
    body: content.segments.filter(item => item.kind === 'text').map(item => item.text).join('\n\n'), pending: content.pending };
}

/** 工具执行或等待期间的暂存文字属于过程；最终和中断正文仍完整展示。 */
export function assistantReplyInProcess(live: boolean, phase?: string): boolean {
  return live && ['starting', 'thinking', 'tool', 'approval'].includes(phase ?? 'starting');
}
