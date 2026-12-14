import { getAgentSettings, isHookConfigured, type AgentHook, type AgentSettings, type HookDecision, type HookEvent } from './agentSettings';
import { execCommand, type CommandResult } from './terminal';
import { callMcpTool } from './mcp';
import { sessionFileCache } from './sessionFileCache';

export interface HookContext {
  /** 仅内存传递，不进入 Hook payload 或环境变量。 */
  taskUsageBudget?: import('./taskUsageBudget').TaskUsageBudget;
  signal?: AbortSignal;
  sessionId?: string;
  workspacePath?: string;
  runId?: string;
  planId?: string;
  attemptId?: string;
  restrictedRetry?: boolean;
  readOnlySubAgent?: boolean;
  providerId?: string;
  model?: string;
  toolName?: string;
  toolSuccess?: boolean;
  /** 工具调用参数（before_tool / permission_request 会透传给 Hook 做决策）。 */
  toolArguments?: Record<string, unknown>;
  /** 用户本次提交的原始输入（user_prompt_submit）。 */
  userPrompt?: string;
  /** 待审批的工具描述（permission_request）。 */
  approvalReason?: string;
  /** 待压缩的上下文 token 估算（pre_compact）。 */
  contextTokens?: number;
  error?: string;
}

export interface HookExecution {
  cancelled?: boolean;
  hookId: string;
  hookName: string;
  event: HookEvent;
  success: boolean;
  blocking: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  /** Hook 返回的结构化决策（仅当 stdout 是合法 JSON 对象且含已知字段）。 */
  decision?: HookDecision;
}

export type HookExecutor = (command: string, timeoutSeconds: number, env: Record<string, string>, signal?: AbortSignal) => Promise<CommandResult>;
export type HookHttpExecutor = (hook: AgentHook, body: string, timeoutSeconds: number, signal?: AbortSignal) => Promise<CommandResult>;
export type HookMcpExecutor = (hook: AgentHook, args: Record<string, unknown>, timeoutSeconds: number, signal?: AbortSignal) => Promise<CommandResult>;
/**
 * Agent Hook 的执行器：把事件交给一个自定义 Agent 档位评估，返回其报告文本。
 * 由 agent.ts 在模块加载时注册（避免 hooks.ts 反向依赖 agent.ts 造成循环导入）。
 */
export type HookAgentRunner = (hook: AgentHook, payload: string, context: HookContext) => Promise<string>;

let agentRunner: HookAgentRunner | null = null;

/** 注册 Agent Hook 的真实执行器；重复注册以最后一次为准。 */
export function registerAgentHookRunner(runner: HookAgentRunner | null): void {
  agentRunner = runner;
}

export function hookEnvironment(event: HookEvent, context: HookContext): Record<string, string> {
  return {
    CODEGHOST_HOOK_EVENT: event,
    CODEGHOST_SESSION_ID: context.sessionId || '',
    CODEGHOST_WORKSPACE: context.workspacePath || '',
    CODEGHOST_RUN_ID: context.runId || '',
    CODEGHOST_PLAN_ID: context.planId || '',
    CODEGHOST_ATTEMPT_ID: context.attemptId || '',
    CODEGHOST_PROVIDER: context.providerId || '',
    CODEGHOST_MODEL: context.model || '',
    CODEGHOST_TOOL_NAME: context.toolName || '',
    CODEGHOST_TOOL_SUCCESS: context.toolSuccess === undefined ? '' : String(context.toolSuccess),
    CODEGHOST_ERROR: (context.error || '').slice(0, 2_000),
  };
}

/** Hook 的统一可读 payload：命令 Hook 走 stdin，HTTP Hook 走请求体。 */
export function hookPayload(event: HookEvent, context: HookContext): string {
  return JSON.stringify({
    hook_event_name: event,
    session_id: context.sessionId || '',
    cwd: context.workspacePath || '',
    run_id: context.runId || '',
    plan_id: context.planId || '',
    attempt_id: context.attemptId || '',
    provider: context.providerId || '',
    model: context.model || '',
    tool_name: context.toolName || '',
    tool_input: context.toolArguments || {},
    tool_success: context.toolSuccess,
    user_prompt: context.userPrompt || '',
    approval_reason: context.approvalReason || '',
    context_tokens: context.contextTokens,
    error: context.error || '',
  }, null, 2);
}

const DECISION_KEYS = ['permissionDecision', 'updatedInput', 'additionalContext', 'reason'];

/**
 * 解析 Hook stdout 中的结构化决策。
 * 只在内容确实是 JSON 对象且至少含一个已知字段时才认，避免把普通日志误判成决策。
 */
export function parseHookDecision(stdout: string): HookDecision | undefined {
  const text = stdout.trim();
  if (!text || text[0] !== '{') return undefined;
  if (text.length > 128_000) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!DECISION_KEYS.some(key => key in record)) return undefined;
  const decision: HookDecision = {};
  const raw = record.permissionDecision;
  if (raw === 'allow' || raw === 'deny' || raw === 'ask') decision.permissionDecision = raw;
  if (typeof record.reason === 'string') decision.reason = record.reason.slice(0, 2_000);
  if (typeof record.additionalContext === 'string') decision.additionalContext = record.additionalContext.slice(0, 20_000);
  if (record.updatedInput && typeof record.updatedInput === 'object' && !Array.isArray(record.updatedInput)) {
    decision.updatedInput = record.updatedInput as Record<string, unknown>;
  }
  return Object.keys(decision).length ? decision : undefined;
}

/** 汇总一批 Hook 的决策：deny 优先，其次 ask，参数替换与附加上下文按顺序合并。 */
export function mergeHookDecisions(results: HookExecution[]): HookDecision {
  const merged: HookDecision = {};
  let permission: HookDecision['permissionDecision'];
  const rank = { allow: 1, ask: 2, deny: 3 } as const;
  for (const result of results) {
    const decision = result.decision;
    if (!decision) continue;
    if (decision.permissionDecision && (!permission || rank[decision.permissionDecision] > rank[permission])) {
      permission = decision.permissionDecision;
      merged.reason = decision.reason;
    }
    if (decision.updatedInput) merged.updatedInput = { ...merged.updatedInput, ...decision.updatedInput };
    if (decision.additionalContext) {
      merged.additionalContext = merged.additionalContext
        ? `${merged.additionalContext}\n${decision.additionalContext}`
        : decision.additionalContext;
    }
  }
  if (permission) merged.permissionDecision = permission;
  return merged;
}

/** HTTP Hook 的默认执行器：POST payload，读取响应体作为 stdout。 */
async function executeHttpHook(hook: AgentHook, body: string, timeoutSeconds: number, signal?: AbortSignal): Promise<CommandResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    for (const line of hook.httpHeaders.split('\n')) {
      const index = line.indexOf(':');
      if (index <= 0) continue;
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim();
      if (key) headers[key] = value;
    }
    const response = await fetch(hook.command.trim(), { method: (hook.httpMethod || 'POST').toUpperCase(), headers, body, signal: controller.signal });
    const text = await response.text();
    return { success: response.ok, stdout: text.slice(0, 200_000), stderr: response.ok ? '' : `HTTP ${response.status}`, exit_code: response.status, cancelled: signal?.aborted || undefined } as CommandResult;
  } catch (error) {
    const aborted = controller.signal.aborted;
    return { success: false, stdout: '', stderr: aborted ? '请求超时或已取消' : (error instanceof Error ? error.message : String(error)), exit_code: null, cancelled: signal?.aborted || undefined } as CommandResult;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * MCP 工具 Hook 的调用参数：事件 payload 与用户填写的固定参数合并。
 * 固定参数后写入，因此同名键以用户填写为准。
 */
export function hookMcpArguments(hook: AgentHook, event: HookEvent, context: HookContext): Record<string, unknown> {
  const payload = JSON.parse(hookPayload(event, context)) as Record<string, unknown>;
  const extra = parseHookJsonObject(hook.mcpArguments);
  return extra ? { ...payload, ...extra } : payload;
}

/** 解析用户填写的附加参数；不是合法 JSON 对象时返回 null，由调用方决定是否报错。 */
export function parseHookJsonObject(value: string): Record<string, unknown> | null {
  const text = value.trim();
  if (!text) return null;
  if (text.length > 64_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/**
 * MCP 工具返回结果可能是 `content: [{type,text}]` 或任意 JSON。
 * 统一摊平成文本，这样返回 JSON 决策的工具也能被 parseHookDecision 识别。
 */
export function mcpResultText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const content = record.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(item => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
          return String((item as Record<string, unknown>).text);
        }
        return '';
      }).filter(Boolean).join('\n');
    }
  }
  return JSON.stringify(value);
}

/** 缺省的 MCP 工具执行器：调用已连接 MCP Server 上的工具，并把结果当 stdout。 */
async function executeMcpToolHook(hook: AgentHook, args: Record<string, unknown>, timeoutSeconds: number, signal?: AbortSignal): Promise<CommandResult> {
  const call = callMcpTool(hook.mcpServerId.trim(), hook.mcpToolName.trim(), args);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`MCP 工具 Hook 超时（${timeoutSeconds} 秒）`)), timeoutSeconds * 1_000);
  });
  try {
    const result = await Promise.race([call, timeout]);
    const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
    const failed = record.isError === true;
    const text = mcpResultText(result);
    return {
      success: !failed,
      stdout: text.slice(0, 200_000),
      stderr: failed ? text.slice(0, 4_000) : '',
      exit_code: failed ? 1 : 0,
      cancelled: signal?.aborted || undefined,
    } as CommandResult;
  } catch (error) {
    return {
      success: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exit_code: null,
      cancelled: signal?.aborted || undefined,
    } as CommandResult;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 注入提示 Hook：把用户写的固定文本作为附加上下文交给模型。
 * 不调用模型、没有副作用，是给非技术用户的一条零成本扩展路径；
 * 事件 payload 附在文末供参考，不参与决策解析（prompt 本身就是决策）。
 */
function executePromptHook(hook: AgentHook, payload: string): CommandResult {
  const text = `${hook.promptText.trim()}\n\n<hook_event>${payload}</hook_event>`;
  return { success: true, stdout: JSON.stringify({ additionalContext: text.slice(0, 40_000) }), stderr: '', exit_code: 0 } as CommandResult;
}

/**
 * 子 Agent 评估 Hook：让一个自定义 Agent 档位读取事件上下文并给出结论。
 * 报告文本走 additionalContext 注入主任务；Agent 本身以只读子任务身份运行，不写文件。
 */
async function executeAgentHook(hook: AgentHook, payload: string, context: HookContext): Promise<CommandResult> {
  if (!agentRunner) {
    return { success: false, stdout: '', stderr: '当前环境没有可用的 Agent 执行器，无法运行子 Agent Hook', exit_code: null } as CommandResult;
  }
  try {
    const report = await agentRunner(hook, payload, context);
    const text = (report || '').trim();
    return {
      success: Boolean(text),
      stdout: text ? JSON.stringify({ additionalContext: `Hook 子 Agent「${hook.name}」的评估：\n${text.slice(0, 20_000)}` }) : '',
      stderr: text ? '' : '子 Agent 没有返回内容',
      exit_code: text ? 0 : 1,
      cancelled: context.signal?.aborted || undefined,
    } as CommandResult;
  } catch (error) {
    return {
      success: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exit_code: null,
      cancelled: context.signal?.aborted || undefined,
    } as CommandResult;
  }
}

export async function runHooks(
  settings: AgentSettings,
  event: HookEvent,
  context: HookContext = {},
  executor: HookExecutor = (command, timeoutSeconds, env, signal) => execCommand(command, [], context.workspacePath, timeoutSeconds, env, context.workspacePath, false, signal),
  httpExecutor: HookHttpExecutor = executeHttpHook,
  mcpExecutor: HookMcpExecutor = executeMcpToolHook,
): Promise<HookExecution[]> {
  if (!settings.hooksEnabled) return [];
  const hooks = settings.hooks.filter(hook => hook.enabled && hook.event === event && isHookConfigured(hook));
  const results: HookExecution[] = [];
  for (const hook of hooks) {
    if (context.signal?.aborted) break;
    // 注入提示 Hook 没有副作用（不跑进程、不发请求、不调用工具），只读上下文里也安全。
    const needsIsolation = hook.kind !== 'prompt';
    if (needsIsolation && context.readOnlySubAgent) {
      results.push({ hookId: hook.id, hookName: hook.name, event, success: false, blocking: true,
        stdout: '', stderr: '只读子 Agent 禁止运行未隔离的命令 Hook，已阻止执行而非跳过安全策略', exitCode: null });
      break;
    }
    if (needsIsolation && context.restrictedRetry) {
      results.push({ hookId: hook.id, hookName: hook.name, event, success: false, blocking: true,
        stdout: '', stderr: '安全分项重试不能运行未隔离的命令 Hook；请禁用该 Hook 或作为新任务执行', exitCode: null });
      break;
    }
    if (needsIsolation) sessionFileCache.invalidate();
    let result: HookExecution;
    try { result = await executeHook(hook, event, context, executor, httpExecutor, mcpExecutor); }
    finally { if (needsIsolation) sessionFileCache.invalidate(); }
    results.push(result);
    if (result.cancelled || (!result.success && result.blocking)) break;
  }
  return results;
}

export function hasBlockingHookFailure(results: HookExecution[]): boolean {
  return results.some(result => !result.success && result.blocking);
}

export async function runConfiguredHooks(event: HookEvent, context: HookContext = {}): Promise<HookExecution[]> {
  return runHooks(getAgentSettings(), event, context);
}

/** 便捷入口：只取合并后的决策，忽略执行细节。 */
export async function requestHookDecision(event: HookEvent, context: HookContext = {}): Promise<HookDecision> {
  return mergeHookDecisions(await runConfiguredHooks(event, context));
}

async function executeHook(
  hook: AgentHook,
  event: HookEvent,
  context: HookContext,
  executor: HookExecutor,
  httpExecutor: HookHttpExecutor,
  mcpExecutor: HookMcpExecutor,
): Promise<HookExecution> {
  const payload = hookPayload(event, context);
  try {
    const result = await dispatchHook(hook, event, context, payload, executor, httpExecutor, mcpExecutor);
    return {
      hookId: hook.id,
      hookName: hook.name,
      event,
      success: result.success,
      cancelled: result.cancelled,
      blocking: hook.failurePolicy === 'block',
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
      decision: parseHookDecision(result.stdout),
    };
  } catch (error) {
    return {
      hookId: hook.id,
      hookName: hook.name,
      event,
      success: false,
      cancelled: context.signal?.aborted || undefined,
      blocking: hook.failurePolicy === 'block',
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: null,
    };
  }
}

/** 按 handler 类型分发；mcp_tool 的附加参数非法时按失败处理而不是静默忽略。 */
async function dispatchHook(
  hook: AgentHook,
  event: HookEvent,
  context: HookContext,
  payload: string,
  executor: HookExecutor,
  httpExecutor: HookHttpExecutor,
  mcpExecutor: HookMcpExecutor,
): Promise<CommandResult> {
  if (hook.kind === 'http') return httpExecutor(hook, payload, hook.timeoutSeconds, context.signal);
  if (hook.kind === 'mcp_tool') {
    const extra = hook.mcpArguments.trim() ? parseHookJsonObject(hook.mcpArguments) : null;
    if (hook.mcpArguments.trim() && !extra) {
      return { success: false, stdout: '', stderr: 'MCP 工具的附加参数必须是合法 JSON 对象', exit_code: null } as CommandResult;
    }
    return mcpExecutor(hook, hookMcpArguments(hook, event, context), hook.timeoutSeconds, context.signal);
  }
  if (hook.kind === 'prompt') return executePromptHook(hook, payload);
  if (hook.kind === 'agent') return executeAgentHook(hook, payload, context);
  return executor(hook.command.trim(), hook.timeoutSeconds, hookEnvironment(event, context), context.signal);
}
