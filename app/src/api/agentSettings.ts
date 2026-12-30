import { profileStorage as persistentStorage } from './profileStorage';
import { persistentStorage as baseStorage } from './persistentKv';
import { sessionFileCache } from './sessionFileCache';
import type { PowerLevel } from '../data/types';
import type { SearchProviderId } from './webSearch';
import { DEFAULT_OUTPUT_STYLE_ID, normalizeOutputStyles, type OutputStyle } from './outputStyles';
export type { SearchProviderId };

export type McpTransport = 'stdio' | 'sse' | 'http';
export type McpAuthMode = 'headers' | 'oauth';
export type HookEvent =
  | 'task_start'
  | 'user_prompt_submit'
  | 'before_tool'
  | 'after_tool'
  | 'permission_request'
  | 'task_complete'
  | 'task_error'
  | 'subagent_stop'
  | 'pre_compact'
  | 'session_end';

export const HOOK_EVENTS: HookEvent[] = ['task_start', 'user_prompt_submit', 'before_tool', 'after_tool', 'permission_request', 'task_complete', 'task_error', 'subagent_stop', 'pre_compact', 'session_end'];

/** 事件的中文标签，用于设置页下拉与日志展示。 */
export const HOOK_EVENT_LABELS: Record<HookEvent, string> = {
  task_start: '任务开始',
  user_prompt_submit: '用户提交输入',
  before_tool: '工具执行前',
  after_tool: '工具执行后',
  permission_request: '权限审批时',
  task_complete: '任务完成',
  task_error: '任务失败',
  subagent_stop: '子 Agent 结束',
  pre_compact: '上下文压缩前',
  session_end: '会话结束',
};

export type HookFailurePolicy = 'continue' | 'block';
export type HookKind = 'command' | 'http' | 'mcp_tool' | 'prompt' | 'agent';

/** handler 类型的中文标签，用于设置页下拉。 */
export const HOOK_KIND_LABELS: Record<HookKind, string> = {
  command: '工作区命令',
  http: 'HTTP 请求',
  mcp_tool: 'MCP 工具',
  prompt: '注入提示',
  agent: '子 Agent 评估',
};

/** 归一化历史配置：只放行已知 handler 类型。 */
export function normalizeHookKind(value: unknown): HookKind {
  return value === 'http' ? 'http'
    : value === 'mcp_tool' ? 'mcp_tool'
    : value === 'prompt' ? 'prompt'
    : value === 'agent' ? 'agent'
    : 'command';
}

/** 命令 Hook 可通过 stdout 返回的结构化决策。 */
export interface HookDecision {
  /** 仅 permission_request 生效：覆盖本次审批结果。 */
  permissionDecision?: 'allow' | 'deny' | 'ask';
  /** 拒绝/询问时展示给模型的理由。 */
  reason?: string;
  /** before_tool 生效：以这些参数替换本次工具调用的参数。 */
  updatedInput?: Record<string, unknown>;
  /** 追加到上下文的自定义文本。 */
  additionalContext?: string;
}

export interface AgentHook {
  id: string;
  name: string;
  event: HookEvent;
  kind: HookKind;
  /** kind === 'command' 时为命令行；kind === 'http' 时为请求地址；kind === 'mcp_tool' 时不用。 */
  command: string;
  /** kind === 'http' 时的 HTTP 方法与附加头（每行 `Key: Value`）。 */
  httpMethod: string;
  httpHeaders: string;
  /** kind === 'mcp_tool' 时的目标 MCP Server。 */
  mcpServerId: string;
  /** kind === 'mcp_tool' 时的工具名。 */
  mcpToolName: string;
  /**
   * kind === 'mcp_tool' 时附加的固定参数（JSON 对象）。
   * 与事件 payload 合并，固定参数优先，便于把同一工具复用到不同事件。
   */
  mcpArguments: string;
  /** kind === 'prompt' 时注入上下文的提示文本；事件 payload 会附在后面供参考。 */
  promptText: string;
  /** kind === 'agent' 时执行评估的自定义 Agent 档位。 */
  agentProfileId: string;
  timeoutSeconds: number;
  failurePolicy: HookFailurePolicy;
  enabled: boolean;
}

/** 一条 Hook 是否已经填够可执行的信息；未填全的直接跳过而不是报错。 */
export function isHookConfigured(hook: AgentHook): boolean {
  if (hook.kind === 'http') return Boolean(hook.command.trim());
  if (hook.kind === 'mcp_tool') return Boolean(hook.mcpServerId.trim() && hook.mcpToolName.trim());
  if (hook.kind === 'prompt') return Boolean(hook.promptText.trim());
  if (hook.kind === 'agent') return Boolean(hook.agentProfileId.trim());
  return Boolean(hook.command.trim());
}

export interface UserSkill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
  /** 从项目对话学习的技能保持原工作区范围；不携带明文路径。 */
  workspaceKey?: string;
}

export interface UserCommand {
  id: string;
  name: string;
  description: string;
  prompt: string;
  enabled: boolean;
}

export interface CustomAgentProfile {
  id: string;
  name: string;
  description: string;
  instructions: string;
  /**
   * 由内置专家库一键启用时留下的来源标记。
   *
   * 只用于「已启用」判断与重复启用拦截，**不影响运行**：
   * 专家启用后就是一份普通的用户配置，用户可以随意改，不会被内置内容覆盖。
   */
  expertId?: string;
  providerId: string;
  model: string;
  reasoningLevel: 'inherit' | PowerLevel;
  /** 空数组表示使用全部内置工具；非空时作为强制白名单。 */
  allowedTools: string[];
  skillIds: string[];
  /** 空数组表示允许全部已连接 MCP Server；非空时强制限制 server_id。 */
  mcpServerIds: string[];
  enabled: boolean;
  /**
   * 该档位是否可作为子 Agent 分发目标。
   * 只有显式开启且指令非空的档位才会进入分发白名单，避免把一个为交互设计的档位
   * 无意间变成无人值守的写子任务。
   */
  subagentEnabled: boolean;
  /** 子任务迭代上限；与父 Agent 的迭代预算取小，防止子任务无限膨胀。 */
  subagentMaxRounds: number;
}

/** 子 Agent 档位的迭代上限范围。 */
export const SUBAGENT_MIN_ROUNDS = 1;
export const SUBAGENT_MAX_ROUNDS = 8;
export function clampSubagentRounds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(SUBAGENT_MIN_ROUNDS, Math.min(SUBAGENT_MAX_ROUNDS, Math.floor(value))) : 4;
}

export interface McpServerConfig {
  id: string;
  name: string;
  /**
   * 由连接器目录一键添加时留下的来源标记。
   *
   * 只用于「已添加」判断，**不影响运行**：添加后就是一份普通的 MCP 配置，
   * 用户可以随意改命令、参数、传输方式。
   */
  connectorId?: string;
  transport: McpTransport;
  /** Explicit opt-in; legacy session transports remain unchanged. */
  stateless?: boolean;
  experimentalTasks?: boolean;
  /** 用户逐项确认的 Code Mode 只读工具；服务端 annotations 不能自动授权。 */
  codeModeReadOnlyTools?: string[];
  codeModeTrustDigest?: string;
  /** 用户确认的外部操作只读核对协议；默认不配置。 */
  operationRecovery?: import('./externalOperationProof').McpOperationRecoveryRule[];
  operationRecoveryTrustDigest?: string;
  /** 精确Shell发布的只读核对适配器；与MCP写操作映射独立确认。 */
  shellRecovery?: import('./externalShellProof').ShellRecoveryRule[];
  shellRecoveryTrustDigest?: string;
  endpoint: string;
  args: string;
  env: string;
  headers: string;
  authMode: McpAuthMode;
  oauthClientId: string;
  oauthScopes: string;
  enabled: boolean;
  autoConnect: boolean;
}

export interface LanguageServerConfig {
  id: string;
  name: string;
  extensions: string;
  command: string;
  args: string;
  enabled: boolean;
  autoDetected?: { componentId: string; signature: string; available: boolean };
}

export function languageServerConfigurationSignature(server: Pick<LanguageServerConfig, 'command' | 'args' | 'extensions'>): string {
  return JSON.stringify([server.command, server.args, server.extensions]);
}

export function isAutomaticallyManagedLanguageServer(server: LanguageServerConfig): boolean {
  return Boolean(server.autoDetected && server.autoDetected.signature === languageServerConfigurationSignature(server));
}

export interface AgentSettings {
  executionRoundBudget: number;
  /** 每个新工具运行读取一次；关闭不探测、不缓存或省略重复正文。 */
  fileReadCacheEnabled: boolean;
  directoryReadCacheEnabled: boolean;
  queryExecutionCacheEnabled: boolean;
  /** 每次真实只读查询后复用相同正文；结构化索引的最新元数据始终完整发送。 */
  readOnlyOutputReuseEnabled: boolean;
  autoVerifyAfterEdits: boolean;
  skillsEnabled: boolean;
  autoDiscoverSkills: boolean;
  disabledBuiltinSkills?: string[];
  projectRulesEnabled: boolean;
  /** 只管理衍生的代码规范索引和缺省建议，不影响用户显式项目指令。 */
  projectConventionsEnabled?: boolean;
  userSkills: UserSkill[];
  commandsEnabled: boolean;
  userCommands: UserCommand[];
  customAgents: CustomAgentProfile[];
  hooksEnabled: boolean;
  hooks: AgentHook[];
  mcpServers: McpServerConfig[];
  languageServers: LanguageServerConfig[];
  autoDetectLocalComponents?: boolean;
  ignoredLocalComponents?: string[];
  webSearchEnabled: boolean;
  webSearchConfigVersion: number;
  webSearchProvider: SearchProviderId;
  webSearchApiKey: string;
  /** 留空表示使用所选供应商的默认地址。 */
  webSearchEndpoint: string;
  /** 当前选用的输出风格 ID；无效或缺失时回退到默认风格。 */
  outputStyleId: string;
  /** 用户自定义输出风格；内置风格不存储在这里。 */
  customOutputStyles: OutputStyle[];
}

const KEY = 'codeghost.agent-settings.v1';
export const DEFAULT_EXECUTION_ROUND_BUDGET = 40;
const DEFAULTS: AgentSettings = {
  executionRoundBudget: DEFAULT_EXECUTION_ROUND_BUDGET,
  fileReadCacheEnabled: true,
  directoryReadCacheEnabled: false,
  queryExecutionCacheEnabled: false,
  readOnlyOutputReuseEnabled: true,
  autoVerifyAfterEdits: true,
  skillsEnabled: true,
  autoDiscoverSkills: true,
  disabledBuiltinSkills: [],
  projectRulesEnabled: true,
  projectConventionsEnabled: true,
  userSkills: [],
  commandsEnabled: true,
  userCommands: [],
  customAgents: [],
  hooksEnabled: false,
  hooks: [],
  mcpServers: [],
  languageServers: [],
  autoDetectLocalComponents: true,
  ignoredLocalComponents: [],
  webSearchEnabled: true,
  webSearchConfigVersion: 1,
  webSearchProvider: 'official',
  webSearchApiKey: '',
  webSearchEndpoint: '',
  outputStyleId: DEFAULT_OUTPUT_STYLE_ID,
  customOutputStyles: [],
};

export function getAgentSettings(options: { baseOnly?: boolean } = {}): AgentSettings {
  return parseAgentSettings((options.baseOnly ? baseStorage : persistentStorage).getItem(KEY));
}

/** 统一归一化基础配置与画像视图；解析不访问存储，避免画像读取产生递归。 */
export function parseAgentSettings(raw: string | null): AgentSettings {
  try {
    const value = JSON.parse(raw || 'null') as Partial<AgentSettings> | null;
    if (!value) return DEFAULTS;
    const mcpServers = Array.isArray(value.mcpServers)
      ? value.mcpServers.map(server => ({ ...server, connectorId: typeof server.connectorId === 'string' && server.connectorId.trim() ? server.connectorId.trim() : undefined, env: server.env ?? '', headers: server.headers ?? '', authMode: server.authMode === 'oauth' ? 'oauth' as const : 'headers' as const, oauthClientId: server.oauthClientId ?? '', oauthScopes: server.oauthScopes ?? '', autoConnect: server.autoConnect ?? false }))
      : [];
    // Persistent storage migrates legacy remote headers with a read-back check before clearing them.
    const userSkills = Array.isArray(value.userSkills) ? value.userSkills : [];
    const disabledBuiltinSkills = Array.isArray(value.disabledBuiltinSkills)
      ? [...new Set(value.disabledBuiltinSkills.filter((name): name is string => typeof name === 'string' && name.length <= 80))].slice(0, 80) : [];
    const userCommands = Array.isArray(value.userCommands) ? value.userCommands : [];
    const customAgents = Array.isArray(value.customAgents)
      ? value.customAgents.map(agent => ({ ...agent, expertId: typeof agent.expertId === 'string' && agent.expertId.trim() ? agent.expertId.trim() : undefined, providerId: agent.providerId ?? '', model: agent.model ?? '', reasoningLevel: agent.reasoningLevel ?? 'inherit', allowedTools: agent.allowedTools ?? [], skillIds: agent.skillIds ?? [], mcpServerIds: agent.mcpServerIds ?? [], subagentEnabled: agent.subagentEnabled === true, subagentMaxRounds: clampSubagentRounds(agent.subagentMaxRounds) }))
      : [];
    const hooks = Array.isArray(value.hooks)
      ? value.hooks.map(hook => ({
        ...hook,
        kind: normalizeHookKind(hook.kind),
        httpMethod: (hook.httpMethod || 'POST').toUpperCase(),
        httpHeaders: hook.httpHeaders ?? '',
        mcpServerId: typeof hook.mcpServerId === 'string' ? hook.mcpServerId : '',
        mcpToolName: typeof hook.mcpToolName === 'string' ? hook.mcpToolName : '',
        mcpArguments: typeof hook.mcpArguments === 'string' ? hook.mcpArguments : '',
        promptText: typeof hook.promptText === 'string' ? hook.promptText : '',
        agentProfileId: typeof hook.agentProfileId === 'string' ? hook.agentProfileId : '',
        timeoutSeconds: Math.min(600, Math.max(1, Number(hook.timeoutSeconds) || 30)),
        failurePolicy: hook.failurePolicy === 'block' ? 'block' as const : 'continue' as const,
      }))
      : [];
    const languageServers = Array.isArray(value.languageServers)
      ? value.languageServers.map(server => ({ ...server, name: server.name ?? '语言服务器', extensions: server.extensions ?? '', command: server.command ?? '', args: server.args ?? '', enabled: server.enabled ?? false,
        autoDetected: server.autoDetected && typeof server.autoDetected.componentId === 'string' && typeof server.autoDetected.signature === 'string'
          ? { ...server.autoDetected, available: server.autoDetected.available === true && value.autoDetectLocalComponents !== false } : undefined }))
      : [];
    return { ...DEFAULTS, ...value, projectConventionsEnabled: value.projectConventionsEnabled !== false, fileReadCacheEnabled: value.fileReadCacheEnabled !== false, directoryReadCacheEnabled: value.directoryReadCacheEnabled === true, queryExecutionCacheEnabled: value.queryExecutionCacheEnabled === true, readOnlyOutputReuseEnabled: value.readOnlyOutputReuseEnabled !== false, executionRoundBudget: normalizeExecutionRoundBudget(value.executionRoundBudget), userSkills, disabledBuiltinSkills, userCommands, customAgents, hooks, mcpServers, languageServers,
      autoDetectLocalComponents: value.autoDetectLocalComponents !== false,
      ignoredLocalComponents: Array.isArray(value.ignoredLocalComponents) ? value.ignoredLocalComponents.filter(id => typeof id === 'string') : [],
      webSearchEnabled: typeof value.webSearchEnabled === 'boolean' ? value.webSearchEnabled : DEFAULTS.webSearchEnabled,
      webSearchConfigVersion: DEFAULTS.webSearchConfigVersion,
      webSearchProvider: normalizeSearchProvider(value),
      webSearchApiKey: typeof value.webSearchApiKey === 'string' ? value.webSearchApiKey : '',
      webSearchEndpoint: typeof value.webSearchEndpoint === 'string' ? value.webSearchEndpoint : '',
      outputStyleId: typeof value.outputStyleId === 'string' && value.outputStyleId.trim() ? value.outputStyleId.trim() : DEFAULTS.outputStyleId,
      customOutputStyles: normalizeOutputStyles(value.customOutputStyles) };
  } catch {
    return DEFAULTS;
  }
}

function normalizeSearchProvider(value: Partial<AgentSettings>): SearchProviderId {
  const provider = value.webSearchProvider;
  const legacyEmpty = value.webSearchConfigVersion === undefined && provider === 'searxng'
    && !(typeof value.webSearchEndpoint === 'string' && value.webSearchEndpoint.trim())
    && !(typeof value.webSearchApiKey === 'string' && value.webSearchApiKey.trim());
  if (legacyEmpty || !['official', 'tavily', 'brave', 'serper', 'searxng', 'custom'].includes(String(provider))) {
    return 'official';
  }
  return provider as SearchProviderId;
}

export function saveAgentSettings(settings: AgentSettings): void {
  const previous = getAgentSettings();
  const persisted = {
    ...settings,
    webSearchConfigVersion: DEFAULTS.webSearchConfigVersion,
    fileReadCacheEnabled: settings.fileReadCacheEnabled !== false,
    directoryReadCacheEnabled: settings.directoryReadCacheEnabled === true,
    queryExecutionCacheEnabled: settings.queryExecutionCacheEnabled === true,
    readOnlyOutputReuseEnabled: settings.readOnlyOutputReuseEnabled !== false,
    executionRoundBudget: normalizeExecutionRoundBudget(settings.executionRoundBudget),
    mcpServers: settings.mcpServers.map(server => server.transport === 'stdio' ? server : { ...server, headers: '' }),
  };
  persistentStorage.setItem(KEY, JSON.stringify(persisted));
  if ((previous.queryExecutionCacheEnabled && !persisted.queryExecutionCacheEnabled)
    || (previous.fileReadCacheEnabled && !persisted.fileReadCacheEnabled)
    || (previous.directoryReadCacheEnabled && !persisted.directoryReadCacheEnabled)
    || (!persisted.fileReadCacheEnabled && !persisted.directoryReadCacheEnabled && !persisted.queryExecutionCacheEnabled)) sessionFileCache.discard();
  window.dispatchEvent(new CustomEvent('codeghost:agent-settings', { detail: settings }));
}

export function normalizeExecutionRoundBudget(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(1, Math.min(200, Math.floor(value))) : 40;
}

export function newMcpServer(): McpServerConfig {
  return {
    id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '新 MCP Server',
    transport: 'stdio',
    endpoint: '',
    args: '',
    env: '',
    headers: '',
    authMode: 'headers',
    oauthClientId: '',
    oauthScopes: '',
    enabled: true,
    autoConnect: false,
  };
}

export function newLanguageServer(): LanguageServerConfig {
  return {
    id: `lsp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '新语言服务器',
    extensions: '',
    command: '',
    args: '',
    enabled: false,
  };
}

export function newUserSkill(): UserSkill {
  return {
    id: `skill-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '新 Skill',
    description: '',
    instructions: '',
    enabled: true,
  };
}

export function newUserCommand(): UserCommand {
  return {
    id: `command-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: 'command',
    description: '',
    prompt: '',
    enabled: true,
  };
}

export function newCustomAgent(): CustomAgentProfile {
  return {
    id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '新 Agent',
    description: '',
    instructions: '',
    providerId: '',
    model: '',
    reasoningLevel: 'inherit',
    allowedTools: [],
    skillIds: [],
    mcpServerIds: [],
    enabled: true,
    subagentEnabled: false,
    subagentMaxRounds: 4,
  };
}

export function newAgentHook(): AgentHook {
  return {
    id: `hook-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '新 Hook',
    event: 'task_complete',
    kind: 'command',
    command: '',
    httpMethod: 'POST',
    httpHeaders: '',
    mcpServerId: '',
    mcpToolName: '',
    mcpArguments: '',
    promptText: '',
    agentProfileId: '',
    timeoutSeconds: 30,
    failurePolicy: 'continue',
    enabled: false,
  };
}
