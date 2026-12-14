import type { AttachmentPreview } from '../components/AttachmentCard';
import type { IdeHistoryTool } from '../api/ideHistoryTools';
import { restoreCommandEvidence } from '../api/commandEvidence';
import type { Message } from '../data/types';
import type { IdeContextUsage } from '../api/ideContextUsage';

export interface WorkbenchSettings {
  executable: string; nodeExecutable: string; proxy: string; noProxy: string;
  theme: 'ide' | 'light' | 'dark'; language: 'zh-CN' | 'en'; fontSize: number; accent: string;
  maxMinutes: number; permissionMode: string;
}
export interface Snapshot {
  interactionMode?: 'chat' | 'execute';
  accessScope?: 'project' | 'machine';
  computerTarget?: { id: string; title: string };
  pluginVersion?: string;
  runtime?: string; discovering?: boolean;
  supportsSync?: boolean; nativeTabs?: boolean; supportsCodeIntelligence?: boolean;
  panels?: Array<{ id: string; label: string; sessionId?: string; selected: boolean; closeable: boolean; running?: boolean }>;
  conversations?: Array<{ id: string; label: string; sessionId: string; selected: boolean }>;
  themeColors?: { background: string; editorBackground: string; foreground: string; muted: string;
    border: string; inputBackground: string; selection: string; accent: string };
  workspace: string; title: string; sessionId: string; draft: string; running: boolean; querying: boolean;
  status: string; model: string; providerId?: string; routeRevision?: string; reasoning?: string; permission: string; settings: WorkbenchSettings; ideDark: boolean;
  referenceRoots?: string[];
  references: string[]; attachments: Array<AttachmentPreview & { path: string }>; queue: string[];
}
export interface ProviderConfiguration {
  executionPreferences?: import('../api/executionPreferences').ExecutionPreferences;
  recentWorkspacePaths?: string[];
  promptEnhancement?: import('../api/promptEnhancementSettings').PromptEnhancementSettings;
  syncRevision?: string;
  appearance?: import('../api/appearance').AppearancePreferences;
  revision: string;
  current?: { providerId: string; model: string };
  providers: Array<{ nativeOutput?: boolean; subscriptionGateway?: import('../api/subscriptionGateways').SubscriptionGateway; id: string; name: string; brandId?: string; avatarName?: string; enabled: boolean; hasKey: boolean; baseUrl: string;
    protocol: 'openai' | 'anthropic' | 'responses'; models: Array<{ id: string; routeRevision: string; vision?: boolean; flash?: boolean; tools?: boolean; contextTokens?: number; maxOutputTokens?: number;
      reasoning?: { kind: string; canDisable: boolean; levels: string[]; defaultLevel?: string } }> }>;
  availableProviders: Array<{ id: string; name: string; brandId?: string; avatarName?: string; local?: boolean; defaultBaseUrl?: string }>;
}
export type TurnPhase = 'starting' | 'thinking' | 'responding' | 'tool' | 'approval' | 'stopping' | 'stopped' | 'attention' | 'done' | 'error';
export interface TurnHistorySource {
  sourceIndex: number; messageId?: string; role: string; sourceId?: string; sourceDigest?: string;
  sourceRecoverable: boolean; truncated: boolean;
}
export interface ExecutionEvent {
  sessionId?: string; messageId?: string; runId?: string | number;
  cancelled?: boolean; exitCode?: number; failureKind?: string;
  verification?: Pick<NonNullable<Message['verification']>, 'status'>;
  completion?: { incomplete?: boolean; label?: string; reason?: string };
  payload?: { completion?: ExecutionEvent['completion']; verification?: ExecutionEvent['verification'] };
  usageByRoute?: Message['usageByRoute']; longDevelopment?: Message['longDevelopment'];
  at?: string; startedAt?: number; finishedAt?: number; workspace?: string;
  commandEvidence?: import('../api/commandEvidence').CommandEvidence;
  mode?: 'replace' | 'append';
  durationMs?: number;
  files?: number; additions?: number; deletions?: number; exact?: boolean; checkpointId?: string; checkpointWorkspacePath?: string;
  planId?: string; steps?: string[]; plan?: { summary: string; status: string; steps: Array<{ text: string; s: string }> };
  context?: IdeContextUsage;
  id?: string; error?: string;
  kind?: string; taskId?: string; title?: string; status?: string; tools?: number;
  writes?: boolean;
  type: string; text?: string; tool?: string; preview?: string; summary?: string; message?: string;
  stepId?: string | number; success?: boolean; approvalId?: string; sessionEligible?: boolean;
  usage?: Partial<NonNullable<Message['usage']>>;
  data?: { sessionId?: string; revision?: string; totalMessages?: number; context?: ExecutionEvent['context'];
    messages: Array<{ role: string; text: string; sourceIndex?: number; messageId?: string; durationMs?: number; checkpointRunId?: string; checkpointWorkspacePath?: string;
      usageByRoute?: Message['usageByRoute']; longDevelopment?: Message['longDevelopment'];
      tools?: IdeHistoryTool[]; thinking?: string; truncated?: boolean;
      sourceId?: string; sourceDigest?: string; sourceRecoverable?: boolean;
      turnStart?: number; turnEnd?: number; turnMessageId?: string; steering?: boolean; phase?: TurnPhase;
      usage?: ExecutionEvent['usage']; references?: Array<{ sessionId: string; messageId: string; text: string; role?: string }>;
      attachments?: AttachmentPreview[] }>; before: number | null };
  prepend?: boolean; attachments?: AttachmentPreview[]; paths?: string[];
}
export interface Turn {
  usageByRoute?: Message['usageByRoute']; longDevelopment?: Message['longDevelopment'];
  startedAt?: number; finishedAt?: number; workspacePath?: string;
  phase?: TurnPhase;
  /** UI-only，不持久化执行权；数字 id 只作布局编号，不作折叠缓存身份。 */
  identity?: string;
  sourceStart?: number; sourceEnd?: number;
  truncated?: boolean; historySources?: TurnHistorySource[];
  resultPhase?: TurnPhase;
  notices?: string[];
  checkpointRunId?: string;
  checkpointWorkspacePath?: string;
  sourceIndex?: number; replyIndex?: number; sessionId?: string; revision?: string;
  messageId?: string; replyMessageId?: string; durationMs?: number; usage?: ExecutionEvent['usage'];
  references?: Array<{ sessionId: string; messageId: string; text: string; role?: string }>;
  omittedCharacters?: number;
  id: number; text: string; reply: string; thinking: string; attachments: AttachmentPreview[];
  tools: IdeHistoryTool[];
}

let runtimeTurnSequence = 0;
const phaseWeight = (phase: TurnPhase | undefined) => ({ error: 8, stopping: 7, stopped: 6, approval: 5, attention: 4, done: 3,
  starting: 0, thinking: 0, responding: 0, tool: 0 })[phase ?? 'starting'];
const historyIdentity = (sessionId?: string, messageId?: string, index?: number) => sessionId && (messageId || index !== undefined)
  ? JSON.stringify(['history-turn', sessionId, messageId || index]) : undefined;

function terminalPhase(event: ExecutionEvent, turn: Turn): TurnPhase {
  const status = (event.status ?? '').toLowerCase();
  const verification = event.verification ?? event.payload?.verification;
  const completion = event.completion ?? event.payload?.completion;
  // 宿主的停止说明不是模型结论：明确未确认/待验证优先于 success 布尔值。
  const notice = [event.message, event.summary, completion?.label, completion?.reason].filter(Boolean).join(' ');
  if (event.failureKind === 'stop_unconfirmed' || /停止(?:结果)?未(?:完全)?确认|未确认停止|stop.*unconfirmed/i.test(notice)) return 'attention';
  if (event.type === 'stopping' || status === 'stopping') return 'stopping';
  if (event.type === 'stopped') return 'stopped';
  if (event.cancelled || event.exitCode === 5 || ['cancelled', 'canceled', 'stopped', 'interrupted'].includes(status)
    || /(?:任务)?已停止|已取消|\b(?:cancelled|canceled|stopped)\b/i.test(notice)) return 'stopped';
  if (verification?.status === 'failed' || status === 'failed' || status === 'error') return 'error';
  if (verification?.status === 'not-run' || completion?.incomplete || event.longDevelopment?.pause
    || ['attention', 'pending', 'unverified', 'unknown', 'blocked'].includes(status)
    || /待验证|尚未验证|待继续|未确认完成|尚未完成|not verified|unverified/i.test(notice)) return 'attention';
  if (['approval', 'waiting', 'pending-approval'].includes(status) || /等待(?:你的)?确认|待审批|待确认|pending approval/i.test(notice)) return 'approval';
  if (event.type === 'finished' && turn.resultPhase && (turn.resultPhase !== 'done' || event.success !== false)) return turn.resultPhase;
  if (turn.phase === 'stopping' || turn.phase === 'stopped') return event.type === 'finished' ? 'stopped' : turn.phase;
  if (event.success === false) return 'error';
  if (['attention', 'error', 'approval'].includes(turn.phase ?? '')) return turn.phase!;
  if (event.success === true) return 'done';
  return 'attention';
}

/** 将流式事件归入所属轮次，展示有界，完整历史仍由 CLI 持久化。 */
export function applyEvents(previous: Turn[], events: ExecutionEvent[]): Turn[] {
  let turns: Turn[] = previous.map(turn => ({ ...turn, tools: [...turn.tools], historySources: turn.historySources?.map(source => ({ ...source })),
    notices: turn.notices ? [...turn.notices] : undefined }));
  for (const event of events) {
    if (event.type === 'clear') { turns = []; continue; }
    if (event.type === 'history' && event.data) {
      const loaded: Turn[] = [];
      if (event.prepend && turns.some(turn => event.data!.sessionId && turn.sessionId && turn.sessionId !== event.data!.sessionId
        || event.data!.revision && turn.revision && turn.revision !== event.data!.revision)) continue;
      for (const message of event.data.messages) {
        if (message.role === 'user' && !message.steering || !loaded.length
          || message.turnStart !== undefined && loaded.at(-1)?.sourceStart !== undefined && loaded.at(-1)?.sourceStart !== message.turnStart) {
          loaded.push({ id: loaded.length, text: '', reply: '', thinking: '', tools: [], attachments: [] });
        }
        const last = loaded[loaded.length - 1];
        last.sessionId = event.data.sessionId; last.revision = event.data.revision;
        last.sourceStart = message.turnStart ?? last.sourceStart ?? message.sourceIndex;
        last.sourceEnd = Math.max(last.sourceEnd ?? 0, message.turnEnd ?? (message.sourceIndex === undefined ? 0 : message.sourceIndex + 1)) || undefined;
        last.identity ??= historyIdentity(last.sessionId, message.turnMessageId ?? (message.role === 'user' && !message.steering ? message.messageId : undefined), last.sourceStart);
        last.truncated ||= message.truncated;
        if (message.sourceIndex !== undefined) (last.historySources ??= []).push({ sourceIndex: message.sourceIndex,
          messageId: message.messageId, role: message.role, sourceId: message.sourceId, sourceDigest: message.sourceDigest,
          sourceRecoverable: message.sourceRecoverable === true, truncated: message.truncated === true });
        if (message.role === 'user' && message.steering) (last.notices ??= []).push('补充要求 · ' + message.text);
        else if (message.role === 'user') { last.text = message.text; last.attachments = message.attachments ?? [];
          last.sourceIndex = message.sourceIndex; last.messageId = message.messageId; last.references = message.references; }
        else if (message.role === 'thinking') last.thinking += message.text;
        else if (message.role === 'tool-history') {
          if (message.tools?.length) last.tools.push(...message.tools);
          else (last.notices ??= []).push(message.text);
        } else if (message.role === 'notice') (last.notices ??= []).push(message.text);
        else { last.reply += message.text + '\n\n'; last.replyIndex = message.sourceIndex; last.replyMessageId = message.messageId ?? last.replyMessageId;
          if (message.durationMs !== undefined) last.durationMs = message.durationMs;
          if (message.usage) last.usage = message.usage;
          if (message.usageByRoute) last.usageByRoute = message.usageByRoute;
          if (message.longDevelopment) last.longDevelopment = message.longDevelopment;
          if (message.checkpointRunId) { last.checkpointRunId = message.checkpointRunId; last.checkpointWorkspacePath = message.checkpointWorkspacePath; } }
        if (message.thinking) last.thinking += message.thinking;
        const phase = message.phase ?? (message.role === 'assistant' ? 'done' : undefined);
        if (phaseWeight(phase) > phaseWeight(last.phase)) last.phase = phase;
      }
      if (event.prepend && loaded.length && turns.length && !turns[0].text && !turns[0].attachments.length && turns[0].sourceIndex === undefined
        && (loaded.at(-1)?.sourceStart === undefined || turns[0].sourceStart === undefined || loaded.at(-1)?.sourceStart === turns[0].sourceStart
          || loaded.at(-1)!.sourceEnd === turns[0].sourceStart)) {
        const continued = turns[0], start = loaded[loaded.length - 1];
        start.reply += continued.reply; start.thinking += continued.thinking;
        start.tools.push(...continued.tools);
        start.notices = [...(start.notices ?? []), ...(continued.notices ?? [])];
        start.replyIndex = continued.replyIndex ?? start.replyIndex;
        start.replyMessageId = continued.replyMessageId ?? start.replyMessageId;
        start.durationMs = continued.durationMs ?? start.durationMs;
        start.usage = continued.usage ?? start.usage;
        start.usageByRoute = continued.usageByRoute ?? start.usageByRoute;
        start.longDevelopment = continued.longDevelopment ?? start.longDevelopment;
        start.sourceEnd = Math.max(start.sourceEnd ?? 0, continued.sourceEnd ?? 0) || undefined;
        start.truncated ||= continued.truncated;
        start.historySources = [...(start.historySources ?? []), ...(continued.historySources ?? [])].slice(-200);
        if (phaseWeight(continued.phase) > phaseWeight(start.phase)) start.phase = continued.phase;
        turns = [...loaded, ...turns.slice(1)];
      } else turns = event.prepend ? [...loaded, ...turns] : loaded;
      turns = turns.map(turn => ({ ...turn, revision: event.data!.revision ?? turn.revision }));
      turns = turns.map((turn, id) => ({ ...turn, id, phase: turn.phase ?? 'attention' })); continue;
    }
    if (event.type === 'turn') {
      turns.push({ id: (turns.at(-1)?.id ?? -1) + 1, identity: `runtime-turn:${++runtimeTurnSequence}`,
        sessionId: event.sessionId, messageId: event.messageId, text: event.text ?? '', reply: '', thinking: '', tools: [], attachments: event.attachments ?? [], phase: 'starting' });
    }
    const last = turns.at(-1);
    if (!last) continue;
    if (event.sessionId) last.sessionId = event.sessionId;
    if (event.type === 'start' && event.at && Number.isFinite(Date.parse(event.at))) last.startedAt = Date.parse(event.at);
    if (event.type === 'start' && Number.isFinite(event.startedAt)) last.startedAt = event.startedAt;
    if (event.type === 'start' && typeof event.workspace === 'string') last.workspacePath = event.workspace;
    if (['result','finished'].includes(event.type) && Number.isFinite(event.finishedAt) && event.finishedAt! >= (last.startedAt ?? 0)) last.finishedAt = event.finishedAt;
    if (event.type === 'text') { last.reply = event.mode === 'replace' ? event.text ?? '' : last.reply + (event.text ?? '');
      if (!last.resultPhase && !['stopping', 'stopped', 'attention', 'error', 'done'].includes(last.phase ?? '')) last.phase = 'responding'; }
    if (event.type === 'thinking') { last.thinking = event.mode === 'replace' ? event.text ?? '' : last.thinking + (event.text ?? '');
      if (!last.resultPhase && !['stopping', 'stopped', 'attention', 'error', 'done'].includes(last.phase ?? '')) last.phase = 'thinking'; }
    if (event.type === 'result') {
      if (event.text !== undefined) last.reply = event.text;
      last.phase = terminalPhase(event, last); last.resultPhase = last.phase;
    }
    const controlLocked = last.resultPhase !== undefined || ['stopping', 'stopped', 'attention', 'error', 'done'].includes(last.phase ?? '');
    if (!controlLocked && (event.type === 'approval' || event.type === 'notice' && event.kind === 'plan-review')) last.phase = 'approval';
    if (!controlLocked && event.type === 'notice' && event.kind === 'plan-progress' && event.plan?.status === 'approved') last.phase = 'thinking';
    if (['cancel', 'stopping', 'stopped', 'finished'].includes(event.type)) {
      last.phase = event.type === 'cancel' ? 'stopping' : terminalPhase(event, last);
    }
    if (event.type === 'notice' && event.kind !== 'subagent' && ['stopping', 'stopped', 'attention', 'pending', 'unverified'].includes(event.status ?? '')) {
      last.phase = terminalPhase(event, last);
    }
    if (event.type === 'error' && event.message) last.notices = [...(last.notices ?? []), event.message].slice(-20);
    if (event.type === 'result' && event.durationMs !== undefined) last.durationMs = event.durationMs;
    if (event.type === 'result' && event.usageByRoute) last.usageByRoute = event.usageByRoute;
    if (event.type === 'result' && event.longDevelopment) last.longDevelopment = event.longDevelopment;
    if (event.type === 'result' && event.checkpointId) { last.checkpointRunId = event.checkpointId; last.checkpointWorkspacePath = event.checkpointWorkspacePath; }
    if (event.type === 'usage') last.usage = event.usage;
    if (event.type === 'activity' || event.type === 'tool') {
      const id = String(event.stepId ?? last.tools.length);
      const index = last.tools.findIndex(tool => tool.id === id);
      const previousTool = index < 0 ? undefined : last.tools[index];
      const tool = { id, name: event.tool || '执行', preview: event.preview || '', summary: event.summary || '',
        startedAt: Number.isFinite(event.startedAt) && event.startedAt! >= 0 ? event.startedAt : previousTool?.startedAt,
        finishedAt: Number.isFinite(event.finishedAt) && event.finishedAt! >= (event.startedAt ?? previousTool?.startedAt ?? 0) ? event.finishedAt : previousTool?.finishedAt,
        commandEvidence: restoreCommandEvidence(event.commandEvidence) ?? previousTool?.commandEvidence,
        success: event.type === 'tool' ? event.success : undefined };
      if (index < 0) last.tools.push(tool); else last.tools[index] = tool;
      if (!last.resultPhase && !['stopping', 'stopped', 'attention', 'error', 'done'].includes(last.phase ?? '')) last.phase = event.type === 'activity' ? 'tool' : 'thinking';
    }
    if (event.type === 'notice' && event.kind === 'subagent') {
      const id = 'subagent:' + event.taskId;
      const index = last.tools.findIndex(tool => tool.id === id);
      const task = { id, name: event.title || '子任务', preview: event.status || '',
        kind:'subagent' as const,
        subAgentWrites:event.writes,
        taskStatus:(event.status === 'cancelled' ? 'interrupted' : event.status === 'conflict' ? 'failed'
          : ['pending','running','completed','failed','blocked'].includes(event.status ?? '') ? event.status : 'pending') as IdeHistoryTool['taskStatus'],
        summary: [event.summary, event.tools === undefined ? '' : `${event.tools} 次工具调用`].filter(Boolean).join('\n'),
        success: event.status === 'completed' ? true : ['failed','conflict'].includes(event.status ?? '') ? false : undefined };
      if (index < 0) last.tools.push(task); else last.tools[index] = task;
    }
    last.omittedCharacters = (last.omittedCharacters ?? 0) + Math.max(0, last.reply.length - 200_000)
      + Math.max(0, last.thinking.length - 100_000);
    last.reply = last.reply.slice(-200_000); last.thinking = last.thinking.slice(-100_000);
    last.tools = last.tools.slice(-200);
  }
  return turns.slice(-100);
}

declare global {
  interface Window { codeghostPost?: (message: Record<string, unknown>) => void; }
}
let sequence = 0;
const pending = new Map<string, { resolve: (data: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; cleanup: () => void }>();
export function post(type: string, fields: Record<string, unknown> = {}) {
  window.codeghostPost?.({ ...fields, type });
}
export function request<T>(type: string, fields: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const id = String(++sequence);
    const timeout = ['discover', 'probe', 'inspect'].includes(type) ? 200_000 : 100_000;
    const stopHost = () => {
      if (type === 'inspect' && (fields.payload as { action?: string } | undefined)?.action === 'voiceInput') post('cancelVoiceQuery', { requestId: id });
    };
    const cleanup = () => { signal?.removeEventListener('abort', abort); };
    const abort = () => { clearTimeout(timer); pending.delete(id); cleanup(); stopHost(); reject(signal?.reason ?? new DOMException('Cancelled', 'AbortError')); };
    const timer = setTimeout(() => { pending.delete(id); cleanup(); stopHost(); reject(new Error('本地操作超时，请重试')); }, timeout);
    pending.set(id, { resolve: data => resolve(data as T), reject, timer, cleanup });
    signal?.addEventListener('abort', abort, { once: true });
    try { post(type, { ...fields, id }); } catch (error) { clearTimeout(timer); cleanup(); pending.delete(id); reject(error); }
  });
}
export function receiveReply(message: { id: string; data?: unknown; error?: string }) {
  const item = pending.get(message.id);
  if (!item) return;
  clearTimeout(item.timer); item.cleanup(); pending.delete(message.id);
  if (message.error) item.reject(new Error(message.error)); else item.resolve(message.data);
}
