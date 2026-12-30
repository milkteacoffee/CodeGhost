// ══════════════════════════════════════════════════
// Agent 工具调用处理器 - 解析 Agent 请求并调用后端工具
// ══════════════════════════════════════════════════

import { writeFileReport, writeBinaryFile, listDir, listProjectFiles, deleteFile, removeEmptyDir, createDir, getCwd, searchContentReport, replaceTextReport, pathExists } from './fs';
import { searchHistory, readHistorySource } from './historyStore';
import { listProjectFacts, proposeProjectFact } from './projectFacts';
import { getRuntimeEnvironment } from './workspace';
import { fetchWebPages } from './batchWebRead';
import { readAgentFile } from './agentFileRead';
import { readFilesTool } from './batchFileRead';
import { gitStatus, gitCommit, gitPush, gitInit, gitRemoteOperation, gitDiff, gitDiscardFile, gitStageFile, gitFileListReport, gitBranchListReport, gitCommitListReport } from './git';
import { execCommand, commandExists, prepareCommand, CommandNotStarted, type CommandIntent } from './terminal';
import { commandNoMatches } from './commandOutcome';
import { searchFiles } from './indexer';
import { codeIntelligence, findCodeReferences } from './codeIntelligence';
import { executeKnowledgeWrite, readKnowledge, searchKnowledge, type KnowledgeWritePlan } from './knowledge';
import { searchMemories } from './memoryRecall';
import { liveProcessHandle, resolveLiveProcess, readAgentProcessOutput, resizeProcess, startProcess, stopProcess, writeProcessInput } from './processes';
import { checkProcessService } from './processService';
import { listAvailableSkills, readAvailableSkill, readAvailableSkillResource } from './skillRegistry';
import { formatSearchOutcome, webSearch } from './webSearch';
import { getAgentSettings } from './agentSettings';
import { callMcpTool, getMcpPrompt, listMcpPrompts, listMcpResources, listMcpTools, McpCallOutcomeUnknownError, prepareMcpCall, readMcpResource, type McpCallIntent } from './mcp';
import { formatMcpToolListing, searchMcpToolCatalog } from './mcpDiscovery';
import { discoverProjectChecks, discoverProjectCheckReport, detectToolchains } from './verification';
import { findSemanticDefinition, findSemanticReferences, languageServerForPath } from './lsp';
import { invoke } from '@tauri-apps/api/core';
import { executeBatchTool } from './batchEdit';
import type { BatchProgress } from './refactor';
import { executeGenerationCall, GENERATION_TOOL_NAMES } from './generation/pipeline';
import { listGenerationEndpoints } from './generation/registry';
import type { GenerationPlan } from './generation/types';
import { getStopUnconfirmed, getStopFailureContext, getStopFollowupFailures, type GitStopFailure, type StopFailureContext, type StopFollowupFailure } from './executionFailure';
import type { ToolResultCache } from './toolResultCache';
import { beginExecutionLog } from './executionLog';
import { journalsTool, operationJournal } from './externalOperations';
import { runBoundPush, type BoundPushPlan } from './gitPushReceipt';
import { prepareMcpOperation, recoveryAwareMcpCatalog } from './mcpOperationRecovery';
import { prepareShellOperation, shellOperationApprovalReason } from './shellOperationRecovery';
import { supportsPersistentHistory } from './nativeRuntimeCapabilities';
import { operateComputer } from './computer';
import { operateWebView } from './webViewTool';
import { activityToolLabel } from './agentActivity';
import { executeActionPrompt, type ActionPrompt } from './actionPrompt';
import { describeToolRecovery, executeWithReadRecovery, type ToolRecovery } from './toolRecovery';
import { isControlledLocalRead, localReadController, LocalReadWaitError } from './localReadControl';
import type { NativeExecutionMode, VerificationCheck } from '../data/types';

export interface ToolCall {
  name: string;
  arguments: Record<string, any>;
}

export interface ToolResult {
  commandNotStarted?: true;
  recovery?: ToolRecovery;
  /** 工具宿主无法确认已发出的操作是否产生副作用。 */
  outcomeUnknown?: true;
  operationReceiptId?: string;
  retryAfterMs?: number;
  images?: string[];
  evidenceCallId?: string;
  /** 运行内复用标记；fresh_query/index_body仍真实执行宿主，索引元数据每次完整回灌。UI/验证结果完整。 */
  cache?: { hit: boolean; reference: string; mode?: 'fresh_query' | 'index_body' | 'directory' | 'execution' };
  success: boolean;
  verification?: Pick<VerificationCheck, 'status' | 'diagnosticPreview'>;
  /** 内容变化事实；缺失表示无法确认，成功执行本身不证明变化。 */
  changed?: boolean;
  result?: any;
  error?: string;
  stopFailure?: GitStopFailure;
  stopContext?: StopFailureContext;
  stopFollowupFailures?: StopFollowupFailure[];
  /** 本机写入前观察到的路径存在性，仅用于交付记录，不提供并发写入安全保证。 */
  fileChange?: { path: string; existedBefore: boolean };
}

/** 只读工具不会改动磁盘或远端，任何模式下都可以直接执行。 */
const READ_ONLY_TOOLS = new Set([
  'action_prompt',
  'complete_subagent_recovery', 'read_subagent_candidate',
  'search_history', 'read_history', 'list_project_facts',
  'search_memory', 'search_knowledge', 'read_knowledge',
  'list_generation_endpoints',
  'read_tool_output',
  'web_fetch',
  'review_changes',
  'read_file',
  'read_files',
  'list_project_files',
  'list_dir',
  'get_cwd',
  'get_runtime_environment',
  'git_status',
  'git_list_files',
  'git_list_branches',
  'git_list_commits',
  'git_diff',
  'command_exists',
  'discover_project_checks',
  'detect_toolchains',
  'search_files',
  'search_content',
  'search_symbols',
  'find_references',
  'search_code',
  'project_overview',
  'call_hierarchy',
  'language_definition',
  'language_references',
  'process_status',
  'resize_process',
  'list_skills',
  'read_skill',
  'read_skill_resource',
  'web_search',
  'mcp_list_tools',
  'mcp_search_tools',
]);

/** 写入或不可逆操作，计划模式下必须先获得用户确认。 */
const HIGH_RISK_TOOLS = new Set([
  'write_file',
  'write_binary_file',
  'replace_text',
  'batch_replace',
  'rename_symbol',
  'create_dir',
  'dispatch_subagents',
  'git_stage_file',
  'write_knowledge',
  ...GENERATION_TOOL_NAMES,
  'delete_file',
  'remove_empty_dir',
  'git_commit',
  'git_push',
  'git_clone',
  'git_pull',
  'git_init',
  'git_discard_file',
  'exec_command',
  'start_process',
  'stop_process',
  'process_write_stdin',
  'mcp_call_tool',
  'mcp_code_mode',
]);

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name);
}

export function isReadOnlyCall(call: ToolCall): boolean {
  if (call.name === 'web_view') return ['search', 'navigate', 'compare', 'observe', 'scroll', 'back', 'reload', 'close'].includes(call.arguments.action);
  if (call.name === 'computer_use') return call.arguments.action === 'observe';
  if (call.name === 'rename_symbol') return call.arguments.dry_run === true;
  if (call.name === 'dispatch_subagents') return Array.isArray(call.arguments.tasks)
    && call.arguments.tasks.every(task => !task?.paths?.length);
  return isReadOnlyTool(call.name);
}

export function isMutatingCall(call: ToolCall): boolean { return !isReadOnlyCall(call); }

export function isHighRiskTool(name: string): boolean {
  return name === 'computer_use' || name === 'web_view' || HIGH_RISK_TOOLS.has(name);
}

/** 会真实改动工作区文件的工具，执行后需要刷新审查区。 */
export function isMutatingTool(name: string): boolean {
  return name !== 'computer_use' && name !== 'web_view' && !READ_ONLY_TOOLS.has(name);
}

export function describeTool(tool: ToolCall): string {
  const path = typeof tool.arguments?.path === 'string' ? tool.arguments.path : '';
  switch (tool.name) {
    case 'action_prompt': return '处理方案选择';
    case 'web_view': return activityToolLabel(tool);
    case 'computer_use': return tool.arguments.action === 'observe' ? '观察已授权窗口' : '操作已授权窗口：' + String(tool.arguments.action);
    case 'search_history': return '检索完整会话历史 ' + String(tool.arguments.query ?? '');
    case 'read_history': return '分页读取历史原文';
    case 'list_project_facts': return '读取项目事实版本';
    case 'propose_project_fact': return '提出待确认的项目事实候选';
    case 'search_memory': return '检索本地记忆 ' + String(tool.arguments.query ?? '');
    case 'search_knowledge': return '检索项目知识 ' + String(tool.arguments.query ?? '');
    case 'read_knowledge': return '读取项目知识 ' + path;
    case 'write_knowledge': return '确认保存长期知识「' + String(tool.arguments.title ?? '') + '」';
    case 'read_tool_output': return '读取完整工具输出';
    case 'web_fetch': return activityToolLabel(tool);
    case 'dispatch_subagents': return `分发只读子任务（${Array.isArray(tool.arguments?.tasks) ? tool.arguments.tasks.length : 0}项）`;
    case 'review_changes': return '独立审查当前工作区变更';
    case 'read_file': return `读取文件 ${path}`;
    case 'read_files': return `批量读取文件（${Array.isArray(tool.arguments.files) ? tool.arguments.files.length : 0}）`;
    case 'list_project_files': return '分页列出项目文件';
    case 'write_file': return `写入文件 ${path}`;
    case 'write_binary_file': return `写入二进制文件 ${path}（base64解码，上限32MiB）`;
    case 'list_generation_endpoints': return '列出独立配置的生成端点';
    case 'generate_image': return `付费生成图片 ${path}`;
    case 'generate_audio': return `付费生成音频 ${path}`;
    case 'generate_video': return `付费生成视频 ${path}`;
    case 'generate_asset_batch': return `付费批量生成 ${Array.isArray(tool.arguments.items) ? tool.arguments.items.length : 0} 项素材`;
    case 'list_dir': return `列出目录 ${path}`;
    case 'search_files': return `搜索文件 ${tool.arguments?.query ?? ''}`;
    case 'search_content': return `搜索内容 ${tool.arguments?.pattern ?? ''}`;
    case 'search_symbols': return `搜索符号 ${tool.arguments?.query ?? ''}`;
    case 'find_references': return `查找引用 ${tool.arguments?.symbol ?? ''}`;
    case 'search_code': return `检索代码 ${tool.arguments?.query ?? ''}`;
    case 'project_overview': return '读取项目结构概览';
    case 'call_hierarchy': return `读取语法调用图 ${tool.arguments?.symbol ?? ''}`;
    case 'language_definition': return `语义查找定义 ${path}:${tool.arguments?.line ?? '?'}`;
    case 'language_references': return `语义查找引用 ${path}:${tool.arguments?.line ?? '?'}`;
    case 'replace_text': return `精确修改文件 ${path}`;
    case 'batch_replace': return `事务批量替换 ${tool.arguments?.label ?? ''}`;
    case 'rename_symbol': return `${tool.arguments?.dry_run === true ? '预览' : '执行'}重命名 ${tool.arguments?.old_name} → ${tool.arguments?.new_name}`;
    case 'delete_file': return `删除文件 ${path}`;
    case 'remove_empty_dir': return `删除空目录 ${path}`;
    case 'create_dir': return `创建目录 ${path}`;
    case 'get_cwd': return '获取当前工作目录';
    case 'get_runtime_environment': return '获取本机运行环境';
    case 'git_status': return '查看 Git 状态';
    case 'git_commit': return `提交变更：${tool.arguments?.message ?? '未填写说明'}`;
    case 'git_push': return '推送到远端仓库';
    case 'git_clone': return '克隆远程仓库';
    case 'git_pull': return '拉取最新代码';
    case 'git_init': return '初始化 Git 仓库';
    case 'git_diff': return '查看 Git 差异';
    case 'git_stage_file': return `接受 Git 文件 ${tool.arguments?.file_path ?? ''}`;
    case 'git_discard_file': return `拒绝并丢弃 Git 文件 ${tool.arguments?.file_path ?? ''}`;
    case 'exec_command': return `执行命令 ${tool.arguments?.cmd ?? ''} ${(tool.arguments?.args ?? []).join(' ')}`.trim();
    case 'command_exists': return `检查命令是否存在 ${tool.arguments?.cmd ?? ''}`;
    case 'discover_project_checks': return '发现项目验证命令';
    case 'detect_toolchains': return '探测本机开发工具链';
    case 'start_process': return `${tool.arguments?.pty ? '启动 PTY 终端' : '启动托管进程'} ${tool.arguments?.cmd ?? ''}`;
    case 'process_status': return `查看托管进程 ${tool.arguments?.process_id ?? ''}`;
    case 'process_write_stdin': return `向托管进程 ${tool.arguments?.process_id ?? ''} 写入输入`;
    case 'resize_process': return `调整 PTY ${tool.arguments?.process_id ?? ''} 为 ${tool.arguments?.cols ?? '?'}×${tool.arguments?.rows ?? '?'}`;
    case 'stop_process': return `停止托管进程 ${tool.arguments?.process_id ?? ''}`;
    case 'list_skills': return '列出可用技能';
    case 'read_skill': return `读取技能 ${tool.arguments?.name ?? ''}`;
    case 'read_skill_resource': return `读取技能资源 ${tool.arguments?.name ?? ''}/${tool.arguments?.resource ?? ''}`;
    case 'web_search': return `联网搜索「${String(tool.arguments?.query ?? '').slice(0, 60)}」`;
    case 'mcp_list_tools': return '列出已连接的 MCP 工具';
    case 'mcp_call_tool': return `调用 MCP 工具 ${tool.arguments?.server_id ?? ''}/${tool.arguments?.tool_name ?? ''}`;
    case 'mcp_list_resources': return '列出已连接的 MCP 资源';
    case 'mcp_read_resource': return `读取 MCP 资源 ${tool.arguments?.uri ?? ''}`;
    case 'mcp_list_prompts': return '列出已连接的 MCP 提示词';
    case 'mcp_get_prompt': return `展开 MCP 提示词 ${tool.arguments?.server_id ?? ''}/${tool.arguments?.prompt_name ?? ''}`;
    default: return `未知工具 ${tool.name}`;
  }
}

/**
 * 执行工具调用
 */
type ToolExecutionContext = { webActor?: string; automaticChoices?: boolean; onActionPrompt?: (prompt: ActionPrompt) => Promise<string | undefined>; executionMode?: NativeExecutionMode; workspacePath?: string; sessionId?: string; signal?: AbortSignal; toolResultCache?: ToolResultCache; generationApproval?: GenerationPlan; knowledgeApproval?: KnowledgeWritePlan; onBatchProgress?: (progress: BatchProgress) => void; dispatchSubAgents?: (tasks: unknown) => Promise<ToolResult>; runReview?: (focus?: string) => Promise<ToolResult>;
  /** 调用方负责在中断后记录宿主已返回的回执，并终止工具循环。 */
  preserveInterruptedReceipt?: boolean;
  pushApproval?: BoundPushPlan;
  mcpApproval?: ToolMcpPlan;
  processTicket?: string;
  commandApproval?: ToolCommandPlan;
};

export interface ToolCommandPlan {
  intent: CommandIntent;
  identity: string;
  operationId?: string;
  recovery: ReturnType<typeof prepareShellOperation>;
}

export async function prepareToolCommand(tool: ToolCall, context: ToolExecutionContext): Promise<ToolCommandPlan> {
  context.signal?.throwIfAborted();
  const { workspacePath, executionMode } = context;
  const journal = operationJournal(context.sessionId, workspacePath);
  const recovery = journal && supportsPersistentHistory() ? prepareShellOperation(tool, workspacePath) : undefined;
  if (!recovery && shellOperationApprovalReason(tool, workspacePath)) throw new Error('Shell发布恢复需要原生持久会话，尚未执行命令');
  const operationId = journal ? crypto.randomUUID() : undefined;
  const identity = JSON.stringify([tool.name, tool.arguments]);
  const args = tool.arguments;
  const intent = await prepareCommand({ cmd: args.cmd, args: args.args || [], cwd: args.cwd || workspacePath,
    timeoutSecs: args.timeout_secs, env: recovery?.environment, workspacePath, trackWorkspaceChanges: true, executionMode, operationId });
  return { intent, operationId, identity, recovery };
}

export interface ToolMcpPlan {
  identity: string;
  intent: McpCallIntent;
  recovery: ReturnType<typeof prepareMcpOperation>;
}

export async function prepareToolMcp(tool: ToolCall, context: ToolExecutionContext): Promise<ToolMcpPlan> {
  const identity = JSON.stringify([tool.name, tool.arguments]);
  const recovery = operationJournal(context.sessionId, context.workspacePath) ? prepareMcpOperation(tool) : undefined;
  const args = (recovery?.call ?? tool).arguments;
  const intent = await prepareMcpCall(args.server_id, args.tool_name, args.arguments || {}, context.signal);
  return { identity, intent, recovery };
}

export async function executeTool(tool: ToolCall, context: ToolExecutionContext = {}): Promise<ToolResult> {
  const log = beginExecutionLog('tool', tool.name, { sessionId: context.sessionId });
  let received: ToolResult | undefined;
  const journal = journalsTool(tool.name) ? operationJournal(context.sessionId, context.workspacePath) : undefined;
  let operationId: string | undefined;
  let pushPlan: BoundPushPlan | undefined;
  try {
    context.signal?.throwIfAborted();
    if (tool.name === 'git_push') {
      pushPlan = context.pushApproval;
      if (!pushPlan) throw new Error('推送缺少审批前的准确目标，请重新请求本次推送确认');
    }
    const currentMcp = journal ? prepareMcpOperation(tool) : undefined;
    const approvedMcp = context.mcpApproval;
    if (approvedMcp && (approvedMcp.identity !== JSON.stringify([tool.name, tool.arguments])
      || approvedMcp.recovery?.proof.ruleDigest !== currentMcp?.proof.ruleDigest
      || approvedMcp.recovery?.proof.connectionDigest !== currentMcp?.proof.connectionDigest)) {
      return { success: false, changed: false, commandNotStarted: true, error: 'MCP 调用或恢复配置已变化，尚未发送，请重新确认' };
    }
    const mcpPlan = approvedMcp ? approvedMcp.recovery : currentMcp;
    const shellJournal = journal && supportsPersistentHistory() ? journal : undefined;
    if (!shellJournal && shellOperationApprovalReason(tool, context.workspacePath)) throw new Error('Shell发布恢复需要原生持久会话，尚未执行命令');
    const approval = context.commandApproval;
    let current: ReturnType<typeof prepareShellOperation>;
    try { current = shellJournal ? prepareShellOperation(tool, context.workspacePath) : undefined; }
    catch (error) {
      if (!approval) throw error;
      return { success: false, changed: false, commandNotStarted: true, error: '发布适配器无法重新核对，已阻止启动，请检查配置' };
    }
    if (approval && (JSON.stringify([tool.name, tool.arguments]) !== approval.identity ||
        current?.proof.connectionDigest !== approval.recovery?.proof.connectionDigest ||
        current?.proof.ruleDigest !== approval.recovery?.proof.ruleDigest ||
        current?.proof.serverId !== approval.recovery?.proof.serverId)) {
      return { success: false, changed: false, commandNotStarted: true, error: '命令或发布适配器已变化，已阻止启动，请重新确认' };
    }
    const shellPlan = approval ? approval.recovery : current;
    if (journal) operationId = await journal.begin(tool, pushPlan?.evidence, mcpPlan?.proof, shellPlan?.proof, approval?.operationId);
    const result = await executeWithReadRecovery(tool, async () => {
      const attempt = tool.name === 'web_fetch' ? beginExecutionLog('tool', tool.name, { sessionId: context.sessionId }) : undefined;
      try {
        const value = pushPlan ? await runBoundPush(pushPlan, { workspace: context.workspacePath!, signal: context.signal, executionMode: context.executionMode })
          : isControlledLocalRead(tool.name)
          ? await localReadController.run(signal => executeToolInternal(tool, { ...context, signal }), context.signal)
          : await executeToolInternal(mcpPlan?.call ?? tool, { ...context, hostCommandEnvironment: shellPlan?.environment,hostOperationId:operationId });
        received = value;
        attempt?.finish(value.success ? 'success' : 'failure', { error: value.error, signal: context.signal });
        return value;
      } catch (error) { attempt?.finish('failure', { error, signal: context.signal }); throw error; }
    }, context.signal);
    if (operationId) await journal!.settle(operationId, tool, result);
    log.finish(result.success ? 'success' : 'failure', { error: result.error, signal: context.signal, cacheHit: result.cache?.hit });
    return operationId ? { ...result, operationReceiptId: operationId } : result;
  } catch (error) {
    log.finish('failure', { error, signal: context.signal });
    const thrownStop = getStopUnconfirmed(error);
    const stopFailure = thrownStop || received?.stopFailure;
    const stopFields = stopFailure ? { stopFailure,
      stopContext: thrownStop ? getStopFailureContext(error) : received?.stopContext,
      stopFollowupFailures: thrownStop ? getStopFollowupFailures(error) : received?.stopFollowupFailures } : {};
    if (operationId) {
      try { await journal!.settle(operationId, tool, received); }
      catch { return { success: false, outcomeUnknown: true, operationReceiptId: operationId, ...stopFields,
        error: 'OPERATION_RECEIPT_UNSAVED: 操作回执尚未落盘，禁止重放并请先核对状态' }; }
    }
    if (stopFailure) return { ...received, success: false, outcomeUnknown: true, ...stopFields,
      ...(operationId ? { operationReceiptId: operationId } : {}), error: received?.error || '执行停止状态未确认' };
    if (error instanceof Error && error.message.startsWith('OPERATION_OUTCOME_UNKNOWN:')) {
      return { success: false, outcomeUnknown: true, error: error.message };
    }
    if (context.signal?.aborted && received) return { ...describeToolRecovery(tool, received), ...(operationId ? { operationReceiptId: operationId } : {}) };
    if (operationId && !received) return { success: false, outcomeUnknown: true, operationReceiptId: operationId,
      error: 'OPERATION_OUTCOME_UNKNOWN: 调用发出后未收到完整回执，请先核对状态' };
    if (error instanceof LocalReadWaitError && !context.signal?.aborted) return { success: false, error: error.message };
    throw error;
  }
}

async function executeToolInternal(tool: ToolCall, context: ToolExecutionContext & { hostCommandEnvironment?: Record<string, string>;hostOperationId?:string }): Promise<ToolResult> {
  context.signal?.throwIfAborted();
  try {
    if (tool.name !== 'web_view' && context.toolResultCache?.matchesWorkspace(context.workspacePath)) {
      const cache = context.toolResultCache;
      if (!isReadOnlyCall(tool) || ['dispatch_subagents', 'review_changes'].includes(tool.name)) cache.clear();
      return await cache.execute(tool, context.signal, () => executeToolInternal(tool, { ...context, toolResultCache: undefined }));
    }
    const workspacePath = context.workspacePath;
    const executionMode = context.executionMode;
    if (GENERATION_TOOL_NAMES.has(tool.name)) return executeGenerationCall(tool, { workspacePath, sessionId: context.sessionId, signal: context.signal, approval: context.generationApproval });
    switch (tool.name) {
      case 'action_prompt': return await executeActionPrompt(tool.arguments, context.onActionPrompt, context.signal, context.automaticChoices ?? executionMode === 'fullauto');
      case 'remove_empty_dir':
        await removeEmptyDir(tool.arguments.path, workspacePath, context.signal, executionMode);
        return { success: true, changed: true, result: `已删除空目录：${tool.arguments.path}；没有递归删除内容` };
      case 'web_view': return operateWebView(tool.arguments, context.sessionId, context.signal, context.webActor);
      case 'computer_use': return operateComputer(tool.arguments, executionMode, context.signal);
      case 'read_subagent_candidate': {
        if (!workspacePath) throw new Error('读取候选需要明确项目');
        const { refactorOperation } = await import('./refactor');
        const patch = await refactorOperation<string>({ operation: 'read_isolation_patch', id: tool.arguments.id }, { workspacePath, signal: context.signal });
        const offset = tool.arguments.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > patch.length) throw new Error('候选补丁分页位置无效');
        const content = patch.slice(offset, offset + 12000);
        return { success: true, changed: false, result: { id: tool.arguments.id, offset, content, total: patch.length,
          nextOffset: offset + content.length < patch.length ? offset + content.length : null,
          note: '归档候选仅作核查，没有应用到项目。修复时须重新读取父项目当前文件并独立验证。' } };
      }
      case 'search_history': return { success: true, result: await searchHistory(workspacePath || '', context.sessionId || '', tool.arguments.query,
        { scope: tool.arguments.scope, cursor: tool.arguments.cursor, limit: tool.arguments.limit }) };
      case 'read_history': return { success: true, result: await readHistorySource(workspacePath || '', context.sessionId || '', tool.arguments.sourceId, tool.arguments.offset) };
      case 'list_project_facts': return { success: true, result: await listProjectFacts(workspacePath || '', tool.arguments.offset, tool.arguments.snapshot) };
      case 'propose_project_fact': return { success: true, result: await proposeProjectFact(workspacePath || '', context.sessionId || '', tool.arguments) };
      case 'search_memory': return { success: true, result: searchMemories(workspacePath || '', tool.arguments.query) };
      case 'search_knowledge': return { success: true, result: await searchKnowledge(workspacePath || '', tool.arguments.query, tool.arguments.limit) };
      case 'read_knowledge': return { success: true, result: await readKnowledge(workspacePath || '', tool.arguments.path) };
      case 'write_knowledge': {
        const result = await executeKnowledgeWrite(tool.arguments, workspacePath, context.knowledgeApproval);
        return result.status === 'saved' ? { success: true, result } : { success: false, result, error: result.error };
      }
      case 'list_generation_endpoints': return { success: true, result: listGenerationEndpoints() };
      case 'batch_replace':
      case 'rename_symbol':
        if (!workspacePath) throw new Error('批次重构需要明确的工作区');
        return await executeBatchTool(tool, { workspacePath, signal: context.signal, onProgress: context.onBatchProgress });
      case 'read_tool_output': return { success: true, result: await invoke('read_tool_output', { id: tool.arguments.id, offset: tool.arguments.offset }) };
      case 'dispatch_subagents':
        if (!context.dispatchSubAgents) return { success: false, error: '当前执行上下文未授权子任务分发' };
        return await context.dispatchSubAgents(tool.arguments.tasks);
      case 'review_changes':
        if (!context.runReview) return { success: false, error: '当前执行上下文未授权独立审查' };
        return await context.runReview(typeof tool.arguments.focus === 'string' ? tool.arguments.focus : undefined);
      case 'web_fetch': return await fetchWebPages(tool.arguments, context.signal);
      // 文件系统工具
      case 'read_file':
        return { success: true, result: await readAgentFile(tool.arguments, { workspacePath, executionMode, signal: context.signal }) };
      case 'read_files': return await readFilesTool(tool.arguments, { workspacePath, signal: context.signal, executionMode });
      case 'list_project_files': {
        if (!workspacePath) throw new Error('项目清单需要明确工作区');
        return { success: true, result: await listProjectFiles(workspacePath, tool.arguments.offset ?? 0, tool.arguments.limit ?? 100, tool.arguments.snapshot) };
      }

      case 'write_file': {
        const existedBefore = await pathExists(tool.arguments.path, workspacePath, executionMode).catch(() => undefined);
        const changed = await writeFileReport(tool.arguments.path, tool.arguments.content, workspacePath, context.signal, executionMode,
          {encoding:tool.arguments.encoding,expectedSha256:tool.arguments.expected_sha256});
        return {
          success: true, changed,
          result: `File written: ${tool.arguments.path}${changed === false ? ' (content unchanged)' : changed === undefined ? ' (content change unconfirmed)' : ''}`,
          ...(existedBefore === undefined ? {} : { fileChange: { path: tool.arguments.path, existedBefore } }),
        };
      }

      case 'write_binary_file': {
        const existedBefore = await pathExists(tool.arguments.path, workspacePath, executionMode).catch(() => undefined);
        const result = await writeBinaryFile(tool.arguments.path, tool.arguments.content_base64, workspacePath, undefined, context.signal, executionMode);
        return { success: true, result, changed: typeof result.changed === 'boolean' ? result.changed : undefined,
          ...(existedBefore === undefined ? {} : { fileChange: { path: tool.arguments.path, existedBefore } }) };
      }

      case 'list_dir':
        return {
          success: true,
          result: await listDir(tool.arguments.path, workspacePath, executionMode),
        };

      case 'search_files': {
        const cwd = await getCwd(workspacePath);
        context.signal?.throwIfAborted();
        return { success: true, result: await searchFiles(cwd, tool.arguments.query, tool.arguments.max_results) };
      }

      case 'search_content':
        return { success: true, result: await searchContentReport(tool.arguments.pattern, tool.arguments.path, tool.arguments.max_results, workspacePath, executionMode) };

      case 'search_symbols':
        return { success: true, result: await codeIntelligence({ operation: 'search_symbols', query: tool.arguments.query, max_results: tool.arguments.max_results }, workspacePath) };

      case 'find_references':
        return { success: true, result: await findCodeReferences({ symbol: tool.arguments.symbol, path: tool.arguments.path,
          line: tool.arguments.line, column: tool.arguments.column, max_results: tool.arguments.max_results }, getAgentSettings().languageServers, workspacePath) };

      case 'search_code':
        return { success: true, result: await codeIntelligence({ operation: 'search_code', query: tool.arguments.query,
          limit: tool.arguments.limit, path_prefix: tool.arguments.path_prefix ?? '', refresh: tool.arguments.refresh }, workspacePath) };

      case 'project_overview':
        return { success: true, result: await codeIntelligence({ operation: 'project_overview', max_depth: tool.arguments.max_depth }, workspacePath) };

      case 'call_hierarchy':
        return { success: true, result: await codeIntelligence({ operation: 'call_hierarchy', symbol: tool.arguments.symbol,
          direction: tool.arguments.direction ?? 'incoming', max_depth: tool.arguments.max_depth, limit: tool.arguments.limit }, workspacePath) };

      case 'language_definition': {
        const settings = getAgentSettings();
        const server = languageServerForPath(settings.languageServers, tool.arguments.path);
        if (!server) return { success: false, error: `没有为 ${tool.arguments.path} 配置并启用语言服务器；可使用 find_references 做词法降级，或在“设置 → 代码智能”中配置 LSP` };
        return { success: true, result: await findSemanticDefinition(server, { path: tool.arguments.path, line: tool.arguments.line, column: tool.arguments.column, workspacePath }) };
      }

      case 'language_references': {
        const settings = getAgentSettings();
        const server = languageServerForPath(settings.languageServers, tool.arguments.path);
        if (!server) return { success: false, error: `没有为 ${tool.arguments.path} 配置并启用语言服务器；可使用 find_references 做词法降级，或在“设置 → 代码智能”中配置 LSP` };
        return { success: true, result: await findSemanticReferences(server, { path: tool.arguments.path, line: tool.arguments.line, column: tool.arguments.column, includeDeclaration: tool.arguments.include_declaration, maxResults: tool.arguments.max_results, workspacePath }) };
      }

      case 'replace_text': {
        const { count, changed } = await replaceTextReport(tool.arguments.path, tool.arguments.old_text, tool.arguments.new_text, tool.arguments.replace_all, workspacePath, context.signal, executionMode,
          {encoding:tool.arguments.encoding,expectedSha256:tool.arguments.expected_sha256});
        return { success: true, changed, result: `Replaced ${count} occurrence(s) in ${tool.arguments.path}${changed === false ? ' (content unchanged)' : changed === undefined ? ' (content change unconfirmed)' : ''}` };
      }

      case 'delete_file':
        await deleteFile(tool.arguments.path, workspacePath, context.signal, executionMode);
        return {
          success: true,
          result: `File deleted: ${tool.arguments.path}`,
        };

      case 'create_dir':
        await createDir(tool.arguments.path, workspacePath, context.signal, executionMode);
        return {
          success: true,
          result: `Directory created: ${tool.arguments.path}`,
        };

      case 'get_cwd':
        return {
          success: true,
          result: await getCwd(workspacePath),
        };
      case 'get_runtime_environment':
        return { success: true, result: await getRuntimeEnvironment() };

      // Git 工具
      case 'git_status':
        return {
          success: true,
          result: await gitStatus(tool.arguments.repo_path || workspacePath, workspacePath, executionMode),
        };

      case 'git_list_files': {
        const { repo_path: repoPath, limit } = tool.arguments;
        if (repoPath !== undefined && (typeof repoPath !== 'string' || !repoPath.trim())) {
          return { success: false, error: 'repo_path 必须是非空字符串' };
        }
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 20_000)) {
          return { success: false, error: 'limit 必须是 1 到 20000 的整数' };
        }
        return { success: true, result: await gitFileListReport(repoPath ?? workspacePath, workspacePath, limit, executionMode) };
      }

      case 'git_list_branches': {
        const { repo_path: repoPath, limit } = tool.arguments;
        if (repoPath !== undefined && (typeof repoPath !== 'string' || !repoPath.trim())) {
          return { success: false, error: 'repo_path 必须是非空字符串' };
        }
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 2_000)) {
          return { success: false, error: 'limit 必须是 1 到 2000 的整数' };
        }
        return { success: true, result: await gitBranchListReport(repoPath ?? workspacePath, workspacePath, limit, executionMode) };
      }

      case 'git_list_commits': {
        const { repo_path: repoPath, limit } = tool.arguments;
        if (repoPath !== undefined && (typeof repoPath !== 'string' || !repoPath.trim())) {
          return { success: false, error: 'repo_path 必须是非空字符串' };
        }
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 2_000)) {
          return { success: false, error: 'limit 必须是 1 到 2000 的整数' };
        }
        return { success: true, result: await gitCommitListReport(repoPath ?? workspacePath, workspacePath, limit, executionMode) };
      }

      case 'git_commit': {
        const { repo_path: repoPath, message } = tool.arguments;
        if (repoPath !== undefined && (typeof repoPath !== 'string' || !repoPath.trim())) {
          return { success: false, error: 'repo_path 必须是非空字符串' };
        }
        if (typeof message !== 'string' || !message.trim() || message.includes('\0')) {
          return { success: false, error: 'message 必须是非空且不含 NUL 的字符串' };
        }
        return {
          success: true,
          result: await gitCommit(repoPath ?? workspacePath, message, workspacePath, context.signal, executionMode),
        };
      }

      case 'git_push':
        return {
          success: true,
          result: await gitPush(tool.arguments.repo_path || workspacePath, workspacePath, context.signal, executionMode),
        };

      case 'git_clone':
      case 'git_pull': {
        const { repo_path: repoPath, url, timeout_secs: timeoutSecs } = tool.arguments;
        if (repoPath !== undefined && (typeof repoPath !== 'string' || !repoPath.trim())) {
          return { success: false, error: 'repo_path 必须是非空字符串' };
        }
        if (tool.name === 'git_clone' && (typeof url !== 'string' || !url.trim() || typeof repoPath !== 'string')) {
          return { success: false, error: '克隆需要 url 和全新目录 repo_path' };
        }
        if (timeoutSecs !== undefined && (!Number.isInteger(timeoutSecs) || timeoutSecs < 1 || timeoutSecs > 600)) {
          return { success: false, error: 'timeout_secs 必须为 1 到 600 的整数' };
        }
        return { success: true, result: await gitRemoteOperation(tool.name, {
          repoPath: repoPath ?? workspacePath, ...(tool.name === 'git_clone' ? { url } : {}), workspacePath, timeoutSecs,
        }, context.signal, executionMode) };
      }

      case 'git_init':
        return {
          success: true,
          result: await gitInit(tool.arguments.repo_path || workspacePath, workspacePath, context.signal, executionMode),
        };

      case 'git_diff':
        if (tool.arguments.staged !== undefined && typeof tool.arguments.staged !== 'boolean') {
          return { success: false, error: 'staged 必须为布尔值' };
        }
        return {
          success: true,
          result: await gitDiff(tool.arguments.repo_path || workspacePath, tool.arguments.file_path, workspacePath, tool.arguments.staged === true, executionMode),
        };

      // 终端工具
      case 'exec_command':
        {
          const timeout = tool.arguments.timeout_secs;
          if (tool.arguments.verification !== undefined && typeof tool.arguments.verification !== 'boolean') {
            return { success: false, error: 'verification 必须为布尔值' };
          }
          if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1 || timeout > 600)) {
            return { success: false, error: 'timeout_secs 必须为 1–600 之间的整数' };
          }
          const result = await execCommand(
            tool.arguments.cmd,
            tool.arguments.args || [],
            tool.arguments.cwd || workspacePath,
            timeout,
            context.hostCommandEnvironment,
            workspacePath,
            true,
            context.signal,
            executionMode,
            context.hostOperationId,
            context.commandApproval?.intent,
          );
          const noMatches = commandNoMatches(tool, result);
          return {
            success: !result.outcome_unknown && (result.success || noMatches),
            ...(result.outcome_unknown ? { outcomeUnknown: true as const } : {}),
            result: noMatches ? { ...result, success: true, outcome: 'no-match' } : result,
            error: result.success || noMatches ? undefined : (result.stderr.trim() || (result.exit_code === 0
              ? '命令退出码为 0，但输出收集未成功完成；请检查工具输出，不能据此判定验证通过'
              : `命令退出码：${result.exit_code ?? '未知'}`)),
          };
        }

      case 'command_exists':
        return {
          success: true,
          result: await commandExists(tool.arguments.cmd),
        };

      case 'discover_project_checks':
        if (tool.arguments.include_unavailable !== undefined && typeof tool.arguments.include_unavailable !== 'boolean') {
          return { success: false, error: 'include_unavailable 必须是布尔值' };
        }
        return { success: true, result: tool.arguments.include_unavailable
          ? await discoverProjectCheckReport(tool.arguments.changed_files || [], workspacePath)
          : await discoverProjectChecks(tool.arguments.changed_files || [], workspacePath) };
      case 'detect_toolchains':
        return { success: true, result: await detectToolchains() };

      case 'git_stage_file':
        return { success: true, result: await gitStageFile(tool.arguments.repo_path || workspacePath, tool.arguments.file_path, workspacePath, context.signal, executionMode) };

      case 'git_discard_file':
        return { success: true, result: await gitDiscardFile(tool.arguments.repo_path || workspacePath, tool.arguments.file_path, workspacePath, context.signal, executionMode) };

      case 'start_process':
        return { success: true, result: await startProcess(tool.arguments.cmd, tool.arguments.args || [], tool.arguments.cwd || workspacePath, tool.arguments.pty ?? false, tool.arguments.rows, tool.arguments.cols, workspacePath, context.signal, executionMode, context.processTicket) };

      case 'process_status': {
        const hasCursor = ['stdout_length', 'stderr_length', 'stdout_fingerprint', 'stderr_fingerprint'].some(key => tool.arguments[key] !== undefined);
        const cursor = hasCursor ? {
          stdoutLength: tool.arguments.stdout_length === undefined ? 0 : tool.arguments.stdout_length,
          stderrLength: tool.arguments.stderr_length === undefined ? 0 : tool.arguments.stderr_length,
          stdoutFingerprint: tool.arguments.stdout_fingerprint,
          stderrFingerprint: tool.arguments.stderr_fingerprint,
        } : undefined;
        if (!context.workspacePath) throw new Error('读取托管进程输出需要明确工作区');
        const delta = await readAgentProcessOutput(tool.arguments.process_id, context.workspacePath, cursor);
        const serviceCheck = tool.arguments.check_url === undefined ? undefined : await checkProcessService(
          liveProcessHandle(tool.arguments.process_id)!, context.workspacePath, tool.arguments.check_url, context.signal);
        const nextRead = { process_id: delta.snapshot.id, stdout_length: delta.cursor.stdoutLength, stderr_length: delta.cursor.stderrLength,
          stdout_fingerprint: delta.cursor.stdoutFingerprint, stderr_fingerprint: delta.cursor.stderrFingerprint };
        return { success: serviceCheck ? serviceCheck.ready : true, error: serviceCheck && !serviceCheck.ready ? serviceCheck.error : undefined,
          result: { ...delta.snapshot, stdout: delta.stdout, stderr: delta.stderr, output_cursor: delta.cursor, service_check: serviceCheck,
          next_read: nextRead, output_reset: delta.reset, output_truncated: delta.truncated,
          output_note: '游标采用UTF-16长度和全文指纹，仅启发式检测当前窗口连续性；reset表示应替换窗口，truncated表示可能有缺口。next_read仅在本次输出完整可见后使用，展示截断时省略游标重新读取；不支持跨进程重启恢复。' } };
      }

      case 'process_write_stdin':
        resolveLiveProcess(liveProcessHandle(tool.arguments.process_id) || '', workspacePath || '');
        return { success: true, result: await writeProcessInput(tool.arguments.process_id, tool.arguments.input,
          tool.arguments.append_newline ?? true, context.signal, context.executionMode, context.processTicket) };

      case 'resize_process':
        resolveLiveProcess(liveProcessHandle(tool.arguments.process_id) || '', workspacePath || '');
        return { success: true, result: await resizeProcess(tool.arguments.process_id, tool.arguments.rows, tool.arguments.cols,
          context.signal, context.executionMode, context.processTicket) };

      case 'stop_process':
        resolveLiveProcess(liveProcessHandle(tool.arguments.process_id) || '', workspacePath || '');
        return { success: true, result: await stopProcess(tool.arguments.process_id) };

      case 'list_skills':
        {
          const settings = getAgentSettings();
          if (!settings.skillsEnabled) return { success: false, error: 'Skills 已在设置中关闭' };
          return { success: true, result: await listAvailableSkills(settings, workspacePath) };
        }

      case 'read_skill':
        {
          const settings = getAgentSettings();
          if (!settings.skillsEnabled) return { success: false, error: 'Skills 已在设置中关闭' };
          return { success: true, result: await readAvailableSkill(settings, tool.arguments.name, workspacePath) };
        }

      case 'read_skill_resource':
        {
          const settings = getAgentSettings();
          if (!settings.skillsEnabled) return { success: false, error: 'Skills 已在设置中关闭' };
          const content = await readAvailableSkillResource(settings, tool.arguments.name, tool.arguments.resource, workspacePath);
          return { success: true, result: content };
        }

      case 'web_search':
        {
          try {
            const outcome = await webSearch(tool.arguments.query, { limit: tool.arguments.limit, signal: context.signal });
            return { success: true, result: formatSearchOutcome(outcome) };
          } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
          }
        }

      case 'mcp_list_tools':
        return { success: true, result: formatMcpToolListing(recoveryAwareMcpCatalog(await listMcpTools())) };

      case 'mcp_search_tools':
        return { success: true, result: searchMcpToolCatalog(recoveryAwareMcpCatalog(await listMcpTools()), tool.arguments.query, tool.arguments.limit) };

      case 'mcp_call_tool': {
        const result = await callMcpTool(tool.arguments.server_id, tool.arguments.tool_name, tool.arguments.arguments || {}, context.signal, context.mcpApproval?.intent);
        return result && typeof result === 'object' && 'isError' in result && result.isError === true
          ? { success: false, result, error: 'MCP 工具明确返回执行失败（isError: true）' }
          : { success: true, result };
      }

      case 'mcp_list_resources':
        return { success: true, result: await listMcpResources() };

      case 'mcp_read_resource':
        return { success: true, result: await readMcpResource(tool.arguments.server_id, tool.arguments.uri) };

      case 'mcp_list_prompts':
        return { success: true, result: await listMcpPrompts() };

      case 'mcp_get_prompt':
        return { success: true, result: await getMcpPrompt(tool.arguments.server_id, tool.arguments.prompt_name, tool.arguments.arguments || undefined) };

      default:
        return {
          success: false,
          error: `Unknown tool: ${tool.name}`,
        };
    }
  } catch (error) {
    if (error instanceof CommandNotStarted) return { success: false, changed: false, commandNotStarted: true, error: error.message };
    const stopFailure = getStopUnconfirmed(error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof McpCallOutcomeUnknownError ? { outcomeUnknown: true as const } : {}),
      ...(typeof (error as { retryAfterMs?: unknown })?.retryAfterMs === 'number' ? { retryAfterMs: (error as { retryAfterMs: number }).retryAfterMs } : {}),
      ...(stopFailure ? { stopFailure, stopContext: getStopFailureContext(error), stopFollowupFailures: getStopFollowupFailures(error) } : {}),
    };
  }
}

/**
 * 批量执行工具调用
 */
export async function executeTools(tools: ToolCall[]): Promise<ToolResult[]> {
  const results: ToolResult[] = [];
  
  for (const tool of tools) {
    const result = await executeTool(tool);
    results.push(result);
  }
  
  return results;
}
