import type { Message, VerificationRecord } from '../data/types';
import type { TaskArtifact } from './artifacts';
import { normalizePreviewUrl } from './previewServer';
import { scriptRuntimeFor } from './scriptRuntime';
import { liveProcessState, readLiveProcess } from './processes';
import { taskInterruptionText, type TaskInterruption } from './taskOutcome';
import { workspacePathKey } from './workspacePreferences';
import { needsWorkspaceDelivery } from './taskDelivery';
import { VERIFICATION_CONTINUE_PROMPT, PREVIEW_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT,
  DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT, SUMMARY_CONTINUE_PROMPT } from './taskFollowupPrompts';

export function taskWorkspacesOverlap(first: string, second: string): boolean {
  const a = workspacePathKey(first).replace(/\/+$/, '');
  const b = workspacePathKey(second).replace(/\/+$/, '');
  return Boolean(a && b && (a === b || a.startsWith(b + '/') || b.startsWith(a + '/')));
}

/** 只允许最后一次用户请求的最终回复操作当前存档。旧消息和旧格式均不可借用新存档。 */
export function isLatestTaskResult(messages: readonly Message[], index: number): boolean {
  const message = messages[index];
  if (!message?.runId || !['text', 'agent'].includes(message.t)) return false;
  return !messages.slice(index + 1).some(item => ['user', 'text', 'agent', 'error', 'plan'].includes(item.t));
}

export function canUndoTask(input: {
  latest: boolean; archived: boolean; busy: boolean;
  messageRunId?: string; checkpointTaskRunId?: string; hasPaths: boolean;
}): boolean {
  return input.latest && !input.archived && !input.busy && input.hasPaths
    && Boolean(input.messageRunId && input.messageRunId === input.checkpointTaskRunId);
}

export { VERIFICATION_CONTINUE_PROMPT, PREVIEW_CONTINUE_PROMPT, VERIFICATION_CHECK_PROMPT,
  DELIVERY_CONTINUE_PROMPT, TASK_CONTINUE_PROMPT, SCRIPT_CONTINUE_PROMPT, SUMMARY_CONTINUE_PROMPT } from './taskFollowupPrompts';

export type TaskFollowupKind = 'verification' | 'verification-check' | 'web-preview' | 'script-run' | 'delivery' | 'task-resume';

export function taskFollowupPrompt(kind: TaskFollowupKind, interruption?: TaskInterruption): string {
  if (kind === 'script-run') return SCRIPT_CONTINUE_PROMPT;
  if (kind === 'task-resume') return interruption === 'summary-failed' ? SUMMARY_CONTINUE_PROMPT : TASK_CONTINUE_PROMPT;
  if (kind === 'delivery') return DELIVERY_CONTINUE_PROMPT;
  if (kind === 'verification') return VERIFICATION_CONTINUE_PROMPT;
  return kind === 'verification-check' ? VERIFICATION_CHECK_PROMPT : PREVIEW_CONTINUE_PROMPT;
}

export function taskNeedsDelivery(message: Pick<Message, 'delivery'>): boolean {
  return needsWorkspaceDelivery(message.delivery);
}

export function taskVerification(message: Message): VerificationRecord | undefined {
  if (message.verification) return message.verification;
  if (message.delivery?.required && message.delivery.changedPaths.length && !taskNeedsDelivery(message)) return { status: 'not-run' };
  return undefined;
}

interface TaskResultInput {
  messages: readonly Message[]; index: number; workspacePath: string;
  archived: boolean; busy: boolean;
}

interface TaskFollowupInput extends TaskResultInput {
  draft: string; attachments: number; references: number;
  editing: boolean; configuring: boolean; queued: boolean;
}

export function taskContinueReason(input: TaskResultInput): string | undefined {
  const message = input.messages[input.index];
  if (!isLatestTaskResult(input.messages, input.index)) return '只能从最新一轮的结果继续处理。';
  if (input.archived) return '已归档对话只供查看。';
  if (input.busy) return '请等待当前任务和排队任务结束。';
  if (!message.taskWorkspacePath || !input.workspacePath
    || workspacePathKey(message.taskWorkspacePath) !== workspacePathKey(input.workspacePath)) return '请先切回这轮任务的项目文件夹。';
  return undefined;
}

export function taskFollowupReason(input: TaskFollowupInput, kind: TaskFollowupKind): string | undefined {
  const message = input.messages[input.index];
  if (kind === 'task-resume' && !taskInterruptionText(message?.taskInterruption)) return '这条记录没有可继续的执行中断记录。';
  if (kind === 'delivery' && (!message || !taskNeedsDelivery(message))) return '这条记录没有待补交的项目文件。';
  if (kind === 'verification' && message?.verification?.status !== 'failed') return '这条记录没有未通过的项目检查。';
  if (kind === 'verification-check' && (!message || taskVerification(message)?.status !== 'not-run')) return '这条记录没有待检查的项目成果。';
  if (kind === 'web-preview') {
    const preview = taskPreview(input.messages, input.index);
    if (!taskWebArtifact(message?.artifacts ?? []) && !preview?.stopped && !preview?.unavailable) return '这条记录没有可运行的网页文件。';
    if (preview?.url) return '本轮已有本机预览地址，请先打开成果。';
  }
  if (kind === 'script-run') {
    if (!taskScriptArtifact(message?.artifacts ?? [])) return '这条记录没有可准备运行的 Python 或 Node.js 脚本。';
    if (taskPreviewUrl(input.messages, input.index)) return '本轮已有本机预览地址，请先打开成果。';
  }
  const reason = taskContinueReason({ ...input, busy: input.busy || input.queued });
  if (reason) return reason;
  if (input.editing || input.configuring) return '请先完成或取消当前编辑、模型配置。';
  if (input.draft.trim() || input.attachments || input.references) return '请先发送或清空输入框中的内容、附件和引用。';
  return undefined;
}

export function verificationContinuationReason(input: TaskFollowupInput): string | undefined {
  return taskFollowupReason(input, 'verification');
}

export interface TaskPreview {
  url?: string;
  stopped?: boolean;
  unavailable?: boolean;
  process?: { handle: string; workspace: string };
}

export function taskPreviewAvailability(preview: TaskPreview, workspace?: string): TaskPreview {
  if (preview.stopped) return { stopped: true };
  if (!preview.url) return preview.unavailable ? { unavailable: true } : {};
  const url = normalizePreviewUrl(preview.url);
  if (!url || new URL(url).username || new URL(url).password) return {};
  const process = preview.process;
  if (!workspace || !process?.handle || process.workspace !== workspace) return { unavailable: true };
  const state = liveProcessState(process.handle, process.workspace);
  if (state === 'exited') return { stopped: true };
  return state === 'running' ? { url, process } : { unavailable: true };
}

/** 地址只从本轮活动证据提取；退出或无法核验的最新生命周期不会回退到更早地址。 */
export function taskPreview(messages: readonly Message[], index: number): TaskPreview | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const message = messages[i];
    if (['user', 'text', 'agent', 'error'].includes(message.t)) break;
    if (!message.activity) continue;
    for (const entry of [...message.activity.entries].reverse()) {
      if (entry.status !== 'completed' || !entry.previewUrl) continue;
      const normalized = normalizePreviewUrl(entry.previewUrl);
      if (!normalized || new URL(normalized).username || new URL(normalized).password) continue;
      const process = entry.processHandle && message.activity.workspacePath
        ? { handle: entry.processHandle, workspace: message.activity.workspacePath } : undefined;
      return taskPreviewAvailability({ url: normalized, process }, messages[index]?.taskWorkspacePath);
    }
  }
  return undefined;
}

export function taskPreviewUrl(messages: readonly Message[], index: number): string | undefined {
  return taskPreview(messages, index)?.url;
}

export async function checkTaskPreview(process: NonNullable<TaskPreview['process']>): Promise<'running' | 'exited' | 'unknown'> {
  try {
    const { snapshot } = await readLiveProcess(process.handle, process.workspace);
    return snapshot.running ? 'running' : 'exited';
  } catch { return 'unknown'; }
}

function taskFiles(artifacts: readonly TaskArtifact[]): TaskArtifact[] {
  return artifacts.filter(item => item.kind === 'change' && item.status === 'ok' && item.path
    && !/^(删除|新建目录|创建目录)/.test(item.detail ?? ''));
}

export function taskWebArtifact(artifacts: readonly TaskArtifact[]): TaskArtifact | undefined {
  const files = taskFiles(artifacts);
  return files.find(item => item.preview === 'html')
    ?? files.find(item => /\.(jsx|tsx|vue|svelte)$/i.test(item.path!));
}

export function primaryTaskArtifact(artifacts: readonly TaskArtifact[]): TaskArtifact | undefined {
  const files = taskFiles(artifacts);
  return taskWebArtifact(files)
    ?? files.find(item => /\.(java|kt|kts|cs|c|h|cpp|cc|hpp|js|mjs|cjs|ts|mts|cts|py|pyw|go|rs|php|rb|swift|dart|scala|sql|css|scss|less)$/i.test(item.path!))
    ?? files.find(item => /\.(bat|cmd|ps1|sh)$/i.test(item.path!))
    ?? files.find(item => item.preview && item.preview !== 'none');
}

export function taskScriptArtifact(artifacts: readonly TaskArtifact[]): TaskArtifact | undefined {
  const primary = primaryTaskArtifact(artifacts);
  return primary?.path && scriptRuntimeFor(primary.path) ? primary : undefined;
}

export function scriptRunHint(path: string): string | undefined {
  if (/\.(bat|cmd)$/i.test(path)) return '在项目文件夹找到这个文件，确认内容后双击运行。';
  if (/\.pyw?$/i.test(path)) return '完整便携包随附 Python（一个免费工具），无需另外安装。打开看看会检查可用环境；运行脚本和项目依赖仍需由任务流程确认。';
  if (/\.(js|mjs|cjs)$/i.test(path)) return '完整便携包随附 Node.js（一个免费工具），无需另外安装。打开看看会检查可用环境；运行脚本和项目依赖仍需由任务流程确认。';
  if (/\.(ps1|sh)$/i.test(path)) return '这个文件需要相应的命令行环境。请在下方说“帮我运行这个脚本”，由现有任务流程确认运行方式。';
  return undefined;
}
