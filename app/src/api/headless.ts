import { loadExecutionPreferences, executionPreferenceOptions } from './executionPreferences';
/**
 * headless 一次性运行的前端执行器。
 *
 * 与 Rust 侧的约定：`codeghost run ...` 会把一个 HeadlessRequest JSON 写到 stdout 第一行，
 * 由宿主（脚本 / CI / 上层程序）读取后调用本模块执行，并按 outputFormat 输出。
 *
 * 这里只负责**执行与串行化输出**，命令行解析与工作目录校验都在 Rust 侧完成
 * （见 src-tauri/src/cli.rs），避免两处实现产生分歧。
 */
import { runAgent, type AgentRunResult, type AgentOptions } from './agent';
import { createCheckpoint, restoreCheckpoint } from './checkpoint';
import { getAgentSettings } from './agentSettings';
import type { Session, Message } from '../data/types';
import { prepareSessionTurn, type TurnDeps } from './sessionTurn';
import { availableHistoryTool } from './nativeRuntimeCapabilities';
import { loadMemoryRecall, rememberExplicitRequest } from './memoryRecall';
import { captureDailyMemory } from './dailyMemory';
import { appendRecordedSessionUsage } from './contextUsage';
import { captureTurnContext } from './sessionContextReplay';
import { createHeadlessSession } from './headlessSession';
import { accountTurnUsage } from './turnAccounting';
import { taskOutcome, projectTaskCompletion } from './taskOutcome';
import { executionFailureExitCode, getStopUnconfirmed, getStopFailureContext, addStopFollowupFailure, getStopFollowupFailures } from './executionFailure';
import { createTaskUsageBudget, type TaskUsageBudget } from './taskUsageBudget';
import { headlessFailureMessage } from './headlessFailure';
import { loadPermissionPolicy } from './permissionPolicy';
import { ideApprovalRequest, ideExecutionMode, idePermissionPolicy, type IdePermissionMode } from './idePermissions';
import { isReadOnlyTool, type ToolCall, type ToolResult } from './tools';

export type HeadlessOutputFormat = 'text' | 'json' | 'stream-json';

export interface HeadlessRequest {
  prompt: string;
  workspace: string;
  outputFormat: HeadlessOutputFormat;
  allowWrite: boolean;
  interactionMode?: 'chat' | 'execute';
  model?: string;
  maxRounds?: number;
}

export interface HeadlessEvent {
  type: 'start' | 'text' | 'tool' | 'usage' | 'error' | 'result' | 'notice';
  at: string;
  [key: string]: unknown;
}

export interface HeadlessResult {
  success: boolean;
  /** 最终给用户看的文本。 */
  text: string;
  /** 结构化载荷（json / stream-json 用）。 */
  payload: Record<string, unknown>;
  exitCode: number;
}

/** 只读工具白名单：headless 默认不允许任何写操作，除非显式 --allow-write。 */
export const HEADLESS_READ_ONLY_TOOLS = [
  'search_history', 'read_history', 'list_project_facts',
  'search_memory', 'search_knowledge', 'read_knowledge',
  'read_tool_output',
  'list_generation_endpoints',
  'read_file', 'read_files', 'list_dir', 'list_project_files', 'get_cwd', 'get_runtime_environment',
  'search_files', 'search_content', 'search_symbols', 'find_references',
  'search_code', 'project_overview', 'call_hierarchy',
  'language_definition', 'language_references', 'git_status', 'git_diff', 'git_list_files', 'git_list_branches', 'git_list_commits', 'review_changes',
  'command_exists', 'discover_project_checks', 'detect_toolchains', 'web_fetch', 'web_search',
  'list_skills', 'read_skill', 'read_skill_resource', 'mcp_list_tools',
];

/** headless 允许写入时的工具白名单。危险操作沿用逐次审批，非交互任务不能凭 --allow-write 批准推送。 */
export const HEADLESS_WRITE_TOOLS = [
  ...HEADLESS_READ_ONLY_TOOLS,
  'write_file', 'write_binary_file', 'replace_text', 'delete_file', 'exec_command',
  'git_init', 'git_clone', 'git_pull', 'git_push', 'git_stage_file', 'git_commit', 'batch_replace', 'rename_symbol', 'dispatch_subagents', 'create_dir',
  'complete_subagent_recovery', 'read_subagent_candidate',
];

export function toolsForHeadless(request: Pick<HeadlessRequest, 'allowWrite'>): string[] {
  return (request.allowWrite ? [...HEADLESS_WRITE_TOOLS] : [...HEADLESS_READ_ONLY_TOOLS]).filter(availableHistoryTool);
}

/**
 * 解析 Rust 侧写出的请求行。
 * 宽容处理：缺字段用安全默认值（只读、text），但 prompt 与 workspace 缺失直接报错。
 */
export function parseHeadlessRequest(raw: string): HeadlessRequest {
  let value: unknown;
  try {
    value = JSON.parse(raw.trim());
  } catch {
    throw new Error('headless 请求不是合法 JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('headless 请求必须是 JSON 对象');
  const record = value as Record<string, unknown>;
  const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : '';
  const workspace = typeof record.workspace === 'string' ? record.workspace.trim() : '';
  if (!prompt) throw new Error('headless 请求缺少 prompt');
  if (!workspace) throw new Error('headless 请求缺少 workspace');
  const format = record.outputFormat;
  const outputFormat: HeadlessOutputFormat = format === 'json' || format === 'stream-json' ? format : 'text';
  return {
    prompt,
    workspace,
    outputFormat,
    allowWrite: record.allowWrite === true,
    interactionMode: record.interactionMode === 'chat' ? 'chat' : 'execute',
    model: typeof record.model === 'string' && record.model.trim() ? record.model.trim() : undefined,
    maxRounds: typeof record.maxRounds === 'number' && Number.isFinite(record.maxRounds) && record.maxRounds > 0
      ? Math.floor(record.maxRounds)
      : undefined,
  };
}

/** 把一次运行结果转成给调用方看的结构化对象。 */
export function toHeadlessPayload(request: HeadlessRequest, result: AgentRunResult, text: string): Record<string, unknown> {
  const toolCalls = (result.usageByRoute ?? []).map(route => ({
    providerId: route.providerId, model: route.model, phase: route.phase,
    inputTokens: route.inputTokens, outputTokens: route.outputTokens,
  }));
  return {
    prompt: request.prompt,
    workspace: request.workspace,
    model: result.model,
    providerId: result.providerId,
    text,
    usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, estimated: result.usage.estimated === true,
      cacheReadTokens: result.usage.cacheReadTokens, cacheWriteTokens: result.usage.cacheWriteTokens },
    routes: toolCalls,
    ...(result.toolCacheStats ? { toolCacheStats: result.toolCacheStats } : {}),
    delivery: result.delivery,
    verification: result.verification,
    writeAllowed: request.allowWrite,
  };
}

/**
 * 执行一次 headless 运行。
 *
 * 与 GUI 的关键差异：
 * - 默认用工具白名单替代逐次确认；交互宿主可提供审批回调，白名单仍有效；
 * - 写操作仍会在开始前建立检查点，失败时可由调用方决定是否回滚；
 * - 不注册任何 UI 回调，事件全部通过 onEvent 交给调用方串行化输出。
 */
export async function executeHeadless(
  request: HeadlessRequest,
  options: {
    signal?: AbortSignal;
    onEvent?: (event: HeadlessEvent) => void;
    /** 执行器注入点，便于测试替换真实的 runAgent。 */
    run?: typeof runAgent;
    /** 通知模型选择；默认读本机保存的配置。 */
    resolveModel?: () => { providerId: string; model: string; apiKey?: string };
    /** 允许测试禁用检查点。 */
    checkpoint?: boolean;
    /** 覆盖检查点目标清单（默认取 git 跟踪文件）。 */
    listCheckpointTargets?: (workspace: string) => Promise<string[]>;
    session?: Session;
    projectInstructions?: string;
    projectInstructionFiles?: AgentOptions['projectInstructionFiles'];
    persistSession?: (session: Session) => void | Promise<void>;
    maxContextTokens?: number;
    compact?: TurnDeps['compact'];
    /** 交互宿主专用；不改变 --allow-write 的工具边界。未提供时保持一次性 CLI 行为。 */
    onApprovalRequest?: AgentOptions['onApprovalRequest'];
    idePermissionMode?: IdePermissionMode;
    accessScope?: 'project' | 'machine'; computerTarget?: string;
    /** 单任务续额独立于工具写入权限；无人值守默认停止。 */
    onTaskBudgetExceeded?: AgentOptions['onTaskBudgetExceeded'];
    taskUsageBudget?: TaskUsageBudget;
    /** 本地子任务生命周期观察，不改变分发权限。 */
    onSubAgentUpdate?: AgentOptions['onSubAgentUpdate'];
    onToolStart?: (call: ToolCall) => void;
    onToolResult?: (call: ToolCall, outcome: ToolResult) => void;
    ideAgentProfile?: Pick<AgentOptions, 'allowedTools' | 'allowedMcpServerIds' | 'reasoningLevel'>;
    ideReasoning?: { level?: AgentOptions['reasoningLevel'] };
    onThinking?: (text: string) => void;
    onToolFormatRecovery?: AgentOptions['onToolFormatRecovery'];
    onContextUsage?: AgentOptions['onContextUsage'];
    onPlanReady?: AgentOptions['onPlanReady'];
    onPlanUpdate?: AgentOptions['onPlanUpdate'];
    consumeSteeringMessages?: AgentOptions['consumeSteeringMessages'];
    sanitizeProviderErrors?: boolean;
    userContent?: AgentOptions['userContent'];
    attachmentMetadata?: Message['attachments'];
  } = {},
): Promise<HeadlessResult> {
  const emit = (event: Omit<HeadlessEvent, 'at'>) => options.onEvent?.({ ...event, at: new Date().toISOString() } as HeadlessEvent);
  const startedAt = Date.now();
  emit({ type: 'start', prompt: request.prompt, workspace: request.workspace, allowWrite: request.allowWrite });

  const conversationOnly = request.interactionMode === 'chat';
  let settings: ReturnType<typeof getAgentSettings>;
  try { settings = getAgentSettings({ baseOnly: conversationOnly }); }
  catch {
    const message = '无法读取 Agent 画像或安全与权限设置，请重新读取后重试';
    emit({ type: 'error', message, exitCode: 2 });
    return { success: false, text: message, payload: { error: message, success: false, exitCode: 2 }, exitCode: 2 };
  }
  let accessPreferences = executionPreferenceOptions({ accessScope: 'project', computerEnabled: false });
  if (!conversationOnly) {
    try { accessPreferences = executionPreferenceOptions(await loadExecutionPreferences()); }
    catch {
      const message = '无法读取安全与权限设置，请重新读取后重试';
      emit({ type: 'error', message, exitCode: 2 });
      return { success: false, text: message, payload: { error: message, success: false, exitCode: 2 }, exitCode: 2 };
    }
  }
  const availableTools = conversationOnly ? [] : [...toolsForHeadless(request), ...(accessPreferences.computerAllowed && request.allowWrite && options.idePermissionMode !== 'read-only' ? ['computer_use'] : [])];
  const allowedTools = options.ideAgentProfile?.allowedTools;
  const effectiveTools = allowedTools?.length ? availableTools.filter(tool => allowedTools.includes(tool)) : availableTools;
  if (!conversationOnly && !effectiveTools.length) {
    const message = '所选 Agent 的工具与当前执行权限没有交集，请切换 Agent 或查看其工具设置';
    emit({ type: 'error', message, exitCode: 2 });
    return { success: false, text: message, payload: { error: message, success: false, exitCode: 2 }, exitCode: 2 };
  }
  const model = options.resolveModel?.() ?? { providerId: '', model: request.model ?? '' };
  const run = options.run ?? runAgent;
  let session: Session;
  try {
    options.signal?.throwIfAborted();
    session = { ...createHeadlessSession(request, options.session), interactionMode: request.interactionMode ?? 'execute' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const exitCode = options.signal?.aborted ? 5 : 2;
    emit({ type: 'error', message, exitCode });
    return { success: false, text: message, payload: { error: message, success: false, exitCode }, exitCode };
  }
  const persist = async (patch: Partial<Session>) => {
    const next = { ...session, ...patch };
    await options.persistSession?.(structuredClone(next));
    session = next;
  };

  // 写模式下先建立检查点：headless 没有用户盯着，任务中途失败时至少要能回滚。
  // 检查点只接受**文件**路径（Rust 侧拒绝目录），而 headless 事先不知道会被改哪些文件，
  // 所以这里按受版本控制/常见的源码清单做一次快照；取不到清单时退化为“不建检查点”，
  // 并明确告警——绝不假装已经有回滚能力。
  let checkpointId: string | null = null;
  let visibleThinking = '';
  const thinkingMessageId = crypto.randomUUID();
  const messagesWithThinking = () => visibleThinking.trim() && !session.messages.some(message => message.id === thinkingMessageId)
    ? [...session.messages, { t: 'thinking' as const, id: thinkingMessageId, thinking: visibleThinking }]
    : session.messages;
  let interruptedContext: import('./chat').ChatMessage[] | undefined;
  try {
    await persist({ status: 'run', badge: ['run', '正在执行'], startedAt: new Date(startedAt).toISOString(),
      completedAt: undefined, streamText: '', streamThinking: '' });
    if (!conversationOnly && request.allowWrite && options.checkpoint !== false) {
      try {
        const targets = await options.listCheckpointTargets?.(request.workspace) ?? await defaultCheckpointTargets(request.workspace);
        options.signal?.throwIfAborted();
        if (targets.length) {
          const summary = await createCheckpoint(session.projectRootPath || request.workspace, targets.map(path =>
            /^(?:[a-z]:[\\/]|[\\/])/i.test(path) ? path : request.workspace.replace(/[\\/]$/, '') + '/' + path), 'headless 任务开始前');
          checkpointId = summary.runId;
        } else {
          emit({ type: 'error', message: '未能列出可快照的文件，本次改动不可自动撤销' });
        }
      } catch (error) {
        // 取消必须进入任务中断收尾，不能误报为快照告警后继续调用模型。
        if (options.signal?.aborted || getStopUnconfirmed(error)) throw error;
        // 建立失败不阻断执行，但要让调用方知道无法回滚。
        emit({ type: 'error', message: '无法建立回滚点，本次改动不可自动撤销' });
      }
    }

    options.signal?.throwIfAborted();
    const taskUsageBudget = options.taskUsageBudget ?? createTaskUsageBudget(options.onTaskBudgetExceeded);
    const basePermissions = !conversationOnly && options.idePermissionMode ? await loadPermissionPolicy(session.projectRootPath || request.workspace) : undefined;
    const permissionPolicy = basePermissions && idePermissionPolicy(basePermissions, options.idePermissionMode!,
      effectiveTools.filter(tool => options.idePermissionMode === 'ask-all' || !isReadOnlyTool(tool)));
    const prepared = await prepareSessionTurn(
      { text: request.prompt, interactionMode: request.interactionMode },
      { session, providerId: model.providerId, model: request.model || model.model, apiKey: model.apiKey,
        signal: options.signal, maxContextTokens: options.maxContextTokens, taskUsageBudget },
      { persist, compact: options.compact,
        notify: (message, kind) => emit({ type: 'notice', message, kind }) },
    );
    await persist({ messages: [...prepared.messages, { t: 'user', text: request.prompt, attachments: options.attachmentMetadata }] });
    const memoryNotice = conversationOnly ? undefined : await rememberExplicitRequest({ text: request.prompt, workspacePath: session.projectRootPath || request.workspace, project: true, signal: options.signal });
    if (memoryNotice) { emit({ type: 'notice', kind: 'info', message: memoryNotice }); }
    const recalled = conversationOnly ? { snapshot: undefined, instructions: '' }
      : await loadMemoryRecall({ workspacePath: session.projectRootPath || request.workspace, sessionId: session.id, query: request.prompt });
    options.signal?.throwIfAborted();
    if (recalled.snapshot?.warning) { emit({ type: 'notice', kind: 'degraded', message: recalled.snapshot.warning }); }
    session = { ...session, memoryRecall: recalled.snapshot };
    const result = await run(request.prompt, {
      interactionMode: request.interactionMode,
      hostReadOnly: !request.allowWrite || options.idePermissionMode === 'read-only',
      ...accessPreferences, computerAllowed: accessPreferences.computerAllowed && !conversationOnly && request.allowWrite,
      userContent: options.userContent,
      sessionId: session.id,
      runId: `${session.id}:${startedAt}`,
      history: prepared.history,
      sessionMemory: prepared.memory,
      workingState: prepared.workingStateMessage,
      projectFactDigest: prepared.projectFactDigest,
      projectFactIndex: prepared.projectFactIndex,
      continuationState: prepared.continuationState,
      contextEpoch: prepared.contextEpoch,
      onContextEpoch: contextEpoch => { session = { ...session, contextEpoch }; },
      onContinuationState: continuationState => { session = { ...session, continuationState }; },
      onContextUsage: contextUsage => { session = { ...session, contextUsage }; options.onContextUsage?.(contextUsage); },
      onInterruptedContext: messages => { interruptedContext = messages; },
      maxContextTokens: options.maxContextTokens,
      providerId: model.providerId,
      model: request.model || model.model,
      useSelectedModel: Boolean(request.model),
      apiKey: model.apiKey,
      workspacePath: request.workspace,
      projectRootPath: session.projectRootPath,
      projectInstructions: [options.projectInstructions, recalled.instructions].filter(Boolean).join('\n\n'),
      projectInstructionFiles: options.projectInstructionFiles,
      scopedProjectRulesEnabled: settings.projectRulesEnabled,
      allowedTools: effectiveTools,
      allowedMcpServerIds: options.ideAgentProfile?.allowedMcpServerIds,
      reasoningLevel: options.ideReasoning ? options.ideReasoning.level : options.ideAgentProfile?.reasoningLevel,
      maxIterations: request.maxRounds ?? settings.executionRoundBudget,
      autoVerifyAfterEdits: request.allowWrite && settings.autoVerifyAfterEdits,
      // 主动选择的执行模式与审批通道独立；只读白名单仍不能提升为写权限。
      mode: ideExecutionMode(options.idePermissionMode, Boolean(options.onApprovalRequest)),
      permissionPolicy,
      enforcePolicyApprovals: Boolean(options.idePermissionMode),
      onApprovalRequest: options.onApprovalRequest && basePermissions
        ? item => options.onApprovalRequest!(ideApprovalRequest(item, basePermissions, options.idePermissionMode!))
        : options.onApprovalRequest,
      taskUsageBudget,
      onCheckpoint: checkpoint => { checkpointId = checkpoint.runId; },
      onTaskBudgetExceeded: options.onTaskBudgetExceeded,
      onSubAgentUpdate: options.onSubAgentUpdate,
      onPlanReady: options.onPlanReady,
      consumeSteeringMessages: options.consumeSteeringMessages,
      signal: options.signal,
      onModelRoute: event => {
        if (event.tier && event.status === 'started') emit({ type: 'notice', kind: 'info',
          message: `${event.tier === 'cheap' ? '只读经济模型' : '沿用原模型'}：${event.providerId} / ${event.model}；${event.reason || ''}` });
      },
      onToolCall: (call, outcome) => {
        session.messages = [...session.messages, {
          t: 'tools', rows: [{ icon: 'read', text: `${call.name}：${outcome.success ? '成功' : '失败'}`,
            path: typeof call.arguments.path === 'string' ? call.arguments.path : undefined }],
        }];
        emit({ type: 'tool', tool: call.name, success: outcome.success, ...(outcome.cache ? { cache: outcome.cache } : {}) });
        options.onToolResult?.(call, outcome);
      },
      onToolStart: options.onToolStart,
      onPlanUpdate: plan => { session.messages = [...session.messages, { t: 'plan', plan }]; options.onPlanUpdate?.(plan); },
      onStream: (text: string) => emit({ type: 'text', text, mode: 'replace' }),
      onThinking: (text: string) => {
        // 核心回调是跨轮完整快照；仅保留可展示摘要，不重复追加或改变原生推理回放。
        visibleThinking = text.slice(-100_000);
        options.onThinking?.(text);
      },
      onToolFormatRecovery: options.onToolFormatRecovery,
    });

    options.signal?.throwIfAborted();
    const text = typeof result.text === 'string' ? result.text : '';
    if (result.thinking) { visibleThinking = result.thinking.slice(-100_000); options.onThinking?.(visibleThinking); }
    const outcome = taskOutcome(result);
    const success = !outcome.incomplete;
    const exitCode = success ? 0 : 1;
    await persist({
      ...projectTaskCompletion(result, result.toolCalls, result.verification),
      messages: [...messagesWithThinking(), { t: 'text', text, durationMs: Math.max(0, Date.now() - startedAt),
        checkpointRunId: checkpointId || undefined, checkpointWorkspacePath: session.projectRootPath || request.workspace,
        taskWorkspacePath: request.workspace,
        contextMessages: result.contextMessages, commandWarnings: result.commandWarnings, usage: result.usage,
        usageByRoute: result.usageByRoute, longDevelopment: result.longDevelopment,
        verification: result.verification, delivery: result.delivery }],
      recordedUsage: appendRecordedSessionUsage(session, result.usage),
      lastVerification: result.verification, model: result.model,
    });
    const billing = accountTurnUsage(result);
    try {
      if (!conversationOnly) await captureDailyMemory({ id: `${session.id}:${startedAt}`, sessionId: session.id, workspacePath: session.projectRootPath || request.workspace,
        request: request.prompt, outcome: success ? '回复已完成，是否验收通过以验证证据为准' : '任务未完成',
        message: { t: 'text', text, verification: result.verification, delivery: result.delivery } });
    } catch { emit({ type: 'notice', kind: 'degraded', message: '单日记忆未保存，原会话与执行结果保留' }); }
    const payload = toHeadlessPayload(request, result, text);
    payload.session = session;
    payload.success = success;
    payload.exitCode = exitCode;
    payload.completion = outcome;
    payload.billing = { totalCost: billing.totalCost, lowBalances: Object.fromEntries(billing.lowBalances) };
    if (checkpointId) payload.checkpointId = checkpointId;
    emit({ type: 'usage', usage: payload.usage, routes: payload.routes });
    emit({ type: 'result', success, text, payload, exitCode });
    return { success, text, payload, exitCode };
  } catch (error) {
    let exitCode = executionFailureExitCode(error, options.signal);
    const rawMessage = error instanceof Error ? error.message : String(error);
    const primaryMessage = options.sanitizeProviderErrors ? headlessFailureMessage(rawMessage, exitCode) : rawMessage;
    let message = primaryMessage;
    const stopFailure = getStopUnconfirmed(error);
    const stopContext = stopFailure ? getStopFailureContext(error) : undefined;
    // 保留中断前已完成的工具观察；不能只返回内存会话而丢失真实执行记录。
    try { await persist({ status: options.signal?.aborted ? 'pending' : 'err',
      badge: [options.signal?.aborted ? 'pending' : 'err', options.signal?.aborted ? '已停止' : '执行未完成'],
      completedAt: new Date().toISOString(), messages: [...messagesWithThinking(), { t: 'text', text: message,
      ...(interruptedContext ? { contextMessages: captureTurnContext(interruptedContext, new Set(), `本轮执行中断，未确认完成：${message}`) } : {}) }] }); }
    catch (persistError) {
      message += '；会话收尾保存失败，不能确认执行记录已落盘';
      exitCode = 6;
      if (stopFailure) addStopFollowupFailure(error, 'session_persistence', persistError);
    }
    const errorEvent = { type: 'error', message, checkpointId, exitCode,
      ...(stopFailure ? { stopFailure, stopPrimaryError: primaryMessage, stopFollowupFailures: getStopFollowupFailures(error),
        ...(stopContext ? { stopContext } : {}) } : {}) };
    if (stopFailure) {
      try { emit(structuredClone(errorEvent)); }
      catch (eventError) { addStopFollowupFailure(error, 'error_event', eventError); }
    } else emit(errorEvent);
    return {
      success: false,
      text: message,
      payload: { prompt: request.prompt, workspace: request.workspace, error: message, checkpointId, session, success: false, exitCode,
        ...(stopFailure ? { failureKind: 'stop_unconfirmed', stopFailure, stopPrimaryError: primaryMessage,
          stopFollowupFailures: getStopFollowupFailures(error), ...(stopContext ? { stopContext } : {}) } : {}) },
      exitCode,
    };
  }
}

/** 把事件序列化成 stream-json 的一行（NDJSON）。 */
export function formatStreamEvent(event: HeadlessEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/** 把执行结果渲染成所选格式的输出文本。 */
export function formatHeadlessOutput(format: HeadlessOutputFormat, result: HeadlessResult): string {
  if (format === 'json') return `${JSON.stringify(result.payload, null, 2)}\n`;
  // stream-json 由事件流承担，这里只补一条最终的 result 行，保证管道末端一定拿得到结论。
  if (format === 'stream-json') return formatStreamEvent({ type: 'result', at: new Date().toISOString(), success: result.success, text: result.text, exitCode: result.exitCode });
  return result.text ? `${result.text}\n` : '';
}

/** 调用方回滚入口：headless 失败后按需还原。 */
export async function rollbackHeadless(workspace: string, checkpointId: string): Promise<string[]> {
  const report = await restoreCheckpoint(workspace, checkpointId);
  return [...(report.restored ?? []), ...(report.removed ?? [])];
}

/** 检查点可记录的文件数上限（与 Rust 侧一致），超出时按前 N 个截断。 */
const MAX_HEADLESS_CHECKPOINT_FILES = 200;

/**
 * 默认的检查点目标：取 Git 索引及未忽略的未跟踪文件清单。
 * 用 git 而不是全盘扫描，是因为它天然排除了 node_modules、构建产物等噪声，
 * 也正是 Agent 通常会改的那批文件。非 git 仓库返回空数组（调用方据此告警）。
 */
export async function defaultCheckpointTargets(workspace: string): Promise<string[]> {
  const { gitTrackedFiles } = await import('./git');
  try {
    const files = await gitTrackedFiles(workspace);
    // ls-files --others 可返回嵌套仓库的目录记录（末尾 /）；检查点只接受文件。
    return files.filter(path => path && !path.endsWith('/') && path !== '.codeghost' && !path.startsWith('.codeghost/'))
      .slice(0, MAX_HEADLESS_CHECKPOINT_FILES);
  } catch (error) {
    // 普通非Git仓库可告警降级；停止未确认必须阻断任务并保留宿主事实。
    if (getStopUnconfirmed(error)) throw error;
    return [];
  }
}
