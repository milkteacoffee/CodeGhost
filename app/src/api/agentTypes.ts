// ══════════════════════════════════════════════════
// Agent 共享类型
// 从 agent.ts 拆出，供提示词、循环、计划模式等子模块共同引用，
// 避免它们互相 import 造成循环依赖。
// ══════════════════════════════════════════════════

import type { ChatContent, ChatMessage, ChatUsage } from './chat';
import type { AttachmentData } from './attachments';
import { isHighRiskTool, isReadOnlyTool, type ToolCall, type ToolResult } from './tools';
import type { PlanBlock, PlanStep, PowerLevel, SessionMemory, VerificationRecord } from '../data/types';
import type { ModelRouteTarget } from './providerConfig';
import type { ProviderFailoverEvent } from './providerFailover';
import type { PermissionPolicy } from './permissionPolicy';
import type { CheckpointSummary } from './checkpoint';
import type { HookExecution } from './hooks';
import type { SubAgentTask } from './subAgents';
import type { SubAgentBudget } from './subAgentBudget';
import type { BatchProgress } from './refactor';
import type { WorkspaceLease } from './workspaceAdmission';
import type { VerificationMemoryHint } from './verificationMemory';
import type { LocaleEnhancementConfig } from './localeEnhancement';
import { pendingVerificationCommands } from './verificationState';

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface AgentResponse {
  content: string;
  toolCalls?: AgentToolCall[];
  thinking?: string;
}

/** approve-all 表示本轮剩余步骤全部放行，不再逐个打断。 */
export type ApprovalDecision = 'approve' | 'reject' | 'approve-all' | 'timeout';

export interface ApprovalRequest {
  tool: ToolCall;
  summary: string;
  execution?: import('./commandBoundary').ExecutionNotice;
  highRisk: boolean;
  /** 此调用只能逐次批准，模式、allow 规则和「全部放行」都不能覆盖。 */
  mandatory?: boolean;
  forcePrompt?: boolean;
}

/** 计划模式产出的待确认计划。 */
export interface PlanDraft {
  contracts?: Array<Pick<PlanStep, 'acceptance' | 'paths' | 'checks' | 'dependsOn'>>;
  record?: PlanBlock;
  /** 计划说明正文。 */
  summary: string;
  /** 有序的执行步骤，界面上按序号逐步点亮。 */
  steps: string[];
}

export type PlanDecision =
  | { kind: 'approve' }
  | { kind: 'reject'; note?: string };

/** 自动压缩上下文后提供给界面的可观测信息。 */
export interface ContextCompaction {
  /** 摘要交接后开启新窗口，而非只释放一小段前缀。 */
  windowReset?: boolean;
  /**
   * `measuring` 在窗口预算算完、压缩前 Hook 开始之前发出，
   * 用于让界面从第一刻起就有真实阶段可展示（否则压缩的前半段仍是黑盒）。
   */
  status?: 'measuring' | 'started' | 'completed' | 'fallback' | 'failed';
  droppedMessages: number;
  beforeTokens: number;
  afterTokens: number;
}

export interface AgentOptions {
  /** @internal 宿主任务验证观察，不由模型参数创建或恢复。 */
  cacheTaskTracker?:import('./cacheTaskQualityStore').CacheTaskTracker;
  contextEpoch?: import('./contextEpoch').ContextEpoch;
  onContextEpoch?: (epoch: import('./contextEpoch').ContextEpoch | undefined) => void;
  /** @internal 每次admitted run重新建立，不从模型参数恢复执行状态。 */
  contextEpochState?: import('./contextEpoch').ContextEpochTracker;
  onActionPrompt?: (prompt: import('./actionPrompt').ActionPrompt) => Promise<string | undefined>;
  onRequestReceipt?: (event: import('./requestObservation').RequestObservation) => void;
  onInterruptedContext?: (messages: ChatMessage[]) => void;
  onContextUsage?: (usage: import('./contextUsage').ContextUsage) => void;
  taskUsageBudget?: import('./taskUsageBudget').TaskUsageBudget;
  onTaskBudgetExceeded?: import('./taskUsageBudget').TaskBudgetDecision;
  /** 内部用途标记，不由模型工具参数控制。 */
  usagePurpose?: 'development' | 'planning' | 'subagent' | 'review' | 'chat';
  audioAttachments?: readonly AttachmentData[];
  subAgentDepth?: number;
  subAgentBudget?: SubAgentBudget;
  subAgentExecutionBudget?: { maximumMs: number; maximumCommits: number };
  subAgentPaths?: string[];
  /** 宿主为一级只读调研分配的浏览身份，绑定派发时的面板授权，不向模型开放。 */
  webActor?: string;
  webDelegation?: () => boolean;
  isolatedSubAgent?: boolean;
  subAgentVerificationAllowed?: boolean;
  onBatchProgress?: (progress: BatchProgress) => void;
  /** 内部强制只读执行边界，禁止命令 Hook 和嵌套分发。 */
  readOnlySubAgent?: boolean;
  /** 宿主的只读上限；普通主任务也可只读，不能被保存的能力偏好提升。 */
  hostReadOnly?: boolean;
  /**
   * 本运行是子 Agent。与 readOnlySubAgent 的区别是语义不同：
   * 写子任务仍可编辑声明过的文件，但一样禁止再派生子任务，避免递归放大。
   */
  isSubAgent?: boolean;
  /** 内部父任务租约，仅只读子任务可继承，不能由模型参数指定。 */
  workspaceLease?: WorkspaceLease;
  onSubAgentUpdate?: (batchId: string, task: Readonly<SubAgentTask>) => void;
  /** 子任务真实执行阶段；仅宿主设置，不接受模型任务参数覆盖。 */
  onSubAgentStage?: (stage: import('./subAgentRecovery').SubAgentStage) => void;
  retryPlan?: PlanBlock;
  sessionId?: string;
  runId?: string;
  onPlanUpdate?: (plan: PlanBlock) => void;
  providerId: string;
  model: string;
  /** 用户手动选模时不套用架构/执行分工，已授权的故障切换仍然有效。 */
  useSelectedModel?: boolean;
  /** 发送入口已确认的 API Key，避免一次任务内重复读取系统凭据。 */
  apiKey?: string;
  systemPrompt?: string;
  /** 仅宿主分发使用：父系统提示已含项目约束与工具说明，避免子任务重复追加。 */
  compiledSystemPrompt?: boolean;
  /**
   * 中文文化增强配置（任务 N）。省略时完全按既有逻辑运行，不注入任何增强提示，
   * 因此不影响现有默认行为与测试。传入后，Agent 会按供应商/模型归属，在系统提示末尾
   * 追加一段中文语境增强片段（仅对需要的模型启用，国产模型默认不注入）。
   */
  localeEnhancement?: LocaleEnhancementConfig;
  /** 当前工作区中的 AGENTS.md / CLAUDE.md / .codeghost/rules.md。 */
  projectInstructions?: string;
  /** 复用宿主已读取的指令文件整理项目记忆，避免从混合系统提示反推规则。 */
  projectInstructionFiles?: import('./instructions').ProjectInstructionFile[];
  /** 文件修改前加载目标目录及父目录中的增量项目规则。 */
  scopedProjectRulesEnabled?: boolean;
  maxIterations?: number;
  /** 桌面宿主从本次直接提交的文本识别持续开发，按原权限与用量推进。 */
  longDevelopment?: {
    request: string;
    extendRounds: boolean;
    onStage?: (progress: import('./longDevelopment').LongDevelopmentProgress) => void;
  };
  /** 当前会话中已经完成的对话。系统提示由 Agent 自己添加，调用方不得传入 system 消息。 */
  history?: ChatMessage[];
  /**
   * 本会话的累积记忆（大压缩产物）。
   * 注入后置顶保护，不参与上下文裁剪——否则它会和小压缩的摘要一样被下一轮裁掉，
   * 早期信息仍会逐层流失，长对话照样用不下去。
   */
  sessionMemory?: SessionMemory;
  /**
   * 本会话最近的实际进展（改了哪些文件 / 跑了什么命令 / 验证结果）。
   * 纯规则提取、每轮注入并置顶保护：它回答「做到哪了」，是上下文连贯的关键，
   * 不能等到 200 轮大压缩才有——那时前 199 轮早就断片了。
   */
  workingState?: ChatMessage;
  projectFactDigest?: string;
  projectFactIndex?: import('./projectFactChecks').FactIndex;
  continuationState?: import('./continuationState').ContinuationState;
  resumeCheckpointId?: string;
  onContinuationState?: (state: import('./continuationState').ContinuationState) => void;
  onCheckpointFlush?: () => Promise<void>;
  /** 当前用户消息的多模态内容；展示文本仍由 runAgent 的第一个参数提供。 */
  userContent?: ChatContent;
  /**
   * 本次请求允许发送给模型的上下文上限（估算 token）。
   * 工具循环的每一轮都会重新按此上限保留最新且完整的消息。
   */
  maxContextTokens?: number;
  /** 开启思考时选择的深度。通过系统提示映射给所有兼容供应商。 */
  reasoningLevel?: PowerLevel;
  /** 自定义 Agent 的内置工具白名单；空或未设置表示全部。 */
  allowedTools?: string[];
  /** 声明式权限策略；省略时按工作区自动加载 .codeghost/permissions.json。 */
  permissionPolicy?: PermissionPolicy;
  enforcePolicyApprovals?: boolean;
  /**
   * 单次供应商尝试上限。子 Agent 必须设为 1：
   * 子任务失败本就该快速回传，不应把整条接入点消耗到熔断，殃及父任务。
   */
  subAgentAttempts?: number;
  /** 自定义 Agent 可调用的 MCP Server ID；空或未设置表示全部已连接服务。 */
  allowedMcpServerIds?: string[];
  /** 文件修改后，在结束前执行项目验收。 */
  autoVerifyAfterEdits?: boolean;
  /** 宿主保存本次任务固定的验收集合与修复额度。 */
  onPlatformVerification?: (record: VerificationResult) => void;
  /** 宿主传入未拼接附件、规则或 Hook 上下文的用户原始要求。 */
  workspaceDeliveryRequest?: string;
  /** 内部交付门；只读运行除外，false 不会绕过用户明确的写入请求。 */
  requireWorkspaceDelivery?: boolean;
  /** 当前会话工作区，仅用于隔离本机验证记忆；绝不会持久化明文路径。 */
  workspacePath?: string;
  /** 稳定项目根用于原任务身份；workspacePath 继续作为本轮文件/命令的相对路径基准。 */
  projectRootPath?: string;
  accessScope?: 'project' | 'machine';
  interactionMode?: 'chat' | 'execute';
  computerAllowed?: boolean;
  computerTarget?: string;
  /** 只保存在当轮内存中，不能落入会话、模型上下文或工具结果。 */
  executionGrant?: string;
  /**
   * 执行方式：
   * - plan：先只读调研并产出计划，用户批准后逐步确认每一个改动
   * - autoedit：只读与文件编辑直接执行，高风险操作（删除 / 提交 / 推送 / 执行命令）需要确认
   * - fullauto：全部直接执行
   */
  mode?: 'plan' | 'autoedit' | 'fullauto';
  /** @deprecated 请用 mode。保留是为了不破坏旧调用方。 */
  approvalPolicy?: 'plan' | 'autoedit' | 'fullauto';
  onStream?: (text: string) => void;
  /** 接收供应商返回的思考摘要；不支持该字段的模型不会伪造内容。 */
  onThinking?: (text: string) => void;
  /** 实时界面只接收本次请求的可见摘要，避免每次增量都重建所有轮次的文本。 */
  onCurrentThinking?: (text: string) => void;
  /** 较早上下文被安全摘要化后触发；界面用它提示用户。 */
  onContextCompacted?: (event: ContextCompaction) => void;
  /** 本次运行建立了回滚点时回调，供 UI 展示「可回滚」入口。 */
  onCheckpoint?: (checkpoint: CheckpointSummary) => void;
  /** 多模型路由阶段变化，用于界面展示实际使用的供应商与模型。 */
  onModelRoute?: (event: ModelRouteEvent) => void;
  onFailover?: (event: ProviderFailoverEvent) => void;
  onRetryWait?: (event: import('./retryWait').RetryWaitEvent) => void;
  onToolFormatRecovery?: (event: import('./toolFormatRecovery').ToolFormatRecoveryEvent) => void;
  onToolCall?: (tool: ToolCall, result: ToolResult) => void;
  onToolStart?: (tool: ToolCall) => void;
  onModelRequest?: (request?: { tools: string[]; providerId: string; model: string }) => void | Promise<void>;
  /** Hook 每次执行后的可观测结果，用于界面日志。 */
  onHook?: (result: HookExecution) => void;
  /** 返回 approve / approve-all 才会执行该工具；未提供时按拒绝处理，避免静默写盘。 */
  onApprovalRequest?: (request: ApprovalRequest) => Promise<ApprovalDecision>;
  /** 计划模式：计划就绪后等待用户决策。未提供时按拒绝处理，避免未确认就动手。 */
  onPlanReady?: (draft: PlanDraft) => Promise<PlanDecision>;
  /** 计划模式执行阶段：步骤推进回调（index 为计划步骤下标）。 */
  onPlanStep?: (index: number, status: 'doing' | 'done', evidence?: string) => void;
  /**
   * 取出任务运行期间追加的用户要求。调用方必须采用“读取即清空”语义；
   * Agent 会在下一次模型请求前接收，并在模型刚返回最终文本时再检查一次，避免遗漏竞态。
   */
  consumeSteeringMessages?: () => ChatContent[];
  signal?: AbortSignal;
}

export interface ModelRouteEvent extends ModelRouteTarget {
  phase: 'architect' | 'executor';
  status: 'started' | 'completed' | 'failed';
  error?: string;
  tier?: 'cheap' | 'selected';
  reason?: string;
}

export interface ModelRouteUsage extends ModelRouteTarget, ChatUsage {
  phase: 'architect' | 'executor' | 'compaction';
}

export interface AgentRunResult {
  requestCosts?: import('./requestCosts').RequestCosts;
  /** 主工具循环内的实际缓存/回灌统计；避免字符不是供应商计费token。 */
  toolCacheStats?: import('./toolResultCache').CacheStats;
  continuationState?: import('./continuationState').ContinuationState;
  delivery?: import('./taskDelivery').WorkspaceDelivery;
  planIncomplete?: boolean;
  planningFailed?: boolean;
  stalled?: boolean;
  budgetExhausted?: boolean;
  longDevelopment?: import('./longDevelopment').LongDevelopmentResult;
  /**
   * 最终总结请求失败的原因。非空表示本轮没有拿到模型总结，
   * 完成判定必须据此保持未完成，不能因为工具都执行完了就算完成。
   */
  summaryFailure?: string;
  /** 本轮仍有未成功恢复的文件编辑，不得标记任务完成。 */
  editIncomplete?: boolean;
  /** 普通命令失败尚未通过同一命令成功重跑，不得标记任务完成。 */
  commandIncomplete?: boolean;
  commandWarnings?: number;
  commandExecutionPending?: boolean;
  commandApprovalPending?: boolean;
  /** 已收到未能确认实际副作用的命令或 MCP 回执。 */
  operationOutcomeUnknown?: boolean;
  text: string;
  /** 本次 Agent 运行中供应商返回的可展示思考摘要。 */
  thinking: string;
  providerId: string;
  model: string;
  usage: ChatUsage;
  /** 按实际路由拆分的用量，避免多模型任务把全部费用误记到最终模型。 */
  usageByRoute: ModelRouteUsage[];
  /** 最后一轮实际发送给模型的上下文大小；优先使用服务端报告，缺失时使用本地估算。 */
  contextTokens: number;
  contextMessages?: ChatMessage[];
  switched: boolean;
  toolCalls: number;
  /** 来自工具执行结果的成功次数；旧记录缺失时不作为子任务完成证据。 */
  successfulToolCalls?: number;
  rejectedCalls: number;
  mutated: boolean;
  /** 计划模式下产出的计划（无论是否被批准）。 */
  plan?: PlanDraft;
  planApproved?: boolean;
  planRejected?: boolean;
  verification?: VerificationResult;
}

export interface VerificationResult extends VerificationRecord {}

export const MAX_VERIFICATION_REPAIR_ROUNDS = 3;
export const MAX_COMMAND_RECOVERY_ROUNDS = 2;

/** 普通命令失败时生成的恢复提示；工具结果本身仍通过消息回灌，提示只负责阻止口头完成。 */
export function buildCommandRecoveryPrompt(commandFailureSummary: string): string {
  return '<command_failure_recovery_required>\n' +
    '普通命令执行失败后应先自动诊断和有界恢复，而非让用户代为执行或直接判定项目失败。根据上一条 exec_command 的真实退出码和 stdout/stderr 定位根因；只有确认可安全重试且已有授权时，才用相同 cmd、args、cwd 复核。含删除、发布、转账、安装等副作用的命令禁止盲目重放。纯文件读取可改用 read_file/read_files 或其他纯读入口读取相同完整文件，客户端核对目标和完整结果后才能记为已恢复；无关成功或仅片段读取不能清除失败。缺少命令时先探测已有环境，不要原样重试不存在的命令；Windows 的 npm/npx/pnpm/yarn 仅在入口未能启动时，可改用对应 .cmd wrapper，必须保持参数和工作目录一致并实际成功。真实测试失败不适用入口替换销账。不要修改测试掩盖错误，不重试权限拒绝、用户取消，不提权、全局安装或绕过策略；无法继续时说明执行阻塞与未完成风险。失败记录摘要：' +
    commandFailureSummary + '\n</command_failure_recovery_required>';
}

export function buildVerificationExecutionRecoveryPrompt(verification: VerificationResult): string {
  return '<verification_execution_recovery_required>\n验证命令未能启动，这是执行环境问题，不是项目测试失败。' +
    '请在已有授权内自动检查 command_exists、detect_toolchains、项目脚本和已有环境，修复调用方式后实际复验，不要让用户代为执行。' +
    '保持检查参数和工作目录不变；Windows 的 npm/npx/pnpm/yarn 入口缺失时可使用对应 .cmd wrapper。' +
    '不得用其他检查或版本查询代替，不得擅自安装、提权或绕过用户拒绝。恢复次数有限，仍不可用时明确标为未验证，不宣称项目失败或通过。\n' +
    pendingVerificationCommands(verification) + '\n</verification_execution_recovery_required>';
}

/** 校验失败时生成的修复提示。历史线索只作定位参考，不改变本次失败事实。 */
export function buildVerificationRepairPrompt(verification: VerificationResult, history: VerificationMemoryHint[] = []): string {
  const evidence = [
    ...(verification.failedTests || []).map(name => `- 失败测试：${name}`),
    ...(verification.diagnosticPreview || []).map(item => `- 诊断：${item}`),
  ].slice(0, 8);
  const historyText = history.length ? '\n该工作区历史验证线索（仅作定位参考，仍需读取当前代码确认）：\n' + history.map(item =>
    `- ${item.command} 曾在 ${item.attempts} 次验证后通过${item.resolutionFiles.length ? `；当时涉及：${item.resolutionFiles.join('、')}` : ''}`,
  ).join('\n') + '\n' : '\n';
  return '<verification_failed>\n上一次修改后验证失败，不能直接宣称任务完成。' +
    `这是第 ${verification.attempts || 1} 次验证，命令：${verification.command || '未知'}，退出码：${verification.exitCode ?? '未知'}。\n` +
    `${evidence.length ? `${evidence.join('\n')}\n` : ''}${historyText}` +
    `${pendingVerificationCommands(verification)}\n` +
    '请读取相关代码和测试定位根因，修改后用相同 cmd、args、cwd 重跑上述检查，逐项解决失败；其他命令通过不能覆盖它们。不要通过跳过检查或修改验收预期掩盖失败。若无法安全修复，请明确说明阻塞原因和当前失败证据。\n</verification_failed>';
}

/** 依据执行模式判定某个工具是否需要用户确认。 */
export function needsApproval(name: string, policy: 'plan' | 'autoedit' | 'fullauto'): boolean {
  if (name === 'write_knowledge') return true;
  if (policy === 'fullauto') return false;
  if (isReadOnlyTool(name)) return false;
  if (policy === 'plan') return true;
  return isHighRiskTool(name);
}
