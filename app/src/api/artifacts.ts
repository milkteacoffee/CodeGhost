// ══════════════════════════════════════════════════
// CodeGhost · 任务成果
//
// 把「这一轮到底做成了什么」从已有的运行数据里投影出来：
// 改动了哪些文件、跑了哪些命令、独立验证的结论是什么。
//
// 设计上刻意不新增存储：成果是会话状态（活动、验证及同任务交付记录）的**纯投影**，
// 不另存一份副本，也就不会出现「成果和真实记录对不上」的漂移。
// ══════════════════════════════════════════════════
import type { ActivityEntry, RunActivity } from './agentActivity';
import type { Message, VerificationRecord } from '../data/types';
import type { ContinuationState } from './continuationState';
import type { WorkspaceDelivery } from './taskDelivery';
import { normalizeWorkspacePath } from './runScheduler';
import { classifyPreview, isGeneratedVideoPreviewEligible, type PreviewKind } from './artifactPreview';
import type { GeneratedArtifact } from './generation/types';
import { BATCH_FILE_TOOLS, restoreBatchFileEvidence } from './batchFileEvidence';
import { restoreCommandFileEvidence } from './commandFileEvidence';

export type ArtifactKind = 'change' | 'directory' | 'deletion' | 'attempt' | 'command' | 'verification';
export type ArtifactStatus = 'ok' | 'failed' | 'pending';

export interface TaskArtifact {
  id: string;
  kind: ArtifactKind;
  title: string;
  path?: string;
  detail?: string;
  status: ArtifactStatus;
  /** 可内嵌预览时给出类型；`none` 与缺省都不展示预览入口。 */
  preview?: PreviewKind;
  generated?: GeneratedArtifact;
}

/** 单组最多展示的条数，超出如实计入 `omitted`，不静默丢弃。 */
export const MAX_ARTIFACTS_PER_GROUP = 24;

const CHANGE_TOOLS: Record<string, string> = {
  generate_image: '生成图片',
  generate_audio: '生成音频',
  generate_video: '生成视频',
  generate_asset_batch: '素材清单',
  write_file: '写入',
  write_binary_file: '写入二进制',
  replace_text: '替换',
  batch_replace: '批量替换',
  rename_symbol: '重命名符号',
  delete_file: '删除',
  create_dir: '新建目录',
};

const GROUP_LABELS: Record<ArtifactKind, string> = {
  change: '文件变更',
  directory: '新建目录',
  deletion: '删除文件',
  attempt: '需要检查',
  command: '执行的命令',
  verification: '独立验证',
};

export interface ArtifactSource {
  activity?: RunActivity;
  verification?: VerificationRecord;
  delivery?: WorkspaceDelivery;
  continuation?: {
    state?: ContinuationState;
    remainingEdits?: ContinuationState['edits'];
    messages: readonly Message[];
    sessionId: string;
    workspacePath: string;
  };
}

function statusOf(entry: ActivityEntry): ArtifactStatus {
  if (entry.status === 'completed') return 'ok';
  if (entry.status === 'failed' || entry.status === 'blocked') return 'failed';
  return 'pending';
}

function statusText(status: ArtifactStatus): string {
  return status === 'ok' ? '成功' : status === 'failed' ? '失败' : '未完成';
}

function normalizeArtifactPath(path: string): string {
  const slashed = path.replace(/\\/g, '/');
  const normalized = slashed.replace(/\/+/g, '/').replace(/^(\.\/)+/, '').replace(/\/$/, '');
  const windowsPath = /^[a-z]:\//i.test(normalized) || slashed.startsWith('//');
  const windowsHost = typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);
  return windowsPath || windowsHost ? normalized.toLowerCase() : normalized;
}

function isDirectoryOperation(tool: string): boolean {
  return tool === 'create_dir';
}

/**
 * 归集成果。
 *
 * 只读运行及同任务交付记录，不改动任何状态；同一路径的多次操作合并为一条，
 * 显示最后一次操作类型与总次数，避免「改了 5 次」在界面上占 5 行。
 */
export function collectTaskArtifacts(source: ArtifactSource): TaskArtifact[] {
  const artifacts: TaskArtifact[] = [];
  const entries = source.activity?.entries ?? [];
  const outputs = new Map<string, { path: string; tool: string; count: number; generated?: GeneratedArtifact; detail?: string }>();
  const directories = new Map<string, { path: string; count: number }>();
  const attempts = new Map<string, TaskArtifact>();
  let commandFilesUncertain = false;

  const recordAttempt = (id: string, title: string, detail: string, status: ArtifactStatus = 'failed') => {
    attempts.set(id, { id, kind: 'attempt', title, path: title, detail, status });
  };
  const clearResolvedAttempts = (key: string) => {
    for (const [id, attempt] of attempts) {
      if (attempt.status !== 'ok' && attempt.path && normalizeArtifactPath(attempt.path) === key) attempts.delete(id);
    }
  };
  const recordOutput = (path: string, tool: string, generated?: GeneratedArtifact, detail?: string, preserveAttempts = false) => {
    const key = normalizeArtifactPath(path);
    const current = outputs.get(key);
    directories.delete(key);
    if (!preserveAttempts) clearResolvedAttempts(key);
    attempts.delete(`deletion:${key}`);
    outputs.set(key, { path: current?.path ?? path, tool, count: (current?.count ?? 0) + 1,
      generated: tool === 'exec_command' ? generated : generated ?? current?.generated, detail: detail ?? current?.detail });
  };
  const recordDirectory = (path: string) => {
    const key = normalizeArtifactPath(path);
    const current = directories.get(key);
    outputs.delete(key);
    clearResolvedAttempts(key);
    attempts.delete(`deletion:${key}`);
    directories.set(key, { path: current?.path ?? path, count: (current?.count ?? 0) + 1 });
  };

  for (const entry of entries) {
    if (entry.kind === 'tool' && entry.tool === 'exec_command' && entry.commandFiles) {
      const report = ['completed', 'failed', 'interrupted'].includes(entry.status) ? restoreCommandFileEvidence(entry.commandFiles) : undefined;
      if (report) {
        const omitted = report.total - report.paths.length;
        if (!report.complete || omitted > 0) {
          commandFilesUncertain = true;
          for (const output of outputs.values()) if (!report.paths.includes(output.path)) {
            recordAttempt(`attempt:command:unknown:${normalizeArtifactPath(output.path)}:${entry.id}`, output.path, '命令变更记录不完整，请重新核对当前文件', 'pending');
          }
          outputs.clear();
          directories.clear();
          artifacts.push({ id: `attempt:command:scan:${entry.id}`, kind: 'attempt', title: '命令文件变更', status: 'pending',
            detail: [!report.complete ? `工作区文件检测未完成${report.reason ? `：${report.reason}` : '，旧记录未保留具体原因'}；不代表命令或文件检查失败` : undefined,
              omitted > 0 ? `另有 ${omitted} 项变更未列出，请核对工作区` : undefined].filter(Boolean).join('；') });
        }
        const observed = new Map(report.entries?.map(item => [item.path, item.kind]));
        for (const path of report.paths) {
          const kind = observed.get(path);
          const key = normalizeArtifactPath(path);
          if (report.complete && kind === 'file') {
            recordOutput(path, entry.tool, undefined, entry.status === 'completed' && entry.exitCode === 0
              ? '命令后检测到文件变更 · 尚须项目验证' : '命令未成功结束 · 保留已检测文件', true);
          } else {
            outputs.delete(key);
            directories.delete(key);
            attempts.delete(`deletion:${key}`);
            if (report.complete && kind === 'removed') {
              attempts.set(`deletion:${key}`, { id: `deletion:${key}`, kind: 'deletion', title: path, path,
                detail: '命令后检测为已删除', status: 'ok' });
            } else recordAttempt(`attempt:command:${key}:${entry.id}`, path, kind === 'other'
              ? '当前不是可打开的普通文件，请核对工作区' : '文件状态未确认，请核对工作区', 'pending');
          }
        }
      } else {
        commandFilesUncertain = true;
        for (const [key, output] of outputs) recordAttempt(`attempt:command:invalid:${key}:${entry.id}`, output.path, '命令变更记录无效，请重新核对当前文件', 'pending');
        outputs.clear();
        directories.clear();
        artifacts.push({ id: `attempt:command:scan:${entry.id}`, kind: 'attempt', title: '命令文件变更',
          detail: '命令变更记录未确认，请核对工作区', status: 'pending' });
      }
    }
    if (entry.kind === 'tool' && entry.tool && BATCH_FILE_TOOLS.has(entry.tool)) {
      const batch = ['completed', 'failed'].includes(entry.status) ? restoreBatchFileEvidence(entry.batchFiles) : undefined;
      if (batch?.status === 'committed') {
        for (const path of batch.changed) recordOutput(path, entry.tool);
      } else if (batch?.status === 'recovery_required') {
        for (const path of new Set([...batch.changed, ...batch.reverted, ...batch.conflicts])) {
          const key = normalizeArtifactPath(path);
          outputs.delete(key);
          directories.delete(key);
          attempts.delete(`deletion:${key}`);
          recordAttempt(`attempt:batch:${key}:${entry.id}`, path, '批次恢复未完成，请核对当前文件');
        }
      }
      if (statusOf(entry) !== 'ok' || (batch && batch.status !== 'committed')) {
        artifacts.push({ id: `attempt:batch:${entry.id}`, kind: 'attempt', title: CHANGE_TOOLS[entry.tool],
          detail: batch?.status === 'committed' ? '文件已提交，但工具执行异常仍需处理'
            : batch?.status === 'rolled_back' ? '本次批量修改已回退，未作为新成果'
            : batch?.status === 'recovery_required' ? '批次恢复未完成，请在批次恢复中处理冲突'
            : '批量修改未确认完成，请查看执行记录', status: statusOf(entry) === 'ok' ? 'failed' : statusOf(entry) });
      }
      continue;
    }
    if (entry.generation) {
      for (const artifact of entry.generation.succeeded) recordOutput(artifact.path, 'generate_asset', artifact, '已生成 · 尚须项目验证');
      for (const failure of entry.generation.failed) {
        recordAttempt(`attempt:generation:${normalizeArtifactPath(failure.path)}`, failure.path,
          `${failure.error} · ${failure.charged === 'possible' ? '可能计费' : '未发送付费请求'}`);
      }
      if (entry.generation.manifestPath) recordOutput(entry.generation.manifestPath, 'generate_asset_batch', undefined,
        `素材清单${entry.generation.failed.length ? ' · 部分素材失败' : ''}${entry.generation.omitted ? ` · ${entry.generation.omitted} 条无效或超限记录未展示` : ''}`);
      continue;
    }
    if (entry.kind !== 'tool' || !entry.tool || !entry.file) continue;
    const operation = CHANGE_TOOLS[entry.tool];
    if (!operation) continue;
    const key = normalizeArtifactPath(entry.file);
    const status = statusOf(entry);
    if (status !== 'ok') {
      attempts.delete(`deletion:${key}`);
      recordAttempt(`attempt:${entry.tool}:${key}:${entry.id}`, entry.file, `${operation} · ${statusText(status)}`, status);
      continue;
    }
    if (entry.changed === false) continue;
    if (entry.changed === 'unknown') {
      recordAttempt(`attempt:unconfirmed:${key}:${entry.id}`, entry.file, '写入已执行，尚未确认内容变化', 'pending');
      continue;
    }
    if (isDirectoryOperation(entry.tool)) recordDirectory(entry.file);
    else if (entry.tool !== 'delete_file') recordOutput(entry.file, entry.tool);
    else {
      outputs.delete(key);
      directories.delete(key);
      clearResolvedAttempts(key);
      attempts.set(`deletion:${key}`, { id: `deletion:${key}`, kind: 'deletion', title: entry.file, path: entry.file, detail: '已删除', status: 'ok' });
    }
  }

  for (const { path, tool, count, generated, detail } of outputs.values()) {
    const classified = classifyPreview(path);
    const kind: PreviewKind = isGeneratedVideoPreviewEligible(path, generated) ? 'video' : classified.kind;
    const label = detail ?? CHANGE_TOOLS[tool] ?? '已生成';
    artifacts.push({
      id: `change:${normalizeArtifactPath(path)}`,
      kind: 'change',
      title: path,
      path,
      detail: count > 1 ? `${label} · ${count} 次` : label,
      status: 'ok',
      generated,
      ...(kind === 'none' ? {} : { preview: kind }),
    });
  }
  for (const { path, count } of directories.values()) {
    artifacts.push({ id: `directory:${normalizeArtifactPath(path)}`, kind: 'directory', title: path, path,
      detail: count > 1 ? `创建目录 · ${count} 次` : '创建目录', status: 'ok' });
  }
  artifacts.push(...attempts.values());

  // ── 执行的命令：保留最终状态，历史失败次数单独标注 ───────────
  const commands = new Map<string, { command: string; status: ArtifactStatus; exitCode?: number;
    count: number; failures: number; recovered: boolean }>();
  for (const entry of entries) {
    const evidence = entry.commandEvidence;
    if (!evidence) continue;
    const status = statusOf(entry);
    const identity = evidence.identity || JSON.stringify([evidence.command, evidence.cwd]);
    const current = commands.get(identity);
    commands.set(identity, { command: evidence.command, status: evidence.recovered ? 'ok' : status,
      recovered: evidence.recovered === true || current?.recovered === true,
      exitCode: entry.exitCode, count: (current?.count ?? 0) + 1,
      failures: (current?.failures ?? 0) + (status === 'failed' ? 1 : 0) });
  }
  for (const [identity, record] of commands) {
    artifacts.push({
      id: `command:${identity}`,
      kind: 'command',
      title: record.command,
      detail: [
        record.exitCode === undefined ? undefined : `最终退出码 ${record.exitCode}`,
        record.count > 1 ? `执行 ${record.count} 次` : undefined,
        record.failures > 0 ? `历史失败 ${record.failures} 次` : undefined,
        record.recovered ? '已恢复' : undefined,
      ].filter(Boolean).join(' · ') || statusText(record.status),
      status: record.status,
    });
  }

  // ── 独立验证 ──────────────────────────────────────
  const checks = source.verification?.checks?.length ? source.verification.checks : source.verification ? [source.verification] : [];
  for (const [index, check] of checks.entries()) {
    artifacts.push({
      id: `verification:${index}:${check.command ?? check.cmd ?? ''}`,
      kind: 'verification',
      title: check.command ?? check.cmd ?? '未记录命令',
      detail: [
        check.status === 'passed' ? '通过' : check.status === 'failed' ? '未通过' : '待复查',
        check.exitCode === undefined ? undefined : `退出码 ${check.exitCode ?? '未知'}`,
        check.testFailureCount ? `${check.testFailureCount} 个失败测试` : undefined,
        check.diagnosticCount ? `${check.diagnosticCount} 个诊断` : undefined,
        (check.attempts ?? 0) > 1 ? `${check.attempts} 次尝试` : undefined,
      ].filter(Boolean).join(' · '),
      status: check.status === 'passed' ? 'ok' : check.status === 'failed' ? 'failed' : 'pending',
    });
  }

  return [...(commandFilesUncertain ? [] : continuedFileArtifacts(source, artifacts)), ...compactScanNotices(artifacts)];
}

/** 交付摘要合并重复扫描提示，逐条命令回执仍保留在执行记录中。 */
function compactScanNotices(artifacts: TaskArtifact[]): TaskArtifact[] {
  const scans = new Map<string, { artifact: TaskArtifact; count: number }>();
  const result = artifacts.filter(artifact => {
    if (!artifact.id.startsWith('attempt:command:scan:')) return true;
    const key = artifact.detail ?? '';
    const previous = scans.get(key);
    if (previous) { previous.count++; return false; }
    scans.set(key, { artifact, count: 1 });
    return true;
  });
  for (const { artifact, count } of scans.values()) {
    if (count > 1) artifact.detail += `；共 ${count} 次，逐条原因见执行记录`;
  }
  return result;
}

function continuedFileArtifacts(source: ArtifactSource, current: readonly TaskArtifact[]): TaskArtifact[] {
  const context = source.continuation;
  const state = context?.state;
  if (!context || state?.version !== 1 || !state.taskId || state.sessionId !== context.sessionId
    || !context.workspacePath || normalizeWorkspacePath(state.workspace) !== normalizeWorkspacePath(context.workspacePath)) return [];
  const workspace = normalizeWorkspacePath(context.workspacePath);
  if (source.activity && (source.activity.omittedEntries > 0 || normalizeWorkspacePath(source.activity.workspacePath) !== workspace)) return [];
  const windows = /^[a-z]:|^\/\//i.test(workspace);
  const pathKey = (path: string) => windows ? normalizeArtifactPath(path).toLowerCase() : normalizeArtifactPath(path);
  const before = new Set((state.delivery?.changedPaths ?? []).map(pathKey));
  const pending = new Set((source.delivery?.changedPaths ?? []).map(pathKey).filter(path => before.has(path)));
  for (const artifact of current) if (artifact.path) pending.delete(pathKey(artifact.path));
  for (const [, edit] of context.remainingEdits ?? state.edits) pending.delete(pathKey(edit.path));
  const message = context.messages.findLast(item => ['text', 'agent'].includes(item.t));
  if (!message?.runId || !message.taskWorkspacePath || normalizeWorkspacePath(message.taskWorkspacePath) !== workspace) return [];
  const recorded = new Set((message.delivery?.changedPaths ?? []).map(pathKey));
  for (const artifact of message.artifacts ?? []) {
    if (artifact.path && (artifact.kind !== 'change' || artifact.status !== 'ok')) pending.delete(pathKey(artifact.path));
  }
  const carried: TaskArtifact[] = [];
  for (const artifact of message.artifacts ?? []) {
    if (!artifact.path) continue;
    const key = pathKey(artifact.path);
    if (!pending.has(key)) continue;
    pending.delete(key);
    if (!recorded.has(key) || artifact.kind !== 'change' || artifact.status !== 'ok'
      || /^(删除|新建目录|创建目录)/.test(artifact.detail ?? '')) continue;
    carried.push({ ...structuredClone(artifact), detail: '沿用原任务成果 · 本轮未重新写入' });
  }
  return carried;
}

export interface ArtifactGroup {
  kind: ArtifactKind;
  label: string;
  items: TaskArtifact[];
  /** 因上限未展示的条数。 */
  omitted: number;
}

export function groupTaskArtifacts(artifacts: readonly TaskArtifact[]): ArtifactGroup[] {
  return (Object.keys(GROUP_LABELS) as ArtifactKind[]).map(kind => {
    const all = artifacts.filter(artifact => artifact.kind === kind);
    return { kind, label: GROUP_LABELS[kind], items: all.slice(0, MAX_ARTIFACTS_PER_GROUP), omitted: Math.max(0, all.length - MAX_ARTIFACTS_PER_GROUP) };
  }).filter(group => group.items.length > 0);
}

/** 一行摘要，用于折叠态的概览。 */
export function summarizeArtifacts(artifacts: readonly TaskArtifact[]): string {
  const count = (kind: ArtifactKind, status?: ArtifactStatus) =>
    artifacts.filter(artifact => artifact.kind === kind && (!status || artifact.status === status)).length;
  const parts = [
    count('change') ? `${count('change')} 个文件` : '',
    count('directory') ? `${count('directory')} 个目录` : '',
    count('attempt') ? `${count('attempt')} 项需检查` : '',
    count('deletion') ? `${count('deletion')} 个已删除` : '',
    count('command') ? `${count('command')} 条命令（历史）` : '',
    count('verification') ? `${count('verification')} 项验证` : '',
    count('verification', 'failed') ? `${count('verification', 'failed')} 项未通过` : '',
    count('verification', 'pending') ? `${count('verification', 'pending')} 项待复查` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : '本轮没有产生可归集的成果';
}
