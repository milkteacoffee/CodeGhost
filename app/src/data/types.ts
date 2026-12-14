// ══════════════════════════════════════════════════
// CodeGhost · 数据模型类型定义
// ══════════════════════════════════════════════════

export type Mode = 'work';
export type SideTab = 'sessions' | 'tasks' | 'history';
export type ReviewTab = 'changes' | 'git' | 'commits';
export type ExecMode = 'plan' | 'autoedit' | 'fullauto';
export type InteractionMode = 'chat' | 'execute';
/** 原生工具授权只能由宿主签发；不属于模型可指定的工具参数。 */
export type NativeExecutionMode = ExecMode | { grant: string; readOnly?: boolean };
/** 由快到慢的 Agent 思考强度。 */
export type PowerLevel = '低' | '中' | '高' | '超高' | '最高' | '极限';

export interface DiffRow {
  t: 'hunk' | 'ctx' | 'add' | 'del';
  code: string;
}

export interface DiffFile {
  key: string;
  badge: 'M' | 'A' | 'D';
  add: number;
  del: number;
  rows: DiffRow[];
}

export interface StepItem {
  s: 'done' | 'doing' | 'todo';
  text: string;
}

export interface TaskSnapshot {
  workspaceIdentity: string;
  files: Array<{ path: string; fingerprint: string }>;
}

export type PlanCheck =
  | { kind: 'file_contains'; path: string; text: string }
  | { kind: 'file_exists' | 'file_absent'; path: string }
  | { kind: 'command'; cmd: string; args: string[] };

/** 执行计划中的单个步骤，状态与界面图标一一对应。 */
export interface PlanStep {
  paths?: string[];
  checks?: PlanCheck[];
  /** 模型报告的完成说明，不代表独立验收。 */
  evidence?: string;
  id: string;
  text: string;
  acceptance?: string;
  reportedStatus?: 'doing' | 'done';
  failureReason?: string;
  dependsOn?: string[];
  evidenceRefs?: Array<{ id: string; attemptId: string; tool: string; status: 'passed' | 'failed'; summary: string }>;
  s: 'done' | 'doing' | 'todo' | 'skipped';
}

/**
 * 计划模式产出的可审批计划。
 * 只存纯数据，会随会话一起持久化到 localStorage。
 */
export interface PlanBlock {
  planId?: string;
  sessionId?: string;
  workspace?: string;
  runId?: string;
  attemptId?: string;
  parentAttemptId?: string;
  safety?: { baseline: TaskSnapshot; current: TaskSnapshot; blockedReason?: string };
  attempts?: Array<{ attemptId: string; parentAttemptId?: string; runId: string; status: 'pending' | 'running' | 'interrupted' | 'done'; stepIds: string[]; reason?: string; budget?: number; toolCalls?: number; startedAt?: string; endedAt?: string; baseline?: TaskSnapshot; finalSnapshot?: TaskSnapshot }>;
  /** 计划正文说明，展示在步骤列表上方。 */
  summary: string;
  steps: PlanStep[];
  status: 'drafting' | 'pending' | 'approved' | 'rejected' | 'interrupted' | 'done';
  /** 用户拒绝或修改计划时的备注，会回传给 Agent。 */
  note?: string;
}

export interface ToolRow {
  icon: 'read' | 'edit' | 'add';
  text?: string;
  path?: string;
  add?: string;
  del?: string;
}

/** 本次模型回复的服务端用量；没有返回用量时由 Agent 使用本地估算补齐。 */
export interface MessageUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  estimated?: boolean;
}

/**
 * Agent 对工作区验证命令的结构化结果。
 * 该记录只描述命令与摘要诊断，不包含完整终端输出或凭据。
 */
export interface VerificationCheck {
  /** Scope from an approved acceptance contract, never inferred from a model's success text. */
  evidenceScope?: { runId: string; paths: string[]; basis: 'approved-plan' | 'declared-subtask' | 'platform-discovery'; recordedAt: string };
  /** Host-observed content identity; a Git HEAD alone does not cover dirty files. */
  codeVersion?: import('../api/workspaceVersion').WorkspaceCodeVersion;
  /** 不含可执行参数的历史身份，用于脱敏后的精确复验。 */
  identityDigest?: string;
  status: 'passed' | 'failed' | 'not-run';
  failureKind?: 'environment';
  command?: string;
  cmd?: string;
  args?: string[];
  cwd?: string;
  exitCode?: number | null;
  diagnosticCount?: number;
  testFailureCount?: number;
  failedTests?: string[];
  diagnosticPreview?: string[];
  attempts?: number;
  repairRounds?: number;
}

export interface VerificationRecord extends VerificationCheck {
  /** 宿主已观察到写入，须通过固定检查合同才能交付；跨续办保留。 */
  writeGateRequired?: true;
  checks?: VerificationCheck[];
  /** Local platform-selected check set carried with the same task across runs. */
  platformChecks?: true;
  /** 宿主发现的命令集合，不包含任务单独追加的检查。 */
  discoveryDigest?: string;
}

export interface Message {
  actionPrompt?: import('../api/actionPrompt').ActionPromptRecord;
  /** 较早正文的内容寻址页面引用；加载后用原消息替换，绝不以占位符发送给模型。 */
  historyRef?: import('../api/historyTypes').HistoryReference;
  id?: string;
  runId?: string;
  /** 本轮文件修改前快照的身份，只用于同项目中的显式差异查看。 */
  checkpointRunId?: string;
  /** 快照存储的稳定项目根，与本轮命令和产物的工作目录分别记录。 */
  checkpointWorkspacePath?: string;
  /** 成果实际生成的目录；切换会话目录不重新解释旧产物路径。 */
  taskWorkspacePath?: string;
  createdAt?: string;
  editedFromMessageId?: string;
  references?: Array<{ sessionId: string; messageId: string; runId?: string; block: 'text'; text: string; role?: 'user' | 'assistant'; context?: 'history' }>;
  t: 'user' | 'agent' | 'steps' | 'tools' | 'done' | 'text' | 'error' | 'thinking' | 'plan' | 'activity';
  /** 停止未确认的本地历史事实；不恢复进程控制或工作区授权。 */
  stopRecord?: import('../api/desktopFailure').DesktopStopRecord;
  /** 本轮真实操作的有界时间线，重启后不恢复执行。 */
  activity?: import('../api/agentActivity').RunActivity;
  text?: string;
  time?: string;
  intro?: string;
  steps?: StepItem[];
  rows?: ToolRow[];
  plan?: PlanBlock;
  /** 模型供应商主动返回的可展示思考摘要，不代表客户端推测的隐藏思维。 */
  thinking?: string;
  contextMessages?: import('../api/chat').ChatMessage[];
  /** 本次模型回复累计消耗的输入/输出 token。 */
  usage?: MessageUsage;
  requestCosts?: import('../api/requestCosts').RequestCosts;
  usageByRoute?: Array<MessageUsage & { providerId: string; model: string; phase: 'architect' | 'executor' | 'compaction' }>;
  /** 从开始请求到模型循环结束的耗时。 */
  durationMs?: number;
  longDevelopment?: import('../api/longDevelopment').LongDevelopmentResult;
  /** 本次回复对应的独立验证证据；模型文字不能覆盖该状态。 */
  verification?: VerificationRecord;
  delivery?: import('../api/taskDelivery').WorkspaceDelivery;
  /** 执行中断或最终说明失败事实；只供展示，不恢复执行或授予权限。 */
  taskInterruption?: import('../api/taskOutcome').TaskInterruption;
  commandWarnings?: number;
  partialResponse?: boolean;
  /**
   * 本轮任务成果（改动文件 / 命令 / 验证）。
   * 在任务完成时从活动时间线投影一次并随消息落盘，避免每次渲染都重算，
   * 也避免为了展示成果再读一遍活动记录。
   */
  artifacts?: import('../api/artifacts').TaskArtifact[];
  /**
   * 本轮上下文压缩的最终进度快照。
   * 只在压缩真正完成时写入；运行中的进度由界面状态驱动，不落盘。
   */
  compaction?: import('../api/compactionProgress').CompactionProgress;
  /** 工具卡是否仍处于实时增长状态（调研 / 执行进行中）。 */
  live?: boolean;
  attachments?: Array<{ name: string; kind: 'text' | 'image' | 'video' | 'audio'; size: number; notice?: string; preview?: string; resourceId?: string }>;
}

export interface SessionFile {
  key: string;
  name: string;
  badge: 'M' | 'A' | 'D';
  add: string;
  del: string;
  staged?: boolean;
  unstaged?: boolean;
}

/**
 * 会话级累积记忆：大压缩的产物。
 *
 * 与工作区长期记忆（跨会话的项目约定）不同，它只属于这一个会话，
 * 只替代发送给模型的历史前缀，不删除本地消息。
 */
export interface SessionMemory {
  /** 已完成交接并开启新上下文窗口；coveredMessages之前的原文不再自动回放。 */
  windowReset?: boolean;
  beforeTokens?: number;
  inputBudget?: number;
  coveredMessages?: number;
  throughMessageId?: string;
  /** 累积压缩后的正文（模型产出，保留目标、决策、路径、验证结果、未解决问题）。 */
  text: string;
  /** 生成这份记忆时已累计的轮次。 */
  turnAt: number;
  /** 最近一次更新时间（ISO）。 */
  updatedAt: string;
  /**
   * 最近一次大压缩是否为降级产物：模型不可用、超时或返回空时，
   * 会退化成机械折叠，此时正文可能遗漏细节。界面如实标记，不粉饰。
   */
  degraded?: boolean;
  /** 已折叠进记忆的历史消息条数，用于界面说明这次压缩释放了多少上下文。 */
  foldedMessages?: number;
  failedAtTurn?: number;
  failureCount?: number;
}

export interface Session {
  /** 宿主实际提交上下文后保存的身份，不授予权限或证明缓存命中。 */
  contextEpoch?: import('../api/contextEpoch').ContextEpoch;
  interactionMode?: InteractionMode;
  accessScope?: 'project' | 'machine';
  computerAllowed?: boolean;
  listOrder?: number;
  pendingTasks?: import('../api/pendingTaskQueue').PendingTask[];
  taskExecution?: import('../api/taskExecutionConfig').TaskExecutionConfig;
  contextUsage?: import('../api/contextUsage').ContextUsage;
  recordedUsage?: import('../api/contextUsage').RecordedSessionUsage;
  memoryRecall?: import('../api/memoryRecall').MemoryRecallSnapshot;
  /** 已回填明确规则的原始历史位置，不是模型生成的记忆。 */
  ruleCapture?: { through: number; anchor: string };
  skillCandidates?: import('../api/skillLearning').LearnedSkillCandidate[];
  /** null 是明确新任务的边界，不能重新从旧消息复活失败。 */
  continuationState?: import('../api/continuationState').ContinuationState | null;
  id: string;
  createdAt?: string;
  updatedAt?: string;
  /** 累计的对话轮次（用户消息数）。 */
  turnCount?: number;
  /** 本会话的累积记忆（大压缩产物），置顶注入且不会被小压缩裁掉。 */
  memory?: SessionMemory;
  /** 最近一轮任务开始与结束时间，用于统一任务中心排序和耗时展示。 */
  startedAt?: string;
  completedAt?: string;
  /** 后台任务完成后保持提醒，直到用户打开该会话。 */
  attention?: boolean;
  /** 归档后保留完整对话，但从活动会话与任务列表移入历史。 */
  archivedAt?: string;
  /** 复制会话时记录来源，形成轻量会话分支。 */
  parentSessionId?: string;
  /** 每个会话独立绑定的本地工作区，不再使用顶栏全局目录。 */
  workspacePath?: string;
  /** 稳定项目身份；workspacePath 是本轮工作目录，项目内切目录不重绑定原任务证据。 */
  projectRootPath?: string;
  workspaceKind?: 'default' | 'project';
  title: string;
  model: string;
  agentId?: string;
  time: string;
  status: 'run' | 'done' | 'pending' | 'err';
  badge: [string, string];
  meta: string;
  chips: string[];
  agentReply?: string;
  /** 当前会话正在生成但尚未落为正式消息的流式文本。 */
  streamText?: string;
  /** 当前会话正在生成的可展示思考摘要。 */
  streamThinking?: string;
  /** 最近一次任务的独立验证证据，用于重启后恢复状态投影。 */
  lastVerification?: VerificationRecord;
  messages: Message[];
  files: SessionFile[];
}

export interface Provider {
  id: string;
  grp: string;
  name: string;
  type: 'official' | 'relay' | 'local';
  on: boolean;
  icon: string;
  desc: string;
  base?: string;
  models: string[];
  color?: string;
  /** 官方 API 的固定请求地址；中转站由用户填写 Base URL。 */
  endpoint?: string;
  /** 配置页链接，便于用户获取密钥。 */
  consoleUrl?: string;
  /** 是否需要 Anthropic 原生协议。 */
  protocol?: 'anthropic' | 'openai' | 'gemini';
  /** 实时模型目录中用于写代码模型排序的有序匹配规则。 */
  codingPrefer?: readonly RegExp[];
  /** 实时模型目录中用于日常模型排序的有序匹配规则；不代表已验证价格。 */
  economyPrefer?: readonly RegExp[];
  /** 切换到该供应商时默认使用的旗舰模型。 */
  flagshipModel?: string;
}
