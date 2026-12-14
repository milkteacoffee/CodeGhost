import type { Message, PlanBlock, Session, SessionMemory, StepItem, ToolRow, VerificationRecord } from '../data/types';
import { restoreActivity } from './activityPersistence';
import { restoreActionPrompt } from './actionPrompt';
import { redactCredentialData } from './credentialRedaction';
import { restoreDesktopStopRecord } from './desktopFailure';
import { parsePortableMemory, portableCount } from './portableMemory';
import { validContextMessages } from './sessionContextReplay';
import { replayStart, sessionReplayMemory } from './sessionHistory';
import { restoreRequestCosts } from './requestCosts';
import { restoreLongDevelopment } from './longDevelopment';

const FORMAT = 'codeghost-session';
const VERSION = 1;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGES = 500;
const MAX_MESSAGE_TEXT = 128 * 1024;

export interface PortableSessionData {
  title: string;
  model: string;
  sourceWorkspace: string;
  time: string;
  meta: string;
  turnCount?: number;
  memory?: SessionMemory;
  lastVerification?: VerificationRecord;
  messages: Message[];
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function limitedString(value: unknown, limit: number, field: string, required = false): string {
  if (typeof value !== 'string') {
    if (required) throw new Error(`会话文件缺少${field}`);
    return '';
  }
  if (byteLength(value) > limit) throw new Error(`${field}超过导入上限`);
  return value;
}

function normalizeVerification(value: unknown, includeChecks = true): VerificationRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  const status = row.status === 'passed' || row.status === 'failed' || row.status === 'not-run' ? row.status : undefined;
  if (!status) return undefined;
  const count = (item: unknown) => typeof item === 'number' && Number.isFinite(item) && item >= 0 ? Math.floor(item) : undefined;
  const list = (item: unknown, field: string) => Array.isArray(item)
    ? item.slice(0, 8).map(value => limitedString(value, 8 * 1024, field)).filter(Boolean)
    : undefined;
  return {
    status,
    failureKind: status === 'not-run' && row.failureKind === 'environment' ? 'environment' : undefined,
    command: limitedString(row.command, 8 * 1024, '验证命令') || undefined,
    cmd: limitedString(row.cmd, 8 * 1024, '验证程序') || undefined,
    cwd: limitedString(row.cwd, 8 * 1024, '验证目录') || undefined,
    args: Array.isArray(row.args) ? row.args.slice(0, 256).map(item => limitedString(item, 8 * 1024, '验证参数')) : undefined,
    checks: includeChecks && Array.isArray(row.checks) ? row.checks.slice(0, 512)
      .map(item => normalizeVerification(item, false)).filter((item): item is VerificationRecord => Boolean(item)) : undefined,
    exitCode: typeof row.exitCode === 'number' && Number.isFinite(row.exitCode) ? Math.floor(row.exitCode) : row.exitCode === null ? null : undefined,
    diagnosticCount: count(row.diagnosticCount),
    testFailureCount: count(row.testFailureCount),
    failedTests: list(row.failedTests, '失败测试'),
    diagnosticPreview: list(row.diagnosticPreview, '验证诊断'),
    attempts: count(row.attempts),
    repairRounds: count(row.repairRounds),
  };
}

function normalizeSteps(value: unknown): StepItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length > 100) throw new Error('步骤数量超过导入上限');
  return value.map((item): StepItem => {
    if (!item || typeof item !== 'object') throw new Error('步骤格式无效');
    const row = item as Record<string, unknown>;
    const s = row.s === 'done' || row.s === 'doing' || row.s === 'todo' ? row.s : 'todo';
    return { s, text: limitedString(row.text, 4 * 1024, '步骤内容', true) };
  });
}

function normalizeRows(value: unknown): ToolRow[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length > 200) throw new Error('工具活动数量超过导入上限');
  return value.map((item): ToolRow => {
    if (!item || typeof item !== 'object') throw new Error('工具活动格式无效');
    const row = item as Record<string, unknown>;
    const icon = row.icon === 'edit' || row.icon === 'add' ? row.icon : 'read';
    return {
      icon,
      text: limitedString(row.text, 8 * 1024, '工具说明'),
      path: limitedString(row.path, 8 * 1024, '工具路径'),
      add: limitedString(row.add, 128, '新增统计'),
      del: limitedString(row.del, 128, '删除统计'),
    };
  });
}

function normalizePlan(value: unknown): PlanBlock | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.steps) || row.steps.length > 100) throw new Error('执行计划步骤无效或超限');
  const settled = row.status === 'done' || row.status === 'rejected' || row.status === 'interrupted';
  return {
    planId: limitedString(row.planId, 256, '计划 ID') || undefined,
    sessionId: limitedString(row.sessionId, 256, '计划会话 ID') || undefined,
    workspace: limitedString(row.workspace, 32 * 1024, '计划原目录') || undefined,
    runId: limitedString(row.runId, 256, '计划轮次 ID') || undefined,
    attemptId: limitedString(row.attemptId, 256, '尝试 ID') || undefined,
    parentAttemptId: limitedString(row.parentAttemptId, 256, '父尝试 ID') || undefined,
    attempts: Array.isArray(row.attempts) ? row.attempts.slice(0, 100).map(item => {
      if (!item || typeof item !== 'object') throw new Error('尝试记录无效');
      const attempt = item as Record<string, unknown>;
      return { attemptId: limitedString(attempt.attemptId, 256, '尝试 ID', true), parentAttemptId: limitedString(attempt.parentAttemptId, 256, '父尝试 ID') || undefined, runId: limitedString(attempt.runId, 256, '尝试轮次', true), status: attempt.status === 'done' ? 'done' as const : 'interrupted' as const, reason: limitedString(attempt.reason, 8192, '尝试原因') || '导入仅恢复记录，不恢复审批或执行', stepIds: Array.isArray(attempt.stepIds) ? attempt.stepIds.slice(0, 100).map(id => limitedString(id, 256, '步骤 ID', true)) : [] };
    }) : undefined,
    summary: limitedString(row.summary, 32 * 1024, '计划说明', true),
    status: settled ? row.status as 'done' | 'rejected' | 'interrupted' : 'rejected',
    note: settled
      ? limitedString(row.note, 8 * 1024, '计划备注') || undefined
      : '这是导入的历史计划，未恢复原审批和执行状态。',
    steps: row.steps.map((item, index) => {
      if (!item || typeof item !== 'object') throw new Error('执行计划步骤格式无效');
      const step = item as Record<string, unknown>;
      const status = step.s === 'done' || step.s === 'todo' || step.s === 'skipped' ? step.s : 'skipped';
      return {
        id: limitedString(step.id, 256, '计划步骤 ID') || String(index + 1),
        text: limitedString(step.text, 8 * 1024, '计划步骤内容', true),
        evidence: limitedString(step.evidence, 16 * 1024, '步骤完成说明') || undefined,
        acceptance: limitedString(step.acceptance, 8192, '验收条件') || undefined,
        failureReason: limitedString(step.failureReason, 8192, '失败原因') || undefined,
        reportedStatus: step.reportedStatus === 'done' || step.reportedStatus === 'doing' ? step.reportedStatus : undefined,
        dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn.slice(0, 100).map(id => limitedString(id, 256, '依赖步骤', true)) : undefined,
        evidenceRefs: Array.isArray(step.evidenceRefs) ? step.evidenceRefs.slice(-100).map(item => {
          if (!item || typeof item !== 'object') throw new Error('验收证据无效');
          const ref = item as Record<string, unknown>;
          return { id: limitedString(ref.id, 256, '证据 ID', true), attemptId: limitedString(ref.attemptId, 256, '证据尝试 ID', true), tool: limitedString(ref.tool, 256, '证据工具', true), status: ref.status === 'passed' ? 'passed' as const : 'failed' as const, summary: limitedString(ref.summary, 8192, '证据摘要') };
        }) : undefined,
        s: status,
      };
    }),
  };
}

function normalizeMessage(value: unknown): Message | null {
  if (!value || typeof value !== 'object') throw new Error('会话消息格式无效');
  const row = value as Record<string, unknown>;
  if (row.t === 'thinking') return null;
  const allowed = ['user', 'agent', 'steps', 'tools', 'done', 'text', 'plan', 'activity', 'error'];
  if (typeof row.t !== 'string' || !allowed.includes(row.t)) throw new Error('会话包含未知消息类型');
  const activity = restoreActivity(row.activity);
  if (row.t === 'activity' && !activity) throw new Error('开发过程记录格式无效');
  const attachments = Array.isArray(row.attachments) ? row.attachments.slice(0, 20).map(item => {
    if (!item || typeof item !== 'object') throw new Error('附件记录格式无效');
    const attachment = item as Record<string, unknown>;
    return {
      name: limitedString(attachment.name, 1024, '附件名称', true),
      kind: attachment.kind === 'image' ? 'image' as const : attachment.kind === 'video' ? 'video' as const
        : attachment.kind === 'audio' ? 'audio' as const : 'text' as const,
      notice: typeof attachment.notice === 'string' ? attachment.notice.slice(0, 1000) : undefined,
      size: typeof attachment.size === 'number' && Number.isFinite(attachment.size) && attachment.size >= 0 ? attachment.size : 0,
    };
  }) : undefined;
  const usage = row.usage && typeof row.usage === 'object'
    ? (() => {
      const raw = row.usage as Record<string, unknown>;
      const inputTokens = typeof raw.inputTokens === 'number' && Number.isFinite(raw.inputTokens) && raw.inputTokens >= 0 ? Math.floor(raw.inputTokens) : 0;
      const outputTokens = typeof raw.outputTokens === 'number' && Number.isFinite(raw.outputTokens) && raw.outputTokens >= 0 ? Math.floor(raw.outputTokens) : 0;
      const cacheCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= inputTokens ? value : undefined;
      const read = cacheCount(raw.cacheReadTokens), write = cacheCount(raw.cacheWriteTokens);
      return { inputTokens, outputTokens, ...(read === undefined ? {} : { cacheReadTokens: read }), ...(write === undefined ? {} : { cacheWriteTokens: write }),
        ...(raw.estimated === true ? { estimated: true } : {}) };
    })()
    : undefined;
  const durationMs = typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs >= 0
    ? Math.min(86_400_000, Math.floor(row.durationMs))
    : undefined;
  return {
    t: row.t === 'agent' ? 'text' : row.t as Message['t'],
    actionPrompt: restoreActionPrompt(row.actionPrompt),
    id: limitedString(row.id, 256, '消息 ID') || undefined,
    runId: limitedString(row.runId, 256, '轮次 ID') || undefined,
    createdAt: typeof row.createdAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(row.createdAt) && Number.isFinite(Date.parse(row.createdAt)) ? row.createdAt : undefined,
    editedFromMessageId: limitedString(row.editedFromMessageId, 256, '编辑来源 ID') || undefined,
    references: Array.isArray(row.references) ? row.references.slice(0, 20).map(item => {
      if (!item || typeof item !== 'object') throw new Error('引用格式无效');
      const ref = item as Record<string, unknown>;
      if (ref.block !== 'text') throw new Error('引用内容块无效');
      return { sessionId: limitedString(ref.sessionId, 256, '引用会话', true), messageId: limitedString(ref.messageId, 256, '引用消息', true), runId: limitedString(ref.runId, 256, '引用轮次') || undefined, block: 'text' as const, text: limitedString(ref.text, MAX_MESSAGE_TEXT, '引用正文', true),
        ...(ref.role === 'user' || ref.role === 'assistant' ? { role: ref.role } : {}),
        ...(ref.context === 'history' ? { context: 'history' as const } : {}) };
    }) : undefined,
    text: limitedString(row.text, MAX_MESSAGE_TEXT, '消息正文') || undefined,
    partialResponse: (row.t === 'text' || row.t === 'agent') && row.partialResponse === true ? true : undefined,
    stopRecord: row.t === 'error' ? restoreDesktopStopRecord(row.stopRecord) : undefined,
    time: limitedString(row.time, 128, '消息时间') || undefined,
    intro: limitedString(row.intro, 32 * 1024, '步骤说明') || undefined,
    steps: normalizeSteps(row.steps),
    rows: normalizeRows(row.rows),
    plan: normalizePlan(row.plan),
    thinking: limitedString(row.thinking, MAX_MESSAGE_TEXT, '思考过程') || undefined,
    contextMessages: row.contextMessages === undefined ? undefined : validContextMessages(row.contextMessages)
      ? structuredClone(row.contextMessages) : (() => { throw new Error('会话工具上下文格式无效'); })(),
    commandWarnings: typeof row.commandWarnings === 'number' && Number.isSafeInteger(row.commandWarnings) && row.commandWarnings >= 0 ? row.commandWarnings : undefined,
    usage,
    usageByRoute: Array.isArray(row.usageByRoute) ? row.usageByRoute.slice(0, 64).filter(item => item && typeof item === 'object').map(item => {
      const raw = item as Record<string, unknown>;
      const tokens = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
      return {
        providerId: limitedString(raw.providerId, 256, '供应商'),
        model: limitedString(raw.model, 256, '模型'),
        phase: raw.phase === 'architect' ? 'architect' as const : raw.phase === 'compaction' ? 'compaction' as const : 'executor' as const,
        inputTokens: tokens(raw.inputTokens), outputTokens: tokens(raw.outputTokens),
      };
    }) : undefined,
    durationMs,
    longDevelopment: restoreLongDevelopment(row.longDevelopment),
    verification: normalizeVerification(row.verification),
    requestCosts: restoreRequestCosts(row.requestCosts),
    activity,
    live: false,
    attachments,
  };
}

export function portableSessionFileName(title: string): string {
  const value = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 80);
  return `${value || 'CodeGhost-会话'}.codeghost-session.json`;
}

export function sessionToPortableJson(session: Session): string {
  if (session.messages.some(message => message.historyRef)) throw new Error('请先按页读取完整历史，再导出便携会话');
  session = redactCredentialData(session);
  const replayMemory = sessionReplayMemory(session.messages, session.memory);
  const covered = replayStart(session.messages, replayMemory);
  const through = session.messages.slice(0, covered).filter(message => message.t !== 'thinking');
  const messages = session.messages.filter(message => message.t !== 'thinking');
  const portableCovered = through.length > 0 && (through.length < messages.length
    || through.length === messages.length && replayMemory?.windowReset) ? through.length : undefined;
  const memory = replayMemory?.text && (!covered || portableCovered) ? { ...replayMemory, coveredMessages: portableCovered,
    throughMessageId: portableCovered ? through.at(-1)?.id : undefined } : undefined;
  const content = JSON.stringify({
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    session: {
      title: session.title,
      model: session.model,
      sourceWorkspace: session.workspacePath || '',
      time: session.time,
      meta: session.meta,
      turnCount: session.turnCount,
      memory,
      lastVerification: session.lastVerification,
      messages: messages.map(message => ({ ...message, live: false, activity: restoreActivity(message.activity),
        stopRecord: message.t === 'error' ? restoreDesktopStopRecord(message.stopRecord) : undefined })),
    },
  }, null, 2);
  if (byteLength(content) > MAX_TEXT_BYTES) throw new Error('结构化会话超过 4 MB 本地迁移上限');
  parsePortableSession(content);
  return content;
}

export function parsePortableSession(content: string): PortableSessionData {
  if (byteLength(content) > MAX_TEXT_BYTES) throw new Error('结构化会话超过 4 MB 本地迁移上限');
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { throw new Error('结构化会话不是有效 JSON'); }
  if (!parsed || typeof parsed !== 'object') throw new Error('结构化会话格式无效');
  const root = parsed as Record<string, unknown>;
  if (root.format !== FORMAT || root.version !== VERSION) throw new Error('不支持的 CodeGhost 会话格式或版本');
  if (!root.session || typeof root.session !== 'object') throw new Error('结构化会话缺少会话数据');
  const session = root.session as Record<string, unknown>;
  if (!Array.isArray(session.messages) || session.messages.length > MAX_MESSAGES) {
    throw new Error(`结构化会话消息无效或超过 ${MAX_MESSAGES} 条上限`);
  }
  if (session.messages.some(message => message && typeof message === 'object' && 'historyRef' in message)) {
    throw new Error('便携会话包含未展开的本机历史引用，无法作为完整原文导入');
  }
  const messages = session.messages.map(normalizeMessage).filter((message): message is Message => Boolean(message));
  if (!messages.length) throw new Error('结构化会话没有可恢复的消息');
  const turnCount = portableCount(session.turnCount, '会话累计轮次');
  if (turnCount !== undefined && turnCount < messages.filter(message => message.t === 'user').length) throw new Error('会话累计轮次小于保留的用户消息数');
  const memory = parsePortableMemory(session.memory, turnCount, messages);
  return {
    title: limitedString(session.title, 1024, '会话标题', true).trim().slice(0, 120),
    model: limitedString(session.model, 1024, '模型说明'),
    sourceWorkspace: limitedString(session.sourceWorkspace, 32 * 1024, '来源工作区'),
    time: limitedString(session.time, 256, '会话时间'),
    meta: limitedString(session.meta, 8 * 1024, '会话说明'),
    ...(turnCount !== undefined ? { turnCount } : {}),
    ...(memory ? { memory } : {}),
    lastVerification: normalizeVerification(session.lastVerification),
    messages,
  };
}

export function exportPortableSession(path: string, content: string): Promise<void> {
  const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) throw new Error('结构化会话导出仅在 CodeGhost 桌面版中可用');
  return invoke('export_session_portable', { path, content }) as Promise<void>;
}
