import type { Turn } from './protocol';

/** 采用整轮端到端耗时；不把均值冒充模型首字延迟或瞬时生成速度。 */
export function turnMetrics(turn: Turn): string {
  const duration = turn.durationMs;
  const valid = (value: number | undefined) => Number.isFinite(value) && value! >= 0;
  const labels: string[] = [];
  if (valid(duration)) labels.push((duration! / 1000).toFixed(1) + 's');
  if (turn.usage) {
    const { inputTokens, outputTokens, estimated } = turn.usage;
    const prefix = estimated ? '≈' : '';
    if (valid(inputTokens)) labels.push(prefix + inputTokens!.toLocaleString() + ' 输入');
    if (valid(outputTokens)) labels.push(prefix + outputTokens!.toLocaleString() + ' 输出');
    if (valid(outputTokens) && duration! > 0) labels.push(prefix + (outputTokens! / duration! * 1000).toFixed(1) + ' tok/s');
  }
  return labels.join(' · ');
}
export function messageAnchor(turn: Turn) { return 'ide-message-' + (turn.sourceIndex ?? 'live-' + turn.id); }
export function quoteMessage(turn: Turn, assistant: boolean) {
  const content = (assistant ? turn.reply : turn.text).slice(0, 1200).trim();
  const role = '引用' + (assistant ? ' CodeGhost' : '你');
  const source = turn.sourceIndex === undefined ? role : `[${role}](#${messageAnchor(turn)})`;
  return `${source}\n${content.split('\n').map(line => '> ' + line).join('\n')}\n\n`;
}
