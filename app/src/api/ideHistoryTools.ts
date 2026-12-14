import type { Message } from '../data/types';
import { redactCredentialText } from './credentialRedaction';
import { restoreCommandEvidence } from './commandEvidence';

export interface IdeHistoryTool { id: string; name: string; preview: string; summary: string; success?: boolean;
  kind?: 'tool' | 'subagent'; taskStatus?: import('./agentActivity').ActivityEntry['status'];
  subAgentWrites?: boolean;
  startedAt?: number; finishedAt?: number; commandEvidence?: import('./commandEvidence').CommandEvidence }
const clean = (value: unknown, limit = 700) => typeof value === 'string'
  ? redactCredentialText(value).replace(/\p{Cc}/gu, ' ').slice(0, limit) : '';

/** 过程保持结构化；兼容旧工具行和PC活动记录，不把工具输出伪装为模型结论。 */
export function projectIdeHistoryTools(message: Message, sourceIndex: number): IdeHistoryTool[] {
  if (message.t === 'activity' && Array.isArray(message.activity?.entries)) {
    return message.activity.entries.filter(entry => entry.kind === 'tool' || entry.kind === 'subagent').slice(-24).map(entry => ({
      id: `history:${sourceIndex}:${entry.id}`, name: clean(entry.tool || entry.label, 120),
      kind:entry.kind as 'tool' | 'subagent', taskStatus:entry.kind === 'subagent' ? entry.status : undefined,
      subAgentWrites:entry.subAgentWrites,
      preview: clean(entry.file), summary: clean(entry.summary, 400),
      startedAt: entry.timingKnown === false ? undefined : entry.startedAt, finishedAt: entry.finishedAt,
      commandEvidence: entry.commandEvidence ? restoreCommandEvidence({ ...entry.commandEvidence, stdout:undefined, stderr:undefined }) : undefined,
      success: entry.status === 'completed' ? true : ['failed', 'blocked'].includes(entry.status) ? false : undefined,
    }));
  }
  if (message.t !== 'tools' || !Array.isArray(message.rows)) return [];
  return message.rows.slice(-24).map((row, index) => {
    const label = clean(row?.text, 240);
    const outcome = /^(.*?)[：:]\s*(成功|失败)$/.exec(label);
    return { id: `history:${sourceIndex}:${index}`, name: outcome?.[1] || label || '工具记录',
      preview: clean(row?.path), summary: outcome?.[2] || '',
      success: outcome ? outcome[2] === '成功' : undefined };
  });
}
