import { cleanActivityText, cleanActivityMarkdown, MAX_ACTIVITY_ENTRIES, type ActivityEntry, type ActivityPhase, type RunActivity } from './agentActivity';
import { restoreCommandEvidence } from './commandEvidence';
import { GENERATION_ACTIVITY_TOOLS, restoreGenerationEvidence } from './generation/evidence';
import { BATCH_FILE_TOOLS, restoreBatchFileEvidence } from './batchFileEvidence';
import { restoreCommandFileEvidence } from './commandFileEvidence';
import { restoreSubAgentActions } from './subAgentProgress';
import { redactCredentialText } from './credentialRedaction';
import { restoreRequestCosts } from './requestCosts';
import { restoreLongDevelopment } from './longDevelopment';

const PHASES: ActivityPhase[] = ['idle', 'thinking', 'reading', 'coding', 'running', 'verifying', 'responding', 'waiting', 'stopping', 'done', 'attention', 'error', 'stopped'];
const STATUSES: ActivityEntry['status'][] = ['pending', 'running', 'completed', 'failed', 'blocked', 'interrupted'];
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1_000_000, Math.floor(value))) : 0;
const timestamp = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8.64e15 ? value : undefined;
const text = (value: unknown, limit = 240) => typeof value === 'string' ? cleanActivityText(value, limit) : '';

/** 结构化迁移/重启只恢复记录；运行态一律收束，不重放命令，不推测退出时间。 */
export function restoreActivity(value: unknown): RunActivity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const startedAt = timestamp(raw.startedAt);
  const updatedAt = timestamp(raw.updatedAt);
  if (startedAt === undefined || updatedAt === undefined || updatedAt < startedAt || !Array.isArray(raw.entries)) return undefined;
  const interrupted = raw.ended !== true || raw.interrupted === true;
  const entries = raw.entries.slice(-MAX_ACTIVITY_ENTRIES).flatMap((item, index): ActivityEntry[] => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (!PHASES.includes(row.phase as ActivityPhase) || !STATUSES.includes(row.status as ActivityEntry['status'])) return [];
    const start = timestamp(row.startedAt);
    if (start === undefined || start < startedAt || start > updatedAt) return [];
    const end = timestamp(row.finishedAt);
    const wasRunning = row.status === 'running' || row.status === 'pending';
    return [{ id: index + 1, kind: row.kind === 'tool' || row.kind === 'hook' || row.kind === 'subagent' || row.kind === 'commentary' ? row.kind : 'phase', phase: row.phase as ActivityPhase,
      taskKey: row.kind === 'subagent' ? text(row.taskKey, 240) || undefined : undefined,
      requestCosts: row.kind === 'subagent' ? restoreRequestCosts(row.requestCosts) : undefined,
      subAgentActions: row.kind === 'subagent' ? restoreSubAgentActions(row.subAgentActions)
        .map(action => action.status === 'running' ? { ...action, status: 'interrupted' as const } : action) : undefined,
      subAgentOmittedActions: row.kind === 'subagent' ? count(row.subAgentOmittedActions) : undefined,
      subAgentWrites: row.kind === 'subagent' ? row.subAgentWrites === true : undefined,
      subAgentModel: row.kind === 'subagent' ? redactCredentialText(text(row.subAgentModel, 160)) || undefined : undefined,
      label: text(row.label), file: text(row.file) || undefined, tool: text(row.tool, 64) || undefined,
      changed: !wasRunning && row.kind === 'tool' && ['write_file', 'write_binary_file', 'replace_text'].includes(String(row.tool)) && (typeof row.changed === 'boolean' || row.changed === 'unknown') ? row.changed : undefined,
      commandEvidence: row.kind === 'tool' && row.tool === 'exec_command' ? restoreCommandEvidence(row.commandEvidence) : undefined,
      commandFiles: !wasRunning && row.kind === 'tool' && row.tool === 'exec_command' ? restoreCommandFileEvidence(row.commandFiles) : undefined,
      generation: row.kind === 'tool' && GENERATION_ACTIVITY_TOOLS.has(String(row.tool)) ? restoreGenerationEvidence(row.generation) : undefined,
      batchFiles: !wasRunning && row.kind === 'tool' && BATCH_FILE_TOOLS.has(String(row.tool)) ? restoreBatchFileEvidence(row.batchFiles) : undefined,
      status: wasRunning ? 'interrupted' : row.status as ActivityEntry['status'], startedAt: start,
      finishedAt: !wasRunning && end !== undefined && end >= start && end <= updatedAt ? end : undefined,
      exitCode: typeof row.exitCode === 'number' && Number.isFinite(row.exitCode) ? Math.trunc(row.exitCode) : undefined,
      // 刻意不恢复 previewUrl：它与 processHandle 一样只对本次生命周期的真实进程有效，
      // 重启后那个开发服务器已经不在，留着会给出一个打不开的预览入口。
      thinking: row.kind === 'commentary' && typeof row.thinking === 'string'
        ? cleanActivityMarkdown(redactCredentialText(row.thinking), 48_000) || undefined : undefined,
      summary: wasRunning ? '未收到最终结果；请核对工作区，退出时间未知' : row.kind === 'commentary' && typeof row.summary === 'string'
        ? cleanActivityMarkdown(row.summary) || undefined : text(row.summary) || undefined }];
  });
  const finishedAt = timestamp(raw.finishedAt);
  return { runId: count(raw.runId), workspacePath: text(raw.workspacePath, 1024), ended: true, interrupted,
    phase: interrupted ? 'stopped' : PHASES.includes(raw.phase as ActivityPhase) ? raw.phase as ActivityPhase : 'attention',
    detail: interrupted ? '上次运行已中断，以下为最后收到的记录' : text(raw.detail), file: text(raw.file) || undefined,
    startedAt, updatedAt, finishedAt: !interrupted && finishedAt !== undefined && finishedAt >= startedAt ? finishedAt : undefined,
    entries, omittedEntries: count(raw.omittedEntries) + Math.max(0, raw.entries.length - MAX_ACTIVITY_ENTRIES),
    completedTools: count(raw.completedTools), failedTools: count(raw.failedTools), blockedTools: count(raw.blockedTools),
    longDevelopment: restoreLongDevelopment(raw.longDevelopment) };
}
