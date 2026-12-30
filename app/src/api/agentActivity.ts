import type { SubAgentTask } from './subAgents';
import { webHost } from './webContext';
import { liveProcessHandle } from './processes';
import { captureCommandEvidence, restoreCommandEvidence, type CommandEvidence } from './commandEvidence';
import { updatePreviewOutput, type PreviewOutputState } from './previewServer';
import { describeBatchProgress, type BatchProgress } from './refactor';
import { GENERATION_ACTIVITY_TOOLS, restoreGenerationEvidence, type GenerationEvidence } from './generation/evidence';
import { BATCH_FILE_TOOLS, restoreBatchFileEvidence, type BatchFileEvidence } from './batchFileEvidence';
import { restoreCommandFileEvidence, type CommandFileEvidence } from './commandFileEvidence';
import { codePrecisionSummary } from './codePrecision';
import { createCommandFailureGuard } from './progressGuard';
import { commandNoMatches, commandSucceeded } from './commandOutcome';
import { inspectVerificationResult } from './commandVerificationEvidence';
import { restoreSubAgentActions, subAgentModelLabel, type SubAgentAction } from './subAgentProgress';
import { subAgentFailureSummary } from './subAgentFailure';
import { SUB_AGENT_STAGE_LABELS } from './subAgentRecovery';
import type { LongDevelopmentProgress } from './longDevelopment';
import { redactCredentialText } from './credentialRedaction';

export type ActivityPhase = 'idle' | 'thinking' | 'reading' | 'coding' | 'running' | 'verifying' | 'responding' | 'waiting' | 'stopping' | 'done' | 'attention' | 'error' | 'stopped';

export interface ActivityUpdate {
  phase: ActivityPhase;
  detail: string;
  file?: string;
  completedTools?: number;
  longDevelopment?: LongDevelopmentProgress;
}

export interface RunActivity extends ActivityUpdate {
  /** 旧记录或外部事件缺少计时证据时，仅隐藏耗时，不伪造开始时间。 */
  timingKnown?: boolean;
  runId: number;
  workspacePath: string;
  ended: boolean;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** 恢复中断记录时只能知道最后收到事件的时间，不能推断退出时刻。 */
  interrupted?: boolean;
  entries: ActivityEntry[];
  omittedEntries: number;
  failedTools: number;
  blockedTools: number;
}

export interface ActivityEntry {
  timingKnown?: boolean;
  requestCosts?: import('./requestCosts').RequestCosts;
  batchFiles?: BatchFileEvidence;
  generation?: GenerationEvidence;
  commandEvidence?: CommandEvidence;
  commandFiles?: CommandFileEvidence;
  id: number;
  kind: 'phase' | 'tool' | 'hook' | 'subagent' | 'commentary';
  /** 批次+任务身份，不保存子任务提示词或完整模型回复。 */
  taskKey?: string;
  subAgentActions?: SubAgentAction[];
  subAgentOmittedActions?: number;
  subAgentWrites?: boolean;
  subAgentModel?: string;
  /** 临时句柄；持久化恢复时丢弃，不能用原生编号恢复控制权。 */
  processHandle?: string;
  phase: ActivityPhase;
  label: string;
  file?: string;
  tool?: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'interrupted';
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
  summary?: string;
  /** 仅用于模型进展，保留当次请求提供的可见摘要。 */
  thinking?: string;
  changed?: boolean | 'unknown';
  /**
   * 启动后台进程时从输出里识别出的本机预览地址。
   * 只记录本机回环地址；局域网地址不会写进来（见 previewServer.ts 的说明）。
   */
  previewUrl?: string;
}

type ActivityTool = { name: string; arguments: Record<string, unknown> };
type ActivityResult = { success: boolean; changed?: boolean; result?: unknown; error?: string };

export interface RunActivityHandle {
  modelOutput: (text: string, thinking?: string) => void;
  batchProgress: (progress: BatchProgress) => void;
  publish: (update: ActivityUpdate) => void;
  failover: (detail: string) => void;
  toolStarted: (tool: ActivityTool, verification?: boolean) => void;
  toolFinished: (tool: ActivityTool, result: ActivityResult) => void;
  hookFinished: (name: string, success: boolean, exitCode?: number | null, cancelled?: boolean) => void;
  subAgentUpdated: (batchId: string, task: Readonly<SubAgentTask>) => void;
  finish: (phase: 'done' | 'attention' | 'error' | 'stopped', detail: string) => void;
}

const MAX_FINISHED_ACTIVITIES = 64;
export const MAX_ACTIVITY_ENTRIES = 160;
export const cleanActivityText = (value: string, limit = 240, markdown = false) => value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu,
  character => markdown && (character === '\n' || character === '\r' || character === '\t') ? character : '').slice(0, limit);
/** 模型进展是Markdown正文，保留换行/缩进；其他控制符仍清理。 */
export const cleanActivityMarkdown = (value: string, limit = 6200) => cleanActivityText(value, limit, true);

export function createActivityStore(clock: () => number = Date.now, processHandleFor: (processId: string) => string | undefined = liveProcessHandle) {
  const records = new Map<string, RunActivity>();
  const listeners = new Set<() => void>();
  let sequence = 0;
  const notify = () => listeners.forEach(listener => listener());
  const begin = (key: string, workspacePath: string, onUpdate?: (activity: RunActivity) => void): RunActivityHandle => {
    const finished = [...records].filter(([, record]) => record.ended);
    finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_ACTIVITIES + 1)).forEach(([oldKey]) => records.delete(oldKey));
    const runId = ++sequence;
    let entrySequence = 1;
    const tools = new WeakMap<ActivityTool, number>();
    const commandFailures = createCommandFailureGuard([], workspacePath, true);
    const processes = new Map<string, { entryId: number; workspacePath: string; handle: string; pid: number; output: PreviewOutputState }>();
    const startedAt = clock();
    const initial: RunActivity = { runId, workspacePath, phase: 'thinking', detail: '正在准备本次任务', ended: false, completedTools: 0,
      startedAt, updatedAt: startedAt, entries: [{ id: entrySequence, kind: 'phase', phase: 'thinking', label: '正在准备本次任务', status: 'running', startedAt }],
      omittedEntries: 0, failedTools: 0, blockedTools: 0 };
    records.set(key, initial);
    onUpdate?.(initial);
    notify();
    const current = (allowStopping = false) => {
      const value = records.get(key);
      return value?.runId === runId && !value.ended && (allowStopping || value.phase !== 'stopping') ? value : undefined;
    };
    const commit = (next: RunActivity) => {
      let entries = next.entries;
      let omitted = 0;
      while (entries.length > MAX_ACTIVITY_ENTRIES) {
        const completedIndex = entries.findIndex(entry => entry.status === 'completed');
        const index = completedIndex >= 0 ? completedIndex : entries.findIndex(entry => entry.status !== 'running' && entry.status !== 'pending');
        if (index < 0) break;
        entries = entries.filter((_, position) => position !== index);
        omitted++;
      }
      const snapshot = { ...next, entries, omittedEntries: next.omittedEntries + omitted };
      records.set(key, snapshot);
      onUpdate?.(snapshot);
      notify();
    };
    const closePhases = (entries: ActivityEntry[], time: number, interrupted = false): ActivityEntry[] => entries.map(entry =>
      entry.status === 'running' && entry.kind === 'phase' ? { ...entry, status: interrupted ? 'interrupted' : 'completed', finishedAt: time } : entry);
    const apply = (update: ActivityUpdate, ended: boolean) => {
      const previous = current(ended);
      if (!previous) return;
      const next = { ...previous, ...update, detail: cleanActivityText(update.detail), file: update.file ? cleanActivityText(update.file) : undefined, ended };
      if (previous.phase === next.phase && previous.detail === next.detail && previous.file === next.file
        && previous.completedTools === next.completedTools && previous.longDevelopment === next.longDevelopment && previous.ended === ended) return;
      const time = Math.max(previous.updatedAt, clock());
      const last = previous.entries.at(-1);
      const samePhase = !ended && last?.kind === 'phase' && last.status === 'running' && last.phase === next.phase;
      let entries = samePhase
        ? previous.entries.map(entry => entry.id === last.id ? { ...entry, label: next.detail, file: next.file } : entry)
        : [...closePhases(previous.entries, time, ended && (next.phase === 'error' || next.phase === 'stopped')),
          { id: ++entrySequence, kind: 'phase' as const, phase: next.phase, label: next.detail, file: next.file,
            status: ended ? 'completed' as const : 'running' as const, startedAt: time, finishedAt: ended ? time : undefined }];
      if (ended) entries = entries.map(entry => entry.status === 'running' || entry.status === 'pending' ? { ...entry, status: 'interrupted', finishedAt: time, summary: '未收到执行结果，请检查工作区' } : entry);
      commit({ ...next, entries, updatedAt: time, finishedAt: ended ? time : undefined });
    };
    return {
      modelOutput: (text, thinking = '') => {
        const previous = current();
        const content = cleanActivityMarkdown(text, text.length).trim();
        const thought = cleanActivityMarkdown(redactCredentialText(thinking), 48_000).trim();
        if (!previous || (!content && !thought)) return;
        const time = Math.max(previous.updatedAt, clock());
        const summary = content.length > 6000 ? content.slice(0, 6000) + '\n（原 ' + content.length + ' 字符，保留前 6000 字符）' : content;
        commit({ ...previous, updatedAt: time, entries: [...closePhases(previous.entries, time), {
          id: ++entrySequence, kind: 'commentary', phase: 'responding', label: '模型进展', summary: summary || undefined,
          thinking: thought || undefined,
          status: 'completed', startedAt: time, finishedAt: time,
        }] });
      },
      batchProgress: progress => apply({ phase: 'coding', detail: describeBatchProgress(progress), file: progress.path }, false),
      publish: update => apply(update, false),
      failover: detail => {
        const previous = current();
        if (!previous) { return; }
        const time = Math.max(previous.updatedAt, clock());
        const label = cleanActivityText(detail);
        commit({ ...previous, phase: 'thinking', detail: label, updatedAt: time,
          entries: [...closePhases(previous.entries, time), {
            id: ++entrySequence, kind: 'phase', phase: 'thinking', label,
            status: 'completed', startedAt: time, finishedAt: time,
          }],
        });
      },
      toolStarted: (tool, verification = false) => {
        const previous = current();
        if (!previous) return;
        const update = toolActivity(tool, verification);
        const time = Math.max(previous.updatedAt, clock());
        const id = ++entrySequence;
        tools.set(tool, id);
        commit({ ...previous, ...update, file: update.file, updatedAt: time, entries: [...closePhases(previous.entries, time),
          { id, kind: 'tool', phase: update.phase, label: activityToolLabel(tool), file: update.file, tool: cleanActivityText(tool.name, 64), status: 'running', startedAt: time,
            commandEvidence: tool.name === 'exec_command' ? captureCommandEvidence({ ...tool.arguments,
              verification: verification || tool.arguments.verification === true }, workspacePath) : undefined }] });
      },
      toolFinished: (tool, result) => {
        // 停止请求之后仍可记录实际返回的结果，但不能重新启动动画或阶段。
        const previous = current(true);
        if (!previous) return;
        const id = tools.get(tool);
        const active = previous.entries.find(entry => entry.id === id);
        if (id !== undefined && (!active || active.status !== 'running')) return;
        const time = Math.max(previous.updatedAt, clock());
        const raw = result.result && typeof result.result === 'object' ? result.result as Record<string, unknown> : {};
        const exitCode = tool.name === 'exec_command' && typeof raw.exit_code === 'number' && Number.isFinite(raw.exit_code) ? raw.exit_code : undefined;
        const cancelled = tool.name === 'exec_command' && raw.cancelled === true;
        const observedTool = active?.commandEvidence?.verification
          ? { ...tool, arguments: { ...tool.arguments, verification: true } } : tool;
        const toolResult = result;
        const batchFiles = active && BATCH_FILE_TOOLS.has(tool.name) && tool.arguments.dry_run !== true ? restoreBatchFileEvidence(raw) : undefined;
        const success = !cancelled && result.success && (!batchFiles || batchFiles.status === 'committed')
          && (tool.name !== 'exec_command' || commandSucceeded(observedTool, toolResult)
            || raw.success !== false && (exitCode === undefined || exitCode === 0));
        const status = cancelled ? 'interrupted' : success ? 'completed' : active ? 'failed' : 'blocked';
        const internal = !active && success;
        const fileEdit = ['write_file', 'write_binary_file', 'replace_text'].includes(tool.name);
        const changed = fileEdit ? typeof result.changed === 'boolean' ? result.changed : 'unknown' : undefined;
        const summary = raw.status === 'rolled_back' ? `已回退 ${Array.isArray(raw.reverted) ? raw.reverted.length : 0} 个文件的改动`
          : raw.status === 'recovery_required' ? '批次未完整回退，保留现场；请在批次恢复中处理冲突'
          : cancelled ? '命令已停止，停止前的输出和修改已保留'
          : status === 'blocked' ? '未进入工具执行；请查看审批或任务说明'
          : commandNoMatches(observedTool, raw) ? '搜索完成，未找到匹配项（退出码 1）'
          : tool.name === 'read_files' && Number.isInteger(raw.requested) && Number.isInteger(raw.succeeded) && Number.isInteger(raw.failed)
            ? `批量读取 ${raw.succeeded}/${raw.requested} 个文件，${raw.failed} 个失败；每文件的错误与续读位置已返回模型`
          : status === 'failed' && tool.name === 'read_file' && result.error?.includes('READ_FILE_IS_DIRECTORY')
            ? '目标是目录而不是文件；请先浏览目录，再批量读取其中的文件'
          : status === 'failed' ? '操作失败，请查看验证证据或任务回复' : internal ? '模型报告已记录，不代表独立验证'
          : fileEdit && changed !== true ? changed === false ? '文件内容未变化' : '写入已执行，尚未确认内容变化' : codePrecisionSummary(tool.name, result.result);
        const update = toolActivity(tool);
        const entry: ActivityEntry = { ...(active || { id: ++entrySequence, kind: internal ? 'phase' : 'tool', phase: update.phase,
          label: activityToolLabel(tool), file: update.file, tool: cleanActivityText(tool.name, 64), startedAt: time }), status, finishedAt: time, exitCode, summary, batchFiles, changed };
        if (success && tool.name === 'action_prompt' && raw.type === 'action_prompt_decision') {
          entry.label = '模型自主决策';
          entry.summary = typeof raw.label === 'string' ? '自动选择了推荐方案' : '模型将结合任务继续判断';
        }
        let entries = previous.entries;
        if (active) {
          const pendingBefore = commandFailures.snapshot();
          const verificationPending = observedTool.arguments.verification === true
            && inspectVerificationResult(toolResult).check?.status !== 'passed';
          commandFailures.observe(observedTool, verificationPending ? { ...toolResult, success: false } : toolResult);
          const pendingAfter = new Set(commandFailures.snapshot().map(([identity]) => identity));
          const recovered = new Set(pendingBefore.map(([identity]) => identity).filter(identity => !pendingAfter.has(identity)));
          if (recovered.size) entries = entries.map(row => row.commandEvidence?.identity && recovered.has(row.commandEvidence.identity)
            ? { ...row, commandEvidence: { ...row.commandEvidence, recovered: true } } : row);
        }
        if (active && success && previous.phase !== 'stopping' && raw.running === true && tool.name === 'start_process' && typeof raw.id === 'string') {
          entry.processHandle = processHandleFor(raw.id);
          if (entry.processHandle && typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 0) {
            const initialOutput = updatePreviewOutput({ stdoutTail: '', stderrTail: '' }, raw);
            processes.set(raw.id, { entryId: id!, workspacePath: previous.workspacePath, handle: entry.processHandle, pid: raw.pid, output: initialOutput.state });
            if (processes.size > 32) processes.delete(processes.keys().next().value!);
            if (initialOutput.detection.url) entry.previewUrl = initialOutput.detection.url;
          }
        }
        if (active && GENERATION_ACTIVITY_TOOLS.has(tool.name)) entry.generation = restoreGenerationEvidence(raw);
        // Only a process started in this run can contribute to its preview URL.
        if (active && success && ['process_status', 'stop_process'].includes(tool.name)
          && typeof tool.arguments.process_id === 'string' && raw.id === tool.arguments.process_id) {
          const process = processes.get(tool.arguments.process_id);
          if (process && process.workspacePath === previous.workspacePath && raw.pid === process.pid) {
            if (raw.running === false) {
              entries = entries.map(row => row.id === process.entryId ? { ...row, previewUrl: undefined } : row);
              processes.delete(tool.arguments.process_id);
            } else if (raw.running === true && previous.phase !== 'stopping' && tool.name === 'process_status') {
              const updated = updatePreviewOutput(process.output, raw);
              process.output = updated.state;
              if (updated.detection.url) {
                const origin = entries.find(row => row.id === process.entryId);
                if (origin && origin.processHandle && origin.status === 'completed') {
                  const previewUrl = updated.detection.url;
                  entries = entries.map(row => row.id === origin.id ? { ...row, previewUrl } : row);
                }
              }
            }
          }
        }
        if (active && tool.name === 'exec_command' && raw.workspace_changes !== undefined) entry.commandFiles =
          restoreCommandFileEvidence(raw.workspace_changes) ?? { paths: [], total: 0, complete: false };
        if (active?.commandEvidence) entry.commandEvidence = restoreCommandEvidence({ ...active.commandEvidence, stdout: raw.stdout, stderr: raw.stderr, sandboxed: raw.sandboxed,
          truncated: active.commandEvidence.truncated || raw.truncated === true || raw.output_truncated === true });
        commit({ ...previous, updatedAt: time, completedTools: (previous.completedTools || 0) + (active ? 1 : 0),
          failedTools: previous.failedTools + (status === 'failed' ? 1 : 0), blockedTools: previous.blockedTools + (status === 'blocked' ? 1 : 0),
          entries: active ? entries.map(row => row.id === id ? entry : row) : [...entries, entry] });
      },
      subAgentUpdated: (batchId, task) => {
        const previous = current(true);
        if (!previous) return;
        const taskKey = JSON.stringify([batchId, task.id]);
        const existing = previous.entries.find(entry => entry.kind === 'subagent' && entry.taskKey === taskKey);
        if (existing && !['pending', 'running'].includes(existing.status)) return;
        if (existing?.status === 'running' && task.status === 'pending') return;
        const time = Math.max(previous.updatedAt, clock());
        const status: ActivityEntry['status'] = task.status === 'cancelled' ? 'interrupted'
          : task.status === 'conflict' ? 'failed' : task.status;
        const active = status === 'pending' || status === 'running';
        const label = `子 Agent · ${cleanActivityText(task.title, 96)}`;
        // 仅记录可信状态与分类原因；原始错误/模型正文可能带凭据，不复制到时间线。
        const summary = task.status === 'conflict' ? '隔离候选与父工作区冲突，未覆盖；依赖任务已阻断'
          : status === 'completed' ? task.paths?.length ? '隔离 patch 已回带，主 Agent 仍需整体验证' : '只读结果已回收，主 Agent 仍需核查，不代表代码验收通过'
          : status === 'failed' ? subAgentFailureSummary(task)
          : status === 'blocked' ? '依赖任务未成功完成，未启动本项'
          : status === 'interrupted' ? '子任务已停止，不会自动恢复执行'
          : status === 'pending' ? '等待调度或依赖完成' : task.stage ? SUB_AGENT_STAGE_LABELS[task.stage]
          : task.paths?.length ? '独立 Worktree 内执行，尚未回带父工作区' : '只读分析中，不会修改工作区';
        const actions = restoreSubAgentActions(task.actions);
        const model = subAgentModelLabel(task.modelRoute);
        if (existing?.status === status && existing.summary === summary && existing.label === label
          && existing.subAgentModel === model && existing.subAgentOmittedActions === task.omittedActions && JSON.stringify(existing.subAgentActions ?? []) === JSON.stringify(actions)) return;
        const entry: ActivityEntry = { id: existing?.id ?? ++entrySequence, kind: 'subagent', taskKey,
          phase: 'reading', label, status, startedAt: existing?.status === 'pending' && status === 'running' ? time : existing?.startedAt ?? time,
          finishedAt: active ? undefined : time, summary, subAgentActions: actions,
          subAgentOmittedActions: task.omittedActions, subAgentWrites: Boolean(task.paths?.length), subAgentModel: model, requestCosts: task.requestCosts };
        commit({ ...previous, updatedAt: time, entries: existing ? previous.entries.map(row => row.id === existing.id ? entry : row) : [...previous.entries, entry] });
      },
      hookFinished: (name, success, exitCode, cancelled = false) => {
        const previous = current(true);
        if (!previous) return;
        const time = Math.max(previous.updatedAt, clock());
        commit({ ...previous, updatedAt: time, entries: [...previous.entries, { id: ++entrySequence, kind: 'hook', phase: 'running',
          label: `Hook · ${cleanActivityText(name, 96)}`, status: cancelled ? 'interrupted' : success ? 'completed' : 'failed', startedAt: time, finishedAt: time,
          exitCode: typeof exitCode === 'number' ? exitCode : undefined, summary: cancelled ? '执行钩子已停止' : '执行钩子返回的结果；未记录开始时间' }] });
      },
      finish: (phase, detail) => apply({ phase, detail }, true),
    };
  };
  return {
    begin,
    get: (key: string) => records.get(key),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export const agentActivities = createActivityStore();

const TOOL_LABELS: Record<string, string> = {
  action_prompt: '处理方案选择', mcp_search_tools: '搜索 MCP 工具', remove_empty_dir: '清理空目录',
  read_skill: '读取技能',
  web_fetch: '抓取网页',
  dispatch_subagents: '分发子任务',
  start_process: '启动后台进程', process_status: '读取进程输出', process_write_stdin: '发送进程输入', stop_process: '停止进程', resize_process: '调整终端尺寸',
  read_file: '读取文件', read_files: '批量读取文件', list_dir: '浏览目录', list_project_files: '项目文件清单', write_file: '写入文件', replace_text: '替换代码', delete_file: '删除文件', create_dir: '创建目录',
  write_binary_file: '写入二进制文件', batch_replace: '批量替换', rename_symbol: '重命名符号',
  search_content: '搜索代码内容', search_files: '搜索文件', search_symbols: '搜索符号', find_references: '查找引用',
  search_code: 'BM25检索代码', project_overview: '读取项目概览', call_hierarchy: '读取语法调用图',
  search_memory: '检索本地记忆', search_knowledge: '检索项目知识', read_knowledge: '读取项目知识', write_knowledge: '保存项目知识',
  discover_project_checks: '发现项目验证命令', get_runtime_environment: '检查运行环境', exec_command: '执行命令',
  git_status: '检查 Git 状态', git_diff: '查看文件差异',
};

/** 双端共用中文动作名，命令参数不进入标题。 */
export function activityToolLabel(tool: ActivityTool): string {
  if (tool.name === 'web_view') {
    switch (tool.arguments.action) {
      case 'compare': return '对比网页';
      case 'reload': return '刷新网页';
      case 'close': return '关闭检索标签';
      case 'search': return '搜索网页';
      case 'navigate': return '打开网页 ' + webHost(tool.arguments.url);
      case 'scroll': return '网页翻页';
      case 'back': return '网页后退';
      default: return '查看网页';
    }
  }
  if (tool.name === 'web_fetch') return Array.isArray(tool.arguments.urls)
    ? `并行读取 ${tool.arguments.urls.length} 个网页` : `抓取网页 ${webHost(tool.arguments.url)}`;
  const label = TOOL_LABELS[tool.name] || cleanActivityText(tool.name, 64);
  // 不复制命令参数、源码、标准输出或原始错误，避免活动记录额外留存凭据。
  return tool.name === 'exec_command' && typeof tool.arguments.cmd === 'string' && /^[\w.-]{1,64}$/.test(tool.arguments.cmd) ? `${label} · ${tool.arguments.cmd}` : label;
}

export function toolActivity(tool: { name: string; arguments: Record<string, unknown> }, verification = false): ActivityUpdate {
  const file = typeof tool.arguments.path === 'string'
    ? cleanActivityText(tool.arguments.path) : undefined;
  if (verification) return { phase: 'verifying', detail: '正在执行项目验证' };
  if (tool.name === 'web_fetch') return { phase: 'reading', detail: activityToolLabel(tool) };
  if (tool.name === 'action_prompt') return { phase: 'thinking', detail: '正在处理方案选择' };
  if (tool.name === 'write_knowledge') return { phase: 'coding', detail: '正在保存已确认的长期知识', file };
  if (['search_knowledge', 'read_knowledge'].includes(tool.name)) return { phase: 'reading', detail: '正在查阅项目知识', file };
  if (tool.name === 'transcribe_audio') return { phase: 'thinking', detail: '正在转写音频（已单次审批，可能计费）' };
  if (['generate_image', 'generate_audio', 'generate_video'].includes(tool.name)) return { phase: 'coding', detail: '正在生成素材（可能计费）', file };
  if (tool.name === 'generate_asset_batch') return { phase: 'coding', detail: '正在生成素材清单（可能部分失败）', file: typeof tool.arguments.manifest_path === 'string' ? tool.arguments.manifest_path : 'assets/素材清单.json' };
  if (BATCH_FILE_TOOLS.has(tool.name)) return { phase: tool.arguments.dry_run === true ? 'reading' : 'coding',
    detail: tool.arguments.dry_run === true ? '正在预演符号重命名' : tool.name === 'batch_replace' ? '正在批量替换代码' : '正在重命名符号', file };
  if (['write_file', 'write_binary_file', 'replace_text', 'delete_file', 'create_dir'].includes(tool.name)) {
    return { phase: 'coding', detail: tool.name === 'delete_file' ? '正在删除文件' : tool.name === 'create_dir' ? '正在创建目录' : '正在修改代码文件', file };
  }
  if (['read_file', 'read_files', 'list_dir', 'list_project_files', 'search_content', 'search_files', 'glob_search', 'discover_project_checks', 'get_runtime_environment'].includes(tool.name)) {
    return { phase: 'reading', detail: tool.name === 'discover_project_checks' ? '正在查找项目验证命令' : '正在读取项目上下文', file };
  }
  return { phase: 'running', detail: tool.name === 'exec_command' ? '正在运行命令' : `正在执行 ${tool.name.slice(0, 64)}`, file };
}
