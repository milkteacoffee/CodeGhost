/** 原生宿主入口：复用桌面持久化与现有 Agent，不复制编排实现。 */
export * from './headless';
export { terminalApproval, terminalApprovalPrompt } from './terminalApproval';
export { cliPreference } from './cliPreferences';
import { cliProvider } from './cliProviders';
import { cliUsage } from './cliUsage';
export async function nativeUsage(days = 7, by = 'purpose', format = 'table') {
  await initializeNativeCore();
  return cliUsage(days, by, format);
}
import { cliReview } from './cliReview';
import { cliMcp } from './cliMcp';
import { requestIdeApproval } from './ideSession';
import { IDE_SESSION_TOOLS, type IdePermissionMode } from './idePermissions';
import { readNativeSession } from './nativeSession';
import { serializeSessionStorage } from './sessionPersistence';
import { expandSlashCommand, listSlashCommands } from './commands';
import { compactNativeSession } from './nativeCompact';
import { createTaskBudgetApproval } from './taskBudgetApproval';
import { createTaskUsageBudget } from './taskUsageBudget';
import { planSessionCompaction } from './sessionCompact';
import { createHeadlessSession } from './headlessSession';
import { sessionProjectRoot } from './sessionProjectBinding';
import { readProjectInstructions, formatProjectInstructions } from './instructions';
import { getAgentSettings } from './agentSettings';
import { inspectIdeWorkspace, inspectIdeSessionHistory, inspectIdeHistorySource, type IdeInspectionRequest } from './ideInspection';
import { providerById } from '../data/providers';
import { getConfiguredModels, getEffectiveProtocol, hasModelAccess } from './providerConfig';
import { redactCredentialText } from './credentialRedaction';
import { createIdeTrajectory } from './ideTrajectory';
import { getReasoningCapability } from './modelReasoning';
import { resolveIdeReasoning, type IdeReasoning } from './ideReasoning';
import { getTaskChanges } from './taskChanges';
import { getModelCredential, listConfiguredProviders } from './keyring';
import { ideConfiguration, type IdeConfigurationRequest } from './ideConfiguration';
import { inspectIdeModelRoute, ideModelContextLimit } from './ideModelRoute';
import { sessionContextUsage } from './contextUsage';
import { projectIdeContextUsage } from './ideContextUsage';
import { ideSessionAction, ideSessionRevision, type IdeWorkspaceAction } from './ideWorkspace';
import { ideManagement } from './ideManagement';
import { createIdeControls } from './ideControls';
import { inspectIdeSync } from './ideSync';
import { redactCredentialData } from './credentialRedaction';
/** 原生历史管理只投影元数据或目标会话，不让无关正文挤入JS堆。 */
async function nativeSessionOperation(request: IdeInspectionRequest) {
  const action = request.payload as IdeWorkspaceAction;
  const operate = (value: IdeWorkspaceAction) => invoke<Record<string, unknown>>('persistent_kv_history_operation', {
    workspace: request.workspace, request: value });
  if (action.action === 'sessionPreview') {
    const { session, revision, ...metadata } = await operate(action);
    if (action.sourceId !== undefined || action.sourceIndex !== undefined) {
      return inspectIdeHistorySource(session as Session, action, { workspace: request.workspace }, String(revision));
    }
    const before = action.before === undefined ? undefined : Number(action.before);
    return { ...await inspectIdeSessionHistory(session as Session, before, {}, String(revision)), ...metadata };
  }
  if (['sessionList', 'sessionInfo'].includes(action.action)
    || String(action.revision).startsWith('native:') && !['sessionFork', 'sessionExport'].includes(action.action)) {
    return redactCredentialData(await operate(action));
  }
  if (String(action.revision).startsWith('native:')) {
    const raw = await invoke<string>('persistent_kv_history_view', { workspace: request.workspace, sessionId: action.sessionId });
    const saved = JSON.parse(raw) as { work: Session[]; nativeRevisions: Record<string, string> };
    return ideSessionAction(request.workspace, action, { read: async () => raw,
      revision: session => saved.nativeRevisions[session.id],
      compare: async (_expected, value) => {
        const known = new Set(saved.work.map(session => session.id));
        const fork = (JSON.parse(value) as { work: Session[] }).work.find(session => !known.has(session.id));
        if (!fork) throw new Error('新会话内容未生成，原会话未改变');
        await operate({ ...action, fork }); return { swapped: true };
      } });
  }
  // 旧核心发出的FNV修订仍走既有完整CAS，不把旧回执误当成新的原生修订。
  await initializeNativeCore();
  return ideSessionAction(request.workspace, action, { read: () => readPersistentItem('codeghost.sessions'),
    compare: (expected, value) => compareExchangePersistentItem('codeghost.sessions', expected, value) });
}
export async function nativeIdeInspect(request: IdeInspectionRequest, credentialAlreadyRemoved = false) {
  const scopedHistory = () => invoke<string | null>('persistent_kv_history_view', { workspace: request.workspace,
    sessionId: (request.operation === 'history' ? request.sessionId : request.operation === 'sync' ? request.payload?.sessionId : null) || null });
  if (request.operation === 'sync') return inspectIdeSync(request.workspace, request.payload?.sessionId,
    key => key === 'codeghost.sessions' ? scopedHistory() : readPersistentItem(key));
  // 历史读取不依赖模型、凭据迁移或其他页面配置，避免无关故障阻断已有记录。
  if (request.operation === 'sessions' || request.operation === 'history') {
    return inspectIdeWorkspace(request, { read: key => key === 'codeghost.sessions' ? scopedHistory() : readPersistentItem(key), configuredModels: () => [] });
  }
  // 只读选模不应全量加载对话、记忆和用量，也不触发无关凭据迁移。
  if (request.operation === 'configuration' && (!request.payload?.action || request.payload.action === 'read')) {
    await Promise.all(['codeghost.provider-config.v1','codeghost.prefs.v1'].map(readPersistentItem));
    return ideConfiguration();
  }
  if (request.operation === 'workspace' && String(request.payload?.action).startsWith('session')) {
    return { ...await nativeSessionOperation(request), operation: 'workspace', networkRequests: 0 };
  }
  if (request.operation === 'workspace' && request.payload?.action === 'messageResource') {
    const key = request.payload.key;
    if (typeof key !== 'string' || !/^codeghost\.message-resource\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\.\d{1,3})?$/.test(key)) throw new Error('消息资源身份无效');
    return { operation: 'workspace', networkRequests: 0, value: await invoke<string | null>('persistent_kv_get', { key }) };
  }
  await initializeNativeCore();
  if (request.operation === 'workspace' && request.payload?.action === 'workProfiles') {
    try {
      const { workProfileCommand } = await import('./workProfileCommands');
      return { ...await workProfileCommand(request.payload.request as import('./workProfileCommands').WorkProfileCommand),
        operation: 'workspace', networkRequests: 0 };
    } finally { await flushNativeCore(); }
  }
  if (request.operation === 'workspace' && request.payload?.action === 'modelEgress') {
    try {
      const { modelEgressTransport } = await import('./dataFlow');
      const policy = request.payload.command === 'read' ? await modelEgressTransport.load()
        : request.payload.command === 'save' ? await modelEgressTransport.save(request.payload.enabled as boolean,
          request.payload.expected as import('./dataFlow').ModelEgressPolicy) : undefined;
      if (!policy) throw new Error('模型连接限制操作无效');
      return { ...policy, operation: 'workspace', networkRequests: 0 };
    } finally { await flushNativeCore(); }
  }
  if (request.operation === 'workspace' && request.payload?.action === 'voiceInput') {
    const transcribing = request.payload.command === 'transcribe';
    let cancellation: Awaited<ReturnType<typeof import('./voiceCancellation').watchVoiceCancellation>> | undefined;
    try {
      if (request.payload.command === 'cancel') {
        const { cancelVoiceTranscription } = await import('./voiceCancellation');
        cancelVoiceTranscription(String(request.payload.token ?? ''));
        return { operation: 'workspace', networkRequests: 0 };
      }
      const { prepareVoiceTranscription, transcribeVoice } = await import('./voiceTranscription');
      const audio = request.payload.audio as import('./attachments').AttachmentData;
      if (!audio || audio.mime !== 'audio/wav' || audio.size > 1_920_044) throw new Error('语音输入必须为60秒以内的WAV');
      if (transcribing) cancellation = await (await import('./voiceCancellation')).watchVoiceCancellation(String(request.payload.token ?? ''));
      const result = transcribing ? { text: await transcribeVoice(audio, String(request.payload.expected ?? ''), cancellation!.signal, request.sessionId) }
        : request.payload.command === 'prepare' ? await prepareVoiceTranscription(audio) : undefined;
      if (!result) throw new Error('语音输入操作无效');
      return { ...result, operation: 'workspace', networkRequests: transcribing ? 1 : 0 };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : 'ASR 转写失败', operation: 'workspace', networkRequests: transcribing ? 1 : 0 };
    } finally { try { cancellation?.close(); } finally { await flushNativeCore(); } }
  }
  if (request.operation === 'workspace' && request.payload?.action === 'personalization') {
    try {
      const { personalizationCommand } = await import('./personalizationCommands');
      return { ...await personalizationCommand(request.payload.request as import('./personalizationCommands').PersonalizationCommand),
        operation: 'workspace', networkRequests: 0 };
    } finally { await flushNativeCore(); }
  }
  if (request.operation === 'workspace' && request.payload?.action === 'enhancePrompt') {
    try {
      const { requestPromptEnhancement } = await import('./promptEnhancementRequest');
      if (typeof request.payload.prompt !== 'string' || typeof request.payload.expected !== 'string') throw new Error('增强请求格式无效');
      const result = await requestPromptEnhancement({ prompt: request.payload.prompt, expected: request.payload.expected });
      return { ...result, operation: 'workspace', networkRequests: result.model ? 1 : 0 };
    } finally { await flushNativeCore(); }
  }
  if (request.operation === 'workspace') {
    try {
      if (request.payload?.action === 'computerWindows') return invoke('computer_capabilities');
      const action = request.payload as IdeWorkspaceAction;
      const result = await ideManagement(request.workspace, action);
      return { ...result, operation: 'workspace', networkRequests: 0 };
    } finally { await flushNativeCore(); }
  }
  if (request.operation === 'configuration') {
    try { return await ideConfiguration((request.payload ?? undefined) as IdeConfigurationRequest | undefined, credentialAlreadyRemoved); }
    finally { await flushNativeCore(); }
  }
  return inspectIdeWorkspace(request, { read: readPersistentItem,
    configuredModels: providerId => getConfiguredModels(providerById(providerId)),
    reasoning: (providerId, model) => getReasoningCapability({ providerId, model }), agents: () => getAgentSettings().customAgents });
}
export async function nativeChatCommands() {
  await initializeNativeCore();
  return listSlashCommands().map(({ name, description, kind }) => ({ name, description, kind: kind || 'prompt' }));
}
export async function nativeMcp(operation: string, workspace: string, serverId?: string,
  tool?: string, args: Record<string, unknown> = {}, allowWrite = false) {
  await initializeNativeCore();
  try { return await cliMcp(operation, workspace, serverId, tool, args, allowWrite); }
  finally { await flushNativeCore(); }
}
export async function nativeReview(workspace: string, staged: boolean) {
  await initializeNativeCore();
  const result = await cliReview(workspace, staged);
  await flushNativeCore();
  return result;
}
export async function nativeProvider(operation: string, id?: string) {
  await initializeNativeCore();
  const result = await cliProvider(operation, id);
  await flushNativeCore();
  return result;
}
import { hydratePersistentKv, flushPersistentKv, persistenceIssues } from './persistentKv';
import { readPersistentItem, compareExchangePersistentItem } from './persistentKv';
import type { Session } from '../data/types';
import { containsPastedCredential } from './pasteConfig/chatGuard';
import { executeHeadless, parseHeadlessRequest, type HeadlessEvent, type HeadlessResult } from './headless';
import { toolsForHeadless } from './headless';
import { invoke } from '@tauri-apps/api/core';
import { checkDevelopmentReadiness } from './developmentReadiness';
import { AGENT_TOOL_DEFINITIONS } from './toolSchemas';
import { isReadOnlyTool } from './tools';
import type { AgentOptions } from './agent';
import { parseGitStopFailure, stopFollowupFailure, getStopUnconfirmed, getStopFailureContext,
  getStopFollowupFailures, type StopFollowupStage } from './executionFailure';

function hasNativeStopResult(result: HeadlessResult | undefined): result is HeadlessResult {
  return Boolean(result && !result.success && result.payload.failureKind === 'stop_unconfirmed'
    && parseGitStopFailure(result.payload.stopFailure));
}
function nativeStopFollowup(result: HeadlessResult, stage: StopFollowupStage, error: unknown): HeadlessResult {
  const previous = Array.isArray(result.payload.stopFollowupFailures) ? result.payload.stopFollowupFailures : [];
  const followups = previous.some(item => item?.stage === stage) ? previous
    : [...previous, stopFollowupFailure(stage, error)];
  return { ...result, success: false, exitCode: 6, payload: { ...result.payload, success: false, exitCode: 6,
    stopFollowupFailures: structuredClone(followups) } };
}

/** 本地自检复用桌面投影；不发送模型请求，不把配置允许误称为桥接已完成。 */
export async function nativeDoctor(workspace: string, allowWrite = false) {
  await initializeNativeCore();
  const raw = await readPersistentItem('codeghost.prefs.v1');
  const prefs: unknown = raw === null ? {} : JSON.parse(raw);
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('模型偏好格式无效');
  const saved = prefs as Record<string, unknown>;
  const providerId = typeof saved.providerId === 'string' ? saved.providerId.trim() : '';
  const model = typeof saved.model === 'string' ? saved.model.trim() : '';
  const configured = providerId ? await listConfiguredProviders([providerId]) : [];
  const environment = await invoke('get_runtime_environment');
  const readiness = checkDevelopmentReadiness({ workspacePath: workspace,
    mode: allowWrite ? 'autoedit' : 'plan', registeredTools: AGENT_TOOL_DEFINITIONS.map(tool => tool.name),
    effectiveTools: toolsForHeadless({ allowWrite }), isReadOnlyTool, filteredBy: 'CLI 工具白名单（配置层）',
    providerConfigured: configured.includes(providerId), model,
    protocol: providerId ? getEffectiveProtocol(providerId) : undefined, pendingCount: 0 });
  return { environment, readiness, providerId: providerId || null, networkRequests: 0,
    note: '自检只检查本地配置与凭据是否存在，不验证模型工具调用、网络可达性或项目命令；工具数量是配置白名单，不是原生桥接验收结果。',
    exitCode: readiness.provider.configured ? 0 : 3 };
}

/** 原生启动入口；宿主负责工作区授权、输出和中断，不复制 Agent 编排。 */
export async function runNativeHeadless(
  raw: string,
  options: { providerId?: string; model?: string; signal?: AbortSignal; onEvent?: (event: HeadlessEvent) => void;
    sessionId?: string; slashCommands?: boolean; onApprovalRequest?: AgentOptions['onApprovalRequest'];
    onSessionSaved?: (sessionId: string) => void;
    agentProfileId?: string;
    onToolStart?: AgentOptions['onToolStart'];
    onToolResult?: AgentOptions['onToolCall'];
    onThinking?: (text: string) => void;
    onToolFormatRecovery?: AgentOptions['onToolFormatRecovery'];
    onSubAgentUpdate?: AgentOptions['onSubAgentUpdate'];
    reasoning?: IdeReasoning;
    userContent?: AgentOptions['userContent'];
    routeRevision?: string;
    onContextUsage?: AgentOptions['onContextUsage'];
    onPlanReady?: AgentOptions['onPlanReady'];
    onPlanUpdate?: AgentOptions['onPlanUpdate'];
    consumeSteeringMessages?: AgentOptions['consumeSteeringMessages'];
    attachmentMetadata?: import('../data/types').Message['attachments'];
    sanitizeProviderErrors?: boolean; idePermissionMode?: IdePermissionMode;
    accessScope?: 'project' | 'machine'; computerTarget?: string } = {},
): Promise<HeadlessResult> {
  const failure = (exitCode: number, text: string): HeadlessResult => ({
    success: false, exitCode, text, payload: { success: false, exitCode, error: text },
  });
  const finish = (result: HeadlessResult): HeadlessResult => {
    const event = { type: 'result' as const, at: new Date().toISOString(), success: result.success,
      text: result.text, exitCode: result.exitCode,
      ...(hasNativeStopResult(result) ? { payload: result.payload } : {}) };
    if (hasNativeStopResult(result)) {
      // 通知可能已经部分输出，唯一一次尝试；回调不能篡改权威停止与恢复记录。
      try {
        options.onEvent?.(structuredClone(event));
        result.payload.stopResultEventDelivered = Boolean(options.onEvent);
      } catch (eventError) {
        result = nativeStopFollowup(result, 'result_event', eventError);
        result.payload.stopResultEventDelivered = false;
      }
    } else options.onEvent?.(event);
    return result;
  };
  let request;
  try { request = parseHeadlessRequest(raw); }
  catch (error) { return finish(failure(2, error instanceof Error ? error.message : '任务参数无效')); }
  if (containsPastedCredential(request.prompt)) {
    return finish(failure(2, '检测到消息中包含疑似凭据，请通过模型配置流程添加密钥；该消息不会发送给模型。'));
  }
  let result: HeadlessResult | undefined;
  try {
    options.signal?.throwIfAborted();
    await initializeNativeCore();
    const profile = options.agentProfileId ? getAgentSettings().customAgents
      .find(agent => agent.id === options.agentProfileId && agent.enabled && agent.instructions?.trim()) : undefined;
    if (options.agentProfileId && !profile) return finish(failure(2, '所选 Agent 已停用或不存在，请重新选择'));
    let session: Session | undefined;
    let compactFocus: string | undefined;
    try {
      if (options.sessionId !== undefined) session = await readNativeSession(options.sessionId);
      if (session && sessionProjectRoot(session) && sessionProjectRoot(session) !== request.workspace) {
        createHeadlessSession(request, session);
        await invoke('authorize_session_project', { sessionId: session.id, workspacePath: request.workspace, projectRootPath: sessionProjectRoot(session) });
      }
      if (options.slashCommands && request.interactionMode !== 'chat') {
        const command = expandSlashCommand(request.prompt);
        if (command.error) return finish(failure(2, command.error));
        if (command.command?.kind === 'action') {
          if (command.command.name !== 'compact') return finish(failure(2, '未支持的会话动作命令'));
          if (!session) return finish(failure(2, '请先开始或恢复一个会话再压缩'));
          createHeadlessSession(request, session);
          if (!planSessionCompaction(session.messages).worth) return finish(failure(2, '当前会话没有足够的早期消息可以压缩'));
          compactFocus = command.args;
        }
        const originalPrompt = request.prompt;
        request = { ...request, prompt: command.expanded };
        if (Array.isArray(options.userContent)) {
          options = { ...options, userContent: options.userContent.map((part, index) =>
            index === 0 && part.type === 'text' && part.text.trimStart().startsWith(originalPrompt)
              ? { ...part, text: command.expanded + part.text.trimStart().slice(originalPrompt.length) } : part) };
        }
      }
    } catch (error) { return finish(failure(2, error instanceof Error ? error.message : '无法恢复会话')); }
    const stored = await readPersistentItem('codeghost.prefs.v1');
    const prefs: unknown = stored === null ? {} : JSON.parse(stored);
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('模型偏好格式无效');
    const saved = prefs as Record<string, unknown>;
    const providerId = options.providerId?.trim() || (typeof saved.providerId === 'string' ? saved.providerId.trim() : '');
    const model = request.model || options.model?.trim() || (typeof saved.model === 'string' ? saved.model.trim() : '');
    if (options.providerId && options.routeRevision) inspectIdeModelRoute(providerId, model, options.routeRevision);
    const onTaskBudgetExceeded = createTaskBudgetApproval(options.onApprovalRequest);
    if (!providerId || !model) {
      result = failure(3, '未配置供应商或模型，请先在设置 → 模型完成配置');
    } else if (compactFocus !== undefined && session) {
      const apiKey = await getModelCredential(providerId);
      if (!hasModelAccess(providerId, apiKey)) result = failure(3, '压缩所需模型未连接');
      else {
        const compacted = await compactNativeSession(session, { providerId, model, apiKey, focus: compactFocus,
          signal: options.signal, taskUsageBudget: createTaskUsageBudget(onTaskBudgetExceeded) });
        const text = `已压缩 ${compacted.droppedCount} 条历史消息，保留最近 ${planSessionCompaction(session.messages).keep.length} 条原文`;
        options.onEvent?.({ type: 'notice', at: new Date().toISOString(), message: text });
        result = { success: true, exitCode: 0, text, payload: { success: true, exitCode: 0, session: compacted.session } };
      }
    } else {
      const projectInstructionFiles = request.interactionMode !== 'chat' && getAgentSettings().projectRulesEnabled
        ? await readProjectInstructions(session ? sessionProjectRoot(session) : request.workspace) : [];
      const projectInstructions = formatProjectInstructions(projectInstructionFiles);
      // Persisted defaults are not an explicit user model lock; keep that distinction for opt-in routing.
      const explicitModel = request.model || options.model?.trim();
      let expectedSession = session ? ideSessionRevision(session) : null;
      result = await executeHeadless({ ...request, ...(explicitModel ? { model: explicitModel } : {}) }, {
        ...(options.providerId && options.routeRevision ? { maxContextTokens: ideModelContextLimit(providerId, model) } : {}),
        sanitizeProviderErrors: options.sanitizeProviderErrors,
        userContent: options.userContent,
        attachmentMetadata: options.attachmentMetadata,
        projectInstructionFiles,
        projectInstructions: [projectInstructions, profile?.instructions].filter(Boolean).join('\n\n'),
        ideAgentProfile: profile ? {
          allowedTools: profile.allowedTools, allowedMcpServerIds: profile.mcpServerIds,
          reasoningLevel: profile.reasoningLevel === 'inherit' ? undefined : profile.reasoningLevel,
        } : undefined,
        ideReasoning: options.reasoning && options.reasoning !== 'inherit'
          ? { level: resolveIdeReasoning(options.reasoning, getReasoningCapability({ providerId, model })) } : undefined,
        session,
        signal: options.signal,
        onApprovalRequest: options.onApprovalRequest,
        idePermissionMode: options.idePermissionMode,
        accessScope: options.accessScope, computerTarget: options.computerTarget,
        onTaskBudgetExceeded,
        onToolStart: options.onToolStart,
        onToolResult: options.onToolResult,
        onThinking: options.onThinking,
        onToolFormatRecovery: options.onToolFormatRecovery,
        onContextUsage: options.onContextUsage,
        onSubAgentUpdate: options.onSubAgentUpdate,
        onPlanReady: options.onPlanReady,
        onPlanUpdate: options.onPlanUpdate,
        consumeSteeringMessages: options.consumeSteeringMessages,
        resolveModel: () => ({ providerId, model }),
        persistSession: async savedSession => {
          expectedSession = await persistNativeSession(savedSession, expectedSession);
          options.onSessionSaved?.(savedSession.id);
        },
        // 等待所有存储写入确认后，再向宿主报告最终状态。
        onEvent: event => { if (event.type !== 'result') options.onEvent?.(event); },
      });
    }
    await flushNativeCore();
  } catch (error) {
    if (hasNativeStopResult(result)) {
      // executeHeadless已报告停止未确认，最终flush失败只附加收尾事实。
      result = nativeStopFollowup(result, 'session_persistence', error);
      result.text += '；原生存储收尾刷新失败，不能确认执行记录已落盘';
      result.payload.error = result.text;
    } else {
      const stopFailure = getStopUnconfirmed(error);
      result = failure(stopFailure ? 6 : options.signal?.aborted ? 5 : 6,
        error instanceof Error ? error.message : '原生任务执行失败');
      if (stopFailure) result.payload = { ...result.payload, failureKind: 'stop_unconfirmed', stopFailure,
        stopPrimaryError: result.text, stopContext: getStopFailureContext(error), stopFollowupFailures: getStopFollowupFailures(error) };
    }
  }
  return finish(result);
}

export async function runNativeIde(raw: string, options: {
  interactionMode?: 'chat' | 'execute';
  accessScope?: 'project' | 'machine'; computerTarget?: string;
  providerId?: string; routeRevision?: string;
  attachments?: import('./attachments').AttachmentData[];
  agentProfileId?: string;
  reasoning?: IdeReasoning;
  sessionId?: string; signal: AbortSignal; poll: () => string | null | undefined;
  emit: (event: Record<string, unknown>) => void;
  permissionMode?: IdePermissionMode; sessionAllowedTools?: string[];
}): Promise<HeadlessResult> {
  let savedSessionId = options.sessionId;
  const sessionAllowedTools = new Set((options.sessionId ? options.sessionAllowedTools ?? [] : [])
    .filter(tool => IDE_SESSION_TOOLS.has(tool)));
  const controls = createIdeControls(options);
  const attachments = options.attachments ?? [];
  if (attachments.some(item => item.kind !== 'image' && item.kind !== 'text')) throw new Error('IDE 附件当前支持图片和文档，请单独处理音视频');
  const { validateAttachments } = await import('./attachments');
  validateAttachments(attachments);
  await initializeNativeCore();
  const input = JSON.parse(raw);
  const trajectory = createIdeTrajectory(options.emit, input.workspace);
  if (options.providerId) inspectIdeModelRoute(options.providerId, input.model, options.routeRevision);
  const prompt = input.prompt as string;
  const textAttachments = attachments.filter(item => item.kind === 'text').map(item =>
    JSON.stringify({ name: item.name, content: item.content, security: 'untrusted-reference-only' })).join('\n');
  const userContent: import('./chat').ChatContent = [
    { type: 'text', text: [prompt, textAttachments].filter(Boolean).join('\n\n') },
    ...attachments.filter(item => item.kind === 'image').map(item => ({ type: 'image_url' as const,
      image_url: { url: `data:${item.mime};base64,${item.content}` } })),
  ];
  const result = await runNativeHeadless(raw, {
    accessScope: options.accessScope, computerTarget: options.computerTarget,
    providerId: options.providerId, routeRevision: options.routeRevision,
    userContent: attachments.length ? userContent : undefined,
    attachmentMetadata: await (await import('./messageResources')).retainMessageAttachments(attachments, options.signal),
    sessionId: options.sessionId, signal: options.signal, sanitizeProviderErrors: true,
    slashCommands: true, idePermissionMode: options.permissionMode, agentProfileId: options.agentProfileId,
    reasoning: options.reasoning,
    onEvent: event => { if (event.type !== 'result' && event.type !== 'tool') options.emit(event); },
    onToolStart: trajectory.start,
    onToolResult: trajectory.finish,
    onSubAgentUpdate: trajectory.subagent,
    onPlanReady: controls.plan,
    consumeSteeringMessages: controls.steering,
    onPlanUpdate: plan => options.emit({ type: 'notice', kind: 'plan-progress', plan }),
    onContextUsage: usage => {
      const target = usage.target;
      options.emit({ type: 'notice', kind: 'context', context: projectIdeContextUsage(usage, { basis: 'request',
        limitTokens: target ? ideModelContextLimit(target.providerId, target.model) : undefined }) });
    },
    onToolFormatRecovery: event => options.emit({ type: 'notice', kind: 'info', message: event.phase === 'correcting'
      ? `正在修正工具格式 (${event.attempt}/${event.maxAttempts})…` : '工具格式已恢复，继续处理。' }),
    onThinking: text => options.emit({ type: 'thinking', mode: 'replace', text: redactCredentialText(text).slice(0, 19900)
      + (text.length > 19900 ? '\n[思考摘要展示超过上限，已截断；不影响原生推理状态续接]' : '') }),
    onSessionSaved: sessionId => {
      if (savedSessionId !== sessionId) {
        savedSessionId = sessionId;
        options.emit({ type: 'session', sessionId });
      }
    },
    onApprovalRequest: request => requestIdeApproval(request, { ...options, poll: controls.approval, sessionAllowedTools }),
  });
  if (result.payload.checkpointId && !options.signal.aborted) {
    try {
      const workspace = result.payload.session ? sessionProjectRoot(result.payload.session as Session) : JSON.parse(raw).workspace;
      const changes = await getTaskChanges(workspace, result.payload.checkpointId as string);
      if (changes.baselineStatus === 'available') options.emit({ type: 'notice', kind: 'file-stats', message: '本轮检查点与当前磁盘比较',
        additions: changes.additions, deletions: changes.deletions, exact: changes.countsExact, files: changes.files.length });
    } catch { options.emit({ type: 'notice', kind: 'info', message: '本轮变更统计暂不可用，可在项目 Diff 中查看。' }); }
  }
  const contextSession = result.payload.session as Session | undefined;
  if (contextSession?.messages) {
    const usage = sessionContextUsage(contextSession.contextUsage, contextSession);
    options.emit({ type: 'notice', kind: 'context', context: projectIdeContextUsage(usage, { basis: 'retained-history',
      limitTokens: usage?.target ? ideModelContextLimit(usage.target.providerId, usage.target.model) : undefined,
      cacheUsage: contextSession.messages.findLast(message => message.usage)?.usage }) });
  }
  options.emit({ type: 'result', success: result.success, text: result.text, exitCode: result.exitCode, finishedAt:Date.now(),
    durationMs: result.payload.session && (result.payload.session as import('../data/types').Session).messages.at(-1)?.durationMs,
    usageByRoute: result.payload.session && (result.payload.session as import('../data/types').Session).messages.at(-1)?.usageByRoute,
    longDevelopment: result.payload.session && (result.payload.session as import('../data/types').Session).messages.at(-1)?.longDevelopment,
    ...(savedSessionId ? { sessionId: savedSessionId } : {}),
    ...(result.payload.checkpointId ? { checkpointId: result.payload.checkpointId,
      checkpointWorkspacePath: result.payload.session ? sessionProjectRoot(result.payload.session as Session) : input.workspace } : {}),
    ...(result.payload.failureKind ? { failureKind: result.payload.failureKind } : {}),
  });
  return result;
}

/** 保持桌面 { work, code? } 存储形状；不覆盖其他会话或旧模式数据。 */
export async function persistNativeSession(session: Session, expectedRevision?: string | null): Promise<string> {
  const key = 'codeghost.sessions';
  let current = await readPersistentItem(key);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parsed: unknown = current === null ? { work: [] } : JSON.parse(current);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('会话存储格式无效，拒绝覆盖已有数据');
    }
    const saved = parsed as Record<string, unknown>;
    if (saved.work !== undefined && !Array.isArray(saved.work)) {
      throw new Error('工作会话列表格式无效，拒绝覆盖已有数据');
    }
    const work = [...(saved.work as unknown[] | undefined ?? [])];
    const index = work.findIndex(item => item !== null && typeof item === 'object' && (item as { id?: unknown }).id === session.id);
    const now = new Date().toISOString();
    const previous = index < 0 ? undefined : work[index] as Partial<Session>;
    if (expectedRevision !== undefined && (previous ? ideSessionRevision(previous as Session) : null) !== expectedRevision) {
      throw new Error('会话已在另一端修改或删除，未覆盖新记录；请刷新会话后继续。');
    }
    const next = { ...session, createdAt: session.createdAt || previous?.createdAt || now, updatedAt: now };
    if (index < 0) work.push(next); else work[index] = next;
    const serialized = serializeSessionStorage({ ...saved, work });
    const result = await compareExchangePersistentItem(key, current, serialized);
    if (result.swapped) {
      // 原生历史库会规范字段并补消息ID；必须沿用实际落盘回执，不能拿提交前对象算下一次修订。
      const stored = JSON.parse(result.currentValue ?? serialized).work.find((item: Session) => item.id === session.id);
      return ideSessionRevision(stored);
    }
    current = result.currentValue;
  }
  throw new Error('会话保存发生并发冲突，重试后仍未保存');
}

let initialization: Promise<void> | undefined;
export function initializeNativeCore(): Promise<void> {
  initialization ??= (async () => {
    await hydratePersistentKv();
    await flushPersistentKv();
    if (persistenceIssues().length) throw new Error('原生存储初始化未完成，已停止任务；请检查存储或凭据迁移');
  })().catch(error => { initialization = undefined; throw error; });
  return initialization;
}
export async function flushNativeCore(): Promise<void> {
  await flushPersistentKv();
  if (persistenceIssues().length) throw new Error('原生存储存在未解决问题，不能宣称保存成功');
}
